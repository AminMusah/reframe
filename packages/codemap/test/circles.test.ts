import { expect, test } from "vitest"

import { scan } from "../src/scan"

const pkg = (...names: string[]) =>
  JSON.stringify({
    dependencies: Object.fromEntries(names.map((n) => [n, "1"])),
  })
const map = (files: Record<string, string>) =>
  scan(new Map(Object.entries(files)), "x")
const fieldsOf = (m: ReturnType<typeof map>) =>
  Object.fromEntries(
    m.nodes
      .filter((n) => n.kind === "table")
      .map((n) => [n.name, n.fields?.map((f) => f.name)])
  )
const mongoose = (code: string, more: Record<string, string> = {}) =>
  map({
    "package.json": pkg("mongoose"),
    "other.js":
      'import { model, Schema } from "mongoose"; model("Other", new Schema({ k: String }))',
    "main.js": code,
    ...more,
  })

test("indexes that pass each other on end, also for a missing name", () => {
  const names = ["a", "b", "c", "d", "e"]
  const files = Object.fromEntries(
    names.map((n) => [
      `${n}.ts`,
      names
        .filter((x) => x !== n)
        .map((x) => `export * from "./${x}"`)
        .join("\n"),
    ])
  )
  const m = map({
    "package.json": pkg(),
    ...files,
    "main.ts": 'import { gone } from "./a"; gone()',
  })
  expect(m.gaps.map((g) => g.kind)).toContain("not-followed")
}, 2000)

test("a value that contains itself", () => {
  const one = mongoose(
    'import { model, Schema } from "mongoose"; const tree = () => ({ ...tree(), a: String }); model("T", new Schema(tree()))'
  )
  expect(fieldsOf(one).T).toEqual(["a"])
  const two = mongoose(
    'import { model, Schema } from "mongoose"; import { b } from "./b"; export const a = { ...b, x: String }; model("T", new Schema(a))',
    {
      "b.js":
        'import { a } from "./main"; export const b = { ...a, y: String }',
    }
  )
  expect(fieldsOf(two).T?.sort()).toEqual(["x", "y"])
  map({ "package.json": pkg(), "a.js": "const u = `${u}/v1`; fetch(u)" })
})

test("both sides of a choice are shown", () => {
  const m = mongoose(
    'import { model, Schema } from "mongoose"; model("T", new Schema({ n: Number, ...(X ? {} : { audit: String }) })); model("U", new Schema(X ? { a: String } : { b: String }))'
  )
  expect(fieldsOf(m)).toMatchObject({ T: ["n", "audit"], U: ["a", "b"] })
})

test("of two fields with one name the last one counts", () => {
  const m = mongoose(
    'import { model, Schema } from "mongoose"; const base = { name: String }; model("T", new Schema({ ...base, name: { type: Number } }))'
  )
  const t = m.nodes.find((n) => n.name === "T")
  expect(t?.fields).toMatchObject([{ name: "name", type: "Number" }])
})

const T = 'model("T", new Schema({ a: String }))'
test.each([
  `const { Schema, model } = await import("mongoose"); ${T}`,
  `let m; try { m = require("mongoose") } catch {} m.${T.replace("new ", "new m.")}`,
  `let m; function start() { m = require("mongoose"); m.${T.replace("new ", "new m.")} }`,
  `import m from "mongoose"; const [model, Schema] = [m.model, m.Schema]; ${T}`,
  `import { createRequire } from "node:module"; const need = createRequire(import.meta.url); const { model, Schema } = need("mongoose"); ${T}`,
  `module.exports = function () { const m = require("mongoose"); return m.${T.replace("new ", "new m.")} }`,
  `import m from "mongoose"; export function f() { const { Schema, model } = m; return ${T} }`,
  `import m from "mongoose"; const { connect, ...rest } = m; rest.model("T", new rest.Schema({ a: String }))`,
  `import { model, Schema } from "mongoose"; const constructor = new Schema({ a: String }); model("T", constructor)`,
])("a library reached another way: %s", (code) => {
  expect(fieldsOf(mongoose(code)).T).toEqual(["a"])
})

test("a table function handed to other code is a gap", () => {
  const m = map({
    "package.json": pkg("drizzle-orm", "pg"),
    "main.js":
      'import { pgTable, text } from "drizzle-orm/pg-core"; import { make } from "./make"; export const a = pgTable("a", { b: text() }); export const more = make(pgTable)',
    "make.js": 'export const make = (t) => t("hidden", {})',
  })
  expect(m.gaps.map((g) => g.says).join()).toContain("handed to other code")
})

const worker = 'import Stripe from "stripe"; new Stripe("").charges.create({})'
test.each<[string, Record<string, string>]>([
  ["compose", { "docker-compose.yml": "command: node src/worker.js" }],
  ["a settings file", { "wrangler.toml": 'main = "src/worker.js"' }],
  [
    "a tool's settings",
    {
      "ecosystem.config.js":
        'module.exports = { apps: [{ script: "src/worker.js" }] }',
    },
  ],
  ["Dockerfile", { Dockerfile: 'CMD ["node", "src/worker.js"]' }],
  ["path.join", { "main.js": 'fork(path.join(__dirname, "src", "worker"))' }],
  ["a template", { "main.js": "fork(`${__dirname}/src/worker`)" }],
  [
    "require under another name",
    { "main.js": "const load = require; load(process.argv[2])" },
  ],
  ["a main file with a syntax error", { "main.js": "function ( {{{ s(" }],
])("nothing is called unused when it may be started by %s", (_, more) => {
  const files = {
    "package.json": pkg("stripe"),
    "main.js": "",
    "src/worker.js": worker,
  }
  const stripe = (f: Record<string, string>) =>
    map(f).nodes.find((n) => n.name === "Stripe")
  expect(stripe(files)?.unused).toBe(true)
  expect(stripe({ ...files, ...more })?.unused).toBeFalsy()
})
