import type { Doc } from "@/convex/_generated/dataModel"

import type { Autosave } from "./autosave"
import type { Decision } from "./scene-store"

/**
 * What the interviewer wants to change in the drawing. The page that the answer
 * was given on makes it, at once and on its canvas, and it is saved like an
 * edit by hand (`change` in lib/autosave.ts). Other pages follow the drawing.
 */

type Turn = Doc<"interviews">["turns"][number]
export type ChangeTurn = Extract<Turn, { text: string; kind: string }>

/** So long before another page offers to do it, should the first be gone. */
export const OFFER_MS = 10_000

/**
 * The change that came with the latest turn: ops attached to a question, a
 * standalone edit, or a sketch. `key` is how many turns there are.
 */
export function changeAsked(
  interview: Pick<Doc<"interviews">, "status" | "turns"> | null | undefined
): { turn: ChangeTurn; key: number } | null {
  const turn = interview?.turns.at(-1)
  return interview?.status === "awaiting_answer" &&
    turn?.role === "assistant" &&
    (turn.kind === "edit" ||
      turn.kind === "sketch" ||
      (turn.kind === "question" && !!turn.ops?.length))
    ? { turn, key: interview.turns.length }
    : null
}

/** Which change it is, wherever the decision about it goes. */
export const changeOf = (
  interview: string,
  { turn, key }: { turn: ChangeTurn; key: number }
): Omit<Decision, "made"> => ({ interview, turn: key - 1, text: turn.text })

/**
 * Is that the change to talk about now? The one that came with the latest turn,
 * or else the standalone edit just before a question: Undo is offered until the
 * next answer.
 */
export function isCurrent(
  made: { of: Omit<Decision, "made">; kind: string },
  interview: Pick<Doc<"interviews">, "_id" | "status" | "turns">
): boolean {
  if (made.of.interview !== interview._id) return false
  const asked = changeAsked(interview)
  return asked
    ? asked.key === made.of.turn + 1
    : made.kind === "edit" && made.of.turn + 3 === interview.turns.length
}

type Asked = { turn: ChangeTurn; key: number }
type Owner = Pick<Autosave<unknown, unknown>, "decided" | "getState">

/** Nobody has made it or undone it, as far as the server and this page know. */
export const isUndecided = (
  owner: Pick<Owner, "decided">,
  interview: string,
  asked: Asked
): boolean =>
  asked.turn.applied === undefined &&
  owner.decided(changeOf(interview, asked)) === undefined

/**
 * Is it still the change that waits to be made, and can it be made on this
 * canvas now? Asked right before, since work may have gone on meanwhile.
 */
export function canMake(
  owner: Owner,
  latest: Doc<"interviews"> | null | undefined,
  interview: string,
  key: number
): boolean {
  const now = changeAsked(latest)
  return (
    latest?._id === interview &&
    now?.key === key &&
    isUndecided(owner, interview, now) &&
    owner.getState().ready
  )
}
