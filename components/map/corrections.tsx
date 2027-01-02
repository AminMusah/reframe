"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { Corrections } from "@/packages/codemap/src/protocol"
import type { MapNode } from "@/packages/codemap/src/types"

/** These change how the map reads. None of them touches the code. */
export function RenameDialog({
  name: initial,
  was,
  onSave,
  onClose,
}: {
  name: string
  was: string
  onSave: (name: string) => void
  onClose: () => void
}) {
  return (
    <NameDialog
      title="Rename on the map"
      description={`Only the label changes, not your code. The code calls it “${was}”.`}
      initial={initial}
      action="Rename"
      onSave={onSave}
      onClose={onClose}
    />
  )
}

export function GroupDialog({
  count,
  onSave,
  onClose,
}: {
  count: number
  onSave: (name: string) => void
  onClose: () => void
}) {
  return (
    <NameDialog
      title={`Group ${count} boxes`}
      description="They are shown as one box that you can open. Your code stays as it is."
      initial=""
      action="Group"
      onSave={onSave}
      onClose={onClose}
    />
  )
}

function NameDialog({
  title,
  description,
  initial,
  action,
  onSave,
  onClose,
}: {
  title: string
  description: string
  initial: string
  action: string
  onSave: (name: string) => void
  onClose: () => void
}) {
  const [name, setName] = React.useState(initial)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            onSave(name.trim())
            onClose()
          }}
        >
          <Input
            autoFocus
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            aria-label="Name"
          />
          <Button type="submit" disabled={!name.trim()}>
            {action}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function CorrectionsDialog({
  corrections: c,
  nodes,
  onChange,
  onClose,
}: {
  corrections: Corrections
  nodes: MapNode[]
  onChange: (c: Corrections) => void
  onClose: () => void
}) {
  const now = (id: string) => nodes.find((n) => n.id === id)?.name
  const without = <T,>(o: Record<string, T>, id: string) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => k !== id))
  const rows: { key: string; text: string; undo: () => void }[] = [
    ...Object.entries(c.renamed).map(([id, r]) => ({
      key: `r${id}`,
      text: `“${now(id) ?? r.was}” is shown as “${r.name}”`,
      undo: () => onChange({ ...c, renamed: without(c.renamed, id) }),
    })),
    ...Object.entries(c.hidden).map(([id, h]) => ({
      key: `h${id}`,
      text: `“${h.was}” is hidden`,
      undo: () => onChange({ ...c, hidden: without(c.hidden, id) }),
    })),
    ...c.groups.map((g) => ({
      key: g.id,
      text: `“${g.name}” groups ${g.members.map((m) => now(m) ?? m).join(", ")}`,
      undo: () =>
        onChange({ ...c, groups: c.groups.filter((x) => x.id !== g.id) }),
    })),
  ]
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Your corrections</DialogTitle>
          <DialogDescription>
            Labels you changed on the map. Your code was not touched.
          </DialogDescription>
        </DialogHeader>
        {rows.length ? (
          <ul className="max-h-80 space-y-2 overflow-y-auto">
            {rows.map((r) => (
              <li key={r.key} className="flex items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 break-words">{r.text}</span>
                <Button size="sm" variant="secondary" onClick={r.undo}>
                  Undo
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">None left.</p>
        )}
      </DialogContent>
    </Dialog>
  )
}
