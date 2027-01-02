import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { loadScene } from "@/components/canvas/load-scene"
import { memoryConvex } from "@/convex/memory.fake"
import { get, saveScene } from "@/convex/projects"

import { createAutosave, IDLE_MS } from "./autosave"
import { fakeBrowser } from "./browser.fake"
import { openDrawings } from "./open-drawings"
import type { BasedOn } from "./scene-store"

/**
 * One tab, a drawing "d" that another device had changed, and the drawing that
 * the work done here in it was rescued to. Both have unsaved work at once.
 */

type Draw = string[]
type Saved = { id: string; name: string }
const json = (elements: Draw) => JSON.stringify({ elements })
let browser: ReturnType<typeof fakeBrowser>
let tab: ReturnType<typeof browser.open>
const DRAWN = { drawn: true, decided: [] }
let convex: ReturnType<typeof memoryConvex>
const UPLOAD_MS = 4000

const save = (id: string, storageId: string, basedOn: BasedOn) =>
  convex.run<Saved | null>(saveScene, { id, storageId, basedOn, sceneHash: "" })

const ownerOf = (id: string) => {
  const owner = createAutosave<Draw, Draw>({
    id,
    version: (d) => d.length,
    toJson: json,
    toScene: (d) => d,
    hash: async () => "",
    upload: async (content) => {
      await new Promise((r) => setTimeout(r, UPLOAD_MS))
      return convex.store(content)
    },
    commit: ({ file, basedOn }) => save(id, file, basedOn),
    mirror: tab.store,
    onRescued: openDrawings.rescued,
    onSettled: openDrawings.release,
  })
  openDrawings.keep(id, owner)
  owner.resume()
  return owner
}
const load = async (id: string) => {
  const project = await convex.run<{ sceneUrl: string | null }>(get, { id })
  const loaded = await loadScene(id, project, null, tab.store)
  return {
    ...loaded!,
    draw: loaded!.data!.elements as unknown as Draw,
  }
}

let first: string
beforeEach(async () => {
  vi.useFakeTimers()
  browser = fakeBrowser()
  tab = browser.open()
  vi.stubGlobal("localStorage", browser.storage)
  vi.stubGlobal("fetch", async (file: string) => ({
    ok: true,
    text: async () => convex.files.get(file),
  }))
  convex = memoryConvex()
  first = convex.store(json(["a"]))
  convex.projects.set("d", {
    ownerId: "me",
    name: "Shop",
    updatedAt: 5,
    ...({ _id: "d", sceneFileId: first } as object),
  })
  await save("d", convex.store(json(["a", "theirs"])), [first])
})
afterEach(() => {
  for (const id of convex.projects.keys()) openDrawings.release(id)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// 37789b8: the work of "d" was written over that of its other version, and lost.
test("unsaved work in a drawing and in its other version are both kept", async () => {
  // Rescued before, but the page was reloaded and never heard of it.
  const sent = convex.store(json(["a", "m1"]))
  const other = (await save("d", sent, [first]))!.id
  tab.store.keep("d", json(["a", "m1"]), [first, sent], DRAWN)
  const here = ownerOf("d")
  const found = await load("d")
  here.prime(found.draw, found.dirty, found.basedOn)
  here.edited(found.draw) // the canvas has it
  await vi.advanceTimersByTimeAsync(IDLE_MS + 500)
  here.edited(["a", "m1", "m2"])
  here.close()

  const there = ownerOf(other)
  const opened = await load(other)
  there.prime(opened.draw, opened.dirty, opened.basedOn)
  there.edited(opened.draw)
  there.edited([...opened.draw, "m3"])
  await vi.advanceTimersByTimeAsync(UPLOAD_MS + 500)
  there.persist() // the tab is closed
  const everywhere = [
    ...convex.files.values(),
    ...Object.values(browser.storage),
  ].join()
  expect(everywhere).toContain("m2")
  expect(everywhere).toContain("m3")
  const left = await tab.store.takeLeft(other)
  expect(left?.json).toBe(json(["a", "m1", "m3"]))
})

test("work that went to another drawing is followed there after a reload", async () => {
  const here = ownerOf("d")
  here.prime(["a"], false, [first])
  here.edited(["a"])
  here.edited(["a", "m1"])
  await vi.advanceTimersByTimeAsync(IDLE_MS + UPLOAD_MS)
  const { savedIn } = here.getState()
  expect(savedIn).not.toBe("d")
  here.edited(["a", "m1", "m2"])
  here.persist()
  vi.clearAllTimers() // the page is gone
  openDrawings.release("d")
  tab.die()
  tab = browser.open(tab.session)

  const again = ownerOf("d")
  const found = await load("d")
  expect(found.draw).toEqual(["a", "m1", "m2"])
  again.prime(found.draw, found.dirty, found.basedOn)
  again.edited(found.draw)
  await vi.advanceTimersByTimeAsync(IDLE_MS + UPLOAD_MS)
  expect(again.getState()).toMatchObject({ savedIn, status: "saved" })
  expect(convex.projects.size).toBe(2)

  // The newer drawing takes its place, and what is drawn then belongs to it.
  const newer = await load("d")
  expect(newer).toMatchObject({ draw: ["a", "theirs"], dirty: false })
  again.replaced(newer.draw, newer.basedOn!)
  expect(again.getState().savedIn).toBe("d")
  again.edited(["a", "theirs", "m3"])
  await vi.advanceTimersByTimeAsync(IDLE_MS + UPLOAD_MS)
  expect(again.getState()).toMatchObject({ savedIn: "d", status: "saved" })
  expect((await load("d")).draw).toEqual(["a", "theirs", "m3"])
  expect((await load(savedIn)).draw).toEqual(["a", "m1", "m2"])
  expect(convex.projects.size).toBe(2)
})
