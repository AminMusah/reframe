import { MODULE } from "./facts"
import { literal, member, operator, pieces, withNames } from "./common"
import {
  child,
  kids,
  lineOf,
  type Given,
  type Grammar,
  type Names,
  type Node,
  type Reader,
  type Scope,
} from "./tree"
import type { Member, Shape, Value } from "./value"

const TYPE = /^(class|module)$/
/** Whoever the code is written in: `create_table` in a migration. */
const SELF: Value = { is: "name", name: "self" }

const constant = (n: Node | null) => n?.text.replace(/^::/, "") ?? ""

function args(n: Node | null, scope: Scope, r: Reader): Value[] {
  const pairs = kids(n).filter((a) => a.type === "pair")
  return withNames(
    kids(n)
      .filter((a) => a.type !== "pair" && a.type !== "block_argument")
      .map((a) => r.read(a, scope)),
    pairs.map((p) => [
      (child(p, "key")?.text ?? "").replace(/^:|:$|["']/g, ""),
      r.read(child(p, "value"), scope),
      p,
    ])
  )
}

function shape(n: Node, scope: Scope, r: Reader): Shape {
  const marks: Value[] = []
  const members: Member[] = []
  for (const s of kids(child(n, "body"))) {
    if (s.type === "call") marks.push(r.read(s, scope))
    // `primary_abstract_class`: a call without anything to give it.
    if (s.type === "identifier") {
      const callee = member(SELF, s.text)
      marks.push({ is: "call", callee, args: [], line: lineOf(s) })
    }
    if (s.type !== "assignment") continue
    const left = child(s, "left")
    const name = left?.type === "call" ? child(left, "method") : left
    const value = r.read(child(s, "right"), scope)
    const line = lineOf(s)
    members.push({
      name: name?.text ?? "",
      line,
      type: null,
      marks: [],
      value,
      fixed: true,
    })
  }
  return {
    name: constant(child(n, "name")).split("::").at(-1)!,
    line: lineOf(n),
    bases: kids(child(n, "superclass")).map((b) => r.read(b, scope)),
    marks,
    members,
  }
}

function locals(n: Node): Names | null {
  if (!/^(method|singleton_method|do_block|block|lambda)$/.test(n.type))
    return null
  const names = new Map<string, Given>()
  const from = n.parent?.type === "call" ? { from: n.parent } : null
  for (const p of kids(child(n, "parameters"))) {
    const name = child(p, "name") ?? p
    names.set(name.text, /block$/.test(n.type) ? from : null)
  }
  for (const s of kids(child(n, "body"))) {
    const left = s.type === "assignment" ? child(s, "left") : null
    const value = left?.type === "identifier" ? child(s, "right") : null
    if (left && value) {
      names.set(left.text, names.has(left.text) ? null : { value })
    }
  }
  return names
}

function value(n: Node, scope: Scope, r: Reader): Value | undefined {
  switch (n.type) {
    case "parenthesized_statements":
      return r.read(kids(n)[0], scope)
    case "string":
    case "delimited_symbol":
      return pieces(n, /content$|escape/, /^$/, scope, r)
    case "bare_string":
      return pieces(n, /content$|escape/, /^$/, scope, r)
    case "simple_symbol":
      return { is: "text", text: n.text.slice(1) }
    case "self":
      return SELF
    case "identifier":
      return { is: "name", name: n.text }
    case "constant":
    case "scope_resolution":
      return { is: "name", name: constant(n) }
    case "element_reference": {
      const key = r.read(kids(n)[1], scope)
      const of = r.read(child(n, "object"), scope)
      // `ActiveRecord::Schema[7.1]` is a version of the same thing.
      return key.is === "text" ? member(of, key.text) : of
    }
    case "call": {
      const on = child(n, "receiver")
      const name = child(n, "method")?.text ?? ""
      return {
        is: "call",
        callee: member(on ? r.read(on, scope) : SELF, name),
        args: args(child(n, "arguments"), scope, r),
        line: lineOf(n),
      }
    }
    case "array":
    case "string_array":
    case "symbol_array":
      return {
        is: "list",
        items: kids(n).map((x): Value =>
          x.type === "bare_symbol"
            ? { is: "text", text: x.text }
            : r.read(x, scope)
        ),
      }
    case "hash":
      return (
        args(n, scope, r).find((a) => a.is === "record") ?? {
          is: "record",
          entries: [],
          spreads: [],
        }
      )
    case "class":
    case "module":
      return { is: "class", shape: shape(n, scope, r) }
  }
  return literal(n) ?? operator(n, scope, r)
}

function file(root: Node, r: Reader) {
  const { facts } = r
  const spaces: string[] = []
  facts.loose = true
  const look = (n: Node, around: string[], outer: boolean) => {
    if (!TYPE.test(n.type)) {
      const left = n.type === "assignment" ? child(n, "left") : null
      if (left?.type === "constant") {
        facts.exports[left.text] = left.text
        facts.values[left.text] = r.read(child(n, "right"), [])
        if (outer) r.walk(left.text, n)
      } else if (outer) r.walk(MODULE, n)
      return
    }
    const path = [...around, ...constant(child(n, "name")).split("::")]
    const name = path.at(-1)!
    const inner = kids(child(n, "body"))
    // A module that only holds others is where they are, not something itself.
    const holds = n.type === "module" && inner.some((c) => TYPE.test(c.type))
    if (!holds) {
      spaces.push(path.slice(0, -1).join("::"))
      facts.exports[name] = name
      facts.values[name] = r.read(n, [])
      if (outer) r.walk(name, n)
      else r.note(name, n)
    }
    for (const c of inner) {
      if (holds || TYPE.test(c.type)) look(c, path, holds && outer)
    }
  }
  kids(root).forEach((n) => look(n, [], true))
  facts.space = spaces[0] ?? ""
  const words = facts.space ? facts.space.split("::") : []
  facts.opens = [
    ...words.map((_, i) => words.slice(0, words.length - i).join("::")),
    "",
  ]
}

export const ruby: Grammar = {
  parser: "ruby",
  value,
  file,
  scope: locals,
  functionName: (n) => {
    if (/method$/.test(n.type)) return child(n, "name")?.text ?? null
    // `dir.down { … }` and `revert do … end` inside a migration.
    const name = child(n.parent, "method")?.text
    return name === "down" || name === "revert" ? name : null
  },
  calls: /^call$/,
  names: /^(identifier|constant|scope_resolution|element_reference)$/,
  classes: TYPE,
  strings: /^(string|heredoc_body)$/,
  skip: /^comment$/,
  requests: /^(Net::HTTP|HTTParty|Faraday|RestClient|HTTP|Typhoeus)(::|$)/,
  env: (v) => {
    if (
      v.is === "call" &&
      v.callee.is === "member" &&
      v.callee.name === "fetch"
    ) {
      const a = v.args[0]
      v = member(v.callee.of, a?.is === "text" ? a.text : "")
    }
    return v.is === "member" && v.of.is === "name" && v.of.name === "ENV"
      ? v.name || null
      : null
  },
}
