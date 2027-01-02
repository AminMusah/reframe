"use client"

import { getSceneVersion, serializeAsJSON } from "@excalidraw/excalidraw"
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types"
import { useMutation } from "convex/react"
import { ConvexError } from "convex/values"
import * as React from "react"

import { api } from "@/convex/_generated/api"
import type { Id } from "@/convex/_generated/dataModel"
import { createAutosave, type Autosave } from "@/lib/autosave"
import { openDrawings } from "@/lib/open-drawings"
import { sceneTitle } from "@/lib/scene-title"
import {
  clearMirror,
  confirmMirror,
  noteMirror,
  writeMirror,
  type BasedOn,
} from "@/lib/scene-store"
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
 * `sceneFileId` is the version the server has; `show` puts a drawing on the
 * canvas and gives it back as it is there.
 */
export function useAutosave(
  projectId: Id<"projects">,
  sceneFileId: string | undefined,
  show: (snapshot: Snapshot) => Snapshot
) {
  const generateUploadUrl = useMutation(api.projects.generateUploadUrl)
  const saveScene = useMutation(api.projects.saveScene)

  const [autosave] = React.useState(() =>
    openDrawings.get<DrawingOwner>(projectId, () =>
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
        commit: ({ file, basedOn, sceneHash }, { elements }) =>
          saveScene({
            id: projectId,
            storageId: file as Id<"_storage">,
            basedOn: basedOn as (Id<"_storage"> | null)[],
            sceneHash,
            suggestedName: sceneTitle(elements) ?? undefined,
          }),
        mirror: {
          keep: (id, json, basedOn) =>
            writeMirror(id, {
              json,
              basedOn,
              dirty: true,
              savedAt: Date.now(),
            }),
          note: noteMirror,
          confirm: confirmMirror,
          clear: clearMirror,
        },
        isGone: (err) =>
          err instanceof ConvexError && err.data?.code === "not_found",
        onRescued: openDrawings.rescued,
        onSettled: openDrawings.release,
      })
    )
  )
  const { status, scene, sceneHash, savedIn, outdated } =
    React.useSyncExternalStore(autosave.subscribe, autosave.getState)

  React.useEffect(() => {
    openDrawings.keep(projectId, autosave)
    autosave.resume(show)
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
  }, [autosave, projectId, show])

  React.useEffect(
    () => autosave.serverHas(sceneFileId ?? null),
    [autosave, sceneFileId]
  )

  const prime = React.useCallback(
    (
      data: {
        elements?: readonly ExcalidrawElement[] | null
        appState?: Partial<AppState> | null
        files?: BinaryFiles | null
      } | null,
      dirty: boolean,
      basedOn?: BasedOn
    ) =>
      autosave.prime(
        {
          elements: data?.elements ?? [],
          appState: data?.appState ?? {},
          files: data?.files ?? {},
        },
        dirty,
        basedOn
      ),
    [autosave]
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
    prime,
    owner: autosave,
  }
}
