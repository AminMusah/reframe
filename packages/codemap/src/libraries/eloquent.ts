import type { Ledger } from "../ledger"
import type { Linker, Origin, Placed } from "../link"
import type { Call, Value } from "../syntax/value"
import { plural } from "../words"
import { byName, byNumber, type Library, type Ref } from "./library"

/** Laravel splits before every capital: `OAuth` is o_auth. */
const snake = (name: string) =>
  name.replace(/(.)(?=[A-Z])/g, "$1_").toLowerCase()

const last = (o: Origin) => o.path.at(-1) ?? ""
const SCHEMA = /^(Schema|Blueprint\(\))$/

const NO_COLUMN =
  /^(index|unique|primary|foreign|spatialIndex|fullText|dropIndex|dropUnique|dropPrimary|dropForeign|engine|charset|collation|comment|temporary|rawIndex|getTable|getColumns|after|drop\w*|rename\w*|when|unless|change)$/
/** Columns whose names are fixed. */
const FIXED: Partial<Record<string, [string, string][]>> = {
  id: [["id", "id"]],
  timestamps: [
    ["created_at", "timestamp"],
    ["updated_at", "timestamp"],
  ],
  softDeletes: [["deleted_at", "timestamp"]],
  rememberToken: [["remember_token", "string"]],
}
FIXED.timestampsTz = FIXED.nullableTimestamps = FIXED.timestamps
FIXED.softDeletesTz = FIXED.softDeletes

/** The calls of a chain, first one first, and the table they are about. */
function chain(
  call: Call
): { steps: { name: string; args: Value[] }[]; by: Call } | null {
  const steps: { name: string; args: Value[] }[] = []
  let v: Value = call
  while (v.is === "call" && v.callee.is === "member") {
    steps.unshift({ name: v.callee.name, args: v.args })
    v = v.callee.of
  }
  const means = v.is === "name" ? v.means : undefined
  const by = means?.is === "either" ? means.options[0] : means
  if (by?.is !== "call") return null
  // `$table->after("id", function ($table) { … })` is still the same table.
  const on = by.callee.is === "member" ? by.callee.of : null
  const around = on?.is === "name" && on.means ? chain(by) : null
  return { steps, by: around?.by ?? by }
}

function apply({ call, file, origin }: Placed, ledger: Ledger, link: Linker) {
  const text = (v: Value | undefined) => link.text(v, file)
  const method = last(origin)
  // `Schema::create`, `Schema::connection("logs")->create`
  const on = origin.path.slice(1, -1).every((x) => x === "connection()")
  if (origin.path.length > 1 && origin.path[0] === "Schema" && on) {
    const name = text(call.args[0])
    if (!name) {
      if (method === "create") ledger.lost.push({ file, line: call.line })
      return
    }
    if (method === "create") ledger.create(name, file, call.line)
    if (/^drop(IfExists)?$/.test(method)) ledger.drop(name)
    if (method === "rename") ledger.rename(name, text(call.args[1]) ?? name)
    return
  }
  const found = chain(call)
  const table = found && text(found.by.args[0])
  // The whole chain is read at its last call; its parts come along again.
  if (!found || !table) return
  const [first, ...more] = found.steps
  const list = first.args[0]
  const names = (list?.is === "list" ? list.items : first.args).flatMap((a) =>
    link.texts(a, file)
  )
  // `foreach (["a", "b"] as $name) $table->string($name)`
  const several = list ? link.texts(list, file) : []
  const given = several[0] ?? null
  if (/^drop(Column|ConstrainedForeignId|ForeignId)$/.test(first.name)) {
    names.forEach((n) => ledger.dropColumn(table, n))
  } else if (first.name === "renameColumn") {
    ledger.renameColumn(table, given ?? "", text(first.args[1]) ?? "")
  } else if (first.name === "dropMorphs") {
    for (const end of ["type", "id"])
      ledger.dropColumn(table, `${given}_${end}`)
  } else if (/^drop(Timestamps|SoftDeletes|RememberToken)/.test(first.name)) {
    const of = first.name[4].toLowerCase() + first.name.slice(5)
    FIXED[of]?.forEach(([n]) => ledger.dropColumn(table, n))
  } else if (
    /^(nullable|uuid|ulid)?[mM]orphs$|^(nullable)?(Uuid|Ulid)Morphs$/.test(
      first.name
    )
  ) {
    ledger.column(table, given && `${given}_type`, "string")
    ledger.column(table, given && `${given}_id`, "id")
  } else if (!given && Object.hasOwn(FIXED, first.name)) {
    FIXED[first.name]?.forEach(([n, type]) => ledger.column(table, n, type))
  } else if (/^foreign(Id|Uuid|Ulid)For$/.test(first.name)) {
    const to = link.classOf(first.args[0], file)
    if (to) {
      const name = text(first.args[1]) ?? `${snake(to.shape.name)}_id`
      ledger.column(table, name, "foreignId", plural(snake(to.shape.name)))
    }
  } else if (list && !NO_COLUMN.test(first.name)) {
    for (const name of several.length ? several : [null])
      ledger.column(table, name, first.name)
  }
  for (const m of more) {
    if (!given) continue
    if (m.name === "constrained") {
      const to = text(m.args[0]) ?? plural(given.replace(/_id$/, ""))
      ledger.ref(table, given, to)
    }
    if (m.name === "on") ledger.ref(table, given, text(m.args[0]) ?? "")
  }
}

export const eloquent: Library = {
  name: "Eloquent",
  modules: /^(Illuminate\\.*|\\)$/,
  database: () => "sql",
  configured: true,
  history: {
    files: (all) => {
      const php = (f: string) =>
        f.endsWith(".php") && /(^|\/)migrations\//i.test(f)
      // `schema:dump` writes down where the older migrations led.
      const dumps = all.filter((f) =>
        /(^|\/)database\/schema\/.*\.(sql|dump)$/.test(f)
      )
      const own = byNumber(all.filter(php))
      return own.length ? [...dumps, ...own] : []
    },
    apply: (at, ledger, link) => {
      if (
        SCHEMA.test(at.origin.path[0] ?? "") ||
        /^Schema/.test(at.origin.path[0] ?? "")
      ) {
        apply(at, ledger, link)
      }
    },
  },
  classes: {
    declares: (o) =>
      /^Illuminate\\(Database\\Eloquent|Foundation\\Auth)$/.test(o.module) &&
      /^(Model|User|Pivot)$/.test(last(o)),
    read: (shape, file, link) => {
      const { members } = link.members(shape, file)
      const named = members.find((m) => m.name === "table")
      // `#[Table("orders")]`
      const mark = link
        .marks(shape.marks, file)
        .find((m) => last(m.origin) === "Table")
      const name =
        link.text(named?.value ?? undefined, named?.file ?? file) ??
        link.text(
          mark?.call
            ? (byName(mark.call.args, "name") ?? mark.call.args[0])
            : undefined,
          mark?.file ?? file
        )
      const refs = members.flatMap((m): Ref[] => {
        const call = m.value?.is === "function" ? m.value.gives : null
        for (
          let v: Value | null = call;
          v?.is === "call" && v.callee.is === "member";
          v = v.callee.of
        ) {
          if (v.callee.name !== "belongsTo") continue
          const to = link.classOf(v.args[0], m.file)
          const key = link.text(v.args[1], m.file) ?? `${snake(m.name)}_id`
          return to ? [{ field: key, to: { made: to.shape } }] : []
        }
        return []
      })
      return [
        {
          name: name ?? plural(snake(shape.name)),
          fields: null,
          refs,
          elsewhere: true,
        },
      ]
    },
  },
}
