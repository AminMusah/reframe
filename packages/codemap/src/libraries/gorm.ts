import type { Linker, Origin } from "../link"
import { showType, type Shape } from "../syntax/value"
import { plural, snake } from "../words"
import {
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
    : plural(snake(shape.name))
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
    /^(gorm\.io\/(gorm|driver\/\w+)|github\.com\/jinzhu\/gorm|tag:gorm)$/,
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
    declares: (o) => last(o) === "AutoMigrate",
    read: (call, file, link) =>
      call.args.flatMap((a): (TableClaim | Unreadable)[] => {
        const made = a.is === "call" ? a.callee : a
        const found = link.classOf(made, file)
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
      const own = shape.members.some((m) => m.name === "TableName")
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
  const key = members.some(
    (m) =>
      m.name === "ID" ||
      m.name === "TableName" ||
      link
        .marks(m.marks, m.file)
        .some((x) =>
          /primary_?key/i.test(link.text(x.call?.args[0], x.file) ?? "")
        )
  )
  // Without a key it is a part of other structs.
  return model || key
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
