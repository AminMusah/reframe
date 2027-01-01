import type { Linker, Origin } from "../link"
import { showType, type Shape, type Type, type Value } from "../syntax/value"
import {
  sqlEngine,
  type Engine,
  type Library,
  type Ref,
  type TableClaim,
} from "./library"

const last = (o: Origin) => o.path.at(-1) ?? ""
const USES: Record<string, Engine> = {
  UseNpgsql: "postgres",
  UseSqlServer: "mssql",
  UseAzureSql: "mssql",
  UseSqlite: "sqlite",
  UseMySql: "mysql",
  UseMySQL: "mysql",
  UseMongoDB: "mongodb",
}
const isContext = (o: Origin) =>
  /^(Identity(User)?)?DbContext(\(\))?$/.test(last(o))
/** What ASP.NET's own user class brings along. */
const USER =
  "Id UserName NormalizedUserName Email NormalizedEmail EmailConfirmed PasswordHash SecurityStamp ConcurrencyStamp PhoneNumber PhoneNumberConfirmed TwoFactorEnabled LockoutEnd LockoutEnabled AccessFailedCount"
const MANY = /^(\[\]|I?(List|Collection|Set|Enumerable|ReadOnly\w+)|HashSet)$/

type Found = { shape: Shape; file: string }

type Column = { name: string; type: string }

/** What `OnModelCreating` and the like say about one class. */
function configured(link: Linker) {
  const tables = new Map<Shape, { name: string; schema: string | null }>()
  /** Columns that are only named here: of private fields, or of a part. */
  const columns = new Map<Shape, Map<string, Column>>()
  const ignored = new Set<Shape>()
  /** Parts that are written out separately, and what they are a part of. */
  const owners = new Map<Shape, Shape>()
  const named: Found[] = []
  for (const { call, file, origin } of link.callsTo(efcore.modules)) {
    const method = last(origin)
    // `builder.Entity<Order>()`, or a builder that was made for an Order.
    let part: Found | null = null
    let inPart = false
    const about = (v: Value): Found | null => {
      for (
        let x = v;
        x.is === "call" || x.is === "member" || x.is === "name";
      ) {
        const by = x.is === "call" && x.callee.is === "member" && x.callee.name
        if (by && /^(Owns|Complex)/.test(by)) {
          inPart = true
          const type = x.is === "call" && x.types?.[0]
          part ??= type ? link.classOf(type, file) : null
        }
        // `Property<UserId>("_user")`: its type, not what this is about.
        const inside = by && /^(Property|Owns|Complex|Has|With)/.test(by)
        if (x.is === "call" && x.types?.[0] && !inside) {
          const found = link.classOf(x.types[0], file)
          if (found) return found
        }
        if (x.is === "call") x = x.callee
        else if (x.is === "member") x = x.of
        else if (x.means?.is === "either") x = x.means.options[0]
        else if (x.means) x = x.means
        else return null
      }
      return null
    }
    const whole = about(call)
    if (!whole) continue
    const on: Found = part ?? whole
    if (part && part !== whole) owners.set(on.shape, whole.shape)
    if (method === "Entity()" || method === "Entity") named.push(on)
    if (method === "ToTable") {
      const name = link.text(call.args[0], file)
      const schema = link.text(call.args[1], file)
      if (name) tables.set(on.shape, { name, schema })
      // A part with a table of its own is as good as any other.
      if (name && part) named.push(on)
    }
    const of = call.callee.is === "member" ? call.callee.of : null
    const property = method === "HasColumnName" ? of : call
    if (
      property?.is === "call" &&
      property.callee.is === "member" &&
      property.callee.name === "Property"
    ) {
      const own = link.text(property.args[0], file)
      const named = method === "HasColumnName" && link.text(call.args[0], file)
      // What a lambda points at is a field of the class, and already there.
      if (own || (inPart && named)) {
        const all = columns.get(on.shape) ?? new Map<string, Column>()
        const type = property.types?.[0]
        const key = own ?? (named as string)
        // The chain is seen twice: with its new name, and up to `Property`.
        if (named || !all.has(key)) {
          const name = named || key
          all.set(key, { name, type: type ? link.word(type, file) : "" })
        }
        columns.set(on.shape, all)
      }
    }
    if (/^(Ignore|Owned|ComplexType)$/.test(method)) ignored.add(on.shape)
  }
  for (const [part, whole] of owners) {
    if (tables.has(part)) continue
    const all = columns.get(whole) ?? new Map<string, Column>()
    columns.get(part)?.forEach((c, key) => all.set(key, c))
    columns.set(whole, all)
  }
  return { tables, columns, ignored, named }
}

