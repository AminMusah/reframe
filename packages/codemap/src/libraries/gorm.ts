import type { Linker, Origin } from "../link"
import { showType, type Shape, type Value } from "../syntax/value"
import { plural, snake } from "../words"
import {
  byName,
  sqlEngine,
  type Library,
  type Ref,
  type TableClaim,
  type Unreadable,
} from "./library"

const MODEL: [string, string][] = [
  ["ID", "uint"],
  ["CreatedAt", "Time"],
  ["UpdatedAt", "Time"],
  ["DeletedAt", "DeletedAt"],
]
/** Two capitals in a row are one word: `UserID` is user_id. */
const column = (name: string) => snake(name)
const isModel = (o: Origin) =>
  o.module !== "tag:gorm" && o.path.at(-1) === "Model"

/** `NamingStrategy{TablePrefix: "t_", SingularTable: true}` */
const naming = (link: Linker) =>
  link.about("gorm naming", () => {
    const at = link
      .callsTo(gorm.modules)
      .find((c) => last(c.origin) === "NamingStrategy")
    const said = (key: string) => at && byName(at.call.args, key)
    const single = said("SingularTable")
    return {
      prefix: (at && link.text(said("TablePrefix"), at.file)) ?? "",
      single: single?.is === "literal" && single.text === "true",
    }
  })

/** `&User{}`, `users` or `User` → the struct. */
function struct(v: Value | undefined, file: string, link: Linker) {
  if (!v) return null
  const made = v.is === "call" ? v.callee : v
  const found = link.classOf(made, file)
  if (found) return found
  for (const f of link.values(v, file))
    if (f.value.is === "call") return link.classOf(f.value.callee, f.file)
  return null
}

/** Names for what others start from; `UserModel` is a table like any other. */
const START = /^(Base|Common|Core|Audit)|^(Model|Entity)$|(Base|Mixin)$/

/** What the program hands to the database, and what it only reads into. */
const used = (link: Linker) =>
  link.about("gorm used", () => {
    const migrated = new Set<Shape>()
    const stored = new Set<Shape>()
    const parts = new Set<Shape>()
    for (const { call, file, origin } of link.callsTo(gorm.modules)) {
      const into = last(origin) === "AutoMigrate" ? migrated : stored
      if (into === stored && !isUse(origin)) continue
      for (const a of into === migrated ? call.args : call.args.slice(0, 1)) {
        const found = struct(a, file, link)
        if (found) into.add(found.shape)
      }
    }
    // A struct that tables start from, unlike one that an answer adds to.
    for (const { shape, file } of link.classes()) {
      const table =
        migrated.has(shape) ||
        stored.has(shape) ||
        shape.members.some(
          (m) =>
            m.name === "TableName" ||
            link
              .marks(m.marks, file)
              .some((x) => x.origin.module === "tag:gorm")
        )
      for (const p of link.parents(shape, file))
        if (table || START.test(p.shape.name)) parts.add(p.shape)
    }
    return { migrated, stored, parts }
  })
/** `db.Create(&order)`. After `Model(…)` it only reads into something. */
const isUse = (o: Origin) =>
  /^(Create|Save|Find|First|Last|Take|Model|FirstOrCreate)$/.test(last(o)) &&
  !o.path.some((p) => /^(Model|Table|Raw|Select|Joins)\(\)$/.test(p))

function table(
  shape: Shape,
  file: string,
  link: Linker
): (TableClaim | Unreadable)[] {
  const { members, whole } = link.members(shape, file)
  const refs: Ref[] = []
  const more: TableClaim[] = []
  const has = (name: string) => members.some((m) => m.name === name)
  const model = link.marks(shape.bases, file).some((m) => isModel(m.origin))
  const fields = members.flatMap((m) => {
    if (m.fixed || !/^[A-Z]/.test(m.name)) return []
    const tag = link
      .marks(m.marks, m.file)
      .filter((x) => x.origin.module === "tag:gorm")
      .map((x) => link.text(x.call?.args[0], x.file) ?? "")
      .join(";")
    if (/^-/.test(tag)) return []
    const option = (key: string) =>
      new RegExp(`(?:^|;)\\s*${key}:([^;]*)`, "i").exec(tag)?.[1]
    const to = link.classOfType(m.type, m.file)
    const many = m.type?.name === "[]"
    const prefix = option("embeddedPrefix") ?? ""
    if (to && !many && /(^|;)\s*embedded\b/i.test(tag)) {
      return link
        .members(to.shape, to.file)
        .members.filter((x) => !x.fixed && /^[A-Z]/.test(x.name))
        .map((x) => ({
          name: prefix + column(x.name),
          type: showType(x.type),
        }))
    }
    if (to) {
      const join = option("many2many")
      if (join) {
        more.push({
          name: join,
          fields: [shape, to.shape].map((s) => ({
            name: `${column(s.name)}_id`,
            type: "",
          })),
          refs: [shape, to.shape].map((s) => ({
            field: `${column(s.name)}_id`,
            to: { made: s },
          })),
          joins: true,
        })
      }
      const key = option("foreignKey") ?? `${m.name}ID`
      const back = option("foreignKey") ?? `${shape.name}ID`
      const there = link.members(to.shape, to.file).members
      if (many && !join && there.some((x) => x.name === back)) {
        const field = column(back)
        refs.push({ field, to: { made: to.shape }, back: true })
      }
      if (!many && has(key)) {
        refs.push({ field: column(key), to: { made: to.shape } })
      }
      const stored =
        option("type") || option("serializer") || option("embedded")
      if (!stored) return []
    }
    return [
      { name: option("column") ?? column(m.name), type: showType(m.type) },
    ]
  })
  const named = members.find((m) => m.name === "TableName")?.value
  const given = named?.is === "function" ? named.gives : null
  const all = model
    ? [
        ...MODEL.filter(([n]) => !has(n)).map(([n, type]) => ({
          name: column(n),
          type,
        })),
        ...fields,
      ]
    : fields
  const name = named
    ? given && link.text(given, file)
    : naming(link).prefix +
      (naming(link).single ? snake(shape.name) : plural(snake(shape.name)))
  if (!name) return [{ unreadable: `the name of the table of ${shape.name}` }]
  return [
    {
      name,
      fields: all,
      partial: !whole,
      refs,
      of: shape,
    },
    ...more,
  ]
}

