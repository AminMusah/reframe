import { afterAll, beforeAll, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { keepLoading, loadScene } from "@/components/canvas/load-scene"
import { memoryConvex } from "@/convex/memory.fake"
import { get, remove, saveScene } from "@/convex/projects"

import { createAutosave, type Autosave } from "./autosave"
import { discardDrawing, openDrawings } from "./open-drawings"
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
 * 1. What the server had once stays in one of the drawings, until someone
 *    deletes it or a tab from before the rule replaces it.
 * 2. Whatever was drawn ends up in a drawing, unless it was deleted, or the
 *    page was closed when the browser had had no room to keep it.
 * 3. In the end the screen shows what the server has.
 * 4. Every drawing has a file, and a file has one drawing.
 * 5. One device on a working network never makes a second drawing by itself.
 *
 * One page at a time here. Two tabs of one browser share one copy of a drawing
 * in it, and the one that writes last can cost the other its last edit. That is
 * older than these tests, known, and not what they are about.
 */
type Options = {
  /** Another device of the same person draws too. */
  devices: boolean
  /**
   * The connection comes and goes, answers get lost on the way back, and the
   * browser runs out of room.
   */
  trouble: boolean
  /** A tab from before the rule saves too, and replaces what is there. */
  oldTab?: boolean
  /** The rule on the server. Off is how it was: a save replaces what is there. */
  rule?: boolean
}
/** A drawing is the edits it has; "c…" is a colour, which its hash leaves out. */
type Draw = string[]
type Saved = { id: string; name: string } | null

const immediately = setImmediate
const settle = () => new Promise((r) => immediately(r))

type Loaded = { draw: Draw; dirty: boolean; basedOn?: BasedOn }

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

async function play(
  seed: number,
  { devices, trouble, oldTab = false, rule = true }: Options
) {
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
  let wasFull = false
  let loses = false
  let up = true
  let down = true
  let delay = pick([50, 4000])
  let edits = 0
  let copies = false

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
  const put = (id: string, sceneFileId?: string) =>
    convex.projects.set(id, {
      ownerId: "me",
      name: id,
      updatedAt: 0,
      ...({ _id: id, sceneFileId } as object),
    })
  put("d", start)
  const contentOf = (id: string) => {
    const file = convex.files.get(convex.projects.get(id)?.sceneFileId ?? "")
    return file === undefined ? null : fromJson(file)
  }
  const kept = (id: string) =>
    fromJson(readMirror(id)?.json ?? '{"elements":[]}')
  const everywhere = () =>
    new Set([...convex.projects.keys()].flatMap((id) => contentOf(id) ?? []))

  const had = new Set<string>()
  /** Deleted by the person, or replaced by a tab that does not know better. */
  const given = new Set<string>()
  const commit = async (
    who: string,
    id: string,
    storageId: string,
    basedOn?: BasedOn
  ) => {
    if (!basedOn)
      for (const e of contentOf(id) ?? [])
        if (!fromJson(convex.files.get(storageId)!).includes(e)) given.add(e)
    const saved = await convex.run<Saved>(saveScene, {
      id,
      storageId,
      sceneHash: "",
      ...(rule && basedOn && { basedOn }),
    })
    if (!saved) say(`${who}: no room`)
    else {
      const content = contentOf(saved.id)
      say(`${who} saved ${content?.join(" ")} in ${saved.id} as ${storageId}`)
      if (/other version/.test(saved.name)) copies = true
      content?.forEach((e) => had.add(e))
    }
    const files = [...convex.projects.values()].flatMap(
      (p) => p.sceneFileId ?? []
    )
    if (files.some((f) => !convex.files.has(f))) wrong("a drawing has no file")
    if (new Set(files).size < files.length) wrong("two drawings share a file")
    const there = everywhere()
    for (const e of had)
      if (!there.has(e) && !given.has(e)) wrong(`the server lost ${e}`)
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
        commit: async ({ file, basedOn }) => {
          // It waits for the connection, and outlives its page once it is sent.
          while (!up) {
            await arrive(1000)
            if (here !== page) return gone()
          }
          await arrive(delay)
          const saved = await commit("this device", id, file, basedOn)
          if (here !== page) return gone()
          if (!loses || random() < 0.5) return saved
          say("and the answer was lost")
          throw new Error("lost")
        },
        isGone: (err) =>
          (err as { data?: { code: string } }).data?.code === "not_found",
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
    const load = async (held: ReturnType<typeof owner.held>) => {
      const loaded = await keepLoading(
        async () => {
          const project = await convex.run<{
            sceneFileId?: string
            sceneUrl: string | null
          } | null>(get, { id })
          return project && loadScene(id, project, held)
        },
        () => mine.left,
        () => {}
      )
      await new Promise<void>((r) => later(r, pick([0, 0, 600])))
      if (mine.left) return null
      return (
        loaded && {
          ...loaded,
          draw: [...((loaded.data?.elements ?? []) as unknown as Draw)],
        }
      )
    }
    const show = ({ draw, dirty, basedOn }: Loaded) => {
      mine.draw = draw
      say(`shows ${draw.join(" ") || "nothing"}`)
      owner.prime(draw, dirty, basedOn)
    }
    // As the canvas does when its work went to a drawing of its own.
    const outdated = () => {
      const { status, savedIn } = owner.getState()
      return !!mine.draw && savedIn !== id && status === "saved"
    }
    let loading = false
    const replace = async () => {
      if (loading || !outdated()) return
      loading = true
      // In the middle of a shape, it waits.
      await new Promise<void>((r) => later(r, pick([0, 0, 2500])))
      const loaded = mine.left ? null : await load(null)
      loading = false
      if (loaded && outdated()) show(loaded)
      else void replace()
    }
    owner.subscribe(() => void replace())
    void load(owner.held()).then((loaded) => {
      if (loaded) show(loaded)
      void replace()
    })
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
      for (const e of kept(id)) safe.add(e)
    for (const e of drawn)
      if (!safe.has(e) && !given.has(e)) {
        if (!wasFull) wrong(`reloading lost ${e}`)
        drawn.delete(e)
      }
    page++
    for (const id of convex.projects.keys()) openDrawings.release(id)
    const id = screen?.id ?? home()
    if (screen) screen.left = true
    open(id)
  }
  /** What `/` opens. */
  const home = () => {
    if (!convex.projects.size) put(`new${++edits}`)
    return [...convex.projects.keys()][0]
  }
  const duplicate = () => {
    if (!screen?.draw || convex.projects.size >= 10) return
    const id = `copy${++edits}`
    say(`duplicated as ${id}`)
    put(id)
    const json = toJson(screen.draw)
    writeMirror(id, { json, basedOn: [null], dirty: true, savedAt: now })
    leave()
    open(id)
  }
  const remove1 = async () => {
    const id = pick([...convex.projects.keys()])
    if (!id) return
    say(`deleted ${id}`)
    const shown = screen && screen.id === id ? screen.draw : null
    const nobody = { held: () => null, discard: () => {} }
    type Holder = Pick<Autosave<Draw, Draw>, "held" | "discard">
    const held = openDrawings.get<Holder>(id, () => nobody).held()
    for (const e of [
      ...(contentOf(id) ?? []),
      ...kept(id),
      ...(shown ?? []),
      ...(held ? fromJson(held.json) : []),
    ])
      given.add(e)
    await convex.run(remove, { id })
    discardDrawing(id)
    if (screen?.id !== id) return
    leave()
    open(home())
  }

  let other = { draw: ["a0"], file: start }
  const look = () => {
    const file = convex.projects.get("d")?.sceneFileId as string | undefined
    if (file) other = { draw: contentOf("d")!, file }
  }
  let old = ["a0"]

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
        if (!screen) return open(pick([...convex.projects.keys(), home()]))
        say("left")
        leave()
      },
    ],
    [1, reload],
    [1, () => screen?.owner.persist()],
    [0.5, duplicate],
    [0.4, remove1],
  ]
  if (trouble)
    acts.push(
      [1, () => say(`uploads ${(up = !up) ? "work" : "fail"}`)],
      [1, () => say(`downloads ${(down = !down) ? "work" : "fail"}`)],
      [
        1,
        () => {
          say(`browser storage ${(full = !full) ? "full" : "free"}`)
          wasFull ||= full
        },
      ],
      [1, () => say(`answers ${(loses = !loses) ? "get lost" : "arrive"}`)],
      [1, () => say(`takes ${(delay = pick([50, 4000]))} ms`)]
    )
  if (devices)
    acts.push(
      [1, look],
      [
        2,
        async () => {
          if (!convex.projects.has("d")) return
          const draw = [...other.draw, `${pick(["a", "c"])}${++edits}x`]
          const file = convex.store(toJson(draw))
          const saved = await commit("other device", "d", file, [other.file])
          if (saved?.id === "d") other = { draw, file }
          else look()
        },
      ]
    )
  if (oldTab)
    acts.push(
      [0.7, () => void (old = contentOf("d") ?? old)],
      [
        1,
        async () => {
          if (!convex.projects.has("d")) return
          old = [...old, `o${++edits}`]
          await commit("old tab", "d", convex.store(toJson(old)))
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
    full = loses = false
    delay = 50
    await pass(60_000)
    const unsaved = [...convex.projects.keys()].filter(
      (id) => readMirror(id)?.dirty
    )
    for (const id of [...unsaved, home()]) {
      leave()
      open(id)
      await pass(60_000)
      const shown = (screen as Screen | null)?.draw?.join(" ")
      const there = contentOf(id)?.join(" ") ?? ""
      if (shown !== there) wrong(`${id} shows ${shown}, the server: ${there}`)
    }
    const there = everywhere()
    for (const e of drawn)
      if (!there.has(e) && !given.has(e)) wrong(`${e} is nowhere`)
  }
  leave()
  for (const id of convex.projects.keys()) openDrawings.release(id)
  return { seed, problem, log, copies }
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

test.each([
  [false, false],
  [true, false],
  [true, true],
])(
  "two devices, trouble %s, an old tab %s: nothing is lost",
  async (trouble, oldTab) => {
    const r = await playAll({ devices: true, trouble, oldTab })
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
