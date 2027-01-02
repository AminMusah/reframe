import ts from "typescript"

import type { Call, Value } from "./value"

/**
 * What one file states, and nothing about what it means. Everything is kept
 * per top-level declaration, so a file that exports ten things is not treated
 * as one: using `providerForKey` must not count as using the client next to it.
 */

/** A use of a name: `api.projects.get` is root "api", path ["projects","get"]. */
export type Ref = {
  root: string
  path: string[]
  line: number
}

export type UrlUse = {
  /** Host of a literal address, or null when it comes from the environment. */
  host: string | null
  env?: string
  line: number
  /** Written directly inside a request call. */
  called: boolean
}

export type Decl = {
  line: number
  refs: Ref[]
  urls: UrlUse[]
  env: { name: string; line: number }[]
  /** Makes network requests itself. */
  requests: boolean
  /** `ctx.db.query("x")`, `.collection("x")`, `.from("x")`. */
  tableCalls: {
    method: string
    table: Value | undefined
    line: number
    viaDb: boolean
  }[]
  sql: { text: string; line: number }[]
  /** `generateText({ model: "anthropic/…" })`: who was called, and with what. */
  models: { fn: string; model: Value; line: number }[]
  /** Every call it makes to something that is not its own local. */
  calls: Call[]
  /** First line that uses Convex's `ctx.storage`. */
  storage?: number
}

export type Import = {
  spec: string
  /** "default", "*", or the exported name. */
  name: string
  typeOnly: boolean
  line: number
}

export type FileFacts = {
  path: string
  broken: boolean
  imports: Record<string, Import>
  /** `import "x"` and `import("x")`: the whole module runs. */
  bare: { spec: string; line: number }[]
  /** Every specifier, for the plain import graph. */
  specs: { spec: string; line: number; typeOnly: boolean }[]
  /** Imports only known while running, and how what they ask for ends. */
  computed: { line: number; ends: string }[]
  /** Texts that could name a file: `"src/worker"`, `"./job.js"`. */
  mentions: string[]
  reexports: { spec: string; name: string; as: string; line: number }[]
  exports: Record<string, string>
  /** `module.exports = X`: whatever is asked of this file, it gives X. */
  whole?: string
  decls: Record<string, Decl>
  /** What each top-level name is, for following it. */
  values: Record<string, Value>
}

/** Statements that run on import belong to the module itself. */
export const MODULE = ""

const REQUEST = /^(fetch|axios|ky|got|ofetch|request|undici)$/i
const REQUEST_MEMBER = /(^|[a-z])fetch(er|Fn|Impl)?$/i

