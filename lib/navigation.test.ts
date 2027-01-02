import { afterEach, expect, test, vi } from "vitest"

import { claimDrawings } from "./claim"
import { pointAt } from "./highlight"
import { createNavigation } from "./navigation"
import { isIdle, startsFresh } from "./panel"

afterEach(() => vi.unstubAllGlobals())

function setup(openMostRecent: () => Promise<string>) {
  const went: string[] = []
  const navigation = createNavigation({
    push: (url) => went.push(`push ${url}`),
    replace: (url) => went.push(`replace ${url}`),
    reload: (url) => went.push(`reload ${url}`),
    openMostRecent,
  })
  return { navigation, went }
}

// cc5cc8d: replace("/") did nothing on the static export and left a blank page.
test("going home opens a drawing, never the bare address", async () => {
  const { navigation, went } = setup(async () => "abc")
  await navigation.goHome()
  expect(went).toEqual(["replace /?p=abc"])
})

// aaeec77: an error flashed between deleting the account and the next session.
test("without an identity going home loads the page afresh", async () => {
  const { navigation, went } = setup(async () => {
    throw new Error("Uncaught ConvexError: Unauthenticated")
  })
  await navigation.goHome()
  expect(went).toEqual(["reload /"])
})

test("any other failure is not hidden, and the next try is a new one", async () => {
  const openMostRecent = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue("abc")
  const { navigation, went } = setup(openMostRecent)
  await expect(navigation.goHome()).rejects.toThrow("offline")
  await navigation.goHome()
  expect(went).toEqual(["replace /?p=abc"])
})

test("asked twice at once, home is one trip", async () => {
  const menu = setup(async () => "abc")
  const page = setup(async () => "abc")
  await Promise.all([menu.navigation.goHome(), page.navigation.goHome()])
  expect([...menu.went, ...page.went]).toEqual(["replace /?p=abc"])
})

// cc5cc8d: signing in left the earlier drawings with the anonymous user.
test("earlier drawings are claimed once the server sees the new user", async () => {
  const anonymous = Object.assign(new Error(), { data: { code: "anonymous" } })
  const complete = vi
    .fn()
    .mockRejectedValueOnce(anonymous)
    .mockRejectedValueOnce(anonymous)
    .mockResolvedValue(null)
  await claimDrawings(complete, { wait: async () => {} })
  expect(complete).toHaveBeenCalledTimes(3)
})

test("a claim the server refuses for good is not repeated", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const complete = vi.fn().mockRejectedValue(new Error("expired"))
  await claimDrawings(complete, { wait: async () => {} })
  expect(complete).toHaveBeenCalledTimes(1)
})

// 85da12d: "Leave site?" came up after deleting the account.
test("leaving on purpose silences every other listener and forgets the session", async () => {
  vi.resetModules()
  const page = Object.assign(new EventTarget(), {
    location: { replace: vi.fn() },
  })
  const removed: string[] = []
  vi.stubGlobal("window", page)
  vi.stubGlobal("localStorage", {
    removeItem: (key: string) => removed.push(key),
  })
  const { armLeaveGuard, leaveTo } = await import("./leave")
  armLeaveGuard()
  const prompt = vi.fn()
  page.addEventListener("beforeunload", prompt)
  page.dispatchEvent(new Event("beforeunload"))
  expect(prompt).toHaveBeenCalledTimes(1)
  leaveTo("/")
  page.dispatchEvent(new Event("beforeunload"))
  expect(prompt).toHaveBeenCalledTimes(1)
  expect(page.location.replace).toHaveBeenCalledWith("/")
  expect(removed).toContain("better-auth_cookie")
})

// c55313f: the shape-properties island flashed between two questions.
test("the island stays hidden from one question to the next", async () => {
  const log: string[] = []
  const canvas = {
    select: async (ids: string[]) => {
      await Promise.resolve()
      log.push(`select ${ids.join()}`)
    },
    hideIsland: (hidden: boolean) => void log.push(hidden ? "hide" : "show"),
  }
  await pointAt(canvas, ["a"])
  // The question changes: the old one lets go as the new one points.
  await Promise.all([pointAt(canvas, []), pointAt(canvas, ["b"])])
  expect(log).toEqual(["hide", "select a", "hide", "select ", "select b"])
  await pointAt(canvas, [])
  expect(log.slice(-2)).toEqual(["select ", "show"])
})

// 706182a: clearing the canvas left the old interview in the panel.
test("the start screen shows for a cleared canvas, not during an interview", () => {
  const done = { status: "done" }
  const asking = { status: "awaiting_answer" }
  expect(startsFresh(null, 0)).toBe(true)
  expect(startsFresh(null, 5)).toBe(true)
  expect(startsFresh(done, 0)).toBe(true)
  expect(startsFresh(done, 5)).toBe(false)
  expect(startsFresh(asking, 0)).toBe(false)
  expect(isIdle(done)).toBe(true)
  expect(isIdle(asking)).toBe(false)
})
