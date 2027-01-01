import { describe, expect, test } from "vitest"

import { scan } from "../src"

/**
 * One collection, written the ways people write it. The map must be the same
 * for all of them. Those in STILL_MISSED are known gaps: the test for one
 * fails as soon as it is read correctly, so the list can only get shorter.
 */
const FIELDS = "{ total: { type: Number }, name: String }"
const ESM = `import mongoose from "mongoose"\n`
const CJS = `const mongoose = require("mongoose")\n`

const SPELLINGS: Record<string, string> = {
  new: `${ESM}const s = new mongoose.Schema(${FIELDS})
export default mongoose.model("Order", s)`,
  "without new": `${ESM}const s = mongoose.Schema(${FIELDS})
export default mongoose.model("Order", s)`,
  "named imports": `import { Schema, model } from "mongoose"
const s = new Schema(${FIELDS})
const Order = model("Order", s)
export default Order`,
  "renamed imports": `import { Schema as S, model as m } from "mongoose"
export default m("Order", new S(${FIELDS}))`,
  "whole-module import": `import * as db from "mongoose"
export default db.model("Order", new db.Schema(${FIELDS}))`,
  "types and a cast": `${ESM}const s = new mongoose.Schema<IOrder>(${FIELDS} as const)
export default mongoose.model<IOrder>("Order", s)`,
  "fields in a variable": `${ESM}const fields = ${FIELDS}
export default mongoose.model("Order", new mongoose.Schema(fields))`,
  "reload guard": `${ESM}export default mongoose.models.Order || mongoose.model("Order", new mongoose.Schema(${FIELDS}))`,
  "module.exports": `${CJS}const s = new mongoose.Schema(${FIELDS})
module.exports = mongoose.model("Order", s)`,
  "destructured require": `const { Schema, model } = require("mongoose")
module.exports = model("Order", new Schema(${FIELDS}))`,
  "module.exports of a variable": `${CJS}const Order = mongoose.model("Order", mongoose.Schema(${FIELDS}))
module.exports = Order`,
  "exports.name": `${CJS}exports.Order = mongoose.model("Order", new mongoose.Schema(${FIELDS}))`,
}

const STILL_MISSED = new Set([
  "without new",
  "renamed imports",
  "whole-module import",
  "fields in a variable",
  "module.exports of a variable",
])

function collection(source: string) {
  const common = /exports/.test(source)
  const named = source.includes("exports.Order")
  const main = common
    ? `const ${named ? "{ Order }" : "Order"} = require("./order")`
    : `import Order from "./order"`
  const map = scan(
    new Map([
      [
        "package.json",
        JSON.stringify({
          name: "shop",
          dependencies: { express: "1", mongoose: "1" },
          scripts: { start: "node src/main.js" },
        }),
      ],
      ["src/main.js", `${main}\nOrder.find({})`],
      ["src/order.ts", source],
    ]),
    "shop"
  )
  const database = map.nodes.find((n) => n.kind === "database")
  return {
    used: !!database && !database.unused,
    tables: map.nodes
      .filter((n) => n.kind === "table")
      .map((n) => [n.name, n.fields?.map((f) => f.name)]),
  }
}

describe("one collection, many spellings", () => {
  for (const [name, source] of Object.entries(SPELLINGS)) {
    const check = STILL_MISSED.has(name) ? test.fails : test
    check(name, () => {
      expect(collection(source)).toEqual({
        used: true,
        tables: [["Order", ["total", "name"]]],
      })
    })
  }
})
