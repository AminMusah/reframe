import dagre from "@dagrejs/dagre"

import type { Box as MapBox, View } from "@/packages/codemap/src/view"

export type Point = [number, number]
export type Placed = Record<string, Point>

const GAP = 32
const HEIGHT = 84

export const TITLE_CHARS = 30
export const DETAIL_CHARS = 40
export const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s

export function sizeOf(b: Pick<MapBox, "name" | "detail">) {
  const title = clip(b.name, TITLE_CHARS).length * 9.6
  const detail = clip(b.detail, DETAIL_CHARS).length * 7.2
  return {
    w: Math.round(Math.min(340, Math.max(176, title + 40, detail + 40))),
    h: HEIGHT,
  }
}

/**
 * Where each box goes. Dagre arranges a view the first time it is seen; after
 * that every box keeps its place, moved by hand or not, and a new one takes
 * free space beside what it connects to. Nothing else ever moves.
 */
export function place(view: View, known: Placed): Placed {
  const fresh = view.boxes.filter((b) => !known[b.id])
  const kept = view.boxes.filter((b) => known[b.id])
  if (!fresh.length) {
    return Object.fromEntries(kept.map((b) => [b.id, known[b.id]]))
  }
  if (!kept.length) return arrange(view)

  const out: Placed = Object.fromEntries(kept.map((b) => [b.id, known[b.id]]))
  const size = new Map(view.boxes.map((b) => [b.id, sizeOf(b)]))
  const free = (x: number, y: number, w: number, h: number) =>
    Object.entries(out).every(([id, [ox, oy]]) => {
      const o = size.get(id)!
      return (
        x + w + GAP <= ox ||
        ox + o.w + GAP <= x ||
        y + h + GAP <= oy ||
        oy + o.h + GAP <= y
      )
    })
  for (const b of fresh) {
    const { w, h } = size.get(b.id)!
    const link = view.lines.find(
      (l) => (l.from === b.id && out[l.to]) || (l.to === b.id && out[l.from])
    )
    const next = link ? (link.from === b.id ? link.to : link.from) : null
    let at: Point
    let below = true
    if (next) {
      // What is used sits under its user, as dagre would have it.
      below = link!.to === b.id
      at = [out[next][0], out[next][1] + (below ? 1 : -1) * (HEIGHT + 96)]
    } else {
      const ys = Object.values(out).map((p) => p[1])
      const xs = Object.values(out).map((p) => p[0])
      at = [Math.min(...xs), Math.max(...ys) + HEIGHT + 64]
    }
    // The nearest free spot, sideways or further out.
    const spots: Point[] = []
    for (let row = 0; row <= fresh.length + kept.length; row++) {
      for (let k = -8; k <= 8; k++) {
        spots.push([k * (w / 2 + GAP), (below ? 1 : -1) * row * (HEIGHT + GAP)])
      }
    }
    spots.sort((p, q) => Math.hypot(...p) - Math.hypot(...q))
    const spot = spots.find(([dx, dy]) => free(at[0] + dx, at[1] + dy, w, h))!
    out[b.id] = [Math.round(at[0] + spot[0]), Math.round(at[1] + spot[1])]
  }
  return out
}

type Part = { at: Placed; w: number; h: number }

/** What of the canvas a window shows at full size. */
const WINDOW = { w: 1340, h: 730 }
const fit = (p: Part) => Math.min(1, WINDOW.w / p.w, WINDOW.h / p.h)

/**
 * Top-down reads best; a cluster too big for that may go sideways. Clusters
 * with nothing between them are packed in rows instead of one endless line.
 */
function arrange(view: View): Placed {
  const parts = clusters(view).map((c) => {
    const down = layered(c, "TB")
    if (fit(down) >= 0.6) return down
    const across = layered(c, "LR")
    let best = fit(across) > fit(down) * 1.1 ? across : down
    for (let w = WINDOW.w; w < down.w; w *= 1.25) {
      const next = wrapped(down, c.boxes, w)
      // Wrapping costs clear arrows, so it has to earn its place.
      if (fit(next) > fit(best) * 1.25) best = next
    }
    return best
  })
  let best = pack(parts, WINDOW.w)
  for (let w = WINDOW.w * 1.25; fit(best) < 1 && w < 9000; w *= 1.25) {
    const next = pack(parts, w)
    if (fit(next) > fit(best) * 1.02) best = next
  }
  return best.at
}

