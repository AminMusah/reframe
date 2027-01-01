import { MODULE } from "./facts"
import {
  cut,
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

const TYPE = /^(class|interface|enum|record|annotation_type)_declaration$/

const modifiers = (n: Node) =>
  kids(n.namedChildren.find((c) => c?.type === "modifiers") ?? null)
const has = (n: Node, word: string) =>
  new RegExp(`\\b${word}\\b`).test(
    n.namedChildren
      .find((c) => c?.type === "modifiers")
      ?.children.filter((c) => c && !c.isNamed)
      .map((c) => c!.text)
      .join(" ") ?? ""
  )
const marks = (n: Node, scope: Scope, r: Reader) =>
  modifiers(n)
    .filter((m) => /annotation$/.test(m.type))
    .map((m) => r.read(m, scope))

function args(n: Node | null, scope: Scope, r: Reader): Value[] {
  const named = kids(n).filter((a) => a.type === "element_value_pair")
  return withNames(
    kids(n)
      .filter((a) => a.type !== "element_value_pair")
      .map((a) => r.read(a, scope)),
    named.map((a) => [
      child(a, "key")?.text ?? "",
      r.read(child(a, "value"), scope),
      a,
    ])
  )
}

function shape(n: Node, scope: Scope, r: Reader): Shape {
  const inside = [...scope, fields(child(n, "body"))]
  const getters: Member[] = []
  const members = kids(child(n, "body")).flatMap((m): Member[] => {
    const line = lineOf(m)
    if (m.type === "field_declaration" || m.type === "constant_declaration") {
      const fixed = has(m, "static") || has(m, "transient") || m.type[0] === "c"
      return kids(m)
        .filter((d) => d.type === "variable_declarator")
        .map((d) => ({
          name: child(d, "name")?.text ?? "",
          line: lineOf(d),
          type: typeOf(child(m, "type")),
          marks: marks(m, scope, r),
          value: child(d, "value") && r.read(child(d, "value"), inside),
          ...(fixed && { fixed }),
        }))
    }
    if (m.type !== "method_declaration") return []
    const on = marks(m, scope, r)
    const name = child(m, "name")?.text ?? ""
    // `@Id public Long getId()`: what is written on a getter is about its field.
    const field = /^(get|is)([A-Z].*)$/.exec(name)?.[2]
    if (on.length && field) {
      getters.push({
        name: field[0].toLowerCase() + field.slice(1),
        line,
        type: typeOf(child(m, "type")),
        marks: on,
        value: null,
        getter: true,
      })
    }
    return []
  })
  // A getter's annotations belong to the field of the same name.
  for (const g of getters) {
    const field = members.find((m) => m.name === g.name)
    if (field) field.marks.push(...g.marks)
    else members.push(g)
  }
  const params = n.type === "record_declaration" ? child(n, "parameters") : null
  for (const p of kids(params)) {
    members.push({
      name: child(p, "name")?.text ?? "",
      line: lineOf(p),
      type: typeOf(child(p, "type")),
      marks: marks(p, scope, r),
      value: null,
    })
  }
  const kind = /^(enum|interface)/.exec(n.type)?.[0] as Shape["kind"]
  return {
    name: child(n, "name")?.text ?? "",
    line: lineOf(child(n, "name") ?? n),
    bases: [
      ...kids(child(n, "superclass")),
      // What an interface is built on; a class only promises to be like one.
      ...of(n, "extends_interfaces").flatMap(kids).flatMap(kids),
    ].map((b) => ({
      is: "call",
      callee: r.read(b, scope),
      args: [],
      types: typesOf(b).map((t) => r.read(t, scope)),
      line: lineOf(b),
    })),
    marks: marks(n, scope, r),
    members,
    ...(kind && { kind }),
  }
}

function fields(body: Node | null): Names {
  const names = new Map<string, Given>()
  for (const m of kids(body)) {
    if (!/^(field|constant)_declaration$/.test(m.type)) continue
    for (const d of kids(m)) {
      if (d.type !== "variable_declarator") continue
      const value = child(d, "value")
      const type = child(m, "type")
      const given =
        value && has(m, "static") ? { value } : type && { made: type }
      names.set(child(d, "name")?.text ?? "", given)
    }
  }
  return names
}

function locals(n: Node): Names | null {
  if (/^(class|interface|enum|record)_body$/.test(n.type)) return fields(n)
  if (!/^(method|constructor)_declaration$|^lambda_expression$/.test(n.type)) {
    return null
  }
  const names = new Map<string, Given>()
  const params = child(n, "parameters")
  if (params?.type === "identifier") names.set(params.text, null)
  for (const p of kids(params)) {
    const type = child(p, "type")
    names.set(child(p, "name")?.text ?? p.text, type && { made: type })
  }
  const look = (s: Node) => {
    if (s.type === "local_variable_declaration") {
      const type = child(s, "type")
      for (const d of kids(s)) {
        if (d.type !== "variable_declarator") continue
        const value = child(d, "value")
        const plain =
          type && type.text !== "var" && !/^(String)$/.test(type.text)
        names.set(
          child(d, "name")?.text ?? "",
          plain ? { made: type } : value && { value }
        )
      }
    } else if (
      /_statement$|_clause$|^(block|resource_specification)$/.test(s.type)
    ) {
      kids(s).forEach(look)
    }
  }
  kids(child(n, "body")).forEach(look)
  return names
}

function value(n: Node, scope: Scope, r: Reader): Value | undefined {
  const call = (callee: Value, list: Node | null, types?: Node[]): Value => ({
    is: "call",
    callee,
    args: args(list, scope, r),
    types: types?.map((t) => r.read(t, scope)),
    line: lineOf(n),
  })
  switch (n.type) {
    case "parenthesized_expression":
    case "generic_type":
    case "class_literal":
      return r.read(kids(n)[0], scope)
    case "cast_expression":
      return r.read(child(n, "value"), scope)
    case "string_literal":
      return pieces(n, /./, /^$/, scope, r)
    case "identifier":
    case "type_identifier":
      return { is: "name", name: n.text }
    case "this":
      return { is: "name", name: "this", local: true }
    case "scoped_identifier":
    case "scoped_type_identifier": {
      const [of, name] = kids(n)
      return member(r.read(of, scope), name?.text ?? "")
    }
    case "field_access": {
      const of = child(n, "object")
      const field = child(n, "field")
      return of?.type === "this"
        ? r.read(field, scope)
        : member(r.read(of, scope), field?.text ?? "")
    }
    case "method_invocation": {
      const of = child(n, "object")
      const name = child(n, "name")?.text ?? ""
      const callee: Value = of
        ? member(r.read(of, scope), name)
        : { is: "name", name }
      return call(callee, child(n, "arguments"))
    }
    case "object_creation_expression": {
      const type = child(n, "type")
      const types = type ? typesOf(type) : []
      return call(r.read(type, scope), child(n, "arguments"), types)
    }
    case "annotation":
    case "marker_annotation":
      return call(r.read(child(n, "name"), scope), child(n, "arguments"))
    case "element_value_array_initializer":
    case "array_initializer":
      return { is: "list", items: kids(n).map((x) => r.read(x, scope)) }
    case "lambda_expression":
      return { is: "function", gives: null }
  }
  if (TYPE.test(n.type)) return { is: "class", shape: shape(n, scope, r) }
  return literal(n) ?? operator(n, scope, r)
}

function file(root: Node, r: Reader) {
  const { facts } = r
  facts.space = ""
  facts.opens = []
  const declare = (n: Node, outer: boolean) => {
    const name = child(n, "name")?.text ?? ""
    facts.exports[name] = name
    facts.values[name] = r.read(n, [])
    if (outer) r.walk(name, n)
    else r.note(name, n)
    for (const c of kids(child(n, "body")))
      if (TYPE.test(c.type)) declare(c, false)
  }
  for (const n of kids(root)) {
    const line = lineOf(n)
    if (n.type === "package_declaration") {
      facts.space = kids(n).at(-1)?.text ?? ""
    } else if (n.type === "import_declaration") {
      const path = kids(n).find((c) => /identifier$/.test(c.type))?.text ?? ""
      if (kids(n).some((c) => c.type === "asterisk")) {
        facts.opens.push(path)
        facts.specs.push({ spec: path, line, typeOnly: false })
        continue
      }
      let [spec, name] = cut(path, ".")
      // `import static a.B.c` brings in a part of B.
      if (n.children.some((c) => c?.text === "static"))
        [spec, name] = cut(spec, ".")
      facts.imports[name] = { spec, name, typeOnly: false, line }
      facts.specs.push({ spec, line, typeOnly: false })
    } else if (TYPE.test(n.type)) declare(n, true)
    else r.walk(MODULE, n)
  }
  facts.opens.unshift(facts.space)
}

export const java: Grammar = {
  parser: "java",
  value,
  file,
  scope: locals,
  typesOf,
  functionName: (n) =>
    n.type === "method_declaration" ? (child(n, "name")?.text ?? null) : null,
  calls:
    /^(method_invocation|object_creation_expression|(marker_)?annotation)$/,
  names:
    /^(identifier|type_identifier|field_access|scoped_identifier|scoped_type_identifier)$/,
  classes: TYPE,
  strings: /^string_literal$/,
  skip: /comment$|^(import|package)_declaration$/,
  requests:
    /^(java\.net\.http|okhttp3|org\.apache\.http|org\.springframework\.web\.(client|reactive\.function\.client))(\.|$)/,
  env: (v) => {
    const a = v.is === "call" ? v.args[0] : undefined
    return v.is === "call" &&
      v.callee.is === "member" &&
      v.callee.name === "getenv" &&
      a?.is === "text"
      ? a.text
      : null
  },
}
