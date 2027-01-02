import type { Autosave } from "./autosave"

/**
 * How a page makes what the interviewer wants to change in the drawing, or
 * undoes it. Every page that has the interview open tries; the server takes one
 * (`changeDrawing`), and the others follow the drawing (lib/autosave.ts).
 */

/** The page that the answer was given on goes first, since it can undo. */
export const OTHERS_WAIT_MS = 2000
/** So long for whoever made a change to go on with the interview. */
export const GO_ON_MS = 10_000
const LOOK_AGAIN_MS = 250
const TRY_AGAIN_MS = 5000

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// Of the page, and not of the panel: that is there only while it is open.
let asked: { interview: string; turns: number } | null = null
/** This page sends an answer; the next turn makes it so many. */
export const askingFor = (interview: string, turns: number) =>
  void (asked = { interview, turns })
export const askedHere = (interview: string, turns: number) =>
  asked?.interview === interview && asked.turns === turns

/**
 * Waits until the canvas shows the version the server has, with nothing unsaved.
 * False when that takes too long: no connection, or no room for the work here.
 */
export async function untilCurrent(
  owner: Pick<Autosave<unknown, unknown>, "flush" | "isCurrent">,
  ms = 15_000
): Promise<boolean> {
  owner.flush()
  for (let waited = 0; waited < ms; waited += LOOK_AGAIN_MS) {
    if (owner.isCurrent()) return true
    await wait(LOOK_AGAIN_MS)
  }
  return owner.isCurrent()
}

/**
 * Tries until the server takes it from this page, or `isOver`: another page made
 * it, or it is not wanted any more.
 */
export async function makeChange<Snapshot, Scene>({
  owner,
  make,
  commit,
  isOver,
  onTrouble,
}: {
  owner: Pick<Autosave<Snapshot, Scene>, "flush" | "isCurrent" | "change">
  make: Parameters<Autosave<Snapshot, Scene>["change"]>[0]
  commit: Parameters<Autosave<Snapshot, Scene>["change"]>[1]
  isOver: () => boolean
  onTrouble?: (err: unknown) => void
}): Promise<boolean> {
  owner.flush()
  while (!isOver()) {
    try {
      if (owner.isCurrent() && (await owner.change(make, commit))) return true
      await wait(LOOK_AGAIN_MS)
    } catch (err) {
      onTrouble?.(err)
      await wait(TRY_AGAIN_MS)
    }
  }
  return false
}
