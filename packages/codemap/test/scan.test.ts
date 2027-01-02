import { describe, expect, test } from "vitest"

import { isRelevant, scan, type Cache } from "../src"
import { summary } from "./history"

const files = (o: Record<string, string>) =>
  new Map(Object.entries(o).filter(([p]) => isRelevant(p)))
const map = (o: Record<string, string>, cache?: Cache) =>
  scan(files(o), "demo", cache)

const pkg = (name: string, deps: string[], scripts = {}, more = {}) =>
  JSON.stringify({
    name,
    dependencies: Object.fromEntries(deps.map((d) => [d, "1"])),
    scripts,
    ...more,
  })

const server = (body: string, deps: string[] = []) => ({
  "package.json": pkg("shop", ["express", ...deps], {
    start: "tsx src/main.ts",
  }),
  "src/main.ts": body,
})

describe("databases", () => {
  const postgres = {
    ...server(
      `import express from "express"\nimport { listOrders } from "./orders"\nexpress().get("/", listOrders)`,
      ["pg", "mongodb"]
    ),
    "src/orders.ts": `import { Pool } from "pg"
const pool = new Pool()
export const listOrders = () => pool.query("select * from orders join customers on true")`,
    "migrations/001.sql": `create table customers (id uuid primary key);
create table orders (id uuid, customer_id uuid references customers(id), total numeric(10, 2));`,
  }
  const mongo = `import { MongoClient } from "mongodb"
const client = new MongoClient(process.env.MONGODB_URL!)
export const listOrders = () => client.db("shop").collection("orders").find().toArray()`

  test("an installed package is not a database", () => {
    const s = summary(map(postgres))
    expect(s.databases).toEqual(["PostgreSQL"])
    expect(s.tables).toEqual(["customers", "orders"])
    expect(s.edges).toEqual(["Backend -> PostgreSQL"])
  })

  test("both show while both are in use", () => {
    const s = summary(
      map({
        ...postgres,
        "src/main.ts": `import { listOrders } from "./orders"\nimport { listOrders as next } from "./orders-mongo"\nlistOrders(); next()`,
        "src/orders-mongo.ts": mongo,
      })
    )
    expect(s.databases).toEqual(["MongoDB", "PostgreSQL"])
  })

  test("after the move only MongoDB is left, old migrations or not", () => {
    const s = summary(map({ ...postgres, "src/orders.ts": mongo }))
    expect(s.databases).toEqual(["MongoDB"])
    expect(s.tables).toEqual(["orders"])
    expect(s.edges).toEqual(["Backend -> MongoDB"])
  })

  test("old query text left behind is not a connection", () => {
    const m = map({
      ...postgres,
      "src/orders.ts": `${mongo}\nexport const old = "select * from customers"`,
      "src/main.ts": `import { listOrders, old } from "./orders"\nlistOrders(); console.log(old)`,
      "scripts/migrate.ts": `import { Pool } from "pg"\nnew Pool()`,
    })
    expect(summary(m).edges).toEqual(["Backend -> MongoDB"])
    expect(m.nodes.find((n) => n.name === "PostgreSQL")?.unused).toBe(true)
  })

  test("a client nothing runs is shown as unused, without an arrow", () => {
    const m = map({ ...postgres, "src/orders-mongo.ts": mongo })
    expect(m.nodes.find((n) => n.name === "MongoDB")?.unused).toBe(true)
    expect(summary(m).edges).toEqual(["Backend -> PostgreSQL"])
  })

  test("importing only a type or an error class connects nothing", () => {
    const s = summary(
      map(
        server(
          `import type { Pool } from "pg"\nimport { DatabaseError } from "pg"\nexport const f = (p: Pool, e: unknown) => e instanceof DatabaseError`,
          ["pg"]
        )
      )
    )
    expect(s.databases).toEqual([])
  })

  test("migrations are replayed in order", () => {
    const m = map({
      ...postgres,
      "migrations/002.sql": `-- create table ghost (id int);
alter table orders rename to purchases;
alter table purchases add column note text, drop column total;
create table tmp (id int); drop table tmp;
create function f() returns void as $$ create table inner_one (id int); $$ language sql;
insert into customers values ('create table nope (x int);');`,
    })
    expect(summary(m).tables).toEqual(["customers", "purchases"])
    expect(
      m.nodes.find((n) => n.name === "purchases")?.fields?.map((f) => f.name)
    ).toEqual(["id", "customer_id", "note"])
    expect(m.edges.filter((e) => e.kind === "ref").map((e) => e.to)).toEqual([
      "table:postgres/customers",
    ])
  })

  test("drizzle, prisma and mongoose declare their own tables", () => {
    const drizzle = map({
      ...server(
        `import { drizzle } from "drizzle-orm/node-postgres"\nimport { Pool } from "pg"\nimport { users } from "./schema"\ndrizzle(new Pool()).select().from(users)`,
        ["pg", "drizzle-orm"]
      ),
      "src/schema.ts": `import { pgTable, uuid, text } from "drizzle-orm/pg-core"
export const users = pgTable("users", { id: uuid("id").primaryKey(), email: text("email") })
export const posts = pgTable("posts", { author: uuid("author").references(() => users.id) })`,
    })
    expect(summary(drizzle).tables).toEqual(["posts", "users"])
    expect(drizzle.edges.some((e) => e.kind === "ref")).toBe(true)

    const prisma = map({
      ...server(
        `import { PrismaClient } from "@prisma/client"\nnew PrismaClient()`,
        ["@prisma/client"]
      ),
      "prisma/schema.prisma": `generator client {\n  provider = "prisma-client-js"\n}\ndatasource db {\n  provider = "postgresql"\n}\nmodel User {\n  id Int @id\n  posts Post[]\n}\nmodel Post {\n  id Int @id\n  authorId Int\n  author User @relation(fields: [authorId], references: [id])\n}\n`,
    })
    expect(summary(prisma).databases).toEqual(["PostgreSQL"])
    expect(summary(prisma).tables).toEqual(["Post", "User"])
    expect(prisma.edges.filter((e) => e.kind === "ref")).toHaveLength(1)

    const mongoose = map(
      server(
        `import mongoose from "mongoose"\nconst Order = mongoose.model("Order", new mongoose.Schema({ total: Number }))\nmongoose.connect("x"); Order.find()`,
        ["mongoose"]
      )
    )
    expect(summary(mongoose).databases).toEqual(["MongoDB"])
    expect(summary(mongoose).tables).toEqual(["Order"])
  })
})

