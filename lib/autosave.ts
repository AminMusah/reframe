import type { BasedOn } from "./scene-store"

/**
 * The one owner of a drawing's unsaved work: what is newest, what has been
 * saved, every timer, the copy in this browser and the upload. React only
 * subscribes (hooks/use-autosave.ts), so no re-render or effect can cancel,
 * repeat or reorder a save.
 */
export type SaveStatus =
  | "idle"
  | "dirty"
  | "saving"
  | "saved"
  | "error"
  /** As an error, but one that a person can solve: a drawing has to go first. */
  | "no-room"

class NoRoom extends Error {}

/** Wait this long after the last edit before saving… */
export const IDLE_MS = 1500
/** …but never longer than this after the first unsaved edit. */
export const MAX_WAIT_MS = 10_000

export type AutosaveState<Scene> = {
  status: SaveStatus
  scene: Scene | null
  /** Hash of the newest drawing, compared with the interview's pinned hash. */
  sceneHash: string | null
  /**
   * The drawing this work is saved in. Another one than was opened once that
   * had changed elsewhere, and the server gave this work its own; until the
   * newer drawing is loaded in its place.
   */
  savedIn: string
}

export type AutosaveDeps<Snapshot, Scene> = {
  /**
   * The drawing that is opened. Its copy in this browser and its saves go by
   * this id as long as the owner lives, so no two owners share a copy. Where
   * the work belongs the server knows, from what it is based on.
   */
  id: string
  /** Changes with every edit, and only then. */
  version: (snapshot: Snapshot) => number
  toJson: (snapshot: Snapshot) => string
  toScene: (snapshot: Snapshot) => Scene
  hash: (scene: Scene) => Promise<string>
  /** Stores a file that no drawing has yet, and gives its id. */
  upload: (json: string) => Promise<string>
  /**
   * Asks the server to make that file the drawing's current one. Gives the
   * drawing that has it now, or null when there is no room for another one.
   */
  commit: (
    save: { file: string; basedOn: BasedOn; sceneHash: string },
    snapshot: Snapshot
  ) => Promise<{ id: string; name: string } | null>
  mirror: {
    /**
     * Keep a copy in this browser that the server does not have yet. False
     * when it could not: storage may be full or switched off.
     */
    keep: (id: string, json: string, basedOn: BasedOn) => boolean
    /** This copy may have arrived as one of these files. */
    note: (id: string, json: string, basedOn: BasedOn) => void
    /** The server has exactly this copy; a newer one stays unsaved. */
    confirm: (id: string, json: string, savedAs: string) => void
    clear: (id: string) => void
  }
  /** The server has no such drawing (any more), so trying again is no use. */
  isGone?: (err: unknown) => boolean
  /** This work has a drawing of its own now; the one it was in has newer work. */
  onRescued?: (from: string, to: { id: string; name: string }) => void
  /** Nothing is left to do for a drawing that is no longer open. */
  onSettled?: (id: string) => void
}

export type Autosave<Snapshot, Scene> = ReturnType<
  typeof createAutosave<Snapshot, Scene>
>

