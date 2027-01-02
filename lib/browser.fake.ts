import { createPage } from "./page"
import { createSceneStore } from "./scene-store"

type Held = { name: string; by: object; then: () => unknown }

/** Storage as a browser has it: what is kept are its own keys. */
export function fakeStorage(onWrite: () => void = () => {}) {
  // Full: nothing fits. With a limit: nothing that takes more than that.
  const state = { full: false, limit: Infinity }
  const used = () => Object.entries(storage).flat().join("").length
  const storage = Object.create({
    getItem: (k: string) => storage[k] ?? null,
    removeItem: (k: string) => void delete storage[k],
    setItem: (k: string, v: string) => {
      const more = (k + v).length - (k in storage ? k + storage[k] : "").length
      if (state.full || used() + more > state.limit) throw new Error("quota")
      storage[k] = v
      onWrite()
    },
  }) as Record<string, string>
  return { storage: storage as unknown as Storage, state, used }
}

/** One browser: storage, and locks that a page loses when it dies. */
export function fakeBrowser({ hasLocks = true } = {}) {
  const queue: Held[] = []
  const listeners = new Map<object, () => void>()
  let writer: object | null = null
  const { storage, state, used } = fakeStorage(() =>
    listeners.forEach((look, by) => by !== writer && look())
  )
  const isFirst = (one: Held) => queue.find((h) => h.name === one.name) === one
  const letGo = (gone: (held: Held) => boolean) => {
    const waited = queue.filter((h) => !isFirst(h))
    for (const held of queue.filter(gone)) queue.splice(queue.indexOf(held), 1)
    for (const held of waited)
      if (queue.includes(held) && isFirst(held)) held.then()
  }

  return {
    storage,
    state,
    used,
    /**
     * A tab. `die` is a close, a reload or a crash: it does nothing more.
     * A reload opens another one with the same `session`. What others make
     * happen in it runs through `as`.
     */
    open: (
      session = fakeStorage().storage,
      as: (then: () => void) => void = (then) => then()
    ) => {
      const by = {}
      const locks = {
        request: <T>(
          name: string,
          { signal }: { signal?: AbortSignal },
          work: () => T | Promise<T>
        ) =>
          new Promise<T>((done, fail) => {
            const held: Held = {
              name,
              by,
              then: () =>
                as(
                  () =>
                    void (async () => work())()
                      .then(done, fail)
                      .finally(() => letGo((h) => h === held))
                ),
            }
            queue.push(held)
            if (isFirst(held)) return held.then()
            signal?.addEventListener("abort", () => {
              if (!queue.includes(held) || isFirst(held)) return
              letGo((h) => h === held)
              fail(new Error("aborted"))
            })
          }),
      }
      const page = createPage(hasLocks ? locks : null, () => session)
      const store = createSceneStore(page, (look, signal) => {
        listeners.set(by, () => as(look))
        signal.addEventListener("abort", () => listeners.delete(by))
      })
      return {
        page,
        session,
        store,
        /** Its own writes are no news to it. */
        writing: <T>(then: () => T): T => {
          writer = by
          try {
            return then()
          } finally {
            writer = null
          }
        },
        die: () => {
          listeners.delete(by)
          letGo((h) => h.by === by)
        },
      }
    },
  }
}
