import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"

const ROOT = path.resolve(import.meta.dirname, "..")
const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|css)$/

/** Started by a tool or by hand, so no file has to name them. */
const STARTS = [
  /^app\//, // Next.js, by file name
  /^convex\//, // Convex, every file is an endpoint
  /^scripts\//, // by hand
  /\.test\.tsx?$/, // Vitest
  /^[^/]+\.config\.\w+$/, // the tools at the root
]

/** Where a file can be started by its path: `"map": "tsx packages/…/cli.ts"`. */
const LISTS = /(^|\/)package\.json$|^[^/]+\.json$|^\.github\//

/** Ours to keep tidy: no skills, no generated code, no ambient types. */
const NOT_OURS = /^\.(agents|claude)\/|(^|\/)_generated\/|\.d\.ts$/

/** Every piece of text in a file that could be the path of another one. */
function named(file: string, text: string): string[] {
  if (!/\.[cm]?[jt]sx?$/.test(file))
    return [...text.matchAll(/[\w@.()/-]+/g)].map((m) => m[0])
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) found.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest))
  return found
}

/** Files that nothing leads to from a start. `read` gives a file's text. */
function unused(files: string[], read: (file: string) => string): string[] {
  const code = new Set(files.filter((f) => CODE.test(f) && !NOT_OURS.test(f)))
  const find = (from: string, name: string) => {
    const places = name.startsWith("@/")
      ? [name.slice(2)]
      : [path.posix.join(path.posix.dirname(from), name), name]
    // Without an ending only a path counts: "button" is a word, "./button" a file.
    const endings = /^(@|\.\.?)\//.test(name)
      ? ["", ".ts", ".tsx", ".mjs", ".js", ".css", "/index.ts", "/index.tsx"]
      : [""]
    return places
      .flatMap((place) => [
        ...endings.map((end) => place + end),
        place.replace(/\.js(x?)$/, ".ts$1"),
      ])
      .find((place) => code.has(place))
  }
  const queue = files.filter(
    (f) => LISTS.test(f) || (code.has(f) && STARTS.some((s) => s.test(f)))
  )
  const used = new Set(queue)
  for (const file of queue)
    for (const name of named(file, read(file))) {
      const to = find(file, name)
      if (!to || used.has(to)) continue
      used.add(to)
      queue.push(to)
    }
  return [...code].filter((f) => !used.has(f)).sort()
}

const ADVICE = `
Nothing uses the files listed below. For each one:
- you meant to use it: import it where it is needed;
- you do not need it: delete it, and take packages only it used out of package.json.
Do not add an import only to pass this test. If the file is right and is started
some other way, say how: name its path in a package.json script, or, when a tool
finds it by folder or file name, add that to STARTS in scripts/unused.test.ts.
`

it("has no file that nothing uses", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-coz", "--exclude-standard"],
    { cwd: ROOT, encoding: "utf8" }
  )
    .split("\0")
    .filter((f) => f && fs.existsSync(path.join(ROOT, f)))
  expect(
    unused(files, (f) => fs.readFileSync(path.join(ROOT, f), "utf8")),
    ADVICE
  ).toEqual([])
})

it("knows every way a file is used, and is not fooled by a comment", () => {
  const project: Record<string, string> = {
    "package.json": `{ "scripts": { "job": "tsx tools/by-script.ts" } }`,
    "app/page.tsx": `import { A } from "@/components/a"
      import type { T } from "../lib/types"
      const Late = () => import("../components/late")
      const worker = new URL("../lib/worker.ts", import.meta.url)
      // import { B } from "@/components/commented-out"`,
    "app/globals.css": `@import "../components/look.css";`,
    "components/a.tsx": `export * from "./again"`,
    "components/again.tsx": "",
    "components/late.tsx": "",
    "components/look.css": "",
    "components/commented-out.tsx": "",
    "components/left.tsx": `import "./right"`,
    "components/right.tsx": `import "./left"`,
    "lib/types.ts": "",
    "lib/worker.ts": "",
    "lib/env.d.ts": "",
    "lib/a.test.ts": `import "./only-tested"`,
    "lib/only-tested.ts": "",
    "tools/by-script.ts": "",
  }
  expect(unused(Object.keys(project), (f) => project[f])).toEqual([
    "components/commented-out.tsx",
    "components/left.tsx",
    "components/right.tsx",
  ])
})
