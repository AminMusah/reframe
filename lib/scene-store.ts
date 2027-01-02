/**
 * The files on the server whose work is in a drawing; null is the empty one it
 * starts as. Every save makes a new file, so another id is another version, also
 * when only a colour differs. More than one while it is not known whether a
 * save arrived.
 */
export type BasedOn = (string | null)[]

/**
 * localStorage mirror of a project's scene. Written on every autosave tick so a
 * reload is instant and a failed upload loses nothing; `dirty` stays true until
 * Convex has confirmed the upload.
 */
export type SceneMirror = {
  json: string
  /**
   * Written together with the drawing, never apart from it: another drawing's
   * note would let a save replace work it does not have. Records from before
   * this existed have none.
   */
  basedOn?: BasedOn
  dirty: boolean
  savedAt: number
}

const key = (projectId: string) => `reframe:scene:${projectId}`

export function readMirror(projectId: string): SceneMirror | null {
  try {
    const raw = localStorage.getItem(key(projectId))
    return raw ? (JSON.parse(raw) as SceneMirror) : null
  } catch {
    return null
  }
}

/** False when this browser has no room, or keeps nothing. */
export function writeMirror(projectId: string, mirror: SceneMirror): boolean {
  try {
    localStorage.setItem(key(projectId), JSON.stringify(mirror))
    return true
  } catch {
    return false
  }
}

/** Work of `json` may be on the server as one of these files from now on. */
export function noteMirror(
  projectId: string,
  json: string,
  basedOn: BasedOn
): void {
  const mirror = readMirror(projectId)
  if (mirror?.json === json) writeMirror(projectId, { ...mirror, basedOn })
}

/** The server has `json`. Anything written here since then is newer and stays dirty. */
export function confirmMirror(
  projectId: string,
  json: string,
  savedAs: string
): void {
  const mirror = readMirror(projectId)
  if (mirror?.json !== json) return
  // A copy that cannot be marked as saved would pass for newer work later.
  if (!writeMirror(projectId, { ...mirror, basedOn: [savedAs], dirty: false }))
    clearMirror(projectId)
}

/** With `json`: only if that is what is there, and not another tab's work. */
export function clearMirror(projectId: string, json?: string): void {
  try {
    if (json !== undefined && readMirror(projectId)?.json !== json) return
    localStorage.removeItem(key(projectId))
  } catch {
    // Storage may be unavailable; nothing to clear then.
  }
}

/** Every mirrored scene — after the account (and its drawings) is deleted. */
export function clearAllMirrors(): void {
  try {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("reframe:scene:")) localStorage.removeItem(k)
    }
  } catch {
    // Storage may be unavailable; nothing to clear then.
  }
}
