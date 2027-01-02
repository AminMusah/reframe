import type { Value } from "../syntax/value"
import { within } from "../syntax/value"
import type { Origin } from "../link"
import { sqlEngine, type Library, type Ref } from "./library"

/** `t.uuid("id").notNull()` is a uuid. */
function column(value: Value): string {
  let word = ""
  for (let v: Value = value; v.is === "call" || v.is === "member";) {
    if (v.is === "call") {
      word =
        v.callee.is === "member"
          ? v.callee.name
          : v.callee.is === "name"
            ? v.callee.name
            : word
      v = v.callee
    } else v = v.of
  }
  return word
}

const TABLE = /^(pg|mysql|sqlite|singlestore|mssql)Table$/
const CREATOR = /^(pg|mysql|sqlite|singlestore|mssql)TableCreator\(\)$/
const SCHEMA = /^(pg|mysql|singlestore|mssql)Schema\(\)$/

const isTable = ({ path: [first = "", second, ...rest] }: Origin) =>
  !rest.length &&
  (second === undefined
    ? TABLE.test(first) || CREATOR.test(first)
    : second === "table" && SCHEMA.test(first))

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
        for (const v of within(e.value)) {
          if (v.is !== "call" || v.callee.is !== "member") continue
          if (v.callee.name !== "references") continue
          // `.references(() => users.id)`
          const to = v.args[0]?.is === "function" ? v.args[0].gives : null
          if (to?.is !== "member") continue
          const table = link.madeBy(to.of, e.file, isTable)
          if (table) refs.push({ field: e.key, to: { made: table.call } })
        }
        return { name: e.key, type: column(e.value) }
      })
      return [{ name, fields, partial: !body.whole, refs }]
    },
  },
}
