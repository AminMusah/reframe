/** Code that a scan has gone round in circles on, or could, at any size. */
export type Shape = {
  size: number
  files: (n: number) => Record<string, string>
}

const pkg = (...names: string[]) =>
  JSON.stringify({
    dependencies: Object.fromEntries(names.map((n) => [n, "1"])),
  })
const MONGOOSE = 'import { model, Schema } from "mongoose"'
const times = (n: number, line: (i: number) => string, from = 0) =>
  Array.from({ length: n - from }, (_, i) => line(i + from)).join("\n")

export const SHAPES: Record<string, Shape> = {
  "index files that pass each other on": {
    size: 12,
    files: (n) => ({
      "package.json": pkg(),
      "main.ts": 'import { gone } from "./b0"; gone()',
      ...Object.fromEntries(
        Array.from({ length: n }, (_, i) => [
          `b${i}.ts`,
          times(n, (j) => (j === i ? "" : `export * from "./b${j}"`)),
        ])
      ),
    }),
  },
  "a long function with many local names": {
    size: 1500,
    files: (n) => ({
      "package.json": pkg("mongoose"),
      "a.js": `${MONGOOSE}
export function run(db) {
const v0 = db.get(0)
${times(n, (i) => `const v${i} = db.get(v${i - 1}); use(v${i})`, 1)}
}
model("T", new Schema({ a: String }))`,
    }),
  },
  "tables that refer to each other": {
    size: 60,
    files: (n) => {
      const ref = (i: number, k: number) =>
        `r${k}: integer("r${k}").references(() => t${(i + k) % n}.id)`
      return {
        "package.json": pkg("drizzle-orm"),
        "s.ts": `import { pgTable, integer } from "drizzle-orm/pg-core"
${times(n, (i) => `export const t${i} = pgTable("t${i}", { id: integer("id").primaryKey(), ${[1, 2, 3].map((k) => ref(i, k)).join(", ")} })`)}`,
      }
    },
  },
  "values made of the value before": {
    size: 300,
    files: (n) => ({
      "package.json": pkg("mongoose"),
      "a.js": `${MONGOOSE}
const o0 = { f0: String }
${times(n, (i) => `const o${i} = { ...o${i - 1}, f${i}: String }`, 1)}
model("T", new Schema(o${n - 1}))`,
    }),
  },
  "texts made of the text before": {
    size: 1000,
    files: (n) => ({
      "package.json": pkg(),
      "a.js": `const u0 = "https://x.test"
${times(n, (i) => `const u${i} = \`\${u${i - 1}}/p\``, 1)}
fetch(u${n - 1})`,
    }),
  },
  "two ways at every step": {
    size: 14,
    files: (n) => ({
      "package.json": pkg("mongoose"),
      "a.js": `${MONGOOSE}
const c0 = { a: String }
${times(n, (i) => `const c${i} = X ? { ...c${i - 1}, l${i}: String } : { ...c${i - 1}, r${i}: String }`, 1)}
model("T", new Schema(c${n - 1}))`,
    }),
  },
  // Somewhere above 800 the scanner gives the file up, and says so on the map.
  "a chain of calls on one value": {
    size: 200,
    files: (n) => ({
      "package.json": pkg("express"),
      "a.js": `import express from "express"
const app = express()
app${times(n, (i) => `.use(f${i})`)}`,
    }),
  },
  "classes built on each other": {
    size: 200,
    files: (n) => ({
      "package.json": pkg("typeorm"),
      "e.ts": `import { Entity, Column } from "typeorm"
@Entity() class E0 { @Column() c0: string }
${times(n, (i) => `@Entity() class E${i} extends E${i - 1} { @Column() c${i}: string }`, 1)}`,
    }),
  },
}
