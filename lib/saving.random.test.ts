import { afterAll, beforeAll, expect, test, vi } from "vitest"

vi.mock("../convex/auth", () => ({
  authComponent: { getAuthUser: async () => ({ _id: "me" }) },
}))

import { AsyncLocalStorage } from "node:async_hooks"

import {
  keepLoading,
  loadSaved,
  loadScene,
} from "@/components/canvas/load-scene"
import type { Doc } from "@/convex/_generated/dataModel"
import {
  appendAssistantTurn,
  changeDrawing,
  submitAnswer,
} from "@/convex/interviews"
import { memoryConvex } from "@/convex/memory.fake"
import { get, remove, saveScene } from "@/convex/projects"

import { createAutosave, type Autosave } from "./autosave"
import { askedHere, askingFor, makeChange } from "./interviewer-change"
import {
  clearMirror,
  confirmMirror,
  noteMirror,
  readMirror,
  writeMirror,
  type BasedOn,
} from "./scene-store"

/**
 * Plays random sequences of what people, the interviewer and networks do
 * against the real code that saves: the owner of unsaved work, the copy in the
 * browser, loading, making the interviewer's changes, and the functions on the
 * server. It knows nothing about how they work, and checks only what was
 * promised:
 *
 * 1. What the server had once stays in one of the drawings, until someone
 *    deletes or undoes it or a tab from before the rule replaces it.
 * 2. Whatever was drawn ends up in a drawing, unless it was deleted, or the
 *    page was closed when the browser had had no room to keep it.
 * 3. In the end every open page shows what the server has, by itself.
 * 4. Every drawing has a file, and a file has one drawing.
 * 5. One device on a working network never makes a second drawing by itself,
 *    and neither do several on which nobody draws.
 * 6. A change by the interviewer is in a drawing once or not at all, as the
 *    interview says, and in the end no change is left waiting.
 *
 * Two tabs of one browser share one copy of a drawing in it, and the one that
 * writes last can cost the other its last edit. That is older than these tests
 * and known, so nobody draws where they are played.
 */
type Options = {
  /** Pages with the same drawing open, each on a device of its own. Or tabs. */
  pages?: number
  tabs?: boolean
  /** Nobody draws; people only look, answer, undo, reload and leave. */
  handsOff?: boolean
  /** An interviewer asks, and changes the drawing. */
  interviewer?: boolean
  /** 01db032: every page made the change by itself, in its own canvas. */
  eachMakesIt?: boolean
  /** Another device saves at any moment, without a page of its own here. */
  device?: boolean
  /**
   * The connection comes and goes, answers get lost on the way back, and the
   * browser runs out of room.
   */
  trouble?: boolean
  /** A tab from before the rule saves too, and replaces what is there. */
  oldTab?: boolean
  /** The rule on the server. Off is how it was: a save replaces what is there. */
  rule?: boolean
}
/**
 * A drawing is the edits it has; "c…" is a colour, which its hash leaves out,
 * and "i…" is by the interviewer.
 */
type Draw = string[]
type Saved = { id: string; name: string } | null
type Interview = Pick<Doc<"interviews">, "turns" | "status">

const immediately = setImmediate
const settle = () => new Promise((r) => immediately(r))

type Loaded = { draw: Draw; dirty: boolean; basedOn?: BasedOn }

type Screen = {
  id: string
  owner: Autosave<Draw, Draw>
  draw: Draw | null
  left: boolean
}
/** What one page of the app has for itself; a reload begins another one. */
type Page = {
  n: number
  /** Another number after a reload. */
  load: number
  browser: Map<string, string>
  owners: typeof import("./open-drawings")
  screen: Screen | null
  /** As this page heard it last. */
  interview: Interview | null
  making: boolean
  /** A change was sent and has not been answered. */
  changing: boolean
}

/** Only the page that set a timer runs it. The network is not on a page. */
type Timer = {
  id: number
  at: number
  fn: () => void
  page?: Page
  load?: number
}
const on = new AsyncLocalStorage<Page | undefined>()
let now = 0
let ids = 0
let timers: Timer[] = []
const later = (fn: () => void, ms = 0, page = on.getStore()) => {
  timers.push({ id: ++ids, at: now + ms, fn, page, load: page?.load })
  return ids
}
const overNetwork = (ms: number) =>
  new Promise<void>((r) => on.run(undefined, () => later(r, ms)))
