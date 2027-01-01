import type { Linker, Mark, Origin } from "../link"
import {
  showType,
  type Call,
  type Member,
  type Shape,
  type Type,
  type Value,
} from "../syntax/value"
import type { Field } from "../types"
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
  /^((ApiAuthorization|Identity(User)?)?DbContext|IdentityUserContext)(\(\))?$/.test(
    last(o)
  )
/** What ASP.NET's own classes for people who sign in bring along. */
const IDENTITY: [cls: string, table: string, fields: string][] = [
  [
    "IdentityUser",
    "AspNetUsers",
    "Id UserName NormalizedUserName Email NormalizedEmail EmailConfirmed PasswordHash SecurityStamp ConcurrencyStamp PhoneNumber PhoneNumberConfirmed TwoFactorEnabled LockoutEnd LockoutEnabled AccessFailedCount",
  ],
  ["IdentityRole", "AspNetRoles", "Id Name NormalizedName ConcurrencyStamp"],
  ["IdentityUserClaim", "AspNetUserClaims", "Id UserId ClaimType ClaimValue"],
  ["IdentityUserRole", "AspNetUserRoles", "UserId RoleId"],
  [
    "IdentityUserLogin",
    "AspNetUserLogins",
    "LoginProvider ProviderKey ProviderDisplayName UserId",
  ],
  ["IdentityRoleClaim", "AspNetRoleClaims", "Id RoleId ClaimType ClaimValue"],
  ["IdentityUserToken", "AspNetUserTokens", "UserId LoginProvider Name Value"],
]
/** The same order as in `IdentityDbContext<User, Role, Key, …>`. */
const GIVEN = [0, 1, null, 2, 3, 4, 5, 6]
const SERVER: [table: string, fields: string][] = [
  [
    "DeviceCodes",
    "UserCode DeviceCode SubjectId SessionId ClientId Description CreationTime Expiration Data",
  ],
  [
    "PersistedGrants",
    "Key Type SubjectId SessionId ClientId Description CreationTime Expiration ConsumedTime Data",
  ],
]
const plain = (names: string) =>
  names.split(" ").map((name) => ({ name, type: "" }))
const MANY = /^(\[\]|I?(List|Collection|Set|Enumerable|ReadOnly\w+)|HashSet)$/

const SET = /^I?DbSet$/

type Found = { shape: Shape; file: string }

type Column = { name: string; type: string }

const baseName = (b: Value, file: string, link: Linker) =>
  link.word(b.is === "call" ? b.callee : b, file)

type Step = { name: string; call: Call }
/** What follows is about a part, a column or a relation, not the entity. */
const WITHIN =
  /^(Property|PrimitiveCollection|Owns|Complex|Has|With|Ignore|Navigation|SplitTo)/

/** `x => x.Lines` or `"Lines"` → Lines */
const field = (v: Value | undefined, file: string, link: Linker) =>
  v?.is === "function"
    ? v.gives?.is === "member"
      ? v.gives.name
      : null
    : link.text(v, file)

