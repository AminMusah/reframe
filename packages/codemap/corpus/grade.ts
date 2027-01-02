import type { ArchMap } from "../src"
import type { Truth } from "./projects"

export type Grade = {
  /** Table → how many fields it is drawn with. */
  found: Record<string, number>
  missed: string[]
  /** Missed, and nothing on the map says something may be missing. */
  silent: string[]
  /** Drawn, but the project has no such table, or it is drawn twice. */
  invented: string[]
  /** The scan threw this, so there is no map to judge. */
  crashed?: string
}

const DOCUMENTS = new Set(["database:mongodb"])

/** Gaps that tell a reader tables may be missing. */
const TABLES_MISSING = new Set(["not-read", "not-understood", "nothing-found"])
const warns = (map: ArchMap) => map.gaps.some((g) => TABLES_MISSING.has(g.kind))

/** Case, underscores and a plural `s` are spelling, not a different table. */
const fold = (s: string) => s.toLowerCase().replace(/_/g, "").replace(/s$/, "")

const names = (list = "") =>
  list
    .split(" ")
    .filter(Boolean)
    .map((n) => ({ shown: n, any: new Set(n.split("|").map(fold)) }))

/** One project can have `users` in two databases. */
const label = (t: { shown: string; documents: boolean }) =>
  t.documents ? `${t.shown} (documents)` : t.shown

export function grade(map: ArchMap, truth: Truth): Grade {
  const drawn = map.nodes
    .filter((n) => n.kind === "table")
    .map((n) => ({
      name: n.name,
      documents: DOCUMENTS.has(n.parent ?? ""),
      fields: n.fields?.length ?? 0,
      used: false,
    }))
  const take = (any: Set<string>, documents: boolean) => {
    const hit = drawn.find(
      (d) => !d.used && d.documents === documents && any.has(fold(d.name))
    )
    if (hit) hit.used = true
    return hit
  }
  const wanted = [
    ...names(truth.sql).map((n) => ({ ...n, documents: false })),
    ...names(truth.documents).map((n) => ({ ...n, documents: true })),
  ]
  const hits = wanted.map((w) => ({ ...w, hit: take(w.any, w.documents) }))
  for (const n of names(truth.also)) take(n.any, false)
  const missed = hits.filter((h) => !h.hit).map(label)
  return {
    found: Object.fromEntries(
      hits.flatMap((h) => (h.hit ? [[label(h), h.hit.fields]] : []))
    ),
    missed,
    silent: warns(map) ? [] : missed,
    invented: drawn.filter((d) => !d.used).map((d) => d.name),
  }
}

/**
 * Against a list the project's tools wrote, where a name is right only when it
 * is the same. The list can be older than the code, so a table that is not on
 * it is `extra`: worth a look, but not proof that it was invented.
 */
export function gradeGenerated(map: ArchMap, tables: string[]) {
  const drawn = new Map(
    map.nodes
      .filter((n) => n.kind === "table" && !DOCUMENTS.has(n.parent ?? ""))
      .map((n) => [n.name, n.fields?.length ?? 0])
  )
  const missed = tables.filter((t) => !drawn.has(t))
  const score: Grade = {
    found: Object.fromEntries(
      tables.flatMap((t) => (drawn.has(t) ? [[t, drawn.get(t)!]] : []))
    ),
    missed,
    silent: warns(map) ? [] : missed,
    invented: [],
  }
  return { score, extra: [...drawn.keys()].filter((t) => !tables.includes(t)) }
}

type Grades = Record<string, Grade>
const NONE: Grade = { found: {}, missed: [], silent: [], invented: [] }

/**
 * Every way `now` is worse than `before`, in words. A project or a table that
 * is no longer asked about counts: a smaller exam is not a better result.
 */
export function regressions(before: Grades, now: Grades): string[] {
  const out: string[] = []
  for (const name of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const say = (what: string) => out.push(`${name}: ${what}`)
    const a = before[name] ?? NONE
    const b = now[name]
    if (!b) {
      say("no longer scanned")
      continue
    }
    if (b.crashed) {
      say(`the scan crashed with ${b.crashed}`)
      continue
    }
    if (b.silent.length) {
      say(`${b.silent.join(", ")} missing without a word about it`)
    }
    const asked = new Set([...Object.keys(b.found), ...b.missed])
    for (const t of [...Object.keys(a.found), ...a.missed]) {
      if (!asked.has(t)) say(`${t} is no longer asked about`)
    }
    for (const [t, fields] of Object.entries(a.found)) {
      if (b.missed.includes(t)) say(`${t} is no longer found`)
      else if (b.found[t] < fields) {
        say(`${t} went from ${fields} to ${b.found[t]} fields`)
      }
    }
    const made = b.invented.filter((t) => !a.invented.includes(t))
    if (made.length) say(`invented ${made.join(", ")}`)
  }
  return out
}
