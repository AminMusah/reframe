import { execFile } from "node:child_process"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { Project } from "../src/project"
import { gradeGenerated } from "./grade"

const run = promisify(execFile)

/** Files in which a project's own tools wrote down its tables. */
const ANSWERS: { is: RegExp; read: (text: string) => string[] }[] = [
  {
    // EF Core
    is: /ModelSnapshot\.cs$/,
    read: (text) => all(text, /\.ToTable\(\s*"([^"]+)"/g),
  },
  {
    // Drizzle
    is: /(^|\/)meta\/\d+_snapshot\.json$/,
    read: (text) =>
      Object.values<{ name: string }>(JSON.parse(text).tables).map(
        (t) => t.name
      ),
  },
  {
    // Rails
    is: /(^|\/)db\/schema\.rb$/,
    read: (text) => all(text, /\bcreate_table "([^"]+)"/g),
  },
]
/**
 * The same answers once more, made from the code: EF Core's next to every
 * migration, Drizzle's as SQL beside `meta`. Left in, a reader that stopped
 * finding tables in the code would still get them here.
 */
const isCopy = (path: string, tracked: Set<string>) =>
  /\.Designer\.cs$/.test(path) ||
  (path.endsWith(".sql") && tracked.has(`${folder(path)}meta/_journal.json`))

const all = (text: string, name: RegExp) =>
  [...text.matchAll(name)].map((m) => m[1])
const folder = (path: string) => path.slice(0, path.lastIndexOf("/") + 1)

/**
 * The tables that the project's tools wrote down, read from its commit. The
 * files that say so are deleted from the folder, so a scan cannot read them.
 */
async function takeAnswers(dir: string): Promise<string[]> {
  const git = async (...args: string[]) =>
    (await run("git", ["-C", dir, ...args], { maxBuffer: 1 << 28 })).stdout
  const tree = await git("ls-tree", "-r", "-z", "--name-only", "HEAD")
  const tracked = new Set(tree.split("\0"))
  const paths = [...tracked]
    .filter((p) => isCopy(p, tracked) || ANSWERS.some((a) => a.is.test(p)))
    .sort()
  await Promise.all(paths.map((p) => rm(join(dir, p), { force: true })))
  const tables = new Set<string>()
  for (const { is, read } of ANSWERS) {
    // Drizzle keeps every snapshot it ever wrote: the last in a folder counts.
    const last = new Map(
      paths.filter((p) => is.test(p)).map((p) => [folder(p), p])
    )
    for (const p of last.values()) {
      for (const t of read(await git("show", `HEAD:${p}`))) tables.add(t)
    }
  }
  if (!tables.size) throw new Error(`No generated list of tables in ${dir}`)
  return [...tables].sort()
}

/** Scans a checked-out project without its answers, then compares. */
export async function examine(
  dir: string,
  name: string
): Promise<ReturnType<typeof gradeGenerated>> {
  const tables = await takeAnswers(dir)
  try {
    return gradeGenerated(await new Project(dir, name).scan(), tables)
  } catch (e) {
    const score = { found: {}, missed: tables, silent: [], invented: [] }
    return { score: { ...score, crashed: String(e) }, extra: [] }
  }
}