describe("services", () => {
  test("only the part of a shared file that runs counts", () => {
    const s = summary(
      map({
        ...server(`import { price } from "./lib"\nprice()`, [
          "stripe",
          "resend",
        ]),
        "src/lib.ts": `export * from "./pay"\nexport * from "./mail"`,
        "src/pay.ts": `import Stripe from "stripe"\nconst stripe = new Stripe("k")\nexport const price = () => stripe.prices.list()`,
        "src/mail.ts": `import { Resend } from "resend"\nexport const send = () => new Resend("k").emails.send({})`,
      })
    )
    expect(s.edges).toEqual(["Backend -> Stripe"])
  })

  test("links, docs and placeholder hosts are not services", () => {
    const s = summary(
      map({
        ...server(
          `import { Page, postUrl } from "./page"\nPage(); postUrl("1"); fetch("https://api.example.com/x"); fetch("http://localhost:3000")`
        ),
        "src/page.tsx": `// fetch("https://api.comment.com")
export const DOCS = "https://docs.vendor.com/start"
export const postUrl = (id: string) => \`https://x.com/i/status/\${id}\`
export const Page = () => <a href="https://stripe.com">Stripe {DOCS}</a>`,
      })
    )
    expect(s.services).toEqual([])
  })

  test("a called address is a service, unknown when nobody knows it", () => {
    const m = map(
      server(
        `const API_BASE = "https://api.weather-thing.io"\nexport const a = () => fetch(\`\${API_BASE}/now\`)\nfetch("https://api.stripe.com/v1/prices"); a()`
      )
    )
    expect(summary(m).services).toEqual(["Stripe", "api.weather-thing.io"])
    expect(
      m.nodes.find((n) => n.name === "api.weather-thing.io")?.unknown
    ).toBe(true)
  })

  test("a gateway model string counts only when it is sent", () => {
    const call = `import { generateText } from "ai"\nconst M = "anthropic/claude-x"\ngenerateText({ model: M, prompt: "hi" })`
    expect(summary(map(server(call, ["ai"]))).services).toEqual([
      "Vercel AI Gateway",
    ])
    const label = `const model = { model: "anthropic/claude-x" }\nconsole.log(model)`
    expect(summary(map(server(label, ["ai"]))).services).toEqual([])
  })
})

