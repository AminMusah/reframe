import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { keepLoading, loadScene } from "@/components/canvas/load-scene"

import { createAutosave, IDLE_MS, MAX_WAIT_MS } from "./autosave"
import { fakeBrowser } from "./browser.fake"
import { discardDrawing, openDrawings } from "./open-drawings"
import type { BasedOn, SceneStore } from "./scene-store"

/** The owner of unsaved work together with the real copy in the browser. */

type Drawing = { version: number; grid?: boolean }

let browser: ReturnType<typeof fakeBrowser>
let store: SceneStore
beforeEach(() => {
  vi.useFakeTimers()
  browser = fakeBrowser()
  store = browser.open().store
  vi.stubGlobal("localStorage", browser.storage)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  openDrawings.release("a")
})

const DRAWN = { drawn: true, decided: [] }
const keep = (json: string, basedOn: BasedOn = [null]) =>
  store.keep("a", json, basedOn, DRAWN)
/** What is unsaved here. */
const copy = () =>
  JSON.parse(browser.storage.getItem(`reframe:scene:a:${pageId()}`) ?? "null")
const pageId = () =>
  Object.keys(browser.storage)
    .find((k) => k.startsWith("reframe:scene:a:"))
    ?.split(":")
    .at(-1)

function open(upload: () => Promise<void>, isGone?: (err: unknown) => boolean) {
  const owner = createAutosave<Drawing, Drawing>({
    id: "a",
    version: (d) => d.version,
    toJson: (d) => JSON.stringify({ elements: [d] }),
    toScene: (d) => d,
    hash: async (d) => `hash${d.version}`,
    upload: async () => {
      await upload()
      return "file"
    },
    commit: async () => ({ id: "a", name: "Mine" }),
    isGone,
    mirror: store,
  })
  openDrawings.keep("a", owner)
  owner.resume()
  owner.prime({ version: 1 }, false, [null])
  owner.edited({ version: 1 }) // the canvas has it
  return owner
}

test("only the copy that the server has is called saved", () => {
  keep("new")
  store.confirm("a", "old", "file")
  expect(copy()).toMatchObject({ json: "new", dirty: true })
  expect(store.saved("a")).toBeNull()
  store.confirm("a", "new", "file")
  expect(copy()).toBeNull()
  expect(store.saved("a")).toMatchObject({ json: "new", basedOn: ["file"] })
})

test("a drawing that is opened again has the same owner until it is let go of", () => {
  const owner = open(async () => {})
  const create = vi.fn(() => ({ discard: () => {} }))
  expect(openDrawings.get("a", create)).toBe(owner)
  expect(create).not.toHaveBeenCalled()
  openDrawings.release("a")
  expect(openDrawings.get("a", create)).not.toBe(owner)
})

test("what is written here during an upload, without an edit, is saved too", async () => {
  let done = () => {}
  const owner = open(() => new Promise((r) => (done = r)))
  owner.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  owner.edited({ version: 2, grid: true })
  owner.persist()
  done()
  await vi.advanceTimersByTimeAsync(0)
  expect(copy()).toBeNull()
  expect(store.saved("a")).toMatchObject({ basedOn: ["file"] })
})

test("what the owner holds is loaded before any other copy", async () => {
  keep(JSON.stringify({ elements: ["old"] }))
  const held = { json: JSON.stringify({ elements: ["held"] }), dirty: true }
  const project = { sceneUrl: null }
  const loaded = async (h: typeof held | null) =>
    (await loadScene("a", project, h, store))?.data?.elements
  expect(await loaded(held)).toEqual(["held"])
  expect(await loaded(null)).toEqual(["old"])
})

test("a deleted drawing leaves nothing here", () => {
  open(async () => {})
  keep("x")
  browser.open().store.keep("a", "another tab's", [null], DRAWN)
  store.asking("a")
  discardDrawing("a")
  expect(Object.keys(browser.storage)).toEqual([])
})

test("an edit that was not saved yet does not bring a deleted drawing back", async () => {
  const upload = vi.fn(async () => {})
  const owner = open(upload)
  owner.edited({ version: 2 })
  owner.persist()
  discardDrawing("a")
  owner.persist()
  owner.close()
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS * 2)
  expect(upload).not.toHaveBeenCalled()
  expect(Object.keys(browser.storage)).toEqual([])
})

/** From now on nothing larger than what is here already fits. */
const full = () => void (browser.state.full = true)

