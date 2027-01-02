/** As much of the browser's Web Locks as is used here. */
type Locks = {
  request: <T>(
    name: string,
    options: { signal?: AbortSignal },
    then: () => T | Promise<T>
  ) => Promise<T>
}

/** What survives a reload of the tab, and no longer. */
type Session = Pick<Storage, "getItem" | "setItem">

/** A page that reloads is gone for a moment, and looks after its work itself. */
export const COMES_BACK_MS = 5000
/** The browser may take a moment to notice that a page is gone. */
const GONE_MS = 500

const PAGE = "reframe:page"
const lockOf = (page: string) => `reframe:page:${page}`

/**
 * One page (a tab) of this browser, and how it knows whether another one is
 * still there. Every page holds a lock of its own until it is closed, reloaded
 * or crashes; the browser then lets go of it. So what a page left in this
 * browser has one page that looks after it, without clocks or messages.
 *
 * Every browser since 2022 has Web Locks. Without them nobody can tell.
 */
export function createPage(
  locks = (globalThis.navigator?.locks ?? null) as Locks | null,
  session: () => Session = () => sessionStorage
) {
  // Always as long, so that a copy fits where that of another page was.
  const random = Math.random().toString(36).slice(2, 12).padEnd(10, "0")
  const id = Date.now().toString(36) + random
  let before: string | null = null
  try {
    before = session().getItem(PAGE)
    session().setItem(PAGE, id)
  } catch {
    // Switched off: then a reload is as good as any other page.
  }
  locks?.request(lockOf(id), {}, () => new Promise(() => {})).catch(() => {})

  return {
    id,
    /** The page that was in this tab before; a copied tab has one that lives. */
    before,
    canTell: !!locks,

    /**
     * Runs `then` if that page is gone. Of several pages that ask, one runs at
     * a time. Null when the page is there, or nobody can tell.
     */
    ifGone: async <T>(
      page: string,
      then: () => T | Promise<T>
    ): Promise<{ result: T } | null> => {
      if (!locks || page === id) return null
      const waiting = new AbortController()
      const timer = setTimeout(() => waiting.abort(), GONE_MS)
      let started = false
      try {
        const { signal } = waiting
        return await locks.request(lockOf(page), { signal }, async () => {
          started = true
          clearTimeout(timer)
          return { result: await then() }
        })
      } catch (err) {
        if (started) throw err
        return null
      }
    },

    /** Until that page is gone, and had the time to come back after a reload. */
    untilGone: async (page: string, signal: AbortSignal): Promise<void> => {
      if (!locks) return new Promise(() => {})
      try {
        await locks.request(lockOf(page), { signal }, () => {})
      } catch {
        return // Not wanted any more.
      }
      await new Promise((r) => setTimeout(r, COMES_BACK_MS))
    },
  }
}
export type Page = ReturnType<typeof createPage>
