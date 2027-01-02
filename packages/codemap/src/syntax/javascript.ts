import ts from "typescript"

import {
  declIn,
  emptyFacts,
  MODULE,
  noteCall,
  noteText,
  type Decl,
  type FileFacts,
  type Import,
} from "./facts"
import { showType, type Type, type Value } from "./value"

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
  const facts = emptyFacts(path, (diagnostics?.length ?? 0) > 0)
  const lineOf = (n: ts.Node) =>
    sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const decl = (name: string, node: ts.Node) =>
    declIn(facts, name, lineOf(node))

  const read = valueReader(lineOf)
  const NONE: Scope = []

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
      if (ts.isClassDeclaration(st) || ts.isFunctionDeclaration(st)) {
        facts.values[name] ??= read(st, NONE)
      }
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
  shadow: Scope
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
    ctx = { ...ctx, shadow: [...ctx.shadow, parameters(node)], called: false }
  } else if (ts.isBlock(node)) {
    const names = declared(node)
    if (names.size) ctx = { ...ctx, shadow: [...ctx.shadow, names] }
  }
  if (ts.isClassLike(node)) {
    const made = ctx.read(node, ctx.shadow)
    if (made.is === "class") owner.classes.push(made.shape)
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

  // `let lib; function start() { lib = require("x") }`
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left) &&
    !shadowed(ctx, node.left.text)
  ) {
    const { values } = ctx.facts
    const name = node.left.text
    const now = ctx.read(node.right, ctx.shadow)
    const old = values[name]
    values[name] = old ? { is: "either", options: [now, old] } : now
  }
  // `const load = require`: what it loads is anybody's guess.
  if (
    ts.isIdentifier(node) &&
    node.text === "require" &&
    !shadowed(ctx, "require") &&
    !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
    !(
      ts.isPropertyAccessExpression(node.parent) ||
      ts.isBinaryExpression(node.parent) ||
      ts.isTypeOfExpression(node.parent)
    )
  ) {
    ctx.facts.computed.push({ line: lineOf(node), ends: "" })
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
      // `${__dirname}/worker`
      const [dir, more] = node.templateSpans
      if (
        !more &&
        /^(__dirname|import\.meta\.dirname)$/.test(dir.expression.getText())
      ) {
        ctx.facts.mentions.push(`.${dir.literal.text}`)
      }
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

/** The last piece of text in `"./x/" + name + ".json"`. */
function ending(n: ts.Expression): string {
  if (ts.isStringLiteralLike(n)) return n.text
  if (ts.isTemplateExpression(n)) return n.templateSpans.at(-1)!.literal.text
  return ts.isBinaryExpression(n) ? ending(n.right) : ""
}

function readText(text: string, node: ts.Node, ctx: Ctx) {
  noteText(text, ctx.lineOf(node), ctx.called, ctx.owner, ctx.facts)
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
  // `path.join(__dirname, "worker")`
  const by = memberChain(node.expression)
  if (/^(join|resolve)$/.test(by?.path.at(-1) ?? by?.root ?? "")) {
    const parts = [...(node.arguments ?? [])].filter(ts.isStringLiteralLike)
    if (parts.length) {
      const path = parts.map((p) => p.text).join("/")
      facts.mentions.push(path.startsWith(".") ? path : `./${path}`)
    }
  }
  const made = ctx.read(node, ctx.shadow)
  if (made.is !== "call") return
  const { callee, line } = made
  noteCall(made, owner)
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

const member = (of: Value, name: string): Value => ({ is: "member", of, name })

/** `{ a: x, ...rest }` and `[x, y]`, with what each part is called. */
type Part = { name: ts.BindingName; key: string | null }
function partsOf(pattern: ts.BindingPattern): Part[] {
  const all: readonly ts.ArrayBindingElement[] = pattern.elements
  return all.flatMap((e, i): Part[] => {
    if (ts.isOmittedExpression(e)) return []
    if (e.dotDotDotToken) return [{ name: e.name, key: null }]
    if (ts.isArrayBindingPattern(pattern)) {
      return [{ name: e.name, key: String(i) }]
    }
    const key = e.propertyName
      ? keyText(e.propertyName)
      : ts.isIdentifier(e.name)
        ? e.name.text
        : null
    return key === null ? [] : [{ name: e.name, key }]
  })
}

/** `const { model: m } = mongoose` gives `m` the value `mongoose.model`. */
function bind(name: ts.BindingName, value: Value, to: Record<string, Value>) {
  if (ts.isIdentifier(name)) {
    to[name.text] ??= value
    return
  }
  for (const part of partsOf(name)) {
    const inner = part.key === null ? value : member(value, part.key)
    bind(part.name, inner, to)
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
    ts.isTypeAssertionExpression(n) ||
    ts.isAwaitExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isParenthesizedExpression(n) ||
    ts.isNonNullExpression(n)
  ) {
    n = n.expression
  }
  return n
}

/** `require("x")`, `import("x")` and `createRequire(here)("x")` */
function requireSpec(n: ts.Expression): string | null {
  const v = unwrap(n)
  if (!ts.isCallExpression(v)) return null
  const by = v.expression
  const loads =
    by.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(by) && by.text === "require") ||
    (ts.isCallExpression(by) &&
      ts.isIdentifier(by.expression) &&
      by.expression.text === "createRequire")
  const spec = v.arguments[0]
  return loads && spec && ts.isStringLiteralLike(spec) ? spec.text : null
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

/** `string | null` is a string that may be missing. */
function typeOf(t: ts.TypeNode): Type {
  if (ts.isArrayTypeNode(t)) return { name: "[]", of: [typeOf(t.elementType)] }
  if (ts.isParenthesizedTypeNode(t)) return typeOf(t.type)
  if (ts.isTypeReferenceNode(t)) {
    const name = ts.isIdentifier(t.typeName) ? t.typeName : t.typeName.right
    return { name: name.text, of: (t.typeArguments ?? []).map(typeOf) }
  }
  if (ts.isUnionTypeNode(t)) {
    const parts = t.types
      .map(typeOf)
      .filter((x) => !/^(null|undefined)$/.test(x.name))
    return parts.length === 1
      ? parts[0]
      : { name: parts.map(showType).join(" | "), of: [] }
  }
  if (ts.isTypeLiteralNode(t)) return { name: "object", of: [] }
  return { name: t.getText().replace(/\s+/g, " "), of: [] }
}

/** One per file: the same expression is always the same Value. */
type Readable = ts.Expression | ts.ClassDeclaration | ts.FunctionDeclaration
type Reader = (n: Readable, local: Scope) => Value

/** The names of surrounding functions and blocks, and what each was given. */
type Given = { from: Readable; path: string[] }
type Scope = readonly ReadonlyMap<string, Given | null>[]

function parameters(f: ts.SignatureDeclaration) {
  const names = new Map<string, null>()
  for (const p of f.parameters) {
    for (const n of bindingNames(p.name)) names.set(n, null)
  }
  return names
}

function declared(block: ts.Block) {
  const names = new Map<string, Given | null>()
  const give = (to: ts.BindingName, from: Readable, path: string[]) => {
    if (ts.isIdentifier(to)) names.set(to.text, { from, path })
    else {
      for (const p of partsOf(to)) {
        give(p.name, from, p.key === null ? path : [...path, p.key])
      }
    }
  }
  for (const s of block.statements) {
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        for (const n of bindingNames(d.name)) names.set(n, null)
        if (d.initializer) give(d.name, d.initializer, [])
      }
    } else if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) {
      if (s.name) names.set(s.name.text, { from: s, path: [] })
    }
  }
  // `let lib; try { lib = require("x") }`
  for (const [name, from] of block.statements.flatMap(assignedIn)) {
    if (names.get(name) === null) names.set(name, { from, path: [] })
  }
  return names
}

