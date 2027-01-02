import { clearAllMirrors, clearMirror } from "./scene-store"

/**
 * One owner of unsaved work per drawing, also while a drawing that was just
 * left is still uploading: coming back finds the same owner, so two uploads of
 * one drawing never overtake each other.
 */
const owners = new Map<string, { discard: () => void }>()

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
