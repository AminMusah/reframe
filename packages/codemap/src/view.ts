import type { Corrections } from "./protocol"
import type {
  ArchMap,
  Evidence,
  Gap,
  MapEdge,
  MapNode,
  NodeKind,
} from "./types"

/** The top of the map. Every other view is a box that was opened. */
export const TOP = "top"

export type Mark = "new" | "changed" | "removed"

export type Box = {
  id: string
  kind: NodeKind | "group"
  name: string
  /** One quiet line under the name. */
  detail: string
  /** Lives outside the box that is open; shown for context. */
  outside: boolean
  opens: boolean
  unknown: boolean
  unused: boolean
  /** Nothing seems to use it, but not everything could be followed. */
  unclear: boolean
  /** What is missing from this box, as far as the scanner can tell. */
  gaps: Gap[]
  mark?: Mark
  /** Changes further in, so you can follow them down. */
  inside: number
  /** A correction whose evidence has changed since it was made. */
  recheck: boolean
  nodes: string[]
}

export type Line = {
  id: string
  from: string
  to: string
  names: string[]
  evidence: Evidence[]
  unknown: boolean
  mark?: Mark
}

export type View = {
  id: string
  title: string
  /** From the top down to this view. */
  path: { id: string; name: string }[]
  boxes: Box[]
  lines: Line[]
}

const CATEGORY: Record<string, string> = {
  ai: "AI providers",
  "sign-in": "Sign-in",
  payments: "Payments",
  email: "Email",
  messaging: "Messaging",
  analytics: "Analytics",
  files: "File storage",
  search: "Search",
  social: "Social networks",
  monitoring: "Monitoring",
  developer: "Developer tools",
  jobs: "Background jobs",
  backend: "Backend services",
  aws: "AWS",
  gcp: "Google Cloud",
  unknown: "Unknown services",
}

/* ---------- what changed ---------- */

export type Diff = {
  nodes: Map<string, Mark>
  edges: Map<string, Mark>
  /** New id → the id it had, for folders and files that were moved. */
  moved: Map<string, string>
  /** Both maps together: what is gone stays visible until it is seen. */
  all: ArchMap
  count: number
}

const edgeId = (e: MapEdge) => `${e.kind}|${e.from}|${e.to}`
/** What a node is, without where: moving lines is not a change. */
const meaning = (n: MapNode) =>
  JSON.stringify([n.name, n.tech, n.fields, n.route, !!n.unused])

export function diff(seen: ArchMap | null, now: ArchMap): Diff {
  const before = new Map((seen ?? now).nodes.map((n) => [n.id, n]))
  const after = new Map(now.nodes.map((n) => [n.id, n]))
  const moved = renames(before, after)
  const was = (id: string) => moved.get(id) ?? id
  const gone = new Set(moved.values())

  const nodes = new Map<string, Mark>()
  for (const [id, n] of after) {
    const old = before.get(was(id))
    if (!old) nodes.set(id, "new")
    else if (meaning(old) !== meaning(n)) nodes.set(id, "changed")
  }
  const removed = [...before.values()].filter(
    (n) => !after.has(n.id) && !gone.has(n.id)
  )
  for (const n of removed) nodes.set(n.id, "removed")

  const now_ = new Map([...moved].map(([a, b]) => [b, a]))
  const current = (id: string) => (after.has(id) ? id : (now_.get(id) ?? id))
  const key = (e: MapEdge, f: (id: string) => string) =>
    `${e.kind}|${f(e.from)}|${f(e.to)}`
  const old = new Set((seen ?? now).edges.map(edgeId))
  const fresh = new Set(now.edges.map(edgeId))
  const edges = new Map<string, Mark>()
  for (const e of now.edges)
    if (!old.has(key(e, was))) edges.set(edgeId(e), "new")
  const lost = (seen ?? now).edges
    .map((e) => ({ ...e, from: current(e.from), to: current(e.to) }))
    .filter((e) => !fresh.has(edgeId(e)))
  for (const e of lost) edges.set(edgeId(e), "removed")

  // A change is counted where a person would see it: runtime parts, tables,
  // files. A new file's own connections are part of it being new.
  const whole = (id: string) => {
    const m = nodes.get(id)
    return m === "new" || m === "removed"
  }
  const count =
    nodes.size +
    [...edges.keys()].filter((k) => {
      const [, a, b] = k.split("|")
      return !whole(a) && !whole(b)
    }).length
  return {
    nodes,
    edges,
    moved,
    count,
    all: {
      ...now,
      nodes: [
        ...now.nodes,
        ...removed.map((n) => ({
          ...n,
          parent: n.parent && current(n.parent),
        })),
      ],
      edges: [...now.edges, ...lost],
    },
  }
}

