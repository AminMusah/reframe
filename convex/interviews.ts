import { deleteFile, requireFree } from "./helpers"
import { ConvexError, v, type Infer } from "convex/values"

import { turnId } from "../lib/interviewer-change"

import { authComponent } from "./auth"
import type { Doc, Id } from "./_generated/dataModel"
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server"
import {
  type decision,
  doneTurn,
  editTurn,
  errorCode,
  questionTurn,
  sketchTurn,
} from "./schema"

const assistantTurn = v.union(questionTurn, editTurn, sketchTurn, doneTurn)

async function requireUserId(ctx: QueryCtx | MutationCtx): Promise<string> {
  const user = await authComponent.getAuthUser(ctx)
  return user._id
}

async function ownedInterview(
  ctx: QueryCtx | MutationCtx,
  id: Id<"interviews">
): Promise<Doc<"interviews">> {
  const [userId, interview] = await Promise.all([
    requireUserId(ctx),
    ctx.db.get(id),
  ])
  if (!interview || interview.ownerId !== userId) {
    throw new ConvexError({ code: "not_found", message: "Interview not found" })
  }
  return interview
}

export const get = query({
  args: { id: v.id("interviews") },
  handler: async (ctx, { id }) => ownedInterview(ctx, id),
})

/** The panel shows the newest interview for the open project. */
export const latestForProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const userId = await requireUserId(ctx)
    const latest = await ctx.db
      .query("interviews")
      .withIndex("by_project_and_createdAt", (q) =>
        q.eq("projectId", projectId)
      )
      .order("desc")
      .first()
    return latest && latest.ownerId === userId ? latest : null
  },
})

/** Pin a snapshot and open the interview in `thinking`; the action asks the first question. */
export const start = mutation({
  args: {
    projectId: v.id("projects"),
    sceneHash: v.string(),
    graph: v.string(),
    pngFileId: v.optional(v.id("_storage")),
    model: v.string(),
    language: v.optional(v.string()),
    priorInterviewId: v.optional(v.id("interviews")),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const project = await ctx.db.get(args.projectId)
    if (!project || project.ownerId !== userId) {
      throw new ConvexError({ code: "not_found", message: "Project not found" })
    }
    if (args.priorInterviewId) {
      const prior = await ctx.db.get(args.priorInterviewId)
      if (!prior || prior.ownerId !== userId) {
        throw new ConvexError({
          code: "not_found",
          message: "Prior interview not found",
        })
      }
    }
    // Earlier interviews of this drawing keep their text; the picture only
    // matters while one is running, and the new one has its own.
    const earlier = await ctx.db
      .query("interviews")
      .withIndex("by_project_and_createdAt", (q) =>
        q.eq("projectId", args.projectId)
      )
      .collect()
    const unused: Id<"_storage">[] = []
    for (const row of [project, ...earlier]) {
      if (!row.pngFileId) continue
      await ctx.db.patch(row._id, { pngFileId: undefined })
      unused.push(row.pngFileId)
    }
    if (args.pngFileId) await requireFree(ctx, args.pngFileId)
    const id = await ctx.db.insert("interviews", {
      ...args,
      ownerId: userId,
      status: "thinking",
      turns: [],
      createdAt: Date.now(),
    })
    for (const file of unused) await deleteFile(ctx, file)
    return id
  },
})

/** Phase 1 of a turn: record the answer and lock the interview while the model runs. */
export const submitAnswer = mutation({
  args: {
    id: v.id("interviews"),
    answer: v.string(),
    /** The turn that it answers. Another one may be open by now. */
    to: v.optional(v.string()),
    askedBy: v.optional(v.string()),
  },
  handler: async (ctx, { id, answer, to, askedBy }) => {
    const interview = await ownedInterview(ctx, id)
    const { turns } = interview
    const isOpen = to === undefined || to === turnId(turns, turns.length - 1)
    if (interview.status !== "awaiting_answer" || !isOpen) {
      throw new ConvexError({
        code: "not_awaiting",
        message: "No question is waiting for an answer",
      })
    }
    await ctx.db.patch(id, {
      turns: [...leaveOut(turns), { role: "user", answer }],
      status: "thinking",
      askedBy,
      lastError: undefined,
    })
  },
})

