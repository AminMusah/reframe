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

/** What `OnModelCreating` and the like say about one class. */
function configured(link: Linker) {
  const tables = new Map<Shape, string>()
  const ignored = new Set<Shape>()
  const named: Found[] = []
  for (const { call, file, origin } of link.callsTo(efcore.modules)) {
    const method = last(origin)
    // `builder.Entity<Order>()`, or a builder that was made for an Order.
    const about = (v: Value): Found | null => {
      for (
        let x = v;
        x.is === "call" || x.is === "member" || x.is === "name";
      ) {
        if (x.is === "call" && x.types?.[0]) {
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
    const on = about(call)
    if (!on) continue
    if (method === "Entity()" || method === "Entity") named.push(on)
    if (method === "ToTable") {
      const name = link.text(call.args[0], file)
      if (name) tables.set(on.shape, name)
    }
    if (/^(Ignore|Owned|ComplexType)$/.test(method)) ignored.add(on.shape)
  }
  return { tables, ignored, named }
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
      const { tables, ignored, named } = link.about("efcore", configured)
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
        const table = link
          .marks(shape.marks, at)
          .find((x) => /^Table(Attribute)?$/.test(last(x.origin)))
        claims.push({
          name:
            tables.get(shape) ??
            link.text(table?.call?.args[0], table?.file ?? at) ??
            name,
          fields:
            shape === user?.shape
              ? [
                  ...USER.split(" ").map((name) => ({ name, type: "" })),
                  ...fields,
                ]
              : fields,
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
