import { posix } from "node:path"

import type { Linker } from "../link"
import type { Member, Shape, Value } from "../syntax/value"
import {
  byName,
  sqlEngine,
  type Library,
  type Ref,
  type TableClaim,
  type Unreadable,
} from "./library"

/** What base classes that are not in the project bring along. */
const BUILT_IN: Partial<Record<string, string[]>> = {
  TimeStampedModel: ["created", "modified"],
  SoftDeleteModel: ["deleted_at", "restored_at", "transaction_id"],
  AbstractBaseUser: ["password", "last_login"],
  PermissionsMixin: ["is_superuser"],
  AbstractUser: [
    "password",
    "last_login",
    "is_superuser",
    "username",
    "first_name",
    "last_name",
    "email",
    "is_staff",
    "is_active",
    "date_joined",
  ],
}

/** What django-simple-history adds to a copy of the table. */
const HISTORY = [
  "history_id",
  "history_date",
  "history_change_reason",
  "history_type",
  "history_user",
]

function meta(members: Member[]) {
  const own = members.find((m) => m.name === "Meta")?.value
  const inner = own?.is === "class" ? own.shape.members : []
  return (key: string) => inner.find((m) => m.name === key)?.value ?? undefined
}
const yes = (v: Value | undefined) => v?.is === "literal" && v.text === "true"

/** Folders of apps, and the names that `apps.py` gives them. */
const apps = (link: Linker) =>
  link.about("django apps", () => {
    const found = new Map<string, string>()
    for (const { shape, file } of link.classes()) {
      const isApp = link
        .marks(shape.bases, file)
        .some((m) => m.origin.path.at(-1) === "AppConfig")
      if (!isApp) continue
      const text = (key: string) =>
        link.text(
          shape.members.find((m) => m.name === key)?.value ?? undefined,
          file
        )
      const dir = posix.dirname(file)
      const name = text("label") ?? text("name")?.split(".").at(-1)
      found.set(dir, name ?? posix.basename(dir))
    }
    return found
  })

/** `shop/orders/models.py` belongs to the app "orders". */
function appOf(file: string, link: Linker): string {
  for (let d = posix.dirname(file); d !== "."; d = posix.dirname(d)) {
    const app = apps(link).get(d)
    if (app) return app
  }
  return posix.basename(posix.dirname(file.replace(/\/models\/.*$/, "/models")))
}
const labelOf = (shape: Shape, file: string, link: Linker) =>
  link.text(meta(shape.members)("app_label"), file) ?? appOf(file, link)

/** null: it has a name of its own, and that is worked out. */
function djangoTable(shape: Shape, file: string, link: Linker) {
  const own = meta(shape.members)("db_table")
  return own
    ? link.text(own, file)
    : `${labelOf(shape, file, link)}_${shape.name.toLowerCase()}`
}

/** `"Order"`, `"shop.Order"`, `Order` or `settings.AUTH_USER_MODEL`. */
function modelOf(
  value: Value | undefined,
  shape: Shape,
  file: string,
  link: Linker
): Shape | null {
  if (!value) return null
  const o = link.origin(value, file)
  const user = /^(AUTH_USER_MODEL|get_user_model\(\))$/.test(
    o?.path.at(-1) ?? ""
  )
  const setting = user
    ? link
        .files()
        .map((f) => link.text(link.valueIn(f, "AUTH_USER_MODEL"), f))
        .filter((x) => x !== null)
    : []
  const name = user ? setting[0] : link.text(value, file)
  if (!name) return link.classOf(value, file)?.shape ?? null
  if (name === "self") return shape
  const [model, app = labelOf(shape, file, link)] = name.split(".").reverse()
  const same = link.classes().filter((c) => c.shape.name === model)
  return same.find((c) => labelOf(c.shape, c.file, link) === app)?.shape ?? null
}

