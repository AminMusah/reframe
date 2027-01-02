import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("./auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import type { Id } from "./_generated/dataModel"
import type { MutationCtx } from "./_generated/server"
import { deleteFile } from "./helpers"
import { discardPng, rebase, start } from "./interviews"
import { memoryConvex } from "./memory.fake"
import { MAX_WITH_RESCUED, remove, saveScene } from "./projects"
import schema from "./schema"
import { purge } from "./users"

/** A file that any drawing or interview uses is never deleted, whoever asks. */

type Saved = { id: string; name: string } | null
type Convex = ReturnType<typeof memoryConvex>
let convex: Convex
const put = (table: string, _id: string, row: object) =>
  convex
    .table(table)
    .set(_id, { updatedAt: 1, name: _id, ...row, ...({ _id } as object) })

let mine: string, theirs: string
beforeEach(() => {
  convex = memoryConvex()
  mine = convex.store("mine")
  theirs = convex.store("theirs")
  put("projects", "d", { ownerId: "me", sceneFileId: mine })
  put("projects", "v", { ownerId: "them", sceneFileId: theirs })
})
const save = (args: object) =>
  convex.run<Saved>(saveScene, { id: "d", sceneHash: "h", ...args })
const taken = { data: { code: "file_taken" } }

const remover = () => convex.ctx as unknown as MutationCtx
const removeFile = (id: string) => deleteFile(remover(), id as Id<"_storage">)

// A new place to keep a file has to be looked at too before one is deleted.
type Field = { kind: string; tableName?: string }
const places = Object.entries(schema.tables).flatMap(([table, definition]) =>
  Object.entries(
    (definition as unknown as { validator: { fields: Record<string, Field> } })
      .validator.fields
  )
    .filter(([, f]) => f.kind === "id" && f.tableName === "_storage")
    .map(([field]) => [table, field])
)
test("the schema has places that keep a file", () =>
  expect(places.length).toBeGreaterThanOrEqual(3))
test.each(places)("a file that %s.%s has stays", async (table, field) => {
  const file = convex.store("x")
  put(table, "row", { ownerId: "them", [field]: file })
  expect(await removeFile(file)).toBe(false)
  expect(convex.files.has(file)).toBe(true)
  convex.table(table).delete("row")
  expect(await removeFile(file)).toBe(true)
  expect(convex.files.has(file)).toBe(false)
})

// 85da12d: one file already gone stopped the whole account from being deleted.
test("deleting a file that is already gone is fine", async () => {
  expect(await removeFile("gone")).toBe(true)
})

// 37789b8: each of these deleted the file, or gave it to someone else.
describe("saving", () => {
  test("says what it is based on; someone else's file there stays", async () => {
    await save({ storageId: convex.store("new"), basedOn: [mine, theirs] })
    expect(convex.files.get(theirs)).toBe("theirs")
    expect(convex.files.has(mine)).toBe(false)
  })

  test("and so does one's own picture", async () => {
    const [drawn, asked] = [convex.store("png"), convex.store("png")]
    put("projects", "e", { ownerId: "me", pngFileId: drawn })
    put("interviews", "i", { ownerId: "me", pngFileId: asked })
    await save({
      storageId: convex.store("new"),
      basedOn: [mine, drawn, asked],
    })
    expect(convex.files.has(drawn)).toBe(true)
    expect(convex.files.has(asked)).toBe(true)
  })

  test("with someone else's file, without room for another drawing", async () => {
    for (let i = 1; i < MAX_WITH_RESCUED; i++)
      put("projects", `x${i}`, { ownerId: "me" })
    expect(await save({ storageId: theirs, basedOn: [null] })).toBeNull()
    expect(convex.files.get(theirs)).toBe("theirs")
  })

  test.each([
    ["a tab from before the release", () => undefined],
    ["the current version", () => [mine]],
    ["another version, which makes a drawing", () => [null]],
  ])("someone else's file is refused, from %s", async (_, basedOn) => {
    const before = convex.projects.size
    const args = { storageId: theirs, basedOn: basedOn() }
    await expect(save(args)).rejects.toMatchObject(taken)
    expect(convex.projects.get("d")).toMatchObject({ sceneFileId: mine })
    expect(convex.projects.size).toBe(before)
    await save({ storageId: convex.store("new") })
    expect(convex.files.get(theirs)).toBe("theirs")
  })

  test("a file of one's own other drawing stays with that one", async () => {
    const other = convex.store("other")
    put("projects", "s", { ownerId: "me", sceneFileId: other })
    await expect(
      save({ storageId: other, basedOn: [mine] })
    ).rejects.toMatchObject(taken)
    expect(await save({ storageId: other, basedOn: [null] })).toMatchObject({
      id: "s",
    })
    const users = [...convex.projects.values()].filter(
      (p) => p.sceneFileId === (other as Id<"_storage">)
    )
    expect(users).toHaveLength(1)
  })
})

describe("the picture of an interview", () => {
  const args = { sceneHash: "h", graph: "g" }
  const begin = (pngFileId?: string) =>
    convex.run<string>(start, {
      ...args,
      projectId: "d",
      model: "m",
      pngFileId,
    })

  test("goes when a new interview of that drawing starts", async () => {
    const [first, second] = [convex.store("1"), convex.store("2")]
    const one = await begin(first)
    await begin(second)
    expect(convex.interviews.get(one)?.pngFileId).toBeUndefined()
    expect(convex.files.has(first)).toBe(false)
    expect(convex.files.has(second)).toBe(true)
    await begin(second)
    expect(convex.files.has(second)).toBe(true)
  })

  test("goes when it is replaced, and not when it is the same", async () => {
    const [first, second] = [convex.store("1"), convex.store("2")]
    const id = await begin(first)
    await convex.run(rebase, { ...args, id, pngFileId: first })
    expect(convex.files.has(first)).toBe(true)
    await convex.run(rebase, { ...args, id })
    expect(convex.files.has(first)).toBe(true)
    await convex.run(rebase, { ...args, id, pngFileId: second })
    expect(convex.files.has(first)).toBe(false)
    expect(convex.interviews.get(id)).toMatchObject({ pngFileId: second })
  })

  test("is never someone else's file", async () => {
    await expect(begin(theirs)).rejects.toMatchObject(taken)
    const id = await begin()
    await expect(
      convex.run(rebase, { ...args, id, pngFileId: theirs })
    ).rejects.toMatchObject(taken)
  })

  test("sent along to redraw it goes, unless somebody uses it", async () => {
    const sent = convex.store("sent")
    expect(await convex.run(discardPng, { id: sent })).toBe(true)
    expect(convex.files.has(sent)).toBe(false)
    expect(await convex.run(discardPng, { id: theirs })).toBe(false)
    expect(convex.files.has(theirs)).toBe(true)
  })
})

test("with a drawing or an account its files go, and no others", async () => {
  const pngs = ["a", "b", "c"].map((x) => convex.store(x))
  convex.projects.get("d")!.pngFileId = pngs[0] as Id<"_storage">
  put("interviews", "i", {
    ownerId: "me",
    projectId: "d",
    pngFileId: pngs[1],
  })
  await convex.run(remove, { id: "d" })
  expect([...convex.files.values()]).toEqual(["theirs", "c"])
  put("interviews", "left", { ownerId: "them", pngFileId: pngs[2] })
  await convex.run(purge, { userId: "them" })
  expect(convex.files.size).toBe(0)
  expect(convex.projects.size + convex.interviews.size).toBe(0)
})