/** With its schema when another schema has a table of the same name. */
function unique(
  shape: Shape,
  tables: ReadonlyMap<Shape, { name: string; schema: string | null }>
): string | undefined {
  const own = tables.get(shape)
  const same = [...tables.values()].filter((t) => t.name === own?.name)
  const several = new Set(same.map((t) => t.schema)).size > 1
  return several && own?.schema ? `${own.schema}.${own.name}` : own?.name
}

export const efcore: Library = {
  name: "Entity Framework",
  modules:
    /^(Microsoft\.EntityFrameworkCore|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore|System\.Data\.Entity|System\.ComponentModel\.DataAnnotations)(\.|$)/,
  database: () => "sql",
  configured: true,
  handed: (method) =>
    Object.hasOwn(USES, method)
      ? { module: "Microsoft.EntityFrameworkCore", path: [method] }
      : null,
  connects: (_, o) => {
    const word = last(o)
    return Object.hasOwn(USES, word) ? USES[word] : sqlEngine(null)
  },
  classes: {
    declares: isContext,
    read: (context, file, link, by) => {
      // `[DbContext(typeof(Shop))]` is written on a migration.
      if (!link.marks(context.bases, file).some((m) => isContext(m.origin))) {
        return []
      }
      const { tables, columns, ignored, named } = link.about(
        "efcore",
        configured
      )
      const sets = new Map<Shape, Found & { name: string }>()
      const add = (found: Found | null, name?: string) => {
        if (!found || found.shape.kind || ignored.has(found.shape)) return
        if (sets.has(found.shape)) return
        sets.set(found.shape, { ...found, name: name ?? found.shape.name })
      }
      const { members } = link.members(context, file)
      const lost: string[] = []
      for (const m of members) {
        if (!/^I?DbSet$/.test(m.type?.name ?? "")) continue
        const found = link.classOfType(m.type, m.file)
        if (found) add(found, m.name)
        else lost.push(m.name)
      }
      named.forEach((n) => add(n))
      const user =
        /^Identity/.test(last(by.origin)) && by.call?.types?.[0]
          ? link.classOf(by.call.types[0], file)
          : null
      if (user) sets.set(user.shape, { ...user, name: "AspNetUsers" })

      const claims: TableClaim[] = []
      // A Map hands out what is added while it is being walked: what an
      // entity holds a list of is an entity too.
      for (const { shape, file: at, name } of sets.values()) {
        const { members, whole } = link.members(shape, at)
        const refs: Ref[] = []
        const fields = members.flatMap((m) => {
          if (m.fixed) return []
          const marks = link.marks(m.marks, m.file).map((x) => last(x.origin))
          if (marks.some((x) => /^NotMapped/.test(x))) return []
          const many = MANY.test(m.type?.name ?? "")
          const to = link.classOfType(m.type, m.file)
          if (to && !to.shape.kind) {
            const hasKey = link
              .members(to.shape, to.file)
              .members.some(
                (x) => /^Id$/i.test(x.name) || x.name === `${to.shape.name}Id`
              )
            if (hasKey) add(to)
            if (sets.has(to.shape)) {
              if (!many) refs.push({ field: m.name, to: { made: to.shape } })
              return []
            }
          }
          return [{ name: m.name, type: showType(m.type as Type) }]
        })
        columns.get(shape)?.forEach(({ name, type }) => {
          if (!fields.some((f) => f.name === name)) fields.push({ name, type })
        })
        const table = link
          .marks(shape.marks, at)
          .find((x) => /^Table(Attribute)?$/.test(last(x.origin)))
        claims.push({
          name:
            unique(shape, tables) ??
            link.text(table?.call?.args[0], table?.file ?? at) ??
            name,
          fields:
            shape === user?.shape
              ? [
                  ...USER.split(" ").map((name) => ({ name, type: "" })),
                  ...fields,
                ]
              : fields.length
                ? fields
                : null,
          partial: !whole,
          refs,
          of: shape,
          via: members.length ? name : undefined,
          at: { file: at, line: shape.line },
        })
      }
      return [
        ...claims,
        ...lost.map((name) => ({ unreadable: `the set ${name}` })),
      ]
    },
  },
}
