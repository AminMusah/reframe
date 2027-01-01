import { child, kids, lineOf, type Node, type Reader, type Scope } from "./tree"
import type { Entry, Type, Value } from "./value"

/** What the grammars of several languages would otherwise each write down. */

export const OPAQUE = (what: string): Value => ({ is: "opaque", what })

/** The parts of a node that are of one type. */
export const of = (n: Node | null, type: string) =>
  kids(n).filter((c) => c.type === type)

export const member = (of: Value, name: string): Value => ({
  is: "member",
  of,
  name,
})

/** `a.b.C` in an import → ["a.b", "C"] */
export function cut(path: string, by: string): [string, string] {
  const at = path.lastIndexOf(by)
  return at < 0 ? ["", path] : [path.slice(0, at), path.slice(at + by.length)]
}

/** Arguments with a name become one record, after the others. */
export function withNames(
  plain: Value[],
  named: [name: string, value: Value, at: Node][]
): Value[] {
  const entries = named.map(([key, value, at]): Entry => ({
    key,
    value,
    line: lineOf(at),
  }))
  return entries.length
    ? [...plain, { is: "record", entries, spreads: [] }]
    : plain
}

/** Pieces of text, with values in between. */
export function pieces(
  n: Node,
  fixed: RegExp,
  skip: RegExp,
  scope: Scope,
  r: Reader
): Value {
  const parts = kids(n)
    .filter((p) => !skip.test(p.type))
    .map((p): Value =>
      fixed.test(p.type)
        ? { is: "text", text: p.text }
        : r.read(p.type === "interpolation" ? lastKid(p) : p, scope)
    )
  return parts.every((p) => p.is === "text")
    ? { is: "text", text: parts.map((p) => p.text).join("") }
    : { is: "joined", parts }
}
const lastKid = (n: Node) =>
  kids(n).findLast((c) => c.type !== "interpolation_brace") ?? null

/** `a + b`, `c ? a : b`, `a ?? b`: the same in every language with braces. */
export function operator(n: Node, scope: Scope, r: Reader): Value | undefined {
  if (/^(ternary|conditional)(_expression)?$/.test(n.type)) {
    const yes = child(n, "consequence") ?? child(n, "body")
    return {
      is: "either",
      options: [yes, child(n, "alternative")].map((x) => r.read(x, scope)),
    }
  }
  if (!/^binary(_expression)?$/.test(n.type)) return undefined
  const op = n.children.find((c) => c && !c.isNamed)?.text ?? ""
  const sides = [child(n, "left"), child(n, "right")]
  if (/^(\+|\.)$/.test(op)) {
    return { is: "joined", parts: sides.map((x) => r.read(x, scope)) }
  }
  return /^(\|\||\?\?|\?:)$/.test(op)
    ? { is: "either", options: sides.map((x) => r.read(x, scope)) }
    : undefined
}

export const literal = (n: Node): Value | undefined =>
  /^(true|false|null|nil|null_literal|boolean|boolean_literal|integer|float|(\w+_)?(integer|int|float|real|floating_point|character)_literal)$/.test(
    n.type
  )
    ? { is: "literal", text: n.text }
    : undefined

/** `List<Order>`, `Order[]`, `Order?`, `*Order`, `a.b.Order` */
export function typeOf(n: Node | null): Type | null {
  if (!n) return null
  const inner = kids(n)
  if (/^(nullable_type|optional_type|pointer_type|named_type)$/.test(n.type)) {
    return typeOf(inner[0] ?? null)
  }
  if (/^(array_type|slice_type)$/.test(n.type)) {
    const of = typeOf(
      child(n, "element") ?? child(n, "type") ?? inner[0] ?? null
    )
    return { name: "[]", of: of ? [of] : [] }
  }
  if (/^generic_(type|name)$/.test(n.type)) {
    const name = typeOf(inner[0] ?? null)?.name ?? ""
    return { name, of: typesOf(n).flatMap((t) => typeOf(t) ?? []) }
  }
  const parts = n.text.trim().split(/[.\\]|::/)
  const name = parts.pop()!
  return { name, of: [], ...(parts.length && { from: parts }) }
}

export const typesOf = (n: Node): Node[] => {
  const bare = /^nullable_type$/.test(n.type) ? (kids(n)[0] ?? n) : n
  return kids(
    kids(bare).find((c) => /^type_argument(s|_list)$/.test(c.type)) ?? null
  )
}
