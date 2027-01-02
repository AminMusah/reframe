import type { Linker, Origin } from "../link"
import { clip, show, type Value } from "../syntax/value"
import type { Library, Ref, TableClaim } from "./library"

const isTable = (o: Origin) =>
  o.module === "convex/server" && o.path.join() === "defineTable"

/** `v.optional(v.id("users"))` reads as `id("users"), optional`. */
function type(given: Value, from: string, link: Linker): string {
  const { value, file } = link.meant(given, from)
  const inner = (v: Value) => type(v, file, link)
  if (value.is === "call" && value.callee.is === "member") {
    const { name } = value.callee
    if (name === "optional" && value.args[0]) {
      return `${inner(value.args[0])}, optional`
    }
    return value.args.length
      ? `${name}(${value.args.map(inner).join(", ")})`
      : name
  }
  if (value.is === "record") {
    return `{ ${value.entries.map((e) => `${e.key}: ${inner(e.value)}`).join(", ")} }`
  }
  return show(value)
}

function table(
  name: string,
  value: Value,
  line: number,
  file: string,
  link: Linker
): TableClaim {
  const made = link.madeBy(value, file, isTable)
  const at = { file: made?.file ?? file, line: made?.call.line ?? line }
  const given = made?.call.args[0]
  // `defineTable(v.object({ … }))`
  const object = link.madeBy(
    given,
    made?.file ?? file,
    (o) => o.module === "convex/values" && o.path.join(".") === "v.object"
  )
  const body = object
    ? link.record(object.call.args[0], object.file)
    : link.record(given, made?.file ?? file)
  if (!body) return { name, fields: null, refs: [], at }
  const refs: Ref[] = []
  const fields = body.entries.map((e) => {
    for (const { value: v, file } of link.inside(e.value, e.file)) {
      if (v.is !== "call" || v.callee.is !== "member") continue
      const to = v.callee.name === "id" && link.text(v.args[0], file)
      if (to) refs.push({ field: e.key, to: { name: to } })
    }
    return { name: e.key, type: clip(type(e.value, e.file, link)) }
  })
  return {
    name,
    fields,
    partial: !body.whole || made?.sure === false,
    refs,
    at,
  }
}

export const convex: Library = {
  name: "Convex",
  modules: /^convex\/server$/,
  database: () => "convex",
  calls: {
    declares: (o) => o.path.join() === "defineSchema",
    read: (call, file, link) => {
      const body = link.record(call.args[0], file)
      if (!body) return [{ unreadable: "the schema" }]
      return [
        ...body.entries.map((e) => table(e.key, e.value, e.line, e.file, link)),
        ...(body.whole
          ? []
          : [{ unreadable: "tables added with ... in the schema" }]),
      ]
    },
  },
}
