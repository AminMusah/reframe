import { MODULE } from "./facts"
import {
  cut,
  literal,
  member,
  operator,
  pieces,
  typeOf,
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
import { annotations, GLOBAL, named } from "./annotations"
import type { Entry, Member, Shape, Value } from "./value"

const TYPE = /^(class|interface|trait|enum)_declaration$|^anonymous_class$/
const FUNCTION =
  /^(function_definition|method_declaration|anonymous_function(_creation_expression)?|arrow_function)$/

const of = (n: Node | null, type: RegExp) =>
  kids(n).filter((c) => type.test(c.type))
const marks = (n: Node, scope: Scope, r: Reader) => {
  const before = n.previousSibling
  const doc = before?.type === "comment" ? before : null
  return [
    ...(doc?.text.startsWith("/**") ? annotations(doc.text, lineOf(doc)) : []),
    ...kids(child(n, "attributes")).flatMap((g) =>
      kids(g).map((a) => r.read(a, scope))
    ),
  ]
}

function args(n: Node | null, scope: Scope, r: Reader): Value[] {
  const named = kids(n).filter((a) => child(a, "name"))
  return withNames(
    kids(n)
      .filter((a) => !child(a, "name"))
      .map((a) => r.read(a.type === "argument" ? kids(a)[0] : a, scope)),
    named.map((a) => [child(a, "name")!.text, r.read(kids(a).at(-1), scope), a])
  )
}

function shape(n: Node, scope: Scope, r: Reader): Shape {
  const bases = of(n, /^base_clause$/).flatMap((b) => kids(b))
  const members: Member[] = []
  for (const m of kids(child(n, "body"))) {
    const line = lineOf(m)
    const type = typeOf(child(m, "type"))
    if (m.type === "use_declaration") bases.push(...of(m, /name$/))
    for (const p of of(m, /^property_element$/)) {
      const given = child(p, "default_value")
      members.push({
        name: (kids(p)[0]?.text ?? "").replace(/^\$/, ""),
        line,
        type,
        marks: marks(m, scope, r),
        value: given && r.read(given, scope),
        ...(of(m, /^static_modifier$/).length && { fixed: true as const }),
      })
    }
    for (const c of of(m, /^const_element$/)) {
      const [name, v] = kids(c)
      const value = r.read(v, scope)
      members.push({
        name: name.text,
        line,
        type,
        marks: [],
        value,
        fixed: true,
      })
    }
    if (m.type !== "method_declaration") continue
    const name = child(m, "name")?.text ?? ""
    // `__construct(private string $name)` declares a field as well.
    for (const p of of(
      child(m, "parameters"),
      /^property_promotion_parameter$/
    )) {
      members.push({
        name: (child(p, "name")?.text ?? "").replace(/^\$/, ""),
        line: lineOf(p),
        type: typeOf(child(p, "type")),
        marks: marks(p, scope, r),
        value: null,
      })
    }
    const value = r.read(m, scope)
    members.push({
      name,
      line,
      type: null,
      marks: marks(m, scope, r),
      value,
      fixed: true,
    })
  }
  const kind = /^(enum|interface)/.exec(n.type)?.[0] as Shape["kind"]
  return {
    name: child(n, "name")?.text ?? "",
    line: lineOf(n),
    bases: bases.map((b) => r.read(b, scope)),
    marks: marks(n, scope, r),
    members,
    ...(kind && { kind }),
  }
}

function locals(n: Node): Names | null {
  if (!FUNCTION.test(n.type)) return null
  const names = new Map<string, Given>()
  const call = n.parent?.type === "argument" ? n.parent.parent?.parent : null
  const from = call && /call_expression$/.test(call.type) ? call : null
  for (const p of kids(child(n, "parameters"))) {
    const type = child(p, "type")
    const made = type && (kids(type)[0] ?? type)
    names.set(
      child(p, "name")?.text ?? "",
      from
        ? { from, ...(made && { made }) }
        : made && /name$/.test(made.type)
          ? { made }
          : null
    )
  }
  const look = (s: Node) => {
    if (s.type === "assignment_expression") {
      const left = child(s, "left")
      const value = child(s, "right")
      if (left?.type === "variable_name" && value) {
        names.set(left.text, names.has(left.text) ? null : { value })
      }
    } else if (s.type === "foreach_statement") {
      const [all, one] = kids(s)
      if (one?.type === "variable_name") names.set(one.text, { each: all })
      kids(child(s, "body")).forEach(look)
    } else if (/_(statement|clause)$/.test(s.type)) kids(s).forEach(look)
  }
  kids(child(n, "body")).forEach(look)
  return names
}

function value(n: Node, scope: Scope, r: Reader): Value | undefined {
  const call = (callee: Value, list: Node | null): Value => ({
    is: "call",
    callee,
    args: args(list, scope, r),
    line: lineOf(n),
  })
  const on = (object: string) =>
    member(r.read(child(n, object), scope), child(n, "name")?.text ?? "")
  switch (n.type) {
    case "parenthesized_expression":
    case "named_type":
    case "optional_type":
    case "expression_statement":
    case "clone_expression":
      return r.read(kids(n)[0], scope)
    case "cast_expression":
      return r.read(child(n, "value"), scope)
    case "string":
    case "encapsed_string":
    case "heredoc":
    case "nowdoc":
    case "nowdoc_body":
      return pieces(
        n,
        /content$|escape|nowdoc_(body|string)$/,
        /^heredoc_(start|end)$/,
        scope,
        r
      )
    case "name":
      return { is: "name", name: n.text }
    case "variable_name":
      return { is: "name", name: n.text, local: true }
    case "qualified_name": {
      return named(n.text)
    }
    case "function_call_expression":
      return call(r.read(child(n, "function"), scope), child(n, "arguments"))
    case "member_call_expression":
    case "nullsafe_member_call_expression":
      return call(on("object"), child(n, "arguments"))
    case "scoped_call_expression":
      return call(on("scope"), child(n, "arguments"))
    case "member_access_expression":
      return on("object")
    case "subscript_expression": {
      const [list, key] = kids(n)
      const name = key && r.read(key, scope)
      return name?.is === "text"
        ? member(r.read(list, scope), name.text)
        : undefined
    }
    case "class_constant_access_expression": {
      const [type, name] = kids(n)
      const from = r.read(type, scope)
      return name?.text === "class" ? from : member(from, name?.text ?? "")
    }
    case "object_creation_expression": {
      const [type, list] = kids(n)
      return call(r.read(type, scope), list ?? null)
    }
    case "attribute":
      return call(r.read(kids(n)[0], scope), child(n, "parameters"))
    case "array_creation_expression": {
      const all = kids(n).map((e) => kids(e))
      if (!all.some((e) => e.length > 1)) {
        return { is: "list", items: all.map(([v]) => r.read(v, scope)) }
      }
      const entries: Entry[] = []
      const spreads: Value[] = []
      for (const [k, v] of all) {
        const key = v && r.read(k, scope)
        if (key?.is === "text") {
          entries.push({
            key: key.text,
            value: r.read(v, scope),
            line: lineOf(k),
          })
        } else spreads.push({ is: "opaque", what: "a computed name" })
      }
      return { is: "record", entries, spreads }
    }
  }
  if (FUNCTION.test(n.type)) {
    const body = child(n, "body")
    const last = kids(body).at(-1)
    const given =
      n.type === "arrow_function"
        ? body
        : last?.type === "return_statement"
          ? kids(last)[0]
          : null
    const inside = [...scope, locals(n)!]
    return { is: "function", gives: given ? r.read(given, inside) : null }
  }
  if (TYPE.test(n.type)) return { is: "class", shape: shape(n, scope, r) }
  return literal(n) ?? operator(n, scope, r)
}

function file(root: Node, r: Reader) {
  const { facts } = r
  facts.space = ""
  const imports = (path: string, alias: string | undefined, line: number) => {
    const [spec, name] = cut(path.replace(/^\\/, ""), "\\")
    const from = spec || GLOBAL
    facts.imports[alias ?? name] = { spec: from, name, typeOnly: false, line }
    facts.specs.push({ spec: from, line, typeOnly: false })
  }
  const look = (n: Node) => {
    if (n.type === "namespace_definition") {
      facts.space = child(n, "name")?.text ?? ""
      kids(child(n, "body")).forEach(look)
    } else if (n.type === "namespace_use_declaration") {
      const group = child(n, "body")
      const prefix = group ? `${kids(n)[0].text}\\` : ""
      for (const c of kids(group ?? n)) {
        const path = kids(c)[0]
        if (path)
          imports(prefix + path.text, child(c, "alias")?.text, lineOf(c))
      }
    } else if (TYPE.test(n.type) || n.type === "function_definition") {
      const name = child(n, "name")?.text ?? ""
      facts.exports[name] = name
      facts.values[name] = r.read(n, [])
      r.walk(name, n)
    } else {
      // A settings file is nothing but `return [ … ];`.
      if (n.type === "return_statement" && kids(n)[0]) {
        facts.exports.return = "return"
        facts.values.return = r.read(kids(n)[0], [])
      }
      r.walk(MODULE, n)
    }
  }
  kids(root).forEach(look)
  facts.opens = [facts.space]
}

export const php: Grammar = {
  parser: "php",
  value,
  file,
  scope: locals,
  functionName: (n) =>
    n.type === "method_declaration" ? (child(n, "name")?.text ?? null) : null,
  calls:
    /^((nullsafe_)?member_call|scoped_call|function_call|object_creation)_expression$|^attribute$/,
  names:
    /^(name|variable_name|qualified_name|member_access_expression|class_constant_access_expression)$/,
  classes: TYPE,
  strings: /^(string|encapsed_string|heredoc|nowdoc)$/,
  skip: /^(comment|php_tag|namespace_use_declaration|text)$/,
  requests: /^(GuzzleHttp|Symfony\\.*HttpClient)(\\|$)/,
  env: (v) => {
    const a = v.is === "call" ? v.args[0] : undefined
    return v.is === "call" &&
      v.callee.is === "name" &&
      /^(env|getenv)$/.test(v.callee.name) &&
      a?.is === "text"
      ? a.text
      : null
  },
}
