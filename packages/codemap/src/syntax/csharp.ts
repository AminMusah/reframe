import { MODULE } from "./facts"
import {
  literal,
  member,
  of,
  operator,
  pieces,
  typeOf,
  typesOf,
  withNames,
} from "./common"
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

const TYPE = /^(class|interface|enum|record|struct)_declaration$/
const FUNCTION =
  /^(method_declaration|constructor_declaration|local_function_statement|lambda_expression|anonymous_method_expression)$/

const has = (n: Node, word: string) =>
  of(n, "modifier").some((m) => m.text === word)
const marks = (n: Node, scope: Scope, r: Reader) =>
  of(n, "attribute_list").flatMap((l) =>
    of(l, "attribute").map((a) => r.read(a, scope))
  )

/** `(a, name: b)` and, on an attribute, `(a, Name = b)` */
function args(n: Node | null, scope: Scope, r: Reader): Value[] {
  const plain: Value[] = []
  const named: [string, Value, Node][] = []
  for (const a of kids(n)) {
    const inner = kids(a)
    const last = inner.at(-1) ?? null
    if (
      a.type === "attribute_argument" &&
      last?.type === "assignment_expression"
    ) {
      const name = child(last, "left")?.text ?? ""
      named.push([name, r.read(child(last, "right"), scope), a])
    } else if (child(a, "name")) {
      named.push([child(a, "name")!.text, r.read(last, scope), a])
    } else plain.push(r.read(last ?? a, scope))
  }
  return withNames(plain, named)
}

function shape(n: Node, scope: Scope, r: Reader): Shape {
  const inside = [...scope, fields(n)]
  const members = kids(child(n, "body")).flatMap((m): Member[] => {
    const own = has(m, "static") || has(m, "const")
    if (m.type === "property_declaration") {
      const sets = kids(child(m, "accessors")).some((a) =>
        /\b(set|init)\b/.test(a.children.map((c) => c?.text).join(" "))
      )
      const value = child(m, "value")
      return [
        {
          name: child(m, "name")?.text ?? "",
          line: lineOf(m),
          type: typeOf(child(m, "type")),
          marks: marks(m, scope, r),
          value: value && r.read(value, inside),
          ...((own || !sets) && { fixed: true }),
        },
      ]
    }
    if (m.type !== "field_declaration" || !own) return []
    const declared = of(m, "variable_declaration")[0]
    return of(declared, "variable_declarator").map((d) => ({
      name: child(d, "name")?.text ?? "",
      line: lineOf(d),
      type: typeOf(child(declared, "type")),
      marks: [],
      value: r.read(kids(d)[1], inside),
      fixed: true,
    }))
  })
  // `record Order(int Id)`
  if (n.type === "record_declaration") {
    for (const p of of(of(n, "parameter_list")[0] ?? null, "parameter")) {
      members.push({
        name: child(p, "name")?.text ?? "",
        line: lineOf(p),
        type: typeOf(child(p, "type")),
        marks: marks(p, scope, r),
        value: null,
      })
    }
  }
  const kind = /^(enum|interface)/.exec(n.type)?.[0] as Shape["kind"]
  const bases = kids(of(n, "base_list")[0] ?? null).filter(
    (b) => b.type !== "argument_list"
  )
  return {
    name: child(n, "name")?.text ?? "",
    line: lineOf(child(n, "name") ?? n),
    bases: bases.map((b) => ({
      is: "call",
      callee: r.read(b, scope),
      args: [],
      types: typesOf(b).map((t) => r.read(t, scope)),
      line: lineOf(b),
    })),
    marks: marks(n, scope, r),
    members,
    ...(kind && { kind }),
    ...(has(n, "abstract") && { abstract: true as const }),
    ...(has(n, "partial") && { partial: true }),
  }
}

/** Fields, properties and the parameters behind a class's name. */
function fields(n: Node): Names {
  const names = new Map<string, Given>()
  for (const p of of(of(n, "parameter_list")[0] ?? null, "parameter")) {
    const type = child(p, "type")
    names.set(child(p, "name")?.text ?? "", type && { made: type })
  }
  for (const m of kids(child(n, "body"))) {
    if (m.type === "property_declaration") {
      const type = child(m, "type")
      names.set(child(m, "name")?.text ?? "", type && { made: type })
    } else if (m.type === "field_declaration") {
      const d = of(m, "variable_declaration")[0]
      const type = child(d, "type")
      for (const v of of(d, "variable_declarator")) {
        const value = kids(v)[1]
        const text =
          has(m, "const") && value ? { value } : type && { made: type }
        names.set(child(v, "name")?.text ?? "", text)
      }
    }
  }
  return names
}

