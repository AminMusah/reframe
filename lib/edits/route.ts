import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"

import type { Box } from "@/lib/serializer"

/**
 * The one place that decides how an arrow runs between two boxes: in right
 * angles, around what is in between, and not on top of an arrow it has nothing
 * to do with. Boxes that line up get a plain straight arrow, and so do boxes
 * that are too close, or inside each other, where a bend has no room.
 */

/** What the arrow tool draws until someone picks another arrow type. */
export const NEW_ARROWS = { currentItemArrowType: "elbow" } as const

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type Arrow = Mutable<Extract<ExcalidrawElement, { type: "arrow" | "line" }>>

export type Point = { x: number; y: number }
export type End = { id: string; box: Box; type?: string }
export type Route = {
  points: Point[]
  /** Where each end sits on its box, as a share of its width and height. */
  start: [number, number]
  end: [number, number]
  /** False for a slanted arrow, used only where there is no room to bend. */
  square: boolean
}

const CLEAR = 24 // between an arrow and a box it goes around
const NEAR = 8 // closer than this to a box looks like touching it
const MOST = 120 // paths tried for one arrow, shortest first
const ROOM = 16 // boxes closer than this leave no room for a bend
// What each flaw is worth, in pixels of extra length.
const BEND = 60
const OFF_CENTRE = 4 // per pixel
const AGAINST = 50 // into a side the drawing does not flow towards
const TIGHT = 400
const CROWDED = 200 // beside an arrow it has nothing to do with
const COVERED = 400 // a label on another arrow, or hiding its own bend
const SHARED = 800
const BLOCKED = 10_000

type Side = "left" | "right" | "top" | "bottom"
type Drawn = { from: string; to: string; legs: [Point, Point][] }

const cx = (b: Box) => b.x + b.w / 2
const cy = (b: Box) => b.y + b.h / 2

/**
 * Routes arrows one after another; each knows the ones before it. `links` are
 * the pairs the drawing joins: they say which way it flows, and arrows follow.
 */
export function router(
  boxes: readonly End[],
  links: readonly { from: End; to: End }[] = []
) {
  const apart = (gap: typeof gapX) =>
    links.filter((l) => gap(l.from.box, l.to.box) >= ROOM).length
  const flow = Math.sign(apart(gapY) - apart(gapX))
  const isDown = (from: End, to: End) =>
    flow
      ? flow > 0
      : Math.abs(cy(to.box) - cy(from.box)) >
        Math.abs(cx(to.box) - cx(from.box))
  const drawn: Drawn[] = []
  const labels: Box[] = []
  const remember = (from: End, to: End, points: Point[], label?: Size) => {
    drawn.push({ from: from.id, to: to.id, legs: pairs(points) })
    if (label) labels.push(around(middle(points), label))
  }

  return {
    /** An arrow that stays as it is, for the others to keep clear of. */
    keep: remember,

    route(from: End, to: End, label?: Size): Route {
      const others = boxes.filter((b) => b.id !== from.id && b.id !== to.id)
      const down = isDown(from, to)
      const unrelated = drawn.filter(
        // Arrows out of one box, or into one, may share a stretch.
        (d) => (d.from === from.id) === (d.to === to.id)
      )

      const plain = (r: Route) => {
        let sum = (r.points.length - 2) * BEND
        for (const [p, q] of pairs(r.points))
          sum += Math.abs(p.x - q.x) + Math.abs(p.y - q.y)
        if ((r.end[1] === 0 || r.end[1] === 1) !== down) sum += AGAINST
        return (
          sum +
          OFF_CENTRE * offCentre(r.start, from.box) +
          OFF_CENTRE * offCentre(r.end, to.box)
        )
      }

      /** What is wrong with it. Stops counting at `limit`. */
      const flaws = (r: Route, limit: number) => {
        const legs = pairs(r.points)
        let sum = 0
        for (const [p, q] of legs) {
          for (const { box } of others) {
            if (crosses(p, q, box, 1)) sum += BLOCKED
            else if (crosses(p, q, box, NEAR)) sum += TIGHT
          }
          for (const own of [from, to])
            if (crosses(p, q, own.box, 0)) sum += BLOCKED
          if (sum >= limit) return sum
          for (const d of unrelated) {
            let gap = Infinity
            for (const [c, e] of d.legs) gap = Math.min(gap, beside(p, q, c, e))
            if (gap < 16) sum += gap < 6 ? SHARED : CROWDED
          }
          for (const l of labels) if (crosses(p, q, l, 0)) sum += COVERED
          if (sum >= limit) return sum
        }
        if (!label) return sum
        const at = around(middle(r.points), label)
        for (const b of boxes) if (touch(at, b.box)) sum += BLOCKED / 2
        for (const l of labels) if (touch(at, l)) sum += BLOCKED / 2
        for (const d of drawn)
          if (d.legs.some(([p, q]) => crosses(p, q, at, 0))) sum += COVERED
        if (legs.length > 1 && legs.length % 2) {
          const [p, q] = legs[(legs.length - 1) / 2]
          const long = Math.abs(p.x - q.x) + Math.abs(p.y - q.y)
          if (long < (p.y === q.y ? label.w : label.h) + 2 * ROOM)
            sum += COVERED
        }
        return sum
      }

      let best: Route | null = null
      let least = Infinity
      let flawed = 0
      const consider = (routes: Route[]) => {
        const ranked = routes
          .map((r) => ({ r, base: plain(r) }))
          .sort((x, y) => x.base - y.base)
        for (const { r, base } of ranked.slice(0, MOST)) {
          if (base >= least) break
          const wrong = flaws(r, least - base)
          if (base + wrong < least)
            [best, least, flawed] = [r, base + wrong, wrong]
        }
      }
      consider(simple(from, to, down))
      // Something is in the way: look for a path around it.
      if (best && flawed >= CROWDED) consider(detours(from, to, others))
      const chosen = best ?? slanted(from.box, to.box)
      remember(from, to, chosen.points, label)
      return chosen
    },
  }
}

