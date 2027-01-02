import type { Linker } from "../link"
import { showType, type Value } from "../syntax/value"
import {
  sqlEngine,
  type Library,
  type Ref,
  type TableClaim,
  type Unreadable,
} from "./library"

const last = (path: string[]) => path.at(-1) ?? ""

function options(values: (Value | undefined)[], file: string, link: Linker) {
  const all = values
    .map((v) => link.record(v, file))
    .filter((r) => r !== null)
    .flatMap((r) => r.entries)
  return (key: string) => all.find((e) => e.key === key)
}

function table(
  name: string | null,
  attributes: Value | undefined,
  file: string,
  link: Linker
): TableClaim | Unreadable {
  if (!name) return { unreadable: "a model whose name is worked out" }
  const body = link.record(attributes, file)
  if (!body) return { name, fields: null, refs: [] }
  const refs: Ref[] = []
  const fields = body.entries.map((e) => {
    const own = options([e.value], e.file, link)
    const type = own("type")
    const references = own("references")
    const target =
      references && options([references.value], references.file, link)("model")
    const to = target && link.text(target.value, target.file)
    if (to) refs.push({ field: e.key, to: { name: to } })
    const word = link.word(type?.value ?? e.value, type?.file ?? e.file)
    return { name: e.key, type: word ?? "" }
  })
  return { name, fields, partial: !body.whole, refs }
}

export const sequelize: Library = {
  name: "Sequelize",
  modules: /^(@nestjs\/)?sequelize(-typescript)?$/,
  database: () => "sql",
  connects: (call, o, file, link) => {
    const opens = /^(Sequelize|SequelizeModule\.forRoot(Async)?|)$/
    if (!opens.test(o.path.join("."))) return null
    const dialect = options(call.args, file, link)("dialect")
    const url = link.text(call.args[0], file)
    return (
      sqlEngine(dialect && link.text(dialect.value, dialect.file)) ??
      sqlEngine(/^(\w+):/.exec(url ?? "")?.[1]) ??
      "unknown"
    )
  },
  // `module.exports = (sequelize, DataTypes) => sequelize.define("order", {…})`
  handed: (method, args) => {
    if (method === "define" && args[0]?.is === "text" && args[1]) {
      return { module: "sequelize", path: ["Sequelize()"] }
    }
    const named =
      args[1]?.is === "record" &&
      args[1].entries.some((e) => /^(sequelize|modelName)$/.test(e.key))
    return method === "init" && args[0]?.is === "record" && named
      ? { module: "sequelize", path: ["Model"] }
      : null
  },
  calls: {
    declares: (o) =>
      /\(\)$/.test(o.path.at(-2) ?? "")
        ? last(o.path) === "define"
        : o.path.join(".") === "Model.init",
    read: (call, file, link) => {
      const init = call.args[0]?.is === "record" || call.args.length < 2
      const rest = options(call.args.slice(init ? 1 : 2), file, link)
      const of = call.callee.is === "member" ? call.callee.of : null
      const written =
        rest("tableName") ?? (init ? rest("modelName") : undefined)
      const name = written
        ? link.text(written.value, written.file)
        : init
          ? of?.is === "name"
            ? of.name
            : null
          : link.text(call.args[0], file)
      return [table(name, call.args[init ? 0 : 1], file, link)]
    },
  },
  classes: {
    declares: (o) =>
      o.module === "sequelize-typescript" && o.path.join(".") === "Table",
    read: (shape, file, link, by) => {
      const written = options([by.call?.args[0]], file, link)("tableName")
      const name = written ? link.text(written.value, file) : shape.name
      if (!name) return [{ unreadable: "a model whose name is worked out" }]
      const { members, whole } = link.members(shape, file)
      const refs: Ref[] = []
      const fields = members.flatMap((m) => {
        const marks = link
          .marks(m.marks, m.file)
          .map(({ origin, call }) => ({ name: last(origin.path), call }))
        const key = marks.find((x) => x.name === "ForeignKey")?.call?.args[0]
        const to =
          key?.is === "function" && key.gives && link.classOf(key.gives, m.file)
        if (to) refs.push({ field: m.name, to: { made: to.shape } })
        const stored = marks.some((x) =>
          /^(Column|ForeignKey|PrimaryKey|CreatedAt|UpdatedAt|DeletedAt)$/.test(
            x.name
          )
        )
        return stored ? [{ name: m.name, type: showType(m.type) }] : []
      })
      return [{ name, fields, partial: !whole, refs }]
    },
  },
}
