import type { BasedOn, Decision, Work } from "./scene-store"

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
const NO_WORK: Work = { drawn: false, decided: [] }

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
  /**
   * The server has a version of the drawing that was never here, and nothing
   * here is unsaved or half done: that version can be shown now.
   */
  outdated: boolean
  /**
   * The interviewer's change can be made here now: the canvas is loaded, no
   * shape or text is half done, and no newer version is about to take its place.
   */
  ready: boolean
}

/** What is on the screen. `show` gives back what it holds after that. */
export type Canvas<Snapshot> = {
  read: () => Snapshot
  show: (snapshot: Snapshot) => Snapshot
}

export type AutosaveDeps<Snapshot, Scene> = {
  /**
   * The drawing that is opened. Its copy in this browser and its saves go by
   * this id as long as the owner lives, so no two owners share a copy. Where
   * the work belongs the server knows, from what it is based on.
   */
  id: string
  /** Changes with every edit. */
  version: (snapshot: Snapshot) => number
  toJson: (snapshot: Snapshot) => string
  toScene: (snapshot: Snapshot) => Scene
  hash: (scene: Scene) => Promise<string>
  /** Stores a file that no drawing has yet, and gives its id. */
  upload: (json: string) => Promise<string>
  /**
   * Asks the server to make that file the drawing's current one. Gives the
   * drawing that has it now, or null when there is no room for another one.
   * What was decided about the interviewer's changes goes in the same step.
   * `dropped` when that is all there was, and another version came first.
   */
  commit: (
    save: { file: string; basedOn: BasedOn; sceneHash: string } & Work,
    snapshot: Snapshot
  ) => Promise<{ id: string; name: string; dropped?: true } | null>
  mirror: {
    /**
     * Keep a copy in this browser that the server does not have yet. False
     * when it could not: storage may be full or switched off.
     */
    keep: (id: string, json: string, basedOn: BasedOn, work: Work) => boolean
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

/**
 * Saves work that another page left behind: the same as for an open drawing,
 * without a canvas. Ends when it is saved, or when `signal` says that this page
 * leaves the drawing; then what is not saved stays in the browser.
 */
export const saveLeftWork = <Snapshot, Scene>(
  create: (onSettled: () => void) => Autosave<Snapshot, Scene>,
  work: Parameters<Autosave<Snapshot, Scene>["prime"]>,
  signal: AbortSignal
) =>
  new Promise<void>((done) => {
    const owner = create(done)
    owner.subscribe(() => owner.getState().status === "saved" && owner.close())
    signal.addEventListener("abort", owner.close)
    owner.resume()
    owner.prime(...work)
  })

export function createAutosave<Snapshot, Scene>(
  deps: AutosaveDeps<Snapshot, Scene>
) {
  let state: AutosaveState<Scene> = {
    status: "idle",
    scene: null,
    sceneHash: null,
    savedIn: deps.id,
    outdated: false,
    ready: false,
  }
  const listeners = new Set<() => void>()
  let latest: Snapshot | null = null
  let seenVersion: number | null = null
  /** Counts what a person or the interviewer did. */
  let edits = 0
  /**
   * Loaded, and the canvas has not told yet what it made of that: it fills in
   * what is missing, which is no edit.
   */
  let settling = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  let uploading = false
  let open = false
  let canvas: Canvas<Snapshot> | null = null
  let discarded = false
  /** The copy in this browser, when it could be written. */
  let kept: string | null = null
  /** The files whose work is in `latest`. */
  let basedOn: BasedOn = [null]
  /**
   * Every version that was here or was sent from here. One of these on the
   * server is ours or older, however late this page hears of it.
   */
  const seen = new Set<string | null>()
  let current: string | null | undefined
  /** A shape or a text is half done. */
  let busy = false
  /** What `latest` has that the server does not, and what is on its way there. */
  let work = NO_WORK
  let sending = NO_WORK
  /** What the server did not take, while that is still on the canvas. */
  let dropped: Work | null = null
  const allWork = (): Work => ({
    drawn: sending.drawn || work.drawn,
    decided: [...sending.decided, ...work.decided],
  })
  /** What is known here of changes, also once the server has it. */
  let decisions: Decision[] = []

  const unsaved = () =>
    latest !== null && state.status !== "idle" && state.status !== "saved"
  const isBehind = () => current !== undefined && !seen.has(current)
  const isStill = () => latest !== null && !settling && !busy

  const set = (change: Partial<AutosaveState<Scene>> = {}) => {
    state = { ...state, ...change }
    const ready = isStill() && !isBehind()
    const outdated = isStill() && isBehind() && !uploading && !unsaved()
    state = { ...state, ready, outdated }
    listeners.forEach((listener) => listener())
  }
  const hasWorkOf = (files: BasedOn) => {
    basedOn = files
    files.forEach((file) => seen.add(file))
  }

  const keep = (json: string) => {
    kept = deps.mirror.keep(deps.id, json, basedOn, allWork()) ? json : null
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
    const upTo = edits
    sending = work
    work = NO_WORK
    set({ status: "saving" })
    try {
      const json = deps.toJson(snapshot)
      keep(json)
      const sceneHash = await describe(snapshot)
      const savedAs = await deps.upload(json)
      // From here on it may arrive without this page hearing of it. What is
      // here then has to know that file as its own.
      const before = basedOn
      hasWorkOf([...before, savedAs])
      if (kept !== null) deps.mirror.note(deps.id, kept, basedOn)
      const sent = sending
      const saved = await deps.commit(
        { file: savedAs, basedOn: before, sceneHash, ...sent },
        snapshot
      )
      if (!saved) {
        hasWorkOf(before)
        throw new NoRoom("no room for another drawing")
      }
      hasWorkOf([savedAs])
      if (saved.dropped) dropped = sending
      const isNeeded = sending !== sent
      uploading = false
      sending = NO_WORK
      // The interview went on from it while the server was asked.
      if (isNeeded) keepDropped()
      const newest = edits === upTo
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
        persist()
        if (open) saveIn(IDLE_MS)
        else return void save()
      }
    } catch (err) {
      uploading = false
      work = allWork()
      sending = NO_WORK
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

  /** It is unsaved again: the server now keeps it apart. */
  const keepDropped = () => {
    if (!dropped) return
    work = { ...work, decided: [...dropped.decided, ...work.decided] }
    dropped = null
    edits++
  }

  /** What is on the canvas counts as loaded from here on. */
  const begin = (snapshot: Snapshot, from: BasedOn, had: Work) => {
    hasWorkOf(from)
    work = had
    decisions = [...had.decided]
    dropped = null
    latest = snapshot
    seenVersion = deps.version(snapshot)
  }

  const edited = (snapshot: Snapshot) => {
    // Not loaded yet: this would replace a drawing that nobody has seen.
    if (seenVersion === null) return
    const version = deps.version(snapshot)
    const isEdit = version !== seenVersion && !settling
    latest = snapshot
    seenVersion = version
    if (settling) {
      settling = false
      set()
    }
    if (!isEdit) return
    edits++
    work = { ...work, drawn: true }
    schedule()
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
     * The drawing as it was loaded. The first `edited` after it tells what the
     * canvas made of it, and only a change after that is an edit. Work the
     * server does not have yet is uploaded.
     * Without `from` it is what `held` gave, and a save under way may have
     * changed since what that is based on.
     */
    prime: (
      snapshot: Snapshot,
      dirty: boolean,
      from?: BasedOn,
      had: Work = NO_WORK
    ) => {
      if (from) begin(snapshot, from, had)
      latest = snapshot
      seenVersion = deps.version(snapshot)
      settling = true
      set()
      void describe(snapshot)
      if (dirty) schedule()
    },

    /**
     * A newer version took the place of what was on the canvas, all of which is
     * saved. This is how the canvas has it.
     */
    replaced: (snapshot: Snapshot, from: BasedOn) => {
      stopTimers()
      begin(snapshot, from, NO_WORK)
      set({ savedIn: deps.id, status: "idle" })
      void describe(snapshot)
    },

    /** Call as often as you like: only a new version counts as an edit. */
    edited,

    /**
     * The interviewer's change, or its undo: on the canvas at once, like an
     * edit by hand. The decision goes wherever the drawing goes from here on,
     * to this browser and to the server. So each has both or neither. False
     * when the drawing is not on screen any more.
     */
    change: (
      make: (snapshot: Snapshot) => Snapshot,
      decision: Decision
    ): boolean => {
      if (!canvas || seenVersion === null || settling || discarded) return false
      // What a hand did last may not have been told yet.
      edited(canvas.read())
      latest = canvas.show(make(latest!))
      seenVersion = deps.version(latest)
      edits++
      // An undo is by a person, and cannot be made again in another version.
      work = {
        drawn: work.drawn || !decision.made,
        decided: [...work.decided, decision],
      }
      decisions.push(decision)
      void describe(latest)
      set({ status: "dirty" })
      void save()
      return true
    },

    /** Whether that change is in the drawing here, if this page knows. */
    decided: ({ interview, turn }: Omit<Decision, "made">) =>
      decisions.findLast((d) => d.interview === interview && d.turn === turn)
        ?.made,

    /**
     * The interviewer is told of the drawing as it is here and goes on from
     * that. So a change that the server does not have yet will not be made
     * again, and is kept apart should a newer version have come first.
     */
    wentOn: () => {
      const from = ({ drawn, decided }: Work): Work => ({
        drawn,
        decided: decided.map((decision) => ({ ...decision, wentOn: true })),
      })
      work = from(work)
      if (sending.decided.length) sending = from(sending)
      if (dropped) {
        dropped = from(dropped)
        keepDropped()
        schedule()
      }
      persist()
    },

    persist,

    /** The version the server has now, each time this page hears of it. */
    serverHas: (file: string | null) => {
      current = file
      set()
    },

    /** Whether a shape or a text is half done; nothing takes its place then. */
    setBusy: (now: boolean) => {
      if (busy === now) return
      busy = now
      set()
    },

    /** The drawing is on this canvas. */
    resume: (onScreen: Canvas<Snapshot> | null = null) => {
      canvas = onScreen
      open = true
      if (unsaved() && !uploading && !idleTimer) schedule()
    },

    /** The drawing leaves the screen: what is unsaved is saved now, not dropped. */
    close: () => {
      open = false
      canvas = null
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