export function extract(path: string, text: string): FileFacts {
  const kind = /\.[cm]?tsx$/.test(path)
    ? ts.ScriptKind.TSX
    : /\.[cm]?ts$/.test(path)
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JSX
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind)
  const diagnostics = (sf as unknown as { parseDiagnostics?: unknown[] })
    .parseDiagnostics
  const facts: FileFacts = {
    path,
    broken: (diagnostics?.length ?? 0) > 0,
    imports: {},
    bare: [],
    specs: [],
    computed: [],
    mentions: [],
    reexports: [],
    exports: {},
    decls: {},
    values: {},
  }
  const lineOf = (n: ts.Node) =>
    sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const decl = (name: string, node: ts.Node): Decl =>
    Object.hasOwn(facts.decls, name)
      ? facts.decls[name]
      : (facts.decls[name] = {
          line: lineOf(node),
          refs: [],
          urls: [],
          env: [],
          requests: false,
          tableCalls: [],
          sql: [],
          models: [],
          calls: [],
        })

  const read = valueReader(lineOf)
  const NONE: ReadonlySet<string> = new Set()

  const walk = (owner: Decl, node: ts.Node) =>
    visit(node, { facts, owner, lineOf, sf, read, shadow: [], called: false })

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      readImport(st, facts, lineOf)
      continue
    }
    if (ts.isExportDeclaration(st)) {
      readExport(st, facts, lineOf)
      continue
    }
    if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) {
      continue
    }
    if (ts.isImportEqualsDeclaration(st)) {
      // `import pay = require("./pay")`
      const r = st.moduleReference
      if (ts.isExternalModuleReference(r) && ts.isStringLiteral(r.expression)) {
        const spec = r.expression.text
        const line = lineOf(st)
        facts.specs.push({ spec, line, typeOnly: st.isTypeOnly })
        facts.imports[st.name.text] = imp(spec, "*", st.isTypeOnly, line)
      }
      continue
    }
    const exported =
      ts.canHaveModifiers(st) &&
      ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    const isDefault =
      ts.canHaveModifiers(st) &&
      ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)

    if (
      ts.isFunctionDeclaration(st) ||
      ts.isClassDeclaration(st) ||
      ts.isEnumDeclaration(st) ||
      ts.isModuleDeclaration(st)
    ) {
      const name = st.name?.text ?? "default"
      if (exported) facts.exports[isDefault ? "default" : name] = name
      walk(decl(name, st), st)
      continue
    }
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const names = bindingNames(d.name)
        const spec = d.initializer && requireSpec(d.initializer)
        if (spec) {
          facts.specs.push({ spec, line: lineOf(d), typeOnly: false })
          if (ts.isIdentifier(d.name)) {
            facts.imports[d.name.text] = imp(spec, "*", false, lineOf(d))
          } else if (ts.isObjectBindingPattern(d.name)) {
            for (const e of d.name.elements) {
              if (!ts.isIdentifier(e.name)) continue
              const from =
                e.propertyName && ts.isIdentifier(e.propertyName)
                  ? e.propertyName.text
                  : e.name.text
              facts.imports[e.name.text] = imp(spec, from, false, lineOf(e))
            }
          }
          continue
        }
        for (const name of names) {
          if (exported) facts.exports[name] = name
          const own = decl(name, d)
          if (d.initializer) walk(own, d.initializer)
        }
        if (d.initializer) bind(d.name, read(d.initializer, NONE), facts.values)
      }
      continue
    }
    if (ts.isExportAssignment(st)) {
      const value = unwrap(st.expression)
      facts.exports.default = ts.isIdentifier(value) ? value.text : "default"
      // `export = pay` hands over the thing itself, members and all.
      if (st.isExportEquals) facts.whole = facts.exports.default
      if (!ts.isIdentifier(value)) walk(decl("default", st), value)
      facts.values.default ??= read(value, NONE)
      continue
    }
    const shared = commonExport(st)
    if (shared) {
      const give = (name: string, value: ts.Expression) => {
        const v = unwrap(value)
        const spec = requireSpec(v)
        if (spec) {
          facts.specs.push({ spec, line: lineOf(st), typeOnly: false })
          facts.reexports.push(
            name === "default"
              ? { spec, name: "*", as: "*", line: lineOf(st) }
              : { spec, name: "*", as: name, line: lineOf(st) }
          )
          return
        }
        if (ts.isIdentifier(v)) {
          facts.exports[name] = v.text
          return
        }
        facts.exports[name] = name
        walk(decl(name, v), v)
        facts.values[name] ??= read(v, NONE)
      }
      const value = unwrap(shared.value)
      if (shared.name) give(shared.name, value)
      else if (ts.isObjectLiteralExpression(value)) {
        for (const p of value.properties) {
          const key = p.name && keyText(p.name)
          if (ts.isPropertyAssignment(p) && key) give(key, p.initializer)
          else if (ts.isShorthandPropertyAssignment(p) && key) {
            facts.exports[key] = key
          } else if (ts.isMethodDeclaration(p) && key) {
            facts.exports[key] = key
            walk(decl(key, p), p)
          } else walk(decl(MODULE, st), p)
        }
      } else {
        give("default", value)
        facts.whole = facts.exports.default
      }
      continue
    }
    walk(decl(MODULE, st), st)
  }
  return facts
}

