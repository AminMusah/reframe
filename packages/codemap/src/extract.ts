import ts from "typescript"

import type { Field } from "./types"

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
  tableCalls: { method: string; table: string; line: number; viaDb: boolean }[]
  sql: { text: string; line: number }[]
  /** `generateText({ model: "anthropic/…" })`: who was called, and with what. */
  models: { fn: string; model: string; line: number }[]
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

export type TableFact = {
  name: string
  fields: Field[]
  refs: { field: string; table: string }[]
  line: number
  source: "convex" | "drizzle" | "mongoose"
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
  /** Tables by the local name they are bound to, or "" when inline. */
  tables: (TableFact & { local: string })[]
  /** `defineSchema({ users: usersTable, ...others })`. */
  schemaRefs: { name: string; local: string }[]
  strings: Record<string, string>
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
    tables: [],
    schemaRefs: [],
    strings: {},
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
        })

  const walk = (owner: Decl, node: ts.Node) =>
    visit(node, { facts, owner, lineOf, sf, shadow: [], called: false })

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
        if (names.length === 1 && d.initializer) {
          const value = unwrap(d.initializer)
          const text = constantText(value, facts)
          if (text !== null) facts.strings[names[0]] = text
          readTable(names[0], d.initializer, facts, lineOf, sf)
        }
      }
      continue
    }
    if (ts.isExportAssignment(st)) {
      const value = unwrap(st.expression)
      facts.exports.default = ts.isIdentifier(value) ? value.text : "default"
      // `export = pay` hands over the thing itself, members and all.
      if (st.isExportEquals) facts.whole = facts.exports.default
      if (!ts.isIdentifier(value)) walk(decl("default", st), value)
      readTable("default", value, facts, lineOf, sf)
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
        readTable(name, v, facts, lineOf, sf)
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
  readSchemas(sf, facts, lineOf, sf)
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
  const options = node.arguments?.[0]
  if (
    ts.isIdentifier(node.expression) &&
    options &&
    ts.isObjectLiteralExpression(options)
  ) {
    for (const p of options.properties) {
      if (!ts.isPropertyAssignment(p) || keyText(p.name) !== "model") continue
      const v = unwrap(p.initializer)
      const model = ts.isStringLiteralLike(v)
        ? v.text
        : ts.isIdentifier(v)
          ? `$${v.text}`
          : null
      if (model) {
        owner.models.push({ fn: node.expression.text, model, line: lineOf(p) })
      }
    }
  }
  if (!ts.isPropertyAccessExpression(node.expression)) return
  const method = node.expression.name.text
  if (
    !/^(query|insert|get|patch|replace|delete|normalizeId|collection|from)$/.test(
      method
    )
  )
    return
  const on = memberChain(node.expression.expression)
  const viaDb = on?.path.at(-1) === "db" || on?.root === "db"
  const a = node.arguments?.[0]
  const table = !a
    ? ""
    : ts.isStringLiteralLike(a)
      ? a.text
      : ts.isIdentifier(a)
        ? `$${a.text}` // a constant, resolved once every file is read
        : ""
  if (!viaDb && (!table || on?.root === "Array" || on?.root === "Buffer"))
    return
  owner.tableCalls.push({ method, table, line: lineOf(node), viaDb })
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

/** A string, or a template made only of strings already known. */
function constantText(v: ts.Expression, facts: FileFacts): string | null {
  if (ts.isStringLiteralLike(v)) return v.text
  if (!ts.isTemplateExpression(v)) return null
  let out = v.head.text
  for (const s of v.templateSpans) {
    if (
      !ts.isIdentifier(s.expression) ||
      !Object.hasOwn(facts.strings, s.expression.text)
    )
      return null
    out += facts.strings[s.expression.text] + s.literal.text
  }
  return out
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

/* ---------- tables declared in code ---------- */

const keyText = (n: ts.PropertyName) =>
  ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : null

/** The innermost call of `defineTable({…}).index(…).index(…)`. */
function innerCall(
  n: ts.Expression
): ts.CallExpression | ts.NewExpression | null {
  let v = unwrap(n)
  for (;;) {
    if (
      ts.isCallExpression(v) &&
      ts.isPropertyAccessExpression(v.expression) &&
      (ts.isCallExpression(unwrap(v.expression.expression)) ||
        ts.isNewExpression(unwrap(v.expression.expression)))
    ) {
      v = unwrap(v.expression.expression)
    } else break
  }
  return ts.isCallExpression(v) || ts.isNewExpression(v) ? v : null
}

const short = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim()
  return t.length > 60 ? `${t.slice(0, 57)}…` : t
}

function objectFields(
  obj: ts.ObjectLiteralExpression,
  sf: ts.SourceFile,
  type: (v: ts.Expression) => string,
  ref: (text: string) => string | null
) {
  const fields: Field[] = []
  const refs: { field: string; table: string }[] = []
  for (const p of obj.properties) {
    const name = p.name && keyText(p.name)
    if (!name) continue
    if (ts.isPropertyAssignment(p)) {
      fields.push({ name, type: type(p.initializer) })
      const table = ref(p.initializer.getText(sf))
      if (table) refs.push({ field: name, table })
    } else fields.push({ name, type: "" })
  }
  return { fields, refs }
}

const convexType = (text: string) =>
  short(
    text
      .replace(/\bv\.optional\(([\s\S]*)\)$/, "$1, optional")
      .replace(/\bv\./g, "")
      .replace(/\(\)/g, "")
  )

function convexTable(
  value: ts.Expression,
  sf: ts.SourceFile
): Omit<TableFact, "name" | "line"> | null {
  const call = innerCall(value)
  if (
    !call ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== "defineTable"
  )
    return null
  const arg = call.arguments?.[0] && unwrap(call.arguments[0])
  const body =
    arg && ts.isObjectLiteralExpression(arg)
      ? objectFields(
          arg,
          sf,
          (v) => convexType(v.getText(sf)),
          (t) => /\bid\(\s*["'`]([^"'`]+)["'`]\s*\)/.exec(t)?.[1] ?? null
        )
      : { fields: [], refs: [] }
  return { ...body, source: "convex" }
}

function readTable(
  local: string,
  value: ts.Expression,
  facts: FileFacts,
  lineOf: (n: ts.Node) => number,
  sf: ts.SourceFile
) {
  const line = lineOf(value)
  // `models.Order || model("Order", schema)`, so a reload does not redefine it.
  const either = unwrap(value)
  if (
    ts.isBinaryExpression(either) &&
    /^(\|\||\?\?)$/.test(either.operatorToken.getText(sf))
  ) {
    readTable(local, either.right, facts, lineOf, sf)
    return
  }
  const convex = convexTable(value, sf)
  if (convex) {
    facts.tables.push({ ...convex, local, name: local, line })
    return
  }
  const call = innerCall(value)
  if (!call) return
  const callee = memberChain(call.expression)
  const fn = callee?.path.at(-1) ?? callee?.root ?? ""
  const args = (call.arguments ?? []).map(unwrap)
  if (/^(pg|mysql|sqlite|singlestore)Table$|^table$/.test(fn)) {
    const [name, cols] = args
    if (!name || !ts.isStringLiteralLike(name)) return
    const body =
      cols && ts.isObjectLiteralExpression(cols)
        ? objectFields(
            cols,
            sf,
            (v) => {
              const c = innerCall(v)
              return c ? short(c.expression.getText(sf)) : ""
            },
            (t) =>
              /\.references\(\s*(?:\(\)\s*(?::[^=]+)?=>)\s*([\w$]+)/.exec(
                t
              )?.[1] ?? null
          )
        : { fields: [], refs: [] }
    facts.tables.push({
      ...body,
      // Drizzle refs name the variable; resolved once all tables are known.
      refs: body.refs.map((r) => ({ ...r, table: `$${r.table}` })),
      local,
      name: name.text,
      line,
      source: "drizzle",
    })
    return
  }
  if (fn === "model" && callee && /^(mongoose|model)$/.test(callee.root)) {
    const [name, schema] = args
    if (!name || !ts.isStringLiteralLike(name)) return
    const body =
      schema && ts.isIdentifier(schema)
        ? mongooseSchema(findInitializer(sf, schema.text), sf)
        : mongooseSchema(schema, sf)
    facts.tables.push({
      ...body,
      local,
      name: name.text,
      line,
      source: "mongoose",
    })
  }
}

function findInitializer(sf: ts.SourceFile, name: string) {
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer
    }
  }
  return undefined
}

function mongooseSchema(value: ts.Expression | undefined, sf: ts.SourceFile) {
  const v = value && unwrap(value)
  const arg =
    v && ts.isNewExpression(v) && v.arguments?.[0] && unwrap(v.arguments[0])
  if (!arg || !ts.isObjectLiteralExpression(arg))
    return { fields: [], refs: [] }
  return objectFields(
    arg,
    sf,
    (x) => {
      const text = x.getText(sf)
      const named = /\btype:\s*([\w.]+)/.exec(text)?.[1] ?? text
      // `mongoose.Schema.Types.ObjectId` says no more than its last word.
      const type = /^[\w.]+$/.test(named) ? named.split(".").pop()! : named
      return short(text.startsWith("[") && type !== text ? `${type}[]` : type)
    },
    (t) => /\bref:\s*["'`]([^"'`]+)/.exec(t)?.[1] ?? null
  )
}

/** `defineSchema({ … })`, wherever in the file it is. */
function readSchemas(
  node: ts.Node,
  facts: FileFacts,
  lineOf: (n: ts.Node) => number,
  sf: ts.SourceFile
) {
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "defineSchema" &&
    node.arguments[0]
  ) {
    const obj = unwrap(node.arguments[0])
    if (ts.isObjectLiteralExpression(obj)) {
      for (const p of obj.properties) {
        if (ts.isSpreadAssignment(p)) {
          const e = unwrap(p.expression)
          facts.schemaRefs.push({
            name: "*",
            local: ts.isIdentifier(e) ? e.text : "",
          })
          continue
        }
        const name = p.name && keyText(p.name)
        if (!name) continue
        if (ts.isShorthandPropertyAssignment(p)) {
          facts.schemaRefs.push({ name, local: name })
        } else if (ts.isPropertyAssignment(p)) {
          const v = unwrap(p.initializer)
          const t = convexTable(v, sf)
          if (t) facts.tables.push({ ...t, local: "", name, line: lineOf(p) })
          else if (ts.isIdentifier(v)) {
            facts.schemaRefs.push({ name, local: v.text })
          }
        }
      }
    }
  }
  ts.forEachChild(node, (c) => readSchemas(c, facts, lineOf, sf))
}
