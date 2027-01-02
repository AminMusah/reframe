/** Names shared by the canvas chrome and the interview panel (no Excalidraw import here: the panel is server-rendered). */
export const PANEL = "reframe"
/**
 * Every pop-up of ours carries this class. It is Excalidraw's marker: while an
 * element with it exists, a click outside its sidebar does not close the
 * sidebar. On narrow windows a click in the pop-up would close the panel.
 */
export const KEEPS_PANEL_OPEN = "Dialog"
/** Fired by ⌘/Ctrl+Enter: the panel opens and, when idle, starts the interview. */
export const GENERATE_EVENT = "reframe:generate"

// The panel is mounted only while its sidebar is open, so a shortcut pressed
// with it closed cannot be heard there. The chrome opens the panel and leaves
// this note; the panel reads it on mount.
let requestedAt = 0
export function requestGenerate() {
  requestedAt = Date.now()
  window.dispatchEvent(new CustomEvent(GENERATE_EVENT))
}
/** True once, if a request was made in the last few seconds. */
export function consumeGenerate(): boolean {
  const fresh = Date.now() - requestedAt < 5000
  requestedAt = 0
  return fresh
}

type Interview = { status: string } | null | undefined

/** No interview is under way. */
export const isIdle = (interview: Interview) =>
  !interview || interview.status === "done"

/**
 * Show the start screen: no interview yet, or a finished one whose canvas was
 * cleared (it comes back with the drawing, and "Interview again" would carry
 * its answers forward anyway).
 */
export const startsFresh = (interview: Interview, nodeCount: number) =>
  !interview || (isIdle(interview) && nodeCount === 0)