/** `module.exports = X`, `exports.a = X` and `module.exports.a = X`. */
function commonExport(
  st: ts.Statement
): { name: string | null; value: ts.Expression } | null {
  if (!ts.isExpressionStatement(st)) return null
  let value: ts.Expression = st.expression
  let name: string | null | undefined
  while (
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const to = memberChain(value.left)
    const path =
      to?.root === "module" ? to.path : ["exports", ...(to?.path ?? [])]
    if (!to || !/^(module|exports)$/.test(to.root) || path[0] !== "exports") {
      return null
    }
    if (path.length > 2) return null
    name = path[1] ?? name ?? null
    value = value.right
  }
  return name === undefined ? null : { name, value }
}

const imp = (
  spec: string,
  name: string,
  typeOnly: boolean,
  line: number
): Import => ({ spec, name, typeOnly, line })

function readImport(
  st: ts.ImportDeclaration,
  facts: FileFacts,
  lineOf: (n: ts.Node) => number
) {
  const spec = (st.moduleSpecifier as ts.StringLiteral).text
  const line = lineOf(st)
  const clause = st.importClause
  if (!clause) {
    facts.bare.push({ spec, line })
    facts.specs.push({ spec, line, typeOnly: false })
    return
  }
  const allTypes = clause.isTypeOnly
  let value = false
  const add = (local: string, name: string, typeOnly: boolean) => {
    facts.imports[local] = imp(spec, name, typeOnly, line)
    if (!typeOnly) value = true
  }
  if (clause.name) add(clause.name.text, "default", allTypes)
  const b = clause.namedBindings
  if (b && ts.isNamespaceImport(b)) add(b.name.text, "*", allTypes)
  if (b && ts.isNamedImports(b)) {
    for (const e of b.elements) {
      add(
        e.name.text,
        (e.propertyName ?? e.name).text,
        allTypes || e.isTypeOnly
      )
    }
  }
  facts.specs.push({ spec, line, typeOnly: !value })
}

function readExport(
  st: ts.ExportDeclaration,
  facts: FileFacts,
  lineOf: (n: ts.Node) => number
) {
  if (st.isTypeOnly) return
  const line = lineOf(st)
  const spec =
    st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
      ? st.moduleSpecifier.text
      : null
  const c = st.exportClause
  if (spec) {
    facts.specs.push({ spec, line, typeOnly: false })
    if (!c) facts.reexports.push({ spec, name: "*", as: "*", line })
    else if (ts.isNamespaceExport(c)) {
      facts.reexports.push({ spec, name: "*", as: c.name.text, line })
    } else {
      for (const e of c.elements) {
        if (e.isTypeOnly) continue
        facts.reexports.push({
          spec,
          name: (e.propertyName ?? e.name).text,
          as: e.name.text,
          line,
        })
      }
    }
  } else if (c && ts.isNamedExports(c)) {
    for (const e of c.elements) {
      if (!e.isTypeOnly) {
        facts.exports[e.name.text] = (e.propertyName ?? e.name).text
      }
    }
  }
}

type Ctx = {
  facts: FileFacts
  owner: Decl
  lineOf: (n: ts.Node) => number
  sf: ts.SourceFile
  read: Reader
  /** Names a surrounding function redefines; they are not the module's. */
  shadow: Set<string>[]
  called: boolean
}

