import { isBuiltin } from "node:module"
import { posix } from "node:path"

import {
  DATABASES,
  databaseForImport,
  driverFor,
  hasClient,
  FRAMEWORKS,
  isHelper,
  isPlaceholderHost,
  packageOf,
  serviceForHost,
  serviceForPackage,
  signInForEnv,
  titleOf,
  storeOf,
  type DatabaseInfo,
  type ServiceInfo,
} from "./catalog"
import {
  ASSET,
  Gaps,
  isSettled,
  languageOf,
  PROJECT,
  type Unread,
} from "./gaps"
import {
  manifests,
  Resolver,
  toSource,
  type Files,
  type Manifest,
} from "./resolve"
import {
  LIBRARIES,
  sqlEngine,
  type Engine,
  type Library,
  type Ref,
  type TableClaim,
  type Unreadable,
} from "./libraries"
import { Linker, type Origin, type Placed, type Target } from "./link"
import { alike } from "./words"
import { parseJson } from "./syntax/json"
import { isCode, JAVASCRIPT, readCode } from "./syntax"
import {
  emptyFacts,
  filesIn,
  MODULE,
  type Decl,
  type FileFacts,
  type Import,
  startsLocally,
  TABLE_SQL,
} from "./syntax/facts"
import {
  ecosystemOf,
  ECOSYSTEMS,
  isPackageList,
  type Ecosystem,
} from "./ecosystems"
import type { Call, Shape, Value } from "./syntax/value"
import { Ledger, type LedgerTable } from "./ledger"
import { mentioned, replay } from "./syntax/sql"
import { parsePrisma } from "./syntax/prisma"
import {
  edgeKey,
  type ArchMap,
  type Evidence,
  type MapEdge,
  type MapNode,
} from "./types"

/**
 * Files in, architecture out. No disk, no clock, no network, no model: the
 * same files always give the same map.
 */

const CODE = /\.\w+$/
const SKIP =
  /(^|\/)(node_modules|dist|build|out|coverage|vendor|_generated|generated|__generated__|\.[^/]+)\//
const TEST =
  /(^|\/)(tests?|__tests__|__mocks__|e2e|cypress|playwright|fixtures|__fixtures__|testing|testdata|examples?|stories)\/|[.-](test|spec|stories|e2e|bench)\.[^/]+$|[./-]test-(support|utils?|helpers?|server)\.[^/]+$|(^|\/)(test_[^/]+|conftest|[^/]+_test)\.py$|_test\.go$|_(spec|test)\.rb$|(^|\/)spec\/.*\.rb$|(^|\/)[^/]*\.?Tests?\/.*\.cs$|(^|\/)testFixtures\//
const DOTFILE = /(^|\/)\.[^/]+$/
/** Settings for a tool, unless the project's own code imports them. */
const CONFIG = /(^|\/)[^/]+\.config\.[^/]+$/
/** Somebody else's code, made small; the project only hands it out. */
const SMALL = /\.min\.[cm]?js$/
const DTS = /\.d\.[cm]?ts$/

/** What a tool writes from other code: EF's snapshots, designers, generators. */
const WRITTEN =
  /\.(designer|g|g\.i)\.cs$|ModelSnapshot\.cs$|(^|\/)_ide_helper\w*\.php$/i
/** `src/main/java/shop/adapter/out/`: below it, folders are package names. */
const PACKAGES =
  /^(.*?(^|\/)src\/\w+\/(java|kotlin|scala|groovy)\/).*\/([^/]+)$/
/** In `down`, or `mySQLDown`: runs only when a migration is taken back. */
const undoes = (x: { by?: string }) => /down$/i.test(x.by ?? "")
const MIGRATION = /(^|\/)migrations?\//i
const nameOfFile = (p: string) => p.slice(p.lastIndexOf("/") + 1)
/** Made and dropped by one function: a place to work, or a trial. */
const goneAgain = (
  made: { text: string; by?: string },
  after: { text: string; by?: string }[]
) => {
  const name = /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?\W?(\w+)/i.exec(
    made.text
  )?.[1]
  const drop = new RegExp(`\\bdrop\\s+table\\b[^;]*\\b${name}\\b`, "i")
  return !!name && after.some((s) => s.by === made.by && drop.test(s.text))
}
const skipped = (p: string) => {
  const where = p.replace(PACKAGES, "$1$4")
  return SKIP.test(where) || TEST.test(where)
}

/** Files the map is made from. Tests describe the system; they are not it. */
export const isSource = (p: string) =>
  isCode(p) &&
  !skipped(p) &&
  !WRITTEN.test(p) &&
  !DOTFILE.test(p) &&
  !SMALL.test(p) &&
  !DTS.test(p)

/** Laravel's `schema:dump` ends in .dump. Any other dump may hold data. */
export const isSql = (p: string) =>
  /\.sql$|(^|\/)database\/schema\/[^/]+-schema\.dump$/.test(p)

/** Everything worth reading, and the only things ever read. Never `.env`. */
export const isRelevant = (p: string) =>
  isSource(p) ||
  (!skipped(p) && !DOTFILE.test(p) && isSql(p)) ||
  (!skipped(p) && !DOTFILE.test(p) && isPackageList(p)) ||
  (!skipped(p) &&
    !DOTFILE.test(p) &&
    /(^|\/)(package\.json|[tj]sconfig[^/]*\.json|convex\.json|vercel\.json|pnpm-workspace\.yaml|fly\.toml|wrangler\.(toml|jsonc?)|(docker-)?compose[^/]*\.ya?ml|Dockerfile[^/]*|[^/]+\.Dockerfile|Procfile|Makefile|justfile|index\.html|(render|app|serverless|cloudbuild|docker-stack)\.ya?ml|(netlify|railway|nixpacks)\.toml|Directory\.Build\.props|(ecosystem|app|railway|nodemon)[^/]*\.json)$|\.(prisma|sh|service)$/.test(
      p
    )) ||
  // What it starts is used, though not by the program itself.
  /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)

/** Parses survive between scans; a file is read again only when it changes. */
export type Cache = Map<string, { text: string; facts: FileFacts }>

/** One kind of thing that runs, or a shared package. */
type Unit = {
  id: string
  dir: string
  kind: "app" | "package"
  name: string
  tech?: string
  convex?: boolean
  manifest?: Manifest
  evidence: Evidence[]
  files: string[]
  /** Absent for JavaScript. */
  ecosystem?: Ecosystem
}

type Use = {
  node: string
  file: string
  line: number
  unsure?: boolean
  /** A query's text names a table; only a client proves the connection. */
  textOnly?: boolean
}

/** Constants that hold an address the program itself talks to. */
const ENDPOINT =
  /(api|base|auth|authorize|authorization|token|oauth|endpoint|origin|webhook|gateway)s?[_-]?(url|uri|host|origin|base|endpoint)?$|(api|base|auth|oauth|token|webhook)[_-]?\w*(url|uri|host|origin|endpoint)$/i

/** Thousands of nested expressions exhaust the stack; that is one lost file. */
function readOrGiveUp(path: string, text: string): FileFacts {
  try {
    return readCode(path, text)
  } catch (e) {
    if (e instanceof RangeError) return emptyFacts(path, true)
    throw e
  }
}

/** What a package says about itself, not about what it runs. */
const OWN_FILES = {
  name: undefined,
  main: undefined,
  module: undefined,
  types: undefined,
  typings: undefined,
  exports: undefined,
  imports: undefined,
  files: undefined,
  bin: undefined,
  dependencies: undefined,
  devDependencies: undefined,
}

/** Clients that talk to an app built on the same framework. */
const PEERS: Record<string, string> = { "eve/client": "eve" }

export function scan(
  files: Files,
  projectName: string,
  cache: Cache = new Map(),
  unread: Unread[] = [],
  libraries: Library[] = LIBRARIES
): ArchMap {
  const broken: string[] = []
  const facts = new Map<string, FileFacts>()
  for (const [path, text] of files) {
    if (!isSource(path)) continue
    const old = cache.get(path)
    let f = old?.text === text ? old.facts : null
    if (!f) {
      f = readOrGiveUp(path, text)
      // Half-typed code: keep what the file last said, and say so.
      if (f.broken && old && !old.facts.broken) {
        broken.push(path)
        facts.set(path, old.facts)
        continue
      }
      cache.set(path, { text, facts: f })
    }
    if (f.broken) broken.push(path)
    facts.set(path, f)
  }
  for (const p of cache.keys()) if (!files.has(p)) cache.delete(p)
  return new Assembly(
    files,
    facts,
    projectName,
    broken.sort(),
    unread,
    libraries
  ).map()
}

