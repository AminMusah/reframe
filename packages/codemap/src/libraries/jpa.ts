import type { Linker, Mark } from "../link"
import { showType, type Shape } from "../syntax/value"
import { snakeDoctrine, snakeJava } from "../words"
import {
  byName,
  type Library,
  type Ref,
  type TableClaim,
  type Unreadable,
} from "./library"

/** `@Table(name = "x")`, `@Document("x")`: a value by its name or its place. */
function given(mark: Mark | undefined, keys: string[], link: Linker) {
  if (!mark?.call) return null
  const { args } = mark.call
  const named = byName(args, ...keys)
  if (named) return { value: named, file: mark.file }
  const first = args[0]
  const placed = first && first.is !== "record" && keys.includes("value")
  if (!placed || !link.text(first, mark.file)) return null
  return { value: first, file: mark.file }
}
const textOf = (mark: Mark | undefined, keys: string[], link: Linker) => {
  const v = given(mark, keys, link)
  const text = v && link.text(v.value, v.file)
  return text && bare(text)
}

const TO_ONE = /^(ManyToOne|OneToOne|DBRef|DocumentReference)$/
const STORED =
  /^((Embedded)?Id|Embedded|Column|JoinColumn|Basic|Temporal|Enumerated|Lob|Version|GeneratedValue|Convert)$/
