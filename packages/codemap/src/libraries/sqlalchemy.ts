import type { Linker, Origin } from "../link"
import { showType, type Value } from "../syntax/value"
import {
  sqlEngine,
  type Library,
  type Ref,
  type TableClaim,
  type Unreadable,
} from "./library"

const last = (o: Origin) => o.path.at(-1) ?? ""
const COLUMN = /^(Column|mapped_column|Field)$/

/** The type and the foreign key among the arguments of a column. */
function column(args: Value[], file: string, link: Linker) {
  let type = ""
  let to: string | null = null
  for (const a of args) {
    const [made] = link.marks([a], file)
    if (!made) {
      const key =
        a.is === "record" && a.entries.find((e) => e.key === "foreign_key")
      if (key) to = link.text(key.value, file)
      continue
    }
    if (last(made.origin) === "ForeignKey") {
      to = link.text(made.call?.args[0], file)
    } else if (a.is !== "record") type ||= link.word(a, file)
  }
  return { type, to: to?.split(".").slice(0, -1).at(-1) ?? null }
}

function engineOf(value: Value | undefined, file: string, link: Linker) {
  const parts = link.parts(value, file)
  return sqlEngine(/^(\w+)(\+\w+)?:/.exec(parts)?.[1]) ?? "unknown"
}

export const sqlalchemy: Library = {
  name: "SQLAlchemy",
  modules: /^(sqlalchemy|flask_sqlalchemy|sqlmodel)(\.|$)/,
  database: () => "sql",
  settings: (name, value, file, link) =>
    name === "SQLALCHEMY_DATABASE_URI" ? engineOf(value, file, link) : null,
  connects: (call, o, file, link) => {
    if (/^(create_engine|create_async_engine)$/.test(last(o))) {
      return engineOf(call.args[0], file, link)
    }
    return o.module === "flask_sqlalchemy" && last(o) === "SQLAlchemy"
      ? "unknown"
      : null
  },
  calls: {
    declares: (o) => last(o) === "Table",
    read: (call, file, link) => {
      const name = link.text(call.args[0], file)
      // `Table("users", metadata, autoload_with=engine)` only looks one up.
      const columns = call.args.slice(1).flatMap((a) => {
        const made = link
          .marks([a], file)
          .find((m) => last(m.origin) === "Column")
        return made?.call ? [made.call] : []
      })
      if (!name) return [{ unreadable: "a table whose name is worked out" }]
      const refs: Ref[] = []
      const fields = columns.flatMap((c) => {
        const field = link.text(c.args[0], file)
        if (!field) return []
        const { type, to } = column(c.args.slice(1), file, link)
        if (to) refs.push({ field, to: { name: to } })
        return [{ name: field, type }]
      })
      return [{ name, fields: fields.length ? fields : null, refs }]
    },
  },
  classes: {
    declares: (o) =>
      /^(declarative_base\(\)|DeclarativeBase|DeclarativeBaseNoMeta|MappedAsDataclass|SQLModel)$/.test(
        last(o)
      ) ||
      (o.module.startsWith("flask_sqlalchemy") &&
        o.path.join(".").endsWith("SQLAlchemy().Model")),
    read: (shape, file, link, { origin }): (TableClaim | Unreadable)[] => {
      const own = (name: string) => shape.members.find((m) => m.name === name)
      const option = (key: string) =>
        shape.bases
          .flatMap((b) => (b.is === "record" ? b.entries : []))
          .find((e) => e.key === key)?.value
      const is = (v: Value | null | undefined) =>
        v?.is === "literal" && v.text === "true"
      if (is(own("__abstract__")?.value)) return []
      const model = last(origin) === "SQLModel"
      // Without `table=True` a SQLModel class only describes data.
      if (model && !is(option("table"))) return []
      const { members, whole } = link.members(shape, file)
      const refs: Ref[] = []
      const fields = members.flatMap((m) => {
        if (/^_/.test(m.name) || m.value?.is === "class") return []
        const made = m.value
          ? link.marks([m.value], m.file).filter((x) => x.call)
          : []
        const call = made.find((x) => COLUMN.test(last(x.origin)))?.call
        const mapped = m.type?.name === "Mapped" ? (m.type.of[0] ?? null) : null
        if (!call) {
          const plain = model ? m.type && !made.length : mapped && !m.value
          const type = showType(mapped ?? m.type)
          return plain ? [{ name: m.name, type }] : []
        }
        const { type, to } = column(call.args, m.file, link)
        if (to) refs.push({ field: m.name, to: { name: to } })
        return [{ name: m.name, type: type || showType(mapped ?? m.type) }]
      })
      const named = members.find((m) => m.name === "__tablename__")
      const written = named && link.text(named.value ?? undefined, named.file)
      if (!written && !fields.length) return []
      if (!written && !named && !model && !origin.module.startsWith("flask")) {
        return []
      }
      const name =
        written ??
        (model
          ? shape.name.toLowerCase()
          : shape.name.replace(/(?<=[a-z\d])(?=[A-Z])/g, "_").toLowerCase())
      return [{ name, fields, partial: !whole, refs }]
    },
  },
}
