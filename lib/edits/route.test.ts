import { describe, expect, it } from "vitest"

import { middle, router, segmentHitsBox, type End, type Point } from "./route"

const at = (id: string, x: number, y: number, w = 150, h = 60): End => ({
  id,
  box: { x, y, w, h },
  type: "rectangle",
})
const square = (points: Point[]) =>
  points.slice(1).every((q, i) => q.x === points[i].x || q.y === points[i].y)

describe("how an arrow runs", () => {
  it("bends at right angles between boxes that do not line up", () => {
    const [a, b] = [at("a", 0, 0), at("b", 400, 200)]
    const r = router([a, b]).route(a, b)
    expect(r.square).toBe(true)
    expect(r.points.length).toBe(4)
    expect(square(r.points)).toBe(true)
  })

  it("is one straight line between boxes that line up, or nearly do", () => {
    const a = at("a", 0, 0)
    for (const b of [at("b", 400, 0), at("b", 400, 12), at("b", 8, 300)]) {
      const r = router([a, b]).route(a, b)
      expect(r.points.length).toBe(2)
      expect(square(r.points)).toBe(true)
    }
  })

  it("is straight where there is no room for a bend", () => {
    const [a, b] = [at("a", 0, 0, 300, 200), at("b", 20, 20, 80, 40)]
    expect(router([a, b]).route(a, b).square).toBe(false)
  })

  it("goes around what is in between, in every direction", () => {
    const a = at("a", 0, 0)
    for (const [x, y] of [
      [0, 400],
      [0, -400],
      [600, 0],
      [-600, 0],
      [500, 400],
    ]) {
      const b = at("b", x, y)
      const wall = at("wall", x / 2 - 20, y / 2 - 20, 190, 100)
      const r = router([a, b, wall]).route(a, b)
      expect(square(r.points)).toBe(true)
      for (const [i, q] of r.points.slice(1).entries())
        for (const o of [a, b, wall])
          expect(segmentHitsBox(r.points[i], q, o.box)).toBe(false)
    }
  })

  it("keeps two arrows between the same boxes apart", () => {
    const [a, b] = [at("a", 0, 0), at("b", 0, 300)]
    const lines = router([a, b])
    const there = lines.route(a, b)
    const back = lines.route(b, a)
    expect(Math.abs(there.points[0].x - back.points[0].x)).toBeGreaterThan(10)
  })

  it("does not draw an arrow over one it has nothing to do with", () => {
    const [a, b] = [at("a", 0, 0, 300), at("b", 320, 0, 300)]
    const [c, d] = [at("c", 100, 300, 300), at("d", 280, 300, 300)]
    const lines = router([a, b, c, d])
    const lane = (from: End, to: End) => lines.route(from, to).points[1].y
    expect(Math.abs(lane(a, d) - lane(b, c))).toBeGreaterThan(6)
  })

  it("leaves a diamond from the side, so answers do not share a stretch", () => {
    const ask = { ...at("ask", 200, 0, 170, 170), type: "diamond" }
    const no = at("no", 0, 300)
    const r = router([ask, no]).route(ask, no)
    expect(r.start).toEqual([0, 0.5])
    expect(r.end).toEqual([0.5, 0])
  })

  it("keeps a label off the boxes", () => {
    const [a, b] = [at("a", 0, 0), at("b", 500, 200)]
    const wall = at("wall", 300, 60, 100, 60)
    const r = router([a, b, wall]).route(a, b, { w: 80, h: 25 })
    const m = middle(r.points)
    expect(
      m.x + 40 <= 300 || m.x - 40 >= 400 || m.y + 12 <= 60 || m.y - 12 >= 120
    ).toBe(true)
  })

  it("does not brush past a box when there is room elsewhere", () => {
    const [a, b] = [at("a", 0, 0), at("b", 0, 400)]
    const wall = at("wall", -100, 180, 180, 60)
    const { points } = router([a, b, wall]).route(a, b)
    for (const [i, q] of points.slice(1).entries())
      expect(
        segmentHitsBox(points[i], q, { x: -112, y: 168, w: 204, h: 84 })
      ).toBe(false)
  })
})
