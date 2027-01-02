"use client"

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { useQuery } from "convex/react"
import { useSearchParams } from "next/navigation"
import * as React from "react"

import { Canvas } from "@/components/canvas"
import { InterviewPanel } from "@/components/interview-panel"
import { Button } from "@/components/ui/button"
import { api } from "@/convex/_generated/api"
import type { Id } from "@/convex/_generated/dataModel"
import { useNavigation } from "@/hooks/use-navigation"
import type { SaveStatus } from "@/lib/autosave"
import { openDrawings, type Rescued } from "@/lib/open-drawings"
import type { SerializedScene } from "@/lib/serializer"
import { cn } from "@/lib/utils"

export function Workspace() {
  const params = useSearchParams()
  const projectId = params.get("p") as Id<"projects"> | null
  const { goHome } = useNavigation()

  // `/` without a project: open the most recent one (creating it if needed).
  React.useEffect(() => {
    if (projectId) return
    void goHome()
  }, [goHome, projectId])

  if (!projectId) return null
  return (
    <ProjectErrorBoundary key={projectId} onReset={goHome}>
      <Project projectId={projectId} />
    </ProjectErrorBoundary>
  )
}

/**
 * The canvas is the whole window. Menus, the project switcher and the
 * interview panel all live in Excalidraw's own slots (see canvas/chrome.tsx).
 */
function Project({ projectId }: { projectId: Id<"projects"> }) {
  const { goHome } = useNavigation()
  const project = useQuery(api.projects.get, { id: projectId })
  const interview = useQuery(api.interviews.latestForProject, { projectId })
  // Deleted, or a link to someone else's drawing: go to the latest one.
  React.useEffect(() => {
    if (project === null) void goHome()
  }, [project, goHome])
  const [status, setStatus] = React.useState<SaveStatus>("idle")
  const [scene, setScene] = React.useState<SerializedScene | null>(null)
  const [sceneHash, setSceneHash] = React.useState<string | null>(null)
  const onScene = React.useCallback(
    (s: SerializedScene | null, hash: string | null) => {
      setScene(s)
      setSceneHash(hash)
    },
    []
  )
  // Loads the drawing afresh when another device has made it a newer one.
  const [round, setRound] = React.useState(0)
  const onOutdated = React.useCallback(() => setRound((n) => n + 1), [])
  const rescued = React.useSyncExternalStore(
    openDrawings.subscribe,
    () => openDrawings.rescuedFrom(projectId),
    () => null
  )
  const apiRef = React.useRef<ExcalidrawImperativeAPI | null>(null)
  const onApi = React.useCallback((api: ExcalidrawImperativeAPI | null) => {
    apiRef.current = api
  }, [])

  if (!project) return null

  return (
    <div className="relative h-dvh">
      <Canvas
        key={round}
        projectId={projectId}
        project={project}
        panelOpen={!!interview && interview.status !== "done"}
        panelBadge={
          !interview || interview.status === "done"
            ? null
            : interview.status === "error"
              ? "Needs you"
              : `Question ${interview.turns.filter((t) => t.role === "assistant" && t.kind === "question").length}`
        }
        panel={
          <InterviewPanel
            projectId={projectId}
            projectName={project.name}
            scene={scene}
            sceneHash={sceneHash}
            excalidrawApi={apiRef}
          />
        }
        onStatus={setStatus}
        onScene={onScene}
        onApi={onApi}
        onOutdated={onOutdated}
      />
      {rescued && <RescuedNote from={projectId} rescued={rescued} />}
      <SaveStatusLabel status={status} />
    </div>
  )
}

/** One line when the work done here became a drawing of its own. */
function RescuedNote({ from, rescued }: { from: string; rescued: Rescued }) {
  const { openDrawing } = useNavigation()
  const forget = () => openDrawings.forgetRescued(from)
  return (
    <p
      role="status"
      className="absolute bottom-40 left-1/2 z-10 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-1 rounded-lg bg-background py-1.5 pr-1.5 pl-3 text-sm text-foreground shadow-md sm:bottom-12"
    >
      <span>
        This drawing was changed somewhere else too. Your version is saved as{" "}
        <button
          type="button"
          className="font-medium underline underline-offset-2"
          onClick={() => {
            forget()
            openDrawing(rescued.id)
          }}
        >
          {rescued.name}
        </button>
      </span>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Close"
        onClick={forget}
      >
        ×
      </Button>
    </p>
  )
}

const STATUS_LABEL: Record<SaveStatus, string> = {
  idle: "",
  dirty: "Unsaved",
  saving: "Saving…",
  saved: "Saved",
  error: "Save failed — retrying",
}

/** Bottom-centre, only while there is something to say. */
function SaveStatusLabel({ status }: { status: SaveStatus }) {
  const quiet = status === "idle" || status === "saved"
  return (
    <span
      className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-background/80 px-2.5 py-1 text-xs text-muted-foreground shadow-xs backdrop-blur transition-opacity duration-200"
      style={{ opacity: quiet ? 0 : 1 }}
      aria-live="polite"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          status === "saving" && "animate-pulse bg-amber-500",
          status === "dirty" && "bg-amber-500",
          status === "error" && "bg-destructive"
        )}
      />
      {STATUS_LABEL[status]}
    </span>
  )
}

class ProjectErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset: () => void },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 text-sm">
        <p>That drawing doesn&apos;t exist or isn&apos;t yours.</p>
        <Button variant="outline" onClick={this.props.onReset}>
          Open my latest drawing
        </Button>
      </div>
    )
  }
}
