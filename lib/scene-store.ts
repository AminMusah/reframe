import { createPage, type Page } from "./page"

/**
 * The files on the server whose work is in a drawing; null is the empty one it
 * starts as. Every save makes a new file, so another id is another version, also
 * when only a colour differs. More than one while it is not known whether a
 * save arrived.
 */
export type BasedOn = (string | null)[]

/** A change by the interviewer was made in the drawing, or undone again. */
export type Decision = {
  interview: string
  /** The `turnId` of the turn that asked for it (lib/interviewer-change.ts). */
  turn: string
  made: boolean
  /** The interview went on from it, so it will not be made again. */
  wentOn?: boolean
}

/** What is in a drawing that the server does not have yet. */
export type Work = {
  /** By a person's hand. */
  drawn: boolean
  decided: readonly Decision[]
}

/** A drawing in localStorage, written and read as one. */
export type SceneCopy = {
  json: string
  /**
   * Another drawing's note would let a save replace work it does not have.
   * Copies from before this existed have none.
   */
  basedOn?: BasedOn
  /** The server does not have it yet. */
  dirty: boolean
  savedAt: number
} & Partial<Work>

const SCENES = "reframe:scene:"
const ASKED = "reframe:asked:"

/** Nobody is the page of what was kept before copies had one. */
const NOBODY = ""

/** The interviewer was asked for a turn on this page. */
type Asked = { request: string; page: string }

/**
 * What this browser keeps of a drawing:
 *
 * - For each page with unsaved work, a copy of that work. It belongs to that
 *   page; another page may only take it once that page is gone (lib/page.ts).
 * - The version the server has, so that opening it is instant. Pages from
 *   before copies had a page kept unsaved work here too.
 * - The page that the interviewer was last answered on. That one makes the
 *   change that the interviewer asks for next, and after a reload the page
 *   that came in its place.
 */
