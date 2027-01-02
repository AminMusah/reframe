import { execFile } from "node:child_process"
import { watch, type FSWatcher } from "node:fs"
import { readFile, readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import type { Unread } from "./gaps"
import { isRelevant, scan, type Cache } from "./scan"
import { loadLanguages } from "./syntax"
import type { ArchMap } from "./types"

const run = promisify(execFile)

/** Reads a project folder. Nothing in here writes to it. */
export class Project {
  private seen = new Map<string, { stamp: string; text: string }>()
  private cache: Cache = new Map()

  constructor(
    readonly root: string,
    readonly name: string
  ) {}

  /** Re-read what changed on disk and work the map out again. */
  async scan(): Promise<ArchMap> {
    const listed = await this.list()
    const paths = listed.filter(isRelevant)
    const unread: Unread[] = listed
      .filter((p) => !isRelevant(p))
      .map((path) => ({ path, why: "not-wanted" }))
    const files = new Map<string, string>()
    const next = new Map<string, { stamp: string; text: string }>()
    await inBatches(paths, 64, async (p) => {
      try {
        const full = join(this.root, p)
        const s = await stat(full)
        if (!s.isFile()) return
        if (s.size > 1_000_000) {
          unread.push({ path: p, why: "too-large" })
          return
        }
        const stamp = `${s.mtimeMs}:${s.size}`
        const old = this.seen.get(p)
        const text =
          old?.stamp === stamp ? old.text : await readFile(full, "utf8")
        next.set(p, { stamp, text })
      } catch {
        // Gone between listing and reading: it is simply not there.
      }
    })
    // Disk order is arbitrary; the map must not be.
    for (const p of [...next.keys()].sort()) files.set(p, next.get(p)!.text)
    this.seen = next
    await loadLanguages(files.keys())
    return scan(files, this.name, this.cache, unread)
  }

  /** Git knows what belongs to the project, uncommitted files included. */
  private async list(): Promise<string[]> {
    try {
      const { stdout } = await run(
        "git",
        ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        { cwd: this.root, maxBuffer: 1 << 28, windowsHide: true }
      )
      // A trailing slash is another checkout inside this one: a worktree.
      return [
        ...new Set(stdout.split("\0").filter((p) => p && !p.endsWith("/"))),
      ]
    } catch {
      return this.walk("")
    }
  }

  private async walk(dir: string): Promise<string[]> {
    const out: string[] = []
    for (const e of await readdir(join(this.root, dir), {
      withFileTypes: true,
    })) {
      const p = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name.startsWith(".") || IGNORED.test(`/${p}/`)) continue
        out.push(...(await this.walk(p)))
      } else if (e.isFile()) out.push(p)
    }
    return out
  }
}

const IGNORED = /\/(node_modules|dist|build|out|coverage|\.[^/]+)\//

async function inBatches<T>(
  items: T[],
  size: number,
  fn: (x: T) => Promise<void>
) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn))
  }
}

/**
 * Calls back once a burst of edits settles: 150 ms of quiet, or a second of
 * continuous writing. A slow sweep covers events the system dropped.
 */
export function watchProject(root: string, onChange: () => void) {
  let quiet: NodeJS.Timeout | undefined
  let latest: NodeJS.Timeout | undefined
  const fire = () => {
    clearTimeout(quiet)
    clearTimeout(latest)
    quiet = latest = undefined
    onChange()
  }
  const poke = () => {
    clearTimeout(quiet)
    quiet = setTimeout(fire, 150)
    latest ??= setTimeout(fire, 1000)
  }
  let watcher: FSWatcher | undefined
  try {
    watcher = watch(root, { recursive: true }, (_, file) => {
      if (!file) return poke()
      const p = file.toString().replaceAll("\\", "/")
      if (IGNORED.test(`/${p}/`) || /^\.git(\/|$)/.test(p)) return
      // A name without an extension may be a folder being moved.
      if (isRelevant(p) || !/\.[^/]+$/.test(p)) poke()
    })
    watcher.on("error", poke)
  } catch {
    // No recursive watching here; the sweep below still keeps up.
  }
  const sweep = setInterval(onChange, watcher ? 30_000 : 2_000)
  return () => {
    watcher?.close()
    clearInterval(sweep)
    clearTimeout(quiet)
    clearTimeout(latest)
  }
}
