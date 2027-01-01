import ts from "typescript"
import { isBuiltin } from "node:module"
import { posix } from "node:path"

import type { FileFacts } from "./extract"

export type Files = ReadonlyMap<string, string>

export type Manifest = {
  /** Folder of the package.json, "" for the root. */
  dir: string
  name: string
  deps: Set<string>
  /** `deps`, and what it expects or can do without. */
  named: Set<string>
  scripts: Record<string, string>
  main: string[]
  bin: string[]
  exports: Record<string, string[]>
  workspaces: boolean
}

const json = (text: string | undefined): Record<string, unknown> | null => {
  if (text === undefined) return null
  const { config } = ts.parseConfigFileTextToJson("x.json", text)
  return config && typeof config === "object" ? config : null
}
export const parseJson = json

/** Every string inside an `exports` target, whatever its conditions. */
const targets = (v: unknown): string[] =>
  typeof v === "string"
    ? [v]
    : v && typeof v === "object"
      ? Object.values(v).flatMap(targets)
      : []

export function manifests(files: Files): Manifest[] {
  const out: Manifest[] = []
  for (const [path, text] of files) {
    if (posix.basename(path) !== "package.json") continue
    const p = json(text)
    if (!p) continue
    const dir = path === "package.json" ? "" : posix.dirname(path)
    const exp = p.exports as Record<string, unknown> | string | undefined
    const subpaths =
      exp && typeof exp === "object" && Object.keys(exp)[0]?.startsWith(".")
        ? Object.fromEntries(
            Object.entries(exp).map(([k, v]) => [k, targets(v)])
          )
        : exp
          ? { ".": targets(exp) }
          : {}
    const pnpm = files.get(posix.join(dir, "pnpm-workspace.yaml"))
    const named = (...keys: string[]) =>
      new Set(keys.flatMap((k) => Object.keys((p[k] as object) ?? {})))
    out.push({
      dir,
      name: typeof p.name === "string" ? p.name : posix.basename(dir),
      deps: named("dependencies", "devDependencies"),
      named: named(
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies"
      ),
      scripts: (p.scripts as Record<string, string>) ?? {},
      main: [p.module, p.main].filter(
        (x): x is string => typeof x === "string"
      ),
      bin: targets(p.bin),
      exports: subpaths,
      workspaces:
        !!p.workspaces || (!!pnpm && /packages:\s*\n\s*-\s*\S/.test(pnpm)),
    })
  }
  return out.sort((a, b) => b.dir.length - a.dir.length)
}

const EXT = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]

