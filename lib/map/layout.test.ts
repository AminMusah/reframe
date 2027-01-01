import { expect, test } from "vitest"

import { scan } from "@/packages/codemap/src"
import { NO_CORRECTIONS } from "@/packages/codemap/src/protocol"
import {
  diff,
  project,
  TOP,
  type Box,
  type View,
} from "@/packages/codemap/src/view"

import { place, sizeOf, type Placed } from "./layout"

const view = (ids: string[], lines: [string, string][]): View => ({
  id: TOP,
  title: "t",
  path: [],
  boxes: ids.map((id): Box => ({
    id,
    kind: "service",
    name: id,
    detail: "",
    outside: false,
    opens: false,
    unknown: false,
    unused: false,
    unclear: false,
    gaps: [],
    inside: 0,
    recheck: false,
    nodes: [id],
  })),
  lines: lines.map(([from, to]) => ({
    id: `${from}→${to}`,
    from,
    to,
    names: [],
    evidence: [],
    unknown: false,
  })),
})

const overlaps = (v: View, p: Placed) =>
  v.boxes.flatMap((a, i) =>
    v.boxes.slice(i + 1).filter((b) => {
      const [A, B] = [sizeOf(a), sizeOf(b)]
      const [[ax, ay], [bx, by]] = [p[a.id], p[b.id]]
      return ax < bx + B.w && bx < ax + A.w && ay < by + B.h && by < ay + A.h
    })
  )

test("a new box takes free space and nothing else moves", () => {
  const v = view(
    ["web", "api", "db"],
    [
      ["web", "api"],
      ["api", "db"],
    ]
  )
  const first = place(v, {})
  const moved: Placed = { ...first, db: [900, 40] }
  const more = view(
    ["web", "api", "db", "mail", "pay", "logs", "alone"],
    [
      ["web", "api"],
      ["api", "db"],
      ["api", "mail"],
      ["api", "pay"],
      ["api", "logs"],
    ]
  )
  const next = place(more, moved)
  for (const id of ["web", "api", "db"] as const) {
    expect(next[id]).toEqual(moved[id])
  }
  expect(overlaps(more, next)).toEqual([])
})

test("a first layout never overlaps, connected or not", () => {
  const ids = Array.from({ length: 40 }, (_, i) => `box-${i}`)
  const v = view(
    ids,
    ids.slice(1, 15).map((id) => ["box-0", id])
  )
  expect(overlaps(v, place(v, {}))).toEqual([])
})

/* ---------- what is visible, and what counts as changed ---------- */

const pkg = JSON.stringify({
  name: "shop",
  dependencies: { next: "1", "@ai-sdk/openai": "1", "@ai-sdk/groq": "1" },
  scripts: { dev: "next dev" },
})
const page = (body: string, extra: Record<string, string> = {}) =>
  scan(
    new Map(
      Object.entries({ "package.json": pkg, "app/page.tsx": body, ...extra })
    ),
    "shop"
  )
const use = (...names: string[]) =>
  names
    .map((n) => `import { ${n} } from "@ai-sdk/${n}"`)
    .concat(`export default () => [${names.join(", ")}]`)
    .join("\n")

const top = (d: ReturnType<typeof diff>, c = NO_CORRECTIONS) =>
  project(d, c, TOP)!

test("three services of a kind are shown as one box that opens", () => {
  const m = page(use("openai", "groq", "mistral"))
  const d = diff(m, m)
  const group = top(d).boxes.find((b) => b.kind === "group")
  expect(group?.name).toBe("AI providers")
  expect(top(d).lines).toHaveLength(1)
  const inside = project(d, NO_CORRECTIONS, group!.id)!
  expect(inside.boxes.filter((b) => !b.outside).map((b) => b.name)).toEqual([
    "Groq",
    "Mistral",
    "OpenAI",
  ])
})

test("added and removed services are both visible until seen", () => {
  const d = diff(page(use("openai")), page(use("groq")))
  const marks = Object.fromEntries(top(d).boxes.map((b) => [b.name, b.mark]))
  expect(marks).toMatchObject({ Groq: "new", OpenAI: "removed" })
  expect(
    top(d)
      .lines.map((l) => l.mark)
      .sort()
  ).toEqual(["new", "removed"])
  const now = page(use("groq"))
  expect(diff(now, now).count).toBe(0)
})

test("a moved folder is one change, not a removal and an addition", () => {
  const files = {
    "lib/a.ts": "export const a = 1",
    "lib/b.ts": "export const b = 1",
  }
  const moved = Object.fromEntries(
    Object.entries(files).map(([p, t]) => [p.replace("lib/", "core/"), t])
  )
  const d = diff(page(use("openai"), files), page(use("openai"), moved))
  expect(d.moved.get("folder:core")).toBe("folder:lib")
  expect([...d.nodes]).toEqual([["folder:core", "changed"]])
  expect(top(d).boxes.find((b) => b.kind === "app")?.inside).toBe(1)
})

test("a correction outlives a scan, and is questioned when its subject changes", () => {
  const m = page(use("openai", "groq"))
  const c = {
    ...NO_CORRECTIONS,
    renamed: { "service:openai": { name: "Our model", was: "OpenAI" } },
    hidden: { "service:groq": { was: "Groq" } },
  }
  expect(top(diff(m, m), c).boxes.map((b) => b.name)).toEqual([
    "Frontend",
    "Our model",
  ])
  const stale = { ...c, hidden: { "service:groq": { was: "Something else" } } }
  const back = top(diff(m, m), stale).boxes.find((b) => b.name === "Groq")
  expect(back?.recheck).toBe(true)
})
