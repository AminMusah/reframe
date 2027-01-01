import type { ArchMap } from "../src"
import type { Truth } from "./projects"

export type Grade = {
  tables: number
  found: number
  withFields: number
  missed: string[]
  /** Missed, and nothing on the map says something may be missing. */
  silent: string[]
  /** Drawn, but the project has no such table, or it is drawn twice. */
  invented: string[]
}

const DOCUMENTS = new Set(["database:mongodb"])

/** Gaps that tell a reader tables may be missing. */
const TABLES_MISSING = new Set(["not-read", "not-understood", "nothing-found"])

/** Case, underscores and a plural `s` are spelling, not a different table. */
const fold = (s: string) => s.toLowerCase().replace(/_/g, "").replace(/s$/, "")

const names = (list = "") =>
  list
    .split(" ")
    .filter(Boolean)
    .map((n) => ({ shown: n, any: new Set(n.split("|").map(fold)) }))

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
  const missed = hits.filter((h) => !h.hit).map((h) => h.shown)
  const warned = map.gaps.some((g) => TABLES_MISSING.has(g.kind))
  return {
    tables: wanted.length,
    found: hits.filter((h) => h.hit).length,
    withFields: hits.filter((h) => h.hit?.fields).length,
    missed,
    silent: warned ? [] : missed,
    invented: drawn.filter((d) => !d.used).map((d) => d.name),
  }
}

/** Every way `now` is worse than `before`, in words. */
export function regressions(name: string, before: Grade, now: Grade): string[] {
  const lost = now.missed.filter((t) => !before.missed.includes(t))
  const made = now.invented.length - before.invented.length
  const out: string[] = []
  if (now.silent.length)
    out.push(
      `${name}: missing without a word about it: ${now.silent.join(", ")}`
    )
  if (lost.length) out.push(`${name}: no longer found: ${lost.join(", ")}`)
  if (now.withFields < before.withFields)
    out.push(
      `${name}: tables with fields went from ${before.withFields} to ${now.withFields}`
    )
  if (made > 0)
    out.push(`${name}: ${made} more invented: ${now.invented.join(", ")}`)
  return out
}
