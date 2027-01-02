"use client"

import { getSceneVersion, serializeAsJSON } from "@excalidraw/excalidraw"
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types"
import { useMutation } from "convex/react"
import { ConvexError } from "convex/values"
import * as React from "react"

import { api } from "@/convex/_generated/api"
import type { Id } from "@/convex/_generated/dataModel"
import {
  createAutosave,
  saveLeftWork,
  type Autosave,
  type Canvas,
} from "@/lib/autosave"
import { openDrawings } from "@/lib/open-drawings"
import { sceneTitle } from "@/lib/scene-title"
import { sceneStore, type SceneCopy } from "@/lib/scene-store"
import {
  hashScene,
  serializeScene,
  type SerializedScene,
} from "@/lib/serializer"

export type Snapshot = {
  elements: readonly ExcalidrawElement[]
  appState: Partial<AppState>
  files: BinaryFiles
}

export type DrawingOwner = Autosave<Snapshot, SerializedScene>

/**
 * Connects the canvas to the owner of its unsaved work (lib/autosave.ts).
 * `sceneFileId` is the version the server has.
 */
export function useAutosave(
  projectId: Id<"projects">,
  sceneFileId: string | undefined,
  canvas: Canvas<Snapshot>
) {
  const generateUploadUrl = useMutation(api.projects.generateUploadUrl)
  const saveScene = useMutation(api.projects.saveScene)

  const [create] = React.useState(
    () =>
      (
        mirror: ReturnType<ReturnType<typeof sceneStore>["copiesOf"]>,
        onSettled: (id: string) => void
      ) =>
        createAutosave<Snapshot, SerializedScene>({
          id: projectId,
          version: (s) => getSceneVersion(s.elements),
          toJson: (s) =>
            serializeAsJSON(s.elements, s.appState, s.files, "local"),
          toScene: (s) => serializeScene(s.elements),
          hash: (scene) => hashScene(scene.text),
          upload: async (json) => {
            const res = await fetch(await generateUploadUrl(), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: json,
            })
            if (!res.ok) throw new Error(`upload failed: ${res.status}`)
            const { storageId } = (await res.json()) as { storageId: string }
            return storageId
          },
          commit: (
            { file, basedOn, sceneHash, drawn, decided },
            { elements }
          ) =>
            saveScene({
              id: projectId,
              storageId: file as Id<"_storage">,
              basedOn: basedOn as (Id<"_storage"> | null)[],
              sceneHash,
              drawn,
              decided: decided.map(({ interview, ...change }) => ({
                interview: interview as Id<"interviews">,
                ...change,
              })),
              suggestedName: sceneTitle(elements) ?? undefined,
            }),
          mirror,
          isGone: (err) =>
            err instanceof ConvexError && err.data?.code === "not_found",
          onRescued: openDrawings.rescued,
          onSettled,
        })
  )
  const [autosave] = React.useState(() =>
    openDrawings.get<DrawingOwner>(projectId, () =>
      create(sceneStore(), openDrawings.release)
    )
  )
  const { status, scene, sceneHash, savedIn, outdated } =
    React.useSyncExternalStore(autosave.subscribe, autosave.getState)

  React.useEffect(() => {
    openDrawings.keep(projectId, autosave)
    autosave.resume(canvas)
    // Until the canvas says that it has loaded.
    autosave.setBusy(true)
    // The page going away leaves no time to upload, but this browser can keep it.
    const onVisibility = () =>
      document.visibilityState === "hidden" && autosave.persist()
    window.addEventListener("beforeunload", autosave.persist)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.removeEventListener("beforeunload", autosave.persist)
      document.removeEventListener("visibilitychange", onVisibility)
      autosave.close()
    }
  }, [autosave, canvas, projectId])

  // A tab that was closed right after an edit: this one saves that, and then
  // shows it as any other newer version.
  React.useEffect(() => {
    const left = new AbortController()
    const { signal } = left
    const save = (copy: SceneCopy, of: string) => {
      const { elements, appState, files } = JSON.parse(copy.json) as Snapshot
      const { basedOn, drawn = true, decided = [] } = copy
      return saveLeftWork(
        (onSettled) => create(sceneStore().copiesOf(of), onSettled),
        [{ elements, appState, files }, true, basedOn, { drawn, decided }],
        signal
      )
    }
    sceneStore().watchOthers(projectId, save, signal)
    return () => left.abort()
  }, [create, projectId])

  React.useEffect(
    () => autosave.serverHas(sceneFileId ?? null),
    [autosave, sceneFileId]
  )

  /** Excalidraw's onChange: fires on every pointer move. */
  const onChange = React.useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles
    ) => autosave.edited({ elements, appState, files }),
    [autosave]
  )

  return {
    onChange,
    status,
    scene,
    sceneHash,
    savedIn,
    outdated,
    owner: autosave,
  }
}
