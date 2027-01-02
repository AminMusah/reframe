"use client"

import {
  CaptureUpdateAction,
  Excalidraw,
  restoreElements,
  Sidebar,
  useHandleLibrary,
} from "@excalidraw/excalidraw"
import "@excalidraw/excalidraw/index.css"
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types"
import { FolderOpenIcon, SparklesIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTheme } from "next-themes"
import * as React from "react"

import type { Id } from "@/convex/_generated/dataModel"
import {
  useAutosave,
  type DrawingOwner,
  type Snapshot,
} from "@/hooks/use-autosave"
import type { SaveStatus } from "@/lib/autosave"
import { libraryAdapter } from "@/lib/library-store"
import type { SerializedScene } from "@/lib/serializer"

import { AccountAvatar } from "@/components/account-menu"
import { Logo } from "@/components/logo"
import { PANEL } from "@/lib/panel"
import { DrawingsList } from "@/components/project-menu"
import { applyEdit } from "@/lib/edits/apply"
import { NEW_ARROWS } from "@/lib/edits/route"
import { serializeScene } from "@/lib/serializer"

import { Chrome, type ChromeDialog } from "./chrome"
import { keepLoading, loadSaved, loadScene } from "./load-scene"
import { RescuedNote } from "./rescued-note"

export { PANEL }
/**
 * The canvas is the app's white ground; the grey panels float on it with no
 * border or shadow. Excalidraw inverts it itself in dark mode.
 */
const CANVAS_BG = "#ffffff"
const DRAWINGS = "drawings"

export type CanvasProps = {
  projectId: Id<"projects">
  project: { name: string; sceneFileId?: string; sceneUrl: string | null }
  /** The interview panel, rendered inside Excalidraw's sidebar slot. */
  panel: React.ReactNode
  /** Open the panel as soon as the canvas is ready (an interview is underway). */
  panelOpen: boolean
  /** Shown on the panel trigger while it is closed, e.g. "Question 4". */
  panelBadge?: string | null
  onStatus?: (status: SaveStatus) => void
  onScene?: (scene: SerializedScene | null, sceneHash: string | null) => void
  onApi?: (api: ExcalidrawImperativeAPI, owner: DrawingOwner) => void
  /** Another version took the place of the one that was on the canvas. */
  onReplaced?: () => void
}

/**
 * Loading, or a shape or a text is half done: drawn, typed, dragged, resized.
 * Not `cursorButton`, which stays "down" after a right click.
 */
const isBusy = (s: AppState) =>
  s.isLoading ||
  s.isResizing ||
  s.isRotating ||
  s.isCropping ||
  s.selectedElementsAreBeingDragged ||
  !!(
    s.editingTextElement ??
    s.newElement ??
    s.multiElement ??
    s.selectedLinearElement?.isDragging
  )

/**
 * Fit the drawing when the saved viewport cannot be trusted to show it: small
 * screens, or a scene saved without one.
 */
function fitIfNeeded(api: ExcalidrawImperativeAPI) {
  const els = api.getSceneElements()
  const { scrollX, scrollY } = api.getAppState()
  const narrow = window.innerWidth < 900
  if (els.length && (narrow || (!scrollX && !scrollY)))
    void api.setViewport({
      target: els,
      fit: "scale-down",
      offsets: { ui: true },
    })
}

const seesAny = (
  { scrollX, scrollY, zoom, width, height }: AppState,
  elements: readonly ExcalidrawElement[]
) =>
  elements.some((el) => {
    const x = (el.x + scrollX) * zoom.value
    const y = (el.y + scrollY) * zoom.value
    return (
      x < width &&
      y < height &&
      x + el.width * zoom.value > 0 &&
      y + el.height * zoom.value > 0
    )
  })

/**
 * Another version in the place of this one. Whoever looks at it keeps their
 * view and selection, unless all that they saw is gone.
 */
