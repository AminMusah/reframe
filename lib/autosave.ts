/**
 * The one owner of a drawing's unsaved work: what is newest, what has been
 * saved, every timer, the copy in this browser and the upload. React only
 * subscribes (hooks/use-autosave.ts), so no re-render or effect can cancel,
 * repeat or reorder a save.
 */
export type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error"

/** Wait this long after the last edit before saving… */
export const IDLE_MS = 1500
/** …but never longer than this after the first unsaved edit. */
export const MAX_WAIT_MS = 10_000

export type AutosaveState<Scene> = {
  status: SaveStatus
  scene: Scene | null
  /** Hash of the newest drawing, compared with the interview's pinned hash. */
  sceneHash: string | null
}

export type AutosaveDeps<Snapshot, Scene> = {
  /** Changes with every edit, and only then. */
  version: (snapshot: Snapshot) => number
  toJson: (snapshot: Snapshot) => string
  toScene: (snapshot: Snapshot) => Scene
  hash: (scene: Scene) => Promise<string>
  upload: (
    saved: { json: string; sceneHash: string },
    snapshot: Snapshot
  ) => Promise<void>
  mirror: {
    /**
     * Keep a copy in this browser that the server does not have yet. False
     * when it could not: storage may be full or switched off.
     */
    keep: (json: string) => boolean
    /** The server has exactly this copy; a newer one stays unsaved. */
    confirm: (json: string, sceneHash: string) => void
    clear: () => void
  }
  /** The server has no such drawing (any more), so trying again is no use. */
  isGone?: (err: unknown) => boolean
  /** Nothing is left to do for a drawing that is no longer open. */
  onSettled?: () => void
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

  const set = (change: Partial<AutosaveState<Scene>>) => {
    state = { ...state, ...change }
    listeners.forEach((listener) => listener())
  }
  const unsaved = () =>
    latest !== null && state.status !== "idle" && state.status !== "saved"

  const keep = (json: string) => {
    kept = deps.mirror.keep(json) ? json : null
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
      await deps.upload({ json, sceneHash }, snapshot)
      uploading = false
      const newest = latest === null || deps.version(latest) === version
      // Without an edit since, what was written here meanwhile is the same work.
      if (!discarded) {
        // Nothing newer fitted here, so what is left is older than the server's.
        if (kept === null) deps.mirror.clear()
        else deps.mirror.confirm(newest ? kept : json, sceneHash)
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
      set({ status: "error" })
      // Expected now and then (network blip, backend hiccup). Try again: now,
      // or when it is next opened if this browser has a copy until then.
      if (deps.isGone?.(err)) {
        if (!open) return deps.onSettled?.()
      } else if ((open || kept === null) && !discarded) {
        console.warn("autosave failed, retrying", err)
        saveIn(MAX_WAIT_MS)
      }
    }
    // Work that is nowhere but here is not let go of.
    if (!open && (!unsaved() || kept !== null)) deps.onSettled?.()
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
     * the canvas mounting. Work the server does not have yet is uploaded.
     */
    prime: (snapshot: Snapshot, dirty: boolean) => {
      latest = snapshot
      seenVersion = deps.version(snapshot)
      void describe(snapshot)
      if (dirty) schedule()
    },

    /** Call as often as you like: only a new version counts as an edit. */
    edited: (snapshot: Snapshot) => {
      const version = deps.version(snapshot)
      latest = snapshot
      if (seenVersion === null) {
        // Never primed: this is where we start from.
        seenVersion = version
        set({ scene: deps.toScene(snapshot) })
        return
      }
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
      else deps.onSettled?.()
    },

    /** The drawing was deleted: nothing may bring it back. */
    discard: () => {
      discarded = true
      stopTimers()
      deps.mirror.clear()
    },
  }
}
