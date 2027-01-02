import { execFileSync } from "node:child_process"

import { isRelevant, scan, type ArchMap } from "../src"

/** The project as it was at a commit, read straight from git. */
export function filesAt(repo: string, commit: string): Map<string, string> {
  const git = (args: string[], input?: string) =>
    execFileSync("git", ["-C", repo, ...args], {
      input,
      maxBuffer: 1 << 28,
    })
  const paths = git(["ls-tree", "-r", "--name-only", "-z", commit])
    .toString()
    .split("\0")
    .filter((p) => p && isRelevant(p))
  const out = git(
    ["cat-file", "--batch"],
    paths.map((p) => `${commit}:${p}`).join("\n") + "\n"
  )
  const files = new Map<string, string>()
  let at = 0
  for (const p of paths) {
    const nl = out.indexOf(10, at)
    const size = Number(out.subarray(at, nl).toString().split(" ")[2])
    files.set(p, out.subarray(nl + 1, nl + 1 + size).toString("utf8"))
    at = nl + 1 + size + 1
  }
  return files
}

export function summary(map: ArchMap) {
  const name = new Map(map.nodes.map((n) => [n.id, n.name]))
  const of = (kind: string) =>
    map.nodes
      .filter((n) => n.kind === kind && !n.unused)
      .map((n) => n.name)
      .sort()
  return {
    apps: of("app"),
    databases: of("database"),
    tables: of("table"),
    services: of("service"),
    edges: map.edges
      .filter((e) => e.kind === "uses")
      .map((e) => `${name.get(e.from)} -> ${name.get(e.to)}`)
      .sort(),
  }
}

export const scanAt = (repo: string, commit: string) =>
  scan(filesAt(repo, commit), "reframe")