/** Hibernate and Doctrine accept quotes around a name that is a keyword. */
const bare = (name: string) => name.replace(/^[`"[]|[`"\]]$/g, "")
const TO_MANY = /^(OneToMany|ManyToMany|ElementCollection|ManyToAny)$/

/** `targetEntity: Tag::class`, or the class's name as a text. */
function target(mark: Mark | undefined, link: Linker) {
  const v = given(mark, ["targetEntity", "targetDocument"], link)
  if (!v) return null
  const text = link.text(v.value, v.file)
  if (!text) return link.classOf(v.value, v.file)
  const [name, ...above] = text.replace(/^\\/, "").split("\\").reverse()
  const spec = above.reverse().join("\\")
  return link.classOf(
    spec
      ? { is: "member", of: { is: "module", spec }, name }
      : { is: "name", name },
    v.file
  )
}

/** Annotated classes: JPA, Hibernate, Doctrine and Spring Data look the same. */
function entities(o: {
  name: string
  modules: RegExp
  database: "sql" | "mongodb"
  declares: RegExp
  table: string[]
  naming: (name: string) => string
  /** Only fields with an annotation are stored. */
  marked?: true
  /** A list of one-to-many without a key on the other side has a table. */
  listed?: true
  /** Repositories of a class say that it is stored: `Orders<Order, Long>`. */
  repository?: RegExp
}): Library {
  const last = (m: Mark) => m.origin.path.at(-1) ?? ""
  const ours = (m: Mark) => o.modules.test(m.origin.module)
  const isEntity = (shape: Shape, file: string, link: Linker) =>
    link
      .marks(shape.marks, file)
      .some((m) => ours(m) && o.declares.test(last(m)))
  const entity = (
    shape: Shape,
    file: string,
    link: Linker,
    by: Mark
  ): (TableClaim | Unreadable)[] => {
    const parents = link.parents(shape, file)
    const above = parents.filter((p) => isEntity(p.shape, p.file, link))
    const top = above.at(-1)
    const split = above.some((p) =>
      link.marks(p.shape.marks, p.file).some(
        (m) =>
          last(m) === "Inheritance" &&
          /JOINED|TABLE_PER_CLASS/.test(
            link.word(
              given(m, ["strategy", "value"], link)?.value ?? {
                is: "opaque",
                what: "",
              },
              m.file
            )
          )
      )
    )
    const whose = top && !split ? top : { shape, file }
    const table = link
      .marks(whose.shape.marks, whose.file)
      .filter(ours)
      .find((m) => last(m) === "Table")
    const named = given(table, ["name", "value"], link)
    if (named && !link.text(named.value, named.file)) {
      const what = `the name of the table of ${whose.shape.name}`
      return [{ unreadable: what }]
    }
    // Spring Boot names a join table after the field, JPA after the other class.
    const byField =
      o.name === "JPA" &&
      link.uses("Spring Boot", /^org\.springframework\.boot(\.|$)/)
    const refs: Ref[] = []
    const more: TableClaim[] = []
    /** Tables that hold some of its fields, and which. */
    const second = new Map<string, string[]>()
    const name =
      textOf(table, ["name", "value"], link) ??
      textOf(by.call ? { ...by, file } : undefined, o.table, link) ??
      o.naming(whose.shape.name)
    // What a parent with a table keeps there is not repeated here.
    const { members, whole } = above[0]
      ? link.membersSince(shape, file, above[0])
      : link.members(shape, file)
    const fields = members.flatMap((m) => {
      if (m.fixed) return []
      const on = link.marks(m.marks, m.file).filter(ours)
      const has = (re: RegExp) => on.find((x) => re.test(last(x)))
      if (has(/^Transient$/)) return []
      if (o.marked && !on.length) return []
      // Other things are written on a getter too: `@JsonIgnore`.
      if (m.getter && !has(STORED) && !has(TO_ONE) && !has(TO_MANY)) {
        return []
      }
      const many = has(TO_MANY)
      const to =
        link.classOfType(m.type, m.file) ?? target(many ?? has(TO_ONE), link)
      if (many && /^ElementCollection$/.test(last(many))) {
        const kept = textOf(has(/^CollectionTable$/), ["name"], link)
        const key = `${o.naming(shape.name)}_id`
        const parts =
          to && !to.shape.kind
            ? link
                .members(to.shape, to.file)
                .members.filter((x) => !x.fixed && !x.getter)
                .map((x) => ({ name: x.name, type: showType(x.type) }))
            : [{ name: m.name, type: showType(m.type?.of.at(-1) ?? null) }]
        more.push({
          name: kept ?? `${o.naming(shape.name)}_${o.naming(m.name)}`,
          fields: [{ name: key, type: "" }, ...parts],
          refs: [{ field: key, to: { made: shape } }],
          joins: true,
        })
        return []
      }
      if (many) {
        const column = textOf(has(/^JoinColumn$/), ["name"], link)
        const there = textOf(many, ["mappedBy"], link)
        const single = last(many) === "OneToMany"
        const join =
          textOf(has(/^JoinTable$/), ["name"], link) ??
          (to &&
          !there &&
          !column &&
          (single ? o.listed && !given(many, ["mappedBy"], link) : true)
            ? `${o.naming(shape.name)}_${o.naming(byField ? m.name : to.shape.name)}`
            : null)
        if (to && single && !join) {
          const field = column ?? there ?? m.name
          refs.push({ field, to: { made: to.shape }, back: true })
        }
        if (join && to) {
          const made = { made: to.shape }
          more.push({
            name: join,
            fields: [shape, to.shape].map((s) => ({
              name: `${o.naming(s.name)}_id`,
              type: "",
            })),
            refs: [
              { field: `${o.naming(shape.name)}_id`, to: { made: shape } },
              { field: `${o.naming(to.shape.name)}_id`, to: made },
            ],
            joins: true,
          })
        }
        return []
      }
      const one = has(TO_ONE)
      // The other side of the relation stores it.
      if (one && given(one, ["mappedBy"], link)) return []
      if (one && to) refs.push({ field: m.name, to: { made: to.shape } })
      const named = has(/^Column$/)
      const apart = textOf(named, ["table"], link)
      if (apart) {
        if (!second.has(apart)) second.set(apart, [])
        second.get(apart)!.push(m.name)
        return []
      }
      const type =
        showType(m.type) || textOf(named, ["type", "value"], link) || ""
      return [{ name: m.name, type }]
    })
    const adds = whose.shape !== shape
    for (const m of link.marks(shape.marks, file).filter(ours)) {
      const name = last(m) === "SecondaryTable" && textOf(m, ["name"], link)
      if (name && !second.has(name)) second.set(name, [])
    }
    for (const [name, names] of second) {
      const key = { name: "id", type: "" }
      more.push({
        name,
        fields: [key, ...names.map((name) => ({ name, type: "" }))],
        refs: [{ field: "id", to: { made: shape } }],
        joins: true,
      })
    }
    return [
      { name, fields, partial: !whole, refs, ...(adds && { adds }) },
      ...more,
    ]
  }
  return {
    name: o.name,
    modules: o.modules,
    database: () => o.database,
    configured: true,
    classes: {
      declares: (x) =>
        o.declares.test(x.path.at(-1) ?? "") ||
        !!o.repository?.test(x.path.at(-1) ?? ""),
      read: (shape, file, link, by) => {
        if (!o.repository?.test(last(by))) return entity(shape, file, link, by)
        const of = link.classOf(by.call?.types?.[0], by.file)
        if (!of || of.shape.kind) return []
        const at = { file: of.file, line: of.shape.line }
        const own = link
          .marks(of.shape.marks, of.file)
          .find((m) => ours(m) && o.declares.test(last(m)))
        const mark = own ?? { ...by, call: null }
        return entity(of.shape, of.file, link, mark).map((t) =>
          "unreadable" in t ? t : { of: of.shape, at, ...t }
        )
      },
    },
  }
}

export const jpa = entities({
  name: "JPA",
  modules:
    /^(jakarta|javax)\.persistence$|^org\.springframework\.data\.(annotation|relational\.core\.mapping)$/,
  database: "sql",
  declares: /^(Entity|Table)$/,
  listed: true,
  table: ["value"],
  naming: snakeJava,
})

export const doctrine = entities({
  name: "Doctrine",
  modules: /^Doctrine\\ORM(\\Mapping)?$/,
  database: "sql",
  declares: /^Entity$/,
  table: [],
  naming: snakeDoctrine,
  marked: true,
})

export const springMongo = entities({
  name: "Spring Data MongoDB",
  modules: /^org\.springframework\.data\.mongodb\.(core\.mapping|repository)$/,
  repository: /^(Reactive)?MongoRepository(\(\))?$/,
  database: "mongodb",
  declares: /^Document$/,
  table: ["collection", "value"],
  naming: (name) => name[0].toLowerCase() + name.slice(1),
})