type Size = { w: number; h: number }

/** Writes a route into the arrow. */
export function setRoute(arrow: Arrow, route: Route) {
  const [first] = route.points
  arrow.x = first.x
  arrow.y = first.y
  arrow.points = route.points.map((p) => [
    p.x - first.x,
    p.y - first.y,
  ]) as unknown as Arrow["points"]
  const xs = route.points.map((p) => p.x)
  const ys = route.points.map((p) => p.y)
  arrow.width = Math.max(...xs) - Math.min(...xs)
  arrow.height = Math.max(...ys) - Math.min(...ys)
  arrow.startBinding = { ...arrow.startBinding!, fixedPoint: route.start }
  arrow.endBinding = { ...arrow.endBinding!, fixedPoint: route.end }
  // A curve would bow into what the route goes around.
  if (route.points.length > 2 || route.square) arrow.roundness = null
  if (arrow.type !== "arrow") return
  Object.assign(
    arrow,
    route.square
      ? {
          elbowed: true,
          fixedSegments: null,
          startIsSpecial: null,
          endIsSpecial: null,
        }
      : { elbowed: false }
  )
}

/** Where Excalidraw puts an arrow's label. */
export function middle(points: readonly Point[]): Point {
  const n = points.length
  if (n % 2) return points[(n - 1) / 2]
  const [a, b] = [points[n / 2 - 1], points[n / 2]]
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** Facing edges, one or two bends. */
function simple(from: End, to: End, flowsDown: boolean): Route[] {
  const out: Route[] = []
  for (const [s, e] of facing(from.box, to.box)) {
    const down = s === "top" || s === "bottom"
    for (const c of inLine(from, to, down))
      out.push(path([spot(from.box, s, c), spot(to.box, e, c)], from, to))
    for (const [p, q] of ports(from, to, s, e)) {
      for (const share of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const lane = down
          ? p.y + (q.y - p.y) * share
          : p.x + (q.x - p.x) * share
        out.push(path(via(p, q, lane, down), from, to))
      }
    }
  }
  // A choice reads best with its answers leaving from the sides.
  const bent = corners(from, to)
  if (!out.length) return bent
  if (from.type === "diamond")
    out.push(...bent.filter((r) => (r.start[1] === 0.5) === flowsDown))
  return out
}

/** One bend: out of one side, into the top or bottom, or the other way. */
function corners(from: End, to: End): Route[] {
  const [a, b] = [from.box, to.box]
  const side: Side = cx(b) > cx(a) ? "right" : "left"
  const level: Side = cy(b) > cy(a) ? "bottom" : "top"
  const out: Route[] = []
  if (gapX(a, { ...b, x: cx(b), w: 0 }) >= ROOM && gapY(a, b) >= -a.h / 2) {
    const p = spot(a, side)
    const q = spot(b, level === "bottom" ? "top" : "bottom")
    if (Math.abs(q.y - p.y) >= ROOM)
      out.push(path([p, { x: q.x, y: p.y }, q], from, to))
  }
  if (gapY(a, { ...b, y: cy(b), h: 0 }) >= ROOM && gapX(a, b) >= -a.w / 2) {
    const p = spot(a, level)
    const q = spot(b, side === "right" ? "left" : "right")
    if (Math.abs(q.x - p.x) >= ROOM)
      out.push(path([p, { x: p.x, y: q.y }, q], from, to))
  }
  return out
}

/** Around whatever is in between: along any clear lane beside a box. */
function detours(from: End, to: End, others: readonly End[]): Route[] {
  const all = [from, to, ...others].map((o) => o.box)
  // The nearest lane beside each box, and a few further out for when it is taken.
  const lanes = (lo: number, hi: number) =>
    [1, 2, 3, 5].flatMap((n) => [lo - n * CLEAR, hi + n * CLEAR])
  const once = (all: number[]) => [...new Set(all.map(Math.round))]
  const xs = once(all.flatMap((b) => lanes(b.x, b.x + b.w)))
  const ys = once(all.flatMap((b) => lanes(b.y, b.y + b.h)))
  const [a, b] = [from.box, to.box]
  const out = corners(from, to)
  for (const [s, e] of facing(a, b)) {
    const down = s === "top" || s === "bottom"
    const [p, q] = [spot(a, s), spot(b, e)]
    const room = down ? q.y - p.y : q.x - p.x
    const step = Math.sign(room) * Math.min(CLEAR, Math.abs(room) / 3)
    for (const lane of down ? xs : ys) {
      const points = down
        ? [
            p,
            { x: p.x, y: p.y + step },
            { x: lane, y: p.y + step },
            { x: lane, y: q.y - step },
            { x: q.x, y: q.y - step },
            q,
          ]
        : [
            p,
            { x: p.x + step, y: p.y },
            { x: p.x + step, y: lane },
            { x: q.x - step, y: lane },
            { x: q.x - step, y: q.y },
            q,
          ]
      out.push(path(points, from, to))
    }
    for (const lane of down ? ys : xs)
      if (down ? between(lane, p.y, q.y) : between(lane, p.x, q.x))
        out.push(path(via(p, q, lane, down), from, to))
  }
  // Out of one side and back into the same side of the other box.
  for (const s of ["left", "right", "top", "bottom"] as const) {
    const down = s === "top" || s === "bottom"
    const [p, q] = [spot(a, s), spot(b, s)]
    const beyond = (lane: number) =>
      s === "left"
        ? lane < Math.min(p.x, q.x)
        : s === "right"
          ? lane > Math.max(p.x, q.x)
          : s === "top"
            ? lane < Math.min(p.y, q.y)
            : lane > Math.max(p.y, q.y)
    for (const lane of down ? ys : xs)
      if (beyond(lane)) out.push(path(via(p, q, lane, down), from, to))
  }
  return out
}

/** The sides that look at each other with room between them, best first. */
function facing(a: Box, b: Box): [Side, Side][] {
  const out: [Side, Side][] = []
  if (gapY(a, b) >= ROOM)
    out.push(cy(b) > cy(a) ? ["bottom", "top"] : ["top", "bottom"])
  if (gapX(a, b) >= ROOM)
    out.push(cx(b) > cx(a) ? ["right", "left"] : ["left", "right"])
  return out
}

/** Only a rectangle is there all along its edge; others touch it halfway. */
const slides = (e: End) => e.type !== "diamond" && e.type !== "ellipse"

/** Where one straight line leaves the one box and meets the other. */
function inLine(from: End, to: End, down: boolean): number[] {
  const range = ({ box: b }: End) =>
    down ? [b.x, b.x + b.w] : [b.y, b.y + b.h]
  const centre = ({ box: b }: End) => (down ? cx(b) : cy(b))
  const inside = (e: End, c: number) => {
    const [lo, hi] = range(e)
    const edge = Math.min(16, (hi - lo) / 4)
    return slides(e)
      ? c >= lo + edge && c <= hi - edge
      : Math.abs(c - centre(e)) < 3
  }
  const [f, t] = [centre(from), centre(to)]
  const [a, b] = [range(from), range(to)]
  const shared = (Math.max(a[0], b[0]) + Math.min(a[1], b[1])) / 2
  return [f, t, f - 20, f + 20, shared].filter(
    (c) => inside(from, c) && inside(to, c)
  )
}

/** The centres, and spots beside them for when those are taken. */
function ports(from: End, to: End, s: Side, e: Side): [Point, Point][] {
  const shifts = (x: End) => (slides(x) ? [0, -18, 18] : [0])
  const at = (x: End, side: Side, by: number) => {
    const down = side === "top" || side === "bottom"
    const room = (down ? x.box.w : x.box.h) / 3
    const shift = Math.max(-room, Math.min(room, by))
    return spot(x.box, side, (down ? cx(x.box) : cy(x.box)) + shift)
  }
  return shifts(from).flatMap((f) =>
    shifts(to).map((t): [Point, Point] => [at(from, s, f), at(to, e, t)])
  )
}

function spot(b: Box, side: Side, along?: number): Point {
  switch (side) {
    case "left":
      return { x: b.x, y: along ?? cy(b) }
    case "right":
      return { x: b.x + b.w, y: along ?? cy(b) }
    case "top":
      return { x: along ?? cx(b), y: b.y }
    case "bottom":
      return { x: along ?? cx(b), y: b.y + b.h }
  }
}

const via = (p: Point, q: Point, lane: number, down: boolean): Point[] =>
  down
    ? [p, { x: p.x, y: lane }, { x: q.x, y: lane }, q]
    : [p, { x: lane, y: p.y }, { x: lane, y: q.y }, q]

function path(raw: Point[], from: End, to: End): Route {
  // Corners that are not corners: the same place, or on a straight stretch.
  const points: Point[] = []
  for (const p of raw) {
    const a = points[points.length - 1]
    if (a && same(a, p)) continue
    const b = points[points.length - 2]
    if (b && ((b.x === a.x && a.x === p.x) || (b.y === a.y && a.y === p.y)))
      points.pop()
    points.push(p)
  }
  return {
    points,
    start: share(points[0], from.box),
    end: share(points[points.length - 1], to.box),
    square: true,
  }
}

/** Centre to centre, cut off at the edges. */
export function slanted(a: Box, b: Box): Route {
  const across = Math.abs(cx(b) - cx(a)) >= Math.abs(cy(b) - cy(a))
  const [s, e]: [Side, Side] = across
    ? cx(b) >= cx(a)
      ? ["right", "left"]
      : ["left", "right"]
    : cy(b) >= cy(a)
      ? ["bottom", "top"]
      : ["top", "bottom"]
  const points = [spot(a, s), spot(b, e)]
  return {
    points,
    start: share(points[0], a),
    end: share(points[1], b),
    square: false,
  }
}

const share = (p: Point, b: Box): [number, number] => [
  b.w ? (p.x - b.x) / b.w : 0.5,
  b.h ? (p.y - b.y) / b.h : 0.5,
]

/** Pixels from the middle of the side the point is on. */
const offCentre = ([x, y]: [number, number], b: Box) =>
  x === 0 || x === 1 ? Math.abs(y - 0.5) * b.h : Math.abs(x - 0.5) * b.w

const gapX = (a: Box, b: Box) => Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w))
const gapY = (a: Box, b: Box) => Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h))
const between = (v: number, a: number, b: number) =>
  v > Math.min(a, b) + NEAR && v < Math.max(a, b) - NEAR