class Assembly {
  private nodes = new Map<string, MapNode>()
  private edges = new Map<string, MapEdge>()
  private gaps = new Gaps()
  private packages: Manifest[]
  private resolver: Resolver
  private link: Linker
  private units: Unit[] = []
  private unitOf = new Map<string, Unit>()
  /** Outside things each declaration touches: "file\0decl" → uses. */
  private uses = new Map<string, Use[]>()
  private reached = new Set<string>()

  constructor(
    private files: Files,
    private facts: Map<string, FileFacts>,
    private projectName: string,
    private broken: string[],
    private unread: Unread[],
    private libraries: Library[]
  ) {
    this.packages = manifests(files)
    this.resolver = new Resolver(files, this.packages)
    this.dropToolSettings()
    const opened = new Map(
      ECOSYSTEMS.flatMap((e) => {
        const all = [...files].flatMap(([p, t]) => e.opens?.(p, t) ?? [])
        return all.length ? [["cs", all] as const] : []
      })
    )
    this.link = new Linker(
      facts,
      this.resolver,
      (m) => libraries.some((l) => l.modules.test(m)),
      opened
    )
  }

  private dropToolSettings() {
    const kept = new Set([...this.facts.keys()].filter((p) => !CONFIG.test(p)))
    // A Set hands out what is added while it is being walked.
    for (const p of kept) {
      for (const s of this.facts.get(p)!.specs) {
        const to = s.typeOnly ? null : this.resolver.resolve(s.spec, p)
        if (to && this.facts.has(to)) kept.add(to)
      }
    }
    for (const p of [...this.facts.keys()]) {
      if (!kept.has(p)) this.facts.delete(p)
    }
    this.resolver.keepOnly((p) => this.facts.has(p))
    this.broken = this.broken.filter((p) => this.facts.has(p))
  }

