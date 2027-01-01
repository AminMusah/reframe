import type { ArchMap } from "./types"

/** A label the author put on the map. It never touches the code. */
export type Corrections = {
  /** id → the new name, and what the scanner called it at the time. */
  renamed: Record<string, { name: string; was: string }>
  hidden: Record<string, { was: string }>
  groups: { id: string; name: string; members: string[] }[]
}

export const NO_CORRECTIONS: Corrections = {
  renamed: {},
  hidden: {},
  groups: [],
}

/** view id → box id → top-left corner */
export type Positions = Record<string, Record<string, [number, number]>>

/** What the local program remembers between runs, outside the project. */
export type Saved = {
  seen: ArchMap | null
  corrections: Corrections
  positions: Positions
}

export type Snapshot = {
  project: { name: string; root: string }
  map: ArchMap
  /** When the scan finished, and how long it took. */
  at: number
  took: number
  /** Why the last scan gave no map; the one here is then older. */
  failed: string | null
  saved: Saved
}

export type Change =
  | { type: "positions"; view: string; boxes: Record<string, [number, number]> }
  | { type: "corrections"; corrections: Corrections }
  /** Everything up to this scan has been looked at. */
  | { type: "seen"; at: number }

export const DEFAULT_PORT = 4848