describe("apps", () => {
  const mono = {
    "package.json": pkg(
      "root",
      [],
      { dev: "turbo dev" },
      { workspaces: ["*"] }
    ),
    "apps/web/package.json": pkg("@m/web", ["next", "@m/data"], {
      dev: "next dev",
    }),
    "apps/web/app/shop/[id]/page.tsx": `import { find } from "@m/data"\nexport default () => find()`,
    "apps/jobs/package.json": pkg("@m/jobs", ["@m/data"], {
      start: "tsc && node dist/main.js",
    }),
    "apps/jobs/src/main.ts": `import { clean } from "@m/data"\nclean()\nfetch(process.env.WEB_URL + "/revalidate")`,
    "packages/data/package.json": pkg(
      "@m/data",
      ["pg"],
      { dev: "tsc -w" },
      {
        exports: {
          ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        },
      }
    ),
    "packages/data/src/index.ts": `export { find } from "./find.js"\nexport { clean } from "./clean.js"`,
    "packages/data/src/find.ts": `import { Pool } from "pg"\nexport const find = () => new Pool().query("select 1 from a")`,
    "packages/data/src/clean.ts": `export const clean = () => 1`,
    "packages/ui/package.json": pkg("@m/ui", ["next"]),
    "packages/ui/src/index.ts": `export const x = 1`,
  }

  test("what starts is an app, the rest is shared code", () => {
    const m = map(mono)
    expect(summary(m).apps).toEqual(["Jobs", "Web"])
    expect(m.packages).toEqual({
      "app:apps/jobs": ["package:packages/data"],
      "app:apps/web": ["package:packages/data"],
    })
    expect(summary(m).edges).toEqual(["Jobs -> Web", "Web -> PostgreSQL"])
    expect(m.nodes.find((n) => n.route)?.route).toBe("/shop/[id]")
  })

  test("a client with several possible apps says it is unsure", () => {
    const agent = (n: string) => ({
      [`apps/${n}/package.json`]: pkg(n, ["eve"], { start: "eve start" }),
      [`apps/${n}/agent/agent.ts`]: `import { defineAgent } from "eve"\nexport default defineAgent({ model: "openai/gpt" })`,
    })
    const host = {
      "package.json": pkg("root", [], {}, { workspaces: ["*"] }),
      "apps/host/package.json": pkg("host", ["eve"], {
        start: "node src/main.js",
      }),
      "apps/host/src/main.ts": `import { Client } from "eve/client"\nnew Client({ host: process.env.X })`,
    }
    const links = (o: Record<string, string>) =>
      map(o).edges.filter((e) => e.kind === "uses" && e.to.startsWith("app:"))
    expect(links({ ...host, ...agent("one") })).toMatchObject([
      { to: "app:apps/one" },
    ])
    expect(links({ ...host, ...agent("one") })[0].unknown).toBeUndefined()
    expect(
      links({ ...host, ...agent("one"), ...agent("two") }).map((e) => e.unknown)
    ).toEqual([true, true])
  })
})