  map(): ArchMap {
    this.findUnits()
    this.addTree()
    this.findUses()
    this.addTables()
    this.addCodeEdges()
    const packages = this.follow()
    this.findGaps()
    this.markUnused()
    const byId = <T extends { id: string }>(a: T, b: T) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    return {
      name: this.projectName,
      nodes: [...this.nodes.values()].sort(byId),
      edges: [...this.edges.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, e]) => e),
      packages,
      broken: this.broken,
      gaps: this.gaps.all(),
    }
  }

  /* ---------- what runs ---------- */

  private findUnits() {
    const sources = [...this.facts.keys()].filter((p) => JAVASCRIPT.test(p))
    const inDir = (dir: string) => (p: string) =>
      dir === "" || p.startsWith(`${dir}/`)

    for (const m of this.packages) {
      const at = posix.join(m.dir, "package.json")
      const own = sources.filter(
        (p) =>
          inDir(m.dir)(p) &&
          !this.packages.some(
            (o) => o !== m && o.dir.length > m.dir.length && inDir(o.dir)(p)
          )
      )
      if (!own.length) continue
      const fw = FRAMEWORKS.find(([re]) => [...m.deps].some((d) => re.test(d)))
      const vite = !fw && m.deps.has("vite") && m.deps.has("react")
      // What the script ends in is what stays running; a library's "dev"
      // usually ends in a compiler.
      const starts = ["start", "dev", "serve"].some((s) => {
        const last = m.scripts[s]?.split("&&").at(-1)
        return (
          !!last &&
          !/\b(tsc|tsup|turbo|nx|rollup|unbuild|tsdown|storybook)\b/.test(last)
        )
      })
      const eve =
        m.deps.has("eve") &&
        ["start", "dev"].some((s) => /\beve\b/.test(m.scripts[s] ?? ""))
      // The root of a monorepo only holds the others.
      const holder = m.workspaces && !fw && this.packages.length > 1
      if (holder) continue
      const single = this.packages.filter((p) => !p.workspaces).length <= 1
      const alone = m.dir === "" || single
      // A UI kit depends on Next.js too; only something that starts is an app.
      const runs = starts
      this.units.push({
        id: `${runs || alone ? "app" : "package"}:${m.dir || "."}`,
        dir: m.dir,
        kind: runs || alone ? "app" : "package",
        name:
          alone && (fw || vite)
            ? (fw?.[2] ?? "Frontend")
            : m.dir
              ? sentence(posix.basename(m.dir))
              : sentence(m.name.replace(/^@[^/]+\//, "")) || "Scripts",
        tech: fw?.[1] ?? (vite ? "React" : eve ? "eve" : undefined),
        manifest: m,
        evidence: [{ file: at, line: this.lineIn(at, /"name"/) }],
        files: [],
      })
    }
    if (!this.units.some((u) => u.dir === "") && !this.packages.length) {
      // Scripts for the pages of a program in another language are part of it.
      if (sources.length && ![...this.facts.keys()].some(ecosystemOf))
        this.units.push({
          id: "app:.",
          dir: "",
          kind: "app",
          name: sentence(this.projectName),
          evidence: [{ file: sources[0], line: 1 }],
          files: [],
        })
    }
    this.findConvex(sources)
    for (const e of ECOSYSTEMS) this.findPrograms(e)
    this.units.sort((a, b) => b.dir.length - a.dir.length)
    for (const p of this.facts.keys()) {
      const e = ecosystemOf(p)
      const u =
        this.units.find((x) => x.ecosystem === e && inDir(x.dir)(p)) ??
        this.units.find((x) => inDir(x.dir)(p))
      if (!u) continue
      u.files.push(p)
      this.unitOf.set(p, u)
    }
    this.units = this.units.filter((u) => u.files.length)
  }

  /** Programs in other languages: one per folder that lists packages. */
  private findPrograms(e: Ecosystem) {
    const sources = [...this.facts.keys()].filter((p) => e.code.test(p))
    if (!sources.length) return
    const lists = new Map<string, { file: string; deps: Set<string> }>()
    for (const [path, text] of this.files) {
      const found = e.packages(path, text)
      if (!found) continue
      const dir = posix.dirname(path).replace(/(^|\/)requirements$/, "")
      const at = dir === "." ? "" : dir
      const list = lists.get(at) ?? { file: path, deps: new Set() }
      found.forEach((d) => list.deps.add(d))
      lists.set(at, list)
      found.forEach((d) => this.installedFor(e).add(d))
    }
    const owner = (p: string) =>
      [...lists.keys()]
        .filter((d) => d === "" || p.startsWith(`${d}/`))
        .sort((a, b) => b.length - a.length)[0]
    const dirs = new Set(sources.map(owner))
    for (const dir of dirs) {
      const list = dir === undefined ? undefined : lists.get(dir)
      const fw = e.frameworks.find(([re]) =>
        [...(list?.deps ?? [])].some((d) => re.test(d))
      )
      // Next to real programs, loose scripts are not one of their own.
      const alone = dirs.size === 1 && !this.units.length
      const at = dir ?? ""
      const taken = this.units.some((u) => u.dir === at)
      const id = `${at || "."}${taken ? `#${e.name.toLowerCase()}` : ""}`
      const runs = !!fw || alone
      const dep = fw && [...list!.deps].find((d) => fw[0].test(d))!
      this.units.push({
        id: `${runs ? "app" : "package"}:${id}`,
        dir: at,
        kind: runs ? "app" : "package",
        name:
          fw && !at ? fw[2] : sentence(posix.basename(at) || this.projectName),
        tech: fw && dep ? fw[1].replace("$&", titleOf(dep)) : e.name,
        ecosystem: e,
        evidence: [{ file: list?.file ?? sources[0], line: 1 }],
        files: [],
      })
    }
  }

  private installed = new Map<Ecosystem, Set<string>>()
  private installedFor(e: Ecosystem) {
    const set = this.installed.get(e) ?? new Set<string>()
    this.installed.set(e, set)
    return set
  }

  /** A Convex functions folder is a deployment of its own. */
  private findConvex(sources: string[]) {
    for (const m of this.packages) {
      if (!m.deps.has("convex")) continue
      const cfg = parseJson(this.files.get(posix.join(m.dir, "convex.json")))
      const dir = posix
        .join(
          m.dir,
          typeof cfg?.functions === "string" ? cfg.functions : "convex"
        )
        .replace(/\/$/, "")
      const proof = sources.find(
        (p) =>
          p.startsWith(`${dir}/`) &&
          Object.values(this.facts.get(p)!.imports).some((i) =>
            /(_generated\/server|^convex\/server)$/.test(i.spec)
          )
      )
      if (!proof) continue
      const others = this.units.some((u) => u.name === "Backend")
      this.units.push({
        id: `app:${dir}`,
        dir,
        kind: "app",
        name: others ? "Convex backend" : "Backend",
        tech: "Convex",
        convex: true,
        evidence: [{ file: proof, line: 1 }],
        files: [],
      })
    }
  }

  private lineIn(file: string, re: RegExp): number {
    const lines = (this.files.get(file) ?? "").split("\n")
    return (
      Math.max(
        0,
        lines.findIndex((l) => re.test(l))
      ) + 1
    )
  }

  /* ---------- folders and files ---------- */

  private addTree() {
    for (const u of this.units) {
      this.nodes.set(u.id, {
        id: u.id,
        kind: u.kind,
        name: u.name,
        tech: u.tech,
        evidence: u.evidence,
      })
      // `src` on its own says nothing; start below it.
      const inside = (p: string) => (u.dir ? p.slice(u.dir.length + 1) : p)
      const allSrc = u.files.every((p) => inside(p).startsWith("src/"))
      for (const p of u.files) {
        const parts = inside(p).split("/")
        let parent = u.id
        for (let i = 1; i < parts.length; i++) {
          if (allSrc && i === 1) continue
          const dir = posix.join(u.dir, ...parts.slice(0, i))
          const id = `folder:${dir}`
          if (!this.nodes.has(id)) {
            this.nodes.set(id, {
              id,
              kind: "folder",
              name: parts[i - 1],
              parent,
              evidence: [{ file: p, line: 1 }],
            })
          }
          parent = id
        }
        this.nodes.set(`file:${p}`, {
          id: `file:${p}`,
          kind: "file",
          name: parts[parts.length - 1],
          parent,
          route: u.tech === "Next.js" ? nextRoute(inside(p)) : undefined,
          evidence: [{ file: p, line: 1 }],
        })
      }
    }
  }

  /* ---------- databases and services ---------- */

  private use(
    file: string,
    decl: string,
    node: string,
    line: number,
    { unsure, textOnly }: Pick<Use, "unsure" | "textOnly"> = {}
  ) {
    const k = `${file}\0${decl}`
    const list = this.uses.get(k) ?? []
    if (!list.some((u) => u.node === node && u.line === line)) {
      list.push({ node, file, line, unsure, textOnly })
      this.uses.set(k, list)
    }
  }

  /** Nothing is drawn without the line that proves it. */
  private service(info: ServiceInfo, at: Evidence, unknown = false): string {
    const id = `service:${info.id}`
    if (!this.nodes.has(id)) {
      this.nodes.set(id, {
        id,
        kind: "service",
        name: info.name,
        category: info.category,
        unknown: unknown || undefined,
        evidence: [],
      })
    }
    this.prove(id, at)
    return id
  }

  private database(info: DatabaseInfo, at: Evidence): string {
    const id = `database:${info.id}`
    if (!this.nodes.has(id)) {
      this.nodes.set(id, {
        id,
        kind: "database",
        name: info.name,
        evidence: [],
      })
    }
    this.prove(id, at)
    return id
  }

  private prove(id: string, e: Evidence) {
    const list = this.nodes.get(id)!.evidence
    if (!list.some((x) => x.file === e.file && x.line === e.line)) list.push(e)
  }

  /** A program and the parts of the project it is built from. */
  private withParts(u: Unit): Unit[] {
    const parts = new Set([u])
    for (const x of parts) {
      for (const [path, text] of this.files) {
        if (posix.dirname(path) !== (x.dir || ".")) continue
        for (const part of x.ecosystem?.parts?.(path, text) ?? []) {
          const at = this.units.find(
            (o) =>
              o.ecosystem === u.ecosystem &&
              (o.dir === part || posix.basename(o.dir) === part)
          )
          if (at) parts.add(at)
        }
      }
    }
    return [...parts]
  }

  /** What a name can be when it is not the project's own. */
  private outside(f: FileFacts, root: string, path: string[]): Import[] {
    const i = Object.hasOwn(f.imports, root) ? f.imports[root] : null
    if (i) {
      const ours = i.typeOnly || this.resolver.resolve(i.spec, f.path)
      return ours ? [] : [i]
    }
    if (!f.opens || !/^[A-Z]/.test(root)) return []
    if (this.link.targets(f, root, path).length) return []
    const from = (spec: string, name: string) => ({
      spec,
      name,
      typeOnly: false,
      line: 1,
    })
    return f.loose
      ? [from(root, "*")]
      : f.opens
          .filter((o) => o && !this.resolver.resolve(o, f.path))
          .map((o) => from(o, root))
  }

  private findUses() {
    for (const [path, f] of this.facts) {
      const nothing = new Set<string>()
      for (const [name, d] of Object.entries(f.decls)) {
        for (const r of d.refs) {
          const key = [r.root, ...r.path].join(".")
          // Most names are used many times and lead nowhere.
          if (nothing.has(key)) continue
          nothing.add(key)
          for (const i of this.outside(f, r.root, r.path)) {
            // `import * as pg` / default: the member says what is used.
            const member =
              (i.name === "*" || i.name === "default") && r.path[0]
                ? r.path[0]
                : i.name
            const e = ecosystemOf(path)
            const full = i.name === "*" ? i.spec : `${i.spec}.${i.name}`
            const asked = [full, ...r.path].join(".")
            const client = e?.clients.find(([re]) =>
              // `psycopg2.connect`, also when more follows.
              asked
                .split(".")
                .some((_, n, all) => re.test(all.slice(0, n + 1).join(".")))
            )
            const service = e?.services.find(([re]) => re.test(i.spec))
            const base = e
              ? client && DATABASES[client[1]]
              : databaseForImport(i.spec, member)
            const info = base
              ? null
              : e
                ? service && serviceForPackage(service[1])
                : serviceForPackage(i.spec)
            const at = { file: path, line: r.line }
            const id = base
              ? this.database(base, at)
              : info
                ? this.service(info, at)
                : null
            if (!id) continue
            nothing.delete(key)
            this.use(path, name, id, r.line)
            break
          }
        }
        for (const r of d.refs) {
          const i = Object.hasOwn(f.imports, r.root) ? f.imports[r.root] : null
          const framework = i && !i.typeOnly ? PEERS[i.spec] : undefined
          if (!framework) continue
          const peers = this.units.filter((u) => u.tech === framework)
          for (const p of peers) {
            this.use(path, name, p.id, r.line, { unsure: peers.length > 1 })
          }
        }
        for (const m of d.models) {
          // The AI SDK and eve send a bare "provider/model" to the gateway.
          const i = Object.hasOwn(f.imports, m.fn) ? f.imports[m.fn] : null
          if (!i || !/^(ai|eve)$/.test(i.spec)) continue
          const model = this.link.text(m.model, path)
          if (!model || !/^[a-z0-9-]+\/[\w.:-]+$/i.test(model)) continue
          const id = this.service(serviceForPackage("@ai-sdk/gateway")!, {
            file: path,
            line: m.line,
          })
          this.use(path, name, id, m.line)
        }
        for (const e of d.env) {
          const info = signInForEnv(e.name)
          if (!info) continue
          const id = this.service(info, { file: path, line: e.line })
          this.use(path, name, id, e.line)
        }
        this.findAddresses(path, name, d, f)
      }
    }
    this.findLibraryCalls()
    this.findConvexData()
    this.findPrisma()
  }

  /** Plain web addresses count only where the code really calls them. */
  private findAddresses(path: string, name: string, d: Decl, f: FileFacts) {
    const value = ENDPOINT.test(name)
      ? (this.link.texts({ is: "name", name }, path)[0] ?? null)
      : null
    const host =
      value !== null
        ? /^(?:(?:https?|wss?):\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[/:]|$)/i.exec(
            value
          )?.[1]
        : undefined
    const urls = [...d.urls]
    if (host && (/^(https?|wss?):/.test(value!) || serviceForHost(host))) {
      urls.push({ host: host.toLowerCase(), line: d.line, called: true })
    }
    for (const u of urls) {
      const requested =
        u.called ||
        (u.host !== null && (d.requests || this.requestedVia(path, name, f)))
      if (!requested) continue
      const at = { file: path, line: u.line }
      let id: string | null = null
      if (u.host === null) {
        id = this.addressFromEnv(u.env!, at)
      } else if (!isPlaceholderHost(u.host)) {
        const known = serviceForHost(u.host)
        id = known
          ? this.service(known, at)
          : this.service(
              {
                id: `host-${u.host}`,
                name: u.host,
                category: "unknown",
              },
              at,
              true
            )
      }
      if (!id) continue
      this.use(path, name, id, u.line)
    }
  }

  /** `SEARCH_AGENT_URL` names the app in `search-agent`, if there is one. */
  private addressFromEnv(env: string, at: Evidence): string | null {
    const slug = env
      .toLowerCase()
      .replace(/^(next_public|vite|expo_public)_/, "")
      .replace(
        /_(api|base|server|service|host|origin|endpoint|url|uri)(?=_|$)/g,
        ""
      )
      .replaceAll("_", "-")
    if (!slug || slug === env.toLowerCase().replaceAll("_", "-")) return null
    const app = this.units.find(
      (u) => u.kind === "app" && posix.basename(u.dir) === slug
    )
    if (app) return app.id
    return this.service(
      { id: `env-${slug}`, name: sentence(slug), category: "unknown" },
      at,
      true
    )
  }

  /** A constant address, used in the same file by something that requests. */
  private requestedVia(path: string, name: string, f: FileFacts): boolean {
    // A function that builds a link is not a request, whoever calls it.
    if (!this.link.texts({ is: "name", name }, path).length) return false
    for (const [g, facts] of this.facts) {
      const local =
        g === path
          ? name
          : Object.entries(facts.imports).find(
              ([, i]) =>
                !i.typeOnly &&
                Object.entries(f.exports).some(
                  ([as, l]) => l === name && as === i.name
                ) &&
                this.resolver.resolve(i.spec, g) === path
            )?.[0]
      if (!local) continue
      for (const d of Object.values(facts.decls)) {
        if (d.requests && d.refs.some((r) => r.root === local)) return true
      }
    }
    return false
  }

  private findConvexData() {
    for (const u of this.units) {
      if (!u.convex) continue
      for (const p of u.files) {
        for (const [name, d] of Object.entries(this.facts.get(p)!.decls)) {
          const first = d.tableCalls.find((c) => c.viaDb)
          if (first) {
            const id = this.database(DATABASES.convex, {
              file: p,
              line: first.line,
            })
            this.use(p, name, id, first.line)
          }
          if (d.storage) this.storage(p, name, d.storage)
        }
      }
    }
  }

  private storage(file: string, decl: string, line: number) {
    const db = this.database(DATABASES.convex, { file, line })
    const id = "storage:convex"
    if (!this.nodes.has(id)) {
      this.nodes.set(id, {
        id,
        kind: "storage",
        name: "File storage",
        parent: db,
        evidence: [],
      })
    }
    this.prove(id, { file, line })
    this.use(file, decl, id, line)
  }

  /* ---------- tables ---------- */

  private addTable(
    db: string,
    name: string,
    evidence: Evidence,
    fields: MapNode["fields"]
  ): string {
    const id = `table:${db.slice("database:".length)}/${name}`
    const old = this.nodes.get(id)
    if (old) {
      if (fields?.length && !old.fields?.length) old.fields = fields
      this.prove(id, evidence)
    } else {
      this.nodes.set(id, {
        id,
        kind: "table",
        name,
        parent: db,
        fields,
        evidence: [evidence],
      })
    }
    return id
  }

  /** What classes add to the table of another one, which may come later. */
  private added = new Map<string, NonNullable<MapNode["fields"]>>()
  private addFields(id: string, fields: NonNullable<MapNode["fields"]>) {
    this.added.set(id, [...(this.added.get(id) ?? []), ...fields])
  }

  private addTables() {
    this.addHistory()
    this.addDeclaredTables()
    this.addCollections()
  }

  private sqlDatabase(): string | null {
    for (const d of Object.values(DATABASES)) {
      if (d.sql && this.nodes.has(`database:${d.id}`)) return `database:${d.id}`
    }
    return null
  }

  private codeTables = false
  /** Read in full, so having no fields is a fact and not a miss. */
  private fieldsKnown = new Set<string>()

  /** Every call to something from a library that can declare tables. */
  private libraryCalls: {
    call: Call
    file: string
    decl: string
    library: Library
    origin: Origin
  }[] = []
  /** The database a library was seen to connect to. */
  private connected = new Map<Library, string>()

  private libraryOf(o: Origin | null) {
    return (
      o &&
      this.libraries.find(
        (l) => l.modules.test(o.module) || l.beyond?.test(o.module)
      )
    )
  }

  private findLibraryCalls() {
    for (const [file, f] of this.facts) {
      for (const [name, value] of Object.entries(f.values)) {
        for (const l of this.libraries) {
          const line = f.decls[name]?.line ?? 1
          for (const to of l.settings?.(name, value, file, this.link) ?? [])
            this.connect(l, to, file, name, line)
        }
      }
    }
    const names = [
      ...this.packages.flatMap((m) => [...m.named]),
      ...[...this.installed.values()].flatMap((deps) => [...deps]),
    ]
    const used = this.libraries.filter((l) =>
      names.some((d) => l.modules.test(d))
    )
    const seen = new Set<Call>()
    for (const [file, f] of this.facts) {
      const all = Object.entries(f.decls).flatMap(([decl, d]) =>
        d.calls.map((call) => ({ call, decl }))
      )
      for (const { call } of all) {
        const { callee, args } = call
        // `model(…)`, where `model` itself was handed over.
        if (callee.is === "name" && callee.local && !callee.means) {
          for (const l of used) {
            const is = l.handed?.(callee.name, args)
            if (!is) continue
            const path = [...is.path, callee.name]
            this.link.suppose(callee, file, { ...is, path })
          }
        }
        if (callee.is !== "member" || !startsLocally(callee)) continue
        if (callee.of.is !== "name" && callee.of.is !== "member") continue
        if (this.link.origin(callee.of, file)) continue
        for (const l of used) {
          const is = l.handed?.(callee.name, args)
          if (is) this.link.suppose(callee.of, file, is)
        }
      }
      for (const { call, decl } of all) {
        if (seen.has(call)) continue
        seen.add(call)
        const origin = this.link.origin(call.callee, file)
        const library = this.libraryOf(origin)
        if (!origin || !library) continue
        this.libraryCalls.push({ call, file, decl, library, origin })
        const to = library.connects?.(call, origin, file, this.link)
        if (to) this.connect(library, to, file, decl, call.line)
      }
    }
  }

  /** One set of tables can be kept in several databases, as settings say. */
  private engines = new Map<Library, Set<string>>()

  private connect(
    library: Library,
    to: Engine | "unknown",
    file: string,
    decl: string,
    line: number
  ) {
    const at = { file, line }
    const known = this.connected.get(library)
    const db =
      to !== "unknown"
        ? this.database(DATABASES[to], at)
        : (known ?? this.installedDatabase(at))
    // Of several, the first is what the project starts with.
    if (!known || known === "database:sql") this.connected.set(library, db)
    const all = this.engines.get(library) ?? new Set<string>()
    this.engines.set(library, all.add(db))
    this.use(file, decl, db, line)
  }

  /** The one engine there is a driver for, else an SQL database as such. */
  private installedDatabase(at: Evidence): string {
    const engines = new Set(
      this.packages
        .flatMap((m) => [...m.deps].map(driverFor))
        .concat(
          [...this.installed].flatMap(([e, deps]) =>
            e.drivers
              .filter(([re]) => [...deps].some((d) => re.test(d)))
              .map(([, engine]) => engine)
          )
        )
        .filter((e): e is Engine => !!e && DATABASES[e].sql)
    )
    const [only] = engines
    return this.database(DATABASES[engines.size === 1 ? only : "sql"], at)
  }

  /** Where a library's tables are, connected to or not. */
  private homeOf(library: Library, origin: Origin, at: Evidence): string {
    const engine = library.database(origin)
    if (library.configured && !this.connected.has(library)) {
      const to = engine === "sql" ? "unknown" : engine
      this.connect(library, to, at.file, MODULE, at.line)
    }
    if (!DATABASES[engine].sql) return this.database(DATABASES[engine], at)
    const open = this.connected.get(library) ?? this.sqlDatabase()
    if (open && open !== "database:sql") return open
    if (!open) this.gaps.noClient(library.name, at)
    return engine === "sql"
      ? (open ?? this.installedDatabase(at))
      : this.database(DATABASES[engine], at)
  }

  /** Tables that a library declares in code, each linked to its own file. */
  private addDeclaredTables() {
    const made = new Map<Call | Shape, string>()
    const byDecl = new Map<string, string>()
    const later: { id: string; db: string; ref: Ref; at: Evidence }[] = []
    const byClass = new Map<string, string>()
    const claim = (
      found: (TableClaim | Unreadable)[],
      db: string,
      by: Call | Shape,
      here: Evidence,
      decl: string
    ) => {
      for (const t of found) {
        if ("unreadable" in t) {
          this.gaps.notRead(db, t.unreadable, here)
          continue
        }
        const at = t.at ?? here
        const about = t.of ?? by
        this.prove(db, at)
        if (t.elsewhere) {
          this.models.push({ claim: t, db, at, decl, shape: about })
          continue
        }
        const key = `table:${db.slice("database:".length)}/${t.name}`
        if (t.joins && this.nodes.has(key)) continue
        if (DATABASES[db.slice("database:".length) as Engine].sql) {
          this.codeTables = true
        }
        const id = this.addTable(db, t.name, at, t.adds ? [] : (t.fields ?? []))
        if (t.fields && !t.partial && !t.adds) this.fieldsKnown.add(id)
        if (t.partial) this.gaps.someFields(db, t.name, at)
        if (t.adds) this.addFields(id, t.fields ?? [])
        if (!t.joins) made.set(about, id)
        if (!t.joins && "members" in about) {
          byClass.set(about.name, id)
          byDecl.set(`${at.file}\0${about.name}`, id)
        } else if (!t.at && !t.joins) byDecl.set(`${here.file}\0${decl}`, id)
        if (t.via && "members" in by) {
          this.ways.push({ context: by, file: here.file, via: t.via, id })
        }
        this.edge(`file:${at.file}`, id, "code", at)
        later.push(...t.refs.map((ref) => ({ id, db, ref, at })))
      }
    }
    for (const { call, file, decl, library, origin } of this.libraryCalls) {
      if (!library.calls?.declares(origin)) continue
      const at = { file, line: call.line }
      const found = library.calls.read(call, file, this.link, origin)
      if (found.length) {
        claim(found, this.homeOf(library, origin, at), call, at, decl)
      }
    }
    for (const [file, f] of this.facts) {
      for (const [decl, d] of Object.entries(f.decls)) {
        for (const shape of d.classes) {
          const on = this.link.marks([...shape.marks, ...shape.bases], file)
          const known = on.some((by) =>
            this.libraryOf(by.origin)?.classes?.declares(by.origin)
          )
          if (!known) {
            const shown = this.libraries
              .map((l) => l.classes?.shows?.(shape, file, this.link))
              .find((x) => x)
            if (shown) on.splice(0, on.length, shown)
            else this.noteLikely(shape, file)
          }
          for (const by of on) {
            const classes = this.libraryOf(by.origin)?.classes
            if (!classes?.declares(by.origin)) continue
            const library = this.libraryOf(by.origin)!
            // A model inside a migration is only there for that migration.
            if (library.history && this.replayed.has(file)) break
            const at = { file, line: shape.line }
            const found = classes.read(shape, file, this.link, by)
            claim(found, this.homeOf(library, by.origin, at), shape, at, decl)
            break
          }
        }
      }
    }
    for (const { call, file, library, origin } of this.libraryCalls) {
      const part = library.parts?.find((x) => x.is(origin))
      if (!part || this.link.reached.has(call)) continue
      const at = { file, line: call.line }
      this.gaps.notRead(this.homeOf(library, origin, at), part.called, at)
    }
    this.findHandedOver()
    this.addSqlTables()
    this.addModels(made, byClass, byDecl, later)
    for (const [id, more] of this.added) {
      const n = this.nodes.get(id)!
      const byName = new Map(
        [...(n.fields ?? []), ...more].map((x) => [x.name, x])
      )
      n.fields = [...byName.values()]
    }
    for (const { id, db, ref, at } of later) {
      const to =
        "made" in ref.to
          ? made.get(ref.to.made)
          : "class" in ref.to
            ? byClass.get(ref.to.class)
            : `table:${db.slice("database:".length)}/${ref.to.name}`
      if (!to || !this.nodes.has(to)) continue
      const [from, on] = ref.back ? [to, id] : [id, to]
      const told = [...this.edges.values()].some(
        (e) => ref.back && e.kind === "ref" && e.from === from && e.to === on
      )
      if (!told) this.edge(from, on, "ref", at, ref.field)
    }
    if (byDecl.size) this.useTables(byDecl)
    this.useContexts()
  }

  /** Columns in a class that is built on something nobody here knows. */
  private noteLikely(shape: Shape, file: string) {
    if (shape.bases.every((b) => this.link.bringsNothing(b, file))) return
    if (this.link.parents(shape, file).length) return
    for (const m of shape.members) {
      for (const { origin } of m.value
        ? this.link.marks([m.value], file)
        : []) {
        const library = this.libraryOf(origin)
        if (!library?.classes?.column?.(origin)) continue
        const at = { file, line: shape.line }
        const home = this.homeOf(library, origin, at)
        this.gaps.notRead(home, `the table of ${shape.name}`, at)
        return
      }
    }
  }

  /** Classes for tables that migrations make. */
  private models: {
    claim: TableClaim
    db: string
    at: Evidence
    decl: string
    shape: Call | Shape
  }[] = []
  /** `context.Orders` leads to a table. */
  private ways: { context: Shape; file: string; via: string; id: string }[] = []

  private addModels(
    made: Map<Call | Shape, string>,
    byClass: Map<string, string>,
    byDecl: Map<string, string>,
    later: { id: string; db: string; ref: Ref; at: Evidence }[]
  ) {
    for (const { claim, db, at, decl, shape } of this.models) {
      const id = `table:${db.slice("database:".length)}/${claim.name}`
      // Nothing in the project makes tables: the classes are all there is.
      const only = ![...this.nodes.values()].some(
        (n) =>
          n.kind === "table" && n.parent === db && !this.fromModel.has(n.id)
      )
      if (!this.nodes.has(id)) {
        if (!only) {
          const what = `the table of ${"name" in shape ? shape.name : claim.name}`
          this.gaps.notRead(db, what, at)
          continue
        }
        this.fromModel.add(this.addTable(db, claim.name, at, []))
      } else this.prove(id, at)
      made.set(shape, id)
      if ("members" in shape) byClass.set(shape.name, id)
      byDecl.set(`${at.file}\0${decl}`, id)
      this.edge(`file:${at.file}`, id, "code", at)
      // A key that the table does not have is not its name.
      const has = (field: string) =>
        this.nodes.get(id)?.fields?.some((f) => f.name === field)
      later.push(
        ...claim.refs.map((ref) => ({
          id,
          db,
          ref: has(ref.field) ? ref : { ...ref, field: "" },
          at,
        }))
      )
    }
  }
  private fromModel = new Set<string>()

  /** Tables as the migrations written in code leave them. */
  private addHistory() {
    for (const library of this.libraries) {
      const { history } = library
      if (!history) continue
      const sql = [...this.files.keys()].filter(isSql)
      const files = history.files([...this.facts.keys(), ...sql])
      if (!files.length) continue
      const ledger = new Ledger()
      const calls = new Map<string, Placed[]>()
      for (const c of this.link.callsTo(library.modules)) {
        if (undoes(c.call)) continue
        calls.set(c.file, [...(calls.get(c.file) ?? []), c])
      }
      for (const file of files) {
        this.replayed.add(file)
        if (isSql(file)) {
          replay([{ file, text: this.files.get(file)! }], ledger)
          continue
        }
        // `execute "create table …"` between the library's own calls.
        const written = Object.values(this.facts.get(file)!.decls)
          .flatMap((d) => d.sql)
          .filter((s) => !undoes(s))
        for (const c of calls.get(file) ?? []) {
          while (written[0] && written[0].line < c.call.line)
            replay([{ file, ...written.shift()! }], ledger)
          history.apply(c, ledger, this.link)
        }
        replay(
          written.map((s) => ({ file, ...s })),
          ledger
        )
      }
      const tables = [...ledger.tables.values()]
      const [first] = [...tables, ...ledger.lost]
      if (!first) continue
      const { file, line } = first
      const origin = { module: "", path: [] }
      const db = this.homeOf(library, origin, { file, line })
      this.codeTables = true
      this.sayLost(db, ledger)
      this.addLedger(db, tables)
      for (const t of tables) {
        const id = `table:${db.slice("database:".length)}/${t.name}`
        this.edge(`file:${t.file}`, id, "code", { file: t.file, line: t.line })
      }
    }
  }

  /** SQL files that a library's own history already includes. */
  private replayed = new Set<string>()

  private sayLost(db: string, { lost, unsure }: Ledger) {
    for (const [table, at] of unsure) this.gaps.someFields(db, table, at)
    for (const { file, line } of lost) {
      this.gaps.notRead(db, "a table whose name is worked out", { file, line })
    }
  }

  private addLedger(db: string, tables: LedgerTable[]) {
    for (const t of tables) {
      this.addTable(db, t.name, { file: t.file, line: t.line }, t.fields)
    }
    const prefix = `table:${db.slice("database:".length)}/`
    for (const t of tables) {
      for (const r of t.refs) {
        if (!this.nodes.has(prefix + r.table)) continue
        const at = { file: t.file, line: t.line }
        this.edge(prefix + t.name, prefix + r.table, "ref", at, r.field)
      }
    }
  }

  /** `context.Orders` in code that has the context, or an interface of it. */
  private useContexts() {
    if (!this.ways.length) return
    for (const [p, f] of this.facts) {
      for (const [name, d] of Object.entries(f.decls)) {
        if (!d.touches) continue
        const near = d.refs.flatMap((r) =>
          this.link.targets(f, r.root, r.path).map((t) => ({
            key: `${t.file}\0${t.name}`,
            line: r.line,
          }))
        )
        for (const w of this.ways) {
          if (!d.touches.has(w.via)) continue
          const same = [
            { shape: w.context, file: w.file },
            ...this.link.parents(w.context, w.file),
          ].map((x) => `${x.file}\0${x.shape.name}`)
          const hit = near.find((n) => same.includes(n.key))
          if (hit) this.use(p, name, w.id, hit.line)
        }
      }
    }
  }

  /** `makeTables(pgTable)`: what the other function declares is not seen. */
  private findHandedOver() {
    for (const [file, f] of this.facts) {
      for (const call of Object.values(f.decls).flatMap((d) => d.calls)) {
        const { callee } = call
        const bound =
          callee.is === "member" && /^(bind|call|apply)$/.test(callee.name)
            ? [callee.of]
            : []
        for (const a of [...call.args.flatMap(handed), ...bound]) {
          const o = this.link.origin(a, file)
          const library = o && this.libraryOf(o)
          if (!library?.calls?.declares(o!)) continue
          const at = { file, line: call.line }
          const home = this.homeOf(library, o!, at)
          this.gaps.notRead(home, "a table function handed to other code", at)
        }
      }
    }
  }

  /** Code that names a declared table uses it. */
  private useTables(byDecl: ReadonlyMap<string, string>) {
    for (const [p, f] of this.facts) {
      for (const [name, d] of Object.entries(f.decls)) {
        if (byDecl.has(`${p}\0${name}`)) continue
        for (const r of d.refs) {
          for (const t of this.link.targets(f, r.root, r.path)) {
            const id = byDecl.get(`${t.file}\0${t.name}`)
            if (id) this.use(p, name, id, r.line)
          }
        }
      }
    }
  }

  /** Prisma's own files name the database and every table. */
  private findPrisma() {
    const groups = new Map<string, [string, ReturnType<typeof parsePrisma>][]>()
    for (const [path, text] of this.files) {
      if (!path.endsWith(".prisma")) continue
      const home = this.packages.find(
        (m) => m.dir === "" || path.startsWith(`${m.dir}/`)
      )
      const group = groups.get(home?.dir ?? "") ?? []
      groups.set(home?.dir ?? "", group)
      group.push([path, parsePrisma(text)])
    }
    const users: [string, string, number][] = []
    for (const [p, f] of groups.size ? this.facts : []) {
      for (const [name, d] of Object.entries(f.decls)) {
        const r = d.refs.find((x) => {
          const i = Object.hasOwn(f.imports, x.root) && f.imports[x.root]
          if (!i || i.typeOnly) return false
          const whole = i.spec === "@prisma/client" && x.path[0]
          return (whole || i.name) === "PrismaClient"
        })
        if (r) users.push([p, name, r.line])
      }
    }
    for (const files of groups.values()) {
      if (!files.some(([, f]) => f.models.length)) continue
      const [file, { provider }] = files.find(([, f]) => f.provider) ?? files[0]
      const at = { file, line: provider?.line ?? 1 }
      const engine = sqlEngine(provider?.name) ?? "sql"
      const db = this.database(DATABASES[engine], at)
      for (const [p, name, line] of users) {
        this.prove(db, { file: p, line })
        this.use(p, name, db, line)
      }
      if (!users.length) this.gaps.noClient("Prisma", at)
      if (DATABASES[engine].sql) this.codeTables = true
      const models = files.flatMap(([file, f]) =>
        f.models.map((m) => ({ ...m, at: { file, line: m.line } }))
      )
      const names = new Set(models.map((m) => m.name))
      const ids = new Map(
        models.map((m) => [
          m.name,
          this.addTable(
            db,
            m.name,
            m.at,
            m.fields.filter((f) => !names.has(f.type.replace(/[[\]?]/g, "")))
          ),
        ])
      )
      for (const m of models) {
        if (m.table) this.alsoCalled.set(ids.get(m.name)!, [m.table])
        for (const r of m.refs) {
          const to = ids.get(r.to)
          if (to) this.edge(ids.get(m.name)!, to, "ref", m.at, r.field)
        }
      }
    }
  }

  private addSqlTables() {
    const files = [...this.files]
      .filter(
        ([p]) =>
          isSql(p) &&
          !this.replayed.has(p) &&
          !/(^|[./_-])(down|rollback|seeds?)([./_-]|$)/i.test(p)
      )
      .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
      .map(([file, text]) => ({ file, text, line: 1 }))
    const inFiles = [...this.facts].sort(
      ([a], [b]) =>
        +MIGRATION.test(b) - +MIGRATION.test(a) ||
        (MIGRATION.test(a)
          ? nameOfFile(a).localeCompare(nameOfFile(b), "en", { numeric: true })
          : 0)
    )
    const inline = inFiles.flatMap(([file, f]) =>
      this.replayed.has(file) || (this.codeTables && MIGRATION.test(file))
        ? []
        : Object.values(f.decls).flatMap((d) =>
            d.sql
              .filter(
                (s, i) =>
                  !undoes(s) &&
                  (MIGRATION.test(file) ||
                    (TABLE_SQL.test(s.text) &&
                      /\bcreate\b/i.test(s.text) &&
                      // For a moment, or an index to search in.
                      !/\bcreate\s+(virtual|temp(orary)?)\b/i.test(s.text) &&
                      !goneAgain(s, d.sql.slice(i + 1))))
              )
              .map((s) => ({ file, text: s.text, line: s.line }))
          )
    )

    const ledger = replay([...files, ...inline])
    // Code is believed first: a table it declares is not drawn again under
    // the name that SQL has for it.
    const known = new Set(
      [...this.nodes.values()].flatMap((n) =>
        n.kind === "table" && this.codeTables
          ? [alike(n.name), ...(this.alsoCalled.get(n.id) ?? []).map(alike)]
          : []
      )
    )
    // Scripts for two databases spell one table as `OrderLines` and `order_lines`.
    const spelled = new Set<string>()
    const again = (name: string) => {
      const bare = name.replaceAll("_", "").toLowerCase()
      return spelled.has(bare) || !spelled.add(bare)
    }
    const tables = [...ledger.tables.values()].filter(
      // SQLite keeps `sqlite_…` for itself.
      (t) =>
        !known.has(alike(t.name)) && !/^sqlite_/i.test(t.name) && !again(t.name)
    )
    const [first] = [...tables, ...ledger.lost]
    if (!first) return
    const db = this.sqlDatabase() ?? this.undrawnDatabase(first)
    // A migrations folder left behind by a database nobody uses is history.
    if (!db) return
    if (!this.codeTables) this.sayLost(db, ledger)
    this.addLedger(db, tables)
  }
  /** Names that the database has for a table. */
  private alsoCalled = new Map<string, string[]>()

  /** SQL files and nothing that opens a database: a language or a tool that
   * is not read, or a connection that is only in settings. */
  private undrawnDatabase({ file, line }: Evidence): string | null {
    const at = { file, line }
    const drivers = [...this.installed].some(([e, deps]) =>
      e.drivers.some(([re]) => [...deps].some((d) => re.test(d)))
    )
    const others = [...this.nodes.values()].some((n) => n.kind === "database")
    if (!drivers && others) return null
    const db = this.installedDatabase(at)
    const u = this.units.find((x) => x.ecosystem && x.kind === "app")
    if (u && drivers) this.use(u.files[0], MODULE, db, 1)
    else this.gaps.noClient("These SQL files", at)
    return db
  }

  /** `.collection("orders")`, and which code touches which table. */
  private addCollections() {
    const mongo = this.nodes.has("database:mongodb")
    const sql = this.sqlDatabase()
    // `model("User")` keeps its documents in the collection `users`.
    const modelled = new Map(
      [...this.nodes.values()].flatMap((n) =>
        n.kind === "table" && n.parent === "database:mongodb"
          ? [[alike(n.name), n.name] as const]
          : []
      )
    )
    for (const [p, f] of this.facts) {
      const unit = this.unitOf.get(p)
      for (const [name, d] of Object.entries(f.decls)) {
        for (const c of d.tableCalls) {
          const table = c.table ? this.link.text(c.table, p) : null
          if (!table) {
            if (mongo && c.method === "collection" && c.table) {
              const what = "a collection whose name is worked out"
              this.gaps.notRead("database:mongodb", what, {
                file: p,
                line: c.line,
              })
            }
            continue
          }
          if (mongo && c.method === "collection") {
            const id = this.addTable(
              "database:mongodb",
              modelled.get(alike(table)) ?? table,
              { file: p, line: c.line },
              undefined
            )
            this.use(p, name, id, c.line)
          } else if (sql === "database:supabase" && c.method === "from") {
            const id = this.addTable(
              sql,
              table,
              { file: p, line: c.line },
              undefined
            )
            this.use(p, name, id, c.line)
          } else if (unit?.convex && c.viaDb) {
            const id = `table:convex/${table}`
            if (this.nodes.has(id)) this.use(p, name, id, c.line)
          }
        }
        if (!sql) continue
        for (const s of d.sql) {
          for (const t of mentioned(s.text)) {
            const id = `table:${sql.slice("database:".length)}/${t}`
            if (this.nodes.has(id)) {
              this.use(p, name, id, s.line, { textOnly: true })
            }
          }
        }
      }
    }
  }

  /* ---------- connections ---------- */

  private edge(
    from: string,
    to: string,
    kind: MapEdge["kind"],
    e: Evidence,
    name?: string,
    unsure?: boolean
  ) {
    if (from === to && kind !== "ref") return
    const key = edgeKey({ from, to, kind })
    let edge = this.edges.get(key)
    if (!edge) {
      edge = { from, to, kind, evidence: [] }
      if (unsure) edge.unknown = true
      this.edges.set(key, edge)
    } else if (!unsure) delete edge.unknown
    if (!edge.evidence.some((x) => x.file === e.file && x.line === e.line)) {
      edge.evidence.push(e)
    }
    if (name && !edge.names?.includes(name)) {
      edge.names = [...(edge.names ?? []), name].sort()
    }
  }

  /** `api.projects.get` → the function in the Convex folder. */
  private convexCall(f: FileFacts, root: string, path: string[]) {
    const i = Object.hasOwn(f.imports, root) ? f.imports[root] : null
    if (!i || i.typeOnly || !/(^|\/)_generated\/api(\.js)?$/.test(i.spec)) {
      return null
    }
    if (!/^(api|internal)$/.test(i.name) || path.length < 2) return null
    const near = posix.join(posix.dirname(f.path), i.spec)
    const unit =
      this.units.find((u) => u.convex && near.startsWith(`${u.dir}/`)) ??
      this.units.find((u) => u.convex)
    if (!unit) return null
    const file = toSource(
      this.files,
      posix.join(unit.dir, ...path.slice(0, -1))
    )
    return file && this.facts.has(file)
      ? { unit, file, name: path[path.length - 1] }
      : null
  }

  private addCodeEdges() {
    for (const [p, f] of this.facts) {
      const from = `file:${p}`
      if (!this.nodes.has(from)) continue
      for (const [name, d] of Object.entries(f.decls)) {
        for (const r of d.refs) {
          const call = this.convexCall(f, r.root, r.path)
          if (call) {
            this.edge(
              from,
              `file:${call.file}`,
              "code",
              { file: p, line: r.line },
              call.name
            )
            continue
          }
          for (const t of this.link.targets(f, r.root, r.path)) {
            if (t.file === p) continue
            this.edge(from, `file:${t.file}`, "code", { file: p, line: r.line })
          }
        }
        for (const u of this.uses.get(`${p}\0${name}`) ?? []) {
          this.edge(
            from,
            u.node,
            "code",
            { file: p, line: u.line },
            undefined,
            u.unsure
          )
        }
      }
      for (const b of f.bare) {
        const t = this.resolver.resolve(b.spec, p)
        if (t) this.edge(from, `file:${t}`, "code", { file: p, line: b.line })
      }
    }
  }

  private entries(u: Unit): string[] {
    const rel = (p: string) => (u.dir ? p.slice(u.dir.length + 1) : p)
    // Their frameworks start what they find, not what a file names.
    if (u.convex) return u.files
    if (u.ecosystem) return this.withParts(u).flatMap((x) => x.files)
    if (u.tech === "Next.js") {
      return u.files.filter((p) =>
        /^(src\/)?(app\/(.*\/)?(page|layout|route|template|loading|error|global-error|not-found|default|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image)\.[jt]sx?|pages\/.+|(middleware|proxy|instrumentation|instrumentation-client)\.[jt]s)$/.test(
          rel(p)
        )
      )
    }
    const m = u.manifest
    const named = new Set<string>()
    const add = (path: string) => {
      const hit = toSource(this.files, posix.join(u.dir, path))
      if (hit && u.files.includes(hit)) named.add(hit)
    }
    for (const s of ["start", "dev", "serve"]) {
      for (const word of (m?.scripts[s] ?? "").split(/[\s"'=]+/)) {
        if (/^[\w./@-]+\.[cm]?[jt]sx?$/.test(word)) add(word)
      }
    }
    m?.bin.forEach(add)
    if (!named.size) m?.main.forEach(add)
    if (!named.size) {
      for (const n of ["main", "index", "server", "app", "worker", "cli"]) {
        add(`src/${n}`)
        add(n)
        if (named.size) break
      }
    }
    // A framework with its own conventions: take the package at its word.
    return named.size ? [...named] : u.files
  }

  /** Walk from each app's entry points through the code they really use. */
  private follow(): Record<string, string[]> {
    const packages: Record<string, string[]> = {}
    for (const u of this.units) {
      if (u.kind !== "app") continue
      const seen = new Set<string>()
      const ran = new Set<string>()
      const queue: Target[] = []
      const env = new Set<string>()
      const push = (t: Target) => {
        const k = `${t.file}\0${t.name}`
        if (!seen.has(k)) {
          seen.add(k)
          queue.push(t)
        }
      }
      for (const p of this.entries(u)) {
        for (const name of Object.keys(this.facts.get(p)!.decls)) {
          push({ file: p, name })
        }
        push({ file: p, name: MODULE })
      }
      for (let t; (t = queue.pop());) {
        const f = this.facts.get(t.file)!
        if (!ran.has(t.file)) {
          // Using any part of a file runs its top-level statements.
          ran.add(t.file)
          push({ file: t.file, name: MODULE })
          for (const b of f.bare) {
            const to = this.resolver.resolve(b.spec, t.file)
            const files = to ? this.link.filesOf(to) : []
            for (const file of files) {
              push({ file, name: MODULE })
              for (const d of this.link.definition(file, "*")) push(d)
            }
          }
        }
        const d = Object.hasOwn(f.decls, t.name) ? f.decls[t.name] : null
        if (!d) continue
        this.reached.add(`${t.file}\0${t.name}`)
        for (const e of d.env) env.add(e.name)
        for (const r of d.refs) {
          const call = this.convexCall(f, r.root, r.path)
          if (call) {
            // Over the network: it connects the two, it does not merge them.
            if (call.unit !== u) {
              this.edge(
                u.id,
                call.unit.id,
                "uses",
                { file: t.file, line: r.line },
                `${posix.basename(call.file).replace(CODE, "")}.${call.name}`
              )
            }
            continue
          }
          for (const n of this.link.targets(f, r.root, r.path)) {
            const other = this.unitOf.get(n.file)
            // Importing another deployment's source is not running it.
            if (other?.convex && other !== u) continue
            push(n)
          }
        }
        for (const use of this.uses.get(`${t.file}\0${t.name}`) ?? []) {
          if (use.textOnly) continue
          const n = this.nodes.get(use.node)
          const to =
            n?.kind === "table" || n?.kind === "storage" ? n.parent : use.node
          if (!to) continue
          this.edge(
            u.id,
            to,
            "uses",
            { file: use.file, line: use.line },
            undefined,
            use.unsure
          )
        }
      }
      const node = this.nodes.get(u.id)!
      if (env.size) node.env = [...env].sort()
      packages[u.id] = [
        ...new Set(
          [...ran]
            .map((p) => this.unitOf.get(p))
            .filter((x) => x?.kind === "package")
            .map((x) => x!.id)
        ),
      ].sort()
    }
    return packages
  }

  /** Everything that was listed, imported or expected, and led nowhere. */
  private findGaps() {
    for (const { path, why } of this.unread) {
      if (SKIP.test(path) || TEST.test(path)) continue
      const language = languageOf(path)
      if (why === "too-large") this.gaps.tooLarge(path)
      else if (language) this.gaps.language(language, path)
    }
    const listed = new Set(this.unread.map((u) => u.path))
    const installed = new Set(this.packages.flatMap((m) => [...m.named]))
    const ours = new Set(this.packages.map((m) => m.name))
    for (const [p, f] of this.facts) {
      const on = this.unitOf.get(p)?.id ?? PROJECT
      for (const s of f.specs) {
        if (s.typeOnly || this.resolver.resolve(s.spec, p)) continue
        const at = { file: p, line: s.line }
        const e = ecosystemOf(p)
        if (e) {
          const asked = Object.values(f.imports).filter(
            (i) => i.spec === s.spec
          )
          const files = asked.some((i) =>
            this.resolver.within(i.spec, i.name, p)
          )
          if (!files) this.foreignGap(e, s.spec, on, at)
          continue
        }
        const store = this.libraries.some((l) => l.modules.test(s.spec))
          ? null
          : storeOf(s.spec)
        if (store) this.gaps.unreadable(on, store, at)
        else if (
          isBuiltin(s.spec) ||
          this.known(s.spec) ||
          this.libraries.some((l) => l.modules.test(s.spec))
        ) {
          continue
        } else if (
          !ours.has(packageOf(s.spec)) &&
          (installed.has(packageOf(s.spec)) || /^[a-z][\w+.-]+:/.test(s.spec))
        ) {
          this.gaps.unknownLibrary(packageOf(s.spec), at)
        } else if (
          !isSettled(s.spec, (x) => this.resolver.places(x, p), listed) &&
          this.runs(p)
        ) {
          this.gaps.notFollowed(on, s.spec, at)
        }
      }
      if (!this.runs(p)) continue
      for (const { line, ends } of f.computed) {
        if (ASSET.test(ends)) continue
        this.gaps.notFollowed(
          on,
          "an import that is worked out while running",
          {
            file: p,
            line,
          }
        )
      }
      for (const [local, i] of Object.entries(f.imports)) {
        const file = !i.typeOnly && this.resolver.resolve(i.spec, p)
        // A name only used as a type is never followed, so it cannot be lost.
        if (
          !file ||
          !Object.values(f.decls).some((d) =>
            d.refs.some((r) => r.root === local)
          ) ||
          this.link.offers(file, i.name) !== "no"
        )
          continue
        if (this.resolver.within(i.spec, i.name, p)) continue
        if (i.name === "default" && !/\.[cm]?tsx?$/.test(file)) continue
        this.gaps.notFollowed(on, `${i.name} from ${i.spec}`, {
          file: p,
          line: i.line,
        })
      }
    }
    for (const [e, deps] of this.installed) {
      if (!e.listed) continue
      const at = this.units.find((u) => u.ecosystem === e)?.evidence[0]
      for (const d of at ? deps : []) {
        const ours = this.libraries.some((l) => l.modules.test(d))
        const other = e.stores.find(([re]) => re.test(d))
        const store = other ? other[1].replace("$&", d) : storeOf(d)
        const read = this.libraries.some((l) => l.name === store)
        if (store && !read) this.gaps.unreadable(PROJECT, store, at!)
        else if (
          !e.listed.test(d) &&
          ![...e.frameworks, ...e.drivers, ...e.services].some(([re]) =>
            re.test(d)
          ) &&
          !ours
        ) {
          this.gaps.unknownLibrary(d, at!)
        }
      }
    }
    const tables = [...this.nodes.values()].filter((n) => n.kind === "table")
    for (const n of this.nodes.values()) {
      if (n.kind !== "database") continue
      const info = Object.values(DATABASES).find(
        (d) => `database:${d.id}` === n.id
      )!
      if (info.tableWord === "key") continue
      const own = tables.filter((t) => t.parent === n.id)
      const twin = [...this.engines.values()].some(
        (all) => all.has(n.id) && tables.some((t) => all.has(t.parent!))
      )
      if (!own.length && !twin) {
        this.gaps.noTables(n.id, n.name, info.tableWord, n.evidence[0])
      }
      for (const t of own) {
        // `fields` is absent where the code has no place to declare them.
        if (t.fields && !t.fields.length && !this.fieldsKnown.has(t.id)) {
          this.gaps.noFields(n.id, t.name, t.evidence[0])
        }
      }
    }
  }

  /** An import in another language that leads to no file of the project. */
  private foreignGap(e: Ecosystem, spec: string, on: string, at: Evidence) {
    if (this.libraries.some((l) => l.modules.test(spec))) return
    const top = spec.split(".")[0]
    const other = e.stores.find(([re]) => re.test(top))
    const store = other ? other[1].replace("$&", top) : storeOf(spec)
    // Its classes are read; this is another part of it.
    if (this.libraries.some((l) => l.name === store)) return
    if (store) this.gaps.unreadable(on, store, at)
    else if (e.listed) return
    else if (spec.startsWith(".")) this.gaps.notFollowed(on, spec, at)
    else if (
      this.installedFor(e).has(top.toLowerCase().replaceAll("_", "-")) &&
      !e.frameworks.some(([re]) => re.test(top)) &&
      ![...e.services, ...e.clients].some(([re]) => re.test(top))
    ) {
      this.gaps.unknownLibrary(top, at)
    }
  }

  private runs(file: string) {
    return [...Object.keys(this.facts.get(file)!.decls), MODULE].some((d) =>
      this.reached.has(`${file}\0${d}`)
    )
  }

  private known(spec: string) {
    return (
      isHelper(spec) ||
      !!serviceForPackage(spec) ||
      hasClient(spec) ||
      !!PEERS[spec] ||
      FRAMEWORKS.some(([re]) => re.test(packageOf(spec)))
    )
  }

  /**
   * Files that running code or a script mentions by name, and all they lead
   * to. Whether they run cannot be told, so nothing in them is "not used".
   */
  private mentionedFiles(): Set<string> {
    const words = new Set<string>()
    for (const [path, text] of this.files) {
      // Tables, and where a package keeps its own files, start nothing.
      if (
        this.facts.has(path) ||
        /\.(sql|prisma)$|[tj]sconfig[^/]*$/.test(path)
      ) {
        continue
      }
      const said = /(^|\/)package\.json$/.test(path)
        ? JSON.stringify({ ...parseJson(text), ...OWN_FILES })
        : text
      for (const w of filesIn(said.replaceAll('\\"', '"'))) {
        words.add(w)
        // `node dist/worker.js` starts what src/worker.ts is built to.
        const built = /(?:^|\/)(?:dist|build|out|lib|target)\/(.+)$/.exec(w)
        if (built) words.add(built[1])
      }
      // `"functions": { "src/*.js": … }`
      if (/(^|\/)vercel\.json$/.test(path)) {
        for (const [, glob] of text.matchAll(/"([^"\s]*\*[^"\s]*)"\s*:/g)) {
          const re = new RegExp(
            `^${glob
              .split(/\*+\/?/)
              .map((x) => x.replace(/[.+?^$()[\]{}|\\]/g, "\\$&"))
              .join(".*")}$`
          )
          for (const p of this.facts.keys()) if (re.test(p)) words.add(p)
        }
      }
    }
    for (const [p, f] of this.facts) {
      if (!this.runs(p)) continue
      const imported = new Set(f.specs.map((s) => s.spec))
      for (const w of f.mentions) if (!imported.has(w)) words.add(w)
    }
    const stem = (p: string) =>
      p.replace(/\.([cm]?[jt]sx?|py|rb|php|go|java|cs)$/, "")
    const ends = new Set(
      [...words].map((w) => stem(w.replace(/^(\.{0,2}\/)+/, "")))
    )
    const started = new Set(
      this.units.filter((u) => u.kind === "app").flatMap((u) => this.entries(u))
    )
    const found = [...this.facts.keys()].filter((p) => {
      if (started.has(p)) return false
      const parts = stem(p)
        .replace(/\/index$/, "")
        .split("/")
      return parts.some((_, i) => ends.has(parts.slice(i).join("/")))
    })
    const next = new Map<string, string[]>()
    for (const e of this.edges.values()) {
      if (e.kind !== "code") continue
      next.set(e.from, [...(next.get(e.from) ?? []), e.to])
    }
    const ids = new Set(found.map((p) => `file:${p}`))
    for (const id of ids) for (const to of next.get(id) ?? []) ids.add(to)
    return ids
  }

  /**
   * "Not used" is a claim about everything that runs, so it has to be earned:
   * every file read, every import placed, and nothing that names its file.
   */
  private markUnused() {
    const used = new Set(
      [...this.edges.values()].filter((e) => e.kind === "uses").map((e) => e.to)
    )
    const closed =
      !this.broken.length &&
      this.units.some((u) => u.kind === "app") &&
      !this.gaps.leavesDoubt()
    const aside = closed ? this.mentionedFiles() : new Set<string>()
    for (const n of this.nodes.values()) {
      if ((n.kind === "service" || n.kind === "database") && !used.has(n.id)) {
        if (closed && !aside.has(n.id)) n.unused = true
        else n.unclear = true
      }
    }
  }
}

/** The names in an argument that go to other code as they are. */
function handed(v: Value): Value[] {
  if (v.is === "record") {
    return [...v.entries.map((e) => e.value), ...v.spreads].flatMap(handed)
  }
  if (v.is === "list") return v.items.flatMap(handed)
  if (v.is === "either") return v.options.flatMap(handed)
  return v.is === "name" || v.is === "member" ? [v] : []
}

const sentence = (slug: string) => {
  const t = titleOf(slug).toLowerCase()
  return t ? t[0].toUpperCase() + t.slice(1) : slug
}

function nextRoute(path: string): string | undefined {
  const app = /^(?:src\/)?app\/(?:(.*)\/)?(page|route)\.[jt]sx?$/.exec(path)
  if (app) {
    const parts = (app[1] ?? "")
      .split("/")
      .filter((x) => x && !/^\(.*\)$/.test(x) && !x.startsWith("@"))
    return `/${parts.join("/")}`
  }
  const page = /^(?:src\/)?pages\/(.+)\.[jt]sx?$/.exec(path)?.[1]
  if (!page || /^_/.test(posix.basename(page))) return undefined
  return `/${page.replace(/(^|\/)index$/, "")}`
}
