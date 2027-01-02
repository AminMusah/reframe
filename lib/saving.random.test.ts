import { afterAll, beforeAll, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { keepLoading, loadScene } from "@/components/canvas/load-scene"
import { memoryConvex } from "@/convex/memory.fake"
import { get, saveScene } from "@/convex/projects"

import { createAutosave, type Autosave } from "./autosave"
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
 * Plays random sequences of what people and networks do against the real code
 * that saves: the owner of unsaved work, the copy in the browser, loading, and
 * the function on the server. It knows nothing about how they work, and checks
 * only what was promised:
 *
 * 1. What the server had once stays in one of the drawings.
 * 2. Whatever was drawn ends up in a drawing, unless the page was closed while
 *    the browser had no room to keep it.
 * 3. In the end the screen shows what the server has.
 * 4. Every drawing has a file, and a file has one drawing.
 * 5. One device on a working network never makes a second drawing.
 */
type Options = {
  /** Another device of the same person draws too. */
  devices: boolean
  /** The connection comes and goes, and the browser runs out of room. */
  trouble: boolean
  /** The rule on the server. Off is how it was: a save replaces what is there. */
  rule?: boolean
}
/** A drawing is the edits it has; "c…" is a colour, which its hash leaves out. */
type Draw = string[]
type Saved = { id: string; name: string } | null

const immediately = setImmediate
const settle = () => new Promise((r) => immediately(r))

/** Only the page that set a timer runs it. The network is not on a page. */
type Timer = { id: number; at: number; fn: () => void; page: number }
const NETWORK = -1
let now = 0
let page = 0
let ids = 0
let timers: Timer[] = []
const later = (fn: () => void, ms = 0, on = page) => {
  timers.push({ id: ++ids, at: now + ms, fn, page: on })
  return ids
}
const pass = async (ms: number) => {
  await settle()
  const end = now + ms
  for (let steps = 0; ; steps++) {
    if (steps > 5000) throw new Error("it goes round in circles")
    const next = timers
      .filter((t) => t.at <= end && (t.page === page || t.page === NETWORK))
      .sort((a, b) => a.at - b.at || a.id - b.id)[0]
    if (!next) break
    now = Math.max(now, next.at)
    timers = timers.filter((t) => t !== next)
    next.fn()
    await settle()
  }
  now = end
}

beforeAll(() => {
  vi.stubGlobal("setTimeout", later)
  vi.stubGlobal("clearTimeout", (id: number) => {
    timers = timers.filter((t) => t.id !== id)
  })
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const toJson = (draw: Draw) => JSON.stringify({ elements: draw })
const fromJson = (json: string): Draw => JSON.parse(json).elements

async function play(seed: number, { devices, trouble, rule = true }: Options) {
  let s = (seed * 2654435761) >>> 0
  const random = () =>
    (s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 2 ** 32
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)]

  const log: string[] = []
  const say = (what: string) => log.push(`${(now / 1000).toFixed(1)}s ${what}`)
  let problem: string | null = null
  const wrong = (what: string) => (problem ??= what)

  now = 0
  page++
  timers = []
  let full = false
  let up = true
  let down = true
  let delay = pick([50, 4000])
  let edits = 0

  const convex = memoryConvex()
  const local = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    removeItem: (k: string) => void local.delete(k),
    setItem: (k: string, v: string) => {
      if (full) throw new Error("quota")
      local.set(k, v)
    },
  })
  vi.stubGlobal("fetch", async (file: string) => {
    if (!down) throw new Error("offline")
    const text = convex.files.get(file)
    return { ok: text !== undefined, text: async () => text }
  })
  const start = convex.store(toJson(["a0"]))
  convex.projects.set("d", {
    ownerId: "me",
    name: "Shop",
    updatedAt: 0,
    ...({ _id: "d", sceneFileId: start } as object),
  })
  const contentOf = (id: string) => {
    const file = convex.files.get(convex.projects.get(id)!.sceneFileId!)
    return file === undefined ? null : fromJson(file)
  }
  const everywhere = () =>
    new Set([...convex.projects.keys()].flatMap((id) => contentOf(id) ?? []))

  const had = new Set<string>()
  const commit = async (
    who: string,
    id: string,
    storageId: string,
    basedOn: BasedOn
  ) => {
    const saved = await convex.run<Saved>(saveScene, {
      id,
      storageId,
      sceneHash: "",
      ...(rule && { basedOn }),
    })
    if (!saved) say(`${who}: no room`)
    else {
      const content = contentOf(saved.id)
      say(`${who} saved ${content?.join(" ")} in ${saved.id} as ${storageId}`)
      content?.forEach((e) => had.add(e))
    }
    const files = [...convex.projects.values()].map((p) => p.sceneFileId!)
    if (files.some((f) => !convex.files.has(f))) wrong("a drawing has no file")
    if (new Set(files).size < files.length) wrong("two drawings share a file")
    const there = everywhere()
    for (const e of had) if (!there.has(e)) wrong(`the server lost ${e}`)
    return saved
  }

  /** What was drawn here, and may not be lost. */
  const drawn = new Set<string>()
  type Screen = {
    id: string
    owner: Autosave<Draw, Draw>
    draw: Draw | null
    left: boolean
  }
  let screen: Screen | null = null

  const ownerOf = (id: string) =>
    openDrawings.get<Autosave<Draw, Draw>>(id, () => {
      const here = page
      const arrive = (ms: number) =>
        new Promise<void>((r) => later(r, ms, NETWORK))
      const gone = () => new Promise<never>(() => {})
      return createAutosave<Draw, Draw>({
        id,
        version: (d) => d.length,
        toJson,
        toScene: (d) => d,
        hash: async (d) => d.filter((e) => e[0] !== "c").join(),
        upload: async (json) => {
          await arrive(delay)
          if (here !== page) return gone()
          if (!up) throw new Error("offline")
          return convex.store(json)
        },
        commit: async ({ id: to, file, basedOn }) => {
          // It waits for the connection, and outlives its page once it is sent.
          while (!up) {
            await arrive(1000)
            if (here !== page) return gone()
          }
          await arrive(delay)
          const saved = await commit("this device", to, file, basedOn)
          return here === page ? saved : gone()
        },
        mirror: {
          keep: (to, json, basedOn) =>
            writeMirror(to, { json, basedOn, dirty: true, savedAt: now }),
          note: noteMirror,
          confirm: confirmMirror,
          clear: clearMirror,
        },
        onRescued: openDrawings.rescued,
        onSettled: openDrawings.release,
      })
    })

  const open = (id: string) => {
    const owner = ownerOf(id)
    const mine: Screen = { id, owner, draw: null, left: false }
    screen = mine
    openDrawings.keep(id, owner)
    owner.resume()
    say(`opened ${id}`)
    const unsubscribe = owner.subscribe(() => {
      const { status, savedIn } = owner.getState()
      if (savedIn === id || status !== "saved") return
      unsubscribe()
      later(() => {
        if (screen !== mine) return
        leave()
        open(id)
      })
    })
    void (async () => {
      const held = owner.held()
      const loaded = await keepLoading(
        async () => {
          const project = await convex.run<{
            sceneFileId?: string
            sceneUrl: string | null
          }>(get, { id })
          return loadScene(id, project, held)
        },
        () => mine.left,
        () => {}
      )
      if (!loaded) return
      mine.draw = [...((loaded.data?.elements ?? []) as unknown as Draw)]
      say(`shows ${mine.draw.join(" ") || "nothing"}`)
      owner.prime(mine.draw, loaded.dirty, loaded.basedOn)
    })()
  }
  const leave = () => {
    if (!screen) return
    screen.left = true
    screen.owner.close()
    screen = null
  }
  const reload = () => {
    say("reload")
    screen?.owner.persist()
    const safe = everywhere()
    for (const id of convex.projects.keys())
      for (const e of fromJson(readMirror(id)?.json ?? '{"elements":[]}'))
        safe.add(e)
    for (const e of drawn)
      if (!safe.has(e)) {
        if (!trouble) wrong(`reloading lost ${e}`)
        drawn.delete(e)
      }
    page++
    for (const id of convex.projects.keys()) openDrawings.release(id)
    const id = screen?.id ?? "d"
    if (screen) screen.left = true
    open(id)
  }

  let other = { draw: ["a0"], file: start }
  const look = () => {
    const file = convex.projects.get("d")!.sceneFileId as string
    other = { draw: contentOf("d")!, file }
  }

  const acts: [number, () => unknown][] = [
    [
      8,
      () => {
        if (!screen?.draw) return
        const edit = `${random() < 0.3 ? "c" : "a"}${++edits}`
        screen.draw = [...screen.draw, edit]
        drawn.add(edit)
        say(`draw ${edit}`)
        screen.owner.edited(screen.draw)
      },
    ],
    [8, () => pass(pick([40, 100, 800, 1600, 3100, 11000]))],
    [
      3,
      () => {
        if (!screen) return open(pick([...convex.projects.keys(), "d", "d"]))
        say("left")
        leave()
      },
    ],
    [1, reload],
    [1, () => screen?.owner.persist()],
  ]
  if (trouble)
    acts.push(
      [1, () => say(`uploads ${(up = !up) ? "work" : "fail"}`)],
      [1, () => say(`downloads ${(down = !down) ? "work" : "fail"}`)],
      [1, () => say(`browser storage ${(full = !full) ? "full" : "free"}`)],
      [1, () => say(`takes ${(delay = pick([50, 4000]))} ms`)]
    )
  if (devices)
    acts.push(
      [1, look],
      [
        2,
        async () => {
          const draw = [...other.draw, `${pick(["a", "c"])}${++edits}x`]
          const file = convex.store(toJson(draw))
          const saved = await commit("other device", "d", file, [other.file])
          if (saved?.id === "d") other = { draw, file }
          else look()
        },
      ]
    )
  const total = acts.reduce((sum, [weight]) => sum + weight, 0)

  open("d")
  await settle()
  for (let i = 0; i < 40 && !problem; i++) {
    let at = random() * total
    await acts.find(([weight]) => (at -= weight) < 0)![1]()
    await settle()
  }
  if (!problem) {
    say("calm")
    up = down = true
    full = false
    delay = 50
    await pass(60_000)
    const unsaved = [...convex.projects.keys()].filter(
      (id) => readMirror(id)?.dirty
    )
    for (const id of [...unsaved, "d"]) {
      leave()
      open(id)
      await pass(60_000)
      const shown = (screen as Screen | null)?.draw?.join(" ")
      const there = contentOf(id)?.join(" ")
      if (shown !== there) wrong(`${id} shows ${shown}, the server: ${there}`)
    }
    const there = everywhere()
    for (const e of drawn) if (!there.has(e)) wrong(`${e} is nowhere`)
  }
  leave()
  for (const id of convex.projects.keys()) openDrawings.release(id)
  return { seed, problem, log, copies: convex.projects.size - 1 }
}