export const django: Library = {
  name: "Django",
  modules: /^django(\.|$)/,
  beyond:
    /^(model_utils|django_extensions|mptt|treebeard|polymorphic|wagtail|parler|modelcluster|simple_history|oscar|taggit|ordered_model|solo|django_softdelete|softdelete|safedelete)(\.|$)/,
  database: () => "sql",
  settings: (name, value, file, link) => {
    if (name !== "DATABASES") return []
    // One per `if`: which it is depends on where the program runs.
    return link.values(value, file).map((v) => {
      const one = link
        .record(v.value, v.file)
        ?.entries.find((e) => e.key === "default")
      const engine =
        one &&
        link
          .record(one.value, one.file)
          ?.entries.find((e) => e.key === "ENGINE")
      const word = engine && link.text(engine.value, engine.file)
      return sqlEngine(word?.split(".").at(-1)) ?? "unknown"
    })
  },
  classes: {
    declares: (o) =>
      /(Model|^AbstractUser|^AbstractBaseUser|^Page|^(MP|NS|AL)_Node)$/.test(
        o.path.at(-1) ?? ""
      ) && !/(^|\.)forms(\.|$)/.test([o.module, ...o.path].join(".")),
    column: (o) =>
      /(Field|ForeignKey)$/.test(o.path.at(-1) ?? "") &&
      /^django\.(contrib\.\w+\.)?db(\.|$)/.test(
        [o.module, ...o.path].join(".")
      ),
    read: (shape, file, link): (TableClaim | Unreadable)[] => {
      const get = meta(shape.members)
      // A proxy is another view of a table that is already there.
      if (yes(get("abstract")) || yes(get("proxy"))) return []
      // A parent with a table of its own keeps its fields there.
      const above = link.parents(shape, file).find((p) => {
        const is = meta(p.shape.members)
        return !yes(is("abstract")) && link.marks(p.shape.bases, p.file).length
      })
      const { members, whole } = above
        ? link.membersSince(shape, file, above)
        : link.members(shape, file)
      let all = whole
      const refs: Ref[] = []
      const given = link
        .marks(above ? [] : shape.bases, file)
        .map(({ origin: o }) => BUILT_IN[o.path.at(-1) ?? ""])
        .filter((names) => names !== undefined)
        .flat()
      const fields = members.flatMap((m) => {
        if (!m.value) return []
        const marks = link.marks([m.value], m.file)
        const made = marks.find((x) =>
          /(Field|ForeignKey)$/.test(x.origin.path.at(-1) ?? "")
        )
        if (!made?.call) {
          // `Secret()` of some package: it may well be a field.
          all &&= !marks.some(
            (x) =>
              x.call &&
              !/^(django|functools|typing|logging|re|datetime)(\.|$)/.test(
                x.origin.module
              ) &&
              !/(Manager|QuerySet|Tracker|Descriptor|Property|Signal|Records|Panel|Index)(\(\))?$|^[a-z]/.test(
                x.origin.path.at(-1) ?? "a"
              )
          )
          return []
        }
        const type = made.origin.path.at(-1)!
        // It points at any table, through two other fields.
        if (type === "GenericForeignKey") return []
        if (/^(ForeignKey|OneToOneField|ManyToManyField)$/.test(type)) {
          const args = made.call.args
          const to = byName(args, "to") ?? args.find((x) => x.is !== "record")
          const found = modelOf(to, shape, made.file, link)
          if (found) refs.push({ field: m.name, to: { made: found } })
          // Kept in a table of its own, not in this one.
          if (type === "ManyToManyField") return []
        }
        return [{ name: m.name, type: type.replace(/(?<=.)Field$/, "") }]
      })
      const inherited = given
        .filter((name) => !fields.some((f) => f.name === name))
        .map((name) => ({ name, type: "" }))
      if (above) {
        const field = `${above.shape.name.toLowerCase()}_ptr`
        inherited.push({ name: field, type: "OneToOne" })
        refs.push({ field, to: { made: above.shape } })
      }
      const name = djangoTable(shape, file, link)
      if (!name) {
        return [{ unreadable: `the name of the table of ${shape.name}` }]
      }
      const own: TableClaim = {
        name,
        fields: [...inherited, ...fields],
        partial: !all,
        refs,
      }
      const history = members
        .flatMap((m) => (m.value ? link.marks([m.value], m.file) : []))
        .find(
          (x) =>
            /^simple_history(\.|$)/.test(x.origin.module) &&
            /^HistoricalRecords/.test(x.origin.path.at(-1) ?? "")
        )
      if (!history) return [own]
      // Every version of a row is kept in a second table.
      const called = history.call && byName(history.call.args, "table_name")
      const second = called
        ? link.text(called, history.file)
        : `${labelOf(shape, file, link)}_historical${shape.name.toLowerCase()}`
      if (!second)
        return [own, { unreadable: `the history table of ${shape.name}` }]
      const added = HISTORY.map((name) => ({ name, type: "" }))
      return [
        own,
        {
          name: second,
          joins: true,
          fields: own.fields && [...own.fields, ...added],
          partial: own.partial,
          refs: own.refs,
          at: { file: history.file, line: history.call?.line ?? shape.line },
        },
      ]
    },
  },
}