function visit(node: ts.Node, ctx: Ctx): void {
  const { owner, lineOf } = ctx
  // Types do not run. A class's `extends X` is the exception.
  if (ts.isHeritageClause(node)) {
    if (node.token === ts.SyntaxKind.ExtendsKeyword) {
      for (const t of node.types) visit(t.expression, ctx)
    }
    return
  }
  if (
    ts.isTypeNode(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node)
  ) {
    return
  }

  if (ts.isFunctionLike(node)) {
    const names = new Set<string>()
    for (const p of node.parameters) {
      for (const n of bindingNames(p.name)) names.add(n)
    }
    ctx = { ...ctx, shadow: [...ctx.shadow, names], called: false }
  } else if (ts.isBlock(node)) {
    const names = new Set<string>()
    for (const s of node.statements) {
      if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) {
          for (const n of bindingNames(d.name)) names.add(n)
        }
      } else if (
        (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) &&
        s.name
      ) {
        names.add(s.name.text)
      }
    }
    if (names.size) ctx = { ...ctx, shadow: [...ctx.shadow, names] }
  }

  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    readCall(node, ctx)
    const chain = memberChain(node.expression)
    const last = chain?.path.at(-1)
    const requesting =
      (chain &&
        !last &&
        (REQUEST.test(chain.root) || REQUEST_MEMBER.test(chain.root))) ||
      (chain &&
        !!last &&
        (REQUEST.test(chain.root) || REQUEST_MEMBER.test(last)))
    visit(node.expression, { ...ctx, called: false })
    if (requesting) owner.requests = true
    // An address handed to `new URL()` inside a request is still requested.
    const passes = ts.isNewExpression(node) && chain?.root === "URL"
    for (const a of node.arguments ?? []) {
      visit(a, { ...ctx, called: !!requesting || (passes && ctx.called) })
    }
    return
  }

  if (ts.isPropertyAccessExpression(node)) {
    const chain = memberChain(node)
    if (chain) {
      if (chain.root === "process" && chain.path[0] === "env" && chain.path[1])
        readEnv(chain.path[1], node, ctx)
      else if (
        /^(ctx|context)$/.test(chain.root) &&
        chain.path[0] === "storage"
      ) {
        // `ctx` is always a parameter, so it is never one of the module's names.
        owner.storage ??= lineOf(node)
      } else if (!shadowed(ctx, chain.root)) {
        owner.refs.push({ ...chain, line: lineOf(node) })
      }
      return
    }
    visit(node.expression, ctx)
    return
  }
  if (ts.isElementAccessExpression(node)) {
    const chain = memberChain(node.expression)
    const arg = node.argumentExpression
    if (
      chain?.root === "process" &&
      chain.path[0] === "env" &&
      ts.isStringLiteralLike(arg)
    ) {
      readEnv(arg.text, node, ctx)
      return
    }
  }
  if (ts.isIdentifier(node)) {
    if (!shadowed(ctx, node.text)) {
      owner.refs.push({ root: node.text, path: [], line: lineOf(node) })
    }
    return
  }
  // Names that are not uses: `{ key: value }`, `key = value`, `label:`.
  if (ts.isPropertyAssignment(node)) {
    if (ts.isComputedPropertyName(node.name)) visit(node.name, ctx)
    visit(node.initializer, ctx)
    return
  }
  if (ts.isShorthandPropertyAssignment(node)) {
    visit(node.name, ctx)
    return
  }
  if (ts.isJsxAttribute(node)) {
    // `<a href="https://…">` is a link for a person, not a request.
    if (node.initializer && !ts.isStringLiteral(node.initializer)) {
      visit(node.initializer, { ...ctx, called: false })
    }
    return
  }
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
    const open = ts.isJsxElement(node) ? node.openingElement : node
    if (!(ts.isIdentifier(open.tagName) && /^[a-z]/.test(open.tagName.text))) {
      visit(open.tagName, ctx)
    }
    visit(open.attributes, ctx)
    if (ts.isJsxElement(node)) node.children.forEach((c) => visit(c, ctx))
    return
  }
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
    const text = ts.isTemplateExpression(node)
      ? node.head.text +
        node.templateSpans.map((s) => ` ? ${s.literal.text}`).join("")
      : node.text
    readText(text, node, ctx)
    if (ts.isTemplateExpression(node)) {
      node.templateSpans.forEach((s) => visit(s.expression, ctx))
    }
    return
  }
  if (ts.isImportDeclaration(node)) return
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isParameter(node)) &&
    node.initializer
  ) {
    visit(node.initializer, ctx)
    return
  }
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) return
  ts.forEachChild(node, (c) => {
    // A declaration's own name is not a use of it.
    if (
      (node as { name?: ts.Node }).name === c &&
      !ts.isComputedPropertyName(c)
    )
      return
    visit(c, ctx)
  })
}

