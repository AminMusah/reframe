import { clearAllMirrors, clearMirror } from "./scene-store"

/**
 * One owner of unsaved work per drawing, also while a drawing that was just
 * left is still uploading: coming back finds the same owner, so two uploads of
 * one drawing never overtake each other.
 */
const owners = new Map<string, { discard: () => void }>()

/** Where the work went that was done in a drawing changed elsewhere meanwhile. */
export type Rescued = { id: string; name: string }
const rescues = new Map<string, Rescued>()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())

export const openDrawings = {
  get<Owner extends { discard: () => void }>(
    id: string,
    create: () => Owner
  ): Owner {
    // Only useAutosave puts owners here, all of one type.
    return (owners.get(id) as Owner | undefined) ?? create()
  },
  keep(id: string, owner: { discard: () => void }) {
    owners.set(id, owner)
  },
  release(id: string) {
    owners.delete(id)
  },
  /**
   * That work has a drawing of its own now, and its owner goes with it: whoever
   * opens the first drawing again gets the newer one.
   */
  rescued(from: string, to: Rescued) {
    const owner = owners.get(from)
    if (owner) owners.set(to.id, owner)
    owners.delete(from)
    rescues.set(from, to)
    tell()
  },
  rescuedFrom: (id: string) => rescues.get(id) ?? null,
  forgetRescued(id: string) {
    rescues.delete(id)
    tell()
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
}

/** After a drawing is deleted on the server: forget its unsaved work everywhere. */
export function discardDrawing(id: string) {
  owners.get(id)?.discard()
  owners.delete(id)
  clearMirror(id)
}

/** After the account is deleted: the same for every drawing. */
export function discardAllDrawings() {
  owners.forEach((owner) => owner.discard())
  owners.clear()
  clearAllMirrors()
}
