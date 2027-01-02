import type { ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types"

import { readMirror, type BasedOn } from "@/lib/scene-store"

type ProjectScene = { sceneFileId?: string; sceneUrl: string | null }

export type LoadedScene = {
  data: ExcalidrawInitialDataState | null
  dirty: boolean
  /** Absent for what its owner still holds: that one knows. */
  basedOn?: BasedOn
}

/**
 * Pick the freshest copy of a scene: what its owner still holds from when it
 * was last open (lib/autosave.ts), then the local mirror when it holds unsaved
 * work or is the file the server has, otherwise the server file. What it is
 * based on comes with it, so no drawing can be paired with another's.
 *
 * Null when the server has a drawing that could not be read now. That must not
 * pass for an empty or an older one: the next edit would be saved over it.
 */
export async function loadScene(
  projectId: string,
  project: ProjectScene,
  held: { json: string; dirty: boolean } | null
): Promise<LoadedScene | null> {
  if (held) return { data: parse(held.json), dirty: held.dirty }
  const mirror = readMirror(projectId)
  if (mirror?.dirty) {
    const data = parse(mirror.json)
    const basedOn = mirror.basedOn ?? [project.sceneFileId ?? null]
    if (data) return { data, dirty: true, basedOn }
  }
  return loadSaved(projectId, project)
}

/**
 * The version the server has. For a page that is open already: unsaved work in
 * this browser is then another tab's, which saves it itself.
 */
export async function loadSaved(
  projectId: string,
  project: ProjectScene
): Promise<LoadedScene | null> {
  const mirror = readMirror(projectId)
  const server = [project.sceneFileId ?? null]
  if (
    mirror &&
    !mirror.dirty &&
    project.sceneFileId &&
    mirror.basedOn?.includes(project.sceneFileId)
  ) {
    const data = parse(mirror.json)
    if (data) return { data, dirty: false, basedOn: mirror.basedOn }
  }
  if (project.sceneUrl) {
    try {
      const res = await fetch(project.sceneUrl)
      const data = res.ok ? parse(await res.text()) : null
      return data && { data, dirty: false, basedOn: server }
    } catch {
      return null // Offline.
    }
  }
  return {
    data: mirror ? parse(mirror.json) : null,
    dirty: false,
    basedOn: server,
  }
}

const LOAD_AGAIN_MS = 3000

/** Tries until it is there. Null once the drawing was left: nobody may use it. */
export async function keepLoading<Loaded>(
  load: () => Promise<Loaded | null>,
  hasLeft: () => boolean,
  onWait: () => void
): Promise<Loaded | null> {
  while (!hasLeft()) {
    const loaded = await load()
    if (hasLeft()) return null
    if (loaded) return loaded
    onWait()
    await new Promise((r) => setTimeout(r, LOAD_AGAIN_MS))
  }
  return null
}

function parse(json: string): ExcalidrawInitialDataState | null {
  try {
    const { elements, appState, files } = JSON.parse(json)
    if (!Array.isArray(elements)) return null
    // Only restore what should survive a reload; the rest of AppState is session state.
    const { viewBackgroundColor, scrollX, scrollY, zoom } = appState ?? {}
    return {
      elements,
      appState: { viewBackgroundColor, scrollX, scrollY, zoom },
      files,
    }
  } catch {
    return null
  }
}
