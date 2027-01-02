import type { Linker } from "../link"
import { showType, type Value } from "../syntax/value"
import { sqlEngine, type Library, type Ref } from "./library"

const COLUMN =
  /^((Primary(Generated)?|CreateDate|UpdateDate|DeleteDate|Version|ObjectId|View)?Column|(Tree)?(LevelColumn|ParentColumn)|Generated)$/
const OWNS = /^(ManyToOne|OneToOne|ManyToMany)$/

const snake = (name: string) =>
  name
    .replace(/([a-z\d])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3_$2$4")
    .toLowerCase()

const option = (
  value: Value | undefined,
  key: string,
  file: string,
  link: Linker
) => link.record(value, file)?.entries.find((e) => e.key === key)

export const typeorm: Library = {
  name: "TypeORM",
  modules: /^(@nestjs\/)?typeorm$/,
  database: () => "sql",
  connects: (call, o, file, link) => {
    const opens =
      /^(DataSource|createConnections?|TypeOrmModule\.forRoot(Async)?)$/
    if (!opens.test(o.path.join("."))) return null
    const type = option(call.args[0], "type", file, link)
    return sqlEngine(type && link.text(type.value, type.file)) ?? "unknown"
  },
  calls: {
    declares: (o) => o.path.join(".") === "EntitySchema",
    read: (call, file, link) => {
      const name =
        option(call.args[0], "tableName", file, link) ??
        option(call.args[0], "name", file, link)
      const table = name && link.text(name.value, name.file)
      if (!table)
        return [{ unreadable: "an EntitySchema whose name is worked out" }]
      const columns = option(call.args[0], "columns", file, link)
      const body = link.record(columns?.value, columns?.file ?? file)
      if (!body) return [{ name: table, fields: null, refs: [] }]
      const fields = body.entries.map((e) => {
        const type = option(e.value, "type", e.file, link)
        return {
          name: e.key,
          type: (type && link.word(type.value, type.file)) ?? "",
        }
      })
      return [{ name: table, fields, partial: !body.whole, refs: [] }]
    },
  },
  classes: {
    declares: (o) => /^(Entity|ViewEntity|ChildEntity)$/.test(o.path.join(".")),
    read: (shape, file, link, by) => {
      const given = by.call?.args[0]
      const written =
        given &&
        (link.text(given, file) ??
          link.text(option(given, "name", file, link)?.value, file))
      const child = by.origin.path[0] === "ChildEntity"
      if (child) {
        return [
          { unreadable: `the columns ${shape.name} adds to its parent table` },
        ]
      }
      const { members, whole } = link.members(shape, file)
      const refs: Ref[] = []
      const fields = members.flatMap((m) => {
        const marks = link
          .marks(m.marks, m.file)
          .filter((x) => typeorm.modules.test(x.origin.module))
          .map(({ origin, call }) => ({ name: origin.path.join("."), call }))
        const column = marks.find((x) => COLUMN.test(x.name))
        const relation = marks.find((x) => OWNS.test(x.name))
        const type = showType(m.type)
        if (column) {
          const arg = column.call?.args[0]
          const typed = option(arg, "type", m.file, link)
          const word =
            link.text(arg, m.file) ??
            (typed && link.word(typed.value, typed.file)) ??
            type
          return [{ name: m.name, type: word }]
        }
        if (!relation) return []
        const joined = marks.some((x) => /^Join(Column|Table)$/.test(x.name))
        // The other side of the relation is the one that stores it.
        if (relation.name !== "ManyToOne" && !joined) return []
        const arg = relation.call?.args[0]
        const to = link.classOf(
          arg?.is === "function" ? (arg.gives ?? undefined) : arg,
          m.file
        )
        if (to) refs.push({ field: m.name, to: { made: to.shape } })
        return relation.name === "ManyToMany" ? [] : [{ name: m.name, type }]
      })
      const name = written || snake(shape.name)
      return [{ name, fields, partial: !whole, refs }]
    },
  },
}
