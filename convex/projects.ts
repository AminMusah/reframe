import { deleteFile } from "./helpers"
import { ConvexError, v } from "convex/values"

import { authComponent } from "./auth"
import type { Doc, Id } from "./_generated/dataModel"
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server"

export const DEFAULT_NAME = "Untitled"
/** Storage is on the deployment, not the user, so projects per user are bounded. */
export const MAX_PROJECTS_PER_USER = 10
/** Work that would be lost otherwise may go past that, up to here. */
export const MAX_WITH_RESCUED = 20
/** What a rescued drawing is called after the one it came from. */
const rescuedName = (name: string) => `${name} (other version)`

async function requireUserId(ctx: QueryCtx | MutationCtx): Promise<string> {
  const user = await authComponent.getAuthUser(ctx)
  return user._id
}

async function ownedProject(
  ctx: QueryCtx | MutationCtx,
  id: Id<"projects">
): Promise<Doc<"projects">> {
  const [userId, project] = await Promise.all([
    requireUserId(ctx),
    ctx.db.get(id),
  ])
  if (!project || project.ownerId !== userId) {
    throw new ConvexError({ code: "not_found", message: "Project not found" })
  }
  return project
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx)
    const projects = await ctx.db
      .query("projects")
      .withIndex("by_owner_and_updatedAt", (q) => q.eq("ownerId", userId))
      .order("desc")
      .collect()
    return projects.map(({ _id, name, updatedAt, sceneHash }) => ({
      _id,
      name,
      updatedAt,
      sceneHash,
    }))
  },
})

/** Null when the drawing is gone or someone else's — a state, not an error. */
export const get = query({
  args: { id: v.id("projects") },
  handler: async (ctx, { id }) => {
    const [userId, project] = await Promise.all([
      requireUserId(ctx),
      ctx.db.get(id),
    ])
    if (!project || project.ownerId !== userId) return null
    return {
      ...project,
      sceneUrl: project.sceneFileId
        ? await ctx.storage.getUrl(project.sceneFileId)
        : null,
    }
  },
})

export const create = mutation({
  args: { name: v.optional(v.string()) },
  handler: async (ctx, { name }) => {
    const userId = await requireUserId(ctx)
    const owned = await ctx.db
      .query("projects")
      .withIndex("by_owner_and_updatedAt", (q) => q.eq("ownerId", userId))
      .take(MAX_PROJECTS_PER_USER)
    if (owned.length >= MAX_PROJECTS_PER_USER) {
      throw new ConvexError({
        code: "project_limit",
        message: `You can have up to ${MAX_PROJECTS_PER_USER} drawings. Delete one first.`,
      })
    }
    return ctx.db.insert("projects", {
      ownerId: userId,
      name: name?.trim() || DEFAULT_NAME,
      updatedAt: Date.now(),
    })
  },
})

/** Most recent project, created on demand — what `/` opens without `?p=`. */
export const openMostRecent = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx)
    const latest = await ctx.db
      .query("projects")
      .withIndex("by_owner_and_updatedAt", (q) => q.eq("ownerId", userId))
      .order("desc")
      .first()
    if (latest) return latest._id
    return ctx.db.insert("projects", {
      ownerId: userId,
      name: DEFAULT_NAME,
      updatedAt: Date.now(),
    })
  },
})

/**
 * Remove a project and everything hanging off it: scene and PNG files, its
 * interviews (and their PNGs), and their briefs.
 */
export const remove = mutation({
  args: { id: v.id("projects") },
  handler: async (ctx, { id }) => {
    const project = await ownedProject(ctx, id)
    await removeProject(ctx, project)
  },
})

