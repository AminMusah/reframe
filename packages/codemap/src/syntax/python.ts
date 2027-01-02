import { MODULE } from "./facts"
import {
  child,
  kids,
  lineOf,
  type Grammar,
  type Given,
  type Names,
  type Node,
  type Reader,
  type Scope,
} from "./tree"
import type { Entry, Member, Shape, Type, Value } from "./value"

/** Steps inside what only wraps something else. */
function bare(n: Node): Node {
  while (
    /^(parenthesized_expression|await|type|expression_statement)$/.test(n.type)
  ) {
    const inner = kids(n)[0]
    if (!inner) break
    n = inner
  }
  return n
}

function text(n: Node, scope: Scope, r: Reader): Value {
  const parts = (n.type === "concatenated_string" ? kids(n) : [n]).flatMap(
    (s) =>
      kids(s).flatMap((p): Value[] =>
        p.type === "string_content"
          ? [{ is: "text", text: p.text }]
          : p.type === "interpolation"
            ? [r.read(child(p, "expression"), scope)]
            : []
      )
  )
  return parts.every((p) => p.is === "text")
    ? { is: "text", text: parts.map((p) => p.text).join("") }
    : { is: "joined", parts }
}

/** Arguments; those given by name become one record at the end. */
function args(n: Node | null, scope: Scope, r: Reader): Value[] {
  const out: Value[] = []
  const entries: Entry[] = []
  const spreads: Value[] = []
  for (const a of kids(n)) {
    if (a.type === "keyword_argument") {
      entries.push({
        key: child(a, "name")?.text ?? "",
        value: r.read(child(a, "value"), scope),
        line: lineOf(a),
      })
    } else if (a.type === "dictionary_splat") {
      spreads.push(r.read(kids(a)[0], scope))
    } else if (a.type === "list_splat") {
      out.push({ is: "opaque", what: "spread arguments" })
    } else out.push(r.read(a, scope))
  }
  if (entries.length || spreads.length) {
    out.push({ is: "record", entries, spreads })
  }
  return out
}

