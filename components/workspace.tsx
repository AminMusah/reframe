"use client"

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { useQuery } from "convex/react"
import { useSearchParams } from "next/navigation"
import * as React from "react"

import { Canvas } from "@/components/canvas"
import {
  InterviewPanel,
  type Drawing,
  type MadeChange,
} from "@/components/interview-panel"
import { Button } from "@/components/ui/button"
import { api } from "@/convex/_generated/api"
import type { Id } from "@/convex/_generated/dataModel"
import type { DrawingOwner } from "@/hooks/use-autosave"
import { useNavigation } from "@/hooks/use-navigation"
import type { SaveStatus } from "@/lib/autosave"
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
  // Here and not in the panel, which is there only while it is open. Once
  // another version is on the canvas, what was done here is not in that one.
  const [change, setChange] = React.useState<MadeChange | null>(null)
  const onReplaced = React.useCallback(
    () =>
      // One that is still being drawn, or could not be, is not in any version.
      setChange((now) =>
        now?.status === "working" || now?.status === "failed" ? now : null
      ),
    []
  )
  const [drawing, setDrawing] = React.useState<Drawing | null>(null)
  const onApi = React.useCallback(
    (api: ExcalidrawImperativeAPI, owner: DrawingOwner) =>
      setDrawing({ api, owner }),
    []
  )
  const latestInterview = React.useRef(interview)
  React.useEffect(() => {
    latestInterview.current = interview
  }, [interview])

  if (!project) return null

  return (
    <div className="relative h-dvh">
      <Canvas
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
            savedHash={project.sceneHash ?? null}
            drawing={drawing}
            change={change}
            setChange={setChange}
            latestInterview={latestInterview}
          />
        }
        onStatus={setStatus}
        onScene={onScene}
        onApi={onApi}
        onReplaced={onReplaced}
      />
      <SaveStatusLabel status={status} />
    </div>
  )
}

const STATUS_LABEL: Record<SaveStatus, string> = {
  idle: "",
  dirty: "Unsaved",
  saving: "Saving…",
  saved: "Saved",
  error: "Save failed — retrying",
  "no-room": "No room to save this. Delete a drawing first.",
}

/** Bottom-centre, only while there is something to say. */
function SaveStatusLabel({ status }: { status: SaveStatus }) {
  const quiet = status === "idle" || status === "saved"
  return (
    <span
      className={cn(
        "pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-background/80 px-2.5 py-1 text-xs text-muted-foreground shadow-xs backdrop-blur transition-opacity duration-200",
        // The canvas lies over this label. What a person has to act on goes above
        // it, and on a phone clear of the tools and the line about another version.
        status === "no-room" &&
          "bottom-56 z-121 w-max bg-background text-foreground sm:bottom-3"
      )}
      style={{ opacity: quiet ? 0 : 1 }}
      aria-live="polite"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          status === "saving" && "animate-pulse bg-amber-500",
          status === "dirty" && "bg-amber-500",
          (status === "error" || status === "no-room") && "bg-destructive"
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
