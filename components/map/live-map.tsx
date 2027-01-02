"use client"

import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
} from "@excalidraw/excalidraw"
import "@excalidraw/excalidraw/index.css"
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { useTheme } from "next-themes"
import Link from "next/link"
import * as React from "react"

import { Logo } from "@/components/logo"
import { Button } from "@/components/ui/button"
import { useLiveMap, type Status } from "@/lib/map/connection"
import { place, sizeOf, type Placed } from "@/lib/map/layout"
import { draw } from "@/lib/map/scene"
import { NO_CORRECTIONS } from "@/packages/codemap/src/protocol"
import {
  diff,
  project,
  TOP,
  type Diff,
  type View,
} from "@/packages/codemap/src/view"

import { CoverageDialog, isPressing } from "./coverage"
import { CorrectionsDialog, GroupDialog, RenameDialog } from "./corrections"
import { Details } from "./details"

const EMPTY: Placed = {}
/** The details panel, its margin and some air. */
const PANEL_WIDTH = 320 + 12 + 24

/** A box keeps its place when the folder it stands for is moved. */
function inherit(known: Placed, d: Diff): Placed {
  const out = { ...known }
  for (const [id, old] of d.moved) if (!out[id] && out[old]) out[id] = out[old]
  return out
}

/** The box or line under a point, topmost first. */
function hit(
  api: ExcalidrawImperativeAPI,
  view: View,
  at: Placed,
  e: MouseEvent
) {
  const s = api.getAppState()
  const x = (e.clientX - s.offsetLeft) / s.zoom.value - s.scrollX
  const y = (e.clientY - s.offsetTop) / s.zoom.value - s.scrollY
  return [...view.boxes].reverse().find((b) => {
    const p = at[b.id]
    const { w, h } = sizeOf(b)
    return p && x >= p[0] && x <= p[0] + w && y >= p[1] && y <= p[1] + h
  })
}

type Dialog =
  | { kind: "rename"; id: string; name: string; was: string }
  | { kind: "group"; ids: string[] }
  | { kind: "corrections" }
  | { kind: "coverage" }
  | null

