/**
 * `pnpm corpus`: scan the public projects and compare with their known tables.
 * Fails when any project got worse. `pnpm corpus --save` records an improvement
 * and refuses to record anything else.
 */
import { execFile } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { Project } from "../src/project"
import { grade, regressions, type Grade } from "./grade"
import { PROJECTS, type Truth } from "./projects"

const run = promisify(execFile)
// Inside node_modules, so no other tool takes these projects for ours.
const CACHE = fileURLToPath(
  new URL("../../../node_modules/.cache/codemap-corpus/", import.meta.url)
)
const SCORES = fileURLToPath(new URL("scores.json", import.meta.url))

async function fetched({ name, repo, commit }: Truth): Promise<string> {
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

const grades: Record<string, Grade> = {}
for (let i = 0; i < PROJECTS.length; i += 5) {
  await Promise.all(
    PROJECTS.slice(i, i + 5).map(async (p) => {
      const map = await new Project(await fetched(p), p.name).scan()
      grades[p.name] = grade(map, p)
    })
  )
}

const now = Object.fromEntries(PROJECTS.map((p) => [p.name, grades[p.name]]))
const found = (g: Grade) => Object.keys(g.found).length
const asked = (g: Grade) => found(g) + g.missed.length
const withFields = (g: Grade) => Object.values(g.found).filter(Boolean).length
const before: Record<string, Grade> = existsSync(SCORES)
  ? JSON.parse(readFileSync(SCORES, "utf8"))
  : {}

for (const [name, g] of Object.entries(now)) {
  const invented = g.invented.length ? `, ${g.invented.length} invented` : ""
  console.log(
    `${name.padEnd(20)} ${found(g)}/${asked(g)} found, ${withFields(g)} with fields${invented}`
  )
}
const sum = (pick: (g: Grade) => number) =>
  Object.values(now).reduce((n, g) => n + pick(g), 0)
console.log(
  `\n${sum(found)} of ${sum(asked)} tables found, ` +
    `${sum(withFields)} with fields, ${sum((g) => g.invented.length)} invented`
)

const worse = regressions(before, now)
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