/** `x = …` as a statement, also inside `if` and `try`. */
function assignedIn(st: ts.Statement): [string, ts.Expression][] {
  if (ts.isBlock(st)) return st.statements.flatMap(assignedIn)
  if (ts.isIfStatement(st)) {
    const no = st.elseStatement ? assignedIn(st.elseStatement) : []
    return [...assignedIn(st.thenStatement), ...no]
  }
  if (ts.isTryStatement(st)) return assignedIn(st.tryBlock)
  const e = ts.isExpressionStatement(st) && st.expression
  return e &&
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(e.left)
    ? [[e.left.text, e.right]]
    : []
}

/** What a function gives back, if there is only one thing it can be. */
function given(body: ts.Block): ts.Expression | null {
  const last = body.statements.at(-1)
  const plain = body.statements
    .slice(0, -1)
    .every(
      (s) =>
        ts.isVariableStatement(s) ||
        ts.isExpressionStatement(s) ||
        ts.isFunctionDeclaration(s) ||
        ts.isClassDeclaration(s)
    )
  return plain && last && ts.isReturnStatement(last)
    ? (last.expression ?? null)
    : null
}

function valueReader(lineOf: (n: ts.Node) => number): Reader {
  const known = new Map<ts.Node, Value>()
  /** What names are being followed to right now. */
  const open = new Set<ts.Node>()
  const read: Reader = (node, local) => {
    const n = ts.isStatement(node) ? node : unwrap(node)
    let v = known.get(n)
    if (!v) known.set(n, (v = make(n, local)))
    return v
  }
  const marks = (n: ts.Node, local: Scope) =>
    ts.canHaveDecorators(n)
      ? (ts.getDecorators(n) ?? []).map((d) => read(d.expression, local))
      : []
  const shape = (n: ts.ClassLikeDeclaration, local: Scope) => ({
    name: n.name?.text ?? "",
    line: lineOf(n.name ?? n),
    bases: (n.heritageClauses ?? [])
      .filter((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
      .flatMap((h) => h.types.map((t) => read(t.expression, local))),
    marks: marks(n, local),
    members: n.members.flatMap((m) => {
      const name = m.name && keyText(m.name as ts.PropertyName)
      if (!name || !ts.isPropertyDeclaration(m)) return []
      return [
        {
          name,
          line: lineOf(m.name),
          type: m.type ? typeOf(m.type) : null,
          marks: marks(m, local),
          value: m.initializer ? read(m.initializer, local) : null,
        },
      ]
    }),
  })
  const make: Reader = (n, local): Value => {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) {
      return { is: "class", shape: shape(n, local) }
    }
    if (
      ts.isArrowFunction(n) ||
      ts.isFunctionExpression(n) ||
      ts.isFunctionDeclaration(n)
    ) {
      const inside = [...local, parameters(n)]
      const params = n.parameters.map((p) =>
        ts.isIdentifier(p.name) ? p.name.text : ""
      )
      if (!n.body) return { is: "function", gives: null }
      if (!ts.isBlock(n.body)) {
        return { is: "function", gives: read(n.body, inside), params }
      }
      const gives = given(n.body)
      return {
        is: "function",
        gives: gives && read(gives, [...inside, declared(n.body)]),
        params,
      }
    }
    if (ts.isStringLiteralLike(n)) return { is: "text", text: n.text }
    if (ts.isIdentifier(n)) {
      for (let i = local.length - 1; i >= 0; i--) {
        const was = local[i].get(n.text)
        if (was === undefined) continue
        const v: Value = { is: "name", name: n.text, local: true }
        // `x = x.next()`: inside, it is what it was before. Values never
        // contain themselves, so whoever walks through one gets to an end.
        if (!was || open.has(was.from)) return v
        open.add(was.from)
        const from = read(was.from, local.slice(0, i + 1))
        v.means = was.path.reduce(member, from)
        open.delete(was.from)
        known.set(n, v)
        return v
      }
      return { is: "name", name: n.text }
    }
    if (n.kind === ts.SyntaxKind.ThisKeyword) {
      return { is: "name", name: "this", local: true }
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
        spreadAt: [],
      }
      for (const p of n.properties) {
        if (ts.isSpreadAssignment(p)) {
          out.spreads.push(read(p.expression, local))
          out.spreadAt!.push(out.entries.length)
          continue
        }
        const key = keyText(p.name)
        const value: Value = ts.isPropertyAssignment(p)
          ? read(p.initializer, local)
          : ts.isShorthandPropertyAssignment(p)
            ? read(p.name, local)
            : { is: "function", gives: null }
        // A computed key adds something; what it is called is not known.
        if (key === null) {
          out.spreads.push({ is: "opaque", what: "a computed name" })
          out.spreadAt!.push(out.entries.length)
        } else out.entries.push({ key, value, line: lineOf(p) })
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
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      // `flag && x` is x, or nothing worth following.
      const no: Value = { is: "literal", text: "false" }
      return { is: "either", options: [read(n.right, local), no] }
    }
    if (ts.isConditionalExpression(n)) {
      return {
        is: "either",
        options: [read(n.whenTrue, local), read(n.whenFalse, local)],
      }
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
