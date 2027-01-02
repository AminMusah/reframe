"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import type { ArchMap, Evidence } from "@/packages/codemap/src/types"
import type { Box, Diff, Line, View } from "@/packages/codemap/src/view"

const KIND: Record<Box["kind"], string> = {
  app: "App",
  package: "Shared code",
  folder: "Folder",
  file: "File",
  database: "Database",
  table: "Table",
  storage: "Storage",
  service: "External service",
  group: "Group",
}
const MARK = {
  new: "New since you last looked",
  changed: "Changed since you last looked",
  removed: "No longer in the code",
}

/** What is known about the selection, and the code that proves it. */
export function Details({
  view,
  all,
  marks,
  root,
  box,
  line,
  many,
  onOpen,
  onRename,
  onHide,
  onGroup,
}: {
  view: View
  all: ArchMap
  marks: Diff
  root: string
  box?: Box
  line?: Line
  many: string[]
  onOpen: (id: string) => void
  onRename: (b: Box) => void
  onHide: (b: Box) => void
  onGroup: (ids: string[]) => void
}) {
  const name = (id: string) =>
    view.boxes.find((b) => b.id === id)?.name ??
    all.nodes.find((n) => n.id === id)?.name ??
    id
  const node = box && all.nodes.find((n) => n.id === box.id)
  const users =
    node?.kind === "table" || node?.kind === "storage"
      ? all.edges.filter((e) => e.kind === "code" && e.to === node.id)
      : []
  const moved = box && marks.moved.get(box.id)

  return (
    <aside
      aria-label="Details"
      className="enter absolute top-20 right-3 bottom-3 z-10 flex w-80 max-w-[calc(100vw-1.5rem)] flex-col gap-5 overflow-y-auto rounded-xl bg-card p-5 text-sm max-sm:top-auto max-sm:max-h-[50dvh]"
    >
      {box && (
        <>
          <div>
            <p className="text-xs text-muted-foreground">
              {box.unknown
                ? "Unknown service"
                : box.id.startsWith("table:mongodb/")
                  ? "Collection"
                  : KIND[box.kind]}
              {box.detail &&
                box.kind !== "group" &&
                !box.unknown &&
                ` · ${box.detail}`}
            </p>
            <h2 className="mt-0.5 text-base font-semibold break-words">
              {box.name}
            </h2>
            {box.mark && (
              <p className="mt-2 rounded-md bg-lavender px-3 py-2">
                {moved
                  ? `Moved from ${moved.slice(moved.indexOf(":") + 1)}`
                  : box.mark === "changed" && box.inside
                    ? `${box.inside} ${box.inside === 1 ? "change" : "changes"} inside`
                    : MARK[box.mark]}
              </p>
            )}
            {box.unused && (
              <p className="mt-2 text-muted-foreground">
                The code sets this up, but none of your apps reach it.
              </p>
            )}
            {box.unclear && (
              <p className="mt-2 text-muted-foreground">
                Nothing was seen to use this, but some of the code could not be
                followed.
              </p>
            )}
            {box.gaps.map((g) => (
              <div key={g.id} className="mt-2 rounded-md bg-peach px-3 py-2">
                <p className="mb-1.5">{g.says}</p>
                <Proof root={root} list={g.evidence} max={3} />
              </div>
            ))}
            {box.unknown && (
              <p className="mt-2 text-muted-foreground">
                The code calls this address, but the scanner does not know what
                it is. Rename it if you do.
              </p>
            )}
            {box.recheck && (
              <p className="mt-2 rounded-md bg-peach px-3 py-2">
                You corrected this when the code said something else. It now
                says “{node?.name}”.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {box.opens && (
              <Button size="sm" onClick={() => onOpen(box.id)}>
                Open
              </Button>
            )}
            {!box.id.startsWith("group:") && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onRename(box)}
                >
                  Rename
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onHide(box)}
                >
                  Hide
                </Button>
              </>
            )}
          </div>
          {!!node?.fields?.length && (
            <Section title={`Fields (${node.fields.length})`}>
              <ul className="space-y-1">
                {node.fields.map((f) => (
                  <li key={f.name} className="flex justify-between gap-3">
                    <span className="break-all">{f.name}</span>
                    <span className="truncate text-right text-muted-foreground">
                      {f.type}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {users.length > 0 && (
            <Section title="Used by">
              <Proof
                root={root}
                list={users.map((e) => e.evidence[0])}
                max={12}
              />
            </Section>
          )}
          <Connections view={view} id={box.id} name={name} />
          {!!node && (
            <Section title="Found in">
              <Proof root={root} list={node.evidence} />
            </Section>
          )}
          {!!node?.env?.length && (
            <Section title="Settings it reads">
              <p className="font-mono text-xs break-all text-muted-foreground">
                {node.env.join(", ")}
              </p>
            </Section>
          )}
        </>
      )}
      {line && (
        <>
          <div>
            <p className="text-xs text-muted-foreground">Connection</p>
            <h2 className="mt-0.5 text-base font-semibold break-words">
              {name(line.from)} → {name(line.to)}
            </h2>
            {line.mark && (
              <p className="mt-2 rounded-md bg-lavender px-3 py-2">
                {MARK[line.mark]}
              </p>
            )}
            {line.unknown && (
              <p className="mt-2 text-muted-foreground">
                Not certain: the code connects to an app of this kind, but the
                address is in your settings, which are never read.
              </p>
            )}
          </div>
          {line.names.length > 0 && (
            <Section title={`Uses (${line.names.length})`}>
              <p className="font-mono text-xs break-words text-muted-foreground">
                {line.names.join(", ")}
              </p>
            </Section>
          )}
          <Section title="Found in">
            <Proof root={root} list={line.evidence} />
          </Section>
        </>
      )}
      {!box && !line && many.length > 1 && (
        <>
          <h2 className="text-base font-semibold">{many.length} selected</h2>
          <p className="text-muted-foreground">{many.map(name).join(", ")}</p>
          <div>
            <Button size="sm" onClick={() => onGroup(many)}>
              Group
            </Button>
          </div>
        </>
      )}
    </aside>
  )
}

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section>
      <h3 className="mb-1.5 text-xs text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

function Connections({
  view,
  id,
  name,
}: {
  view: View
  id: string
  name: (id: string) => string
}) {
  const out = view.lines.filter((l) => l.from === id)
  const into = view.lines.filter((l) => l.to === id)
  if (!out.length && !into.length) return null
  return (
    <Section title="Connections">
      <ul className="space-y-1">
        {out.map((l) => (
          <li key={l.id}>
            → {name(l.to)}
            {l.unknown && " ?"}
          </li>
        ))}
        {into.map((l) => (
          <li key={l.id}>
            ← {name(l.from)}
            {l.unknown && " ?"}
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** File and line, each opening in VS Code. */
export function Proof({
  root,
  list,
  max = 8,
}: {
  root: string
  list: Evidence[]
  max?: number
}) {
  const [all, setAll] = React.useState(false)
  const unique = [
    ...new Map(list.map((e) => [`${e.file}:${e.line}`, e])).entries(),
  ]
  return (
    <>
      <ul className="space-y-1">
        {(all ? unique : unique.slice(0, max)).map(([key, e]) => (
          <li key={key}>
            <a
              href={`vscode://file/${encodeURI(`${root}/${e.file}`)}:${e.line}`}
              title="Open in VS Code"
              className="font-mono text-xs break-all underline-offset-2 hover:underline"
            >
              {key}
            </a>
          </li>
        ))}
      </ul>
      {!all && unique.length > max && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-1 -ml-3"
          onClick={() => setAll(true)}
        >
          Show {unique.length - max} more
        </Button>
      )}
    </>
  )
}
