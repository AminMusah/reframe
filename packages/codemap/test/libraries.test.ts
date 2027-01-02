import { describe, expect, test } from "vitest"

import { scan, type ArchMap } from "../src"
import { LIBRARIES } from "../src/libraries"

/**
 * Every library, in every way its names can reach a file. A new library needs
 * one example here and then meets all of these; a new way to import is added
 * once and then meets every library.
 */
type Example = {
  module: string
  /** What the program needs besides the tables. */
  deps: string[]
  client: string
  names: string[]
  /** `n("Schema")` is the name by which the file knows `Schema`. */
  body: (n: (name: string) => string) => string
  tables: Record<string, string[]>
}

const EXAMPLES: Record<string, Example> = {
  Mongoose: {
    module: "mongoose",
    deps: ["mongoose"],
    client: "",
    names: ["Schema", "model"],
    body: (n) => `
const fields = { total: Number, buyer: { type: String, ref: "User" } }
export const Order = ${n("model")}("Order", new ${n("Schema")}(fields))
export const User = ${n("model")}("User", ${n("Schema")}({ email: String }))`,
    tables: { Order: ["total", "buyer"], User: ["email"] },
  },
  Drizzle: {
    module: "drizzle-orm/pg-core",
    deps: ["drizzle-orm", "pg"],
    client: `import { drizzle } from "drizzle-orm/node-postgres"\nexport const db = drizzle(url)`,
    names: ["pgTable", "text", "pgTableCreator"],
    body: (n) => `
const dated = { created: ${n("text")}("created") }
const prefixed = ${n("pgTableCreator")}((name) => name)
export const users = ${n("pgTable")}("users", { email: ${n("text")}("email"), ...dated })
export const orders = prefixed("orders", { buyer: ${n("text")}("buyer").references(() => users.email) })`,
    tables: { users: ["created", "email"], orders: ["buyer"] },
  },
  Convex: {
    module: "convex/server",
    deps: ["convex"],
    client: "",
    names: ["defineSchema", "defineTable"],
    body: (n) => `
import { v } from "convex/values"
const users = ${n("defineTable")}({ email: v.string() }).index("by_email", ["email"])
const tables = { users, orders: ${n("defineTable")}({ buyer: v.id("users") }) }
export default ${n("defineSchema")}(tables)`,
    tables: { users: ["email"], orders: ["buyer"] },
  },
}

const list = (names: string[], join: string) =>
  names.map((n) => `${n}${join}${n}_`).join(", ")
const plain = (n: string) => n
const renamed = (n: string) => `${n}_`
const member = (n: string) => `lib.${n}`

const IMPORTS: Record<
  string,
  (e: Example) => { head: string; name: (n: string) => string; via?: string }
> = {
  named: (e) => ({
    head: `import { ${e.names} } from "${e.module}"`,
    name: plain,
  }),
  renamed: (e) => ({
    head: `import { ${list(e.names, " as ")} } from "${e.module}"`,
    name: renamed,
  }),
  "the whole module": (e) => ({
    head: `import * as lib from "${e.module}"`,
    name: member,
  }),
  default: (e) => ({ head: `import lib from "${e.module}"`, name: member }),
  require: (e) => ({
    head: `const lib = require("${e.module}")`,
    name: member,
  }),
  "require, taken apart": (e) => ({
    head: `const { ${list(e.names, ": ")} } = require("${e.module}")`,
    name: renamed,
  }),
  "taken apart later": (e) => ({
    head: `import * as lib from "${e.module}"\nconst { ${e.names} } = lib`,
    name: plain,
  }),
  "another file that passes names on": (e) => ({
    head: `import { ${e.names} } from "./lib"`,
    name: plain,
    via: `export { ${e.names} } from "${e.module}"`,
  }),
  "another file that passes everything on": (e) => ({
    head: `import { ${e.names} } from "./lib"`,
    name: plain,
    via: `export * from "${e.module}"`,
  }),
}

function map(e: Example, style: string, libraries = LIBRARIES): ArchMap {
  const { head, name, via = "" } = IMPORTS[style](e)
  return scan(
    new Map([
      [
        "package.json",
        JSON.stringify({
          name: "shop",
          dependencies: Object.fromEntries(e.deps.map((d) => [d, "1"])),
          scripts: { start: "node src/main.ts" },
        }),
      ],
      ["src/main.ts", `import "./db"\nimport "../convex/schema"`],
      ["src/db.ts", e.client],
      ["convex/lib.ts", via],
      ["convex/schema.ts", `${head}\n${e.body(name)}`],
    ]),
    "shop",
    undefined,
    undefined,
    libraries
  )
}

const tablesOf = (m: ArchMap) =>
  Object.fromEntries(
    m.nodes
      .filter((n) => n.kind === "table")
      .map((n) => [n.name, n.fields?.map((f) => f.name)])
  )

test("every library has an example", () => {
  expect(Object.keys(EXAMPLES).sort()).toEqual(
    LIBRARIES.map((l) => l.name).sort()
  )
})

describe.each(Object.keys(EXAMPLES))("%s", (library) => {
  const e = EXAMPLES[library]

  test.each(Object.keys(IMPORTS))("imported as: %s", (style) => {
    const m = map(e, style)
    expect(tablesOf(m)).toEqual(e.tables)
    expect(m.gaps.map((g) => g.says)).toEqual([])
  })

  test("the file is connected to the tables it declares", () => {
    const to = map(e, "named")
      .edges.filter((x) => x.from === "file:convex/schema.ts")
      .map((x) => x.to.split("/").at(-1))
    expect(to).toEqual(expect.arrayContaining(Object.keys(e.tables)))
  })

  test("one table refers to the other", () => {
    expect(map(e, "named").edges.filter((x) => x.kind === "ref")).toHaveLength(
      1
    )
  })

  test("without it, the map says what is missing", () => {
    const others = LIBRARIES.filter((l) => l.name !== library)
    const m = map(e, "named", others)
    expect(tablesOf(m)).toEqual({})
    expect(m.gaps.map((g) => g.says).join()).toContain(`Uses ${library}`)
  })
})
