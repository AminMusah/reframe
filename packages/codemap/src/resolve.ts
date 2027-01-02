import { isBuiltin } from "node:module"
import { posix } from "node:path"

import { parseJson as json } from "./syntax/json"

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

/** Languages whose files find each other through packages, not paths. */
const SPACED = /^space:|\.(java|cs|go|rb|php)$/
export const spacePath = (space: string, from: string) =>
  `space:${space}.${from.slice(from.lastIndexOf(".") + 1)}`

export class Resolver {
  private configs = new Map<string, Paths | null>()
  private cache = new Map<string, string | null>()
  constructor(
    private files: Files,
    private packages: Manifest[]
  ) {}

  /** The project file a specifier means, or null for anything outside. */
  resolve(spec: string, from: string): string | null {
    if (SPACED.test(from)) return this.space(spec, from)
    const dir = posix.dirname(from)
    const key = `${dir}\0${spec}`
    let hit = this.cache.get(key)
    if (hit === undefined) {
      const py = from.endsWith(".py") ? this.python(spec, from) : null
      hit = from.endsWith(".py")
        ? py && this.kept(py)
          ? py
          : null
        : this.find(spec, dir)
      this.cache.set(key, hit)
    }
    return hit
  }

  private spaces: ReadonlySet<string> = new Set()
  /** Go writes the address of a module in front of its folders. */
  private goModules = [...this.files].flatMap(([path, text]) => {
    const name =
      posix.basename(path) === "go.mod" && /^module\s+(\S+)/m.exec(text)?.[1]
    return name ? [{ name, dir: posix.dirname(path) }] : []
  })

  /** Packages and namespaces; see `withSpaces` in link.ts. */
  addSpaces(spaces: ReadonlySet<string>) {
    this.spaces = spaces
    this.inSpaces.clear()
  }

  private space(spec: string, from: string): string | null {
    if (from.startsWith("space:")) return spec
    const language = from.slice(from.lastIndexOf("."))
    let known = this.inSpaces.get(language)
    if (!known) this.inSpaces.set(language, (known = new Map()))
    let hit = known.get(spec)
    if (hit === undefined) known.set(spec, (hit = this.findSpace(spec, from)))
    return hit
  }
  private inSpaces = new Map<string, Map<string, string | null>>()

  private findSpace(spec: string, from: string): string | null {
    let name = spec
    if (from.endsWith(".go") && !this.spaces.has(spacePath(spec, from))) {
      const m = this.goModules.find(
        (x) => spec === x.name || spec.startsWith(`${x.name}/`)
      )
      if (!m) return null
      name = posix.join(m.dir, spec.slice(m.name.length + 1))
    }
    const path = spacePath(name, from)
    return this.spaces.has(path) ? path : null
  }

  /** The file `name` inside the package `spec`, as a specifier. */
  within(spec: string, name: string, from: string): string | null {
    if (!from.endsWith(".py") || name === "*") return null
    const sub = spec.endsWith(".") ? spec + name : `${spec}.${name}`
    return this.resolve(sub, from) ? sub : null
  }

  private python(spec: string, from: string): string | null {
    const dots = /^\.*/.exec(spec)![0].length
    const path = spec.slice(dots).replaceAll(".", "/")
    const at = (dir: string) =>
      (path ? [`${posix.join(dir, path)}.py`] : [])
        .concat(posix.join(dir, path, "__init__.py"))
        .find((p) => this.files.has(p) && p !== from) ?? null
    let dir = posix.dirname(from)
    if (dots) return at(posix.join(dir, ...Array(dots - 1).fill("..")))
    for (;;) {
      // Python starts looking where packages start, not inside one.
      if (!this.files.has(posix.join(dir, "__init__.py"))) {
        const hit = at(dir) ?? at(posix.join(dir, "src"))
        if (hit) return hit
      }
      if (dir === ".") return null
      dir = posix.dirname(dir)
    }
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

  /** Each setting is inherited on its own; of several parents the last wins. */
  private readConfig(path: string): Paths {
    const home = posix.dirname(path)
    type Found = {
      root?: string
      paths?: Record<string, string[]>
      in?: string
    }
    const read = (p: string, above: string[]): Found => {
      const c = json(this.files.get(p))
      if (!c || above.includes(p)) return {}
      const dir = posix.dirname(p)
      const here = (x: string) =>
        x.startsWith("${configDir}")
          ? posix.join(home, x.slice("${configDir}".length))
          : posix.join(dir, x)
      const out: Found = {}
      for (const e of [c.extends].flat()) {
        if (typeof e !== "string") continue
        // `"@shop/config/base.json"`, a package of the same project.
        const owner = this.packages.find(
          (m) => m.name && (e === m.name || e.startsWith(`${m.name}/`))
        )
        if (!e.startsWith(".") && !owner) continue
        const at = owner
          ? posix.join(owner.dir, e.slice(owner.name!.length) || "tsconfig")
          : posix.join(dir, e)
        const up = read(this.files.has(at) ? at : `${at}.json`, [...above, p])
        if (up.root !== undefined) out.root = up.root
        if (up.paths) Object.assign(out, { paths: up.paths, in: up.in })
      }
      const o = (c.compilerOptions ?? {}) as {
        baseUrl?: string
        paths?: Record<string, string[]>
      }
      if (o.baseUrl) out.root = here(o.baseUrl)
      if (o.paths) Object.assign(out, { paths: o.paths, in: dir })
      return out
    }
    const { root, paths = {}, in: dir = "." } = read(path, [])
    const base = root ?? dir
    const placed = Object.entries(paths).map(([k, to]) => [
      k,
      to.map((t) =>
        t.startsWith("${configDir}")
          ? posix.relative(
              base,
              posix.join(home, t.slice("${configDir}".length))
            )
          : t
      ),
    ])
    // TypeScript takes an exact name first, then the longest beginning.
    const weight = (k: string) => (k.includes("*") ? k.indexOf("*") : Infinity)
    placed.sort(([a], [b]) => {
      const [x, y] = [weight(a as string), weight(b as string)]
      return x === y ? 0 : y - x
    })
    return { root, base, paths: Object.fromEntries(placed) }
  }
}
