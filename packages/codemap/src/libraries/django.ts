import type { Linker } from "../link"
import type { Member, Shape, Value } from "../syntax/value"
import { sqlEngine, type Library, type Ref } from "./library"

/** What Django's own user classes bring along. */
const BUILT_IN: Partial<Record<string, string[]>> = {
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

function meta(members: Member[]) {
  const own = members.find((m) => m.name === "Meta")?.value
  const inner = own?.is === "class" ? own.shape.members : []
  return (key: string) => inner.find((m) => m.name === key)?.value ?? undefined
}
const yes = (v: Value | undefined) => v?.is === "literal" && v.text === "true"

/** `shop/orders/models.py` belongs to the app "orders". */
const appOf = (file: string) =>
  file
    .replace(/\/models(\/.*|\.py)$/, "")
    .split("/")
    .at(-1) ?? ""

export function djangoTable(shape: Shape, file: string, link: Linker): string {
  const get = meta(shape.members)
  const app = link.text(get("app_label"), file) ?? appOf(file)
  return (
    link.text(get("db_table"), file) ?? `${app}_${shape.name.toLowerCase()}`
  )
}

export const django: Library = {
  name: "Django",
  modules: /^django(\.|$)/,
  database: () => "sql",
  settings: (name, value, file, link) => {
    if (name !== "DATABASES") return null
    const one = link
      .record(value, file)
      ?.entries.find((e) => e.key === "default")
    const engine =
      one &&
      link.record(one.value, one.file)?.entries.find((e) => e.key === "ENGINE")
    const word = engine && link.text(engine.value, engine.file)
    return sqlEngine(word?.split(".").at(-1)) ?? "unknown"
  },
  classes: {
    declares: (o) =>
      /^(Model|AbstractUser|AbstractBaseUser|MPTTModel)$/.test(
        o.path.at(-1) ?? ""
      ),
    read: (shape, file, link) => {
      const get = meta(shape.members)
      // A proxy is another view of a table that is already there.
      if (yes(get("abstract")) || yes(get("proxy"))) return []
      const { members, whole } = link.members(shape, file)
      const refs: Ref[] = []
      const given = link
        .marks(shape.bases, file)
        .map(({ origin: o }) => BUILT_IN[o.path.at(-1) ?? ""])
        .filter((names) => names !== undefined)
        .flat()
      const fields = members.flatMap((m) => {
        if (!m.value) return []
        const made = link
          .marks([m.value], m.file)
          .find((x) =>
            /(Field|ForeignKey|FileField)$/.test(x.origin.path.at(-1) ?? "")
          )
        if (!made?.call) return []
        const type = made.origin.path.at(-1)!
        if (/^(ForeignKey|OneToOneField|ManyToManyField)$/.test(type)) {
          const to = made.call.args[0]
          const named = link.text(to, m.file)?.split(".").at(-1)
          const found = named === undefined && link.classOf(to, m.file)
          if (named === "self" || (found && found.shape === shape)) {
            refs.push({ field: m.name, to: { made: shape } })
          } else if (named) refs.push({ field: m.name, to: { class: named } })
          else if (found)
            refs.push({ field: m.name, to: { made: found.shape } })
          // Kept in a table of its own, not in this one.
          if (type === "ManyToManyField") return []
        }
        return [{ name: m.name, type: type.replace(/(?<=.)Field$/, "") }]
      })
      const inherited = given
        .filter((name) => !fields.some((f) => f.name === name))
        .map((name) => ({ name, type: "" }))
      return [
        {
          name: djangoTable(shape, file, link),
          fields: [...inherited, ...fields],
          partial: !whole,
          refs,
        },
      ]
    },
  },
}
