import { posix } from "node:path"

import { literal, member, operator, pieces, typeOf } from "./common"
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

const fieldsOf = (n: Node, field: string) =>
  n.childrenForFieldName(field).filter((c): c is Node => !!c)

/** What is written behind a field: `gorm:"size:9"`. */
function tags(n: Node | null): Value[] {
  const text = n?.text.replace(/^[`"]|[`"]$/g, "") ?? ""
  return [...text.matchAll(/(\w+):"((?:[^"\\]|\\.)*)"/g)].map(
    ([, key, value]) => ({
      is: "call",
      callee: { is: "module", spec: `tag:${key}` },
      args: [{ is: "text", text: value }],
      line: lineOf(n!),
    })
  )
}

function shape(name: string, n: Node, scope: Scope, r: Reader): Shape {
  const bases: Value[] = []
  const members: Member[] = []
  for (const f of kids(kids(n)[0])) {
    const type = child(f, "type")
    const names = fieldsOf(f, "name")
    const marks = tags(child(f, "tag"))
    if (!names.length) bases.push(r.read(type, scope))
    for (const x of names) {
      const line = lineOf(x)
      members.push({
        name: x.text,
        line,
        type: typeOf(type),
        marks,
        value: null,
      })
    }
  }
  return {
    name,
    line: lineOf(n),
    // A struct is what its fields' tags say it is, and so is one around it.
    bases: [...bases, ...members.flatMap((m) => m.marks)],
    marks: [],
    members,
  }
}

function locals(n: Node): Names | null {
  if (
    !/^(function_declaration|method_declaration|func_literal)$/.test(n.type)
  ) {
    return null
  }
  const names = new Map<string, Given>()
  for (const list of [child(n, "receiver"), child(n, "parameters")]) {
    for (const p of kids(list)) {
      const type = child(p, "type")
      for (const x of fieldsOf(p, "name"))
        names.set(x.text, type && { made: type })
    }
  }
  const look = (s: Node) => {
    if (s.type === "short_var_declaration") {
      const left = kids(child(s, "left"))
      const right = kids(child(s, "right"))
      left.forEach((x, i) => {
        // `db, err := open()`: the first one is what was asked for.
        const value =
          right.length === left.length ? right[i] : i ? null : right[0]
        names.set(x.text, value && !names.has(x.text) ? { value } : null)
      })
    } else if (s.type === "var_spec") {
      const type = child(s, "type")
      const values = kids(child(s, "value"))
      fieldsOf(s, "name").forEach((x, i) => {
        names.set(
          x.text,
          type ? { made: type } : values[i] ? { value: values[i] } : null
        )
      })
    } else if (
      /_statement$|_declaration$|^(block|statement_list|var_spec_list)$/.test(
        s.type
      )
    ) {
      kids(s).forEach(look)
    }
  }
  kids(child(n, "body")).forEach(look)
  return names
}

function value(n: Node, scope: Scope, r: Reader): Value | undefined {
  switch (n.type) {
    case "parenthesized_expression":
    case "pointer_type":
    case "slice_type":
    case "generic_type":
    case "literal_element":
      return r.read(kids(n)[0], scope)
    case "unary_expression":
      return r.read(child(n, "operand"), scope)
    case "interpreted_string_literal":
    case "raw_string_literal":
      return pieces(n, /./, /^$/, scope, r)
    case "identifier":
    case "type_identifier":
    case "package_identifier":
      return { is: "name", name: n.text }
    case "qualified_type":
      return member(
        r.read(child(n, "package"), scope),
        child(n, "name")?.text ?? ""
      )
    case "selector_expression":
      return member(
        r.read(child(n, "operand"), scope),
        child(n, "field")?.text ?? ""
      )
    case "call_expression":
      return {
        is: "call",
        callee: r.read(child(n, "function"), scope),
        args: kids(child(n, "arguments")).map((a) => r.read(a, scope)),
        line: lineOf(n),
      }
    case "composite_literal": {
      const entries = kids(child(n, "body")).flatMap((e) =>
        e.type === "keyed_element"
          ? [
              {
                key: child(e, "key")?.text ?? "",
                value: r.read(child(e, "value"), scope),
                line: lineOf(e),
              },
            ]
          : []
      )
      return {
        is: "call",
        callee: r.read(child(n, "type"), scope),
        args: [{ is: "record", entries, spreads: [] }],
        line: lineOf(n),
      }
    }
    case "struct_type":
      return { is: "class", shape: shape("", n, scope, r) }
  }
  return literal(n) ?? operator(n, scope, r)
}

