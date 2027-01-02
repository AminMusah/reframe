import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import type {
  Node,
  Parser as TreeParser,
} from "@vscode/tree-sitter-wasm/wasm/web-tree-sitter"

import {
  declIn,
  emptyFacts,
  MODULE,
  noteCall,
  noteText,
  type Decl,
  type FileFacts,
} from "./facts"
import type { Value } from "./value"

/**
 * Everything languages have in common once they are a syntax tree. A language
 * adds a Grammar: how its nodes read as Values, and what a file declares.
 */

export type { Node }

/**
 * What a name in a function is: a value, something of a type (`Order o`), or
 * what a call hands to the function it was given (`table(t => t.text())`).
 */
export type Given =
  | { value: Node }
  | { made: Node }
  /** One of these, each in turn. */
  | { each: Node }
  | { from: Node; made?: Node }
  | null
/** The names of surrounding functions, and what each was given there. */
export type Names = ReadonlyMap<string, Given>
export type Scope = readonly Names[]

export type Reader = {
  read: (n: Node | null | undefined, scope: Scope) => Value
  /** Everything a declaration does, found in any part of it. */
  walk: (owner: string, n: Node | null, scope?: Scope) => void
  /** Only that a declaration is there; what it does is walked elsewhere. */
  note: (name: string, n: Node) => Decl
  facts: FileFacts
}

export type Grammar = {
  /** Name of the parser in `@vscode/tree-sitter-wasm`. */
  parser: string
  /** What an expression says; undefined when it has no meaning here. */
  value: (n: Node, scope: Scope, r: Reader) => Value | undefined
  /** Node types that `value` is asked about while walking. */
  calls: RegExp
  names: RegExp
  classes: RegExp
  strings: RegExp
  /** Types and comments: nothing in them runs. */
  skip: RegExp
  /** The names a function brings into scope. */
  scope: (n: Node) => Names | null
  /** `List<Order>` → [Order] */
  typesOf?: (n: Node) => Node[]
  /** The name of a function that has one. */
  functionName?: (n: Node) => string | null
  /** Fills in imports, exports, declarations and values. */
  file: (root: Node, r: Reader) => void
  /** `os.environ["KEY"]` → KEY */
  env: (v: Value) => string | null
  /** The same code without what the parser is too old for. */
  older?: (text: string) => string
  /** Modules that make web requests. */
  requests: RegExp
}

const lineOf = (n: Node) => n.startPosition.row + 1
export { lineOf }

export const kids = (n: Node | null | undefined): Node[] =>
  n ? n.namedChildren.filter((c): c is Node => !!c && !c.isExtra) : []

export const child = (n: Node | null | undefined, field: string) =>
  n?.childForFieldName(field) ?? null

const require = createRequire(import.meta.url)
const parsers = new Map<string, TreeParser>()
const loading = new Map<string, Promise<void>>()
let started: Promise<void> | undefined

/** Each parser is loaded once, however many scans ask for it at a time. */
export function loadParser(name: string): Promise<void> {
  const load = async () => {
    const lib = require("@vscode/tree-sitter-wasm")
    await (started ??= lib.Parser.init())
    const file = require.resolve(
      `@vscode/tree-sitter-wasm/wasm/tree-sitter-${name}.wasm`
    )
    const parser: TreeParser = new lib.Parser()
    parser.setLanguage(await lib.Language.load(await readFile(file)))
    parsers.set(name, parser)
  }
  const now = loading.get(name) ?? load()
  loading.set(name, now)
  return now
}

const ABOUT_TYPES =
  /^(type_argument(s|_list)|base_list|typeof_expression|class_literal|generic_(name|type)|nullable_type|array_type)$/
/**
 * A type is written here, so a variable of that name is not what is meant:
 * `DbSet<Order> Order` has both.
 */
const isType = (n: Node) =>
  n.type === "type_identifier" ||
  ABOUT_TYPES.test(n.parent?.type ?? "") ||
  child(n.parent, "type")?.id === n.id

/** `a.b.c` → root a, path [b, c]; null when it does not start at a name. */
function chain(
  v: Value
): { root: Value & { is: "name" }; path: string[] } | null {
  const path: string[] = []
  while (v.is === "member") {
    path.unshift(v.name)
    v = v.of
  }
  return v.is === "name" ? { root: v, path } : null
}

