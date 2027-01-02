import type { Value } from "../syntax/value"
import type { Linker, Origin } from "../link"
import { sqlEngine, type Library, type Ref } from "./library"

/** `t.uuid("id").notNull()` is a uuid. */
function column(value: Value, file: string, link: Linker): string {
  let word = ""
  for (let v = link.meant(value, file).value; ;) {
    if (v.is === "call") {
      word =
        v.callee.is === "member"
          ? v.callee.name
          : v.callee.is === "name"
            ? v.callee.name
            : word
      v = v.callee
    } else if (v.is === "member") v = v.of
    else return word
  }
}

// The same names for every engine: `pgTable`, `cockroachTable`, …
const TABLE = /^[a-z]+Table$/
const CREATOR = /^[a-z]+TableCreator\(\)$/
const SCHEMA = /^[a-z]+Schema\(\)$/

const isTable = ({ path: [first = "", second, ...rest] }: Origin) =>
  !rest.length &&
  (second === undefined
    ? TABLE.test(first) || CREATOR.test(first)
    : (second === "table" && SCHEMA.test(first)) ||
      (second === "withRLS" && TABLE.test(first)))

/** `(t) => [foreignKey({ columns: [t.a], foreignColumns: [users.id] })]` */
function foreignKeys(
  extra: Value | undefined,
  file: string,
  link: Linker
): Ref[] {
  const given = extra?.is === "function" ? extra.gives : extra
  return (given ? link.inside(given, file) : []).flatMap(({ value, file }) => {
    if (value.is !== "call") return []
    if (link.origin(value.callee, file)?.path.join() !== "foreignKey") return []
    const list = (key: string) => {
      const all = link.record(value.args[0], file)?.entries
      const v = all?.find((e) => e.key === key)?.value
      return v?.is === "list" ? v.items : []
    }
    const [to] = list("foreignColumns")
    const table = to?.is === "member" && link.madeBy(to.of, file, isTable)
    if (!table) return []
    return list("columns").flatMap((c) =>
      c.is === "member" ? [{ field: c.name, to: { made: table.call } }] : []
    )
  })
}

export const drizzle: Library = {
  name: "Drizzle",
  modules: /^drizzle-orm\/[a-z]+-core$/,
  database: (o) => sqlEngine(/\/([a-z]+)-core$/.exec(o.module)?.[1]) ?? "sql",
  calls: {
    declares: isTable,
    read: (call, file, link) => {
      const name = link.text(call.args[0], file)
      if (!name) return [{ unreadable: "a table whose name is worked out" }]
      const body = link.record(call.args[1], file)
      if (!body) return [{ name, fields: null, refs: [] }]
      const refs: Ref[] = []
      const fields = body.entries.map((e) => {
        for (const { value: v, file } of link.inside(e.value, e.file)) {
          if (v.is !== "call" || v.callee.is !== "member") continue
          if (v.callee.name !== "references") continue
          // `.references(() => users.id)`
          const to = v.args[0]?.is === "function" ? v.args[0].gives : null
          if (to?.is !== "member") continue
          const table = link.madeBy(to.of, file, isTable)
          if (table) refs.push({ field: e.key, to: { made: table.call } })
        }
        return { name: e.key, type: column(e.value, e.file, link) }
      })
      refs.push(...foreignKeys(call.args[2], file, link))
      return [{ name, fields, partial: !body.whole, refs }]
    },
  },
}
