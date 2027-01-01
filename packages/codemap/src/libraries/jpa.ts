import type { Linker, Mark } from "../link"
import { showType, type Shape } from "../syntax/value"
import { snake } from "../words"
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
  return v && link.text(v.value, v.file)
}

const TO_ONE = /^(ManyToOne|OneToOne|DBRef|DocumentReference)$/
const STORED =
  /^((Embedded)?Id|Embedded|Column|JoinColumn|Basic|Temporal|Enumerated|Lob|Version|GeneratedValue|Convert)$/
const TO_MANY = /^(OneToMany|ManyToMany|ElementCollection|ManyToAny)$/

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
}): Library {
  const last = (m: Mark) => m.origin.path.at(-1) ?? ""
  const ours = (m: Mark) => o.modules.test(m.origin.module)
  const isEntity = (shape: Shape, file: string, link: Linker) =>
    link
      .marks(shape.marks, file)
      .some((m) => ours(m) && o.declares.test(last(m)))
  return {
    name: o.name,
    modules: o.modules,
    database: () => o.database,
    configured: true,
    classes: {
      declares: (x) => o.declares.test(x.path.at(-1) ?? ""),
      read: (shape, file, link, by): (TableClaim | Unreadable)[] => {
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
        const refs: Ref[] = []
        const more: TableClaim[] = []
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
          const to = link.classOfType(m.type, m.file)
          const many = has(TO_MANY)
          if (many) {
            const join = textOf(has(/^JoinTable$/), ["name"], link)
            const column = textOf(has(/^JoinColumn$/), ["name"], link)
            if (to && last(many) === "OneToMany" && !join) {
              const field = column ?? textOf(many, ["mappedBy"], link) ?? m.name
              refs.push({ field, to: { made: to.shape }, back: true })
            }
            if (join && to) {
              const made = { made: to.shape }
              more.push({
                name: join,
                fields: [],
                refs: [
                  { field: snake(shape.name), to: { made: shape } },
                  { field: snake(to.shape.name), to: made },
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
          const type =
            showType(m.type) || textOf(named, ["type", "value"], link) || ""
          return [{ name: m.name, type }]
        })
        const adds = whose.shape !== shape
        return [
          { name, fields, partial: !whole, refs, ...(adds && { adds }) },
          ...more,
        ]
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
  table: ["value"],
  naming: snake,
})

export const doctrine = entities({
  name: "Doctrine",
  modules: /^Doctrine\\ORM(\\Mapping)?$/,
  database: "sql",
  declares: /^Entity$/,
  table: [],
  naming: snake,
  marked: true,
})

export const springMongo = entities({
  name: "Spring Data MongoDB",
  modules: /^org\.springframework\.data\.mongodb\.core\.mapping$/,
  database: "mongodb",
  declares: /^Document$/,
  table: ["collection", "value"],
  naming: (name) => name[0].toLowerCase() + name.slice(1),
})
