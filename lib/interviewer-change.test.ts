import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { loadSaved } from "@/components/canvas/load-scene"
import { changeDrawing } from "@/convex/interviews"
import { memoryConvex } from "@/convex/memory.fake"
import { saveScene } from "@/convex/projects"

import { createAutosave, IDLE_MS } from "./autosave"
import { makeChange, untilCurrent } from "./interviewer-change"
import { writeMirror, type BasedOn } from "./scene-store"

/** Pages with one drawing open, whose interviewer wants a shop in it. */

type Draw = string[]
const json = (elements: Draw) => JSON.stringify({ elements })
const numbers = new Map<string, number>()
const version = (d: Draw) =>
  numbers.get(d.join()) ??
  (numbers.set(d.join(), numbers.size), numbers.size - 1)

let convex: ReturnType<typeof memoryConvex>
let first: string
beforeEach(() => {
  vi.useFakeTimers()
  convex = memoryConvex()
  first = convex.store(json(["a"]))
  const put = (table: string, _id: string, row: object) =>
    convex
      .table(table)
      .set(_id, { ownerId: "me", name: "Shop", ...row, ...({ _id } as object) })
  put("projects", "d", { sceneFileId: first, updatedAt: 5 })
  put("interviews", "i", {
    projectId: "d",
    status: "awaiting_answer",
    turns: [{ role: "assistant", kind: "question", ops: [{}] }],
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const server = () => convex.projects.get("d")!.sceneFileId as string
const onServer = () => JSON.parse(convex.files.get(server())!).elements as Draw
const applied = () =>
  (convex.interviews.get("i")!.turns as { applied?: boolean }[])[0].applied
const NETWORK_MS = 400
const network = () => new Promise((r) => setTimeout(r, NETWORK_MS))

function page({ dies }: { dies?: "before" | "after" } = {}) {
  const canvas = { draw: ["a"] }
  const gone = new Promise<never>(() => {})
  const save = (file: string, basedOn: BasedOn) =>
    convex.run<{ id: string; name: string }>(saveScene, {
      id: "d",
      storageId: file,
      basedOn,
      sceneHash: "",
    })
  const owner = createAutosave<Draw, Draw>({
    id: "d",
    version,
    toJson: json,
    toScene: (d) => d,
    hash: async (d) => d.join(),
    upload: async (content) => (await network(), convex.store(content)),
    commit: async ({ file, basedOn }) => (await network(), save(file, basedOn)),
    mirror: {
      keep: () => true,
      note: () => {},
      confirm: () => {},
      clear: () => {},
    },
  })
  owner.resume((draw) => (canvas.draw = draw))
  owner.serverHas(first)
  owner.prime(["a"], false, [first])
  const draw = (edit: string) => {
    canvas.draw = [...canvas.draw, edit]
    owner.edited(canvas.draw)
  }
  const change = (isOver = () => applied() !== undefined) =>
    makeChange({
      owner,
      make: (d) => [...d, "shop"],
      commit: async ({ file, from, sceneHash }) => {
        await network()
        if (dies === "before") return gone
        const taken = await convex.run<boolean>(changeDrawing, {
          id: "i",
          turnIndex: 0,
          made: true,
          from,
          storageId: file,
          sceneHash,
          graph: "",
        })
        if (dies === "after") return gone
        await network()
        return taken
      },
      isOver,
    })
  return { owner, canvas, draw, change }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

test("a canvas gets the change after the server took it, and only one does", async () => {
  const [one, two] = [page(), page()]
  const both = [one.change(), two.change()]
  await pass(NETWORK_MS * 2 - 1)
  expect([one.canvas.draw, two.canvas.draw]).toEqual([["a"], ["a"]])
  await pass(NETWORK_MS * 4)
  expect(await Promise.all(both)).toEqual([true, false])
  expect(one.canvas.draw).toEqual(["a", "shop"])
  expect(two.canvas.draw).toEqual(["a"])
  two.owner.serverHas(server())
  expect(two.owner.getState().outdated).toBe(true)
  one.owner.serverHas(server())
  expect(one.owner.getState().outdated).toBe(false)
  await pass(60_000)
  expect(onServer()).toEqual(["a", "shop"])
  expect(convex.projects.size).toBe(1)
})

test.each(["before", "after"] as const)(
  "a page that dies %s the server took it: it is made once",
  async (dies) => {
    const [dead, other] = [page({ dies }), page()]
    void dead.change()
    await pass(NETWORK_MS * 3)
    expect(dead.canvas.draw).toEqual(["a"])
    const made = other.change()
    await pass(NETWORK_MS * 6)
    expect(await made).toBe(dies === "before")
    expect(onServer()).toEqual(["a", "shop"])
    expect(applied()).toBe(true)
  }
)

test("what is drawn while a change is on its way is saved with it", async () => {
  const { owner, canvas, draw, change } = page()
  const made = change()
  await pass(NETWORK_MS)
  draw("mine")
  await pass(NETWORK_MS * 3)
  expect(await made).toBe(true)
  expect(canvas.draw).toEqual(["a", "mine", "shop"])
  await pass(IDLE_MS + NETWORK_MS * 3)
  expect(owner.getState().status).toBe("saved")
  expect(onServer()).toEqual(["a", "mine", "shop"])
  expect(convex.projects.size).toBe(1)
})

test("a change waits for work that is unsaved, and for a shape that is half done", async () => {
  const { owner, canvas, draw, change } = page()
  draw("mine")
  owner.setBusy(true)
  const made = change()
  await pass(NETWORK_MS * 20)
  expect(onServer()).toEqual(["a", "mine"])
  owner.setBusy(false)
  await pass(NETWORK_MS * 5)
  expect(await made).toBe(true)
  expect(canvas.draw).toEqual(["a", "mine", "shop"])
})

test("a page that was left and opened again meanwhile shows it too", async () => {
  const { owner, canvas, change } = page()
  const made = change(() => false)
  await pass(NETWORK_MS)
  owner.close()
  const again = { draw: [] as Draw }
  owner.resume((draw) => (again.draw = draw))
  owner.setBusy(true) // it loads
  const held = owner.held()!
  await pass(NETWORK_MS * 4)
  owner.prime(JSON.parse(held.json).elements, held.dirty)
  owner.setBusy(false)
  await pass(1000)
  expect(await made).toBe(true)
  expect(again.draw).toEqual(["a", "shop"])
  expect(canvas.draw).toEqual(["a"])
})

test("trouble is told, and it is tried again until it is not wanted any more", async () => {
  const { owner } = page()
  let online = false
  let over = false
  const onTrouble = vi.fn()
  const commit = vi.fn(async () => {
    if (!online) throw new Error("offline")
    return true
  })
  const start = () =>
    makeChange({
      owner,
      make: (d: Draw) => [...d, "shop"],
      commit,
      isOver: () => over,
      onTrouble,
    })
  const one = start()
  await pass(6000)
  expect(onTrouble).toHaveBeenCalled()
  online = true
  await pass(6000)
  expect(await one).toBe(true)
  online = false
  const two = start()
  await pass(6000)
  over = true
  await pass(6000)
  expect(await two).toBe(false)
})

test("a page that hears late of its own save does not take it for another's", async () => {
  const { owner, draw } = page()
  draw("mine")
  await pass(IDLE_MS + NETWORK_MS * 3)
  expect(owner.getState().status).toBe("saved")
  owner.serverHas(first)
  expect(owner.getState().outdated).toBe(false)
  owner.serverHas(server())
  expect(owner.getState().outdated).toBe(false)
  owner.serverHas("theirs")
  expect(owner.getState().outdated).toBe(true)
  owner.setBusy(true)
  expect(owner.getState().outdated).toBe(false)
})

test("what has to be saved first is given up after a while", async () => {
  const { owner, draw } = page()
  draw("mine")
  const soon = untilCurrent(owner)
  await pass(NETWORK_MS * 4)
  expect(await soon).toBe(true)
  owner.setBusy(true)
  const never = untilCurrent(owner)
  await pass(16_000)
  expect(await never).toBe(false)
})

// Two tabs share one copy in the browser. The tab whose work it is saves it.
test("a page that follows does not take another tab's unsaved work", async () => {
  const local = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
  })
  const text = async () => json(["a", "shop"])
  vi.stubGlobal("fetch", async () => ({ ok: true, text }))
  const unsaved = { json: json(["a", "mine"]), dirty: true, savedAt: 1 }
  writeMirror("d", { ...unsaved, basedOn: ["new"] })
  const loaded = await loadSaved("d", { sceneFileId: "new", sceneUrl: "x" })
  expect(loaded).toMatchObject({ dirty: false, basedOn: ["new"] })
  expect(loaded?.data?.elements).toEqual(["a", "shop"])
})
