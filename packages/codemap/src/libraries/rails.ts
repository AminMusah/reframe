import type { Ledger } from "../ledger"
import type { Linker, Placed } from "../link"
import type { Value } from "../syntax/value"
import { plural, snake } from "../words"
import { byName, byNumber, type Library, type Ref } from "./library"

const isNo = (v: Value | undefined) => v?.is === "literal" && v.text === "false"

const NO_COLUMN =
  /^(index|check_constraint|foreign_key|unique_constraint|exclusion_constraint|change|change_default|change_null|remove_index|remove_check_constraint)$/

function onTable(
  table: string,
  { call, file }: Placed,
  method: string,
  ledger: Ledger,
  link: Linker
) {
  const names = call.args.filter((a) => a.is !== "record")
  const texts = names.flatMap((a) => link.texts(a, file))
  const lost = !texts.length && names.length > 0
  const type = (t: string) => t.replace(/_/g, " ")
  if (method === "timestamps") {
    for (const c of ["created_at", "updated_at"])
      ledger.column(table, c, "datetime")
  } else if (/^(references|belongs_to)$/.test(method)) {
    for (const name of texts)
      reference(table, name, call.args, file, ledger, link)
  } else if (method === "column") {
    ledger.column(table, texts[0] ?? null, type(texts[1] ?? ""))
  } else if (method === "remove")
    texts.forEach((c) => ledger.dropColumn(table, c))
  else if (method === "rename") ledger.renameColumn(table, texts[0], texts[1])
  else if (!NO_COLUMN.test(method)) {
    texts.forEach((c) => ledger.column(table, c, type(method)))
    if (lost) ledger.column(table, null, "")
  }
}

function reference(
  table: string,
  name: string,
  args: Value[],
  file: string,
  ledger: Ledger,
  link: Linker
) {
  ledger.column(table, `${name}_id`, "bigint")
  const mixed = byName(args, "polymorphic")
  if (mixed && !isNo(mixed))
    return ledger.column(table, `${name}_type`, "string")
  const key = byName(args, "foreign_key")
  const to =
    key?.is === "record" && key.entries.find((e) => e.key === "to_table")?.value
  ledger.ref(table, `${name}_id`, (to && link.text(to, file)) || plural(name))
}

/** One line of a migration, in the order they are written. */
function apply(at: Placed, ledger: Ledger, link: Linker) {
  const { call, file, origin } = at
  const path = origin.path
  const method = path.at(-1) ?? ""
  const text = (i: number) => link.text(call.args[i], file) ?? ""
  // What an older migration did is taken back.
  if (call.by === "revert") {
    if (method === "create_table") ledger.drop(text(0))
    return
  }
  const inside = /^(create|change)_(join_)?table\(\)$/.exec(path.at(-2) ?? "")
  if (inside) {
    const table = outer(call, link, file)
    if (table) onTable(table, at, method, ledger, link)
    return
  }
  const t = text(0)
  switch (method) {
    case "create_table": {
      if (!t) {
        ledger.lost.push({ file, line: call.line })
        return
      }
      ledger.create(t, file, call.line)
      if (!isNo(byName(call.args, "id"))) ledger.column(t, "id", "bigint")
      return
    }
    case "create_join_table": {
      const named = link.text(byName(call.args, "table_name"), file)
      const table = named ?? [t, text(1)].sort().join("_")
      ledger.create(table, file, call.line)
      for (const x of [t, text(1)]) {
        const one = x.replace(/ies$/, "y").replace(/s$/, "")
        ledger.column(table, `${one}_id`, "bigint", x)
      }
      return
    }
    case "drop_table":
      return ledger.drop(t)
    case "rename_table":
      return ledger.rename(t, text(1))
    case "add_column":
      return ledger.column(t, text(1), text(2))
    case "remove_column":
    case "remove_columns":
      return call.args
        .slice(1)
        .forEach((_, i) => ledger.dropColumn(t, text(i + 1)))
    case "rename_column":
      return ledger.renameColumn(t, text(1), text(2))
    case "change_column":
      return ledger.retype(t, text(1), text(2))
    case "add_timestamps":
      return onTable(t, at, "timestamps", ledger, link)
    case "add_reference":
    case "add_belongs_to":
      return reference(t, text(1), call.args, file, ledger, link)
    case "remove_reference":
    case "remove_belongs_to":
      return ledger.dropColumn(t, `${text(1)}_id`)
    case "add_foreign_key": {
      const to = text(1)
      const one = to.replace(/ies$/, "y").replace(/s$/, "")
      const column = link.text(byName(call.args, "column"), file) ?? `${one}_id`
      return ledger.ref(t, column, to)
    }
  }
}

