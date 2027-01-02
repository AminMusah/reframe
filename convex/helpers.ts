// loadPng and toHistory are for the "use node" actions (Buffer); the rest is for mutations.
import { ConvexError } from "convex/values"

import type { HistoryEntry } from "../lib/llm/turn"
import type { Doc, Id } from "./_generated/dataModel"
import type { ActionCtx, MutationCtx } from "./_generated/server"

export async function loadPng(ctx: ActionCtx, id: Id<"_storage">) {
  const blob = await ctx.storage.get(id)
  if (!blob) return null
  const base64 = Buffer.from(await blob.arrayBuffer()).toString("base64")
  return { base64, mediaType: blob.type || "image/png" }
}

/** Stored turns as the interviewer said them: without who spoke, which one it is and what was decided. */
export function toHistory(turns: Doc<"interviews">["turns"]): HistoryEntry[] {
  return turns.map((t) => {
    if (t.role === "user") return { role: "user", answer: t.answer }
    if (t.kind === "done") {
      const { role, ...turn } = t
      return { role, turn }
    }
    const { role, applied, id, ...turn } = t
    return turn.kind === "question"
      ? {
          role,
          turn: { ...turn, ops: turn.ops ?? [], change: turn.change ?? null },
        }
      : { role, turn }
  })
}

/** Every short id the serializer emitted, so cited ids can be validated. */
export function graphIds(graph: string): string[] {
  return Array.from(graph.matchAll(/^\s*([a-z]\d+)\b/gm), (m) => m[1])
}

/** The drawings and interviews, of anyone, that use this file. Two say enough. */
async function usersOf(ctx: MutationCtx, file: Id<"_storage">) {
  const found = await Promise.all([
    ctx.db
      .query("projects")
      .withIndex("by_sceneFileId", (q) => q.eq("sceneFileId", file))
      .take(2),
    ctx.db
      .query("projects")
      .withIndex("by_pngFileId", (q) => q.eq("pngFileId", file))
      .take(2),
    ctx.db
      .query("interviews")
      .withIndex("by_pngFileId", (q) => q.eq("pngFileId", file))
      .take(2),
  ])
  return found.flat()
}

/**
 * Delete a stored file, unless a drawing or an interview uses it. Ids come from
 * clients, so this is the one place that deletes: let go of your own reference
 * first, then call it. False when the file is still used.
 *
 * A reference can outlive its file, and `storage.delete` throws on a missing
 * id — which must not sink the mutation around it.
 */
export async function deleteFile(
  ctx: MutationCtx,
  id: Id<"_storage">
): Promise<boolean> {
  if ((await usersOf(ctx, id)).length) return false
  try {
    await ctx.storage.delete(id)
  } catch {
    // Already gone.
  }
  return true
}

/**
 * A file that a client hands in must exist, and be one that nothing uses yet,
 * except what it is for (the same request again). Taking over another's file
 * would let the caller read it.
 */
export async function requireFree(
  ctx: MutationCtx,
  file: Id<"_storage">,
  usedBy?: Id<"projects"> | Id<"interviews">
): Promise<void> {
  if ((await usersOf(ctx, file)).some((row) => row._id !== usedBy))
    throw new ConvexError({
      code: "file_taken",
      message: "That file is already in use",
    })
  if (!(await ctx.db.system.get("_storage", file)))
    throw new ConvexError({
      code: "file_missing",
      message: "That file does not exist",
    })
}
