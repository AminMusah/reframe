import type { ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types"

import {
  sceneStore,
  type BasedOn,
  type SceneStore,
  type Work,
} from "@/lib/scene-store"

type ProjectScene = { sceneFileId?: string; sceneUrl: string | null }

/** The version the server has. */
export type SavedScene = {
  data: ExcalidrawInitialDataState | null
  basedOn: BasedOn
}
export type LoadedScene = {
  data: ExcalidrawInitialDataState | null
  dirty: boolean
  /** Absent for what its owner still holds: that one knows. */
  basedOn?: BasedOn
  work?: Work
}

/**
 * Pick the freshest copy of a scene: what its owner still holds from when it
 * was last open (lib/autosave.ts), then unsaved work that this browser keeps
 * and no other page looks after, otherwise the version the server has. What it
 * is based on comes with it, so no drawing can be paired with another's.
 *
 * Null when the server has a drawing that could not be read now. That must not
 * pass for an empty or an older one: the next edit would be saved over it.
 */
export async function loadScene(
  projectId: string,
  project: ProjectScene,
  held: { json: string; dirty: boolean } | null,
  store: SceneStore = sceneStore()
): Promise<LoadedScene | null> {
  if (held) return { data: parse(held.json), dirty: held.dirty }
  const left = await store.takeLeft(projectId)
  const data = left && parse(left.json)
  if (data) {
    const { basedOn, drawn = true, decided = [] } = left
    return {
      data,
      dirty: true,
      basedOn: basedOn ?? [project.sceneFileId ?? null],
      work: { drawn, decided },
    }
  }
  const saved = await loadSaved(projectId, project, store)
  return saved && { ...saved, dirty: false }
}

/** The version the server has; from this browser when it is here. */
export async function loadSaved(
  projectId: string,
  project: ProjectScene,
  store: SceneStore = sceneStore()
): Promise<SavedScene | null> {
  const copy = store.saved(projectId)
  const basedOn = [project.sceneFileId ?? null]
  if (project.sceneFileId && copy?.basedOn?.includes(project.sceneFileId)) {
    const data = parse(copy.json)
    if (data) return { data, basedOn: copy.basedOn }
  }
  if (project.sceneUrl) {
    try {
      const res = await fetch(project.sceneUrl)
      const data = res.ok ? parse(await res.text()) : null
      return data && { data, basedOn }
    } catch {
      return null // Offline.
    }
  }
  return { data: copy && parse(copy.json), basedOn }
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