/** A path as written → a source file, allowing for extensions and builds. */
export function toSource(files: Files, path: string): string | null {
  const p = posix.normalize(path).replace(/^\.\//, "")
  if (p.startsWith("..")) return null
  const tries = [p]
  const bare = p.replace(/\.(d\.)?[cm]?[jt]sx?$/, "")
  for (const base of bare === p ? [p] : [bare, p]) {
    tries.push(...EXT.map((e) => base + e))
    tries.push(...EXT.map((e) => posix.join(base, `index${e}`)))
  }
  for (const t of tries)
    if (EXT.some((e) => t.endsWith(e)) && files.has(t)) return t
  const built = /^(.*?)(?:^|\/)(dist|build|lib|out)\/(.+)$/.exec(p)
  if (built) {
    const [, dir, , rest] = built
    for (const src of ["src", ""]) {
      const s = posix.join(dir, src, rest)
      if (s !== p) {
        const hit = toSource(files, s)
        if (hit) return hit
      }
    }
  }
  return null
}

type Paths = {
  /** `baseUrl`, if a config says it: every folder in it can be imported. */
  root?: string
  /** What the targets in `paths` are relative to. */
  base: string
  paths: Record<string, string[]>
}

export class Resolver {
  private configs = new Map<string, Paths | null>()
  private cache = new Map<string, string | null>()
  constructor(
    private files: Files,
    private packages: Manifest[]
  ) {}

  /** The project file a specifier means, or null for anything outside. */
  resolve(spec: string, from: string): string | null {
    const dir = posix.dirname(from)
    const key = `${dir}\0${spec}`
    let hit = this.cache.get(key)
    if (hit === undefined) this.cache.set(key, (hit = this.find(spec, dir)))
    return hit
  }

  /** A file that is not part of the map must not be an answer either. */
  keepOnly(kept: (path: string) => boolean) {
    for (const [k, v] of this.cache) if (v && !kept(v)) this.cache.delete(k)
    this.kept = kept
  }
  private kept: (path: string) => boolean = () => true

  private find(spec: string, dir: string): string | null {
    const hit = this.search(spec.replace(/\?.*$/, ""), dir)
    return hit && this.kept(hit) ? hit : null
  }

  /** Where in the project a path would be, whether or not it is code. */
  places(spec: string, from: string): string[] {
    const dir = posix.dirname(from)
    if (spec.startsWith(".")) return [posix.join(dir, spec)]
    const cfg = this.config(dir)
    if (!cfg) return []
    const out = cfg.root === undefined ? [] : [posix.join(cfg.root, spec)]
    for (const [pattern, to] of Object.entries(cfg.paths)) {
      const [pre, post = ""] = pattern.split("*")
      if (!pattern.includes("*") || !spec.startsWith(pre)) continue
      const mid = spec.slice(pre.length, spec.length - post.length)
      out.push(...to.map((t) => posix.join(cfg.base, t.replace("*", mid))))
    }
    return out
  }

  private search(spec: string, dir: string): string | null {
    if (spec.startsWith(".")) {
      const at = posix.join(dir, spec)
      const own = json(this.files.get(posix.join(at, "package.json")))?.main
      return (
        toSource(this.files, at) ??
        (typeof own === "string"
          ? toSource(this.files, posix.join(at, own))
          : null)
      )
    }
    const cfg = this.config(dir)
    for (const [pattern, to] of Object.entries(cfg?.paths ?? {})) {
      const [pre, post] = pattern.split("*")
      if (
        pattern.includes("*")
          ? !(spec.startsWith(pre) && spec.endsWith(post))
          : spec !== pattern
      )
        continue
      const mid = spec.slice(pre.length, spec.length - (post?.length ?? 0))
      for (const t of to) {
        const hit = toSource(
          this.files,
          posix.join(cfg!.base, t.replace("*", mid))
        )
        if (hit) return hit
      }
    }
    if (isBuiltin(spec)) return null
    const under =
      cfg?.root !== undefined &&
      toSource(this.files, posix.join(cfg.root, spec))
    if (under) return under
    for (const p of this.packages) {
      if (spec !== p.name && !spec.startsWith(`${p.name}/`)) continue
      const sub = spec === p.name ? "." : `.${spec.slice(p.name.length)}`
      const listed = this.exported(p, sub)
      const guesses =
        sub === "."
          ? [...listed, ...p.main, "src/index", "index"]
          : [...listed, sub, posix.join("src", sub)]
      for (const g of guesses) {
        const hit = toSource(this.files, posix.join(p.dir, g))
        if (hit) return hit
      }
    }
    return null
  }

  private exported(p: Manifest, sub: string): string[] {
    if (p.exports[sub]) return p.exports[sub]
    for (const [k, v] of Object.entries(p.exports)) {
      const [pre, post = ""] = k.split("*")
      if (k.includes("*") && sub.startsWith(pre) && sub.endsWith(post)) {
        const mid = sub.slice(pre.length, sub.length - post.length)
        return v.map((t) => t.replace("*", mid))
      }
    }
    return []
  }

  /** `paths` of the nearest tsconfig, following `extends`. */
  private config(dir: string): Paths | null {
    const known = this.configs.get(dir)
    if (known !== undefined) return known
    const own = ["tsconfig.json", "jsconfig.json"]
      .map((f) => posix.join(dir, f))
      .find((f) => this.files.has(f))
    const found = own
      ? this.readConfig(own)
      : dir === "." || dir === ""
        ? null
        : this.config(posix.dirname(dir))
    this.configs.set(dir, found)
    return found
  }

  /** Each setting is inherited on its own: the nearest file that has it wins. */
  private readConfig(path: string): Paths {
    let root: string | undefined
    let paths: { in: string; to: Record<string, string[]> } | undefined
    const queue = [path]
    for (const p of queue) {
      const c = json(this.files.get(p))
      if (!c || queue.length > 20) continue
      const dir = posix.dirname(p)
      const o = (c.compilerOptions ?? {}) as {
        baseUrl?: string
        paths?: Record<string, string[]>
      }
      if (o.baseUrl) root ??= posix.join(dir, o.baseUrl)
      if (o.paths) paths ??= { in: dir, to: o.paths }
      // Of several parents, the last one wins.
      for (const e of [c.extends].flat().reverse()) {
        if (typeof e !== "string" || !e.startsWith(".")) continue
        const at = posix.join(dir, e)
        queue.push(this.files.has(at) ? at : `${at}.json`)
      }
    }
    return { root, base: root ?? paths?.in ?? ".", paths: paths?.to ?? {} }
  }
}

export type Target = { file: string; name: string }

/** Follow re-exports to the files that really define a name. */
export function definition(
  facts: ReadonlyMap<string, FileFacts>,
  resolver: Resolver,
  file: string,
  name: string,
  seen = new Set<string>()
): Target[] {
  const key = `${file}\0${name}`
  if (seen.has(key)) return []
  seen.add(key)
  const f = facts.get(file)
  if (!f) return []
  if (name === "*") {
    const own = Object.values(f.exports).flatMap((local) =>
      local_(facts, resolver, f, local, seen)
    )
    const passed = f.reexports.flatMap((r) => {
      const t = resolver.resolve(r.spec, file)
      return t ? definition(facts, resolver, t, r.name, seen) : []
    })
    return [...own, ...passed]
  }
  if (Object.hasOwn(f.exports, name)) {
    return local_(facts, resolver, f, f.exports[name], seen)
  }
  for (const r of f.reexports) {
    if (r.as !== name) continue
    const t = resolver.resolve(r.spec, file)
    return t ? definition(facts, resolver, t, r.name, seen) : []
  }
  for (const r of f.reexports) {
    if (r.as !== "*") continue
    const t = resolver.resolve(r.spec, file)
    const hit = t ? definition(facts, resolver, t, name, seen) : []
    if (hit.length) return hit
  }
  // `const Order = require("./order")`: `Order.find` is a member of the whole.
  return f.whole ? local_(facts, resolver, f, f.whole, seen) : []
}

/**
 * Whether a file has anything by this name. "outside" when it passes on a
 * library's export, where the name cannot be checked.
 */
export function offers(
  facts: ReadonlyMap<string, FileFacts>,
  resolver: Resolver,
  file: string,
  name: string,
  seen = new Set<string>()
): "yes" | "outside" | "no" {
  const f = facts.get(file)
  if (!f || seen.has(file)) return "no"
  seen.add(file)
  if (name === "*" || f.whole || Object.hasOwn(f.exports, name)) return "yes"
  let out: "outside" | "no" = "no"
  for (const r of f.reexports) {
    if (r.as === name) return "yes"
    if (r.as !== "*") continue
    const t = resolver.resolve(r.spec, file)
    const there = t ? offers(facts, resolver, t, name, seen) : "outside"
    if (there === "yes") return "yes"
    if (there === "outside") out = "outside"
  }
  return out
}

function local_(
  facts: ReadonlyMap<string, FileFacts>,
  resolver: Resolver,
  f: FileFacts,
  local: string,
  seen: Set<string>
): Target[] {
  if (Object.hasOwn(f.decls, local)) return [{ file: f.path, name: local }]
  const i = Object.hasOwn(f.imports, local) ? f.imports[local] : null
  if (!i || i.typeOnly) return []
  const t = resolver.resolve(i.spec, f.path)
  return t ? definition(facts, resolver, t, i.name, seen) : []
}