export function createSceneStore(
  page: Page,
  onOthers: (look: () => void, signal: AbortSignal) => void = onStorage
) {
  const key = (id: string, of = page.id) =>
    of === NOBODY ? SCENES + id : `${SCENES}${id}:${of}`
  const asks = new Map<string, string>()
  let requests = 0

  /** The other pages that left unsaved work in this drawing, or still have it. */
  const others = (id: string) => {
    const start = `${SCENES}${id}:`
    return keys()
      .filter((k) => k.startsWith(start) && k !== key(id))
      .map((k) => k.slice(start.length))
  }

  /** The copy of one page, by default this one. */
  const copiesOf = (of = page.id) => ({
    /** False when this browser has no room, or keeps nothing. */
    keep: (id: string, json: string, basedOn: BasedOn, work: Work): boolean => {
      // Older than this, and there may not be room for both.
      if (!read(key(id, NOBODY))?.dirty) drop(key(id, NOBODY))
      const copy = { json, basedOn, ...work, dirty: true, savedAt: Date.now() }
      return write(key(id, of), copy)
    },
    /** Work of `json` may be on the server as one of these files from now on. */
    note: (id: string, json: string, basedOn: BasedOn) => {
      const copy = read(key(id, of))
      if (copy?.json === json) write(key(id, of), { ...copy, basedOn })
    },
    /** The server has `json`. Anything written since then is newer and stays. */
    confirm: (id: string, json: string, savedAs: string) => {
      if (read(key(id, of))?.json !== json) return
      drop(key(id, of))
      if (read(key(id, NOBODY))?.dirty) return
      const saved = { json, basedOn: [savedAs], dirty: false }
      write(key(id, NOBODY), { ...saved, savedAt: Date.now() })
    },
    clear: (id: string) => drop(key(id, of)),
  })

  /** Runs `then` with the unsaved copy of a page that is gone. */
  const withLeft = <T>(
    id: string,
    of: string,
    then: (copy: SceneCopy) => T | Promise<T>
  ) => {
    const look = async () => {
      const copy = read(key(id, of))
      return copy?.dirty ? await then(copy) : null
    }
    // When nobody can tell, work is rather saved twice than left behind.
    return page.canTell || of === NOBODY
      ? page.ifGone(of, look)
      : look().then((result) => ({ result }))
  }

  return {
    copiesOf,
    ...copiesOf(),

    /** The version that the server had, when it was last seen here. */
    saved: (id: string): SceneCopy | null => {
      const copy = read(key(id, NOBODY))
      return copy && !copy.dirty ? copy : null
    },

    /** Unsaved work in this drawing that no other page looks after: now ours. */
    takeLeft: async (id: string): Promise<SceneCopy | null> => {
      const own = read(key(id))
      if (own) return own
      const left = others(id).sort(
        (a, b) => savedAt(key(id, b)) - savedAt(key(id, a))
      )
      for (const of of [...left, NOBODY]) {
        // The tab it was left in may be coming back too, and that one goes first.
        if (of !== NOBODY && of !== page.before && page.canTell) {
          if (!(await page.ifGone(of, () => true))) continue
          await new Promise((r) => setTimeout(r, GIVE_WAY_MS))
        }
        const taken = await withLeft(id, of, (copy) => {
          // Opened twice in a row, and the first one took something.
          if (read(key(id))) return null
          drop(key(id, of))
          // Only if another page took the room that this just made.
          if (!write(key(id), copy)) write(key(id, of), copy)
          return copy
        })
        if (taken?.result) return taken.result
      }
      return read(key(id))
    },

    /**
     * While this page has the drawing open: `save` is given the unsaved work of
     * every other page once that is gone, and has it for itself until it ends.
     */
    watchOthers: (
      id: string,
      save: (copy: SceneCopy, of: string) => Promise<void>,
      signal: AbortSignal
    ) => {
      if (!page.canTell) return
      const watched = new Set<string>()
      const watch = async (of: string) => {
        await page.untilGone(of, signal)
        if (!signal.aborted) await withLeft(id, of, (copy) => save(copy, of))
        watched.delete(of)
      }
      const look = () => {
        for (const of of others(id))
          if (!watched.has(of)) {
            watched.add(of)
            void watch(of)
          }
      }
      look()
      onOthers(look, signal)
    },

    /**
     * The next turn is asked for here. Gives the request a name that no other
     * one has; with one, this page takes that request over.
     */
    asking: (id: string, request = `${page.id}-${++requests}`): string => {
      asks.set(id, request)
      write(ASKED + id, { request, page: page.id })
      return request
    },

    /**
     * Was this request made here, or on a page that is gone now? Waits for that
     * one to go. At most one page gets true, and what a reload made of the page
     * that was asked does before any other.
     */
    askedHere: async (
      id: string,
      request: string,
      signal: AbortSignal
    ): Promise<boolean> => {
      if (asks.get(id) === request) return true
      while (!signal.aborted) {
        const asked = read<Asked>(ASKED + id)
        if (asked?.request !== request) return false
        if (asked.page !== page.before) {
          await page.untilGone(asked.page, signal)
          if (signal.aborted) break
        }
        const taken = await page.ifGone(asked.page, () => {
          // What a page left unsaved may have the change, and comes first.
          if (read<Asked>(ASKED + id)?.page !== asked.page || others(id).length)
            return false
          asks.set(id, request)
          write(ASKED + id, { ...asked, page: page.id })
          return true
        })
        if (taken?.result) return !signal.aborted
        await new Promise((r) => setTimeout(r, GONE_ON_MS))
      }
      return false
    },
  }
}
export type SceneStore = ReturnType<typeof createSceneStore>
const GONE_ON_MS = 500
const GIVE_WAY_MS = 300

let here: SceneStore | null = null
/** That of this page. Made when it is first needed: a server has no pages. */
export const sceneStore = () => (here ??= createSceneStore(createPage()))

/** Every copy of a drawing that was deleted. */
export function forgetDrawing(id: string): void {
  drop(ASKED + id)
  for (const k of keys())
    if (k === SCENES + id || k.startsWith(`${SCENES}${id}:`)) drop(k)
}

/** The same for all of them, after the account is deleted. */
export function forgetAllDrawings(): void {
  for (const k of keys())
    if (k.startsWith(SCENES) || k.startsWith(ASKED)) drop(k)
}

/* Storage may be full or switched off; then this browser keeps nothing. */

function keys(): string[] {
  try {
    return Object.keys(localStorage)
  } catch {
    return []
  }
}

function read<T = SceneCopy>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

const savedAt = (key: string) => read(key)?.savedAt ?? 0

function write(key: string, value: SceneCopy | Asked): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function drop(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {}
}

/** Another page of this browser wrote something. */
function onStorage(look: () => void, signal: AbortSignal) {
  window.addEventListener("storage", look, { signal })
}