function locals(n: Node): Names | null {
  if (TYPE.test(n.type)) return fields(n)
  if (!FUNCTION.test(n.type)) return null
  const names = new Map<string, Given>()
  const params = child(n, "parameters")
  // `Entity<Order>(e => …)`: what e is depends on who calls.
  const call = n.parent?.type === "argument" ? n.parent.parent?.parent : null
  const from = call?.type === "invocation_expression" ? { from: call } : null
  if (params?.type === "implicit_parameter") names.set(params.text, from)
  for (const p of kids(params)) {
    const type = child(p, "type")
    names.set(child(p, "name")?.text ?? p.text, type ? { made: type } : from)
  }
  const look = (s: Node) => {
    if (s.type === "variable_declaration") {
      const type = child(s, "type")
      for (const d of of(s, "variable_declarator")) {
        const value = kids(d)[1]
        const typed = type && !/^(var|string)$/.test(type.text)
        names.set(
          child(d, "name")?.text ?? "",
          typed ? { made: type } : value ? { value } : null
        )
      }
    } else if (/_(statement|clause)$|^block$/.test(s.type))
      kids(s).forEach(look)
  }
  kids(child(n, "body")).forEach(look)
  return names
}

function value(n: Node, scope: Scope, r: Reader): Value | undefined {
  const call = (callee: Value, list: Node | null, types: Node[]): Value => ({
    is: "call",
    callee,
    args: args(list, scope, r),
    types: types.map((t) => r.read(t, scope)),
    line: lineOf(n),
  })
  switch (n.type) {
    case "parenthesized_expression":
    case "await_expression":
    case "postfix_unary_expression":
    case "generic_name":
    case "nullable_type":
    case "typeof_expression":
    case "arrow_expression_clause":
      return r.read(kids(n)[0], scope)
    case "cast_expression":
      return r.read(child(n, "value"), scope)
    case "string_literal":
    case "raw_string_literal":
      return pieces(n, /./, /start$|end$/, scope, r)
    case "verbatim_string_literal":
      return { is: "text", text: n.text.slice(2, -1).replaceAll('""', '"') }
    case "interpolated_string_expression":
      return pieces(
        n,
        /content$|escape/,
        /^interpolation_(start|quote)$/,
        scope,
        r
      )
    case "identifier":
      return { is: "name", name: n.text }
    case "this_expression":
    case "this":
      return { is: "name", name: "this", local: true }
    case "qualified_name": {
      const [left, name] = kids(n)
      return member(r.read(left, scope), typeOf(name)?.name ?? "")
    }
    case "member_access_expression": {
      const left = child(n, "expression") ?? kids(n)[0]
      const name = child(n, "name")
      return left && /^this/.test(left.type)
        ? r.read(name, scope)
        : member(r.read(left, scope), typeOf(name)?.name ?? "")
    }
    case "invocation_expression": {
      const fn = child(n, "function")
      const named =
        fn?.type === "member_access_expression" ? child(fn, "name") : fn
      const list = child(n, "arguments")
      if (fn?.text === "nameof") {
        const text =
          list?.text
            .replace(/^\(|\)$/g, "")
            .split(".")
            .at(-1) ?? ""
        return { is: "text", text }
      }
      return call(r.read(fn, scope), list, named ? typesOf(named) : [])
    }
    case "object_creation_expression": {
      const type = child(n, "type")
      const types = type ? typesOf(type) : []
      return call(r.read(type, scope), child(n, "arguments"), types)
    }
    case "attribute": {
      const name = child(n, "name")
      const list = of(n, "attribute_argument_list")[0] ?? null
      return call(r.read(name, scope), list, name ? typesOf(name) : [])
    }
    case "lambda_expression": {
      const body = child(n, "body")
      const gives = body && body.type !== "block" ? body : null
      return {
        is: "function",
        gives: gives && r.read(gives, [...scope, locals(n)!]),
      }
    }
  }
  if (TYPE.test(n.type)) return { is: "class", shape: shape(n, scope, r) }
  return literal(n) ?? operator(n, scope, r)
}

