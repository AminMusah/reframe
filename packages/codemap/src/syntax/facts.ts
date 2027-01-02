import type { Call, Shape, Value } from "./value"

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
  sql: { text: string; line: number; by?: string }[]
  /** `generateText({ model: "anthropic/…" })`: who was called, and with what. */
  models: { fn: string; model: Value; line: number }[]
  /** Every call it makes to something that is not its own local. */
  calls: Call[]
  /** Classes, wherever in it they are written. */
  classes: Shape[]
  /** Names it asks things for, whatever they are: `context.Orders`. */
  touches?: Set<string>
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
  /** The package or namespace its declarations belong to. */
  space?: string
  /** Packages and namespaces whose names it uses without saying where from. */
  opens?: string[]
  /** The same, for every file of the language: `global using`. */
  opensForAll?: string[]
  /** An unknown name is a library's: Ruby says nothing about where from. */
  loose?: true
}

/** Statements that run on import belong to the module itself. */
export const MODULE = ""

/** `"/pay"` is an address; `"/pay.js"` and `"src/pay"` could be files. */
export const namesFile = (word: string) =>
  /^[\w@./-]+\.([cm]?[jt]sx?|py|rb|php|go|java|cs)$/.test(word) ||
  /^[\w@.][\w@.-]*\/[\w@./-]+$/.test(word)

/** Words in a script or a settings file that could be files. */
export const filesIn = (text: string) => [
  ...text.split(/[\s"'`=;,()[\]{}]+/).filter(namesFile),
  // `node worker`
  ...[
    ...text.matchAll(
      /\b(?:node|tsx|ts-node|bun|deno run|python3?)\s+([\w-]+)(?=\s|$|["';)&|])/g
    ),
  ].map((m) => `./${m[1]}`),
]

/** Has nothing of its own: on `{}`, "constructor" would already be there. */
const names = <T>(): Record<string, T> => Object.create(null)

export const emptyFacts = (path: string, broken: boolean): FileFacts => ({
  path,
  broken,
  imports: names(),
  bare: [],
  specs: [],
  computed: [],
  mentions: [],
  reexports: [],
  exports: names(),
  decls: names(),
  values: names(),
})

export const declIn = (facts: FileFacts, name: string, line: number): Decl =>
  Object.hasOwn(facts.decls, name)
    ? facts.decls[name]
    : (facts.decls[name] = {
        line,
        refs: [],
        urls: [],
        env: [],
        requests: false,
        tableCalls: [],
        sql: [],
        models: [],
        calls: [],
        classes: [],
      })

/** Where a statement starts; "Could not create table" is a message. */
export const TABLE_SQL =
  /(^|[;)\n]|\bbegin\b|\*\/)\s*(create|alter|drop|rename)\s+(\w+\s+){0,3}table\b/i
const SQL =
  /\bselect\b[\s\S]*\bfrom\b|\binsert\s+into\b|\bupdate\b[\s\S]*\bset\b|\bdelete\s+from\b/i

/** What a text can give away: a file, an address, a query. */
export function noteText(
  text: string,
  line: number,
  called: boolean,
  owner: Decl,
  facts: FileFacts,
  /** The function it is written in. */
  by?: string
) {
  if (text.length < 300) {
    for (const word of text.split(/\s+/)) {
      if (namesFile(word)) facts.mentions.push(word)
    }
  }
  const host = /^(?:https?|wss?):\/\/([^/?#:\s]+)/i.exec(text.trim())?.[1]
  if (host && /^[a-z0-9.-]+$/i.test(host)) {
    owner.urls.push({ host: host.toLowerCase(), line, called })
  }
  if (TABLE_SQL.test(text) || SQL.test(text))
    owner.sql.push({ text, line, ...(by && { by }) })
}

/** `this.db.model()`, or a call on a parameter: no import leads there. */
export function startsLocally(v: Value): boolean {
  for (;;) {
    if (v.is === "call") v = v.callee
    else if (v.is === "member") v = v.of
    else if (v.is === "name" && v.means) v = v.means
    else if (v.is === "name") return !!v.local
    else if (v.is === "either") return v.options.every(startsLocally)
    else return v.is !== "module" && v.is !== "class"
  }
}

/** Keeps a call if something may be known about it later. */
/** Which classes are meant, said by what they are built on. */
export const CHECKS_TYPE = /^(IsSubclassOf|IsAssignableFrom|IsAssignableTo)$/

export function noteCall(call: Call, owner: Decl) {
  const { callee } = call
  // `db.model(…)` on a parameter, `this.db.model(…)`, or `model(…)` when that
  // is what was handed over: a library may still recognise it.
  const on = callee.is === "member" ? callee.of : callee
  const root = on.is === "member" ? on.of : on
  const onLocal = root.is === "name" && !!root.local
  const asks = callee.is === "member" && CHECKS_TYPE.test(callee.name)
  if (onLocal || asks || !startsLocally(call)) owner.calls.push(call)
}
