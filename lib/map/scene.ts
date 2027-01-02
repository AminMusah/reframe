import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"

import { buildArrow } from "@/lib/edits/apply"
import { router, type End } from "@/lib/edits/route"
import type { Box, Line, Mark, View } from "@/packages/codemap/src/view"

import { clip, DETAIL_CHARS, sizeOf, TITLE_CHARS, type Placed } from "./layout"

type Convert = Parameters<typeof buildArrow>[0]
type Skeleton = NonNullable<Parameters<Convert>[0]>[number]
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/**
 * The view as Excalidraw elements. Ids are stable, so a redraw replaces boxes
 * in place. Colours are the light theme's tokens; Excalidraw inverts the whole
 * canvas in dark mode itself.
 */
const INK = "#1b1a1e"
const QUIET = "#716d77"
const LINE = "#a7a3ad"
const FONT = 6 // Nunito, the closest Excalidraw has to the app's own face

const FILL: Record<Box["kind"], string> = {
  app: INK,
  database: "#cfcbd6",
  storage: "#cfcbd6",
  service: "#eae8ee",
  group: "#eae8ee",
  package: "#e1dee6",
  folder: "#eae8ee",
  file: "#f5f4f7",
  table: "#eae8ee",
}
const WORD: Record<Mark, string> = {
  new: "New",
  changed: "Changed",
  removed: "Removed",
}

export const boxId = (id: string) => `box:${id}`
export const lineId = (id: string) => `line:${id}`

export function draw(
  view: View,
  at: Placed,
  convert: Convert,
  flash: ReadonlySet<string>
): ExcalidrawElement[] {
  const rects = new Map<string, Mutable<ExcalidrawElement>>()
  const out: Mutable<ExcalidrawElement>[] = []
  for (const b of view.boxes) {
    const made = convert(shapes(b, at[b.id], flash.has(b.id)), {
      regenerateIds: false,
    }) as Mutable<ExcalidrawElement>[]
    for (const el of made) {
      el.groupIds = [boxId(b.id)]
      el.customData = { box: b.id }
    }
    rects.set(b.id, made[0])
    out.push(...made)
  }
  const ends = new Map(
    view.boxes.map((b) => {
      const { w, h } = sizeOf(b)
      const box = { x: at[b.id][0], y: at[b.id][1], w, h }
      return [b.id, { id: boxId(b.id), box }]
    })
  )
  const lines = router(
    [...ends.values()],
    view.lines.map((l) => ({ from: ends.get(l.from)!, to: ends.get(l.to)! }))
  )
  const arrows = view.lines.flatMap((l) => {
    const [from, to] = [ends.get(l.from)!, ends.get(l.to)!]
    return arrow(l, from, to, lines, convert, rects)
  })
  return [...arrows, ...out].map(
    (el) => ({ ...el, index: null }) as ExcalidrawElement
  )
}

function shapes(b: Box, [x, y]: [number, number], flash: boolean): Skeleton[] {
  const { w, h } = sizeOf(b)
  const gone = b.mark === "removed"
  const hollow = gone || b.unused || b.outside
  const fill = hollow ? "transparent" : FILL[b.kind]
  const light = fill === INK
  const opacity = gone ? 45 : b.outside || b.unused ? 70 : 100
  const tag = b.mark
    ? WORD[b.mark]
    : b.unused
      ? "Not used"
      : b.unclear
        ? "Use unclear"
        : b.gaps.length
          ? "Incomplete"
          : ""
  const text = (
    part: string,
    value: string,
    dy: number,
    fontSize: number,
    strokeColor: string,
    extra = {}
  ) => ({
    type: "text" as const,
    id: `${boxId(b.id)}:${part}`,
    x: x + 18,
    y: y + dy,
    text: value,
    fontSize,
    fontFamily: FONT,
    strokeColor,
    opacity,
    ...extra,
  })
  return [
    {
      type: "rectangle",
      id: boxId(b.id),
      x,
      y,
      width: w,
      height: h,
      backgroundColor: fill,
      fillStyle: "solid",
      strokeColor:
        flash || b.mark === "new" ? INK : hollow || b.unknown ? LINE : fill,
      strokeWidth: flash ? 4 : b.mark === "new" ? 2 : 1,
      // Dashes are kept for proposals; a doubt is dotted.
      strokeStyle: b.unknown ? "dotted" : "solid",
      roughness: 0,
      roundness: { type: 3 },
      opacity,
    },
    text(
      "name",
      `${clip(b.name, TITLE_CHARS)}${b.unknown ? " ?" : ""}`,
      b.detail ? 20 : 29,
      18,
      light ? "#ffffff" : INK
    ),
    ...(b.detail
      ? [
          text(
            "detail",
            clip(b.detail, DETAIL_CHARS),
            48,
            13,
            light ? "#d3d0d9" : QUIET
          ),
        ]
      : []),
    ...(tag ? [text("mark", tag, -19, 13, INK, { x: x + 4 })] : []),
  ] as Skeleton[]
}

function arrow(
  l: Line,
  from: End,
  to: End,
  lines: ReturnType<typeof router>,
  convert: Convert,
  rects: Map<string, Mutable<ExcalidrawElement>>
) {
  const { arrow, created } = buildArrow(convert, from, to, {
    label: null,
    bidirectional: false,
    lines,
  })
  if (!arrow) return created
  arrow.id = lineId(l.id)
  arrow.customData = { line: l.id }
  arrow.strokeColor = l.mark === "new" ? INK : LINE
  arrow.strokeWidth = l.mark === "new" ? 2 : 1
  arrow.strokeStyle = l.unknown ? "dotted" : "solid"
  arrow.opacity = l.mark === "removed" ? 35 : 100
  arrow.roughness = 0
  for (const id of [l.from, l.to]) {
    const r = rects.get(id)!
    r.boundElements = [
      ...(r.boundElements ?? []),
      { id: arrow.id, type: "arrow" },
    ]
  }
  return created
}
