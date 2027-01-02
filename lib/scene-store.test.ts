import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { loadSaved } from "@/components/canvas/load-scene"

import { fakeBrowser } from "./browser.fake"
import { COMES_BACK_MS } from "./page"

/** What the tabs of one browser keep of a drawing, and who looks after it. */

const DRAWN = { drawn: true, decided: [] }
let browser: ReturnType<typeof fakeBrowser>
const use = (one: ReturnType<typeof fakeBrowser>) => {
  browser = one
  vi.stubGlobal("localStorage", one.storage)
}
beforeEach(() => {
  vi.useFakeTimers()
  use(fakeBrowser())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
type Tab = ReturnType<typeof browser.open>
const keep = (tab: Tab, json: string) =>
  tab.writing(() => tab.store.keep("d", json, ["f"], DRAWN))
const take = async (tab: Tab) => {
  const taken = tab.store.takeLeft("d")
  await pass(2000)
  return (await taken)?.json ?? null
}
const never = new AbortController().signal

// 60d3a37: a second tab, opened right after an edit, saved the same work too.
test("unsaved work belongs to its tab while that lives, and then to one other", async () => {
  const [first, second, third] = [1, 2, 3].map(() => browser.open())
  keep(first, "mine")
  expect(await take(second)).toBeNull()
  first.die()
  const both = [second.store.takeLeft("d"), third.store.takeLeft("d")]
  await pass(2000)
  const taken = (await Promise.all(both)).filter(Boolean)
  expect(taken).toMatchObject([{ json: "mine", basedOn: ["f"], drawn: true }])
})

test("a drawing that is opened twice in a row finds it both times", async () => {
  const [one, two] = [browser.open(), browser.open()]
  keep(one, "one")
  keep(two, "two")
  one.die()
  two.die()
  const tab = browser.open(one.session)
  const both = [tab.store.takeLeft("d"), tab.store.takeLeft("d")]
  await pass(2000)
  expect(await Promise.all(both)).toMatchObject([
    { json: "one" },
    { json: "one" },
  ])
  expect(await take(browser.open())).toBe("two")
})

test("each tab keeps its own, and none writes over another's", async () => {
  const [one, two] = [browser.open(), browser.open()]
  keep(one, "one")
  keep(two, "two")
  one.store.confirm("d", "one", "file")
  expect(await take(two)).toBe("two")
  two.die()
  expect(await take(browser.open())).toBe("two")
})

test("without Web Locks work is rather saved twice than left behind", async () => {
  use(fakeBrowser({ hasLocks: false }))
  keep(browser.open(), "mine")
  expect(await take(browser.open())).toBe("mine")
})

test("unsaved work from before copies had a tab is found", async () => {
  const old = { json: "old", dirty: true, savedAt: 1 }
  browser.storage.setItem("reframe:scene:d", JSON.stringify(old))
  const tab = browser.open()
  expect(tab.store.saved("d")).toBeNull()
  expect(await take(tab)).toBe("old")
  expect(await take(browser.open())).toBeNull()
})

test("taking work over needs no more room than it had", async () => {
  const first = browser.open()
  keep(first, "mine")
  first.die()
  browser.state.limit = browser.used()
  const second = browser.open()
  expect(await take(second)).toBe("mine")
  second.die()
  expect(await take(browser.open())).toBe("mine")
})

test("a tab that is open saves what a closed one left, after giving it time to come back", async () => {
  const [open, closed] = [browser.open(), browser.open()]
  const saved: string[] = []
  const save = async (copy: { json: string }, of: string) => {
    saved.push(copy.json)
    open.store.copiesOf(of).confirm("d", copy.json, "file")
  }
  open.store.watchOthers("d", save, never)
  keep(closed, "mine")
  await pass(COMES_BACK_MS * 2)
  expect(saved).toEqual([])
  closed.die()
  await pass(COMES_BACK_MS - 100)
  expect(saved).toEqual([])
  await pass(1000)
  expect(saved).toEqual(["mine"])
  expect(await take(browser.open())).toBeNull()
})

test("a tab that reloads has its work back before the others look at it", async () => {
  const [open, reloads] = [browser.open(), browser.open()]
  const save = vi.fn(async () => {})
  open.store.watchOthers("d", save, never)
  keep(reloads, "mine")
  reloads.die()
  expect(await take(browser.open())).toBe("mine")
  await pass(COMES_BACK_MS * 2)
  expect(save).not.toHaveBeenCalled()
})

test("the tab that was answered on makes the change; another only once it is gone", async () => {
  const [here, other] = [browser.open(), browser.open()]
  const request = here.store.asking("d")
  expect(await here.store.askedHere("d", request, never)).toBe(true)
  const answer = vi.fn()
  void other.store.askedHere("d", request, never).then(answer)
  await pass(60_000)
  expect(answer).not.toHaveBeenCalled()
  here.die()
  await pass(COMES_BACK_MS + 2000)
  expect(answer).toHaveBeenCalledWith(true)
})

test("after a reload the same tab makes the change, and no other", async () => {
  const [here, other] = [browser.open(), browser.open()]
  const request = here.store.asking("d")
  const answers: [string, boolean][] = []
  const ask = (name: string, tab: Tab) =>
    tab.store
      .askedHere("d", request, never)
      .then((mine) => answers.push([name, mine]))
  void ask("other", other)
  await pass(1000)
  here.die()
  void ask("just opened", browser.open())
  void ask("here again", browser.open(here.session))
  await pass(60_000)
  expect(answers).toEqual([["here again", true]])
})

// 1295f91: a request went by how many turns it made, and after going back
// another one made as many. So two pages made the change.
test("a page does not take another request for its own", async () => {
  const [one, two] = [browser.open(), browser.open()]
  const first = one.store.asking("d")
  const second = two.store.asking("d")
  expect(second).not.toBe(first)
  one.store.asking("d")
  expect(await one.store.askedHere("d", first, never)).toBe(false)
  expect(await one.store.askedHere("d", second, never)).toBe(false)
  one.store.asking("d", second)
  expect(await one.store.askedHere("d", second, never)).toBe(true)
  const reloaded = browser.open(one.session)
  one.die()
  const again = reloaded.store.askedHere("d", second, never)
  await pass(2000)
  expect(await again).toBe(true)
})

test("a page that follows does not take another tab's unsaved work", async () => {
  const [one, two] = [browser.open(), browser.open()]
  keep(one, '{"elements":["a","mine"]}')
  const text = async () => '{"elements":["a","shop"]}'
  vi.stubGlobal("fetch", async () => ({ ok: true, text }))
  const project = { sceneFileId: "new", sceneUrl: "x" }
  const loaded = await loadSaved("d", project, two.store)
  expect(loaded?.basedOn).toEqual(["new"])
  expect(loaded?.data?.elements).toEqual(["a", "shop"])
})
