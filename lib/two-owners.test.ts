import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { loadScene } from "@/components/canvas/load-scene"
import { memoryConvex } from "@/convex/memory.fake"
import { get, saveScene } from "@/convex/projects"

import { createAutosave, IDLE_MS } from "./autosave"
import { openDrawings } from "./open-drawings"
import {
  clearMirror,
  confirmMirror,
  noteMirror,
  readMirror,
  writeMirror,
  type BasedOn,
} from "./scene-store"

/**
 * One tab, a drawing "d" that another device had changed, and the drawing that
 * the work done here in it was rescued to. Both have unsaved work at once.
 */

type Draw = string[]
type Saved = { id: string; name: string }
const json = (elements: Draw) => JSON.stringify({ elements })
const local = new Map<string, string>()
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
    mirror: {
      keep: (to, content, basedOn) =>
        writeMirror(to, { json: content, basedOn, dirty: true, savedAt: 1 }),
      note: noteMirror,
      confirm: confirmMirror,
      clear: clearMirror,
    },
    onRescued: openDrawings.rescued,
    onSettled: openDrawings.release,
  })
  openDrawings.keep(id, owner)
  owner.resume()
  return owner
}
const load = async (id: string) => {
  const project = await convex.run<{ sceneUrl: string | null }>(get, { id })
  const loaded = await loadScene(id, project, null)
  return {
    ...loaded!,
    draw: loaded!.data!.elements as unknown as Draw,
  }
}

let first: string
beforeEach(async () => {
  vi.useFakeTimers()
  local.clear()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  })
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
  writeMirror("d", {
    json: json(["a", "m1"]),
    basedOn: [first, sent],
    dirty: true,
    savedAt: 1,
  })
  const here = ownerOf("d")
  const found = await load("d")
  here.prime(found.draw, found.dirty, found.basedOn)
  await vi.advanceTimersByTimeAsync(IDLE_MS + 500)
  here.edited(["a", "m1", "m2"])
  here.close()

  const there = ownerOf(other)
  const opened = await load(other)
  there.prime(opened.draw, opened.dirty, opened.basedOn)
  there.edited([...opened.draw, "m3"])
  await vi.advanceTimersByTimeAsync(UPLOAD_MS + 500)
  there.persist() // the tab is closed
  const everywhere = [...convex.files.values(), ...local.values()].join()
  expect(everywhere).toContain("m2")
  expect(everywhere).toContain("m3")
  expect(readMirror(other)?.json).toBe(json(["a", "m1", "m3"]))
})

test("work that went to another drawing is followed there after a reload", async () => {
  const here = ownerOf("d")
  here.prime(["a"], false, [first])
  here.edited(["a", "m1"])
  await vi.advanceTimersByTimeAsync(IDLE_MS + UPLOAD_MS)
  const { savedIn } = here.getState()
  expect(savedIn).not.toBe("d")
  here.edited(["a", "m1", "m2"])
  here.persist()
  vi.clearAllTimers() // the page is gone
  openDrawings.release("d")

  const again = ownerOf("d")
  const found = await load("d")
  expect(found.draw).toEqual(["a", "m1", "m2"])
  again.prime(found.draw, found.dirty, found.basedOn)
  await vi.advanceTimersByTimeAsync(IDLE_MS + UPLOAD_MS)
  expect(again.getState()).toMatchObject({ savedIn, status: "saved" })
  expect(convex.projects.size).toBe(2)

  // The newer drawing takes its place, and what is drawn then belongs to it.
  const newer = await load("d")
  expect(newer).toMatchObject({ draw: ["a", "theirs"], dirty: false })
  again.prime(newer.draw, newer.dirty, newer.basedOn)
  expect(again.getState().savedIn).toBe("d")
  again.edited(["a", "theirs", "m3"])
  await vi.advanceTimersByTimeAsync(IDLE_MS + UPLOAD_MS)
  expect(again.getState()).toMatchObject({ savedIn: "d", status: "saved" })
  expect((await load("d")).draw).toEqual(["a", "theirs", "m3"])
  expect((await load(savedIn)).draw).toEqual(["a", "m1", "m2"])
  expect(convex.projects.size).toBe(2)
})