const RUNS = Number(process.env.SAVING_RUNS ?? 1500)
async function playAll(options: Options, runs = RUNS) {
  const results: Awaited<ReturnType<typeof play>>[] = []
  for (let seed = 1; seed <= runs; seed++)
    results.push(await play(seed, options))
  const shortest = (bad: typeof results) =>
    bad.sort((a, b) => a.log.length - b.log.length)[0]
  const broken = results.filter((r) => r.problem)
  const copied = results.filter((r) => r.copies)
  return {
    broken: broken.length,
    copied: copied.length,
    first: shortest(broken),
    copy: shortest(copied),
  }
}
const told = (r?: { seed: number; problem: string | null; log: string[] }) =>
  r && `seed ${r.seed}: ${r.problem}\n  ${r.log.join("\n  ")}`

const MINUTE = 60_000

test(
  "one device on a working network: nothing is lost, and no second drawing",
  async () => {
    const r = await playAll({ devices: false, trouble: false })
    expect(r.broken, told(r.first)).toBe(0)
    expect(r.copied, told(r.copy)).toBe(0)
  },
  MINUTE
)

test(
  "one device with a failing network and a full browser: nothing is lost",
  async () => {
    const r = await playAll({ devices: false, trouble: true })
    expect(r.broken, told(r.first)).toBe(0)
  },
  MINUTE
)

test.each([false, true])(
  "two devices, trouble %s: nothing is lost",
  async (trouble) => {
    const r = await playAll({ devices: true, trouble })
    expect(r.broken, told(r.first)).toBe(0)
    expect(r.copied).toBeGreaterThan(0)
  },
  MINUTE
)

// be085a0: the last save won, whatever it replaced. Without the rule these
// sequences find that, so the tests above can fail.
test("without the rule on the server, two devices lose work", async () => {
  const r = await playAll({ devices: true, trouble: false, rule: false }, 100)
  expect(r.broken).toBeGreaterThan(50)
  expect(r.first.problem).toMatch(/the server lost/)
})