/**
 * A folder or file that left one place and appeared in another with the same
 * contents by name was moved, not replaced.
 */
function renames(before: Map<string, MapNode>, after: Map<string, MapNode>) {
  const moved = new Map<string, string>()
  const inside = (all: Map<string, MapNode>, id: string) => {
    const root = id.slice("folder:".length) + "/"
    return new Set(
      [...all.values()]
        .filter((n) => n.kind === "file" && n.id.startsWith(`file:${root}`))
        .map((n) => n.id.slice("file:".length + root.length))
    )
  }
  const lost = [...before.values()].filter((n) => !after.has(n.id))
  const found = [...after.values()].filter((n) => !before.has(n.id))
  const taken = new Set<string>()
  for (const n of found.filter((x) => x.kind === "folder")) {
    const mine = inside(after, n.id)
    for (const o of lost) {
      if (o.kind !== "folder" || taken.has(o.id)) continue
      const theirs = inside(before, o.id)
      const same = [...mine].filter((f) => theirs.has(f)).length
      if (!same || same * 2 < Math.max(mine.size, theirs.size)) continue
      moved.set(n.id, o.id)
      taken.add(o.id)
      const a = n.id.slice("folder:".length)
      const b = o.id.slice("folder:".length)
      for (const f of mine) {
        if (!theirs.has(f)) continue
        if (before.has(`file:${a}/${f}`) || after.has(`file:${b}/${f}`))
          continue
        moved.set(`file:${a}/${f}`, `file:${b}/${f}`)
        taken.add(`file:${b}/${f}`)
      }
      break
    }
  }
  return moved
}

/* ---------- what is visible ---------- */