/** What `OnModelCreating` and the like say about the project's classes. */
function configured(link: Linker) {
  const tables = new Map<Shape, { name: string; schema: string | null }>()
  /** Columns that are only named here: of private fields, or of a part. */
  const columns = new Map<Shape, Map<string, Column>>()
  const ignored = new Set<Shape>()
  /** Fields that are not stored, or stored as a value and not as a relation. */
  const without = new Map<Shape, Set<string>>()
  const values = new Map<Shape, Set<string>>()
  const note = (to: Map<Shape, Set<string>>, on: Shape, name: string | null) =>
    name && to.set(on, (to.get(on) ?? new Set()).add(name))
  /** Classes below another entity that still get a table of their own. */
  const split = new Set<Shape>()
  /** Names for tables of classes that are not the project's. */
  const outside = new Map<string, string>()
  const joins: { name: string; of: Found; via: string }[] = []
  /** Parts that are written out separately, and what they are a part of. */
  const owners = new Map<Shape, Shape>()
  const named: Found[] = []
  /** Classes that some context has a set of. */
  const listed = new Set<Shape>()

  // `class OrderMap : IEntityTypeConfiguration<Order>`
  for (const { shape, file } of link.classes()) {
    for (const m of shape.members) {
      const of = SET.test(m.type?.name ?? "") && link.classOfType(m.type, file)
      if (of) listed.add(of.shape)
    }
    for (const m of link.marks(shape.bases, file)) {
      if (!/^IEntityTypeConfiguration(\(\))?$/.test(last(m.origin))) continue
      const found = link.classOf(m.call?.types?.[0], m.file)
      if (found) named.push(found)
    }
  }

  /** The calls that lead to this one, last one first, also around a lambda. */
  const stepsOf = (v: Value): Step[] => {
    const steps: Step[] = []
    for (let x = v; x.is === "call" || x.is === "member" || x.is === "name";) {
      if (x.is === "call") {
        const name = x.callee.is === "member" ? x.callee.name : ""
        steps.push({ name, call: x })
        x = x.callee
      } else if (x.is === "member") x = x.of
      else if (x.means?.is === "either") x = x.means.options[0]
      else if (x.means) x = x.means
      else break
    }
    return steps
  }

  for (const { call, file, origin } of link.callsTo(efcore.modules)) {
    const method = last(origin)
    const classOf = (v: Value | undefined) => link.classOf(v, file)
    if (/^(Ignore|Owned|ComplexType)$/.test(method)) {
      const type = call.types?.[0] ?? call.args[0]
      const found = type?.is === "function" ? null : classOf(type)
      // `model.Ignore<Event>()`; `order.Ignore(x => x.Events)` is one field.
      if (found) {
        ignored.add(found.shape)
        continue
      }
    }
    const steps = stepsOf(call)
    const at = steps.findIndex((s) => s.call.types?.[0] && !WITHIN.test(s.name))
    if (at < 0) continue
    const type = steps[at].call.types![0]
    const whole = classOf(type)
    if (!whole) {
      const name = method === "ToTable" && link.text(call.args[0], file)
      if (name) outside.set(link.word(type, file), name)
      continue
    }
    const inner = steps.slice(0, at)
    const owned = inner.findLast((s) => /^(Owns|Complex)/.test(s.name))
    const part = owned ? classOf(owned.call.types?.[0]) : null
    const on: Found = part ?? whole
    if (part && part.shape !== whole.shape) owners.set(part.shape, whole.shape)
    if (/^(Entity|UsingEntity)(\(\))?$/.test(method)) named.push(whole)
    if (method === "Ignore")
      note(without, on.shape, field(call.args[0], file, link))
    if (/^UseT(pt|pc)MappingStrategy$/i.test(method)) split.add(whole.shape)
    for (const s of inner) {
      if (/^(Property|PrimitiveCollection|Owns|Complex)/.test(s.name)) {
        const of = /^(Owns|Complex)/.test(s.name) ? whole : on
        note(values, of.shape, field(s.call.args[0], file, link))
      }
    }
    const join = inner.findIndex((s) => s.name === "UsingEntity")
    const given = link.text(call.args[0], file)
    if (join >= 0) {
      const many = inner.slice(join).find((s) => s.name === "HasMany")
      const via = field(many?.call.args[0], file, link)
      const names = method === "ToTable" || (join === 0 && !!given)
      if (names && given && via) joins.push({ name: given, of: whole, via })
      continue
    }
    if (method === "ToTable") {
      const schema = link.text(call.args[1], file)
      if (given) tables.set(on.shape, { name: given, schema })
      // A part with a table of its own is as good as any other.
      if (given && part) named.push(on)
    }
    const of = call.callee.is === "member" ? call.callee.of : null
    const property = method === "HasColumnName" ? of : call
    if (
      property?.is === "call" &&
      property.callee.is === "member" &&
      property.callee.name === "Property"
    ) {
      const own = link.text(property.args[0], file)
      const column = method === "HasColumnName" && given
      // What a lambda points at is a field of the class, and already there.
      if (own || (owned && column)) {
        const all = columns.get(on.shape) ?? new Map<string, Column>()
        const type = property.types?.[0]
        const key = own ?? (column as string)
        // The chain is seen twice: with its new name, and up to `Property`.
        if (column || !all.has(key)) {
          const name = column || key
          all.set(key, { name, type: type ? link.word(type, file) : "" })
        }
        columns.set(on.shape, all)
      }
    }
  }
  for (const [part, whole] of owners) {
    if (tables.has(part)) continue
    const all = columns.get(whole) ?? new Map<string, Column>()
    columns.get(part)?.forEach((c, key) => all.set(key, c))
    columns.set(whole, all)
  }
  return {
    tables,
    columns,
    ignored,
    without,
    values,
    split,
    outside,
    joins,
    named,
    listed,
  }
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
    /^(Microsoft\.EntityFrameworkCore|Microsoft\.AspNetCore\.ApiAuthorization\.IdentityServer|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore|System\.Data\.Entity|System\.ComponentModel\.DataAnnotations)(\.|$)/,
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
    declares: (o) => isContext(o) || last(o) === "DbSet",
    shows: (shape, file, link): Mark | null => {
      const set = shape.members.find((m) => SET.test(m.type?.name ?? ""))
      const origin =
        set && !shape.kind && link.origin({ is: "name", name: "DbSet" }, file)
      return origin && efcore.modules.test(origin.module)
        ? { origin, call: null, file }
        : null
    },
    read: (context, file, link, by) => {
      const shown = last(by.origin) === "DbSet"
      // `[DbContext(typeof(Shop))]` is written on a migration.
      if (
        !shown &&
        !link.marks(context.bases, file).some((m) => isContext(m.origin))
      ) {
        return []
      }
      const told = link.about("efcore", configured)
      const sets = new Map<Shape, Found & { name: string }>()
      const add = (found: Found | null, name?: string) => {
        if (!found || found.shape.kind || told.ignored.has(found.shape)) return
        if (sets.has(found.shape)) return
        sets.set(found.shape, { ...found, name: name ?? found.shape.name })
      }
      const lost: string[] = []
      for (const m of link.members(context, file).members) {
        if (!SET.test(m.type?.name ?? "")) continue
        const found = link.classOfType(m.type, m.file)
        if (found) add(found, m.name)
        else lost.push(m.name)
      }
      // What another context has a set of is configured for that one.
      for (const n of told.named) if (!told.listed.has(n.shape)) add(n)

      const claims: TableClaim[] = []
      /** What a class gets from ASP.NET, when it is built on that. */
      const brought = new Map<Shape, Field[]>()
      if (/Identity|ApiAuthorization/.test(last(by.origin))) {
        const types = by.call?.types
        const roles = !/^IdentityUserContext/.test(last(by.origin))
        IDENTITY.forEach(([cls, table, fields], i) => {
          if (!roles && /Role/.test(cls)) return
          const own = link.classOf(types?.[GIVEN.indexOf(i)], file)
          if (own) {
            sets.set(own.shape, { ...own, name: table })
            brought.set(own.shape, plain(fields))
          } else {
            const name = told.outside.get(cls) ?? table
            claims.push({ name, fields: plain(fields), refs: [], joins: true })
          }
        })
      }
      if (/^ApiAuthorization/.test(last(by.origin))) {
        for (const [name, fields] of SERVER)
          claims.push({ name, fields: plain(fields), refs: [], joins: true })
      }

      const membersOf = (x: Found) =>
        link
          .members(x.shape, x.file)
          .members.filter((m) => !told.without.get(x.shape)?.has(m.name))
      const hasKey = (x: Found) =>
        link
          .members(x.shape, x.file)
          .members.some(
            (m) =>
              /^Id$/i.test(m.name) ||
              m.name === `${x.shape.name}Id` ||
              link
                .marks(m.marks, m.file)
                .some((k) => /^Key/.test(last(k.origin)))
          )
      /** The other entity a field leads to. */
      const leads = (x: Found, m: Member & { file: string }): Found | null => {
        if (told.values.get(x.shape)?.has(m.name)) return null
        const to = link.classOfType(m.type, m.file)
        if (!to || to.shape.kind) return null
        // `Total => a + b` is worked out; a list without a setter is stored.
        if (m.fixed && !MANY.test(m.type?.name ?? "")) return null
        return sets.has(to.shape) || hasKey(to) ? to : null
      }
      // A Map hands out what is added while it is being walked: what an
      // entity holds a list of is an entity too.
      for (const x of sets.values())
        for (const m of membersOf(x)) add(leads(x, m))

      const topOf = (x: Found) =>
        link
          .parents(x.shape, x.file)
          .filter((p) => sets.has(p.shape) && !told.split.has(p.shape))
          .at(-1)
      const nameOf = ({ shape, file: at, name }: Found & { name: string }) => {
        const table = link
          .marks(shape.marks, at)
          .find((x) => /^Table(Attribute)?$/.test(last(x.origin)))
        return (
          unique(shape, told.tables) ??
          link.text(table?.call?.args[0], table?.file ?? at) ??
          name
        )
      }
      const many = new Map<Shape, { name: string; to: Shape }[]>()
      const all = [...sets.values()]
      for (const x of all) {
        const { shape, file: at, name } = x
        const top = topOf(x)
        // One table holds a class and everything built on it, unless told.
        const inside = !!top && !told.tables.has(shape)
        const since = top && link.membersSince(shape, at, top)
        const { whole } = link.members(shape, at)
        const own = membersOf(x).filter(
          (m) => !since || since.members.includes(m)
        )
        const refs: Ref[] = []
        const lists: { name: string; to: Shape }[] = []
        many.set(shape, lists)
        const fields = own.flatMap((m) => {
          const marks = link.marks(m.marks, m.file).map((k) => last(k.origin))
          if (marks.some((k) => /^NotMapped/.test(k))) return []
          const to = leads(x, m)
          if (to && sets.has(to.shape)) {
            if (MANY.test(m.type?.name ?? ""))
              lists.push({ name: m.name, to: to.shape })
            else refs.push({ field: m.name, to: { made: to.shape } })
            return []
          }
          if (m.fixed) return []
          return [{ name: m.name, type: showType(m.type as Type) }]
        })
        told.columns.get(shape)?.forEach(({ name, type }) => {
          if (!fields.some((f) => f.name === name)) fields.push({ name, type })
        })
        const found = [...(brought.get(shape) ?? new Set<Field>()), ...fields]
        claims.push({
          name: inside ? nameOf(sets.get(top.shape)!) : nameOf(x),
          fields: found.length || inside ? found : null,
          partial: !whole,
          refs,
          ...(inside && { adds: true as const }),
          of: shape,
          via: own.length || inside ? name : undefined,
          at: { file: at, line: shape.line },
        })
      }

      // Two classes that each hold a list of the other are joined by a table.
      const point = (one: Shape, two: Shape, names: [string, string]) =>
        [one, two].map((made, i) => ({
          field: `${names[i]}Id`,
          to: { made },
        }))
      const done = new Set<string>()
      for (const { name, of, via } of told.joins) {
        const other = many.get(of.shape)?.find((x) => x.name === via)?.to
        if (!other) continue
        done.add([of.shape.name, other.name].sort().join("\0"))
        const refs = point(of.shape, other, [of.shape.name, other.name])
        const fields = refs.map((r) => ({ name: r.field, type: "" }))
        claims.push({ name, fields, refs, joins: true })
      }
      for (const [one, lists] of many) {
        for (const { name, to } of lists) {
          const pair = [one.name, to.name].sort()
          const back = many.get(to)!.filter((x) => x.to === one)
          const single = [
            [one, to],
            [to, one],
          ].some(([a, b]) =>
            claims.some(
              (c) =>
                c.of === a &&
                c.refs.some((r) => "made" in r.to && r.to.made === b)
            )
          )
          if (back.length !== 1 || single || one === to) continue
          if (lists.filter((x) => x.to === to).length > 1) continue
          if (done.has(pair.join("\0"))) continue
          done.add(pair.join("\0"))
          const refs = point(one, to, [back[0].name, name])
          const fields = refs.map((r) => ({ name: r.field, type: "" }))
          claims.push({ name: pair.join(""), fields, refs, joins: true })
        }
      }
      return [
        ...claims,
        ...lost.map((name) => ({ unreadable: `the set ${name}` })),
        ...(shown &&
        context.bases.some((b) => !/^I[A-Z]/.test(baseName(b, file, link)))
          ? [{ unreadable: `what ${context.name} is built on` }]
          : []),
      ]
    },
  },
}
