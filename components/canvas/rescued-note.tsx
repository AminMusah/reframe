"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import { useNavigation } from "@/hooks/use-navigation"
import { openDrawings } from "@/lib/open-drawings"
import { cn } from "@/lib/utils"

/**
 * One line, with the newer drawing, when the work done here became a drawing of
 * its own. Everything drawn here is saved there by then.
 */
export function RescuedNote({
  from,
  panelShown,
}: {
  from: string
  panelShown: boolean
}) {
  const { openDrawing } = useNavigation()
  const rescued = React.useSyncExternalStore(
    openDrawings.subscribe,
    () => openDrawings.rescuedFrom(from),
    () => null
  )
  if (!rescued) return null
  const forget = () => openDrawings.forgetRescued(from)
  return (
    <div
      className={cn(
        // On a phone Excalidraw closes the panel, and the answer being typed in
        // it, on a press anywhere else but in a `sidebar-trigger`.
        "sidebar-trigger pointer-events-none absolute inset-x-0 bottom-40 z-121 flex justify-center px-4 sm:bottom-12",
        // Beside the panel (z 120) where there is room, and over it on a phone.
        panelShown && "bottom-4 sm:right-[27rem]"
      )}
    >
      <p
        role="status"
        className="pointer-events-auto flex items-center gap-1 rounded-lg bg-background py-1.5 pr-1.5 pl-3 text-sm text-foreground shadow-md"
      >
        <span>
          This drawing was changed somewhere else too. Your version is saved as{" "}
          <button
            type="button"
            className="font-medium underline underline-offset-2"
            onClick={() => {
              forget()
              openDrawing(rescued.id)
            }}
          >
            {rescued.name}
          </button>
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close"
          onClick={forget}
        >
          ×
        </Button>
      </p>
    </div>
  )
}