const same = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
/** Is any of the level or upright stretch p→q in the box, `by` wider all round? */
const crosses = (p: Point, q: Point, b: Box, by: number) =>
  Math.max(p.x, q.x) > b.x - by &&
  Math.min(p.x, q.x) < b.x + b.w + by &&
  Math.max(p.y, q.y) > b.y - by &&
  Math.min(p.y, q.y) < b.y + b.h + by
const around = (p: Point, s: Size): Box => ({
  x: p.x - s.w / 2,
  y: p.y - s.h / 2,
  w: s.w,
  h: s.h,
})
const touch = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const pairs = (points: readonly Point[]): [Point, Point][] =>
  points.slice(1).map((q, i) => [points[i], q])

/** How far apart two stretches run side by side; Infinity when they do not. */
function beside(a: Point, b: Point, c: Point, d: Point): number {
  const level = a.y === b.y
  if (level !== (c.y === d.y)) return Infinity
  const gap = level ? Math.abs(a.y - c.y) : Math.abs(a.x - c.x)
  if (gap >= 16) return Infinity
  const shared = level
    ? Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) -
      Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))
    : Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) -
      Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y))
  return shared > 6 ? gap : Infinity
}

/** Does the open segment p→q pass through the box (shrunk a little)? */
export function segmentHitsBox(
  p: { x: number; y: number },
  q: { x: number; y: number },
  b: Box
): boolean {
  const inset = 4
  const x1 = b.x + inset
  const y1 = b.y + inset
  const x2 = b.x + b.w - inset
  const y2 = b.y + b.h - inset
  // Liang–Barsky clipping.
  let t0 = 0
  let t1 = 1
  const dx = q.x - p.x
  const dy = q.y - p.y
  const checks: [number, number][] = [
    [-dx, p.x - x1],
    [dx, x2 - p.x],
    [-dy, p.y - y1],
    [dy, y2 - p.y],
  ]
  for (const [pp, qq] of checks) {
    if (pp === 0) {
      if (qq < 0) return false
      continue
    }
    const r = qq / pp
    if (pp < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
  }
  return t1 - t0 > 0.02
}
