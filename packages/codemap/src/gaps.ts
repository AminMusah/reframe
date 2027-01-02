import type { Evidence, Gap } from "./types"

/** A listed file the scanner was not given, and why. */
export type Unread = { path: string; why: "too-large" | "not-wanted" }

/** Programs in languages nobody reads yet. Pictures and prose are not misses. */
const LANGUAGES: Record<string, string> = {
  py: "Python",
  rb: "Ruby",
  php: "PHP",
  go: "Go",
  rs: "Rust",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  scala: "Scala",
  cs: "C#",
  fs: "F#",
  vb: "Visual Basic",
  swift: "Swift",
  dart: "Dart",
  ex: "Elixir",
  exs: "Elixir",
  erl: "Erlang",
  clj: "Clojure",
  hs: "Haskell",
  c: "C",
  cc: "C++",
  cpp: "C++",
  lua: "Lua",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  mdx: "MDX",
  graphql: "GraphQL",
  proto: "Protocol Buffers",
}

export const languageOf = (path: string): string | null => {
  const ext = /\.([a-z]+)$/i.exec(path)?.[1].toLowerCase() ?? ""
  return Object.hasOwn(LANGUAGES, ext) ? LANGUAGES[ext] : null
}

export const PROJECT = "project"

export const ASSET =
  /\.(css|s[ac]ss|less|styl|json5?|ya?ml|toml|csv|svg|png|jpe?g|gif|webp|avif|ico|bmp|mp[34]|webm|wav|ogg|pdf|html?|md|txt|wasm|woff2?|ttf|otf|eot|glsl|vert|frag|wgsl|glb|gltf|bin|node)$/i

/**
 * An import that needs no gap of its own: a picture, a style, a data file,
 * types, a generated folder, or a file whose language already has one.
 */
export function isSettled(
  spec: string,
  places: (spec: string) => string[],
  listed: ReadonlySet<string>
): boolean {
  const bare = spec.replace(/[?#!].*$/, "")
  if (ASSET.test(bare) || /(^|\/)_{0,2}generated(__)?(\/|$)/.test(bare)) {
    return true
  }
  return places(bare)
    .flatMap((p) => [p, `${p}.json`, `${p}.d.ts`, `${p}/index.d.ts`])
    .some(
      (p) =>
        // In a language that is not read: that is already said, once.
        listed.has(p) && !/(?<!\.d)\.[cm]?[jt]sx?$/.test(p)
    )
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/**
 * What the map does not know. Each kind has one sentence and one line on the
 * map however often it happens, so that a long list cannot bury it.
 */
export class Gaps {
  private found = new Map<string, Gap & { things: Set<string> }>()

  private add(
    kind: Gap["kind"],
    on: string,
    about: string,
    thing: string,
    at: Evidence,
    says: (things: string[]) => string
  ) {
    const id = [kind, on, about].join("|")
    const g = this.found.get(id) ?? {
      id,
      kind,
      on,
      says: "",
      evidence: [],
      things: new Set<string>(),
    }
    g.things.add(thing)
    g.evidence.push(at)
    g.says = says([...g.things])
    this.found.set(id, g)
  }

  language(name: string, file: string) {
    this.add(
      "not-read",
      PROJECT,
      name,
      file,
      { file, line: 1 },
      (files) =>
        `${count(files.length, `${name} file`)} ${files.length === 1 ? "was" : "were"} not read. Reframe does not understand ${name} yet, so anything defined there is missing.`
    )
  }

  tooLarge(file: string) {
    this.add("not-read", PROJECT, "size", file, { file, line: 1 }, (files) =>
      files.length === 1
        ? `${file} is too large to read.`
        : `${files.length} files are too large to read.`
    )
  }

  /** A library that defines tables, in a way the scanner cannot read. */
  unreadable(app: string, library: string, at: Evidence) {
    this.add(
      "not-understood",
      app,
      library,
      library,
      at,
      () =>
        `Uses ${library}, which Reframe cannot read yet. Its tables are missing.`
    )
  }

  noTables(database: string, name: string, word: string, at: Evidence) {
    this.add(
      "nothing-found",
      database,
      "",
      name,
      at,
      () =>
        `The code uses ${name}, but no ${word}s were found. They are probably defined in a way Reframe cannot read.`
    )
  }

  noFields(database: string, table: string, at: Evidence) {
    this.add(
      "nothing-found",
      database,
      "fields",
      table,
      at,
      (tables) => `The fields of ${tables.join(", ")} could not be read.`
    )
  }

  someFields(database: string, table: string, at: Evidence) {
    this.add(
      "nothing-found",
      database,
      "partial",
      table,
      at,
      (tables) =>
        `${tables.join(", ")} may have more fields than shown: some come from code that could not be followed.`
    )
  }

  notRead(database: string, what: string, at: Evidence) {
    this.add(
      "nothing-found",
      database,
      `read ${what}`,
      what,
      at,
      () => `Could not read ${what}, so something may be missing.`
    )
  }

  noDatabase(library: string, at: Evidence) {
    this.add(
      "nothing-found",
      PROJECT,
      library,
      library,
      at,
      () =>
        `${library} tables are declared, but no code was found that connects to a database, so they are not shown.`
    )
  }

  otherModels(database: string, at: Evidence) {
    this.add(
      "nothing-found",
      database,
      "models",
      at.file,
      at,
      (files) =>
        `The models in ${files.join(", ")} are not shown: only the Prisma file that names the database is read.`
    )
  }

  notFollowed(on: string, what: string, at: Evidence) {
    this.add("not-followed", on, "", what, at, (all) =>
      all.length === 1
        ? `${what} could not be followed.`
        : `${all.length} names could not be followed: ${all.join(", ")}.`
    )
  }

  /** Not an alarm: most of these are helpers. One line for the project. */
  unknownLibrary(name: string, at: Evidence) {
    this.add(
      "unknown-library",
      PROJECT,
      "",
      name,
      at,
      (names) =>
        `Reframe does not know what these packages do: ${names.sort().join(", ")}. If one connects to something, it is not on the map.`
    )
  }

  /** Code that was not read or not followed could use anything. */
  leavesDoubt() {
    return [...this.found.values()].some(
      (g) => g.kind === "not-read" || g.kind === "not-followed"
    )
  }

  all(): Gap[] {
    const rank = (e: Evidence) =>
      `${e.file}\0${String(e.line).padStart(8, "0")}`
    return [...this.found.values()]
      .map(({ things: _, ...g }) => ({
        ...g,
        evidence: g.evidence.sort((a, b) => (rank(a) < rank(b) ? -1 : 1)),
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
  }
}
