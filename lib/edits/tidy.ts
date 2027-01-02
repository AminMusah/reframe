import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"

import type { Box } from "@/lib/serializer"

import { middle, router, segmentHitsBox, setRoute, slanted } from "./route"

/**
 * Breathing room after an edit. The converter wraps a label to whatever width
 * the box had and grows it downward, and nothing else moves — so a renamed
 * box lands on its neighbour, a long arrow label hides under a shape, and a
 * new arrow runs straight through whatever is in between. This pass is pure
 * geometry, runs after every edit, and only touches what the edit disturbed:
 *
 *  1. boxes are sized for their label (one line up to MAX_W, else a few lines),
 *     keeping their centre;
 *  2. labelled arrows get enough length for the label;
 *  3. anything a grown or moved box now overlaps is pushed away, cascading;
 *     containers grow to keep their children;
 *  4. arrows bound to moved boxes follow them, and new ones are routed
 *     (lib/edits/route.ts).
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type El = Mutable<ExcalidrawElement>
type Text = Mutable<Extract<ExcalidrawElement, { type: "text" }>>
type Arrow = Mutable<Extract<ExcalidrawElement, { type: "arrow" | "line" }>>

export type Measure = (
  text: string,
  fontSize: number,
  fontFamily: number
) => { w: number; h: number }

const PAD = 14 // inside a box, around its label
const MAX_W = 320 // a label wraps beyond this box width
const MIN_W = 100
const MIN_H = 56
const GAP = 28 // between neighbouring boxes
const ARROW_MARGIN = 20 // between an arrow label and the boxes it joins
const ARROW_LABEL_W = 200 // an arrow label wraps beyond this
const MAX_SHOVE = 260 // a box is never moved further than this to make room
const MAX_PUSHES = 200

export const SHAPES = new Set(["rectangle", "ellipse", "diamond"])

const box = (el: {
  x: number
  y: number
  width: number
  height: number
}): Box => ({ x: el.x, y: el.y, w: el.width, h: el.height })
const cx = (b: Box) => b.x + b.w / 2
const cy = (b: Box) => b.y + b.h / 2

export function tidy(
  elements: El[],
  changedIds: Set<string>,
  measure: Measure,
  /** Which way an added box was placed; pushes from it go that way. */
  seeds: Map<string, { dx: number; dy: number }> = new Map(),
  /** Boxes the edit moves, with where to: applied here so their arrows follow. */
  moves: Map<string, { x: number; y: number }> = new Map()
): void {
  const live = elements.filter((e) => !e.isDeleted)
  const byId = new Map(live.map((e) => [e.id, e]))
  const shapes = live.filter((e) => SHAPES.has(e.type))
  // Free-standing text (a title, a note) takes part in the overlap pushes.
  const freeText = live.filter(
    (e) => e.type === "text" && !(e as Text).containerId
  )
  const pushable = [...shapes, ...freeText]
  const labelOf = (el: El): Text | undefined => {
    const b = el.boundElements?.find((x) => x.type === "text")
    return b ? (byId.get(b.id) as Text | undefined) : undefined
  }
  const arrows = live.filter(
    (e): e is Arrow => e.type === "arrow" || e.type === "line"
  )

  // Containers: shapes that hold other shapes. They are not pushed and they
  // do not push; at the end they grow to keep what they held. A box the edit
  // just added does not count as a child: dropped onto a bigger shape, it is
  // an overlap to resolve.
  const children = new Map<string, Set<string>>()
  for (const outer of shapes) {
    for (const inner of shapes) {
      if (outer === inner || seeds.has(inner.id)) continue
      if (contains(box(outer), box(inner))) {
        if (!children.has(outer.id)) children.set(outer.id, new Set())
        children.get(outer.id)!.add(inner.id)
      }
    }
  }
  for (const f of live.filter(
    (e) => e.type === "frame" || e.type === "magicframe"
  )) {
    const kids = live.filter((e) => e.frameId === f.id && SHAPES.has(e.type))
    if (kids.length) children.set(f.id, new Set(kids.map((k) => k.id)))
  }
  const isContainer = (id: string) => children.has(id)
  const moved = new Set<string>()
  // How far each box has been displaced, so pushes continue in that direction.
  const disp = new Map<string, { dx: number; dy: number }>(
    [...seeds].filter(([, d]) => d.dx || d.dy)
  )
  const nudge = (el: El, dx: number, dy: number) => {
    el.x += dx
    el.y += dy
    shiftLabel(el, labelOf(el), dx, dy)
    const d = disp.get(el.id) ?? { dx: 0, dy: 0 }
    disp.set(el.id, { dx: d.dx + dx, dy: d.dy + dy })
    moved.add(el.id)
  }
  const before = new Map(shapes.map((s) => [s.id, box(s)]))
  for (const [id, to] of moves) {
    const el = byId.get(id)
    if (el) nudge(el, to.x - el.x, to.y - el.y)
  }
  // Boxes step 1 sized for their label: neighbours make room for them, not
  // the other way round.
  const resized = new Set<string>()

  // 1. Size changed boxes for their labels.
  for (const s of shapes) {
    if (!changedIds.has(s.id) || isContainer(s.id)) continue
    const label = labelOf(s)
    if (!label) continue
    const fit = fitLabel(label, measure)
    // A diamond's label lives in its inner half; an ellipse's in about 70%.
    const room = s.type === "diamond" ? 2 : s.type === "ellipse" ? 1.4 : 1
    // Grow only — a box that merely gained an arrow keeps its size.
    const w = Math.max(s.width, MIN_W, fit.w * room + 2 * PAD)
    const h = Math.max(s.height, MIN_H, fit.h * room + 2 * PAD)
    if (Math.abs(w - s.width) < 1 && Math.abs(h - s.height) < 1) {
      // Still re-wrap the label to the box it has — with its size and
      // position: a text element keeps its own width and height, and
      // Excalidraw clips to them, so new lines without new bounds show up
      // as a cut-off, garbled label.
      label.text = fit.text
      label.width = fit.w
      label.height = fit.h
      label.x = cx(box(s)) - fit.w / 2
      label.y = cy(box(s)) - fit.h / 2
      continue
    }
    const c = { x: cx(box(s)), y: cy(box(s)) }
    s.x = c.x - w / 2
    s.y = c.y - h / 2
    s.width = w
    s.height = h
    label.text = fit.text
    label.width = fit.w
    label.height = fit.h
    label.x = c.x - fit.w / 2
    label.y = c.y - fit.h / 2
    moved.add(s.id)
    resized.add(s.id)
  }

  // Steps 2 and 3 run twice: making room for one arrow can be undone by a
  // push in step 3, and the second pass settles it.
  for (let pass = 0; pass < 2; pass++) {
    // 2. Labelled arrows need room for the label between their boxes.
    for (const a of arrows) {
      const from = a.startBinding && byId.get(a.startBinding.elementId)
      const to = a.endBinding && byId.get(a.endBinding.elementId)
      const label = labelOf(a)
      if (!from || !to || !label) continue
      if (!SHAPES.has(from.type) || !SHAPES.has(to.type)) continue
      const touched =
        changedIds.has(a.id) || changedIds.has(from.id) || changedIds.has(to.id)
      if (!touched) continue
      // Long arrow labels wrap rather than demanding a very long arrow.
      if (changedIds.has(a.id) || changedIds.has(label.id)) {
        const fit = fitLabel(label, measure, ARROW_LABEL_W)
        label.text = fit.text
        label.width = fit.w
        label.height = fit.h
      }
      // Measured, not stored: hand-drawn labels often carry generous widths.
      const m = measure(label.text, label.fontSize, label.fontFamily)
      const fb = box(from)
      const tb = box(to)
      const horizontal = Math.abs(cx(tb) - cx(fb)) >= Math.abs(cy(tb) - cy(fb))
      const gap = horizontal
        ? Math.max(tb.x - (fb.x + fb.w), fb.x - (tb.x + tb.w))
        : Math.max(tb.y - (fb.y + fb.h), fb.y - (tb.y + tb.h))
      // A bent arrow's label sits off-centre on its path: give it more room.
      const bent = a.points.length > 2 && !isStraight(a.points)
      const need =
        (horizontal ? m.w : m.h) +
        2 * ARROW_MARGIN +
        (bent ? 2 * ARROW_MARGIN : 0)
      if (gap >= need) continue
      // Never move a box that just grew for its label; prefer the end the edit
      // brought in, then the arrow's target.
      const candidates = [to, from].filter((e) => !resized.has(e.id))
      const mover =
        candidates.find((e) => changedIds.has(e.id)) ?? candidates[0]
      if (!mover) continue
      const other = mover === from ? to : from
      if (isContainer(mover.id)) continue
      const dir = horizontal
        ? Math.sign(cx(box(mover)) - cx(box(other))) || 1
        : Math.sign(cy(box(mover)) - cy(box(other))) || 1
      const delta = Math.min(need - gap, MAX_SHOVE)
      nudge(mover, horizontal ? dir * delta : 0, horizontal ? 0 : dir * delta)
    }

    // 3. Push whatever the grown or moved boxes now sit on, cascading.
    const queue = [
      ...new Set([
        ...moved,
        ...[...changedIds].filter((id) => shapes.some((s) => s.id === id)),
      ]),
    ]
    let pushes = 0
    while (queue.length && pushes < MAX_PUSHES) {
      const n = byId.get(queue.shift()!)
      if (!n || isContainer(n.id)) continue
      if (!SHAPES.has(n.type) && !freeText.includes(n)) continue
      for (const m of pushable) {
        if (m === n || isContainer(m.id)) continue
        const nb = box(n)
        const mb = box(m)
        if (!overlapsWithGap(nb, mb, GAP)) continue
        // Push the way the pusher itself travelled — but only things that lie
        // ahead of it; anything else, and a box that only grew, is pushed
        // along the axis where the two centres are furthest apart.
        const d = disp.get(n.id)
        const ccx = cx(mb) - cx(nb)
        const ccy = cy(mb) - cy(nb)
        const ahead = d && (d.dx || d.dy) && d.dx * ccx + d.dy * ccy > 0
        const dx = ahead ? d.dx : ccx
        const dy = ahead ? d.dy : ccy
        let mx = 0
        let my = 0
        if (Math.abs(dx) >= Math.abs(dy)) {
          const dir = Math.sign(dx) || 1
          mx = dir > 0 ? nb.x + nb.w + GAP - mb.x : nb.x - GAP - (mb.x + mb.w)
        } else {
          const dir = Math.sign(dy) || 1
          my = dir > 0 ? nb.y + nb.h + GAP - mb.y : nb.y - GAP - (mb.y + mb.h)
        }
        nudge(m, mx, my)
        queue.push(m.id)
        pushes++
      }
      // A box that is not one of a container's children must not sit on its
      // border: push it fully outside.
      for (const [cid, kids] of children) {
        if (kids.has(n.id) || n.id === cid) continue
        const c = byId.get(cid)
        if (!c) continue
        const cb = box(c)
        const nb = box(n)
        if (!overlapsWithGap(cb, nb, 0) || contains(cb, nb)) continue
        const outRight = cb.x + cb.w + GAP - nb.x
        const outLeft = nb.x + nb.w + GAP - cb.x
        const outDown = cb.y + cb.h + GAP - nb.y
        const outUp = nb.y + nb.h + GAP - cb.y
        const least = Math.min(outRight, outLeft, outDown, outUp)
        if (least === outRight) nudge(n, outRight, 0)
        else if (least === outLeft) nudge(n, -outLeft, 0)
        else if (least === outDown) nudge(n, 0, outDown)
        else nudge(n, 0, -outUp)
        queue.push(n.id)
      }
    }
  }

  // Containers grow to keep their children (with a margin), never shrink.
  for (const [id, kids] of children) {
    const c = byId.get(id)
    if (!c) continue
    const { w, h } = box(c)
    let { x, y } = box(c)
    let x2 = x + w
    let y2 = y + h
    for (const kid of kids) {
      const k = byId.get(kid)
      if (!k) continue
      x = Math.min(x, k.x - GAP)
      y = Math.min(y, k.y - GAP)
      x2 = Math.max(x2, k.x + k.width + GAP)
      y2 = Math.max(y2, k.y + k.height + GAP)
    }
    if (x !== c.x || y !== c.y || x2 - x !== c.width || y2 - y !== c.height) {
      const label = labelOf(c)
      const labelTop = label ? label.y - c.y : 0
      c.x = x
      c.y = y
      c.width = x2 - x
      c.height = y2 - y
      if (label) {
        // A container's label lives near its top edge; keep it there.
        label.x = cx(box(c)) - label.width / 2
        label.y = y + labelTop
      }
      moved.add(c.id)
    }
  }

  // 4. Arrows follow their boxes; new ones are routed around obstacles.
  const ends = (a: Arrow) => {
    const from = a.startBinding && byId.get(a.startBinding.elementId)
    const to = a.endBinding && byId.get(a.endBinding.elementId)
    return from && to && SHAPES.has(from.type) && SHAPES.has(to.type)
      ? { from: end(from), to: end(to) }
      : null
  }
  const follows = (a: Arrow) =>
    moved.has(a.startBinding?.elementId ?? "") ||
    moved.has(a.endBinding?.elementId ?? "") ||
    changedIds.has(a.id)
  const obstacles = shapes.filter((s) => !isContainer(s.id)).map(end)
  const lines = router(
    obstacles,
    arrows.flatMap((a) => ends(a) ?? [])
  )
  for (const a of arrows) {
    const e = ends(a)
    if (e && !follows(a)) lines.keep(e.from, e.to, scenePoints(a))
  }
  for (const a of arrows) {
    const from = a.startBinding && byId.get(a.startBinding.elementId)
    const to = a.endBinding && byId.get(a.endBinding.elementId)
    if (!from || !to || !SHAPES.has(from.type) || !SHAPES.has(to.type)) continue
    if (!follows(a)) continue
    const square =
      changedIds.has(a.id) || ("elbowed" in a && a.elbowed === true)
    if (!square && a.points.length > 2 && !isStraight(a.points)) {
      // A hand-drawn multi-point arrow keeps its shape; only its ends move,
      // each staying on the same edge of its box, at the same spot along it.
      const last = a.points.length - 1
      const scene = a.points.map(([px, py]) => [a.x + px, a.y + py])
      const fb0 = before.get(from.id)
      const tb0 = before.get(to.id)
      if (moved.has(from.id) && fb0) {
        const p = sameEdge(fb0, box(from), { x: scene[0][0], y: scene[0][1] })
        scene[0] = [p.x, p.y]
      }
      if (moved.has(to.id) && tb0) {
        const p = sameEdge(tb0, box(to), {
          x: scene[last][0],
          y: scene[last][1],
        })
        scene[last] = [p.x, p.y]
      }
      a.x = scene[0][0]
      a.y = scene[0][1]
      a.points = scene.map(([sx, sy]) => [
        sx - a.x,
        sy - a.y,
      ]) as unknown as typeof a.points
      const xs = scene.map((q) => q[0])
      const ys = scene.map((q) => q[1])
      a.width = Math.max(...xs) - Math.min(...xs)
      a.height = Math.max(...ys) - Math.min(...ys)
      continue
    }
    const label = labelOf(a)
    const size = label && { w: label.width, h: label.height }
    // A straight arrow the author drew stays straight while nothing is in its way.
    const direct = slanted(box(from), box(to))
    const clear = obstacles.every(
      (o) =>
        o.id === from.id ||
        o.id === to.id ||
        !segmentHitsBox(direct.points[0], direct.points[1], o.box)
    )
    setRoute(
      a,
      !square && clear ? direct : lines.route(end(from), end(to), size)
    )
    if (label) {
      const mid = middle(scenePoints(a))
      label.x = mid.x - label.width / 2
      label.y = mid.y - label.height / 2
    }
  }

  // Everything that moved needs a version bump so the scene picks it up.
  for (const id of moved) {
    const el = byId.get(id)
    if (!el) continue
    bump(el)
    const label = labelOf(el)
    if (label) bump(label)
  }
  for (const a of arrows) {
    const from = a.startBinding?.elementId
    const to = a.endBinding?.elementId
    if (
      (from && moved.has(from)) ||
      (to && moved.has(to)) ||
      changedIds.has(a.id)
    ) {
      bump(a)
      const label = labelOf(a)
      if (label) bump(label)
    }
  }
}