describe("living with half-written code", () => {
  const good = server(`import Stripe from "stripe"\nnew Stripe("k")`, [
    "stripe",
  ])

  test("a file that stops parsing keeps its last good meaning", () => {
    const cache: Cache = new Map()
    const before = map(good, cache)
    const during = map(
      { ...good, "src/main.ts": `import Stripe from "str` },
      cache
    )
    expect(during.broken).toEqual(["src/main.ts"])
    expect({ ...during, broken: [] }).toEqual(before)
    expect(map(good, cache)).toEqual(before)
  })

  test("formatting moves lines, never the architecture", () => {
    const bare = (o: Record<string, string>) =>
      JSON.parse(JSON.stringify(map(o), (k, v) => (k === "evidence" ? 0 : v)))
    expect(
      bare({
        ...good,
        "src/main.ts": `// a comment\n\nimport   Stripe   from 'stripe';\n\n\nnew Stripe(\n  "k",\n);\n`,
      })
    ).toEqual(bare(good))
  })
})

test("environment files are never read", () => {
  for (const p of [".env", ".env.local", "apps/web/.env.production"]) {
    expect(isRelevant(p)).toBe(false)
  }
})

test("a service's browser package counts as much as its server one", () => {
  const m = map({
    "package.json": pkg(
      "web",
      ["vite", "react", "firebase", "livekit-client"],
      {
        dev: "vite",
      }
    ),
    "src/main.jsx": `import firebase from "firebase/compat/app"
import { Room } from "livekit-client"
firebase.initializeApp({})
new Room()`,
  })
  const uses = m.edges.filter((e) => e.kind === "uses").map((e) => e.to)
  expect(uses.sort()).toEqual(["service:firebase", "service:livekit"])
})

test("a file that sets up a library and passes it on is part of the app", () => {
  const m = map({
    "package.json": pkg("web", ["vite", "react", "firebase"], { dev: "vite" }),
    "src/main.jsx": `import fb from "./fb"\nfb.storage().ref("x")`,
    "src/fb.js": `import firebase from "firebase/compat/app"
if (!firebase.apps.length) firebase.initializeApp({})
export default firebase`,
  })
  expect(m.nodes.find((n) => n.id === "service:firebase")?.unused).toBeFalsy()
})

describe("older Node code: require and module.exports", () => {
  const shop = {
    "package.json": pkg("shop", ["express", "mongoose", "livekit-server-sdk"], {
      start: "node ./api/server.js",
    }),
    "api/server.js": `const express = require("express")
const orders = require("../routes/orders")
require("../db/connect")
const app = express()
app.use("/api", orders)`,
    "db/connect.js": `const mongoose = require("mongoose")
mongoose.connect(process.env.DB)`,
    "routes/orders.js": `const router = require("express").Router()
const { list } = require("../controllers/orders")
const calls = require("../controllers/calls")
router.get("/orders", list)
router.get("/call", calls.token)
module.exports = router`,
    "controllers/orders.js": `const Order = require("../model/Order")
const list = async (req, res) => res.json(await Order.find({}))
module.exports = { list }`,
    "controllers/calls.js": `const { AccessToken } = require("livekit-server-sdk")
exports.token = () => new AccessToken("a", "b")`,
    "model/Order.js": `const mongoose = require("mongoose")
const schema = new mongoose.Schema({
  total: { type: Number },
  lines: [{ type: mongoose.Schema.Types.ObjectId, ref: "Line" }],
})
module.exports = mongoose.model("Order", schema)`,
    "model/Line.js": `const { Schema, model, models } = require("mongoose")
module.exports = models.Line || model("Line", new Schema({ sku: String }))`,
  }

  test("is followed from the entry point to the data and services", () => {
    const m = map(shop)
    const uses = m.edges.filter((e) => e.kind === "uses").map((e) => e.to)
    expect(uses.sort()).toEqual(["database:mongodb", "service:livekit"])
    expect(m.nodes.filter((n) => n.unused)).toEqual([])
  })

  test("collections, their fields, links and users are found", () => {
    const m = map(shop)
    const tables = m.nodes.filter((n) => n.kind === "table")
    expect(tables.map((t) => t.name)).toEqual(["Line", "Order"])
    expect(tables[1].fields).toEqual([
      { name: "total", type: "Number" },
      { name: "lines", type: "ObjectId[]" },
    ])
    const has = (kind: string, from: string, to: string) =>
      m.edges.some((e) => e.kind === kind && e.from === from && e.to === to)
    expect(has("ref", "table:mongodb/Order", "table:mongodb/Line")).toBe(true)
    expect(
      has("code", "file:controllers/orders.js", "table:mongodb/Order")
    ).toBe(true)
  })

  test("a file nobody requires still counts as unused", () => {
    const m = map({
      ...shop,
      "routes/orders.js": shop["routes/orders.js"].replace(/.*calls.*\n/g, ""),
    })
    expect(m.nodes.find((n) => n.id === "service:livekit")?.unused).toBe(true)
  })
})