export function readTree(g: Grammar, path: string, text: string): FileFacts {
  const parser = parsers.get(g.parser)
  if (!parser) {
    throw new Error(
      `The ${g.parser} parser is not loaded. Call loadLanguages() in syntax/index.ts before scan().`
    )
  }
  let tree = parser.parse(text)!
  if (tree.rootNode.hasError && g.older) {
    const again = parser.parse(g.older(text))!
    const [worse, better] = again.rootNode.hasError
      ? [again, tree]
      : [tree, again]
    worse.delete()
    tree = better
  }
  const facts = emptyFacts(path, tree.rootNode.hasError)
  const known = new Map<number, Value>()
  /** What names are being followed to right now. */
  const open = new Set<number>()
  /** Something of a type, as if it had just been made. */
  const made = (type: Node, scope: Scope): Value => ({
    is: "call",
    callee: r.read(type, scope),
    args: [],
    types: g.typesOf?.(type).map((t) => r.read(t, scope)),
    line: lineOf(type),
  })
  const r: Reader = {
    facts,
    read: (n, scope) => {
      if (!n) return { is: "opaque", what: "nothing" }
      const old = known.get(n.id)
      if (old) return old
      const name =
        g.names.test(n.type) &&
        (n.namedChildCount === 0 || n.type === "variable_name")
          ? n.text
          : null
      const type = name !== null && scope.length > 0 && isType(n)
      for (let i = scope.length - 1; name !== null && i >= 0; i--) {
        const was = scope[i].get(name)
        if (was === undefined || (was && type)) continue
        const v: Value = { is: "name", name, local: true }
        const to = was && ("from" in was ? was.from : Object.values(was)[0])
        // `key = key.strip()`: inside, it is what it was before. Values never
        // contain themselves, so whoever walks through one gets to an end.
        if (!to || open.has(to.id)) return v
        open.add(to.id)
        const around = scope.slice(0, i + 1)
        if ("from" in was) {
          const by = g.value(was.from, around, r)
          // Without what it is handed: that is where this name comes from.
          const type = was.made && made(was.made, around)
          const options = [by, type].filter((x) => x?.is === "call")
          if (options.length) v.means = { is: "either", options }
        } else if ("made" in was) v.means = made(was.made, around)
        else if ("each" in was) {
          const all = r.read(was.each, around)
          if (all.is === "list") v.means = { is: "either", options: all.items }
        } else v.means = r.read(was.value, around)
        open.delete(to.id)
        known.set(n.id, v)
        return v
      }
      const v = g.value(n, scope, r) ?? { is: "opaque", what: n.type }
      known.set(n.id, v)
      return v
    },
    note: (name, n) => declIn(facts, name, lineOf(n)),
    walk: (name, n, scope = []) => {
      if (n) visit(n, declIn(facts, name, lineOf(n)), scope, false, "")
    },
  }
  const visit = (
    n: Node,
    owner: Decl,
    scope: Scope,
    called: boolean,
    by: string
  ) => {
    if (g.skip.test(n.type)) return
    const line = lineOf(n)
    const names = g.scope(n)
    if (names) {
      scope = [...scope, names]
      called = false
      by = g.functionName?.(n) ?? by
    }
    if (g.strings.test(n.type)) {
      const v = r.read(n, scope)
      const text =
        v.is === "text"
          ? v.text
          : v.is === "joined"
            ? v.parts.map((p) => (p.is === "text" ? p.text : " ? ")).join("")
            : ""
      if (text) noteText(text, line, called, owner, facts, by)
    }
    const isCall = g.calls.test(n.type)
    if (isCall || g.names.test(n.type)) {
      const v = r.read(n, scope)
      const asked = v.is === "call" ? v.callee : v
      if (asked.is === "member") (owner.touches ??= new Set()).add(asked.name)
      const env = g.env(v)
      if (env !== null) {
        owner.env.push({ name: env, line })
        if (called) owner.urls.push({ host: null, env, line, called })
      }
      const c = chain(v.is === "call" ? v.callee : v)
      if (v.is === "call") {
        if (by) v.by = by
        noteCall(v, owner)
        const from = c && !c.root.local && facts.imports[c.root.name]
        if (from && g.requests.test(from.spec)) owner.requests = called = true
      } else if (c) {
        if (!c.root.local) {
          owner.refs.push({ root: c.root.name, path: c.path, line })
        }
        return
      }
    }
    if (g.classes.test(n.type)) {
      const v = r.read(n, scope)
      if (v.is === "class") owner.classes.push(v.shape)
    }
    for (const c of n.namedChildren) if (c) visit(c, owner, scope, called, by)
  }
  g.file(tree.rootNode, r)
  declIn(facts, MODULE, 1)
  tree.delete()
  return facts
}