/** Boxes that are connected, largest cluster first, single ones last. */
function clusters(view: View): Pick<View, "boxes" | "lines">[] {
  const root = new Map(view.boxes.map((b) => [b.id, b.id]))
  const find = (id: string): string => {
    const up = root.get(id)!
    return up === id ? id : find(up)
  }
  for (const l of view.lines) root.set(find(l.from), find(l.to))
  const out = new Map<string, Pick<View, "boxes" | "lines">>()
  for (const b of view.boxes) {
    const c = out.get(find(b.id)) ?? { boxes: [], lines: [] }
    c.boxes.push(b)
    out.set(find(b.id), c)
  }
  for (const l of view.lines) out.get(find(l.from))!.lines.push(l)
  return [...out.values()].sort((a, b) => b.boxes.length - a.boxes.length)
}

function layered(
  { boxes, lines }: Pick<View, "boxes" | "lines">,
  rankdir: "TB" | "LR"
): Part {
  const g = new dagre.graphlib.Graph()
  const nodesep = rankdir === "TB" ? 48 : GAP
  g.setGraph({ rankdir, nodesep, ranksep: 96, edgesep: nodesep / 2 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const b of boxes) {
    const { w, h } = sizeOf(b)
    g.setNode(b.id, { width: w, height: h })
  }
  for (const l of lines) g.setEdge(l.from, l.to)
  dagre.layout(g)
  const at: Placed = {}
  for (const b of boxes) {
    const { w, h } = sizeOf(b)
    const n = g.node(b.id)
    at[b.id] = [n.x - w / 2, n.y - h / 2]
  }
  return trim(at, boxes)
}

/** The same top-down order, with rows that are too long broken into several. */
function wrapped(p: Part, boxes: View["boxes"], limit: number): Part {
  const rows = new Map<number, View["boxes"]>()
  for (const b of boxes) {
    const y = p.at[b.id][1]
    rows.set(y, [...(rows.get(y) ?? []), b])
  }
  const at: Placed = {}
  let y = 0
  for (const [, row] of [...rows].sort(([a], [b]) => a - b)) {
    row.sort((a, b) => p.at[a.id][0] - p.at[b.id][0])
    const lines: View["boxes"][] = [[]]
    let used = 0
    for (const b of row) {
      const { w } = sizeOf(b)
      if (used && used + w > limit) {
        lines.push([])
        used = 0
      }
      lines[lines.length - 1].push(b)
      used += w + GAP
    }
    for (const line of lines) {
      const width = line.reduce((s, b) => s + sizeOf(b).w + GAP, -GAP)
      let x = (limit - width) / 2
      for (const b of line) {
        at[b.id] = [x, y]
        x += sizeOf(b).w + GAP
      }
      y += HEIGHT + GAP
    }
    y += 64
  }
  return trim(at, boxes)
}

/** Moves a cluster to the origin and measures it. */
function trim(at: Placed, boxes: View["boxes"]): Part {
  const x = Math.min(...boxes.map((b) => at[b.id][0]))
  const y = Math.min(...boxes.map((b) => at[b.id][1]))
  let w = 0
  let h = 0
  for (const b of boxes) {
    const p = at[b.id]
    at[b.id] = [Math.round(p[0] - x), Math.round(p[1] - y)]
    w = Math.max(w, at[b.id][0] + sizeOf(b).w)
    h = Math.max(h, at[b.id][1] + HEIGHT)
  }
  return { at, w, h }
}

function pack(parts: Part[], limit: number): Part {
  const out: Part = { at: {}, w: 0, h: 0 }
  let x = 0
  let y = 0
  let single = false
  for (const p of parts) {
    const alone = p.h === HEIGHT
    if (x > 0 && (x + p.w > limit || alone !== single)) {
      x = 0
      y = out.h + (alone && single ? GAP : 64)
    }
    single = alone
    for (const [id, [px, py]] of Object.entries(p.at)) {
      out.at[id] = [x + px, y + py]
    }
    out.w = Math.max(out.w, x + p.w)
    out.h = Math.max(out.h, y + p.h)
    x += p.w + (alone ? GAP : 64)
  }
  return out
}