export const gorm: Library = {
  name: "GORM",
  modules:
    /^(gorm\.io\/(gorm(\/schema)?|driver\/\w+)|github\.com\/jinzhu\/gorm|tag:gorm)$/,
  database: () => "sql",
  configured: true,
  connects: (call, o, file, link) => {
    if (last(o) !== "Open" || !/gorm$/.test(o.module)) return null
    const by = call.args[0]
    const driver = by && link.origin(by, file)?.module
    return (
      sqlEngine(driver?.split("/").at(-1) ?? link.text(by, file)) ?? "unknown"
    )
  },
  calls: {
    declares: (o) => last(o) === "AutoMigrate" || isUse(o),
    read: (call, file, link, o) =>
      (isUse(o) ? call.args.slice(0, 1) : call.args).flatMap((a) => {
        const found = struct(a, file, link)
        if (isUse(o) && !(found && isTable(found.shape, found.file, link)))
          return []
        return found
          ? table(found.shape, found.file, link).map((t) =>
              "unreadable" in t
                ? t
                : { at: { file: found.file, line: found.shape.line }, ...t }
            )
          : [{ unreadable: "a model given to AutoMigrate" }]
      }),
  },
  classes: {
    declares: (o) => isModel(o) || o.module === "tag:gorm",
    read: (shape, file, link) => {
      // `Base { ID; CreatedAt }`: what every table starts with, not a table.
      const bare = (s: Shape) =>
        s.members.every((m) => MODEL.some(([n]) => n === m.name))
      if (shape.members.length && bare(shape)) return []
      // Around a table there is a struct for something else: a form, an answer.
      const around = link
        .parents(shape, file)
        .some((p) => !bare(p.shape) && isTable(p.shape, p.file, link))
      const own =
        shape.members.some((m) => m.name === "TableName") ||
        used(link).migrated.has(shape)
      // What other structs start with is only a part of them.
      if (!own && used(link).parts.has(shape) && !used(link).stored.has(shape))
        return []
      return own || (!around && isTable(shape, file, link))
        ? table(shape, file, link)
        : []
    },
  },
}

/** It starts from gorm.Model, or has a key. */
function isTable(shape: Shape, file: string, link: Linker): boolean {
  const { members } = link.members(shape, file)
  const model = link.marks(shape.bases, file).some((m) => isModel(m.origin))
  const tags = members.flatMap((m) =>
    link
      .marks(m.marks, m.file)
      .filter((x) => x.origin.module === "tag:gorm")
      .map((x) => link.text(x.call?.args[0], x.file) ?? "")
  )
  if (model || members.some((m) => m.name === "TableName")) return true
  if (tags.some((t) => /primary_?key/i.test(t))) return true
  // Without a key it is a part of other structs.
  if (!members.some((m) => /^I[Dd]$/.test(m.name))) return false
  // `gorm:"column:total"` alone may also be how an answer is read.
  return (
    tags.some((t) => !/^(-.*|\s*column:[^;]*;?)$/i.test(t)) ||
    used(link).stored.has(shape) ||
    used(link).migrated.has(shape)
  )
}
function last(o: Origin) {
  return o.path.at(-1) ?? ""
}

/** `sql.Open("postgres", …)`: the driver is named in the call. */
export const goSql: Library = {
  name: "database/sql",
  modules: /^(database\/sql|github\.com\/jmoiron\/sqlx)$/,
  database: () => "sql",
  connects: (call, o, file, link) =>
    /^(Must)?(Open|Connect)(DB|Context)?$/.test(last(o))
      ? (call.args
          .map((a) => sqlEngine(link.text(a, file)))
          .find((e) => e !== null) ?? "unknown")
      : null,
}