export function createAutosave<Snapshot, Scene>(
  deps: AutosaveDeps<Snapshot, Scene>
) {
  let state: AutosaveState<Scene> = {
    status: "idle",
    scene: null,
    sceneHash: null,
    savedIn: deps.id,
  }
  const listeners = new Set<() => void>()
  let latest: Snapshot | null = null
  let seenVersion: number | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  let uploading = false
  let open = false
  let discarded = false
  /** The copy in this browser, when it could be written. */
  let kept: string | null = null
  /** The files whose work is in `latest`. */
  let basedOn: BasedOn = [null]

  const set = (change: Partial<AutosaveState<Scene>>) => {
    state = { ...state, ...change }
    listeners.forEach((listener) => listener())
  }
  const unsaved = () =>
    latest !== null && state.status !== "idle" && state.status !== "saved"

  const keep = (json: string) => {
    kept = deps.mirror.keep(deps.id, json, basedOn) ? json : null
  }

  const stopTimers = () => {
    if (idleTimer) clearTimeout(idleTimer)
    if (maxTimer) clearTimeout(maxTimer)
    idleTimer = maxTimer = null
  }
  const saveIn = (ms: number) => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => void save(), ms)
  }
  const schedule = () => {
    set({ status: "dirty" })
    saveIn(IDLE_MS)
    maxTimer ??= setTimeout(() => void save(), MAX_WAIT_MS)
  }

  /** Hashing takes a moment: an older drawing's hash never replaces a newer one's. */
  const describe = async (snapshot: Snapshot) => {
    const scene = deps.toScene(snapshot)
    set({ scene })
    const sceneHash = await deps.hash(scene)
    if (state.scene === scene) set({ sceneHash })
    return sceneHash
  }

  const save = async () => {
    stopTimers()
    // An upload under way looks for newer work itself when it ends.
    // Until then this browser has it.
    if (uploading) return persist()
    if (!latest || discarded) return
    uploading = true
    const snapshot = latest
    const version = deps.version(snapshot)
    set({ status: "saving" })
    try {
      const json = deps.toJson(snapshot)
      keep(json)
      const sceneHash = await describe(snapshot)
      const savedAs = await deps.upload(json)
      // From here on it may arrive without this page hearing of it. What is
      // here then has to know that file as its own.
      const before = basedOn
      basedOn = [...before, savedAs]
      if (kept !== null) deps.mirror.note(deps.id, kept, basedOn)
      const saved = await deps.commit(
        { file: savedAs, basedOn: before, sceneHash },
        snapshot
      )
      if (!saved) {
        basedOn = before
        throw new NoRoom("no room for another drawing")
      }
      basedOn = [savedAs]
      uploading = false
      const newest = latest === null || deps.version(latest) === version
      set({ savedIn: saved.id })
      if (saved.id !== deps.id && !discarded) deps.onRescued?.(deps.id, saved)
      // Without an edit since, what was written here meanwhile is the same work.
      if (!discarded) {
        // Nothing newer fitted here, so what is left is older than the server's.
        if (kept === null) deps.mirror.clear(deps.id)
        else deps.mirror.confirm(deps.id, newest ? kept : json, savedAs)
      }
      if (newest) {
        stopTimers()
        set({ status: "saved" })
      } else {
        // Edits that arrived meanwhile get a save of their own.
        set({ status: "dirty" })
        if (open) saveIn(IDLE_MS)
        else return void save()
      }
    } catch (err) {
      uploading = false
      set({ status: err instanceof NoRoom ? "no-room" : "error" })
      // Expected now and then (network blip, backend hiccup). Try again: now,
      // or when it is next opened if this browser has a copy until then.
      if (deps.isGone?.(err)) {
        if (!open) return deps.onSettled?.(deps.id)
      } else if ((open || kept === null) && !discarded) {
        console.warn("autosave failed, retrying", err)
        saveIn(MAX_WAIT_MS)
      }
    }
    // Work that is nowhere but here is not let go of.
    if (!open && (!unsaved() || kept !== null)) deps.onSettled?.(deps.id)
  }

  /** Write unsaved work to this browser now; for when there is no time to upload. */
  const persist = () => {
    if (latest && unsaved() && !discarded) keep(deps.toJson(latest))
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },

    /**
     * What this owner already has, for a drawing that is opened again while its
     * last work is still being saved. The server's copy is older than this.
     */
    held: () =>
      latest && { json: deps.toJson(latest), dirty: unsaved() && !discarded },

    /**
     * The drawing as it was loaded, so the first real edit is not mistaken for
     * the canvas mounting. Work the server does not have yet is uploaded. Also
     * for a newer drawing that takes the place of work saved elsewhere.
     * Without `from` it is what `held` gave, and a save under way may have
     * changed since what that is based on.
     */
    prime: (snapshot: Snapshot, dirty: boolean, from?: BasedOn) => {
      latest = snapshot
      if (from) {
        basedOn = from
        set({ savedIn: deps.id })
      }
      seenVersion = deps.version(snapshot)
      void describe(snapshot)
      if (dirty) schedule()
    },

    /** Call as often as you like: only a new version counts as an edit. */
    edited: (snapshot: Snapshot) => {
      // Not loaded yet: this would replace a drawing that nobody has seen.
      if (seenVersion === null) return
      const version = deps.version(snapshot)
      latest = snapshot
      if (version === seenVersion) return
      seenVersion = version
      schedule()
    },

    persist,

    /** The drawing is on screen. */
    resume: () => {
      open = true
      if (unsaved() && !uploading && !idleTimer) schedule()
    },

    /** The drawing leaves the screen: what is unsaved is saved now, not dropped. */
    close: () => {
      open = false
      stopTimers()
      if (uploading) persist()
      else if (unsaved()) void save()
      else deps.onSettled?.(deps.id)
    },

    /** The drawing was deleted: nothing may bring it back. */
    discard: () => {
      discarded = true
      stopTimers()
      deps.mirror.clear(deps.id)
    },
  }
}
