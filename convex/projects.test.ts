import { expect, test, vi } from "vitest"

vi.mock("./auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import type { Id } from "./_generated/dataModel"
import { deleteFile } from "./helpers"
import { get } from "./projects"

type Handler = (ctx: unknown, args: { id: string }) => Promise<unknown>
const open = (drawing: object | null) =>
  (get as unknown as { _handler: Handler })._handler(
    {
      db: { get: async () => drawing },
      storage: { getUrl: async () => "url" },
    },
    { id: "p" }
  )

// c593b23: a deleted drawing threw, and the page with it.
test("a drawing that is gone or someone else's is null, not an error", async () => {
  expect(await open(null)).toBeNull()
  expect(await open({ ownerId: "them" })).toBeNull()
  expect(await open({ ownerId: "me", name: "Mine" })).toMatchObject({
    name: "Mine",
    sceneUrl: null,
  })
})

// 85da12d: one file already gone stopped the whole account from being deleted.
test("deleting a file that is already gone is fine", async () => {
  const storage = {
    delete: async () => {
      throw new Error("storage ID not found")
    },
  }
  await expect(
    deleteFile({ storage }, "f" as Id<"_storage">)
  ).resolves.toBeUndefined()
})
