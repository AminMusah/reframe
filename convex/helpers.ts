// loadPng and toHistory are for the "use node" actions (Buffer); deleteFile is for mutations too.
import type { HistoryEntry } from "../lib/llm/turn"
import type { Doc, Id } from "./_generated/dataModel"
import type { ActionCtx } from "./_generated/server"

export async function loadPng(ctx: ActionCtx, id: Id<"_storage">) {
  const blob = await ctx.storage.get(id)
  if (!blob) return null
  const base64 = Buffer.from(await blob.arrayBuffer()).toString("base64")
  return { base64, mediaType: blob.type || "image/png" }
}

/** Stored turns as the interviewer said them: without who spoke and what was decided. */
export function toHistory(turns: Doc<"interviews">["turns"]): HistoryEntry[] {
  return turns.map((t) => {
    if (t.role === "user") return { role: "user", answer: t.answer }
    if (t.kind === "done") {
      const { role, ...turn } = t
      return { role, turn }
    }
    const { role, applied, ...turn } = t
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

/**
 * Delete a stored file if it still exists. A reference can outlive its file
 * (an interview PNG replaced on rebase, an old scene), and `storage.delete`
 * throws on a missing id — which must not sink the mutation around it.
 */
export async function deleteFile(
  ctx: { storage: { delete: (id: Id<"_storage">) => Promise<void> } },
  id: Id<"_storage">
): Promise<void> {
  try {
    await ctx.storage.delete(id)
  } catch {
    // Already gone.
  }
}
