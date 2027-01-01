import { createHash, timingSafeEqual } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import { dirname, join } from "node:path"

import { Project, watchProject } from "./project"
import {
  NO_CORRECTIONS,
  type Change,
  type Saved,
  type Snapshot,
} from "./protocol"
import type { ArchMap } from "./types"

export type Options = {
  root: string
  name: string
  port: number
  token: string
  /** The only pages allowed to talk to this program. */
  origins: string[]
  /** Folder for positions, corrections and the last map seen. */
  store: string
  onError?: (message: string) => void
}

const MAX_BODY = 2_000_000

/**
 * Serves one project's map to Reframe, on this machine only. It can read the
 * project and write its own notes; there is no request that changes code or
 * returns a file's contents.
 */
export async function serve(o: Options) {
  const project = new Project(o.root, o.name)
  const key = createHash("sha256").update(o.root.toLowerCase()).digest("hex")
  const file = join(o.store, `${key.slice(0, 16)}.json`)
  const saved = await load(file)
  const clients = new Set<ServerResponse>()
  let map: ArchMap
  let at = 0
  let took = 0
  let failed: string | null = null
  /** Recent maps by scan time, so "seen" means the one on screen. */
  const recent = new Map<number, ArchMap>()

  const snapshot = (): Snapshot => ({
    project: { name: o.name, root: o.root.replaceAll("\\", "/") },
    map,
    at,
    took,
    failed,
    saved,
  })
  const send = (res: ServerResponse) =>
    res.write(`${JSON.stringify(snapshot())}\n`)
  const keep = (m: ArchMap, started: number) => {
    map = m
    at = Math.max(Date.now(), at + 1)
    took = Math.round(performance.now() - started)
    recent.set(at, m)
    for (const k of recent.keys()) if (recent.size > 20) recent.delete(k)
  }

  const first = performance.now()
  keep(await project.scan(), first)
  if (!saved.seen) {
    // The first look at a project: nothing is news yet.
    saved.seen = map!
    await store(file, saved)
  }

  let busy = false
  let again = false
  const rescan = async () => {
    if (busy) {
      again = true
      return
    }
    busy = true
    const started = performance.now()
    try {
      const next = await project.scan()
      const news = JSON.stringify(next) !== JSON.stringify(map)
      if (news) keep(next, started)
      if (news || failed) {
        failed = null
        clients.forEach(send)
      }
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e)
      clients.forEach(send)
      o.onError?.(failed)
    }
    busy = false
    if (again) {
      again = false
      void rescan()
    }
  }
  const stop = watchProject(o.root, () => void rescan())

  const allowedHosts = new Set([`localhost:${o.port}`, `127.0.0.1:${o.port}`])
  const server = createServer((req, res) => {
    void handle(req, res).catch((e) => {
      o.onError?.(e instanceof Error ? e.message : String(e))
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin
    // Another site's name pointed at this machine, or another site's page.
    if (!allowedHosts.has(req.headers.host ?? "")) return end(res, 403)
    if (!origin || !o.origins.includes(origin)) return end(res, 403)
    res.setHeader("Access-Control-Allow-Origin", origin)
    res.setHeader("Vary", "Origin")
    if (req.method === "OPTIONS") {
      res.setHeader(
        "Access-Control-Allow-Headers",
        "authorization,content-type"
      )
      res.setHeader("Access-Control-Allow-Methods", "GET,POST")
      res.setHeader("Access-Control-Allow-Private-Network", "true")
      return end(res, 204)
    }
    if (!sameToken(req.headers.authorization, o.token)) return end(res, 401)

    if (req.method === "GET" && req.url === "/map") {
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-store",
      })
      clients.add(res)
      const beat = setInterval(() => res.write("\n"), 15_000)
      res.on("close", () => {
        clearInterval(beat)
        clients.delete(res)
      })
      send(res)
      return
    }
    if (req.method === "POST" && req.url === "/change") {
      const change = JSON.parse(await body(req)) as Change
      if (!applyChange(saved, change, recent)) return end(res, 400)
      await store(file, saved)
      end(res, 204)
      // Positions come from the page itself; the rest changes what it shows.
      if (change.type !== "positions") clients.forEach(send)
      return
    }
    end(res, 404)
  }

  await new Promise<void>((ok, fail) => {
    server.once("error", fail)
    server.listen(o.port, "127.0.0.1", ok)
  })
  return {
    snapshot,
    close: async () => {
      stop()
      clients.forEach((c) => c.end())
      await new Promise((ok) => server.close(ok))
    },
  }
}

const end = (res: ServerResponse, status: number) => {
  res.writeHead(status)
  res.end()
}

function sameToken(header: string | undefined, token: string) {
  const a = Buffer.from(header ?? "")
  const b = Buffer.from(`Bearer ${token}`)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function body(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw new Error("request too large")
    parts.push(c as Buffer)
  }
  return Buffer.concat(parts).toString("utf8")
}

export function applyChange(
  saved: Saved,
  c: Change,
  recent: ReadonlyMap<number, ArchMap>
): boolean {
  switch (c?.type) {
    case "positions":
      if (typeof c.view !== "string" || !c.boxes) return false
      saved.positions[c.view] = { ...saved.positions[c.view], ...c.boxes }
      return true
    case "corrections":
      if (!c.corrections?.renamed || !c.corrections.hidden) return false
      if (!Array.isArray(c.corrections.groups)) return false
      saved.corrections = c.corrections
      return true
    case "seen": {
      const map = recent.get(c.at)
      if (!map) return false
      saved.seen = map
      return true
    }
    default:
      return false
  }
}

async function load(file: string): Promise<Saved> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Saved
  } catch {
    return {
      seen: null,
      corrections: structuredClone(NO_CORRECTIONS),
      positions: {},
    }
  }
}

let writing = Promise.resolve()
/** One write at a time, and never a half-written file. */
function store(file: string, saved: Saved) {
  const text = JSON.stringify(saved)
  const next = writing.then(async () => {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(`${file}.tmp`, text)
    await rename(`${file}.tmp`, file)
  })
  writing = next.catch(() => {})
  return next
}