export default function LiveMap() {
  const { resolvedTheme } = useTheme()
  const { snapshot, status, change } = useLiveMap()
  const [api, setApi] = React.useState<ExcalidrawImperativeAPI | null>(null)
  const [wanted, setWanted] = React.useState<string[]>([TOP])
  const [selected, setSelected] = React.useState<string[]>([])
  const [dialog, setDialog] = React.useState<Dialog>(null)
  /** Moves made here, ahead of the program's copy. */
  const [moves, setMoves] = React.useState<Record<string, Placed>>({})
  const [redraw, setRedraw] = React.useState(0)

  const saved = snapshot?.saved
  const corrections = saved?.corrections ?? NO_CORRECTIONS
  const d = React.useMemo(
    () => (snapshot ? diff(snapshot.saved.seen, snapshot.map) : null),
    [snapshot]
  )
  // If what was open is gone from the code, fall back to what held it.
  const view = React.useMemo(() => {
    if (!d) return null
    for (const id of [...wanted].reverse()) {
      const v = project(d, corrections, id)
      if (v) return v
    }
    return project(d, corrections, TOP)
  }, [d, corrections, wanted])

  const known = React.useMemo(() => {
    if (!view || !d) return EMPTY
    return inherit({ ...saved?.positions[view.id], ...moves[view.id] }, d)
  }, [view, d, saved, moves])
  const at = React.useMemo(
    () => (view ? place(view, known) : EMPTY),
    [view, known]
  )

  // Remember where new boxes landed, so they are there next time too.
  React.useEffect(() => {
    if (!view) return
    const boxes = Object.fromEntries(
      Object.entries(at).filter(
        ([id, p]) => saved?.positions[view.id]?.[id]?.join() !== p.join()
      )
    )
    if (Object.keys(boxes).length) {
      void change({ type: "positions", view: view.id, boxes })
    }
  }, [at, view, saved, change])

  const dragging = React.useRef(false)
  const open = React.useCallback((id: string, path: string[]) => {
    // The click that opened this is not a drag in the view it leads to.
    dragging.current = false
    setSelected([])
    setWanted([...path.filter((p) => p !== id), id])
  }, [])

  /* ---------- drawing ---------- */

  const fitted = React.useRef<string | null>(null)
  const shown = React.useRef<{ view: string; marks: Set<string> } | null>(null)
  React.useEffect(() => {
    if (!api || !view) return
    const marks = new Set(
      view.boxes
        .filter((b) => b.mark)
        .map((b) => `${b.id}|${b.mark}|${b.inside}`)
    )
    const same = shown.current?.view === view.id
    const fresh = new Set(
      same
        ? [...marks]
            .filter((m) => !shown.current!.marks.has(m))
            .map((m) => m.slice(0, m.lastIndexOf("|", m.lastIndexOf("|") - 1)))
        : []
    )
    shown.current = { view: view.id, marks }
    const paint = (flash: ReadonlySet<string>) => {
      // Never pull a box out from under the pointer.
      if (dragging.current) return
      api.updateScene({
        elements: draw(view, at, convertToExcalidrawElements, flash),
        captureUpdate: CaptureUpdateAction.NEVER,
      })
      if (fitted.current === view.id) return
      fitted.current = view.id
      void api.setViewport({
        target: api.getSceneElements(),
        fit: "scale-down",
        offsets: { top: 96, bottom: 72, left: 48, right: 48 },
      })
    }
    paint(fresh)
    if (!fresh.size) return
    const t = setTimeout(() => paint(new Set()), 1200)
    return () => clearTimeout(t)
  }, [api, view, at, redraw])

  // After a drag: keep the move, and put back anything else that changed.
  const settle = React.useCallback(() => {
    if (!dragging.current) return
    dragging.current = false
    if (!api || !view) return
    const moved: Placed = {}
    for (const el of api.getSceneElements()) {
      const id = el.customData?.box as string | undefined
      if (!id || el.type !== "rectangle" || !at[id]) continue
      const p: [number, number] = [Math.round(el.x), Math.round(el.y)]
      const { w, h } = sizeOf(view.boxes.find((b) => b.id === id)!)
      const resized =
        Math.abs(el.width - w) > 1 || Math.abs(el.height - h) > 1 || el.angle
      if (!resized && p.join() !== at[id].join()) moved[id] = p
    }
    if (Object.keys(moved).length) {
      setMoves((m) => ({ ...m, [view.id]: { ...m[view.id], ...moved } }))
    } else setRedraw((n) => n + 1)
  }, [api, view, at])

  React.useEffect(() => {
    // Excalidraw finishes its own pointer handling first.
    const up = () => setTimeout(settle, 0)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
    return () => {
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
    }
  }, [settle])

  /* ---------- keys: this canvas is for reading and arranging ---------- */

  const enter = React.useCallback(
    (id: string) => {
      const b = view?.boxes.find((x) => x.id === id)
      if (!view || !b?.opens) return
      open(
        id,
        view.path.map((p) => p.id)
      )
    },
    [view, open]
  )
  const up = React.useCallback(() => {
    if (!view || view.path.length < 2) return
    const path = view.path.map((p) => p.id)
    open(path[path.length - 2], path.slice(0, -2))
  }, [view, open])

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.closest("input, textarea, [role=dialog], [role=alertdialog]"))
        return
      const onButton = t?.closest("button, a")
      if (e.key === "Enter" && !onButton && selected.length === 1) {
        enter(selected[0])
      } else if (e.key === "Backspace") up()
      else if (onButton || ["Tab", "Escape", " "].includes(e.key)) return
      else if ((e.ctrlKey || e.metaKey) && /^[-+=0rRcC]$/.test(e.key)) return
      else if (e.shiftKey && /^(Digit[1-3]|Shift.*)$/.test(e.code)) return
      // Everything else would draw, delete or edit.
      e.stopPropagation()
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [selected, enter, up])

  // Cutting, pasting and dropping reach Excalidraw as events of their own.
  React.useEffect(() => {
    const refuse = (e: Event) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea")) return
      e.stopPropagation()
      e.preventDefault()
    }
    const kinds = ["cut", "paste", "drop"]
    kinds.forEach((k) => window.addEventListener(k, refuse, true))
    return () =>
      kinds.forEach((k) => window.removeEventListener(k, refuse, true))
  }, [])

  // The panel waits out a double-click, then makes sure it covers nothing
  // that was picked.
  const [detailed, setDetailed] = React.useState<string[]>([])
  React.useEffect(() => {
    const t = setTimeout(
      () => {
        setDetailed(selected)
        const b = view?.boxes.find((x) => x.id === selected[0])
        if (!api || !b || selected.length !== 1 || !at[b.id]) return
        const s = api.getAppState()
        const right =
          (at[b.id][0] + sizeOf(b).w + s.scrollX) * s.zoom.value + s.offsetLeft
        const limit = window.innerWidth - PANEL_WIDTH
        if (window.innerWidth < 640 || right <= limit) return
        api.updateScene({
          appState: { scrollX: s.scrollX - (right - limit) / s.zoom.value },
          captureUpdate: CaptureUpdateAction.NEVER,
        })
      },
      selected.length ? 300 : 0
    )
    return () => clearTimeout(t)
    // Only a new selection moves the canvas, never a new scan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const fixes =
    Object.keys(corrections.renamed).length +
    Object.keys(corrections.hidden).length +
    corrections.groups.length
  const broken = snapshot?.map.broken ?? []
  const gaps = snapshot?.map.gaps ?? []
  const pressing = gaps.filter(isPressing).length
  const box = view?.boxes.find((b) => b.id === detailed[0])
  const line = view?.lines.find((l) => `line:${l.id}` === detailed[0])

  return (
    <main className="relative h-dvh w-full overflow-hidden">
      <div
        className="h-full w-full"
        data-testid="map-canvas"
        onPointerDownCapture={() => {
          dragging.current = true
        }}
        onDoubleClickCapture={(e) => {
          // Excalidraw would start typing into the shape.
          e.stopPropagation()
          e.preventDefault()
          if (!api || !view) return
          const b = hit(api, view, at, e.nativeEvent)
          if (b) enter(b.id)
        }}
        onContextMenuCapture={(e) => {
          e.stopPropagation()
          e.preventDefault()
        }}
      >
        <Excalidraw
          // Not onExcalidrawAPI: that comes before Excalidraw loads its own
          // (empty) scene, which would replace ours.
          onInitialize={(ready) => {
            setApi(ready)
            if (process.env.NODE_ENV === "development") {
              // Test hook, like the drawing canvas has.
              ;(window as unknown as Record<string, unknown>).__reframeMap =
                ready
            }
          }}
          onChange={(elements, state) => {
            const ids = [
              ...new Set(
                elements
                  .filter((el) => state.selectedElementIds[el.id])
                  .map((el) =>
                    el.customData?.line
                      ? `line:${el.customData.line}`
                      : (el.customData?.box as string)
                  )
                  .filter(Boolean)
              ),
            ]
            setSelected((old) =>
              old.join("\n") === ids.join("\n") ? old : ids
            )
          }}
          onPaste={() => false}
          onDuplicate={(_, before) => [...before]}
          initialData={{ appState: { viewBackgroundColor: "#ffffff" } }}
          theme={resolvedTheme === "dark" ? "dark" : "light"}
          aiEnabled={false}
          activeTool={{ type: "selection" }}
          ui={{ enabled: { zoom: true, scrollBackToContent: true } }}
        />
      </div>

      <header className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start justify-between gap-2">
        <nav
          aria-label="Where you are"
          className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-full bg-card px-2 py-1.5 text-sm"
        >
          <Link
            href="/"
            title="Back to your drawings"
            className="pressable flex items-center gap-1.5 rounded-full px-2 py-1 hover:bg-accent"
          >
            <Logo className="size-4 text-brand" />
            Drawings
          </Link>
          {view?.path.map((p, i) => (
            <React.Fragment key={p.id}>
              <span className="text-muted-foreground" aria-hidden>
                /
              </span>
              <button
                type="button"
                aria-current={i === view.path.length - 1 ? "page" : undefined}
                onClick={() =>
                  open(
                    p.id,
                    view.path.slice(0, i).map((x) => x.id)
                  )
                }
                className="pressable max-w-40 truncate rounded-full px-2 py-1 hover:bg-accent aria-[current]:font-medium"
              >
                {p.name}
              </button>
            </React.Fragment>
          ))}
        </nav>

        {snapshot && d && (
          <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-card py-1.5 pr-1.5 pl-4 text-sm">
            <StatusDot
              status={status}
              old={broken.length > 0 || !!snapshot?.failed}
            />
            {fixes > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDialog({ kind: "corrections" })}
              >
                {fixes} {fixes === 1 ? "correction" : "corrections"}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDialog({ kind: "coverage" })}
            >
              {pressing > 0
                ? `${pressing} ${pressing === 1 ? "gap" : "gaps"}`
                : "Coverage"}
            </Button>
            {d.count > 0 ? (
              <>
                <span data-testid="changes">
                  {d.count} {d.count === 1 ? "change" : "changes"}
                </span>
                <Button
                  size="sm"
                  disabled={status !== "live"}
                  onClick={() => void change({ type: "seen", at: snapshot.at })}
                >
                  Mark as seen
                </Button>
              </>
            ) : (
              <span className="pr-2.5 text-muted-foreground">No changes</span>
            )}
          </div>
        )}
      </header>

      {!snapshot && <Waiting status={status} />}

      {view && snapshot && (box || line || detailed.length > 1) && (
        <Details
          key={detailed.join()}
          view={view}
          all={d!.all}
          marks={d!}
          root={snapshot.project.root}
          box={detailed.length === 1 ? box : undefined}
          line={detailed.length === 1 ? line : undefined}
          many={detailed.filter((id) => view.boxes.some((b) => b.id === id))}
          onOpen={enter}
          onRename={(b) => {
            const n = d!.all.nodes.find((x) => x.id === b.id)
            setDialog({
              kind: "rename",
              id: b.id,
              name: b.name,
              was: n?.name ?? b.name,
            })
          }}
          onHide={(b) => {
            const n = d!.all.nodes.find((x) => x.id === b.id)
            if (!n) return
            void change({
              type: "corrections",
              corrections: {
                ...corrections,
                hidden: { ...corrections.hidden, [b.id]: { was: n.name } },
              },
            })
          }}
          onGroup={(ids) => setDialog({ kind: "group", ids })}
        />
      )}

      {(broken.length > 0 || snapshot?.failed) && (
        <p
          role="status"
          className="absolute bottom-3 left-1/2 z-10 max-w-[80vw] -translate-x-1/2 truncate rounded-full bg-peach px-4 py-2 text-sm"
        >
          {snapshot?.failed
            ? `The last change could not be read: ${snapshot.failed}`
            : broken.length === 1
              ? `${broken[0]} has a syntax error. Showing what it last said.`
              : `${broken.length} files have syntax errors. Showing what they last said.`}
        </p>
      )}

      {dialog?.kind === "rename" && (
        <RenameDialog
          name={dialog.name}
          was={dialog.was}
          onClose={() => setDialog(null)}
          onSave={(name) => {
            const renamed = { ...corrections.renamed }
            if (!name || name === dialog.was) delete renamed[dialog.id]
            else renamed[dialog.id] = { name, was: dialog.was }
            void change({
              type: "corrections",
              corrections: { ...corrections, renamed },
            })
          }}
        />
      )}
      {dialog?.kind === "group" && (
        <GroupDialog
          count={dialog.ids.length}
          onClose={() => setDialog(null)}
          onSave={(name) => {
            const members = dialog.ids.flatMap(
              (id) => view?.boxes.find((b) => b.id === id)?.nodes ?? []
            )
            void change({
              type: "corrections",
              corrections: {
                ...corrections,
                groups: [
                  // A box is in one group at a time.
                  ...corrections.groups
                    .map((g) => ({
                      ...g,
                      members: g.members.filter((m) => !members.includes(m)),
                    }))
                    .filter((g) => g.members.length),
                  { id: `group:${crypto.randomUUID()}`, name, members },
                ],
              },
            })
          }}
        />
      )}
      {dialog?.kind === "coverage" && snapshot && (
        <CoverageDialog
          gaps={gaps}
          nodes={snapshot.map.nodes}
          root={snapshot.project.root}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "corrections" && d && (
        <CorrectionsDialog
          corrections={corrections}
          nodes={d.all.nodes}
          onClose={() => setDialog(null)}
          onChange={(c) => void change({ type: "corrections", corrections: c })}
        />
      )}
    </main>
  )
}

function StatusDot({ status, old }: { status: Status; old: boolean }) {
  const [label, dot] =
    status !== "live"
      ? ["Not connected: showing the last map", "bg-destructive"]
      : old
        ? ["Out of date", "bg-chart-3"]
        : ["Live", "bg-foreground"]
  return (
    <span className="flex items-center gap-2" role="status">
      <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  )
}

function Waiting({ status }: { status: Status }) {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center p-6">
      <div className="max-w-md space-y-3 rounded-xl bg-card p-6 text-sm">
        <h1 className="text-base font-semibold">
          {status === "connecting" ? "Connecting…" : "No project is open"}
        </h1>
        {status !== "connecting" && (
          <>
            <p className="text-muted-foreground">
              {status === "refused"
                ? "This map was opened by an earlier run. Use the link the command printed, or run it again in the Reframe folder:"
                : "Run this in the Reframe folder, with the path of the project you want to see:"}
            </p>
            <code className="block rounded-md bg-secondary px-3 py-2 font-mono text-xs">
              pnpm map C:\path\to\project
            </code>
          </>
        )}
      </div>
    </div>
  )
}
