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
import { clearMirror, confirmMirror, writeMirror } from "@/lib/scene-store"
import {
  hashScene,
  serializeScene,
  type SerializedScene,
} from "@/lib/serializer"

type Snapshot = {
  elements: readonly ExcalidrawElement[]
  appState: Partial<AppState>
  files: BinaryFiles
}

/** Connects the canvas to the owner of its unsaved work (lib/autosave.ts). */
export function useAutosave(projectId: Id<"projects">) {
  const generateUploadUrl = useMutation(api.projects.generateUploadUrl)
  const saveScene = useMutation(api.projects.saveScene)

  const [autosave] = React.useState(() =>
    openDrawings.get<Autosave<Snapshot, SerializedScene>>(projectId, () =>
      createAutosave<Snapshot, SerializedScene>({
        version: (s) => getSceneVersion(s.elements),
        toJson: (s) =>
          serializeAsJSON(s.elements, s.appState, s.files, "local"),
        toScene: (s) => serializeScene(s.elements),
        hash: (scene) => hashScene(scene.text),
        upload: async ({ json, sceneHash }, { elements }) => {
          const res = await fetch(await generateUploadUrl(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: json,
          })
          if (!res.ok) throw new Error(`upload failed: ${res.status}`)
          const { storageId } = (await res.json()) as {
            storageId: Id<"_storage">
          }
          await saveScene({
            id: projectId,
            storageId,
            sceneHash,
            suggestedName: sceneTitle(elements) ?? undefined,
          })
        },
        mirror: {
          keep: (json) =>
            writeMirror(projectId, {
              json,
              sceneHash: "",
              dirty: true,
              savedAt: Date.now(),
            }),
          confirm: (json, sceneHash) =>
            confirmMirror(projectId, json, sceneHash),
          clear: () => clearMirror(projectId),
        },
        isGone: (err) =>
          err instanceof ConvexError && err.data?.code === "not_found",
        onSettled: () => openDrawings.release(projectId),
      })
    )
  )
  const { status, scene, sceneHash } = React.useSyncExternalStore(
    autosave.subscribe,
    autosave.getState
  )

  React.useEffect(() => {
    openDrawings.keep(projectId, autosave)
    autosave.resume()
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
  }, [autosave, projectId])

  const prime = React.useCallback(
    (
      data: {
        elements?: readonly ExcalidrawElement[] | null
        appState?: Partial<AppState> | null
        files?: BinaryFiles | null
      } | null,
      dirty: boolean
    ) =>
      autosave.prime(
        {
          elements: data?.elements ?? [],
          appState: data?.appState ?? {},
          files: data?.files ?? {},
        },
        dirty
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

  return { onChange, status, scene, sceneHash, prime, held: autosave.held }
}