const shadowed = (ctx: Ctx, name: string) => ctx.shadow.some((s) => s.has(name))

function readEnv(name: string, node: ts.Node, ctx: Ctx) {
  const line = ctx.lineOf(node)
  ctx.owner.env.push({ name, line })
  if (ctx.called)
    ctx.owner.urls.push({ host: null, env: name, line, called: true })
}

/** `"/pay"` is an address; `"/pay.js"` and `"src/pay"` could be files. */
export const namesFile = (word: string) =>
  /^[\w@./-]+\.[cm]?[jt]sx?$/.test(word) ||
  /^[\w@.][\w@.-]*\/[\w@./-]+$/.test(word)

/** The last piece of text in `"./x/" + name + ".json"`. */
function ending(n: ts.Expression): string {
  if (ts.isStringLiteralLike(n)) return n.text
  if (ts.isTemplateExpression(n)) return n.templateSpans.at(-1)!.literal.text
  return ts.isBinaryExpression(n) ? ending(n.right) : ""
}

function readText(text: string, node: ts.Node, ctx: Ctx) {
  const line = ctx.lineOf(node)
  if (text.length < 300) {
    for (const word of text.split(/\s+/)) {
      if (namesFile(word)) ctx.facts.mentions.push(word)
    }
  }
  const host = /^(?:https?|wss?):\/\/([^/?#:\s]+)/i.exec(text.trim())?.[1]
  if (host && /^[a-z0-9.-]+$/i.test(host)) {
    ctx.owner.urls.push({ host: host.toLowerCase(), line, called: ctx.called })
  }
  if (
    /\bcreate\s+table\b|\bselect\b[\s\S]*\bfrom\b|\binsert\s+into\b|\bupdate\b[\s\S]*\bset\b|\bdelete\s+from\b/i.test(
      text
    )
  ) {
    ctx.owner.sql.push({ text, line })
  }
}

function readCall(node: ts.CallExpression | ts.NewExpression, ctx: Ctx) {
  const { owner, lineOf, facts } = ctx
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const a = node.arguments?.[0]
    if (a && ts.isStringLiteralLike(a)) {
      facts.bare.push({ spec: a.text, line: lineOf(node) })
      facts.specs.push({ spec: a.text, line: lineOf(node), typeOnly: false })
    } else if (a) facts.computed.push({ line: lineOf(node), ends: ending(a) })
    return
  }
  const first = node.arguments?.[0]
  // `import.meta.glob("./p*.ts")`, `require.context("./jobs")`
  const many =
    first &&
    ts.isPropertyAccessExpression(node.expression) &&
    (ts.isMetaProperty(node.expression.expression) ||
      (ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "require")) &&
    /^(glob|globEager|context)$/.test(node.expression.name.text)
  if (many) facts.computed.push({ line: lineOf(node), ends: ending(first) })
  // `new Worker(new URL("./job.ts", import.meta.url))`
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "URL" &&
    first &&
    ts.isStringLiteralLike(first) &&
    node.arguments?.[1]?.getText() === "import.meta.url" &&
    /^\.\.?\/.*\.[cm]?[jt]sx?$/.test(first.text)
  ) {
    facts.bare.push({ spec: first.text, line: lineOf(node) })
  }
  if (
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments?.[0] &&
    !ts.isStringLiteralLike(node.arguments[0])
  ) {
    const a = node.arguments[0]
    facts.computed.push({ line: lineOf(node), ends: ending(a) })
  }
  // `require("./connect")` on its own, or inside something else.
  const required = requireSpec(node)
  if (required) {
    facts.bare.push({ spec: required, line: lineOf(node) })
    facts.specs.push({ spec: required, line: lineOf(node), typeOnly: false })
    return
  }
  const local = new Set(ctx.shadow.flatMap((s) => [...s]))
  const made = ctx.read(node, local)
  if (made.is !== "call") return
  if (!startsLocally(made)) owner.calls.push(made)
  const { callee, line } = made
  const options = made.args[0]
  if (callee.is === "name" && options?.is === "record") {
    const model = options.entries.find((e) => e.key === "model")
    if (model) {
      const { value, line } = model
      owner.models.push({ fn: callee.name, model: value, line })
    }
  }
  if (callee.is !== "member" || !DATA_METHOD.test(callee.name)) return
  const on = callee.of
  const root = rootName(on)
  const viaDb = root === "db" || (on.is === "member" && on.name === "db")
  if (!viaDb && (!options || root === "Array" || root === "Buffer")) return
  owner.tableCalls.push({ method: callee.name, table: options, line, viaDb })
}