/** The table a line inside `create_table "x" do |t|` is about. */
function outer(
  call: Placed["call"],
  link: Linker,
  file: string
): string | null {
  const on = call.callee.is === "member" ? call.callee.of : null
  const means = on?.is === "name" ? on.means : null
  const by = means?.is === "either" ? means.options[0] : means
  if (by?.is !== "call") return null
  return link.text(by.args[0], file)
}

export const rails: Library = {
  name: "Active Record",
  modules: /^(self|ActiveRecord(::.*)?|ApplicationRecord)$/,
  database: () => "sql",
  configured: true,
  history: {
    files: (all) => {
      const now = all.filter((f) => /(^|\/)db\/(\w+_)?schema\.rb$/.test(f))
      if (now.length) return now
      const sql = all.filter((f) => /(^|\/)db\/(\w+_)?structure\.sql$/.test(f))
      if (sql.length) return sql
      return byNumber(
        all.filter((f) => /(^|\/)db\/(\w+_)?migrate\/.*\.rb$/.test(f))
      )
    },
    apply,
  },
  classes: {
    declares: (o) =>
      /^(ActiveRecord::Base|ApplicationRecord)$/.test(o.module) &&
      !o.path.length,
    read: (shape, file, link) => {
      const own = (key: string) =>
        shape.members.find((m) => m.name === key)?.value ?? undefined
      const abstract = own("abstract_class")
      const primary = link
        .marks(shape.marks, file)
        .some((m) => m.origin.path[0] === "primary_abstract_class")
      if (primary || (abstract?.is === "literal" && abstract.text === "true")) {
        return []
      }
      // A model below another model is kept in its table.
      const parent = link
        .parents(shape, file)
        .filter((p) => !/^ApplicationRecord$/.test(p.shape.name))
        .at(-1)
      const top = parent?.shape ?? shape
      const refs = link.marks(shape.marks, file).flatMap((m): Ref[] => {
        if (m.origin.path[0] !== "belongs_to" || !m.call) return []
        const name = link.text(m.call.args[0], m.file)
        if (!name || byName(m.call.args, "polymorphic")) return []
        const to = link.text(byName(m.call.args, "class_name"), m.file)
        const key = link.text(byName(m.call.args, "foreign_key"), m.file)
        const camel = name.replace(/(^|_)([a-z])/g, (_, __, c) =>
          c.toUpperCase()
        )
        const target = { class: (to ?? camel).split("::").at(-1)! }
        return [{ field: key ?? `${name}_id`, to: target }]
      })
      const at = parent?.file ?? file
      const said = (name: string) =>
        top.members.find((m) => m.name === name)?.value ?? undefined
      const given = said("table_name")
      // `"#{table_name_prefix}users"`: nothing, unless the class says so.
      const around = (v: Value) => {
        const name = v.is === "name" && /^table_name_(pre|suf)fix$/.exec(v.name)
        return name
          ? { is: "text" as const, text: link.text(said(name[0]), at) ?? "" }
          : v
      }
      const named = link.text(
        given?.is === "joined"
          ? { ...given, parts: given.parts.map(around) }
          : given,
        at
      )
      return [
        {
          name: named ?? plural(snake(top.name)),
          fields: null,
          refs,
          elsewhere: true,
        },
      ]
    },
  },
}
