import type { Linker } from "../link"
import { clip, show, type Value } from "../syntax/value"
import type { Library, Ref } from "./library"

const isSchema = (path: string[]) =>
  path.length <= 2 && path.at(-1) === "Schema"

/** `{ type: [String], ref: "User" }`, `[String]` or `String`. */
function field(value: Value, file: string, link: Linker) {
  const list = value.is === "list" ? value.items[0] : null
  const inner = list ?? value
  const options = inner.is === "record" ? inner.entries : []
  const type = options.find((e) => e.key === "type")?.value
  const many = !!list || type?.is === "list"
  const shown = type?.is === "list" ? type.items[0] : (type ?? inner)
  // A schema inside a schema belongs to this table.
  const nested = [inner, type, shown].some(
    (v) => v && link.madeBy(v, file, (o) => isSchema(o.path))
  )
  // `mongoose.Schema.Types.ObjectId` says no more than its last word.
  const word = !shown
    ? ""
    : nested
      ? "object"
      : shown.is === "member"
        ? shown.name
        : clip(show(shown))
  const held = type?.is === "list" ? type.items[0] : null
  const ref = [...options, ...(held?.is === "record" ? held.entries : [])].find(
    (e) => e.key === "ref"
  )
  return {
    type: many ? `${word}[]` : word,
    ref: link.text(ref?.value, file),
  }
}

export const mongoose: Library = {
  name: "Mongoose",
  modules: /^mongoose$/,
  database: "mongodb",
  // `mongoose.model`, `connection.model`; not `model("X").findOne`.
  declares: (o) =>
    o.path.at(-1) === "model" && !o.path.some((p) => p === "model()"),
  parts: [
    {
      is: (o) => isSchema(o.path),
      called: "a schema that no model was found for",
    },
    {
      is: (o) => o.path.join(".").endsWith("Schema().add"),
      called: "fields that are added to a schema later",
    },
  ],
  read: (call, file, link) => {
    // `mongoose.model("Order")` asks for a model that is declared elsewhere.
    if (call.args.length < 2) return []
    const name = link.text(call.args[0], file)
    if (!name) return [{ unreadable: "a model whose name is worked out" }]
    const schema = link.madeBy(call.args[1], file, (o) => isSchema(o.path))
    const body = link.record(schema?.call.args[0], schema?.file ?? file)
    if (!body) return [{ name, fields: null, refs: [] }]
    const refs: Ref[] = []
    const fields = body.entries.map((e) => {
      const f = field(e.value, e.file, link)
      if (f.ref) refs.push({ field: e.key, to: { name: f.ref } })
      return { name: e.key, type: f.type }
    })
    return [{ name, fields, partial: !body.whole, refs }]
  },
}