const DATA_METHOD =
  /^(query|insert|get|patch|replace|delete|normalizeId|collection|from)$/

/** The `a` of `a.b.c`. */
function rootName(v: Value): string | null {
  while (v.is === "member") v = v.of
  return v.is === "name" ? v.name : null
}

/** `this.db.model()`, or a call on a parameter: no import leads there. */
function startsLocally(v: Value): boolean {
  for (;;) {
    if (v.is === "call") v = v.callee
    else if (v.is === "member") v = v.of
    else return v.is === "name" ? !!v.local : v.is !== "module"
  }
}

/** `const { model: m } = mongoose` gives `m` the value `mongoose.model`. */
function bind(name: ts.BindingName, value: Value, to: Record<string, Value>) {
  if (ts.isIdentifier(name)) {
    to[name.text] ??= value
    return
  }
  if (!ts.isObjectBindingPattern(name)) return
  for (const e of name.elements) {
    const key = e.propertyName
      ? keyText(e.propertyName)
      : ts.isIdentifier(e.name)
        ? e.name.text
        : null
    if (key && !e.dotDotDotToken)
      bind(e.name, { is: "member", of: value, name: key }, to)
  }
}

/** `a.b.c` → root a, path [b, c]; null when it does not start at a name. */
function memberChain(node: ts.Node): { root: string; path: string[] } | null {
  const path: string[] = []
  let n: ts.Node = node
  for (;;) {
    if (ts.isPropertyAccessExpression(n)) {
      path.unshift(n.name.text)
      n = n.expression
    } else if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteralLike(n.argumentExpression)
    ) {
      path.unshift(n.argumentExpression.text)
      n = n.expression
    } else if (ts.isNonNullExpression(n) || ts.isParenthesizedExpression(n)) {
      n = n.expression
    } else break
  }
  if (ts.isIdentifier(n)) return { root: n.text, path }
  if (n.kind === ts.SyntaxKind.ThisKeyword) return { root: "this", path }
  return null
}

function unwrap(n: ts.Expression): ts.Expression {
  while (
    ts.isAsExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isParenthesizedExpression(n) ||
    ts.isNonNullExpression(n)
  ) {
    n = n.expression
  }
  return n
}

function requireSpec(n: ts.Expression): string | null {
  const v = unwrap(n)
  return ts.isCallExpression(v) &&
    ts.isIdentifier(v.expression) &&
    v.expression.text === "require" &&
    v.arguments[0] &&
    ts.isStringLiteralLike(v.arguments[0])
    ? v.arguments[0].text
    : null
}

function bindingNames(n: ts.BindingName): string[] {
  if (ts.isIdentifier(n)) return [n.text]
  return n.elements.flatMap((e) =>
    ts.isOmittedExpression(e) ? [] : bindingNames(e.name)
  )
}

/* ---------- expressions as values ---------- */

const keyText = (n: ts.PropertyName) =>
  ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)
    ? n.text
    : null