test("an older copy does not outlive a save that did not fit here", async () => {
  let online = false
  const owner = open(async () => {
    if (!online) throw new Error("offline")
  })
  vi.spyOn(console, "warn").mockImplementation(() => {})
  owner.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(copy()).toMatchObject({ dirty: true })
  full()
  online = true
  owner.edited({ version: 3 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(owner.getState().status).toBe("saved")
  expect(copy()).toBeNull()
  expect(store.saved("a")).toBeNull()
})

test("a copy that cannot be marked as saved is removed", () => {
  keep("x")
  full()
  store.confirm("a", "x", "file")
  expect(Object.keys(browser.storage)).toEqual([])
})

test("work that is only in memory is tried again after leaving", async () => {
  let online = false
  const upload = vi.fn(async () => {
    if (!online) throw new Error("offline")
  })
  const owner = open(upload)
  vi.spyOn(console, "warn").mockImplementation(() => {})
  full()
  owner.edited({ version: 2 })
  owner.close()
  await vi.advanceTimersByTimeAsync(0)
  expect(owner.getState().status).toBe("error")
  online = true
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(owner.getState().status).toBe("saved")
  expect(upload).toHaveBeenCalledTimes(2)
})

const server = (answer: () => Promise<unknown>) => {
  vi.stubGlobal("fetch", vi.fn(answer))
  const project = { sceneFileId: "new", sceneUrl: "https://x" }
  return loadScene("a", project, null, store)
}

test.each<[string, () => Promise<unknown>]>([
  ["an error", async () => ({ ok: false })],
  ["no connection", async () => Promise.reject(new Error("offline"))],
  ["something else", async () => ({ ok: true, text: async () => "{}" })],
  ["half a file", async () => ({ ok: true, text: async () => '{"elem' })],
])("a drawing that answers with %s is not an empty one", async (_, answer) => {
  expect(await server(answer)).toBeNull()
  // Nor is it the older one that this browser has.
  const old = '{"elements":["old"]}'
  keep(old)
  store.confirm("a", old, "before")
  expect(await server(answer)).toBeNull()
})

test("a copy here that is broken does not hide the server's", async () => {
  keep("{")
  const text = async () => '{"elements":["server"]}'
  const loaded = await server(async () => ({ ok: true, text }))
  expect(loaded?.data?.elements).toEqual(["server"])
})

test("a drawing that is gone from the server is not tried again", async () => {
  const upload = vi.fn(async () => Promise.reject(new Error("gone")))
  const owner = open(upload, () => true)
  full()
  owner.edited({ version: 2 })
  owner.close()
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS * 5)
  expect(upload).toHaveBeenCalledTimes(1)
})

test("edits during an upload that hangs are kept here", async () => {
  const owner = open(() => new Promise(() => {}))
  owner.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  owner.edited({ version: 3 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(copy()?.json).toContain('"version":3')
})

test("loading goes on until it works, and stops when the drawing is left", async () => {
  let answer: string | null = null
  let left = false
  const load = vi.fn(async () => answer)
  const start = () =>
    keepLoading(
      load,
      () => left,
      () => {}
    )
  const first = start()
  await vi.advanceTimersByTimeAsync(7000)
  expect(load).toHaveBeenCalledTimes(3)
  answer = "scene"
  await vi.advanceTimersByTimeAsync(3000)
  expect(await first).toBe("scene")

  answer = null
  const second = start()
  await vi.advanceTimersByTimeAsync(0)
  left = true
  answer = "the work of whoever opened it again"
  await vi.advanceTimersByTimeAsync(3000)
  expect(await second).toBeNull()
  expect(load).toHaveBeenCalledTimes(5)
})

test("nothing is saved for a drawing that has not loaded", async () => {
  const upload = vi.fn(async () => "file")
  const owner = createAutosave<Drawing, Drawing>({
    id: "a",
    version: (d) => d.version,
    toJson: (d) => JSON.stringify({ elements: [d] }),
    toScene: (d) => d,
    hash: async () => "hash",
    upload,
    commit: async () => ({ id: "a", name: "Mine" }),
    mirror: {
      keep: () => true,
      note: () => {},
      confirm: () => {},
      clear: () => {},
    },
  })
  owner.resume()
  owner.edited({ version: 5 })
  owner.edited({ version: 6 })
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  owner.close()
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(upload).not.toHaveBeenCalled()
  expect(owner.held()).toBeNull()
})

test("a copy here is used only for the very file the server has", async () => {
  const drawing = (color: string) => JSON.stringify({ elements: [{ color }] })
  keep(drawing("black"))
  store.confirm("a", drawing("black"), "first")
  const answer = vi.fn(async () => ({
    ok: true,
    text: async () => drawing("red"),
  }))
  vi.stubGlobal("fetch", answer)
  const load = async (sceneFileId?: string) =>
    (await loadScene("a", { sceneFileId, sceneUrl: "https://x" }, null, store))
      ?.data?.elements
  expect(await load("first")).toEqual([{ color: "black" }])
  expect(answer).not.toHaveBeenCalled()
  // Recoloured on another device: the same shapes, another file.
  expect(await load("second")).toEqual([{ color: "red" }])
  // A copy from before files were compared says nothing about which it is.
  const old = { json: drawing("black"), dirty: false, savedAt: 0 }
  localStorage.setItem("reframe:scene:a", JSON.stringify(old))
  expect(await load(undefined)).toEqual([{ color: "red" }])
})

test("a drawing comes with the files that it is based on", async () => {
  const answer = async () => ({ ok: true, text: async () => '{"elements":[]}' })
  expect((await server(answer))?.basedOn).toEqual(["new"])
  const json = '{"elements":["mine"]}'
  keep(json, ["old", "sent"])
  expect((await server(answer))?.basedOn).toEqual(["old", "sent"])
  // Written by a version of the app that did not note it: saved as it was then.
  store.clear("a")
  const unsaved = { json, dirty: true, savedAt: 0 }
  localStorage.setItem("reframe:scene:a", JSON.stringify(unsaved))
  expect((await server(answer))?.basedOn).toEqual(["new"])
})