const pass = async (ms: number) => {
  await settle()
  const end = now + ms
  for (let steps = 0; ; steps++) {
    if (steps > 10_000) throw new Error("it goes round in circles")
    let next: Timer | undefined
    for (const t of timers)
      if (t.at <= end && (!next || t.at < next.at)) next = t
    if (!next) break
    now = Math.max(now, next.at)
    timers = timers.filter((t) => t !== next)
    if (next.page?.load !== next.load) continue
    on.run(next.page, next.fn)
    await settle()
  }
  now = end
}

/** Every page has the modules for itself. */
const modules: (typeof import("./open-drawings"))[] = []
beforeAll(async () => {
  for (let i = 0; i < 3; i++) {
    vi.resetModules()
    modules.push(await import("./open-drawings"))
  }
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

const versions = new Map<string, number>()
const versionOf = (draw: Draw) => {
  const key = draw.join()
  if (!versions.has(key)) versions.set(key, versions.size)
  return versions.get(key)!
}
const toJson = (draw: Draw) => JSON.stringify({ elements: draw })
const fromJson = (json: string): Draw => JSON.parse(json).elements

async function play(seed: number, options: Options) {
  const { device, trouble, oldTab, interviewer, handsOff } = options
  const { pages: many = 1, tabs, eachMakesIt, rule = true } = options
  let s = (seed * 2654435761) >>> 0
  const random = () =>
    (s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 2 ** 32
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)]

  const log: string[] = []
  const say = (what: string) => log.push(`${(now / 1000).toFixed(1)}s ${what}`)
  let problem: string | null = null
  const wrong = (what: string) => (problem ??= what)

  now = 0
  timers = []
  versions.clear()
  let full = false
  let wasFull = false
  let loses = false
  let up = true
  let down = true
  let delay = pick([50, 4000])
  let edits = 0
  let copies = false
  let excused = false

  const convex = memoryConvex()
  const shared = new Map<string, string>()
  const pages = Array.from({ length: many }, (_, n): Page => ({
    n,
    load: ++ids,
    browser: tabs ? shared : new Map(),
    owners: modules[n],
    screen: null,
    interview: null,
    making: false,
    changing: false,
  }))
  const here = () => on.getStore()!
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => here().browser.get(k) ?? null,
    removeItem: (k: string) => void here().browser.delete(k),
    setItem: (k: string, v: string) => {
      if (full) throw new Error("quota")
      here().browser.set(k, v)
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
  const talk = { _id: "talk", ownerId: "me", projectId: "d" } as object
  if (interviewer)
    convex.interviews.set("talk", {
      ...talk,
      status: "awaiting_answer",
      turns: [],
    })
  const interview = () =>
    (convex.interviews.get("talk") as unknown as Interview | undefined) ?? null
  const contentOf = (id: string) => {
    const file = convex.files.get(convex.projects.get(id)?.sceneFileId ?? "")
    return file === undefined ? null : fromJson(file)
  }
  const copyIn = (page: Page, id: string) =>
    on.run(page, () => fromJson(readMirror(id)?.json ?? '{"elements":[]}'))
  const everywhere = () =>
    new Set([...convex.projects.keys()].flatMap((id) => contentOf(id) ?? []))

  const had = new Set<string>()
  /** Deleted or undone by the person, or replaced by a tab that knows no better. */
  const given = new Set<string>()

  /** What the last turn of an interview changes, and whether that was decided. */
  const changeIn = (talk: Interview | null) => {
    const turn = talk?.turns.at(-1)
    return turn?.role === "assistant" && turn.kind === "question" && turn.change
      ? { name: turn.change, applied: turn.applied, turns: talk!.turns.length }
      : null
  }
  const check = () => {
    const files = [...convex.projects.values()].flatMap(
      (p) => p.sceneFileId ?? []
    )
    if (files.some((f) => !convex.files.has(f))) wrong("a drawing has no file")
    if (new Set(files).size < files.length) wrong("two drawings share a file")
    const there = everywhere()
    for (const e of had)
      if (!there.has(e) && !given.has(e)) wrong(`the server lost ${e}`)
    for (const id of convex.projects.keys()) {
      const made = (contentOf(id) ?? []).filter((e) => e[0] === "i")
      if (new Set(made).size < made.length) wrong(`${id} has a change twice`)
    }
    if (eachMakesIt) return
    for (const turn of interview()?.turns ?? [])
      if (
        turn.role === "assistant" &&
        turn.kind === "question" &&
        turn.change
      ) {
        if (turn.applied && !had.has(turn.change))
          wrong(`the interview says that ${turn.change} was made`)
        if (!turn.applied && contentOf("d")?.includes(turn.change))
          wrong(`the interview says that ${turn.change} was not made`)
      }
  }
  /** Every page hears of it, each at its own moment. */
  const tell = () => {
    check()
    for (const page of pages) {
      const { load } = page
      void overNetwork(pick([0, 20, 300])).then(() => {
        if (page.load === load) on.run(page, () => hear(page))
      })
    }
  }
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
    tell()
    return saved
  }
  const gone = () => new Promise<never>(() => {})
  /** A request of a page: it waits for the connection, and outlives its page. */
  const send = async <T>(ask: () => Promise<T>): Promise<T> => {
    const page = here()
    const { load } = page
    while (!up) {
      await overNetwork(1000)
      if (page.load !== load) return gone()
    }
    await overNetwork(delay)
    const answer = await ask()
    // The answer comes after the news of it, but the screen may be later.
    await overNetwork(pick([0, 40]))
    if (page.load !== load) return gone()
    if (!loses || random() < 0.5) return answer
    say("and the answer was lost")
    throw new Error("lost")
  }

  /** What was drawn here, and may not be lost. */
  const drawn = new Set<string>()

  const ownerOf = (page: Page, id: string) =>
    page.owners.openDrawings.get<Autosave<Draw, Draw>>(id, () => {
      const { load } = page
      return createAutosave<Draw, Draw>({
        id,
        version: versionOf,
        toJson,
        toScene: (d) => d,
        hash: async (d) => d.filter((e) => e[0] !== "c").join(),
        upload: async (json) => {
          await overNetwork(delay)
          if (page.load !== load) return gone()
          if (!up) throw new Error("offline")
          return convex.store(json)
        },
        commit: ({ file, basedOn }) =>
          send(() => commit(`page ${page.n}`, id, file, basedOn)),
        isGone: (err) =>
          (err as { data?: { code: string } }).data?.code === "not_found",
        mirror: {
          keep: (to, json, basedOn) =>
            writeMirror(to, { json, basedOn, dirty: true, savedAt: now }),
          note: noteMirror,
          confirm: confirmMirror,
          clear: clearMirror,
        },
        onRescued: page.owners.openDrawings.rescued,
        onSettled: page.owners.openDrawings.release,
      })
    })

  const open = (page: Page, id: string) =>
    on.run(page, () => {
      const owner = ownerOf(page, id)
      const mine: Screen = { id, owner, draw: null, left: false }
      page.screen = mine
      page.owners.openDrawings.keep(id, owner)
      owner.resume((draw) => {
        say(`page ${page.n} puts ${draw.join(" ")} on the canvas`)
        return (mine.draw = draw)
      })
      owner.setBusy(true)
      owner.serverHas(convex.projects.get(id)?.sceneFileId ?? null)
      say(`page ${page.n} opened ${id}`)
      type Server = { sceneFileId?: string; sceneUrl: string | null }
      const load = async (held?: ReturnType<typeof owner.held>) => {
        const loaded = await keepLoading(
          async () => {
            const project = await convex.run<Server | null>(get, { id })
            if (!project) return null
            return held === undefined
              ? loadSaved(id, project)
              : loadScene(id, project, held)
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
        say(`page ${page.n} shows ${draw.join(" ") || "nothing"}`)
        owner.prime(draw, dirty, basedOn)
      }
      // As the canvas does when the server has a version that was never here.
      let loading = false
      const follow = async () => {
        if (loading || !mine.draw || !owner.getState().outdated) return
        loading = true
        const loaded = await load()
        loading = false
        if (loaded && owner.getState().outdated) show(loaded)
        else void follow()
      }
      owner.subscribe(() => void follow())
      void load(owner.held()).then((loaded) => {
        if (!loaded) return
        show(loaded)
        owner.setBusy(false)
        void follow()
      })
      hear(page)
    })

  const hear = (page: Page) => {
    const { screen } = page
    if (!screen) return
    screen.owner.serverHas(convex.projects.get(screen.id)?.sceneFileId ?? null)
    page.interview = interview() && structuredClone(interview())
    void makeWhatIsAsked(page, screen)
  }
  // As the panel does when a question with a change arrives.
  const makeWhatIsAsked = async (page: Page, screen: Screen) => {
    const change = changeIn(page.interview)
    if (!change || change.applied !== undefined || screen.id !== "d") return
    if (page.making) return
    page.making = true
    const first = askedHere("talk", change.turns)
    await new Promise<void>((r) => later(r, first || eachMakesIt ? 0 : 2000))
    const isOver = () => {
      const last = changeIn(page.interview)
      return (
        screen.left ||
        last?.turns !== change.turns ||
        last.applied !== undefined
      )
    }
    if (eachMakesIt) {
      if (screen.draw && !isOver()) {
        screen.draw = [...screen.draw, change.name]
        screen.owner.edited(screen.draw)
        await overNetwork(delay)
        const turns = interview()!.turns.map((t) =>
          "change" in t && t.change === change.name
            ? { ...t, applied: true }
            : t
        )
        convex.interviews.set("talk", { ...talk, ...interview(), turns })
        tell()
      }
    } else
      await makeChange({
        owner: watched(page, screen.owner),
        make: (draw) => [...draw, change.name],
        commit: (save) => commitChange(page, change.turns, true, save),
        isOver,
      })
    page.making = false
    if (page.screen && page.screen !== screen) hear(page)
  }
  const commitChange = (
    page: Page,
    turns: number,
    made: boolean,
    save: { file: string; from: string | null }
  ) =>
    send(async () => {
      const taken = await convex.run<boolean>(changeDrawing, {
        id: "talk",
        turnIndex: turns - 1,
        made,
        from: save.from,
        storageId: save.file,
        sceneHash: "",
        graph: "",
      })
      const what = made ? "changes" : "undoes a change of"
      say(
        `page ${page.n} ${what} d: ${taken ? contentOf("d")?.join(" ") : "no"}`
      )
      if (taken) contentOf("d")!.forEach((e) => had.add(e))
      tell()
      return taken
    })

  const leave = (page: Page) =>
    on.run(page, () => {
      if (!page.screen) return
      page.screen.left = true
      page.screen.owner.close()
      page.screen = null
    })
  const forget = (page: Page) => {
    for (const id of convex.projects.keys())
      page.owners.openDrawings.release(id)
  }
  const reload = (page: Page) => {
    say(`page ${page.n} reloads`)
    on.run(page, () => page.screen?.owner.persist())
    const safe = everywhere()
    for (const id of convex.projects.keys())
      for (const e of copyIn(page, id)) safe.add(e)
    for (const other of pages)
      if (other !== page)
        for (const id of convex.projects.keys())
          for (const e of [
            ...copyIn(other, id),
            ...(other.screen?.draw ?? []),
            ...heldBy(other, id),
          ])
            safe.add(e)
    for (const e of drawn)
      if (!safe.has(e) && !given.has(e)) {
        if (!wasFull) wrong(`reloading lost ${e}`)
        drawn.delete(e)
      }
    // Known: a change may still arrive after the page that sent it is gone. What
    // is drawn in that moment does not have it, and is kept apart.
    if (page.changing) excused = true
    forget(page)
    const id = page.screen?.id ?? home()
    if (page.screen) page.screen.left = true
    page.load = ++ids
    page.making = page.changing = false
    open(page, id)
  }
  const watched = (page: Page, owner: Autosave<Draw, Draw>) => ({
    ...owner,
    change: (async (...args) => {
      page.changing = true
      const { load } = page
      try {
        return await owner.change(...args)
      } finally {
        if (page.load === load) page.changing = false
      }
    }) as typeof owner.change,
  })
  const heldBy = (page: Page, id: string) => {
    const nobody = { held: () => null, discard: () => {} }
    type Holder = Pick<Autosave<Draw, Draw>, "held" | "discard">
    const held = page.owners.openDrawings.get<Holder>(id, () => nobody).held()
    return held ? fromJson(held.json) : []
  }
  /** What `/` opens. */
  const home = () => {
    if (!convex.projects.size) put(`new${++edits}`)
    return [...convex.projects.keys()][0]
  }
  const duplicate = () => {
    const page = pick(pages)
    if (!page.screen?.draw || convex.projects.size >= 10) return
    const id = `copy${++edits}`
    say(`page ${page.n} duplicated as ${id}`)
    put(id)
    const json = toJson(page.screen.draw)
    on.run(page, () =>
      writeMirror(id, { json, basedOn: [null], dirty: true, savedAt: now })
    )
    leave(page)
    open(page, id)
  }
  const remove1 = async () => {
    const id = pick([...convex.projects.keys()])
    // The interview goes with its drawing; there is no other one here.
    if (!id || (interviewer && id === "d")) return
    say(`deleted ${id}`)
    for (const page of pages)
      for (const e of [
        ...(contentOf(id) ?? []),
        ...copyIn(page, id),
        ...heldBy(page, id),
        ...(page.screen?.id === id ? (page.screen.draw ?? []) : []),
      ])
        given.add(e)
    await convex.run(remove, { id })
    for (const page of pages) {
      on.run(page, () => page.owners.discardDrawing(id))
      if (page.screen?.id !== id) continue
      leave(page)
      open(page, home())
    }
  }
  const ask = async () => {
    if (interview()?.status !== "awaiting_answer") return
    const page = pick(pages)
    const turns = interview()!.turns.length
    const args = { id: "talk" }
    on.run(page, () => askingFor("talk", turns + 2))
    await convex.run(submitAnswer, { ...args, answer: "yes" })
    const change = `i${++edits}`
    say(`asked on page ${page.n}; the interviewer wants ${change}`)
    const turn = { role: "assistant", kind: "question", change, ops: [{}] }
    await convex.run(appendAssistantTurn, { ...args, turn })
    tell()
  }
  const undo = async () => {
    const page = pick(pages)
    const change = changeIn(page.interview)
    const { screen } = page
    if (!change?.applied || screen?.id !== "d" || !screen.draw) return
    if (!screen.draw.includes(change.name)) return
    say(`page ${page.n} undoes ${change.name}`)
    given.add(change.name)
    const end = now + 15_000
    void on.run(page, () =>
      makeChange({
        owner: watched(page, screen.owner),
        make: (draw) => draw.filter((e) => e !== change.name),
        commit: (save) => commitChange(page, change.turns, false, save),
        isOver: () => now > end || screen.left,
      })
    )
  }

  let other = { draw: ["a0"], file: start }
  const look = () => {
    const file = convex.projects.get("d")?.sceneFileId as string | undefined
    if (file) other = { draw: contentOf("d")!, file }
  }
  let old = ["a0"]

  const acts: [number, () => unknown][] = [
    [8, () => pass(pick([40, 100, 800, 1600, 3100, 11000]))],
    [
      handsOff ? 1 : 3,
      () => {
        const page = pick(pages)
        if (!page.screen)
          return open(page, pick([...convex.projects.keys(), home()]))
        say(`page ${page.n} left`)
        leave(page)
      },
    ],
    [1, () => reload(pick(pages))],
    [
      1,
      () => {
        const page = pick(pages)
        on.run(page, () => page.screen?.owner.persist())
      },
    ],
  ]
  if (!handsOff)
    acts.push(
      [
        8,
        () => {
          const page = pick(pages)
          const { screen } = page
          if (!screen?.draw) return
          const edit = `${random() < 0.3 ? "c" : "a"}${++edits}`
          const draw = (screen.draw = [...screen.draw, edit])
          drawn.add(edit)
          say(`page ${page.n} draws ${edit}`)
          on.run(page, () => {
            screen.owner.edited(draw)
            if (random() < 0.8) return
            // In the middle of the next shape for a while.
            screen.owner.setBusy(true)
            // A canvas that is gone says nothing more.
            later(() => screen.left || screen.owner.setBusy(false), 2500)
          })
        },
      ],
      [0.5, duplicate],
      [0.4, remove1]
    )
  if (interviewer) acts.push([2, ask], [0.5, undo])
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
  if (device)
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

  const isShown = (page: Page) => {
    const { id, draw } = page.screen!
    const shown = draw?.join(" ")
    const there = contentOf(id)?.join(" ") ?? ""
    if (shown !== there)
      wrong(`page ${page.n} shows ${shown}, the server has in ${id}: ${there}`)
  }

  for (const page of pages) open(page, "d")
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
    for (const page of pages) if (!page.screen) open(page, home())
    await pass(60_000)
    pages.forEach(isShown)
    for (const page of pages) {
      const unsaved = [...convex.projects.keys()].filter((id) =>
        on.run(page, () => readMirror(id)?.dirty)
      )
      for (const id of [...unsaved, home()]) {
        leave(page)
        open(page, id)
        await pass(60_000)
        isShown(page)
      }
    }
    const waiting = changeIn(interview())
    if (waiting && waiting.applied === undefined)
      wrong(`${waiting.name} is still waiting`)
    const there = everywhere()
    for (const e of drawn)
      if (!there.has(e) && !given.has(e)) wrong(`${e} is nowhere`)
  }
  for (const page of pages) {
    leave(page)
    forget(page)
  }
  return { seed, problem, log, copies: copies && (handsOff || !excused) }
}

const RUNS = Number(process.env.SAVING_RUNS ?? 500)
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

test.each<[string, Options]>([
  ["one device", {}],
  ["one device, an interviewer", { interviewer: true }],
  [
    "two devices, nobody draws",
    { pages: 2, interviewer: true, handsOff: true },
  ],
  [
    "three tabs of one browser, nobody draws",
    { pages: 3, tabs: true, interviewer: true, handsOff: true },
  ],
])(
  "%s, a working network: nothing is lost, and no second drawing",
  async (_, options) => {
    const r = await playAll(options)
    expect(r.broken, told(r.first)).toBe(0)
    expect(r.copied, told(r.copy)).toBe(0)
  },
  MINUTE
)

test.each<[string, Options]>([
  ["one device", { trouble: true }],
  ["one device, an interviewer", { trouble: true, interviewer: true }],
  [
    "two devices, nobody draws",
    { pages: 2, trouble: true, interviewer: true, handsOff: true },
  ],
])(
  "%s, a failing network and a full browser: nothing is lost",
  async (_, options) => {
    const r = await playAll(options)
    expect(r.broken, told(r.first)).toBe(0)
  },
  MINUTE
)

test.each<[string, Options]>([
  ["a device", { device: true }],
  ["a page", { pages: 2 }],
  ["a page, an interviewer", { pages: 2, interviewer: true }],
  ["a page, a device", { pages: 2, device: true, trouble: true }],
  [
    "a page, an interviewer, trouble",
    { pages: 2, interviewer: true, trouble: true },
  ],
  ["an old tab, trouble", { device: true, oldTab: true, trouble: true }],
])(
  "one page and %s draw: nothing is lost",
  async (_, options) => {
    const r = await playAll(options)
    expect(r.broken, told(r.first)).toBe(0)
    expect(r.copied).toBeGreaterThan(0)
  },
  MINUTE
)

// 01db032: with an interview open twice, every page made the change and saved
// it, and a second drawing appeared although nobody drew.
test("when each page makes the interviewer's change, there are two drawings", async () => {
  const options = { pages: 2, interviewer: true, handsOff: true }
  const r = await playAll({ ...options, eachMakesIt: true }, 100)
  expect(r.copied).toBeGreaterThan(50)
})

// be085a0: the last save won, whatever it replaced. Without the rule these
// sequences find that, so the tests above can fail.
test("without the rule on the server, two devices lose work", async () => {
  const r = await playAll({ device: true, rule: false }, 100)
  expect(r.broken).toBeGreaterThan(50)
  expect(r.first.problem).toMatch(/the server lost/)
})
