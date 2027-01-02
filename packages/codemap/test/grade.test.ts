import { describe, expect, test } from "vitest"

import { grade, gradeGenerated, regressions } from "../corpus/grade"
import type { ArchMap } from "../src"

const drawn = (...tables: [string, string, number?][]): ArchMap => ({
  name: "x",
  nodes: tables.map(([parent, name, fields = 1], i) => ({
    id: `${i}`,
    kind: "table",
    name,
    parent: `database:${parent}`,
    fields: Array.from({ length: fields }, () => ({ name: "a", type: "b" })),
    evidence: [],
  })),
  edges: [],
  packages: {},
  broken: [],
  gaps: [],
})
/** The same, on a map that admits something is missing. */
const warned = (...tables: Parameters<typeof drawn>): ArchMap => ({
  ...drawn(...tables),
  gaps: [{ id: "x", kind: "not-read", on: "project", says: "", evidence: [] }],
})
const truth = { name: "x", repo: "x/x", commit: "0" }

test("spelling does not matter, drawing a table twice does", () => {
  const g = grade(drawn(["postgres", "User"], ["postgres", "users"]), {
    ...truth,
    sql: "users order_items",
  })
  expect(g).toMatchObject({
    found: { users: 1 },
    missed: ["order_items"],
    invented: ["users"],
  })
})

test("a table in the wrong database is a miss and an invention", () => {
  const g = grade(drawn(["mongodb", "users"]), { ...truth, sql: "users" })
  expect(g).toMatchObject({ missed: ["users"], invented: ["users"] })
})

test("a miss is silent unless the map says something is missing", () => {
  const t = { ...truth, sql: "users" }
  expect(grade(drawn(), t).silent).toEqual(["users"])
  expect(grade(warned(), t).silent).toEqual([])
  expect(regressions({}, { x: grade(drawn(), t) })).toEqual([
    "x: users missing without a word about it",
  ])
})

describe("a worse result cannot be recorded", () => {
  const t = { ...truth, sql: "users orders" }
  const before = { x: grade(warned(["postgres", "users", 3]), t) }

  test.each([
    [
      "another table found does not pay for a lost one",
      { x: grade(warned(["postgres", "orders"]), t) },
      "x: users is no longer found",
    ],
    [
      "a table drawn with fewer fields",
      { x: grade(warned(["postgres", "users", 1]), t) },
      "x: users went from 3 to 1 fields",
    ],
    [
      "a missed table that is no longer asked about",
      { x: grade(warned(["postgres", "users", 3]), { ...t, sql: "users" }) },
      "x: orders is no longer asked about",
    ],
    ["a project that is no longer scanned", {}, "x: no longer scanned"],
    [
      "a new project that starts with an invented table",
      { ...before, y: grade(warned(["postgres", "ghost"]), truth) },
      "y: invented ghost",
    ],
  ])("%s", (_, now, says) => {
    expect(regressions(before, now)).toEqual([says])
  })

  test("one invented table does not excuse another", () => {
    const a = { x: grade(warned(["postgres", "ghost"]), truth) }
    const b = { x: grade(warned(["postgres", "spook"]), truth) }
    expect(regressions(a, b)).toEqual(["x: invented spook"])
  })

  test("asking about one more table is allowed", () => {
    const more = { ...t, sql: "users orders refunds" }
    const now = { x: grade(warned(["postgres", "users", 3]), more) }
    expect(regressions(before, now)).toEqual([])
  })
})

describe("against a list the project's tools wrote", () => {
  const map = warned(["postgres", "Activity", 3], ["postgres", "orders", 2])

  test("a table under another name is missing, and one more is no mistake", () => {
    const { score, extra } = gradeGenerated(map, ["Log_Activity", "orders"])
    expect(score).toMatchObject({ found: { orders: 2 }, invented: [] })
    expect(score.missed).toEqual(["Log_Activity"])
    expect(extra).toEqual(["Activity"])
    expect(gradeGenerated(map, ["order"]).score.missed).toEqual(["order"])
  })

  test("a better scanner may be recorded, and then not lost again", () => {
    const now = { x: gradeGenerated(map, ["Log_Activity", "orders"]).score }
    const fixed = warned(
      ["postgres", "Log_Activity"],
      ["postgres", "orders", 2]
    )
    const later = {
      x: gradeGenerated(fixed, ["Log_Activity", "orders"]).score,
    }
    expect(regressions(now, later)).toEqual([])
    expect(regressions(later, now)).toEqual([
      "x: Log_Activity is no longer found",
    ])
  })

  test("a crash is one line that names the project", () => {
    const now = { x: { ...grade(drawn(), truth), crashed: "RangeError" } }
    expect(regressions({}, now)).toEqual([
      "x: the scan crashed with RangeError",
    ])
  })
})
