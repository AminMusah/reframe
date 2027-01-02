import { describe, expect, test, vi } from "vitest"

vi.mock("./auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import type { Id } from "./_generated/dataModel"
import { deleteFile } from "./helpers"
import { memoryConvex } from "./memory.fake"
import {
  create,
  get,
  MAX_PROJECTS_PER_USER,
  MAX_WITH_RESCUED,
  saveScene,
} from "./projects"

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

describe("saving a drawing", () => {
  type Saved = { id: string; name: string } | null
  /** One drawing that holds "first", and a way to save to it. */
  const setup = async (ownerId = "me") => {
    const convex = memoryConvex()
    const first = convex.store("first")
    convex.projects.set("d", {
      ownerId,
      name: "Shop",
      sceneFileId: first as Id<"_storage">,
      updatedAt: 1000,
      ...({ _id: "d" } as object),
    })
    const save = (content: string, basedOn?: (string | null)[]) =>
      convex.run<Saved>(saveScene, {
        id: "d",
        storageId: convex.store(content),
        sceneHash: "h",
        ...(basedOn && { basedOn }),
      })
    const current = (id = "d") => convex.projects.get(id)!.sceneFileId as string
    const content = (id = "d") => convex.files.get(current(id))
    return { ...convex, first, save, current, content }
  }

  test("made from the current version, it replaces that and its file", async () => {
    const d = await setup()
    expect(await d.save("second", [d.first])).toMatchObject({ id: "d" })
    expect(d.content()).toBe("second")
    expect([...d.files.values()]).toEqual(["second"])
    expect(d.projects.size).toBe(1)
  })

  // be085a0: two devices, and the last save silently won.
  test("made from an older version, both stay, each with its own file", async () => {
    const d = await setup()
    await d.save("theirs", [d.first])
    const saved = await d.save("mine", [d.first])
    expect(saved!.id).not.toBe("d")
    expect(saved!.name).toBe("Shop (other version)")
    expect(d.content()).toBe("theirs")
    expect(d.content(saved!.id)).toBe("mine")
    expect(d.projects.get(saved!.id)).toMatchObject({ ownerId: "me" })
  })

  test("of two at the same time, the second becomes its own drawing", async () => {
    const d = await setup()
    const both = await Promise.all(
      ["one", "two"].map((content) => d.save(content, [d.first]))
    )
    expect(both[0]!.id).toBe("d")
    expect(both.map((saved) => d.content(saved!.id))).toEqual(["one", "two"])
  })

  test("a new drawing that was filled elsewhere meanwhile is not replaced", async () => {
    const d = await setup()
    const saved = await d.save("mine", [null])
    expect(saved!.id).not.toBe("d")
    expect(d.content()).toBe("first")
    d.projects.set("d", { ...d.projects.get("d"), sceneFileId: undefined })
    expect(await d.save("again", [null])).toMatchObject({ id: "d" })
  })

  test("a save that arrived without the browser hearing of it is its own", async () => {
    const d = await setup()
    await d.save("sent", [d.first])
    expect(await d.save("more", [d.first, d.current()])).toMatchObject({
      id: "d",
    })
    expect(d.projects.size).toBe(1)
  })

  test("the same for work that was rescued: one drawing, not two", async () => {
    const d = await setup()
    await d.save("theirs", [d.first])
    const { id } = (await d.save("mine", [d.first]))!
    const again = await d.save("more of mine", [d.first, d.current(id)])
    expect(again!.id).toBe(id)
    expect(d.content(id)).toBe("more of mine")
    expect(d.content()).toBe("theirs")
    expect(d.files.size).toBe(2)
  })

  test("a save that arrives after a later one that has its work is not rescued", async () => {
    const d = await setup()
    const slow = { id: "d", storageId: d.store("slow"), sceneHash: "h" }
    await d.save("slow and more", [d.first, slow.storageId])
    const late = await d.run(saveScene, { ...slow, basedOn: [d.first] })
    expect(late).toMatchObject({ id: "d" })
    expect(d.projects.size).toBe(1)
    expect([...d.files.values()]).toEqual(["slow and more"])
  })

  test("asking twice for the same file changes nothing", async () => {
    const d = await setup()
    const args = { id: "d", storageId: d.store("x"), sceneHash: "h" }
    await d.run(saveScene, { ...args, basedOn: [d.first] })
    const again = await d.run(saveScene, { ...args, basedOn: [d.first] })
    expect(again).toMatchObject({ id: "d" })
    expect(d.content()).toBe("x")
    expect(d.projects.size).toBe(1)
  })

  test("a tab from before the release, which sends no base, saves as it did", async () => {
    const d = await setup()
    await d.save("theirs", [d.first])
    expect(await d.save("old tab")).toMatchObject({ id: "d" })
    expect(d.content()).toBe("old tab")
    expect(d.projects.size).toBe(1)
  })

  test("someone else's drawing is not found, and not touched", async () => {
    const d = await setup("them")
    await expect(d.save("mine", [d.first])).rejects.toMatchObject({
      data: { code: "not_found" },
    })
    expect(d.content()).toBe("first")
  })

  test("rescued work may pass the limit for new drawings, up to its own", async () => {
    const d = await setup()
    while (d.projects.size < MAX_PROJECTS_PER_USER) await d.run(create, {})
    await d.save("theirs", [d.first])
    while (d.projects.size < MAX_WITH_RESCUED) {
      expect(await d.save(`${d.projects.size}`, [d.first])).not.toBeNull()
      await expect(d.run(create, {})).rejects.toMatchObject({
        data: { code: "project_limit" },
      })
    }
    const before = [...d.files.keys()]
    expect(await d.save("one too many", [d.first])).toBeNull()
    expect(d.projects.size).toBe(MAX_WITH_RESCUED)
    expect([...d.files.keys()]).toEqual(before)
    expect(d.content()).toBe("theirs")
  })
})