/** `Optional[str]`, `str | None` and `"str"` are all a str. */
function typeOf(raw: Node | null): Type | null {
  if (!raw) return null
  const n = bare(raw)
  if (n.type === "string") {
    return { name: n.text.replace(/^\w*["']+|["']+$/g, ""), of: [] }
  }
  if (n.type === "attribute") {
    return { name: child(n, "attribute")?.text ?? n.text, of: [] }
  }
  if (n.type === "binary_operator") {
    const parts = [child(n, "left"), child(n, "right")]
      .filter((x) => x && x.type !== "none")
      .map(typeOf)
      .filter((x) => x !== null)
    return parts.length === 1
      ? parts[0]
      : { name: parts.map((p) => p.name).join(" | "), of: [] }
  }
  if (n.type === "generic_type" || n.type === "subscript") {
    const [head, ...rest] = kids(n)
    const name = typeOf(head)?.name ?? ""
    const of = rest
      .flatMap((x) => (x.type === "type_parameter" ? kids(x) : [x]))
      .map(typeOf)
      .filter((x) => x !== null)
    return name === "Optional" && of[0] ? of[0] : { name, of }
  }
  return { name: n.text, of: [] }
}

/** `x = …`, `x: T = …` and `x = y = …` */
function assigned(n: Node) {
  let a: Node | null = n.type === "expression_statement" ? kids(n)[0] : n
  const names: string[] = []
  const type = child(a, "type")
  while (a?.type === "assignment") {
    const left = child(a, "left")
    if (left?.type === "identifier") names.push(left.text)
    a = child(a, "right")
  }
  return names.map((name) => ({ name, type, value: a }))
}

const AROUND =
  /^(if|try|with)_statement$|^(elif|else|except|finally)_clause$|^block$/
/** Statements, also those that only sometimes run: `if DEBUG: x = 1`. */
const statements = (n: Node | null): Node[] =>
  kids(n).flatMap((s) => (AROUND.test(s.type) ? statements(s) : [s]))

const undecorated = (n: Node) =>
  n.type === "decorated_definition" ? (child(n, "definition") ?? n) : n

/** `Base[int]` is a Base. */
function bases(n: Node | null, scope: Scope, r: Reader): Value[] {
  const filled = kids(n).filter((b) => b.type === "subscript")
  return [
    ...filled.map((b) => r.read(child(b, "value"), scope)),
    ...args(n, scope, r).filter(
      (b) => b.is !== "opaque" || b.what !== "subscript"
    ),
  ]
}

function shape(n: Node, scope: Scope, r: Reader): Shape {
  const marks = (d: Node) =>
    d.parent?.type === "decorated_definition"
      ? kids(d.parent)
          .filter((c) => c.type === "decorator")
          .map((c) => r.read(kids(c)[0], scope))
      : []
  const members = statements(child(n, "body")).flatMap((s): Member[] => {
    const line = lineOf(s)
    const all = assigned(s)
    if (all.length) {
      return all.map((a) => ({
        name: a.name,
        line,
        type: typeOf(a.type),
        marks: [],
        value: a.value && r.read(a.value, scope),
      }))
    }
    const d = undecorated(s)
    if (!/^(class|function)_definition$/.test(d.type)) return []
    const name = child(d, "name")?.text ?? ""
    return [
      { name, line, type: null, marks: marks(d), value: r.read(d, scope) },
    ]
  })
  return {
    name: child(n, "name")?.text ?? "",
    line: lineOf(child(n, "name") ?? n),
    // Every class is an `object`; saying so adds nothing.
    bases: bases(child(n, "superclasses"), scope, r).filter(
      (b) => b.is !== "name" || b.name !== "object"
    ),
    marks: marks(n),
    members,
  }
}

const params = (n: Node) =>
  kids(child(n, "parameters")).map(
    (p) =>
      (p.type === "identifier" ? p : (child(p, "name") ?? kids(p)[0]))?.text ??
      ""
  )

/** Names a function assigns, with the value when there is only one. */
function scopeOf(n: Node): Names | null {
  if (!/^(function_definition|lambda)$/.test(n.type)) return null
  const names = new Map<string, Given>()
  for (const p of kids(child(n, "parameters"))) {
    const name = p.type === "identifier" ? p : (child(p, "name") ?? kids(p)[0])
    if (name) names.set(name.text, null)
  }
  const look = (s: Node) => {
    const all = assigned(s)
    for (const a of all) {
      const once = a.value && !names.has(a.name)
      names.set(a.name, once ? { value: a.value! } : null)
    }
    if (all.length) return
    if (/^(class|function)_definition$/.test(undecorated(s).type)) {
      const d = undecorated(s)
      names.set(child(d, "name")?.text ?? "", { value: d })
    } else if (/_(statement|clause)$|^block$/.test(s.type))
      kids(s).forEach(look)
  }
  if (n.type === "function_definition") kids(child(n, "body")).forEach(look)
  return names
}

function value(raw: Node, scope: Scope, r: Reader): Value | undefined {
  const n = bare(raw)
  if (n.id !== raw.id) return r.read(n, scope)
  switch (n.type) {
    case "string":
    case "concatenated_string":
      return text(n, scope, r)
    case "integer":
    case "float":
      return { is: "literal", text: n.text }
    case "true":
    case "false":
    case "none":
      return { is: "literal", text: n.type }
    case "identifier":
      return { is: "name", name: n.text }
    case "attribute":
      return {
        is: "member",
        of: r.read(child(n, "object"), scope),
        name: child(n, "attribute")?.text ?? "",
      }
    case "subscript": {
      const key = r.read(child(n, "subscript"), scope)
      return key.is === "text"
        ? { is: "member", of: r.read(child(n, "value"), scope), name: key.text }
        : undefined
    }
    case "call":
      return {
        is: "call",
        callee: r.read(child(n, "function"), scope),
        args: args(child(n, "arguments"), scope, r),
        line: lineOf(n),
      }
    case "dictionary": {
      const entries: Entry[] = []
      const spreads: Value[] = []
      const spreadAt: number[] = []
      for (const p of kids(n)) {
        if (p.type !== "pair") spreadAt.push(entries.length)
        const key = p.type === "pair" && r.read(child(p, "key"), scope)
        if (key && key.is === "text") {
          const value = r.read(child(p, "value"), scope)
          entries.push({ key: key.text, value, line: lineOf(p) })
        } else if (p.type === "dictionary_splat") {
          spreads.push(r.read(kids(p)[0], scope))
        } else if (p.type === "pair") {
          spreads.push({ is: "opaque", what: "a computed name" })
          spreadAt.push(entries.length)
        }
      }
      return { is: "record", entries, spreads, spreadAt }
    }
    case "list":
    case "tuple":
    case "set":
      return { is: "list", items: kids(n).map((x) => r.read(x, scope)) }
    case "boolean_operator":
      return {
        is: "either",
        options: [child(n, "left"), child(n, "right")].map((x) =>
          r.read(x, scope)
        ),
      }
    case "conditional_expression": {
      const [yes, , no] = kids(n)
      return { is: "either", options: [r.read(yes, scope), r.read(no, scope)] }
    }
    case "lambda":
      return {
        is: "function",
        gives: r.read(child(n, "body"), [...scope, scopeOf(n)!]),
        params: params(n),
      }
    case "decorated_definition":
      return r.read(undecorated(n), scope)
    case "function_definition": {
      const last = kids(child(n, "body")).at(-1)
      const given = last?.type === "return_statement" ? kids(last)[0] : null
      const inside = [...scope, scopeOf(n)!]
      return {
        is: "function",
        gives: given ? r.read(given, inside) : null,
        params: params(n),
      }
    }
    case "binary_operator": {
      if (child(n, "operator")?.text !== "+") return undefined
      const sides = [child(n, "left"), child(n, "right")]
      return { is: "joined", parts: sides.map((x) => r.read(x, scope)) }
    }
    case "class_definition":
      return { is: "class", shape: shape(n, scope, r) }
  }
}

function imports(n: Node, { facts }: Reader) {
  const line = lineOf(n)
  const add = (local: string, spec: string, name: string) => {
    facts.imports[local] = { spec, name, typeOnly: false, line }
    facts.exports[local] = local
  }
  const from = child(n, "module_name")
  if (from) facts.specs.push({ spec: from.text, line, typeOnly: false })
  for (const c of kids(n)) {
    if (c.id === from?.id) continue
    const spec = c.type === "aliased_import" ? child(c, "name")!.text : c.text
    const alias = child(c, "alias")?.text
    if (c.type === "wildcard_import") {
      facts.reexports.push({ spec: from!.text, name: "*", as: "*", line })
    } else if (from) add(alias ?? spec, from.text, spec)
    else {
      facts.specs.push({ spec, line, typeOnly: false })
      facts.bare.push({ spec, line })
      // `import a.b` makes `a` known, and runs both.
      if (alias) add(alias, spec, "*")
      else add(spec.split(".")[0], spec.split(".")[0], "*")
    }
  }
}

function file(root: Node, r: Reader) {
  const { facts } = r
  const declare = (name: string, n: Node, v: Node | null) => {
    facts.exports[name] = name
    if (v) {
      const now = r.read(v, [])
      const old = facts.values[name]
      // `try: import a … except: a = None` and the like: it is one of these.
      facts.values[name] = old ? { is: "either", options: [old, now] } : now
    }
    r.walk(name, n)
  }
  const statement = (s: Node) => {
    const all = assigned(s)
    const d = undecorated(s)
    if (/^import(_from)?_statement$/.test(s.type)) imports(s, r)
    else if (all.length) all.forEach((a) => declare(a.name, s, a.value))
    else if (/^(class|function)_definition$/.test(d.type)) {
      declare(child(d, "name")?.text ?? "", s, d)
    } else if (/^(if|try|with)_statement$|_clause$|^block$/.test(s.type)) {
      kids(s).forEach(statement)
    } else r.walk(MODULE, s)
  }
  kids(root).forEach(statement)
}

export const python: Grammar = {
  parser: "python",
  value,
  file,
  functionName: (n) =>
    n.type === "function_definition" ? (child(n, "name")?.text ?? null) : null,
  scope: scopeOf,
  calls: /^call$/,
  names: /^(identifier|attribute|subscript)$/,
  classes: /^class_definition$/,
  strings: /^(string|concatenated_string)$/,
  skip: /^(comment|type|import_statement|import_from_statement)$/,
  requests: /^(requests|httpx|aiohttp|urllib3?|urllib\.request)(\.|$)/,
  env: (v) => {
    const key =
      v.is === "call" && v.callee.is === "member"
        ? { of: v.callee, name: v.args[0]?.is === "text" ? v.args[0].text : "" }
        : v.is === "member"
          ? { of: v.of, name: v.name }
          : null
    if (!key || !/^[A-Z][A-Z\d_]+$/.test(key.name)) return null
    let of: Value = key.of
    if (of.is === "member" && of.name === "get") of = of.of
    return of.is === "member" && /^(environ|getenv)$/.test(of.name)
      ? key.name
      : null
  },
}
