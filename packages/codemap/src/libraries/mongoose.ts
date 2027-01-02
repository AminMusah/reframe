import type { Linker, Origin } from "../link"
import { showType, type Value } from "../syntax/value"
import type { Library, Ref, TableClaim, Unreadable } from "./library"

const isSchema = (o: Origin) =>
  o.module === "mongoose" && o.path.length <= 2 && o.path.at(-1) === "Schema"
const isFactory = (o: Origin) =>
  o.path.join(".") === "SchemaFactory.createForClass"

/** `{ type: [String], ref: "User" }`, `[String]` or `String`. */
function field(given: Value, from: string, link: Linker) {
  // `name: requiredText`, unless it leads to a schema or a type.
  const meant = link.meant(given, from)
  const plain = meant.value.is === "record" || meant.value.is === "list"
  const { value, file } = plain ? meant : { value: given, file: from }
  const list = value.is === "list" ? value.items[0] : null
  const inner = list ?? value
  const options = inner.is === "record" ? inner.entries : []
  const type = options.find((e) => e.key === "type")?.value
  const shown = type?.is === "list" ? type.items[0] : (type ?? inner)
  // A schema inside a schema belongs to this table.
  const nested = [inner, shown].some(
    (v) => v && link.madeBy(v, file, (o) => isSchema(o) || isFactory(o))
  )
  const word = !shown ? "" : nested ? "object" : link.word(shown, file)
  const held = type?.is === "list" ? type.items[0] : null
  const ref = [...options, ...(held?.is === "record" ? held.entries : [])].find(
    (e) => e.key === "ref"
  )
  return {
    type: list || type?.is === "list" ? `${word}[]` : word,
    ref: link.text(ref?.value, file),
  }
}

function fieldsOf(
  schema: Value | undefined,
  from: string,
  link: Linker
): Pick<TableClaim, "fields" | "partial" | "refs"> {
  const refs: Ref[] = []
  const read = (name: string, value: Value, file: string) => {
    const f = field(value, file, link)
    if (f.ref) refs.push({ field: name, to: { name: f.ref } })
    return { name, type: f.type }
  }
  const made = link.madeBy(schema, from, (o) => isSchema(o) || isFactory(o))
  const given = made?.call.args[0]
  const shape = made && link.classOf(given, made.file)
  if (shape) {
    const { members, whole } = link.members(shape.shape, shape.file)
    const fields = members.flatMap((m) => {
      const mark = link
        .marks(m.marks, m.file)
        .find(
          ({ origin: o }) =>
            o.module === "@nestjs/mongoose" && o.path.join() === "Prop"
        )
      if (!mark) return []
      const arg = mark.call?.args[0]
      const says =
        arg?.is === "record" && arg.entries.some((e) => e.key === "type")
      const f = arg && read(m.name, arg, m.file)
      return [
        {
          name: m.name,
          type: f && (says || arg.is !== "record") ? f.type : showType(m.type),
        },
      ]
    })
    return { fields, partial: !whole || !made.sure, refs }
  }
  const body = made && link.record(given, made.file)
  if (!body) return { fields: null, refs }
  const fields = body.entries.map((e) => read(e.key, e.value, e.file))
  return { fields, partial: !body.whole || !made.sure, refs }
}

/** `MongooseModule.forFeature([{ name: Order.name, schema: OrderSchema }])` */
function features(
  value: Value | undefined,
  file: string,
  link: Linker
): (TableClaim | Unreadable)[] {
  const list = value && link.values(value, file)[0]
  if (list?.value.is !== "list") return [{ unreadable: "a list of models" }]
  return list.value.items.map((item) => {
    const entries = link.record(item, list.file)?.entries
    const get = (key: string) => entries?.find((e) => e.key === key)
    const name = get("name")
    const called = name && link.text(name.value, name.file)
    if (!called) return { unreadable: "a model whose name is worked out" }
    const schema = get("schema")
    return {
      name: called,
      ...fieldsOf(schema?.value, schema?.file ?? file, link),
    }
  })
}

export const mongoose: Library = {
  name: "Mongoose",
  modules: /^(@nestjs\/)?mongoose$/,
  database: () => "mongodb",
  connects: (_, o) =>
    /^MongooseModule\.forRoot(Async)?$/.test(o.path.join("."))
      ? "mongodb"
      : null,
  handed: (method, args) =>
    method === "model" && args.length > 1 && args[0].is === "text"
      ? { module: "mongoose", path: [] }
      : null,
  parts: [
    { is: isSchema, called: "a schema that no model was found for" },
    { is: isFactory, called: "a schema that no model was found for" },
    {
      is: (o) => o.path.join(".").endsWith("Schema().add"),
      called: "fields that are added to a schema later",
    },
  ],
  calls: {
    // `mongoose.model`, `connection.model`; not `model("X").findOne`.
    declares: (o) =>
      (o.path.at(-1) === "model" && !o.path.includes("model()")) ||
      /^MongooseModule\.forFeature(Async)?$/.test(o.path.join(".")),
    read: (call, file, link) => {
      const o = link.origin(call.callee, file)
      if (o?.path[0] === "MongooseModule")
        return features(call.args[0], file, link)
      // `mongoose.model("Order")` asks for a model that is declared elsewhere.
      if (call.args.length < 2) return []
      const name = link.text(call.args[0], file)
      if (!name) return [{ unreadable: "a model whose name is worked out" }]
      return [{ name, ...fieldsOf(call.args[1], file, link) }]
    },
  },
}
