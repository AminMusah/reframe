import { expect, test } from "vitest"

import { grade, regressions } from "../corpus/grade"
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
const truth = { name: "x", repo: "x/x", commit: "0" }

test("spelling does not matter, drawing a table twice does", () => {
  const g = grade(drawn(["postgres", "User"], ["postgres", "users"]), {
    ...truth,
    sql: "users order_items",
  })
  expect(g).toMatchObject({
    found: 1,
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
  const map = drawn()
  map.gaps.push({
    id: "x",
    kind: "not-read",
    on: "project",
    says: "",
    evidence: [],
  })
  expect(grade(map, t).silent).toEqual([])
})

test("finding one table does not pay for losing another", () => {
  const t = { ...truth, sql: "users orders" }
  const before = grade(drawn(["postgres", "users"]), t)
  const now = grade(drawn(["postgres", "orders"]), t)
  expect(regressions("x", before, now)).toContain("x: no longer found: users")
})