/** Wrap a label into lines no wider than MAX_W (minus padding). */
export function fitLabel(
  label: Pick<
    Text,
    "originalText" | "text" | "fontSize" | "fontFamily" | "lineHeight"
  >,
  measure: Measure,
  maxLine = MAX_W - 2 * PAD
): { text: string; w: number; h: number } {
  const raw = (label.originalText || label.text).replace(/\s+/g, " ").trim()
  const lineH = label.fontSize * (label.lineHeight ?? 1.25)
  const words = raw.split(" ")
  const lines: string[] = []
  let current = ""
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (
      measure(candidate, label.fontSize, label.fontFamily).w <= maxLine ||
      !current
    ) {
      current = candidate
    } else {
      lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  const w = Math.max(
    ...lines.map((l) => measure(l, label.fontSize, label.fontFamily).w)
  )
  return { text: lines.join("\n"), w, h: lines.length * lineH }
}

/** A polyline whose interior points all lie on the start→end line. */
function isStraight(points: readonly (readonly [number, number])[]): boolean {
  const [x0, y0] = points[0]
  const [x1, y1] = points[points.length - 1]
  const len = Math.hypot(x1 - x0, y1 - y0) || 1
  return points.every(([x, y]) => {
    const d = Math.abs((y1 - y0) * x - (x1 - x0) * y + x1 * y0 - y1 * x0) / len
    return d <= 3
  })
}

/**
 * A point that sat on (or near) one edge of `was` lands on the same edge of
 * `now`, the same fraction of the way along it.
 */
function sameEdge(was: Box, now: Box, p: { x: number; y: number }) {
  const d = {
    left: Math.abs(p.x - was.x),
    right: Math.abs(p.x - (was.x + was.w)),
    top: Math.abs(p.y - was.y),
    bottom: Math.abs(p.y - (was.y + was.h)),
  }
  const edge = (Object.keys(d) as (keyof typeof d)[]).reduce((a, b) =>
    d[a] <= d[b] ? a : b
  )
  const tx = was.w ? (p.x - was.x) / was.w : 0.5
  const ty = was.h ? (p.y - was.y) / was.h : 0.5
  switch (edge) {
    case "left":
      return { x: now.x, y: now.y + now.h * ty }
    case "right":
      return { x: now.x + now.w, y: now.y + now.h * ty }
    case "top":
      return { x: now.x + now.w * tx, y: now.y }
    default:
      return { x: now.x + now.w * tx, y: now.y + now.h }
  }
}

function shiftLabel(el: El, label: Text | undefined, dx: number, dy: number) {
  if (!label) return
  label.x += dx
  label.y += dy
}

export function bump(el: El) {
  el.version += 1
  el.versionNonce = Math.floor(Math.random() * 2 ** 31)
  el.updated = Date.now()
}

function contains(outer: Box, inner: Box): boolean {
  if (outer.w * outer.h < inner.w * inner.h * 2.5) return false
  const x1 = Math.max(outer.x, inner.x)
  const y1 = Math.max(outer.y, inner.y)
  const x2 = Math.min(outer.x + outer.w, inner.x + inner.w)
  const y2 = Math.min(outer.y + outer.h, inner.y + inner.h)
  const overlap = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  return inner.w * inner.h > 0 && overlap / (inner.w * inner.h) >= 0.5
}

export function overlapsWithGap(a: Box, b: Box, gap: number): boolean {
  return (
    a.x < b.x + b.w + gap &&
    b.x < a.x + a.w + gap &&
    a.y < b.y + b.h + gap &&
    b.y < a.y + a.h + gap
  )
}

const end = (el: El) => ({ id: el.id, box: box(el), type: el.type })
const scenePoints = (a: Arrow) =>
  a.points.map(([x, y]) => ({ x: a.x + x, y: a.y + y }))