/**
 * Phase 1 without an answer: the first turn, or again after an error, or after
 * the model was asked and nothing ever came back.
 */
export const retry = mutation({
  args: { id: v.id("interviews"), askedBy: v.optional(v.string()) },
  handler: async (ctx, { id, askedBy }) => {
    const { status } = await ownedInterview(ctx, id)
    if (status !== "error" && status !== "thinking") {
      throw new ConvexError({ code: "not_error", message: "Nothing to retry" })
    }
    const change = { status: "thinking", lastError: undefined } as const
    await ctx.db.patch(id, { ...change, askedBy })
  },
})

/**
 * Change an earlier answer: drop that answer and everything after it, so the
 * question before it is current again. Briefs written from the old answers
 * are removed. The client rebases to the canvas next, then sends the new
 * answer through the normal step.
 */
export const rewind = mutation({
  args: { id: v.id("interviews"), turnIndex: v.number() },
  handler: async (ctx, { id, turnIndex }) => {
    const interview = await ownedInterview(ctx, id)
    if (interview.status === "thinking") {
      throw new ConvexError({
        code: "busy",
        message: "Wait for the current question",
      })
    }
    const target = interview.turns[turnIndex]
    const before = interview.turns[turnIndex - 1]
    if (
      !target ||
      target.role !== "user" ||
      !before ||
      before.role !== "assistant" ||
      before.kind !== "question"
    ) {
      throw new ConvexError({ code: "not_answer", message: "Not an answer" })
    }
    const briefs = await ctx.db
      .query("briefs")
      .withIndex("by_interview_and_createdAt", (q) => q.eq("interviewId", id))
      .collect()
    for (const brief of briefs) await ctx.db.delete(brief._id)
    await ctx.db.patch(id, {
      // What it changed in the drawing then is not done again.
      turns: leaveOut(interview.turns.slice(0, turnIndex)),
      status: "awaiting_answer",
      lastError: undefined,
    })
  },
})

/** The Enough link: ends the interview without a model round-trip. */
export const finish = mutation({
  args: { id: v.id("interviews") },
  handler: async (ctx, { id }) => {
    const interview = await ownedInterview(ctx, id)
    if (interview.status === "done") return
    await ctx.db.patch(id, {
      status: "done",
      lastError: undefined,
      turns: [
        ...leaveOut(interview.turns),
        {
          role: "assistant",
          kind: "done",
          summary:
            "The author ended the interview early; unresolved points go under Open questions.",
        },
      ],
    })
  },
})

/** Does the interview still wait for what this request brought? */
const waitsFor = (
  interview: Doc<"interviews"> | null,
  askedBy: string | undefined
): interview is Doc<"interviews"> =>
  interview?.status === "thinking" && interview.askedBy === askedBy

/** Phase 3 of a turn, called by the action once the model has answered. */
export const appendAssistantTurn = internalMutation({
  args: {
    id: v.id("interviews"),
    turn: assistantTurn,
    askedBy: v.optional(v.string()),
  },
  handler: async (ctx, { id, turn, askedBy }) => {
    const interview = await ctx.db.get(id)
    if (!waitsFor(interview, askedBy)) return
    const added =
      turn.kind === "done" ? turn : { ...turn, id: crypto.randomUUID() }
    await ctx.db.patch(id, {
      turns: [...interview.turns, added],
      status: turn.kind === "done" ? "done" : "awaiting_answer",
      lastError: undefined,
    })
  },
})

/** A picture of the drawing that the interview is about, unless that moved on. */
export const setPicture = mutation({
  args: {
    id: v.id("interviews"),
    sceneHash: v.string(),
    pngFileId: v.id("_storage"),
  },
  handler: async (ctx, { id, sceneHash, pngFileId }) => {
    const interview = await ownedInterview(ctx, id)
    if (interview.sceneHash !== sceneHash) {
      await deleteFile(ctx, pngFileId)
      return
    }
    await requireFree(ctx, pngFileId, id)
    await ctx.db.patch(id, { pngFileId })
    if (interview.pngFileId) await deleteFile(ctx, interview.pngFileId)
  },
})

