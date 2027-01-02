import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("./auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import {
  finish,
  rebase,
  rejectEdit,
  rewind,
  setPicture,
  submitAnswer,
} from "./interviews"
import { memoryConvex } from "./memory.fake"
import { saveScene } from "./projects"

/** An interview whose last question wants a shop in the drawing "d". */
let convex: ReturnType<typeof memoryConvex>
let first: string
const put = (table: string, _id: string, row: object) =>
  convex.table(table).set(_id, { ...row, ...({ _id } as object) })
const question = { role: "assistant", kind: "question", text: "Done?" }
const withShop = { ...question, ops: [{}], change: "Added a shop" }
beforeEach(() => {
  convex = memoryConvex()
  first = convex.store("first")
  put("projects", "d", { ownerId: "me", name: "Shop", sceneFileId: first })
  const turns = [question, { role: "user", answer: "a shop" }, withShop]
  const more = { sceneHash: "h", graph: "g", turns }
  put("interviews", "i", {
    ownerId: "me",
    projectId: "d",
    status: "awaiting_answer",
    ...more,
  })
})
const current = () => convex.projects.get("d")!.sceneFileId as string
const drawing = () => convex.files.get(current())
const asked = () =>
  convex.interviews.get("i") as unknown as {
    turns: { applied?: boolean }[]
    sceneHash: string
    pngFileId?: string
  }
const applied = () => asked().turns[2]?.applied
const SHOP = { interview: "i", turn: 2, text: "Done?", made: true }
type Saved = { id: string; name: string }
const save = (content: string, more: object = {}) =>
  convex.run<Saved>(saveScene, {
    id: "d",
    storageId: convex.store(content),
    sceneHash: "",
    basedOn: [current()],
    drawn: false,
    decided: [SHOP],
    ...more,
  })

test("a version says what was decided in it, and the last word counts", async () => {
  await save("shop")
  expect([drawing(), applied()]).toEqual(["shop", true])
  await save("without", { decided: [SHOP, { ...SHOP, made: false }] })
  expect([drawing(), applied()]).toEqual(["without", false])
  await save("more", { decided: [] })
  expect(applied()).toBe(false)
})

// 01db032: each page made it in its own canvas, and the second save of it
// became "(other version)" although nobody drew.
test("a change alone that comes too late is dropped, and nothing says it is there", async () => {
  await save("newer", { decided: [] })
  const late = await save("shop", { basedOn: [first] })
  expect(late).toEqual({ id: "d", name: "Shop" })
  expect([drawing(), applied()]).toEqual(["newer", undefined])
  expect([...convex.files.values()]).toEqual(["newer"])
  expect(convex.projects.size).toBe(1)
})

test.each([
  ["a page that says so", { drawn: true }],
  ["a tab from before pages said so", { drawn: undefined, decided: undefined }],
])("what was drawn on %s is never dropped", async (_, more) => {
  await save("newer", { decided: [] })
  const late = await save("drawn", { basedOn: [first], ...more })
  expect(late.id).not.toBe("d")
  expect([...convex.files.values()].sort()).toEqual(["drawn", "newer"])
  // The change is in the other one.
  expect(applied()).toBeUndefined()
  const again = { basedOn: [convex.projects.get(late.id)!.sceneFileId] }
  expect((await save("drawn more", { ...again, drawn: true })).id).toBe(late.id)
  expect(applied()).toBeUndefined()
})

describe("a change that is not in the drawing when the interview goes on", () => {
  const goesOn: [string, () => Promise<unknown>][] = [
    ["an answer", () => convex.run(submitAnswer, { id: "i", answer: "next" })],
    [
      "a question asked again",
      () => {
        asked().turns.push({ role: "user", answer: "x" } as object)
        return convex.run(rewind, { id: "i", turnIndex: 3 })
      },
    ],
    ["the end", () => convex.run(finish, { id: "i" })],
  ]
  test.each(goesOn)("is left out after %s", async (_, goOn) => {
    await goOn()
    expect(applied()).toBe(false)
  })
  // 60d3a37: with a slow upload it was lost.
  test.each(goesOn)(
    "is in it after %s too, once it arrives",
    async (_, goOn) => {
      await goOn()
      await save("shop")
      expect([drawing(), applied()]).toEqual(["shop", true])
    }
  )
})

test("a decision is only for the turn it was about", async () => {
  await save("one", { decided: [{ ...SHOP, text: "Something else" }] })
  await save("two", { decided: [{ ...SHOP, turn: 0 }] })
  await save("three", { decided: [{ ...SHOP, turn: 9 }] })
  await save("four", { decided: [{ ...SHOP, interview: "gone" }] })
  expect(asked().turns.map((t) => t.applied)).toEqual(Array(3).fill(undefined))
  expect(drawing()).toBe("four")
})

test("nor is one taken for an interview about another drawing", async () => {
  convex.interviews.get("i")!.projectId = "v" as never
  await save("shop")
  expect(applied()).toBeUndefined()
})

test("tabs from before this tell it as they did", async () => {
  const pin = { id: "i", sceneHash: "x", graph: "x" }
  await convex.run(rebase, pin)
  expect(applied()).toBeUndefined()
  await convex.run(rebase, { ...pin, turnIndex: 2 })
  expect(applied()).toBe(true)
  await convex.run(rejectEdit, { id: "i", turnIndex: 2 })
  expect(applied()).toBe(false)
})

test("a file that is someone else's, or not there, is not taken", async () => {
  const theirs = convex.store("theirs")
  put("projects", "v", { ownerId: "them", sceneFileId: theirs })
  const refused = (code: string) => ({ data: { code } })
  await expect(save("x", { storageId: theirs })).rejects.toMatchObject(
    refused("file_taken")
  )
  await expect(save("x", { storageId: "nothing" })).rejects.toMatchObject(
    refused("file_missing")
  )
  expect([drawing(), applied()]).toEqual(["first", undefined])
  expect(convex.files.get(theirs)).toBe("theirs")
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
