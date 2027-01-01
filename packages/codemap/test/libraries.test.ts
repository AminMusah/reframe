import { beforeAll, describe, expect, test } from "vitest"

import { scan, type ArchMap } from "../src"
import { LIBRARIES } from "../src/libraries"
import { loadLanguages } from "../src/syntax"

beforeAll(() => loadLanguages(["x.py"]))

/**
 * Every library, in every way its names can reach a file. A new library needs
 * one example here and then meets all of these; a new way to import is added
 * once and then meets every library.
 */
type Example = {
  language?: "python"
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
  Sequelize: {
    module: "sequelize",
    deps: ["sequelize", "pg"],
    client: `import { Sequelize } from "sequelize"\nexport const db = new Sequelize("postgres://localhost/shop")`,
    names: ["DataTypes", "Model"],
    body: (n) => `
import { db } from "../src/db"
export const users = db.define("users", { email: { type: ${n("DataTypes")}.STRING(255) } })
export class Order extends ${n("Model")} {}
Order.init({ buyer: { type: ${n("DataTypes")}.INTEGER, references: { model: "users" } } }, { sequelize: db, tableName: "orders" })`,
    tables: { users: ["email"], orders: ["buyer"] },
  },
  TypeORM: {
    module: "typeorm",
    deps: ["typeorm", "pg"],
    client: `import { DataSource } from "typeorm"\nexport const db = new DataSource({ type: "postgres" })`,
    names: ["Entity", "Column", "ManyToOne", "PrimaryGeneratedColumn"],
    body: (n) => `
const Mail = () => ${n("Column")}("varchar")
abstract class Base { @${n("PrimaryGeneratedColumn")}() id: number }
@${n("Entity")}("users") export class User extends Base { @Mail() email: string; notStored: string }
@${n("Entity")}({ name: "orders" }) export class Order { @${n("ManyToOne")}(() => User) buyer: User }`,
    tables: { users: ["id", "email"], orders: ["buyer"] },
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

const PYTHON_EXAMPLES: Record<string, Example> = {
  Django: {
    language: "python",
    module: "django.db.models",
    deps: ["django", "psycopg2-binary"],
    client: `DATABASES = {"default": {"ENGINE": "django.db.backends.postgresql"}}`,
    names: ["Model", "CharField", "ForeignKey"],
    body: (n) => `
class Base(${n("Model")}):
    created = ${n("CharField")}(max_length=9)
    class Meta:
        abstract = True

class User(Base):
    email = ${n("CharField")}(max_length=99)
    class Meta:
        db_table = "users"

class Order(Base):
    buyer = ${n("ForeignKey")}("shop.User", on_delete=None)
    class Meta:
        db_table = "orders"
`,
    tables: { users: ["created", "email"], orders: ["created", "buyer"] },
  },
  SQLAlchemy: {
    language: "python",
    module: "sqlalchemy.orm",
    deps: ["sqlalchemy", "psycopg"],
    client: `from sqlalchemy import create_engine
engine = create_engine(f"postgresql+psycopg://{host}/shop")`,
    names: ["DeclarativeBase", "mapped_column"],
    body: (n) => `
from sqlalchemy import ForeignKey, String
class Base(${n("DeclarativeBase")}):
    pass
def text(**more):
    return ${n("mapped_column")}(String(50), **more)
class Dated(object):
    created = ${n("mapped_column")}(String)
class User(Dated, Base):
    __tablename__ = "users"
    email = text(nullable=False)
class Order(Base):
    __tablename__ = "orders"
    buyer = ${n("mapped_column")}(ForeignKey("users.id"))
`,
    tables: { users: ["created", "email"], orders: ["buyer"] },
  },
}
Object.assign(EXAMPLES, PYTHON_EXAMPLES)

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

const PYTHON_IMPORTS: typeof IMPORTS = {
  named: (e) => ({
    head: `from ${e.module} import ${e.names.join(", ")}`,
    name: plain,
  }),
  renamed: (e) => ({
    head: `from ${e.module} import (\n    ${list(e.names, " as ")},\n)`,
    name: renamed,
  }),
  "the whole module": (e) => ({
    head: `import ${e.module}`,
    name: (n) => `${e.module}.${n}`,
  }),
  "the module, renamed": (e) => ({
    head: `import ${e.module} as lib`,
    name: member,
  }),
  "the module from its package": (e) => ({
    head: `from ${e.module.replace(/\.(\w+)$/, " import $1")} as lib`,
    name: member,
  }),
  everything: (e) => ({ head: `from ${e.module} import *`, name: plain }),
  "inside try": (e) => ({
    head: `try:\n    from ${e.module} import ${e.names.join(", ")}\nexcept ImportError:\n    pass`,
    name: plain,
  }),
  "another file that passes names on": (e) => ({
    head: `from .lib import ${e.names.join(", ")}`,
    name: plain,
    via: `from ${e.module} import ${e.names.join(", ")}`,
  }),
  "another file that gives them other names": (e) => ({
    head: `from . import lib`,
    name: (n) => `lib.${n}_`,
    via: `import ${e.module} as orm\n${e.names.map((n) => `${n}_ = orm.${n}`).join("\n")}`,
  }),
}
const stylesOf = (e: Example) =>
  e.language === "python" ? PYTHON_IMPORTS : IMPORTS

function map(e: Example, style: string, libraries = LIBRARIES): ArchMap {
  const { head, name, via = "" } = stylesOf(e)[style](e)
  if (e.language === "python") {
    return scan(
      new Map([
        ["requirements.txt", e.deps.join("==1\n")],
        ["main.py", "from shop import models, settings\n"],
        ["shop/__init__.py", ""],
        ["shop/settings.py", e.client],
        ["shop/lib.py", via],
        ["shop/models.py", `${head}\n${e.body(name)}`],
      ]),
      "shop",
      undefined,
      undefined,
      libraries
    )
  }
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

  test.each(Object.keys(stylesOf(e)))("imported as: %s", (style) => {
    const m = map(e, style)
    expect(tablesOf(m)).toEqual(e.tables)
    expect(m.gaps.map((g) => g.says)).toEqual([])
  })

  test("the file is connected to the tables it declares", () => {
    const to = map(e, "named")
      .edges.filter((x) => /(schema\.ts|models\.py)$/.test(x.from))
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

describe("SQL tables as projects write them", () => {
  const tables = (deps: string[], source: string) => {
    const m = scan(
      new Map([
        [
          "package.json",
          JSON.stringify({
            name: "shop",
            dependencies: Object.fromEntries(deps.map((d) => [d, "1"])),
            scripts: { start: "node src/main.ts" },
          }),
        ],
        ["src/main.ts", `import "./model"`],
        ["src/model.ts", source],
      ]),
      "shop"
    )
    return m.nodes
      .filter((n) => n.kind === "table")
      .map((n) => `${n.id.slice(6)}: ${n.fields?.map((f) => f.name)}`)
  }

  test.each<[string, string[], string, string[]]>([
    [
      "what sequelize-cli generates",
      ["sequelize", "mysql2"],
      `const { Model } = require("sequelize")
module.exports = (sequelize, DataTypes) => {
  class User extends Model { static associate(models) { User.hasMany(models.Post) } }
  User.init({ email: DataTypes.STRING }, { sequelize, modelName: "User" })
  return User
}`,
      ["mysql/User: email"],
    ],
    [
      "what older sequelize-cli generated",
      ["sequelize", "pg"],
      `module.exports = function (sequelize, DataTypes) {
  var User = sequelize.define("User", { email: { type: DataTypes.STRING } }, { tableName: "people" })
  return User
}`,
      ["postgres/people: email"],
    ],
    [
      "sequelize-typescript",
      ["sequelize-typescript", "sqlite3"],
      `import { Table, Column, Model, ForeignKey, HasMany } from "sequelize-typescript"
@Table export class Team extends Model { @Column name: string; @HasMany(() => Player) players: Player[] }
@Table({ tableName: "players" }) export class Player extends Model<Player> { @ForeignKey(() => Team) @Column teamId: number }`,
      ["sqlite/Team: name", "sqlite/players: teamId"],
    ],
    [
      "TypeORM without names, and a driver nobody can tell",
      ["typeorm"],
      `import { Entity, Column, OneToMany } from "typeorm"
@Entity() export class OrderItem { @Column() amount: number; @OneToMany(() => OrderItem, (o) => o) parts: OrderItem[] }`,
      ["sql/order_item: amount"],
    ],
    [
      "a TypeORM EntitySchema",
      ["typeorm", "pg"],
      `import { EntitySchema } from "typeorm"
export const User = new EntitySchema({ name: "user", columns: { id: { type: Number }, email: { type: "varchar" } } })`,
      ["postgres/user: id,email"],
    ],
    [
      "an entity made inside a function",
      ["typeorm", "pg"],
      `import { Entity, Column } from "typeorm"
export function make() { @Entity("log") class Log { @Column() text: string } return Log }`,
      ["postgres/log: text"],
    ],
  ])("%s", (_, deps, source, expected) => {
    expect(tables(deps, source)).toEqual(expected)
  })

  test("a Prisma schema in several files is one database", () => {
    const m = scan(
      new Map([
        [
          "package.json",
          `{ "name": "shop", "dependencies": { "@prisma/client": "1" } }`,
        ],
        [
          "prisma/schema.prisma",
          `datasource db {\n  provider = "postgresql"\n}`,
        ],
        [
          "prisma/user.prisma",
          "model User {\n  id Int @id // the key\n  posts Post[]\n}",
        ],
        [
          "prisma/post.prisma",
          "model Post {\n  author User @relation(fields: [authorId], references: [id])\n  authorId Int\n}",
        ],
        [
          "src/main.ts",
          `import prisma from "@prisma/client"\nexport const db = new prisma.PrismaClient()`,
        ],
      ]),
      "shop"
    )
    expect(tablesOf(m)).toEqual({ User: ["id"], Post: ["authorId"] })
    expect(m.edges.filter((e) => e.kind === "ref")).toHaveLength(1)
    expect(m.gaps).toEqual([])
  })
})
