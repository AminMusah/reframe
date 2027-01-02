import type { Linker, Origin } from "../link"
import { showType, type Shape } from "../syntax/value"
import { snake } from "../words"
import { sqlEngine, type Library } from "./library"

const last = (o: Origin) => o.path.at(-1) ?? ""

/** What a tag says besides a name: `xorm:"not null pk autoincr BIGINT(20) id"`. */
const WORDS =
  /^(pk|autoincr|not|null|notnull|unique|index|extends|created|updated|deleted|version|default|comment|cache|nocache|local|utc|collate|->|<-|(tiny|small|medium|big)?int|integer|serial|bigserial|(tiny|medium|long)?(text|blob)|n?(var)?char|n?text|clob|(var)?binary|bytea|uuid|uniqueidentifier|bool(ean)?|bit|float|double|real|decimal|numeric|money|date|time|datetime|datetime2|timestamp|timestampz|year|enum|set|jsonb?|xml|array)$/i

function read(tag: string) {
  const named = /(?<![\w(])'([^']+)'/.exec(
    tag.replace(/default\s+'[^']*'/i, "")
  )
  const words = tag
    .replace(/(default|comment|collate)\s*(\([^)]*\)|'[^']*'|\S+)/gi, "")
    .replace(/\([^)]*\)/g, "")
    .split(/\s+/)
    .filter(Boolean)
  return {
    words: words.map((w) => w.toLowerCase()),
    name: named?.[1] ?? words.find((w) => /^\w+$/.test(w) && !WORDS.test(w)),
  }
}

const tagsOf = (shape: Shape, link: Linker, file: string) =>
  shape.members.flatMap((m) =>
    link
      .marks(m.marks, file)
      .filter((x) => x.origin.module === "tag:xorm")
      .map((x) => link.text(x.call?.args[0], x.file) ?? "")
  )

const named = (shape: Shape) =>
  shape.members.find((m) => m.name === "TableName")

/** It names its table, or has the key that every table has. */
function isTable(shape: Shape, file: string, link: Linker): boolean {
  if (named(shape)) return true
  const tags = tagsOf(shape, link, file)
  // Around a table there is a struct for an answer that joins it to others.
  const inside = shape.members.flatMap((m) => {
    const extend = link
      .marks(m.marks, file)
      .some((x) =>
        read(link.text(x.call?.args[0], x.file) ?? "").words.includes("extends")
      )
    const to = extend && link.classOfType(m.type, file)
    return to && to.shape !== shape ? [to] : []
  })
  if (
    [...inside, ...link.parents(shape, file)].some((x) =>
      isTable(x.shape, x.file, link)
    )
  )
    return false
  return (
    tags.some((t) => read(t).words.includes("pk")) ||
    (tags.length > 0 &&
      shape.members.some(
        (m) => /^I[Dd]$/.test(m.name) && /^int(64)?$/.test(m.type?.name ?? "")
      ))
  )
}

/** `Sync(new(Order))`. Where nearly all are handed over, the rest may be no table. */
const isHanded = (shape: Shape, link: Linker) =>
  link.made().has(shape) ||
  !link.about("xorm handed", () => {
    const all = link
      .classes()
      .filter(
        ({ shape, file }) =>
          tagsOf(shape, link, file).length &&
          !/(^|\/)migrations?\//i.test(file) &&
          isTable(shape, file, link)
      )
    const handed = all.filter((x) => link.made().has(x.shape)).length
    return all.length > 9 && handed * 5 >= all.length * 4
  })

/** Here every table says its name, so one that does not may be no table. */
const allNamed = (link: Linker) =>
  link.about("xorm names", () => {
    const all = link
      .classes()
      .filter(
        ({ shape, file }) =>
          tagsOf(shape, link, file).length && isTable(shape, file, link)
      )
    const without = all.filter((x) => !named(x.shape)).length
    return all.length > 9 && without * 10 <= all.length
  })

export const xorm: Library = {
  name: "XORM",
  modules: /^(xorm\.io\/xorm|github\.com\/go-xorm\/xorm|tag:xorm)$/,
  database: () => "sql",
  configured: true,
  connects: (call, o, file, link) =>
    /^NewEngine(Group)?$/.test(last(o))
      ? (sqlEngine(link.text(call.args[0], file)) ?? "unknown")
      : null,
  classes: {
    declares: (o) => o.module === "tag:xorm",
    read: (shape, file, link) => {
      // An older form of a table, kept for one step of its history.
      if (/(^|\/)migrations?\//i.test(file)) return []
      if (!isTable(shape, file, link)) return []
      if (!named(shape) && (allNamed(link) || !isHanded(shape, link)))
        return [{ unreadable: `the name of the table of ${shape.name}` }]
      const fieldsOf = (
        s: Shape,
        file: string,
        seen: Shape[] = []
      ): { name: string; type: string }[] =>
        link.members(s, file).members.flatMap((m) => {
          if (m.fixed || !/^[A-Z]/.test(m.name) || m.name === "TableName")
            return []
          const mark = link
            .marks(m.marks, file)
            .find((x) => x.origin.module === "tag:xorm")
          const tag = mark && link.text(mark.call?.args[0], mark.file)
          if (tag?.trim() === "-") return []
          const { words, name } = read(tag ?? "")
          const to = link.classOfType(m.type, file)
          if (words.includes("extends") && to && !seen.includes(to.shape))
            return fieldsOf(to.shape, to.file, [...seen, s])
          return [{ name: name ?? snake(m.name), type: showType(m.type) }]
        })
      const given = named(shape)?.value
      const name = given
        ? given.is === "function" && given.gives
          ? link.text(given.gives, file)
          : null
        : snake(shape.name)
      if (!name)
        return [{ unreadable: `the name of the table of ${shape.name}` }]
      return [{ name, fields: fieldsOf(shape, file), refs: [], of: shape }]
    },
  },
}
