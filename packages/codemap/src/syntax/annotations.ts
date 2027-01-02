import { cut, member } from "./common"
import type { Entry, Value } from "./value"

/** The names PHP itself and a framework's short names live under. */
export const GLOBAL = "\\"

/** `\App\User` is the whole path; `ORM\Entity` starts at what ORM is here. */
export function named(text: string): Value {
  if (text.startsWith("\\")) {
    const [spec, name] = cut(text.slice(1), "\\")
    return member({ is: "module", spec: spec || GLOBAL }, name)
  }
  const [first, ...rest] = text.split("\\")
  return rest.reduce<Value>(member, { is: "name", name: first })
}

/**
 * `@ORM\Column(name="x")` in a comment above a class or a field: how PHP was
 * annotated before it had attributes. They become the same Values.
 */
export function annotations(comment: string, firstLine: number): Value[] {
  const text = comment.replace(/^\/\*\*|\*\/$/g, "").replace(/^[ \t]*\*/gm, " ")
  const out: Value[] = []
  let at = 0
  const eat = (re: RegExp) => {
    re.lastIndex = at
    const m = re.exec(text)
    if (m) at = re.lastIndex
    return m?.[0] ?? null
  }
  const space = () => eat(/[\s,]*/y)
  const line = () => firstLine + text.slice(0, at).split("\n").length - 1
  /** Up to the closing bracket: values, and values with a name. */
  const items = (close: RegExp) => {
    const plain: Value[] = []
    const entries: Entry[] = []
    for (space(); at < text.length && !eat(close); space()) {
      const from = at
      const key = eat(/(\w+|"[^"]*")\s*[=:](?!:)\s*/y)
      const value = one()
      if (key)
        entries.push({
          key: key.replace(/["\s=:]/g, ""),
          value,
          line: line(),
        })
      else plain.push(value)
      if (at === from) at++
    }
    return { plain, entries }
  }
  const one = (): Value => {
    const quoted = eat(/"(?:[^"]|"")*"/y)
    if (quoted !== null)
      return { is: "text", text: quoted.slice(1, -1).replaceAll('""', '"') }
    if (eat(/\{/y)) {
      const { plain, entries } = items(/\}/y)
      return entries.length
        ? { is: "record", entries, spreads: [] }
        : { is: "list", items: plain }
    }
    if (eat(/@/y)) return mark() ?? { is: "opaque", what: "an annotation" }
    const name = eat(/\\?[A-Za-z_][\w\\]*(::\w+)?/y)
    if (name?.endsWith("::class")) return named(name.slice(0, -7))
    if (name?.includes("::")) {
      const [type, part] = name.split("::")
      return member(named(type), part)
    }
    return { is: "literal", text: name ?? eat(/[-\d.]+/y) ?? "" }
  }
  const mark = (): Value | null => {
    const started = line()
    const name = eat(/\\?[A-Z]\w*(\\\w+)*/y)
    if (!name) return null
    const inside = eat(/\s*\(/y) ? items(/\)/y) : { plain: [], entries: [] }
    const args: Value[] = [...inside.plain]
    if (inside.entries.length)
      args.push({ is: "record", entries: inside.entries, spreads: [] })
    return { is: "call", callee: named(name), args, line: started }
  }
  while (at < text.length) {
    const next = text.slice(at).search(/(?<![\w@])@(?=\\?[A-Z])/)
    if (next < 0) break
    at += next + 1
    const m = mark()
    if (m) out.push(m)
  }
  return out
}
