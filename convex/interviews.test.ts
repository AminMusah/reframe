import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("./auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { toHistory } from "./helpers"
import {
  appendAssistantTurn,
  finish,
  rebase,
  rejectEdit,
  retry,
  rewind,
  setError,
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
const wantsShop = { ...question, ops: [{}], change: "Added a shop" }
const withShop = { ...wantsShop, id: "shop" }
beforeEach(() => {
  convex = memoryConvex()
  first = convex.store("first")
  put("projects", "d", { ownerId: "me", name: "Shop", sceneFileId: first })
  const answered = { role: "user", answer: "a shop" }
  const turns = [{ ...question }, answered, { ...withShop }]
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
    turns: { applied?: boolean; id?: string; answer?: string }[]
    status: string
    sceneHash: string
    pngFileId?: string
  }
const applied = () => asked().turns[2]?.applied
const SHOP = { interview: "i", turn: "shop", made: true }
type Saved = { id: string; name: string; dropped?: true }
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
  expect(late).toEqual({ id: "d", name: "Shop", dropped: true })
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

test("a change alone goes where the work it was made in went", async () => {
  await save("newer", { decided: [] })
  const mine = await save("drawn", { basedOn: [first], drawn: true })
  const file = convex.projects.get(mine.id)!.sceneFileId
  const after = await save("drawn, shop", { basedOn: [file] })
  expect(after.id).toBe(mine.id)
  expect([...convex.files.values()].sort()).toEqual(["drawn, shop", "newer"])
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
  await save("one", { decided: [{ ...SHOP, turn: "another" }] })
  await save("two", { decided: [{ ...SHOP, turn: "0:Done?" }] })
  await save("three", { decided: [{ ...SHOP, turn: "2:Done?" }] })
  await save("four", { decided: [{ ...SHOP, interview: "gone" }] })
  expect(asked().turns.map((t) => t.applied)).toEqual(Array(3).fill(undefined))
  expect(drawing()).toBe("four")
})

const goBackAndHear = async (turn: object) => {
  await convex.run(rewind, { id: "i", turnIndex: 1 })
  await convex.run(submitAnswer, { id: "i", answer: "a shop", askedBy: "r" })
  const reply = { id: "i", turn, askedBy: "r" }
  await convex.run(appendAssistantTurn, reply)
}

// 1295f91: a decision went by the place and the words of its turn. After going
// back, a turn with both was taken for decided, and its change was never made.
test("nor for one that has its place and its words after going back", async () => {
  await save("without", { decided: [{ ...SHOP, made: false }] })
  await goBackAndHear(wantsShop)
  const { id } = asked().turns[2]
  expect([applied(), typeof id]).toEqual([undefined, "string"])
  expect(id).not.toBe("shop")
  await save("late", { decided: [{ ...SHOP, made: false }] })
  expect(applied()).toBeUndefined()
  await save("shop", { decided: [{ ...SHOP, turn: id }] })
  expect(applied()).toBe(true)
  await goBackAndHear(wantsShop)
  expect(asked().turns[2].id).not.toBe(id)
})

test("a turn from before turns had ids goes by its place and words, and no newer one does", async () => {
  const old = { ...SHOP, turn: "2:Done?" }
  delete asked().turns[2].id
  await save("shop", { decided: [old] })
  expect(applied()).toBe(true)
  await goBackAndHear(wantsShop)
  await save("late", { decided: [old] })
  expect(applied()).toBeUndefined()
})

test("which turn it is stays with us: the model is told what it said, and no more", () => {
  const [, , said] = toHistory(asked().turns as never)
  expect(said).toEqual({
    role: "assistant",
    turn: {
      kind: "question",
      text: "Done?",
      ops: [{}],
      change: "Added a shop",
    },
  })
})

// 1295f91: the note after a change became the answer to the question that the
// person had gone back to.
test("an answer is only for the turn it was given to", async () => {
  const say = (to?: string) =>
    convex.run(submitAnswer, { id: "i", answer: "(applied)", to })
  await convex.run(rewind, { id: "i", turnIndex: 1 })
  await expect(say("shop")).rejects.toMatchObject({
    data: { code: "not_awaiting" },
  })
  expect(asked().turns).toHaveLength(1)
  await say("0:Done?")
  expect(asked().turns).toHaveLength(2)
})

test("when the model is asked again, only what the last request brings counts", async () => {
  const hear = (askedBy?: string) =>
    convex.run(appendAssistantTurn, { id: "i", turn: wantsShop, askedBy })
  await convex.run(submitAnswer, { id: "i", answer: "next", askedBy: "one" })
  await convex.run(retry, { id: "i", askedBy: "two" })
  await hear("one")
  await convex.run(setError, { id: "i", code: "network", askedBy: "one" })
  expect([asked().turns.length, asked().status]).toEqual([4, "thinking"])
  await hear("two")
  await hear("two")
  expect([asked().turns.length, asked().status]).toEqual([5, "awaiting_answer"])
  await expect(convex.run(retry, { id: "i" })).rejects.toThrow()
  // A tab from before requests had names.
  await convex.run(submitAnswer, { id: "i", answer: "next" })
  await hear("two")
  expect(asked().turns).toHaveLength(6)
  await hear()
  expect(asked().turns).toHaveLength(7)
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
