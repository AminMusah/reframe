import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { createAutosave, IDLE_MS, MAX_WAIT_MS } from "./autosave"
import type { BasedOn } from "./scene-store"

type Drawing = { version: number }
type Copy = { json: string; dirty: boolean; basedOn: BasedOn }

function setup(
  upload: (json: string) => Promise<void> = async () => {},
  room = true
) {
  const uploads: string[] = []
  const browser: { copy: Copy | null } = { copy: null }
  const server = { hasRoom: true }
  const onSettled = vi.fn()
  const autosave = createAutosave<Drawing, { of: number }>({
    id: "p",
    version: (d) => d.version,
    toJson: (d) => `v${d.version}`,
    toScene: (d) => ({ of: d.version }),
    hash: async (scene) => `hash${scene.of}`,
    upload: async (json) => {
      uploads.push(json)
      await upload(json)
      return `file${uploads.length}`
    },
    commit: async () => (server.hasRoom ? { id: "p", name: "Mine" } : null),
    mirror: {
      keep: (_, json, basedOn) => {
        if (room) browser.copy = { json, dirty: true, basedOn }
        return room
      },
      note: (_, json, basedOn) => {
        if (browser.copy?.json === json) browser.copy.basedOn = basedOn
      },
      confirm: (_, json, savedAs) => {
        if (browser.copy?.json === json)
          browser.copy = { json, dirty: false, basedOn: [savedAs] }
      },
      clear: () => (browser.copy = null),
    },
    onSettled,
  })
  autosave.resume()
  return { autosave, uploads, browser, server, onSettled }
}
const status = (a: ReturnType<typeof setup>["autosave"]) => a.getState().status
/** Loaded, and the canvas has told what it made of that. */
function shown(a: ReturnType<typeof setup>["autosave"], version: number) {
  a.prime({ version }, false, [null])
  a.edited({ version })
}
/** An upload that ends when told to. */
function slow() {
  const waiting: { done: () => void; fail: () => void }[] = []
  return {
    waiting,
    upload: () =>
      new Promise<void>((done, fail) =>
        waiting.push({ done, fail: () => fail(new Error("offline")) })
      ),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// 96e3e45: a single edit was never uploaded, because showing "Unsaved"
// re-ran the effect that owned the timers.
test("one edit is saved, however often the screen redraws", async () => {
  const { autosave, uploads, browser } = setup()
  autosave.subscribe(() => autosave.getState())
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  expect(status(autosave)).toBe("dirty")
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(uploads).toEqual(["v2"])
  expect(status(autosave)).toBe("saved")
  expect(browser.copy).toEqual({
    json: "v2",
    dirty: false,
    basedOn: ["file1"],
  })
})

test("a drawing this browser had not uploaded yet is uploaded on load", async () => {
  const { autosave, uploads } = setup()
  autosave.prime({ version: 7 }, true)
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(uploads).toEqual(["v7"])
})

test("loading and moving the pointer are not edits; the first change is", async () => {
  const { autosave, uploads } = setup()
  shown(autosave, 1)
  autosave.edited({ version: 1 })
  autosave.edited({ version: 1 })
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(uploads).toEqual([])
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(uploads).toEqual(["v2"])
})

test("drawing without a pause still saves after the longest wait", async () => {
  const { autosave, uploads } = setup()
  shown(autosave, 0)
  for (let v = 1; v <= 11; v++) {
    autosave.edited({ version: v })
    await vi.advanceTimersByTimeAsync(1000)
  }
  expect(uploads.length).toBe(1)
})

test("an edit during an upload gets a save of its own, and is not called saved", async () => {
  const { upload, waiting } = slow()
  const { autosave, uploads, browser } = setup(upload)
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  autosave.edited({ version: 3 })
  autosave.persist() // the tab was hidden
  waiting[0].done()
  await vi.advanceTimersByTimeAsync(0)
  expect(browser.copy).toMatchObject({ json: "v3", dirty: true })
  expect(status(autosave)).toBe("dirty")
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(uploads).toEqual(["v2", "v3"])
})

test("leaving right after an edit saves it", async () => {
  const { autosave, uploads, browser, onSettled } = setup()
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  autosave.close()
  expect(browser.copy).toMatchObject({ json: "v2", dirty: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(uploads).toEqual(["v2"])
  expect(browser.copy).toMatchObject({ dirty: false })
  expect(onSettled).toHaveBeenCalledOnce()
})

test("leaving during an upload still saves what came after it, in order", async () => {
  const { upload, waiting } = slow()
  const { autosave, uploads } = setup(upload)
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  autosave.edited({ version: 3 })
  autosave.close()
  expect(uploads).toEqual(["v2"])
  waiting[0].done()
  await vi.advanceTimersByTimeAsync(0)
  expect(uploads).toEqual(["v2", "v3"])
})

test("a failed upload is tried again while open, and kept here once closed", async () => {
  const { upload, waiting } = slow()
  const { autosave, uploads, browser } = setup(upload)
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  waiting[0].fail()
  await vi.advanceTimersByTimeAsync(0)
  expect(status(autosave)).toBe("error")
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(uploads.length).toBe(2)
  autosave.close()
  waiting[1].fail()
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS * 5)
  expect(uploads.length).toBe(2)
  expect(browser.copy).toMatchObject({ json: "v2", dirty: true })
})

test("a deleted drawing is not saved again", async () => {
  const { upload, waiting } = slow()
  const { autosave, uploads, browser } = setup(upload)
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  autosave.edited({ version: 3 })
  autosave.discard()
  waiting[0].done()
  autosave.close()
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS * 2)
  expect(uploads).toEqual(["v2"])
  expect(browser.copy).toBeNull()
})

test("opened twice in a row (React's development mode), it still saves", async () => {
  const { autosave, uploads } = setup()
  autosave.close()
  autosave.resume()
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(uploads).toEqual(["v2"])
})

test("coming back during an upload shows that work, not the server's old copy", async () => {
  const { waiting, upload } = slow()
  const { autosave, uploads } = setup(upload, false)
  shown(autosave, 1)
  autosave.edited({ version: 5 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  autosave.close()
  autosave.resume()
  const held = autosave.held()
  expect(held).toEqual({ json: "v5", dirty: true })
  autosave.prime({ version: 5 }, held!.dirty)
  waiting[0].done()
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(uploads).toEqual(["v5"])
  expect(status(autosave)).toBe("saved")
})

test.each([
  ["let go of when this browser has a copy", true, 1],
  ["held on to when it is nowhere else", false, 0],
])(
  "after a failed upload, a closed drawing is %s",
  async (_, room, settled) => {
    const { waiting, upload } = slow()
    const { autosave, onSettled } = setup(upload, room)
    shown(autosave, 1)
    autosave.edited({ version: 2 })
    autosave.close()
    await vi.advanceTimersByTimeAsync(0)
    waiting[0].fail()
    await vi.advanceTimersByTimeAsync(0)
    expect(onSettled).toHaveBeenCalledTimes(settled)
    expect(autosave.held()).toEqual({ json: "v2", dirty: true })
  }
)

// Trying is no use until a person deletes a drawing, so it has to say that.
test("without room for another drawing it says so, and goes on by itself", async () => {
  const { autosave, browser, server } = setup()
  server.hasRoom = false
  shown(autosave, 1)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(status(autosave)).toBe("no-room")
  expect(browser.copy).toMatchObject({ json: "v2", dirty: true })
  server.hasRoom = true
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(status(autosave)).toBe("saved")
  expect(browser.copy).toMatchObject({ json: "v2", dirty: false })
})

// 60d3a37: a stored drawing without an index for each shape got those on
// loading, which was saved as if someone had drawn.
test("what the canvas fills in while loading is not an edit", async () => {
  const { autosave, uploads } = setup()
  autosave.prime({ version: 1 }, false, ["file"])
  expect(autosave.getState().ready).toBe(false)
  autosave.edited({ version: 2 })
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(uploads).toEqual([])
  expect(autosave.getState().ready).toBe(true)
  autosave.replaced({ version: 9 }, ["newer"])
  autosave.edited({ version: 9 })
  await vi.advanceTimersByTimeAsync(MAX_WAIT_MS)
  expect(uploads).toEqual([])
})