/**
 * Pin the interview to the drawing as it is now: hash, graph and PNG. Tabs from
 * before decisions came with the drawing (`saveScene`) also report a change
 * they made this way, and name it.
 */
export const rebase = mutation({
  args: {
    id: v.id("interviews"),
    sceneHash: v.string(),
    graph: v.string(),
    pngFileId: v.optional(v.id("_storage")),
    turnIndex: v.optional(v.number()),
  },
  handler: async (ctx, { id, sceneHash, graph, pngFileId, turnIndex }) => {
    const interview = await ownedInterview(ctx, id)
    if (pngFileId) await requireFree(ctx, pngFileId, id)
    await ctx.db.patch(id, {
      sceneHash,
      graph,
      ...(pngFileId ? { pngFileId } : {}),
      ...(turnIndex !== undefined && {
        turns: markChange(interview.turns, true, turnIndex),
      }),
    })
    if (pngFileId && interview.pngFileId)
      await deleteFile(ctx, interview.pngFileId)
  },
})

/** An undo by a tab from before decisions came with the drawing. */
export const rejectEdit = mutation({
  args: { id: v.id("interviews"), turnIndex: v.optional(v.number()) },
  handler: async (ctx, { id, turnIndex }) => {
    const interview = await ownedInterview(ctx, id)
    await ctx.db.patch(id, {
      turns: markChange(interview.turns, false, turnIndex),
    })
  },
})

type Turns = Doc<"interviews">["turns"]
type Change = Extract<Turns[number], { applied?: boolean }>

const hasChange = (t: Turns[number] | undefined): t is Change =>
  t?.role === "assistant" &&
  (t.kind === "edit" ||
    t.kind === "sketch" ||
    (t.kind === "question" && !!t.ops?.length))

/** Record whether the change carried by a turn (default: the last one) is in the drawing. */
function markChange(turns: Turns, applied: boolean, turnIndex?: number): Turns {
  const i = turnIndex ?? turns.length - 1
  const t = turns[i]
  if (!hasChange(t)) return turns
  return [...turns.slice(0, i), { ...t, applied }, ...turns.slice(i + 1)]
}

/**
 * The interview goes on, and the drawing that the server has is without the
 * change. So it is left out, until a version comes that has it.
 */
const leaveOut = (turns: Turns) => {
  const last = turns[turns.length - 1]
  return hasChange(last) && last.applied === undefined
    ? markChange(turns, false)
    : turns
}

const placeOf = (interview: Doc<"interviews">, turn: string) =>
  interview.turns.findIndex((_, i) => turnId(interview.turns, i) === turn)

/**
 * Can the page make these changes again, in a version without them? Not once
 * the interview went on from one, unless the drawing got that one before.
 */
export async function canMakeAgain(
  ctx: MutationCtx,
  decided: Infer<typeof decision>[]
): Promise<boolean> {
  for (const { interview: id, turn, wentOn } of decided) {
    if (!wentOn) continue
    const interview = await ctx.db.get(id)
    const said = interview?.turns[placeOf(interview, turn)]
    if (!hasChange(said) || !said.applied) return false
  }
  return true
}

/** A version of this drawing was taken: what is in it, its interviews say. */
export async function recordDecisions(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  decided: Infer<typeof decision>[]
) {
  for (const { interview: id, turn, made } of decided) {
    const interview = await ctx.db.get(id)
    if (interview?.projectId !== projectId) continue
    const at = placeOf(interview, turn)
    // Gone when the person went back to a question before it.
    if (at < 0) continue
    await ctx.db.patch(id, { turns: markChange(interview.turns, made, at) })
  }
}

/** A picture that was sent only to be redrawn. False when it is in use. */
export const discardPng = internalMutation({
  args: { id: v.id("_storage") },
  handler: (ctx, { id }) => deleteFile(ctx, id),
})

export const setError = internalMutation({
  args: {
    id: v.id("interviews"),
    code: errorCode,
    askedBy: v.optional(v.string()),
  },
  handler: async (ctx, { id, code, askedBy }) => {
    if (!waitsFor(await ctx.db.get(id), askedBy)) return
    await ctx.db.patch(id, { status: "error", lastError: code })
  },
})
