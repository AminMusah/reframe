import type { Doc } from "../convex/_generated/dataModel"

import type { Autosave } from "./autosave"
import type { Decision } from "./scene-store"

/**
 * What the interviewer wants to change in the drawing. The page that the answer
 * was given on makes it, at once and on its canvas, and it is saved like an
 * edit by hand (`change` in lib/autosave.ts). Other pages follow the drawing.
 */

type Interview = Doc<"interviews">
type Turns = Interview["turns"]
export type ChangeTurn = Extract<Turns[number], { text: string; kind: string }>

/** So long before another page offers to do it, should the first be gone. */
export const OFFER_MS = 10_000

/**
 * Which turn of the interviewer it is. Never by its place or its words alone:
 * after going back to an earlier question, another one can have both.
 *
 * Turns stored before they had an id go by both. That is safe: every turn that
 * is added now has an id, which has no colon, so only that old turn itself can
 * go by such a name.
 */
export function turnId(turns: Turns, at: number): string | undefined {
  const turn = turns[at]
  if (turn?.role !== "assistant" || turn.kind === "done") return undefined
  return turn.id ?? `${at}:${turn.text}`
}

/** A turn that wants the drawing changed. */
export type Asked = { turn: ChangeTurn; id: string }

/**
 * The change that came with the latest turn: ops attached to a question, a
 * standalone edit, or a sketch.
 */
export function changeAsked(
  interview: Pick<Interview, "status" | "turns"> | null | undefined
): Asked | null {
  if (interview?.status !== "awaiting_answer") return null
  const last = interview.turns.length - 1
  const turn = interview.turns[last]
  const id = turnId(interview.turns, last)
  return id !== undefined &&
    turn.role === "assistant" &&
    (turn.kind === "edit" ||
      turn.kind === "sketch" ||
      (turn.kind === "question" && !!turn.ops?.length))
    ? { turn, id }
    : null
}

/** Which change it is, wherever the decision about it goes. */
export type ChangeId = Omit<Decision, "made">
export const changeOf = (interview: string, { id }: Asked): ChangeId => ({
  interview,
  turn: id,
})
export const isSame = (a: ChangeId, b: ChangeId) =>
  a.interview === b.interview && a.turn === b.turn

/**
 * Is that the change to talk about now? The one that came with the latest turn,
 * or else the standalone edit just before a question: Undo is offered until the
 * next answer.
 */
export function isCurrent(
  made: { of: ChangeId; kind: string },
  interview: Pick<Interview, "_id" | "status" | "turns">
): boolean {
  const { _id, turns } = interview
  if (made.of.interview !== _id) return false
  const asked = changeAsked(interview)
  return asked
    ? asked.id === made.of.turn
    : made.kind === "edit" && turnId(turns, turns.length - 3) === made.of.turn
}

type Owner = Pick<Autosave<unknown, unknown>, "decided" | "getState">

/**
 * Is the change in the drawing? Undefined while nobody has made it or undone
 * it. What was done on this page comes before what the server has heard of it.
 */
export const isMade = (
  owner: Pick<Owner, "decided"> | undefined,
  interview: string,
  asked: Asked
): boolean | undefined =>
  owner?.decided(changeOf(interview, asked)) ?? asked.turn.applied

/**
 * Is it still the change that waits to be made, and can it be made on this
 * canvas now? Asked right before, since work may have gone on meanwhile.
 */
export function canMake(
  owner: Owner,
  latest: Interview | null | undefined,
  of: ChangeId
): boolean {
  const now = changeAsked(latest)
  return (
    !!now &&
    isSame(changeOf(latest!._id, now), of) &&
    isMade(owner, of.interview, now) === undefined &&
    owner.getState().ready
  )
}

/** Where in the interview the answer to that question is, if it still is. */
export function answerTo(turns: Turns, question: string | null): number | null {
  const at = turns.findIndex(
    (turn, i) => turn.role === "user" && turnId(turns, i - 1) === question
  )
  return at < 0 ? null : at
}

const redrawn = new Map<string, Promise<unknown>>()
/**
 * What the model drew for this change. It is paid for, so it is asked for once:
 * should a newer version arrive, the same is drawn in that one. Only a failure
 * is forgotten, so that it can be tried again.
 */
export function drawnOnce<Sketch>(
  { interview, turn }: ChangeId,
  ask: () => Promise<Sketch>
): Promise<Sketch> {
  const key = `${interview} ${turn}`
  const known = redrawn.get(key) as Promise<Sketch> | undefined
  if (known) return known
  const sketch = ask()
  redrawn.set(key, sketch)
  sketch.catch(() => redrawn.delete(key))
  return sketch
}
