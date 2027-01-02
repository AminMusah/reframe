import { describe, expect, test } from "vitest"

import { scan } from "../src"

/**
 * One collection, written the ways people write it. The map must be the same
 * for all of them. How a library is imported is covered for every library in
 * libraries.test.ts; this is about how the code around it is arranged.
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
  "fields from a helper": `${ESM}const fields = () => (${FIELDS})
export default mongoose.model("Order", new mongoose.Schema(fields()))`,
  "a helper that makes the schema": `${ESM}const make = () => { return new mongoose.Schema(${FIELDS}) }
export default mongoose.model("Order", make())`,
  "another connection": `${ESM}const other = mongoose.createConnection(url)
export default other.model("Order", new mongoose.Schema(${FIELDS}))`,
  "a connection handed in": `${ESM}export default (db) => db.model("Order", new mongoose.Schema(${FIELDS}))`,
  "the library handed in": `module.exports = (mongoose) => mongoose.model("Order", new mongoose.Schema(${FIELDS}))`,
  "a Nest class": `import { Prop, Schema, SchemaFactory, MongooseModule } from "@nestjs/mongoose"
class Dated { @Prop() total: number }
@Schema() class Order extends Dated { @Prop({ required: true }) name: string }
const OrderSchema = SchemaFactory.createForClass(Order)
export default MongooseModule.forFeature([{ name: Order.name, schema: OrderSchema }])`,
  "made inside a function": `${ESM}export default function make() {
  const fields = ${FIELDS}
  const s = new mongoose.Schema(fields)
  return mongoose.model("Order", s)
}`,
  "assigned later": `${ESM}let Order
Order = mongoose.model("Order", new mongoose.Schema(${FIELDS}))
export default Order`,
  "reload guard": `${ESM}export default mongoose.models.Order || mongoose.model("Order", new mongoose.Schema(${FIELDS}))`,
  "module.exports": `${CJS}const s = new mongoose.Schema(${FIELDS})
module.exports = mongoose.model("Order", s)`,
  "destructured require": `const { Schema, model } = require("mongoose")
module.exports = model("Order", new Schema(${FIELDS}))`,
  "module.exports of a variable": `${CJS}const Order = mongoose.model("Order", mongoose.Schema(${FIELDS}))
module.exports = Order`,
  "exports.name": `${CJS}exports.Order = mongoose.model("Order", new mongoose.Schema(${FIELDS}))`,
}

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

/** Not readable yet. Each must say so, next to a collection that is readable. */
const NOT_YET: Record<string, string> = {
  "a name worked out": `${ESM}for (const n of names) mongoose.model(n, new mongoose.Schema(${FIELDS}))`,
  discriminator: `${ESM}export default Base.discriminator("Order", new mongoose.Schema(${FIELDS}))`,
  "fields added later": `${ESM}const s = new mongoose.Schema(${FIELDS})
s.add({ paid: Boolean })
export default mongoose.model("Order", s)`,
}

test.each(Object.keys(NOT_YET))(
  "%s: the map says it may be missing",
  (name) => {
    const map = scan(
      new Map([
        [
          "package.json",
          JSON.stringify({ name: "shop", dependencies: { mongoose: "1" } }),
        ],
        ["src/main.ts", `import "./order"\nimport "./user"`],
        ["src/user.ts", SPELLINGS.new.replace("Order", "User")],
        ["src/order.ts", NOT_YET[name]],
      ]),
      "shop"
    )
    expect(map.gaps.map((g) => g.says).join()).toMatch(
      /could not be read|Could not read/
    )
  }
)

describe("one collection, many spellings", () => {
  for (const [name, source] of Object.entries(SPELLINGS)) {
    test(name, () => {
      expect(collection(source)).toEqual({
        used: true,
        tables: [["Order", ["total", "name"]]],
      })
    })
  }
})