function file(root: Node, r: Reader) {
  const { facts } = r
  const spaces: string[] = []
  const opens: string[] = []
  const declare = (n: Node, outer: boolean) => {
    const name = child(n, "name")?.text ?? ""
    facts.exports[name] = name
    facts.values[name] = r.read(n, [])
    if (outer) r.walk(name, n)
    else r.note(name, n)
    for (const c of kids(child(n, "body")))
      if (TYPE.test(c.type)) declare(c, false)
  }
  const look = (n: Node, around: string) => {
    if (n.type === "using_directive") {
      const alias = child(n, "name")
      const path = kids(n).at(-1)?.text ?? ""
      const line = lineOf(n)
      const words = n.children.map((c) => c?.text)
      facts.specs.push({ spec: path, line, typeOnly: false })
      if (alias) {
        const at = path.lastIndexOf(".")
        facts.imports[alias.text] = {
          spec: path.slice(0, Math.max(at, 0)),
          name: path.slice(at + 1).replace(/<.*/, ""),
          typeOnly: false,
          line,
        }
      } else if (words.includes("global")) (facts.opensForAll ??= []).push(path)
      else opens.push(path)
    } else if (/namespace_declaration$/.test(n.type)) {
      const name = child(n, "name")?.text ?? ""
      const space = around ? `${around}.${name}` : name
      spaces.push(space)
      kids(child(n, "body")).forEach((c) => look(c, space))
    } else if (TYPE.test(n.type)) declare(n, true)
    else r.walk(MODULE, n)
  }
  kids(root).forEach((n) => look(n, ""))
  facts.space = spaces[0] ?? ""
  // Inside A.B.C, the names of A.B and A are known too.
  const outer = spaces.flatMap((s) =>
    s.split(".").map((_, i, all) => all.slice(0, all.length - i).join("."))
  )
  facts.opens = [...new Set([...outer, "", ...opens])]
}

/** C# 12 to 14 for a parser that stops at 11; lines stay where they are. */
function older(text: string): string {
  const out = text
    .replace(
      /\bparams\s+(?=(ReadOnly)?Span<|I?(ReadOnly)?(List|Collection|Enumerable)<)/g,
      ""
    )
    .replace(/(\w|\))\?\.(?=[\w.]+\s*=(?![=>]))/g, "$1.")
  // `= [a, ..b]` → `= new[] {a, b}`
  const starts = /(?:[=,(?:]|\?\?|=>|\breturn)\s*(\[)/g
  const open: number[] = []
  const ends = new Map<number, number>()
  for (let i = 0; i < out.length; i++) {
    if (out[i] === "[") open.push(i)
    else if (out[i] === "]") ends.set(open.pop() ?? -1, i)
  }
  const change = new Map<number, string>()
  for (let m; (m = starts.exec(out));) {
    const at = m.index + m[0].length - 1
    starts.lastIndex = at + 1
    const end = ends.get(at)
    // `([FromBody] Order o)` is an attribute: a name follows it.
    if (!end || !/^\s*([,;)\]}.:?!]|$)/.test(out.slice(end + 1, end + 40)))
      continue
    change.set(at, "new[] {").set(end, "}")
    for (const s of out.slice(at, end).matchAll(/[[,]\s*(\.\.)/g)) {
      const dots = at + s.index + s[0].length - 2
      change.set(dots, "").set(dots + 1, "")
    }
  }
  return out
    .split("")
    .map((c, i) => change.get(i) ?? c)
    .join("")
}

export const csharp: Grammar = {
  parser: "c-sharp",
  value,
  file,
  scope: locals,
  typesOf,
  functionName: (n) =>
    n.type === "method_declaration" ? (child(n, "name")?.text ?? null) : null,
  calls: /^(invocation_expression|object_creation_expression|attribute)$/,
  names: /^(identifier|member_access_expression|qualified_name)$/,
  classes: TYPE,
  strings:
    /^(string_literal|raw_string_literal|verbatim_string_literal|interpolated_string_expression)$/,
  skip: /^(comment|using_directive)$/,
  older,
  requests: /^(System\.Net\.Http|RestSharp|Flurl|Refit)(\.|$)/,
  env: (v) => {
    const a = v.is === "call" ? v.args[0] : undefined
    return v.is === "call" &&
      v.callee.is === "member" &&
      v.callee.name === "GetEnvironmentVariable" &&
      a?.is === "text"
      ? a.text
      : null
  },
}