describe("what the map does not know", () => {
  const says = (m: ReturnType<typeof map>) => m.gaps.map((g) => g.says)
  const shop = server(
    `import express from "express"\nimport Order from "./order"\nexpress().get("/", () => Order.find())`,
    ["mongoose"]
  )

  test("nothing is missing from a project it fully understands", () => {
    expect(
      map(server(`import express from "express"\nexpress()`)).gaps
    ).toEqual([])
  })

  test("a language it cannot read", () => {
    const m = scan(files(shop), "demo", undefined, [
      { path: "billing/models.py", why: "not-wanted" },
      { path: "billing/tests/test_models.py", why: "not-wanted" },
      { path: "logo.png", why: "not-wanted" },
    ])
    expect(says(m)).toContain(
      "1 Python file was not read. Reframe does not understand Python yet, so anything defined there is missing."
    )
  })

  test("a file too large to read", () => {
    const m = scan(files(shop), "demo", undefined, [
      { path: "src/big.ts", why: "too-large" },
    ])
    expect(says(m)).toContain("src/big.ts is too large to read.")
  })

  test("a database without tables says so, on the database", () => {
    const m = map(
      server(
        `import { Pool } from "pg"\nexport const db = new Pool()\ndb.query(text)`,
        ["pg"]
      )
    )
    expect(m.gaps).toMatchObject([
      { kind: "nothing-found", on: "database:postgres" },
    ])
  })

  test("a collection whose fields it cannot read", () => {
    const m = map({
      ...shop,
      "src/order.ts": `import mongoose from "mongoose"
import { fields } from "./fields"
export default mongoose.model("Order", new mongoose.Schema(fields))`,
      "src/fields.ts": "export const fields = make()",
    })
    expect(says(m)).toContain("The fields of Order could not be read.")
  })

  test("a library that defines tables its own way", () => {
    const m = map(
      server(
        `import { Entity } from "typeorm"\n@Entity() export class Order {}`
      )
    )
    expect(says(m)).toContain(
      "Uses TypeORM, which Reframe cannot read yet. Its tables are missing."
    )
  })

  test("'not used' is not claimed when part of the code could not be followed", () => {
    const unfollowed = {
      ...server(
        `import express from "express"\nimport { start } from "./start"\nstart(express())`,
        ["stripe"]
      ),
      "src/pay.ts": `import Stripe from "stripe"\nexport const pay = new Stripe(key)`,
    }
    const stripe = (start: string) =>
      map({ ...unfollowed, "src/start.ts": start }).nodes.find(
        (n) => n.id === "service:stripe"
      )
    expect(stripe("export const start = (app) => app")).toMatchObject({
      unused: true,
    })
    const lost = stripe("make(module, 'start')")
    expect(lost).toMatchObject({ unclear: true })
    expect(lost?.unused).toBeUndefined()
  })

  test("settings a program imports are part of it, a tool's are not", () => {
    const m = map({
      ...server(`import { port } from "./app.config"\nlisten(port)`),
      "src/app.config.ts": "export const port = 1",
      "vite.config.ts": "export default {}",
    })
    const names = m.nodes.filter((n) => n.kind === "file").map((n) => n.name)
    expect(names.sort()).toEqual(["app.config.ts", "main.ts"])
    expect(m.gaps).toEqual([])
  })

  test("settings that import other settings", () => {
    const m = map({
      ...server(`import { db } from "./database.config"\nlisten(db)`),
      "src/database.config.ts": `import { env } from "./env.config"\nexport const db = env.url`,
      "src/env.config.ts": `export const env = { url: "x" }`,
      "vite.config.ts": `import { port } from "./ports.config"\nexport default port`,
      "ports.config.ts": "export const port = 1",
    })
    const names = m.nodes.filter((n) => n.kind === "file").map((n) => n.name)
    expect(names.sort()).toEqual([
      "database.config.ts",
      "env.config.ts",
      "main.ts",
    ])
  })

  describe("'not used' is never said of something the program uses", () => {
    const pay = `import Stripe from "stripe"\nexport const pay = new Stripe(key)`
    const use = (o: Record<string, string>, unread: string[] = []) => {
      const all = files({
        ...server("", ["stripe"]),
        "src/pay.ts": pay,
        ...o,
      })
      const m = scan(
        all,
        "demo",
        undefined,
        unread.map((path) => ({
          path,
          why: path.endsWith(".js") ? "too-large" : "not-wanted",
        }))
      )
      const n = m.nodes.find((x) => x.id === "service:stripe")!
      const connected = m.edges.some((e) => e.kind === "uses" && e.to === n.id)
      return n.unused ? "not used" : connected ? "used" : "unclear"
    }
    const main = (text: string) => ({ "src/main.ts": text })

    test("the control: nothing leads to it", () => {
      expect(use(main("listen()"))).toBe("not used")
    })

    test.each<[string, Record<string, string>, string[]?]>([
      [
        "a Vue file",
        main(`import App from "./App.vue"\nApp()`),
        ["src/App.vue"],
      ],
      [
        "a file too large to read",
        main(`import { go } from "./big.js"\ngo()`),
        ["src/big.js"],
      ],
      [
        "an alias nobody explains",
        main(`import { pay } from "@lib/pay"\npay()`),
      ],
      ["a computed require", main("require(join(dir, file))")],
      ["a computed import", main("import(`./${name}.ts`)")],
      [
        "another script",
        {
          ...main("listen()"),
          "package.json": pkg("shop", ["express", "stripe"], {
            start: "tsx src/main.ts",
            worker: "node src/pay.ts",
          }),
        },
      ],
      [
        "a path made while running",
        main(`new Worker(path.join(__dirname, "pay.js"))`),
      ],
      ["a path in a template", main("fork(`${__dirname}/pay.js`)")],
      ["a path from the top folder", main(`fork("./src/pay.ts")`)],
      ["a glob", main(`import.meta.glob("./p*.ts")`)],
      [
        "an MDX page",
        main(`import Page from "./page.mdx"\nPage()`),
        ["src/page.mdx"],
      ],
      [
        "a script without an extension",
        {
          ...main("listen()"),
          "package.json": pkg("shop", ["express", "stripe"], {
            start: "tsx src/main.ts",
            worker: "node src/pay",
          }),
        },
      ],
      [
        "a package of ours without a known entry",
        {
          ...main(`import { pay } from "@shop/pay"\npay()`),
          "pay/package.json": `{ "name": "@shop/pay", "main": "dist/gone.js" }`,
        },
      ],
    ])("through %s: unclear", (_, o, unread) => {
      expect(use(o, unread)).toBe("unclear")
    })

    test.each<[string, Record<string, string>]>([
      ["import = require", main(`import p = require("./pay")\np.pay()`)],
      ["a worker", main(`new Worker(new URL("./pay.ts", import.meta.url))`)],
      [
        "baseUrl",
        {
          ...main(`import { pay } from "src/pay"\npay()`),
          "tsconfig.json": `{ "compilerOptions": { "baseUrl": "." } }`,
        },
      ],
      [
        "a folder that names its main file",
        {
          ...main(`import { pay } from "./billing"\npay()`),
          "src/billing/package.json": `{ "main": "start.ts" }`,
          "src/billing/start.ts": `export { pay } from "../pay"`,
        },
      ],
      [
        "exports['name']",
        {
          ...main(`const { go } = require("./go")\ngo()`),
          "src/go.js": `const { pay } = require("./pay")\nexports["go"] = () => pay()`,
        },
      ],
      [
        "export =",
        {
          ...main(`import p = require("./go")\np.now()`),
          "src/go.ts": `import { pay } from "./pay"\nconst go = { now: () => pay }\nexport = go`,
        },
      ],
      [
        "paths and baseUrl from different configs",
        {
          ...main(`import { pay } from "@lib/pay"\npay()`),
          "tsconfig.base.json": `{ "compilerOptions": { "paths": { "@lib/*": ["src/*"] } } }`,
          "tsconfig.json": `{ "extends": "./tsconfig.base.json", "compilerOptions": { "baseUrl": "." } }`,
        },
      ],
    ])("through %s: used", (_, o) => {
      expect(use(o)).toBe("used")
    })

    test.each<[string, Record<string, string>]>([
      ["translations", main("import(`../messages/${locale}.json`)")],
      ["pictures", main("show(require(`./img/${n}.png`))")],
      [
        "something the platform brings",
        main(`import { env } from "cloudflare:workers"\nlisten(env)`),
      ],
      ["an address with the same name", main(`app.get("/pay", listen)`)],
      [
        "Node's own module next to a file of that name",
        {
          ...main(`import { EventEmitter } from "events"\nnew EventEmitter()`),
          "src/events.ts": "export const other = 1",
          "tsconfig.json": `{ "compilerOptions": { "baseUrl": "./src" } }`,
        },
      ],
      [
        "a helper next to it",
        {
          ...main(`import { f } from "./pay"\nf()`),
          "src/pay.ts": `${pay}\nexport const f = () => 1`,
        },
      ],
    ])("%s: no reason to doubt it", (_, o) => {
      expect(use(o)).toBe("not used")
    })
  })

  test("pictures, data and types are not code that went missing", () => {
    const m = scan(
      files({
        "tsconfig.json": `{ "compilerOptions": { "baseUrl": "." } }`,
        ...server(`import logo from "./logo.svg?react"
import clip from "@/clip.mp4"
import data from "./data"
import { User } from "types"
import { Order } from "./types"
import shader from "./sky.glsl"
show(logo, clip, data, shader, User)`),
      }),
      "demo",
      undefined,
      [
        "src/logo.svg",
        "src/clip.mp4",
        "src/data.json",
        "src/types.d.ts",
        "types/index.d.ts",
      ].map((path) => ({ path, why: "not-wanted" }))
    )
    expect(m.gaps).toEqual([])
  })

  test("tables whose database was not found are mentioned", () => {
    const schema = `import { pgTable, text } from "drizzle-orm/pg-core"
export const users = pgTable("users", { id: text("id") })`
    const main = (from: string) =>
      map({
        ...server(
          `import { drizzle } from "${from}"\nexport const db = drizzle(url)`
        ),
        "src/schema.ts": schema,
      })
    expect(summary(main("drizzle-orm/node-postgres")).tables).toEqual(["users"])
    expect(summary(main("drizzle-orm/d1")).databases).toEqual(["SQLite"])
    expect(says(main("./own-driver")).join()).toContain(
      "Drizzle tables are declared, but no code was found that connects"
    )
  })

  test("everything drawn and every gap points at a line", () => {
    const m = map({
      "package.json": pkg("shop", ["next", "convex"], { dev: "next dev" }),
      "app/page.tsx": "export default () => null",
      "convex/schema.ts": `import { defineSchema } from "convex/server"
import { authTables } from "@convex-dev/auth/server"
export default defineSchema({ ...authTables })`,
    })
    expect(m.gaps.length).toBeGreaterThan(0)
    for (const x of [...m.nodes, ...m.gaps]) {
      expect(x.evidence[0]?.file, x.id).toBeTruthy()
    }
  })
})

test("no file whose name starts with a dot is ever read", () => {
  for (const p of [".env", ".env.sql", "config/.env.ts", ".env.prisma"]) {
    expect(isRelevant(p), p).toBe(false)
  }
})
