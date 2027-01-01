import { expect, test } from "vitest"

import { NO_CORRECTIONS } from "@/packages/codemap/src/protocol"
import { scan } from "@/packages/codemap/src/scan"
import { diff, project } from "@/packages/codemap/src/view"

import { place, sizeOf } from "./layout"

const pkg = (name: string, more = {}) => JSON.stringify({ name, ...more })
const app = (name: string) =>
  pkg(name, {
    scripts: { dev: "next dev", start: "next start" },
    dependencies: { next: "16", core: "*" },
  })
const files = new Map([
  ["package.json", pkg("shop", { workspaces: ["apps/*", "packages/*"] })],
  ["apps/a/package.json", app("a")],
  ["apps/a/app/page.tsx", `import { x } from "core"\nexport default () => x`],
  ["apps/b/package.json", app("b")],
  ["apps/b/app/page.tsx", `import { x } from "core"\nexport default () => x`],
  ["packages/core/package.json", pkg("core", { main: "index.ts" })],
  ["packages/core/index.ts", "export const x = 1"],
])

test("an app's view leaves out apps that only share its packages", () => {
  const map = scan(files, "shop")
  const view = project(diff(map, map), NO_CORRECTIONS, "app:apps/a")!
  const ids = view.boxes.map((b) => b.id)
  expect(ids).toContain("package:packages/core")
  expect(ids).not.toContain("app:apps/b")
})

test("a view with many tables never overlaps them", () => {
  const box = (i: number) => ({ id: `t${i}`, name: `table_${i}`, detail: "" })
  const view = {
    boxes: Array.from({ length: 40 }, (_, i) => box(i)),
    lines: Array.from({ length: 38 }, (_, i) => ({
      from: `t${i}`,
      to: `t${i % 7 === 0 ? 39 : i % 5 === 0 ? 38 : 37}`,
    })).filter((l) => l.from !== l.to),
  } as never
  const at = place(view, {})
  const list = Object.values(at)
  const { w, h } = sizeOf({ name: "table_10", detail: "" })
  for (const [i, a] of list.entries())
    for (const b of list.slice(i + 1))
      expect(Math.abs(a[0] - b[0]) >= w || Math.abs(a[1] - b[1]) >= h).toBe(
        true
      )
})