/** One per file: the same expression is always the same Value. */
type Reader = (n: ts.Expression, local: ReadonlySet<string>) => Value

function valueReader(lineOf: (n: ts.Node) => number): Reader {
  const known = new Map<ts.Node, Value>()
  const read: Reader = (node, local) => {
    const n = unwrap(node)
    let v = known.get(n)
    if (!v) known.set(n, (v = make(n, local)))
    return v
  }
  const make = (n: ts.Expression, local: ReadonlySet<string>): Value => {
    if (ts.isStringLiteralLike(n)) return { is: "text", text: n.text }
    if (ts.isIdentifier(n)) {
      return local.has(n.text)
        ? { is: "name", name: n.text, local: true }
        : { is: "name", name: n.text }
    }
    if (ts.isPropertyAccessExpression(n)) {
      return { is: "member", of: read(n.expression, local), name: n.name.text }
    }
    if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteralLike(n.argumentExpression)
    ) {
      const name = n.argumentExpression.text
      return { is: "member", of: read(n.expression, local), name }
    }
    const spec = requireSpec(n)
    if (spec) return { is: "module", spec }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      return {
        is: "call",
        callee: read(n.expression, local),
        args: (n.arguments ?? []).map((a) =>
          ts.isSpreadElement(a)
            ? { is: "opaque", what: "spread arguments" }
            : read(a, local)
        ),
        line: lineOf(n),
      }
    }
    if (ts.isObjectLiteralExpression(n)) {
      const out: Extract<Value, { is: "record" }> = {
        is: "record",
        entries: [],
        spreads: [],
      }
      for (const p of n.properties) {
        if (ts.isSpreadAssignment(p)) {
          out.spreads.push(read(p.expression, local))
          continue
        }
        const key = keyText(p.name)
        const value: Value = ts.isPropertyAssignment(p)
          ? read(p.initializer, local)
          : ts.isShorthandPropertyAssignment(p)
            ? read(p.name, local)
            : { is: "function", gives: null }
        // A computed key adds something; what it is called is not known.
        if (key === null)
          out.spreads.push({ is: "opaque", what: "a computed name" })
        else out.entries.push({ key, value, line: lineOf(p) })
      }
      return out
    }
    if (ts.isArrayLiteralExpression(n)) {
      return { is: "list", items: n.elements.map((e) => read(e, local)) }
    }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind
      if (
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return {
          is: "either",
          options: [read(n.left, local), read(n.right, local)],
        }
      }
    }
    if (ts.isConditionalExpression(n)) {
      return {
        is: "either",
        options: [read(n.whenTrue, local), read(n.whenFalse, local)],
      }
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const names = new Set(local)
      for (const p of n.parameters) {
        for (const x of bindingNames(p.name)) names.add(x)
      }
      if (!ts.isBlock(n.body))
        return { is: "function", gives: read(n.body, names) }
      const only = n.body.statements.length === 1 ? n.body.statements[0] : null
      const given = only && ts.isReturnStatement(only) ? only.expression : null
      return { is: "function", gives: given ? read(given, names) : null }
    }
    if (ts.isNumericLiteral(n) || ts.isRegularExpressionLiteral(n)) {
      return { is: "literal", text: n.text }
    }
    if (ts.isTemplateExpression(n)) {
      const parts: Value[] = [{ is: "text", text: n.head.text }]
      for (const s of n.templateSpans) {
        parts.push(read(s.expression, local))
        parts.push({ is: "text", text: s.literal.text })
      }
      return { is: "joined", parts }
    }
    if (n.kind === ts.SyntaxKind.TrueKeyword)
      return { is: "literal", text: "true" }
    if (n.kind === ts.SyntaxKind.FalseKeyword)
      return { is: "literal", text: "false" }
    if (n.kind === ts.SyntaxKind.NullKeyword)
      return { is: "literal", text: "null" }
    return { is: "opaque", what: ts.SyntaxKind[n.kind] }
  }
  return read
}
