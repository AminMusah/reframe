import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("./auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import {
  changeDrawing,
  finish,
  rebase,
  rewind,
  setPicture,
  submitAnswer,
} from "./interviews"
import { memoryConvex } from "./memory.fake"

/** An interview whose last question wants a shop in the drawing "d". */
let convex: ReturnType<typeof memoryConvex>
let first: string
const put = (table: string, _id: string, row: object) =>
  convex.table(table).set(_id, { ...row, ...({ _id } as object) })
const question = { role: "assistant", kind: "question" }
const withShop = { ...question, ops: [{}], change: "Added a shop" }
beforeEach(() => {
  convex = memoryConvex()
  first = convex.store("first")
  put("projects", "d", { ownerId: "me", sceneFileId: first, sceneHash: "h" })
  const turns = [question, { role: "user", answer: "a shop" }, withShop]
  const more = { sceneHash: "h", graph: "g", turns }
  put("interviews", "i", {
    ownerId: "me",
    projectId: "d",
    status: "awaiting_answer",
    ...more,
  })
})
const drawing = () => {
  const { sceneFileId, sceneHash } = convex.projects.get("d")!
  return [convex.files.get(sceneFileId!), sceneHash]
}
const asked = () =>
  convex.interviews.get("i") as unknown as {
    turns: { applied?: boolean }[]
    sceneHash: string
    graph: string
    pngFileId?: string
  }
const change = (content: string, more: object = {}) =>
  convex.run<boolean>(changeDrawing, {
    id: "i",
    turnIndex: 2,
    made: true,
    from: first,
    storageId: convex.store(content),
    sceneHash: `hash of ${content}`,
    graph: `graph of ${content}`,
    ...more,
  })
const current = () => convex.projects.get("d")!.sceneFileId as string

// 01db032: each page made it in its own canvas, and the second save of it
// became "(other version)" although nobody drew.
test("of two pages that bring the same change, one gets it", async () => {
  const taken = await Promise.all([change("shop"), change("shop too")])
  expect(taken).toEqual([true, false])
  expect(drawing()).toEqual(["shop", "hash of shop"])
  expect([...convex.files.values()]).toEqual(["shop"])
  expect(convex.projects.size).toBe(1)
})

test("with the drawing go the decision and what the interview is about", async () => {
  await change("shop")
  expect(asked()).toMatchObject({
    sceneHash: "hash of shop",
    graph: "graph of shop",
  })
  expect(asked().turns[2].applied).toBe(true)
  expect(await change("shop again", { from: current() })).toBe(false)
  expect(drawing()[0]).toBe("shop")
})

test("one that was made from an older version is not taken, and can come again", async () => {
  const newer = convex.store("newer")
  convex.projects.get("d")!.sceneFileId = newer as never
  convex.files.delete(first)
  expect(await change("shop")).toBe(false)
  expect(drawing()[0]).toBe("newer")
  expect(asked().turns[2].applied).toBeUndefined()
  expect([...convex.files.values()]).toEqual(["newer"])
  expect(await change("newer and shop", { from: newer })).toBe(true)
})

describe("a change that nobody made before the interview went on", () => {
  test("is not made later, and the interview says so", async () => {
    await convex.run(submitAnswer, { id: "i", answer: "next" })
    expect(asked().turns[2].applied).toBe(false)
    convex.interviews.get("i")!.status = "awaiting_answer"
    expect(await change("shop")).toBe(false)
    expect(drawing()[0]).toBe("first")
  })

  test("nor when its question is asked again", async () => {
    asked().turns.push({ role: "user", answer: "x" } as object)
    await convex.run(rewind, { id: "i", turnIndex: 3 })
    expect(asked().turns).toHaveLength(3)
    expect(asked().turns[2].applied).toBe(false)
  })

  test("nor after the interview has ended", async () => {
    await convex.run(finish, { id: "i" })
    expect(await change("shop")).toBe(false)
    expect(drawing()[0]).toBe("first")
  })
})

test("an undo takes back what was made, from the version it is in", async () => {
  const undo = (from: string) => change("without", { made: false, from })
  expect(await undo(first)).toBe(false)
  await change("shop")
  expect(await undo(first)).toBe(false)
  expect(await undo(current())).toBe(true)
  expect(drawing()[0]).toBe("without")
  expect(asked().turns[2].applied).toBe(false)
  expect(await undo(current())).toBe(false)
})

test("a change that a tab from before the release made is not made again", async () => {
  await convex.run(rebase, {
    id: "i",
    sceneHash: "x",
    graph: "x",
    turnIndex: 2,
  })
  expect(asked().turns[2].applied).toBe(true)
  expect(await change("shop")).toBe(false)
})

test("someone else's interview, drawing or file is not touched", async () => {
  const theirs = convex.store("theirs")
  put("projects", "v", { ownerId: "them", sceneFileId: theirs })
  await expect(change("x", { storageId: theirs })).rejects.toMatchObject({
    data: { code: "file_taken" },
  })
  convex.interviews.get("i")!.projectId = "v" as never
  expect(await change("x", { from: theirs })).toBe(false)
  convex.interviews.get("i")!.ownerId = "them"
  await expect(change("x")).rejects.toMatchObject({
    data: { code: "not_found" },
  })
  expect(convex.files.get(theirs)).toBe("theirs")
  expect(drawing()[0]).toBe("first")
})

// 01db032: a picture that came late pinned the interview to another version.
test("a picture that comes after the interview moved on is not used", async () => {
  const picture = (of: string) => {
    const pngFileId = convex.store(`picture of ${of}`)
    return convex.run(setPicture, { id: "i", sceneHash: of, pngFileId })
  }
  await picture("h")
  const png = asked().pngFileId!
  expect(convex.files.get(png)).toBe("picture of h")
  await picture("older")
  expect(asked()).toMatchObject({ pngFileId: png, sceneHash: "h" })
  expect([...convex.files.values()]).not.toContain("picture of older")
})
