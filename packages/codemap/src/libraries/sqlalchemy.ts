import type { Linker, Origin } from "../link"
import { showType, type Shape, type Value } from "../syntax/value"
import {
  byName,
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

const BASE =
  /^(declarative_base(\(\))?|automap_base(\(\))?|generate_base(\(\))?|DeclarativeBase|DeclarativeBaseNoMeta|MappedAsDataclass|SQLModel|mapped(_as_dataclass)?(\(\))?)$/
const flask = (o: Origin) =>
  o.module.startsWith("flask_sqlalchemy") &&
  o.path.join(".").endsWith("SQLAlchemy().Model")
const isBase = (o: Origin) => BASE.test(last(o)) || flask(o)
const yes = (v: Value | null | undefined) =>
  v?.is === "literal" && v.text === "true"
const own = (shape: Shape, name: string) =>
  shape.members.find((m) => m.name === name)

/** `cls.__name__.lower() + "s"`, for one class. */
function spelled(
  v: Value | null | undefined,
  shape: Shape,
  file: string,
  link: Linker
): string | null {
  if (!v) return null
  if (v.is === "function") return spelled(v.gives, shape, file, link)
  if (v.is === "member" && v.name === "__name__") return shape.name
  if (v.is === "joined") {
    const parts = v.parts.map((p) => spelled(p, shape, file, link))
    return parts.includes(null) ? null : parts.join("")
  }
  if (v.is === "call" && v.callee.is === "member" && !v.args.length) {
    const text = spelled(v.callee.of, shape, file, link)
    if (v.callee.name === "lower") return text && text.toLowerCase()
    if (v.callee.name === "upper") return text && text.toUpperCase()
  }
  return link.text(v, file)
}

type At = { shape: Shape; file: string }

/** What a class calls its table: null without a name, or one nobody can tell. */
function nameOf({ shape, file }: At, link: Linker, origin: Origin) {
  const { members } = link.members(shape, file)
  const named = members.find((m) => m.name === "__tablename__")
  const keyed = () =>
    shape.members.some((m) =>
      link
        .marks(m.value ? [m.value] : [], file)
        .some((x) => x.call && yes(byName(x.call.args, "primary_key")))
    )
  // Flask-SQLAlchemy gives a class with a key of its own a name of its own.
  const theirs =
    flask(origin) &&
    named?.value?.is === "text" &&
    !own(shape, "__tablename__") &&
    link.parents(shape, file).some((p) => own(p.shape, "__tablename__")) &&
    keyed()
  if (named && !theirs) {
    return { name: spelled(named.value, shape, named.file, link), named }
  }
  if (last(origin) === "SQLModel") return { name: shape.name.toLowerCase() }
  return flask(origin)
    ? {
        name: shape.name
          .replace(/(?<=[a-z\d])(?=[A-Z])|(?<=.)(?=[A-Z][a-z])/g, "_")
          .toLowerCase(),
      }
    : null
}

/** Whether a class is a table, and not something that tables start from. */
function isTable(at: At, link: Linker, origin: Origin): boolean {
  const { shape, file } = at
  if (yes(own(shape, "__abstract__")?.value)) return false
  const first = [...shape.bases, ...shape.marks].some((b) => {
    const o = link.classOf(b, file) ? null : link.origin(b, file)
    return (
      !!o && /^(DeclarativeBase(NoMeta)?|as_declarative(\(\))?)$/.test(last(o))
    )
  })
  if (
    first ||
    !link
      .marks([...shape.bases, ...shape.marks], file)
      .some((m) => isBase(m.origin))
  ) {
    return false
  }
  if (last(origin) === "SQLModel") return yes(byName(shape.bases, "table"))
  return !!own(shape, "__table__") || nameOf(at, link, origin) !== null
}

export const sqlalchemy: Library = {
  name: "SQLAlchemy",
  modules: /^(sqlalchemy|flask_sqlalchemy|sqlmodel)(\.|$)/,
  database: () => "sql",
  settings: (name, value, file, link) =>
    name === "SQLALCHEMY_DATABASE_URI" ? [engineOf(value, file, link)] : [],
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
      let whole = true
      const columns = call.args.slice(1).flatMap((a) => {
        const marks = link.marks([a], file)
        const made = marks.find((m) => last(m.origin) === "Column")
        // `*common`, or something else that is not SQLAlchemy's own.
        if (!marks.length && a.is !== "record" && a.is !== "name") whole = false
        return made?.call ? [made.call] : []
      })
      if (!name) return [{ unreadable: "a table whose name is worked out" }]
      const refs: Ref[] = []
      const fields = columns.flatMap((c) => {
        const field = link.text(c.args[0], file)
        if (!field) {
          whole = false
          return []
        }
        const { type, to } = column(c.args.slice(1), file, link)
        if (to) refs.push({ field, to: { name: to } })
        return [{ name: field, type }]
      })
      const some = fields.length > 0
      return [{ name, fields: some ? fields : null, partial: !whole, refs }]
    },
  },
  classes: {
    declares: (o) => isBase(o) || /^as_declarative(\(\))?$/.test(last(o)),
    column: (o) => COLUMN.test(last(o)),
    read: (shape, file, link, { origin }): (TableClaim | Unreadable)[] => {
      if (/^as_declarative/.test(last(origin))) {
        return [{ unreadable: `the tables built on ${shape.name}` }]
      }
      const at = { shape, file }
      // Without `table=True` a SQLModel class only describes data.
      if (!isTable(at, link, origin) || own(shape, "__table__")) return []
      const model = last(origin) === "SQLModel"
      const above = link
        .parents(shape, file)
        .find((p) => isTable(p, link, origin))
      const { members, whole } = above
        ? link.membersSince(shape, file, above)
        : link.members(shape, file)
      const refs: Ref[] = []
      let key = false
      let all = whole
      const fields = members.flatMap((m) => {
        if (/^_/.test(m.name) || m.value?.is === "class") return []
        const declared = link
          .marks(m.marks, m.file)
          .some((x) => last(x.origin) === "declared_attr")
        const value =
          declared && m.value?.is === "function" ? m.value.gives : m.value
        const made = value
          ? link.marks([value], m.file).filter((x) => x.call)
          : []
        // `deferred(Column(…))` is that column, loaded later.
        const inner = made.flatMap((x) =>
          /^(deferred|column_property)$/.test(last(x.origin))
            ? link.marks(x.call!.args.slice(0, 1), x.file)
            : [x]
        )
        const found = inner.find((x) => COLUMN.test(last(x.origin)))
        const mapped = m.type?.name === "Mapped" ? (m.type.of[0] ?? null) : null
        if (!found?.call) {
          if (declared && !made.length) all = false
          const plain = model ? m.type && !made.length : mapped && !m.value
          const type = showType(mapped ?? m.type)
          return plain ? [{ name: m.name, type }] : []
        }
        key ||= yes(byName(found.call.args, "primary_key"))
        const { type, to } = column(found.call.args, found.file, link)
        if (to) refs.push({ field: m.name, to: { name: to } })
        return [{ name: m.name, type: type || showType(mapped ?? m.type) }]
      })
      const { name } = nameOf(at, link, origin)!
      if (above) {
        // Flask-SQLAlchemy goes by the key; otherwise a name of its own does it.
        const theirs = nameOf(above, link, origin)?.name
        const apart = flask(origin) ? key : name !== theirs
        if (!apart && theirs) {
          return [{ name: theirs, fields, adds: true, partial: !all, refs }]
        }
      }
      return name
        ? [{ name, fields, partial: !all, refs }]
        : [{ unreadable: `the name of the table of ${shape.name}` }]
    },
  },
}