/** `github.com/jackc/pgx/v5` is called pgx. */
const called = (path: string) =>
  path
    .replace(/\/v\d+$/, "")
    .split("/")
    .at(-1)!
    .replace(/\.v\d+$/, "")
    .replace(/^go-|-go$/g, "")

/** `*gorm.DB` → something of that type, when a package is named. */
function ofLibrary(type: Node | null, r: Reader): Value | null {
  const named = type?.type === "pointer_type" ? kids(type)[0] : type
  return named?.type === "qualified_type"
    ? { is: "call", callee: r.read(named, []), args: [], line: lineOf(named) }
    : null
}

function file(root: Node, r: Reader) {
  const { facts } = r
  facts.space = posix.dirname(facts.path)
  facts.opens = [facts.space]
  const give = (name: string, v: Value | null) => {
    facts.exports[name] = name
    if (v) facts.values[name] = v
  }
  const methods: Node[] = []
  const look = (n: Node) => {
    if (n.type === "import_spec") {
      const spec = child(n, "path")?.text.slice(1, -1) ?? ""
      const alias = child(n, "name")?.text
      const line = lineOf(n)
      facts.specs.push({ spec, line, typeOnly: false })
      if (alias === ".") facts.opens!.push(spec)
      else if (alias !== "_") {
        facts.imports[alias ?? called(spec)] = {
          spec,
          name: "*",
          typeOnly: false,
          line,
        }
      }
    } else if (n.type === "type_spec") {
      const name = child(n, "name")?.text ?? ""
      const type = child(n, "type")
      if (type?.type === "struct_type") {
        give(name, { is: "class", shape: shape(name, type, [], r) })
      } else give(name, r.read(type, []))
      r.walk(name, n)
      const v = facts.values[name]
      if (v?.is === "class") r.note(name, n).classes.push(v.shape)
    } else if (n.type === "const_spec" || n.type === "var_spec") {
      const values = kids(child(n, "value"))
      const type = ofLibrary(child(n, "type"), r)
      fieldsOf(n, "name").forEach((x, i) => {
        give(x.text, values[i] ? r.read(values[i], []) : type)
        r.walk(x.text, n)
      })
    } else if (n.type === "function_declaration") {
      const name = child(n, "name")?.text ?? ""
      // `func Open() (*gorm.DB, error)`: the first one is what was asked for.
      const result = child(n, "result")
      const first = result?.type === "parameter_list" ? kids(result)[0] : null
      const gives = ofLibrary(first ? child(first, "type") : result, r)
      give(name, gives && { is: "function", gives })
      r.walk(name, n)
    } else if (n.type === "method_declaration") methods.push(n)
    else kids(n).forEach(look)
  }
  kids(root).forEach(look)
  for (const n of methods) {
    const on = typeOf(child(kids(child(n, "receiver"))[0], "type"))?.name ?? ""
    const name = child(n, "name")?.text ?? ""
    r.walk(`${on}.${name}`, n)
    // A method with nothing but `return "orders"` states a fact.
    const [body] = kids(child(n, "body"))
    const last = body?.type === "statement_list" ? kids(body)[0] : body
    if (last?.type !== "return_statement") continue
    const gives = r.read(kids(kids(last)[0])[0], [])
    const v = Object.hasOwn(facts.values, on) ? facts.values[on] : null
    if (v?.is === "class") {
      const value: Value = { is: "function", gives }
      const line = lineOf(n)
      v.shape.members.push({
        name,
        line,
        type: null,
        marks: [],
        value,
        fixed: true,
      })
    }
  }
}

export const go: Grammar = {
  parser: "go",
  value,
  file,
  scope: locals,
  functionName: (n) => child(n, "name")?.text ?? null,
  calls: /^(call_expression|composite_literal)$/,
  names:
    /^(identifier|type_identifier|package_identifier|selector_expression|qualified_type)$/,
  classes: /^$/,
  strings: /^(interpreted|raw)_string_literal$/,
  skip: /^(comment|import_declaration|package_clause)$/,
  requests: /^(net\/http|github\.com\/go-resty\/.*)$/,
  env: (v) => {
    const a = v.is === "call" ? v.args[0] : undefined
    return v.is === "call" &&
      v.callee.is === "member" &&
      /^(Getenv|LookupEnv)$/.test(v.callee.name) &&
      a?.is === "text"
      ? a.text
      : null
  },
}