export function project(
  d: Diff,
  corrections: Corrections,
  open: string
): View | null {
  const nodes = new Map(d.all.nodes.map((n) => [n.id, n]))
  const children = new Map<string, MapNode[]>()
  for (const n of d.all.nodes) {
    if (n.parent) {
      children.set(n.parent, [...(children.get(n.parent) ?? []), n])
    }
  }
  const label = (n: MapNode) => corrections.renamed[n.id]?.name ?? n.name
  const isHidden = (n: MapNode) =>
    Object.hasOwn(corrections.hidden, n.id) &&
    corrections.hidden[n.id].was === n.name

  /* Groups: the author's own first, then three or more of one category. */
  const groupOf = new Map<string, { id: string; name: string }>()
  for (const g of corrections.groups) {
    for (const m of g.members) {
      if (nodes.has(m)) groupOf.set(m, { id: g.id, name: g.name })
    }
  }
  const byCategory = new Map<string, MapNode[]>()
  for (const n of d.all.nodes) {
    if (n.kind !== "service" || groupOf.has(n.id) || isHidden(n)) continue
    const c = n.category ?? "unknown"
    byCategory.set(c, [...(byCategory.get(c) ?? []), n])
  }
  for (const [c, list] of byCategory) {
    if (list.length < 3) continue
    const id = `group:auto-${c}`
    const name = corrections.renamed[id]?.name ?? CATEGORY[c] ?? c
    for (const n of list) groupOf.set(n.id, { id, name })
  }
  const groups = new Map([...groupOf.values()].map((g) => [g.id, g]))

  const opened = nodes.get(open)
  const group = groups.get(open)
  if (open !== TOP && !opened && !group) return null

  /** From a node to the top, itself included. */
  const line = (id: string): string[] => {
    const out: string[] = []
    for (
      let n = nodes.get(id);
      n;
      n = n.parent ? nodes.get(n.parent) : undefined
    )
      out.push(n.id)
    return out
  }
  const isTop = (n: MapNode) =>
    !n.parent && n.kind !== "package" && n.kind !== "folder"

  const members = group
    ? d.all.nodes.filter((n) => groupOf.get(n.id)?.id === group.id)
    : opened
      ? [
          ...(children.get(open) ?? []),
          ...(d.all.packages[open] ?? [])
            .map((p) => nodes.get(p))
            .filter((n) => n !== undefined),
        ]
      : d.all.nodes.filter(isTop)
  const inView = new Set(members.map((n) => n.id))

  /** The visible box that stands for a node in this view. */
  const grouped = (id: string) =>
    group?.id !== groupOf.get(id)?.id ? (groupOf.get(id)?.id ?? id) : id
  const opensFrom = opened ? line(open) : []
  const standIn = (id: string): string | null => {
    const up = line(id)
    const mine = up.find((x) => inView.has(x))
    if (mine) return grouped(mine)
    // Not in here: the nearest relative of what is open, or its top part.
    if (up.includes(open)) return null
    for (let i = 0; i < up.length; i++) {
      const parent = nodes.get(up[i])?.parent
      if (!parent || opensFrom.includes(parent)) return grouped(up[i])
    }
    return null
  }

  const boxes = new Map<string, Box>()
  const changes = changedInside(d, nodes)
  const addBox = (id: string, outside: boolean) => {
    const g = groups.get(id)
    if (g) {
      const list = d.all.nodes.filter(
        (n) => groupOf.get(n.id)?.id === id && !isHidden(n)
      )
      if (!list.length) return
      const marks = list.map((n) => d.nodes.get(n.id))
      boxes.set(id, {
        id,
        kind: "group",
        name: g.name,
        detail: list.map(label).join(", "),
        outside,
        opens: true,
        unknown: false,
        unused: list.every((n) => n.unused),
        unclear: list.every((n) => n.unclear),
        gaps: [],
        mark: marks.every((m) => m === "new")
          ? "new"
          : marks.every((m) => m === "removed")
            ? "removed"
            : marks.some(Boolean)
              ? "changed"
              : undefined,
        inside: marks.filter(Boolean).length,
        recheck: false,
        nodes: list.map((n) => n.id),
      })
      return
    }
    const n = nodes.get(id)
    if (!n || isHidden(n)) return
    const kids = children.get(id) ?? []
    const inside = changes.get(id) ?? 0
    boxes.set(id, {
      id,
      kind: n.kind,
      name: label(n),
      detail: describe(n, kids, d.nodes),
      outside,
      opens: kids.length > 0 && n.kind !== "table",
      unknown: !!n.unknown,
      unused: !!n.unused,
      unclear: !!n.unclear,
      gaps: d.all.gaps.filter((g) => g.on === id),
      mark: d.nodes.get(id) ?? (inside ? "changed" : undefined),
      inside,
      recheck:
        (Object.hasOwn(corrections.renamed, id) &&
          corrections.renamed[id].was !== n.name) ||
        Object.hasOwn(corrections.hidden, id),
      nodes: [id],
    })
  }
  for (const n of members) addBox(grouped(n.id), false)

  const lines = new Map<string, Line & { marks: (Mark | undefined)[] }>()
  for (const e of d.all.edges) {
    if (open === TOP ? e.kind !== "uses" : e.kind === "uses" && !group) {
      // Inside a part, its files say more than "the app uses it".
      const childless = opened && !members.length
      if (!childless) continue
    }
    if (e.kind === "code" && group) continue
    // Tables are linked where tables are shown.
    if (e.kind === "ref" && opened?.kind !== "database") continue
    if (e.kind === "code" && opened?.kind === "database") continue
    const a = standIn(e.from)
    const b = standIn(e.to)
    if (!a || !b || a === b) continue
    const inA = inView.has(a) || boxes.get(a)?.outside === false
    const inB = inView.has(b) || boxes.get(b)?.outside === false
    if (!inA && !inB) continue
    // Another app using the same shared code says nothing about this one.
    if (opened?.kind === "app" && !inA && nodes.get(b)?.kind === "package") {
      continue
    }
    if (!boxes.has(a)) addBox(a, !inA)
    if (!boxes.has(b)) addBox(b, !inB)
    if (!boxes.has(a) || !boxes.has(b)) continue
    const id = `${a}→${b}`
    const l = lines.get(id) ?? {
      id,
      from: a,
      to: b,
      names: [],
      evidence: [],
      unknown: true,
      marks: [],
    }
    l.names = [...new Set([...l.names, ...(e.names ?? [])])].sort()
    l.evidence = [...l.evidence, ...e.evidence]
    l.unknown &&= !!e.unknown
    l.marks.push(d.edges.get(edgeId(e)))
    lines.set(id, l)
  }

  const path = [{ id: TOP, name: d.all.name }]
  if (group) path.push({ id: group.id, name: group.name })
  else {
    for (const id of opensFrom.reverse()) {
      path.push({ id, name: label(nodes.get(id)!) })
    }
  }
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : 1)
  return {
    id: open,
    title: path[path.length - 1].name,
    path,
    boxes: [...boxes.values()].sort(byId),
    lines: [...lines.values()]
      .map(({ marks, ...l }) => ({
        ...l,
        mark: marks.every((m) => m === "new")
          ? ("new" as const)
          : marks.every((m) => m === "removed")
            ? ("removed" as const)
            : undefined,
      }))
      .sort(byId),
  }
}

