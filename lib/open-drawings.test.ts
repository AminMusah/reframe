import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { keepLoading, loadScene } from "@/components/canvas/load-scene"

import { createAutosave, IDLE_MS, MAX_WAIT_MS } from "./autosave"
import { discardDrawing, openDrawings } from "./open-drawings"
import {
  clearMirror,
  confirmMirror,
  noteMirror,
  readMirror,
  writeMirror,
} from "./scene-store"

/** The owner of unsaved work together with the real copy in the browser. */

type Drawing = { version: number; grid?: boolean }

const store = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  openDrawings.release("a")
})

const dirty = (json: string) => ({
  json,
  dirty: true,
  savedAt: 0,
})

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
    commit: async ({ id }) => ({ id, name: "Mine" }),
    isGone,
    mirror: {
      keep: (id, json, basedOn) => writeMirror(id, { ...dirty(json), basedOn }),
      note: noteMirror,
      confirm: confirmMirror,
      clear: clearMirror,
    },
  })
  openDrawings.keep("a", owner)
  owner.resume()
  owner.prime({ version: 1 }, false)
  return owner
}

test("only the copy that the server has is called saved", () => {
  writeMirror("a", dirty("new"))
  confirmMirror("a", "old", "file")
  expect(readMirror("a")).toMatchObject({ json: "new", dirty: true })
  confirmMirror("a", "new", "file")
  expect(readMirror("a")).toMatchObject({ dirty: false, basedOn: ["file"] })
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
  expect(readMirror("a")).toMatchObject({ dirty: false, basedOn: ["file"] })
})

test("what the owner holds is loaded before any other copy", async () => {
  writeMirror("a", dirty(JSON.stringify({ elements: ["old"] })))
  const held = { json: JSON.stringify({ elements: ["held"] }), dirty: true }
  const project = { sceneUrl: null }
  const loaded = async (h: typeof held | null) =>
    (await loadScene("a", project, h))?.data?.elements
  expect(await loaded(held)).toEqual(["held"])
  expect(await loaded(null)).toEqual(["old"])
})

test("a deleted drawing leaves nothing here", () => {
  open(async () => {})
  writeMirror("a", dirty("x"))
  discardDrawing("a")
  expect(readMirror("a")).toBeNull()
})

/** From now on nothing larger than what is here already fits. */
const full = () =>
  vi.stubGlobal("localStorage", {
    ...localStorage,
    setItem: () => {
      throw new Error("quota")
    },
  })

test("an older copy does not outlive a save that did not fit here", async () => {
  let online = false
  const owner = open(async () => {
    if (!online) throw new Error("offline")
  })
  vi.spyOn(console, "warn").mockImplementation(() => {})
  owner.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(readMirror("a")).toMatchObject({ dirty: true })
  full()
  online = true
  owner.edited({ version: 3 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(owner.getState().status).toBe("saved")
  expect(readMirror("a")).toBeNull()
})

test("a copy that cannot be marked as saved is removed", () => {
  writeMirror("a", dirty("x"))
  full()
  confirmMirror("a", "x", "file")
  expect(readMirror("a")).toBeNull()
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
  return loadScene("a", { sceneFileId: "new", sceneUrl: "https://x" }, null)
}

test.each<[string, () => Promise<unknown>]>([
  ["an error", async () => ({ ok: false })],
  ["no connection", async () => Promise.reject(new Error("offline"))],
  ["something else", async () => ({ ok: true, text: async () => "{}" })],
  ["half a file", async () => ({ ok: true, text: async () => '{"elem' })],
])("a drawing that answers with %s is not an empty one", async (_, answer) => {
  expect(await server(answer)).toBeNull()
  // Nor is it the older one that this browser has.
  writeMirror("a", { ...dirty('{"elements":["old"]}'), dirty: false })
  expect(await server(answer)).toBeNull()
})

test("a copy here that is broken does not hide the server's", async () => {
  writeMirror("a", dirty("{"))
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
  expect(readMirror("a")?.json).toContain('"version":3')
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
    commit: async ({ id }) => ({ id, name: "Mine" }),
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
  const copy = (color: string) => JSON.stringify({ elements: [{ color }] })
  writeMirror("a", {
    ...dirty(copy("black")),
    dirty: false,
    basedOn: ["first"],
  })
  const answer = vi.fn(async () => ({
    ok: true,
    text: async () => copy("red"),
  }))
  vi.stubGlobal("fetch", answer)
  const load = async (sceneFileId?: string) =>
    (await loadScene("a", { sceneFileId, sceneUrl: "https://x" }, null))?.data
      ?.elements
  expect(await load("first")).toEqual([{ color: "black" }])
  expect(answer).not.toHaveBeenCalled()
  // Recoloured on another device: the same shapes, another file.
  expect(await load("second")).toEqual([{ color: "red" }])
  // A copy from before files were compared says nothing about which it is.
  writeMirror("a", { ...dirty(copy("black")), dirty: false })
  expect(await load(undefined)).toEqual([{ color: "red" }])
})

test("a drawing comes with the files that it is based on", async () => {
  const answer = async () => ({ ok: true, text: async () => '{"elements":[]}' })
  expect((await server(answer))?.basedOn).toEqual(["new"])
  const unsaved = dirty('{"elements":["mine"]}')
  writeMirror("a", { ...unsaved, basedOn: ["old", "sent"] })
  expect((await server(answer))?.basedOn).toEqual(["old", "sent"])
  // Written by a version of the app that did not note it: saved as it was then.
  writeMirror("a", unsaved)
  expect((await server(answer))?.basedOn).toEqual(["new"])
})