function replaceDrawing(
  api: ExcalidrawImperativeAPI,
  { elements, files }: Pick<Snapshot, "elements" | "files">
) {
  const before = api.getSceneElements()
  const state = api.getAppState()
  const there = new Set(elements.map((el) => el.id))
  const still = <T,>(ids: Readonly<Record<string, T>>) =>
    Object.fromEntries(Object.entries(ids).filter(([id]) => there.has(id)))
  api.addFiles(Object.values(files))
  api.updateScene({
    elements,
    appState: {
      selectedElementIds: still(state.selectedElementIds) as Record<
        string,
        true
      >,
      selectedGroupIds: {},
      editingGroupId: null,
      selectedLinearElement: null,
    },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
  // Undo would bring the other version back into this one.
  api.history.clear()
  if (
    elements.length &&
    (!before.length || seesAny(state, before)) &&
    !seesAny(state, elements)
  )
    void api.setViewport({
      target: api.getSceneElements(),
      fit: "scale-down",
      offsets: { ui: true },
    })
}

export default function ExcalidrawCanvas({
  projectId,
  project,
  panel,
  panelOpen,
  panelBadge,
  onStatus,
  onScene,
  onApi,
  onReplaced,
}: CanvasProps) {
  const { resolvedTheme } = useTheme()
  const apiRef = React.useRef<ExcalidrawImperativeAPI | null>(null)
  const [canvas] = React.useState(() => {
    const read = (): Snapshot => {
      const api = apiRef.current!
      return {
        elements: api.getSceneElementsIncludingDeleted(),
        appState: api.getAppState(),
        files: api.getFiles(),
      }
    }
    return {
      read,
      show: ({ elements }: Snapshot) => {
        apiRef.current!.updateScene({
          elements,
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        })
        return read()
      },
    }
  })
  const { onChange, status, scene, sceneHash, savedIn, outdated, owner } =
    useAutosave(projectId, project.sceneFileId, canvas)
  const [dialog, setDialog] = React.useState<ChromeDialog>(null)

  React.useEffect(() => onStatus?.(status), [onStatus, status])
  React.useEffect(
    () => onScene?.(scene, sceneHash),
    [onScene, scene, sceneHash]
  )

  const current = React.useRef(project)
  const left = React.useRef(false)
  const [unread, setUnread] = React.useState(false)
  React.useEffect(() => {
    current.current = project
  }, [project])
  React.useEffect(() => {
    left.current = false
    return () => void (left.current = true)
  }, [])

  // Read once on mount; a later version of someone else takes its place below.
  // Once also when React mounts the canvas twice (development mode): a second
  // load would land on top of a version that came since the first.
  const initialData = React.useMemo(() => {
    const load = async () => {
      const before = owner.held()
      const loaded = await keepLoading(
        () => loadScene(projectId, current.current, before),
        () => left.current,
        () => setUnread(true)
      )
      if (!loaded) return null
      setUnread(false)
      const { data, dirty, basedOn, work } = loaded
      owner.prime(
        {
          elements: (data?.elements ?? []) as Snapshot["elements"],
          appState: (data?.appState ?? {}) as Snapshot["appState"],
          files: data?.files ?? {},
        },
        dirty,
        basedOn,
        work
      )
      // Everything floats: Excalidraw's own sidebar (search, library) too.
      return {
        ...data,
        appState: {
          ...data?.appState,
          defaultSidebarDockedPreference: false,
          ...NEW_ARROWS,
          viewBackgroundColor: CANVAS_BG,
        },
      }
    }
    let loading: ReturnType<typeof load> | undefined
    return () => (loading ??= load())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  // An interview in progress brings the panel with it on load.
  const opened = React.useRef(false)
  const [api, setApi] = React.useState<ExcalidrawImperativeAPI | null>(null)
  const apiReady = api !== null

  // The server has a version that was never here. It takes the place of this
  // one in the canvas, so whatever else is open stays as it is.
  const { sceneFileId } = project
  React.useEffect(() => {
    if (!outdated || !api) return
    let over = false
    void (async () => {
      const loaded = await keepLoading(
        () => loadSaved(projectId, current.current),
        () => over,
        () => {}
      )
      // Drawn on meanwhile: that is saved first, and then this runs again.
      if (!loaded || isBusy(api.getAppState()) || !owner.getState().outdated)
        return
      const { data, basedOn } = loaded
      const elements = restoreElements(data?.elements, null, {
        repairBindings: true,
        deleteInvisibleElements: true,
      })
      replaceDrawing(api, { elements, files: data?.files ?? {} })
      owner.replaced(canvas.read(), basedOn)
      onReplaced?.()
    })()
    return () => void (over = true)
  }, [api, canvas, onReplaced, outdated, owner, projectId, sceneFileId])

  // Installs libraries arriving via #addLibrary (from libraries.excalidraw.com)
  // and persists the library in this browser.
  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter })
  const [panelShown, setPanelShown] = React.useState(false)
  const fitted = React.useRef(false)
  React.useEffect(() => {
    if (!api || fitted.current) return
    fitted.current = true
    const t = setTimeout(() => fitIfNeeded(api), 300)
    return () => clearTimeout(t)
  }, [api])

  React.useEffect(() => {
    if (panelOpen && apiReady && !opened.current && apiRef.current) {
      opened.current = true
      apiRef.current.toggleSidebar({ name: PANEL, force: true })
    }
  }, [panelOpen, apiReady])

  const loadExample = async () => {
    const api = apiRef.current
    if (!api) return
    const res = await fetch("/examples/signup-flow.excalidraw")
    const file = (await res.json()) as {
      elements: unknown[]
      appState?: Record<string, unknown>
      files?: Record<string, unknown>
    }
    api.updateScene({
      elements: file.elements as never,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
    void api.setViewport({
      target: api.getSceneElements(),
      fit: "scale-down",
      animation: true,
      offsets: { ui: true },
    })
  }

  return (
    <div className="relative h-full w-full">
      {unread && (
        <p
          role="status"
          className="absolute top-1/2 left-1/2 z-1000 mt-12 -translate-x-1/2 text-center text-sm text-muted-foreground"
        >
          This drawing can’t be loaded right now. Trying again…
        </p>
      )}
      {savedIn === projectId && (
        <RescuedNote from={projectId} panelShown={panelShown} />
      )}
      <AccountAvatar onOpenKey={() => setDialog("key")} />
      <Excalidraw
        initialData={initialData}
        onChange={(elements, appState, files) => {
          onChange(elements, appState, files)
          owner.setBusy(isBusy(appState))
        }}
        onExcalidrawAPI={(api) => {
          apiRef.current = api
          setApi(api)
          if (api) onApi?.(api, owner)
          if (process.env.NODE_ENV === "development") {
            // Test hook: replay edit ops against the live canvas (see scripts/).
            void import("@excalidraw/excalidraw").then((m) => {
              ;(window as unknown as Record<string, unknown>).__reframe = {
                api,
                applyEdit,
                serializeScene,
                convert: m.convertToExcalidrawElements,
                CaptureUpdateAction: m.CaptureUpdateAction,
              }
            })
          }
        }}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        // No Excalidraw AI tab; the Mermaid tab of that dialog is reached from our menu.
        aiEnabled={false}
        // "Browse libraries" sends the author to excalidraw.com and back here.
        libraryReturnUrl={
          typeof window === "undefined"
            ? undefined
            : `${window.location.origin}/?p=${projectId}`
        }
        UIOptions={{
          canvasActions: { loadScene: false, saveToActiveFile: false },
        }}
        renderTopRightUI={(isMobile) => (
          <>
            <button
              type="button"
              className="sidebar-trigger max-w-48"
              title={project.name}
              onClick={() =>
                apiRef.current?.toggleSidebar({ name: DRAWINGS, force: true })
              }
            >
              {isMobile ? (
                <HugeiconsIcon icon={FolderOpenIcon} strokeWidth={2} />
              ) : (
                // Excalidraw's trigger is a flex box with line-height 0; the
                // ellipsis needs a block child with a line height of its own — a
                // normal one, or overflow:hidden clips the descenders.
                <span className="min-w-0 truncate leading-normal">
                  {project.name}
                </span>
              )}
            </button>
            <Sidebar.Trigger
              name={PANEL}
              title="A short interview, then a prompt for your coding agent"
              icon={<HugeiconsIcon icon={SparklesIcon} strokeWidth={2} />}
            >
              {/* Phones get the icon and a dot; the words need the room. */}
              {isMobile ? null : "Generate prompt"}
              {panelBadge &&
                !panelShown &&
                (isMobile ? (
                  <span
                    className="absolute top-1 right-1 size-2 rounded-full bg-brand ring-2 ring-background"
                    aria-label={panelBadge}
                  />
                ) : (
                  <span className="rounded-full bg-brand-foreground px-1.5 py-0.5 text-[10px] leading-none font-medium text-brand">
                    {panelBadge}
                  </span>
                ))}
            </Sidebar.Trigger>
          </>
        )}
      >
        <Chrome
          projectId={projectId}
          projectName={project.name}
          api={apiRef}
          dialog={dialog}
          setDialog={setDialog}
          onLoadExample={loadExample}
        />
        {/* "docked" so Excalidraw never closes it on a canvas click; CSS keeps it floating. */}
        <Sidebar
          name={PANEL}
          docked
          className="reframe-panel"
          onStateChange={(state) => setPanelShown(state?.name === PANEL)}
        >
          <Sidebar.Header>
            <span className="flex items-center gap-1.5 font-sans text-sm font-semibold tracking-tight text-foreground">
              <Logo className="size-4 text-brand" />
              Reframe
            </span>
          </Sidebar.Header>
          <div className="min-h-0 flex-1 font-sans text-foreground">
            {panel}
          </div>
        </Sidebar>
        <Sidebar
          name={DRAWINGS}
          docked
          className="reframe-panel reframe-panel--left"
        >
          <Sidebar.Header>
            <span className="font-sans text-sm font-semibold tracking-tight text-foreground">
              Drawings
            </span>
          </Sidebar.Header>
          <div className="min-h-0 flex-1 font-sans text-foreground">
            <DrawingsList
              currentId={projectId}
              onClose={() =>
                apiRef.current?.toggleSidebar({ name: DRAWINGS, force: false })
              }
            />
          </div>
        </Sidebar>
      </Excalidraw>
    </div>
  )
}