/** The cascade behind `remove`; also used when an account is deleted. */
export async function removeProject(
  ctx: MutationCtx,
  project: Doc<"projects">
) {
  const interviews = await ctx.db
    .query("interviews")
    .withIndex("by_project_and_createdAt", (q) =>
      q.eq("projectId", project._id)
    )
    .collect()
  for (const interview of interviews) {
    const briefs = await ctx.db
      .query("briefs")
      .withIndex("by_interview_and_createdAt", (q) =>
        q.eq("interviewId", interview._id)
      )
      .collect()
    for (const brief of briefs) await ctx.db.delete(brief._id)
    if (interview.pngFileId) await deleteFile(ctx, interview.pngFileId)
    await ctx.db.delete(interview._id)
  }
  if (project.sceneFileId) await deleteFile(ctx, project.sceneFileId)
  if (project.pngFileId) await deleteFile(ctx, project.pngFileId)
  await ctx.db.delete(project._id)
}

export const rename = mutation({
  args: { id: v.id("projects"), name: v.string() },
  handler: async (ctx, { id, name }) => {
    await ownedProject(ctx, id)
    await ctx.db.patch(id, { name: name.trim() || DEFAULT_NAME })
  },
})

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireUserId(ctx)
    return ctx.storage.generateUploadUrl()
  },
})

/**
 * Make a freshly uploaded file the drawing's current one. The server decides
 * which version is current: a save made from another version than the one it
 * has never replaces that one, and becomes a drawing of its own instead.
 *
 * Gives the drawing that has the work now, or null when there is no room for
 * another one: then nothing was saved.
 */
export const saveScene = mutation({
  args: {
    id: v.id("projects"),
    storageId: v.id("_storage"),
    /**
     * Every file whose work is in this one; null stands for the empty drawing.
     * Tabs opened before this existed do not send it and save as they did.
     */
    basedOn: v.optional(v.array(v.union(v.id("_storage"), v.null()))),
    sceneHash: v.string(),
    // A title read off the drawing; adopted only while the project is unnamed.
    suggestedName: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { id, storageId, basedOn, sceneHash, suggestedName }
  ): Promise<{ id: Id<"projects">; name: string } | null> => {
    const opened = await ownedProject(ctx, id)
    const title = suggestedName?.trim()
    const nameFor = (p: Doc<"projects">) =>
      title && p.name === DEFAULT_NAME ? title : p.name

    let project: Doc<"projects"> | undefined = opened
    if (basedOn) {
      const includes = [...basedOn, storageId]
      const stale = !includes.includes(opened.sceneFileId ?? null)
      // More than one: an earlier save may have arrived, or still be under way.
      const mine =
        stale || basedOn.length > 1
          ? await ctx.db
              .query("projects")
              .withIndex("by_owner_and_updatedAt", (q) =>
                q.eq("ownerId", opened.ownerId)
              )
              .collect()
          : []
      if (stale) {
        // Overtaken by a later save that has this work, which removed the file.
        if (!(await ctx.db.system.get("_storage", storageId)))
          return { id, name: opened.name }
        // Rescued before, and the browser never heard of it.
        project = mine.find(
          (p) => p.sceneFileId && includes.includes(p.sceneFileId)
        )
        if (!project && mine.length >= MAX_WITH_RESCUED) {
          // Not an error, which would undo this and leave a file per attempt.
          await deleteFile(ctx, storageId)
          return null
        }
      }
      const used = mine.map((p) => p.sceneFileId)
      if (basedOn.length > 1)
        for (const file of basedOn)
          if (file && file !== storageId && !used.includes(file))
            await deleteFile(ctx, file)
      if (!project) {
        const name = rescuedName(nameFor(opened))
        const rescued = await ctx.db.insert("projects", {
          ownerId: opened.ownerId,
          name,
          sceneFileId: storageId,
          sceneHash,
          // Just below the one it came from, so `/` still opens that.
          updatedAt: opened.updatedAt - 1,
        })
        return { id: rescued, name }
      }
    }

    const name = nameFor(project)
    await ctx.db.patch(project._id, {
      sceneFileId: storageId,
      sceneHash,
      updatedAt: Date.now(),
      name,
    })
    if (project.sceneFileId && project.sceneFileId !== storageId) {
      await deleteFile(ctx, project.sceneFileId)
    }
    return { id: project._id, name }
  },
})
