"use client"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { Gap, MapNode } from "@/packages/codemap/src/types"

import { Proof } from "./details"

/** Helper packages nobody recognised are worth listing, not worth an alarm. */
export const isPressing = (g: Gap) => g.kind !== "unknown-library"

/** What the map may be missing, with the code that says so. */
export function CoverageDialog({
  gaps,
  nodes,
  root,
  onClose,
}: {
  gaps: Gap[]
  nodes: MapNode[]
  root: string
  onClose: () => void
}) {
  const sorted = [
    ...gaps.filter(isPressing),
    ...gaps.filter((g) => !isPressing(g)),
  ]
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>What this map may be missing</DialogTitle>
          <DialogDescription>
            {sorted.length
              ? "Code that is in the project but could not be fully understood."
              : "Every file and package was understood."}
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-[60dvh] space-y-5 overflow-y-auto text-sm">
          {sorted.map((g) => (
            <li key={g.id} className="space-y-1.5">
              <p className="break-words">
                {nodes.some((n) => n.id === g.on) && (
                  <span className="font-medium">
                    {nodes.find((n) => n.id === g.on)!.name}:{" "}
                  </span>
                )}
                {g.says}
              </p>
              <Proof root={root} list={g.evidence} max={3} />
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
