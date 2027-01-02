/**
 * `pnpm corpus`: scan the public projects and compare with their known tables:
 * first the ones we wrote down, then the ones the projects' own tools did.
 * Fails when any project got worse. `pnpm corpus --save` records an improvement
 * and refuses to record anything else.
 */
import { execFile } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { Project } from "../src/project"
import { examine } from "./generated"
import { grade, regressions, type Grade } from "./grade"
import { EXAMINED, PROJECTS, type Source } from "./projects"

const run = promisify(execFile)
// Inside node_modules, so no other tool takes these projects for ours.
const CACHE = fileURLToPath(
  new URL("../../../node_modules/.cache/codemap-corpus/", import.meta.url)
)
const SCORES = fileURLToPath(new URL("scores.json", import.meta.url))

async function fetched({ name, repo, commit }: Source): Promise<string> {
  const dir = `${CACHE}${name}-${commit.slice(0, 12)}`
  const done = `${dir}/.git/codemap-ready`
  if (existsSync(done)) return dir
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const git = (...args: string[]) =>
    run("git", ["-C", dir, "-c", "core.symlinks=false", ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    })
  await git("init", "-q")
  const url = `https://github.com/${repo}`
  await git("fetch", "-q", "--depth", "1", url, commit)
  await git("checkout", "-q", "FETCH_HEAD")
  writeFileSync(done, "")
  return dir
}

/** Five at a time; the answers are in the order of the projects. */
async function each<P extends Source, T>(
  projects: P[],
  fn: (dir: string, project: P) => Promise<T>
): Promise<[P, T][]> {
  const out: [P, T][] = []
  for (let i = 0; i < projects.length; i += 5) {
    const some = projects.slice(i, i + 5)
    out.push(
      ...(await Promise.all(
        some.map(async (p): Promise<[P, T]> => [
          p,
          await fn(await fetched(p), p),
        ])
      ))
    )
  }
  return out
}

const known = await each(PROJECTS, async (dir, p) =>
  grade(await new Project(dir, p.name).scan(), p)
)
const examined = await each(EXAMINED, (dir, p) => examine(dir, p.name))
const ours = Object.fromEntries(known.map(([p, g]) => [p.name, g]))
const theirs = Object.fromEntries(examined.map(([p, e]) => [p.name, e.score]))
const now = { ...ours, ...theirs }
const found = (g: Grade) => Object.keys(g.found).length
const asked = (g: Grade) => found(g) + g.missed.length
const withFields = (g: Grade) => Object.values(g.found).filter(Boolean).length
const before: Record<string, Grade> = JSON.parse(readFileSync(SCORES, "utf8"))

const line = (name: string, g: Grade, more = "") =>
  console.log(
    `${name.padEnd(20)} ${found(g)}/${asked(g)} found, ${withFields(g)} with fields${more}`
  )
const total = (grades: Record<string, Grade>, more = "") => {
  const sum = (pick: (g: Grade) => number) =>
    Object.values(grades).reduce((n, g) => n + pick(g), 0)
  console.log(
    `\n${sum(found)} of ${sum(asked)} tables found, ${sum(withFields)} with fields${more}`
  )
}

for (const [name, g] of Object.entries(ours)) {
  line(name, g, g.invented.length ? `, ${g.invented.length} invented` : "")
}
const invented = Object.values(ours).flatMap((g) => g.invented)
total(ours, `, ${invented.length} invented`)

console.log("\nAgainst the list that the project's own tools wrote:\n")
for (const [{ name, differs }, { score, extra }] of examined) {
  const shown = extra.slice(0, 5).join(", ") + (extra.length > 5 ? ", …" : "")
  line(
    name,
    score,
    score.crashed
      ? `, CRASHED: ${score.crashed}`
      : extra.length
        ? `, ${extra.length} not on the list (${shown})`
        : ""
  )
  if (differs) console.log(`  ${differs}`)
}
total(theirs)

const worse = regressions(before, now)
for (const [{ name, differs }, { score }] of examined) {
  if (score.missed.length && !score.crashed && !differs) {
    worse.push(`${name}: tables are missing and \`differs\` does not say why`)
  }
}
const same = JSON.stringify(now) === JSON.stringify(before)
if (worse.length) {
  console.error(
    `\nWorse than scores.json:\n  ${worse.join("\n  ")}\n` +
      "Find the general rule that stopped holding and fix it there. Do not edit " +
      "projects.ts or scores.json, and do not add a case for one project."
  )
  process.exitCode = 1
} else if (process.argv.includes("--save")) {
  writeFileSync(SCORES, JSON.stringify(now, null, 2) + "\n")
  console.log("Saved.")
} else if (!same) {
  console.error(
    "\nDifferent from scores.json, and nothing is worse. Run `pnpm corpus --save` and commit it, so this cannot be lost again."
  )
  process.exitCode = 1
}
