/**
 * localStorage mirror of a project's scene. Written on every autosave tick so a
 * reload is instant and a failed upload loses nothing; `dirty` stays true until
 * Convex has confirmed the upload.
 */
export type SceneMirror = {
  json: string
  /**
   * The file on the server that this is a copy of. Every save makes a new file,
   * so another id is another drawing, also when only a colour differs.
   */
  savedAs?: string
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

/** The server has `json`. Anything written here since then is newer and stays dirty. */
export function confirmMirror(
  projectId: string,
  json: string,
  savedAs: string
): void {
  const mirror = readMirror(projectId)
  if (mirror?.json !== json) return
  // A copy that cannot be marked as saved would pass for newer work later.
  if (!writeMirror(projectId, { ...mirror, savedAs, dirty: false }))
    clearMirror(projectId)
}

export function clearMirror(projectId: string): void {
  try {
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