/** How many changes sit below each node, tables and connections included. */
function changedInside(d: Diff, nodes: Map<string, MapNode>) {
  const out = new Map<string, number>()
  const up = (id: string | undefined) => {
    for (let p = id; p; p = nodes.get(p)?.parent) {
      out.set(p, (out.get(p) ?? 0) + 1)
    }
  }
  for (const id of d.nodes.keys()) {
    const n = nodes.get(id)
    const parent = n?.parent
    // A new folder is one change, not one for every file in it.
    const whole = parent && d.nodes.get(parent)
    if (!whole || whole === "changed") up(parent)
  }
  for (const k of d.edges.keys()) {
    const [kind, from, to] = k.split("|")
    if (kind !== "code") continue
    const a = d.nodes.get(from)
    const b = d.nodes.get(to)
    if (a === "new" || a === "removed" || b === "new" || b === "removed")
      continue
    up(from)
  }
  // Shared code belongs to every app that runs it.
  for (const [app, packages] of Object.entries(d.all.packages)) {
    const n = packages.reduce((s, p) => s + (out.get(p) ?? 0), 0)
    if (n) out.set(app, (out.get(app) ?? 0) + n)
  }
  return out
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

function describe(n: MapNode, kids: MapNode[], marks: Map<string, Mark>) {
  const live = kids.filter((k) => marks.get(k.id) !== "removed")
  switch (n.kind) {
    case "app":
      return n.tech ?? "App"
    case "package":
      return "Shared code"
    case "database": {
      const tables = live.filter((k) => k.kind === "table").length
      const [one, many] = n.id.endsWith(":mongodb")
        ? ["collection", "collections"]
        : ["table", "tables"]
      return tables ? plural(tables, one, many) : "Database"
    }
    case "table":
      return n.fields?.length ? plural(n.fields.length, "field") : "Collection"
    case "folder":
      return plural(live.length, "item")
    case "file":
      return n.route ? `Page ${n.route}` : ""
    case "storage":
      return "Files"
    case "service":
      return n.unknown ? "Unknown service" : (CATEGORY[n.category ?? ""] ?? "")
  }
}
