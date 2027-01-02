import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import type { Doc } from "@/convex/_generated/dataModel"
import { submitAnswer } from "@/convex/interviews"
import { memoryConvex } from "@/convex/memory.fake"
import { saveScene } from "@/convex/projects"

import { createAutosave, IDLE_MS } from "./autosave"
import { canMake, changeAsked, changeOf, isCurrent } from "./interviewer-change"
import type { BasedOn, Work } from "./scene-store"

/** Pages with one drawing open, whose interviewer wants a shop in it. */

type Draw = string[]
const json = (elements: Draw) => JSON.stringify({ elements })
const numbers = new Map<string, number>()
const version = (d: Draw) => {
  if (!numbers.has(d.join())) numbers.set(d.join(), numbers.size)
  return numbers.get(d.join())!
}

let convex: ReturnType<typeof memoryConvex>
let first: string
let uploadMs = 400
beforeEach(() => {
  vi.useFakeTimers()
  uploadMs = 400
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
    turns: [{ role: "assistant", kind: "question", text: "?", ops: [{}] }],
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const talk = () => convex.interviews.get("i") as unknown as Doc<"interviews">
const asked = () => changeAsked(talk())!
const applied = () => (talk().turns[0] as { applied?: boolean }).applied
const server = () => convex.projects.get("d")!.sceneFileId as string
const onServer = () => JSON.parse(convex.files.get(server())!).elements as Draw
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

function page() {
  const canvas = { draw: ["a"] }
  const kept: { json: string; basedOn: BasedOn; work: Work }[] = []
  const owner = createAutosave<Draw, Draw>({
    id: "d",
    version,
    toJson: json,
    toScene: (d) => d,
    hash: async (d) => d.join(),
    upload: async (content) => {
      await new Promise((r) => setTimeout(r, uploadMs))
      return convex.store(content)
    },
    commit: ({ file, ...save }) =>
      convex.run<{ id: string; name: string }>(saveScene, {
        id: "d",
        storageId: file,
        ...save,
      }),
    mirror: {
      keep: (_, json, basedOn, work) => !!kept.push({ json, basedOn, work }),
      note: () => {},
      confirm: () => {},
      clear: () => {},
    },
  })
  owner.resume({
    read: () => canvas.draw,
    show: (draw) => (canvas.draw = draw),
  })
  const show = (from = server()) => {
    canvas.draw = JSON.parse(convex.files.get(from)!).elements
    owner.serverHas(from)
    owner.prime(canvas.draw, false, [from])
    owner.edited(canvas.draw)
  }
  show()
  const can = () => canMake(owner, talk(), "i", 1)
  const decide = (made: boolean, make: (d: Draw) => Draw) =>
    owner.change(make, { ...changeOf("i", asked()), made })
  return {
    owner,
    canvas,
    kept,
    can,
    draw: (edit: string) => {
      canvas.draw = [...canvas.draw, edit]
      owner.edited(canvas.draw)
    },
    make: () => decide(true, (d) => [...d, "shop"]),
    undo: (before: Draw) => decide(false, () => before),
    follow: () => {
      canvas.draw = onServer()
      owner.serverHas(server())
      owner.replaced(canvas.draw, [server()])
    },
  }
}

test("a change is on the canvas at once, and its decision goes with it", async () => {
  const { can, make, canvas, kept } = page()
  expect(can()).toBe(true)
  expect(make()).toBe(true)
  expect(canvas.draw).toEqual(["a", "shop"])
  expect(can()).toBe(false)
  const decided = [{ interview: "i", turn: 0, text: "?", made: true }]
  expect(kept.at(-1)).toMatchObject({
    json: json(["a", "shop"]),
    work: { drawn: false, decided },
  })
  expect(applied()).toBeUndefined()
  await pass(uploadMs)
  expect(onServer()).toEqual(["a", "shop"])
  expect(applied()).toBe(true)
})

// 60d3a37: undo waited for the network and then put back an older canvas.
test("undo is at once, and what is drawn after it stays", async () => {
  const { make, undo, draw, canvas } = page()
  make()
  await pass(50)
  undo(["a"])
  expect(canvas.draw).toEqual(["a"])
  draw("mine")
  await pass(60_000)
  expect(canvas.draw).toEqual(["a", "mine"])
  expect(onServer()).toEqual(["a", "mine"])
  expect(applied()).toBe(false)
  expect(convex.projects.size).toBe(1)
})

// 60d3a37: a page that was still trying took "undone" for "still to be made".
test("what was undone is not made again, here or on another page", async () => {
  const [one, two] = [page(), page()]
  one.make()
  one.undo(["a"])
  await pass(60_000)
  expect(applied()).toBe(false)
  two.follow()
  expect([one.can(), two.can()]).toEqual([false, false])
})

// 60d3a37: answering during a slow upload lost the change.
test("an answer during a slow upload does not lose the change", async () => {
  uploadMs = 12_000
  const { make, canvas } = page()
  make()
  await pass(1000)
  await convex.run(submitAnswer, { id: "i", answer: "yes" })
  expect(applied()).toBe(false)
  await pass(uploadMs)
  expect(canvas.draw).toEqual(["a", "shop"])
  expect(onServer()).toEqual(["a", "shop"])
  expect(applied()).toBe(true)
})

test("when the drawing changed elsewhere, a change alone makes no second drawing", async () => {
  const [one, two] = [page(), page()]
  two.draw("theirs")
  await pass(IDLE_MS + uploadMs)
  one.make()
  await pass(60_000)
  expect(convex.projects.size).toBe(1)
  expect(onServer()).toEqual(["a", "theirs"])
  expect(applied()).toBeUndefined()
  expect([...convex.files.keys()]).toEqual([server()])
  one.follow()
  expect(one.can()).toBe(true)
  one.make()
  await pass(60_000)
  expect(onServer()).toEqual(["a", "theirs", "shop"])
  expect(applied()).toBe(true)
})

test("with something drawn it is rescued, and the original says nothing of it", async () => {
  const [one, two] = [page(), page()]
  two.draw("theirs")
  await pass(IDLE_MS + uploadMs)
  one.make()
  one.draw("mine")
  await pass(60_000)
  expect(convex.projects.size).toBe(2)
  expect(onServer()).toEqual(["a", "theirs"])
  expect(applied()).toBeUndefined()
  expect([...convex.files.values()]).toContain(json(["a", "shop", "mine"]))
})

test("a change waits while a shape is half done or a newer version is coming", () => {
  const { owner, can } = page()
  owner.setBusy(true)
  expect(can()).toBe(false)
  owner.setBusy(false)
  expect(can()).toBe(true)
  owner.serverHas("newer")
  expect(can()).toBe(false)
})

test("there is no change to make once the interview went on", async () => {
  const { can } = page()
  await convex.run(submitAnswer, { id: "i", answer: "next" })
  expect(changeAsked(talk())).toBeNull()
  expect(can()).toBe(false)
})

test("a page that hears late of its own save does not take it for another's", async () => {
  const { owner, draw } = page()
  draw("mine")
  await pass(IDLE_MS + uploadMs)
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

// While the earlier one counted as the one that is open, the next was not made.
test("a change before a question is open until that brings one of its own", () => {
  const made = { of: { interview: "i", turn: 0, text: "Shop" }, kind: "edit" }
  const edit = { role: "assistant", kind: "edit", text: "Shop", ops: [{}] }
  const answer = { role: "user", answer: "" }
  const next = { role: "assistant", kind: "question", text: "?" }
  const after = (...turns: object[]) =>
    isCurrent(made, {
      ...talk(),
      turns: turns as Doc<"interviews">["turns"],
    })
  expect(after(edit)).toBe(true)
  expect(after(edit, answer, next)).toBe(true)
  expect(after(edit, answer, { ...next, ops: [{}] })).toBe(false)
  expect(after(edit, answer, next, answer, next)).toBe(false)
  expect(isCurrent({ ...made, kind: "question" }, talk())).toBe(true)
  made.of.interview = "another"
  expect(after(edit)).toBe(false)
})
