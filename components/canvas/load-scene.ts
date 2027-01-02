import type { ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types"

import { readMirror } from "@/lib/scene-store"

type ProjectScene = { sceneHash?: string; sceneUrl: string | null }

/**
 * Pick the freshest copy of a scene: what its owner still holds from when it
 * was last open (lib/autosave.ts), then the local mirror when it holds unsaved
 * work or matches the server hash, otherwise the server file.
 *
 * Null when the server has a drawing that could not be read now. That must not
 * pass for an empty or an older one: the next edit would be saved over it.
 */
export async function loadScene(
  projectId: string,
  project: ProjectScene,
  held: { json: string; dirty: boolean } | null
): Promise<{ data: ExcalidrawInitialDataState | null; dirty: boolean } | null> {
  if (held) return { data: parse(held.json), dirty: held.dirty }
  const mirror = readMirror(projectId)
  if (mirror && (mirror.dirty || mirror.sceneHash === project.sceneHash)) {
    const data = parse(mirror.json)
    if (data) return { data, dirty: mirror.dirty }
  }
  if (project.sceneUrl) {
    try {
      const res = await fetch(project.sceneUrl)
      const data = res.ok ? parse(await res.text()) : null
      return data && { data, dirty: false }
    } catch {
      return null // Offline.
    }
  }
  return { data: mirror ? parse(mirror.json) : null, dirty: false }
}

function parse(json: string): ExcalidrawInitialDataState | null {
  try {
    const { elements, appState, files } = JSON.parse(json)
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
