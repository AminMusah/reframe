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
import { appendAssistantTurn, rewind, submitAnswer } from "@/convex/interviews"
import { memoryConvex } from "@/convex/memory.fake"
import { get, remove, saveScene } from "@/convex/projects"

import { createAutosave, saveLeftWork, type Autosave } from "./autosave"
import { fakeBrowser } from "./browser.fake"
import { canMake, changeAsked, changeOf, isSame } from "./interviewer-change"
import type { BasedOn, SceneStore, Work } from "./scene-store"

/**
 * Plays random sequences of what people, the interviewer and networks do
 * against the real code that saves: the owner of unsaved work, the copies in the
 * browser, loading, which page makes the interviewer's change and when, and the
 * functions on the server. It knows nothing about how they work, and checks only
 * what was promised:
 *
 * 1. What the server had once stays in one of the drawings, until someone
 *    deletes or undoes it or a tab from before the rule replaces it.
 * 2. Whatever was drawn ends up in a drawing, unless it was deleted, or the
 *    page was closed when the browser had had no room to keep it.
 * 3. In the end every open page shows what the server has, by itself.
 * 4. Every drawing has a file, and a file has one drawing.
 * 5. One person who draws in one place on a working network never gets a second
 *    drawing, wherever else it is open; and nobody does who does not draw, but
 *    for a change that 7 keeps.
 * 6. A change by the interviewer is in a drawing once or not at all, at every
 *    moment as the interview says, and in the end none is left waiting. Also
 *    after going back to an earlier question, where the interviewer says the
 *    same words again.
 * 7. A change that was there when the interview went on is kept as 2 says: the
 *    interviewer has been told of it.
 *
 * Known, and about one in two thousand of these: a tab takes over what another
 * left, and someone draws in a third that shows the version before it. That is
 * drawing in two places. And about one in a thousand: a page is closed while it
 * saves a change, someone goes back to before that change, and a newer version
 * comes. Whether the drawing got the change went with its turn, so it is kept,
 * and there is a second drawing that nobody needs. Nothing is lost by either.
 *
 * The canvas is as the real one where it matters: it fills in what a drawing
 * lacks when that is loaded, and Undo puts back all that was there before.
 */
type Options = {
  /** Pages with the same drawing open, each on a device of its own. Or tabs. */
  pages?: number
  tabs?: boolean
  /** On how many of them is drawn, answered and undone; all by default. */
  active?: number
  /** Nobody draws or undoes; people only look, answer, reload and leave. */
  handsOff?: boolean
  /** An interviewer asks, and changes the drawing. */
  interviewer?: boolean
  /**
   * 01db032: every page made the change, not only the one that was asked. Nobody
   * goes back then: of a turn that is gone, the server cannot tell whether
   * another page has saved its change.
   */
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
 * and "i…" is by the interviewer. One with a "?" lacks what the canvas fills in.
 */
type Draw = string[]
type Saved = { id: string; name: string; dropped?: true } | null
type Interview = Doc<"interviews">
/** What a turn wants in the drawing. Its words are always the same. */
const wanted = (turn: object) => (turn as { change: string }).change
const filledIn = (draw: Draw) => draw.map((e) => e.replace("?", ""))

type Left = { json: string; basedOn?: BasedOn } & Partial<Work>

const immediately = setImmediate
const settle = () => new Promise((r) => immediately(r))

type Screen = {
  id: string
  owner: Autosave<Draw, Draw>
  /** What the canvas holds, once it has loaded. */
  draw: Draw | null
  left: AbortController
}
/** What one page of the app has for itself; a reload begins another one. */
type Page = {
  n: number
  /** Another number after a reload. */
  load: number
  browser: ReturnType<typeof fakeBrowser>
  tab: ReturnType<ReturnType<typeof fakeBrowser>["open"]>
  owners: typeof import("./open-drawings")
  screen: Screen | null
  /** As this page heard it last. */
  interview: Interview | null
  /** What the panel remembers of the change it made. */
  made: { of: ReturnType<typeof changeOf>; what: string; before: Draw } | null
  /** What it waits for to make the next one. */
  waits: { for: string; over: AbortController } | null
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
const fromJson = (json: string): Draw => filledIn(JSON.parse(json).elements)

async function play(seed: number, options: Options) {
  const { device, trouble, oldTab, interviewer, handsOff } = options
  const { pages: many = 1, tabs, eachMakesIt, rule = true } = options
  const { active = many } = options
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
  /** From then on nothing larger than what is there already fits. */
  const fill = (now: boolean) => {
    full = now
    for (const { browser } of pages)
      browser.state.limit = full ? browser.used() : Infinity
  }
  let wasFull = false
  let loses = false
  let up = true
  let down = true
  let delay = pick([50, 4000])
  let edits = 0
  let copies = false
  /** One of them without anything that had to be kept. */
  let needless = false
  /** Changes that were there when the interview went on. */
  const told = new Set<string>()

  const convex = memoryConvex()
  const enter = (page: Page) => {
    const load = (page.load = ++ids)
    page.tab = page.browser.open(page.tab?.session, (then) => {
      if (page.load === load) on.run(page, then)
    })
    page.made = page.waits = null
  }
  const shared = fakeBrowser()
  const pages = Array.from({ length: many }, (_, n) => {
    const browser = tabs ? shared : fakeBrowser()
    const page = { n, browser, owners: modules[n] } as Page
    page.screen = page.interview = null
    enter(page)
    return page
  })
  const active1 = () => pick(pages.slice(0, active))
  const here = () => on.getStore()!
  const storage = () => here().browser.storage
  vi.stubGlobal(
    "localStorage",
    new Proxy({} as Storage, {
      ownKeys: () => Object.keys(storage()),
      getOwnPropertyDescriptor: (_, key) =>
        Object.getOwnPropertyDescriptor(storage(), key),
      get: (_, key) =>
        key === "setItem"
          ? (k: string, v: string) =>
              here().tab.writing(() => storage().setItem(k, v))
          : storage()[key as keyof Storage],
    })
  )
  vi.stubGlobal("fetch", async (file: string) => {
    if (!down) throw new Error("offline")
    const text = convex.files.get(file)
    return { ok: text !== undefined, text: async () => text }
  })
  const start = convex.store(toJson(["a0?"]))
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
  const isInD = (e: string) => !!contentOf("d")?.includes(e)
  /** Unsaved work in the browser of that page, whoever's it is. */
  const copiesIn = (page: Page, id: string): Draw[] =>
    Object.entries(page.browser.storage)
      .filter(([k]) => k.startsWith(`reframe:scene:${id}:`))
      .map(([, copy]) => fromJson(JSON.parse(copy).json))
  const everywhere = () =>
    new Set([...convex.projects.keys()].flatMap((id) => contentOf(id) ?? []))

  const had = new Set<string>()
  /** Deleted or undone by the person, or replaced by a tab that knows no better. */
  const given = new Set<string>()
  /** Changes that were in the drawing and are not any more. */
  const been = new Set<string>()
  const undone = new Set<string>()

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
    for (const turn of interview()?.turns ?? []) {
      if (oldTab || turn.role !== "assistant" || turn.kind !== "question")
        continue
      const { applied } = turn
      const text = wanted(turn)
      const isThere = !!contentOf("d")?.includes(text)
      if (!!applied !== isThere)
        wrong(`the interview says of ${text}: ${applied}`)
      if (isThere) been.add(text)
      else if (been.has(text)) undone.add(text)
      if (undone.has(text) && isThere) wrong(`${text} came back`)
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
    basedOn?: BasedOn,
    work?: Work
  ) => {
    if (!basedOn)
      for (const e of contentOf(id) ?? [])
        if (!fromJson(convex.files.get(storageId)!).includes(e)) given.add(e)
    const before = new Set(convex.projects.keys())
    const saved = await convex.run<Saved>(saveScene, {
      id,
      storageId,
      sceneHash: "",
      ...(rule && basedOn && { basedOn }),
      ...work,
    })
    if (!saved) say(`${who}: no room`)
    else {
      const content = contentOf(saved.id)
      const known = before.has(saved.id)
      say(`${who} saved ${content?.join(" ")} in ${saved.id} as ${storageId}`)
      if (!known) {
        copies = true
        needless ||= !content?.some((e) => told.has(e) && !isInD(e))
      }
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

  const ownerOf = (
    page: Page,
    id: string,
    mirror: ReturnType<SceneStore["copiesOf"]>,
    onSettled: (id: string) => void
  ) => {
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
      commit: ({ file, basedOn, drawn, decided }) =>
        send(() =>
          commit(`page ${page.n}`, id, file, basedOn, { drawn, decided })
        ),
      isGone: (err) =>
        (err as { data?: { code: string } }).data?.code === "not_found",
      mirror,
      onRescued: page.owners.openDrawings.rescued,
      onSettled,
    })
  }

  const open = (page: Page, id: string) =>
    on.run(page, () => {
      const { store } = page.tab
      const { openDrawings } = page.owners
      const owner = openDrawings.get<Autosave<Draw, Draw>>(id, () =>
        ownerOf(page, id, store, openDrawings.release)
      )
      const left = new AbortController()
      const mine: Screen = { id, owner, draw: null, left }
      page.screen = mine
      openDrawings.keep(id, owner)
      owner.resume({
        read: () => mine.draw!,
        show: (draw) => (mine.draw = filledIn(draw)),
      })
      owner.setBusy(true)
      const saveLeft = (
        { json, basedOn, drawn = true, decided = [] }: Left,
        of: string
      ) => {
        say(`page ${page.n} saves what another one left`)
        return saveLeftWork(
          (onSettled) => ownerOf(page, id, store.copiesOf(of), onSettled),
          [JSON.parse(json).elements, true, basedOn, { drawn, decided }],
          left.signal
        )
      }
      store.watchOthers(id, saveLeft, left.signal)
      owner.serverHas(convex.projects.get(id)?.sceneFileId ?? null)
      say(`page ${page.n} opened ${id}`)
      type Server = { sceneFileId?: string; sceneUrl: string | null }
      const load = async <Loaded>(
        from: (project: Server) => Promise<Loaded | null>
      ) => {
        const loaded = await keepLoading(
          async () => {
            const project = await convex.run<Server | null>(get, { id })
            return project && from(project)
          },
          () => left.signal.aborted,
          () => {}
        )
        await new Promise<void>((r) => later(r, pick([0, 0, 600])))
        return left.signal.aborted ? null : loaded
      }
      const drawingOf = (loaded: { data: unknown }) =>
        ((loaded.data as { elements: Draw } | null)?.elements ?? []).slice()
      // As the canvas does when the server has a version that was never here.
      let loading = false
      const follow = async () => {
        if (loading || !mine.draw || !owner.getState().outdated) return
        loading = true
        const loaded = await load((project) => loadSaved(id, project, store))
        loading = false
        if (!loaded || !owner.getState().outdated) return void follow()
        mine.draw = filledIn(drawingOf(loaded))
        say(`page ${page.n} follows: ${mine.draw.join(" ")}`)
        owner.replaced(mine.draw, loaded.basedOn)
        page.made = null
        panel(page)
      }
      owner.subscribe(() => {
        void follow()
        panel(page)
      })
      const held = owner.held()
      void load((project) => loadScene(id, project, held, store)).then(
        (loaded) => {
          if (!loaded) return
          const draw = drawingOf(loaded)
          owner.prime(draw, loaded.dirty, loaded.basedOn, loaded.work)
          mine.draw = filledIn(draw)
          say(`page ${page.n} shows ${mine.draw.join(" ") || "nothing"}`)
          owner.edited(mine.draw)
          owner.setBusy(false)
        }
      )
      hear(page)
    })

  const hear = (page: Page) => {
    const { screen } = page
    if (!screen) return
    screen.owner.serverHas(convex.projects.get(screen.id)?.sceneFileId ?? null)
    page.interview = interview() && structuredClone(interview())
    panel(page)
  }
  /** As the panel does, each time something changed. */
  const panel = (page: Page) => {
    const { screen, interview, made } = page
    const asked = screen?.id === "d" ? changeAsked(interview) : null
    const isMine = !!asked && made?.of.turn === asked.id
    const ready = screen?.owner.getState().ready && !isMine
    const waitsFor = asked && ready ? `${asked.id} ${page.load}` : ""
    if (waitsFor === (page.waits?.for ?? "")) return
    page.waits?.over.abort()
    page.waits = null
    if (!asked || !waitsFor) return
    const over = new AbortController()
    page.waits = { for: waitsFor, over }
    const { store } = page.tab
    const request = interview!.askedBy ?? asked.id
    const isAsked = eachMakesIt
      ? Promise.resolve(true)
      : store.askedHere("d", request, over.signal)
    const of = changeOf("talk", asked)
    void isAsked.then((mine) => {
      if (mine && !over.signal.aborted) later(() => make(page, of))
    })
  }
  const make = (page: Page, of: ReturnType<typeof changeOf>) => {
    const { screen, interview } = page
    if (!screen || !canMake(screen.owner, interview, of)) return
    const what = wanted(changeAsked(interview)!.turn)
    const before = screen.draw!
    const add = (draw: Draw) => [...draw, `${what}?`]
    say(`page ${page.n} makes ${what}`)
    page.made = { of, what, before }
    screen.owner.change(add, { ...of, made: true })
  }

  const leave = (page: Page) =>
    on.run(page, () => {
      if (!page.screen) return
      page.screen.left.abort()
      page.screen.owner.close()
      page.screen = page.made = null
      panel(page)
    })
  const forget = (page: Page) => {
    for (const id of convex.projects.keys())
      page.owners.openDrawings.release(id)
  }
  const reload = (page: Page) => {
    say(`page ${page.n} reloads`)
    on.run(page, () => page.screen?.owner.persist())
    const safe = everywhere()
    for (const other of pages)
      for (const id of convex.projects.keys())
        for (const e of [
          ...copiesIn(other, id).flat(),
          ...(other === page
            ? []
            : [...(other.screen?.draw ?? []), ...heldBy(other, id)]),
        ])
          safe.add(e)
    for (const e of drawn)
      if (!safe.has(e) && !given.has(e)) {
        if (!wasFull) wrong(`reloading lost ${e}`)
        drawn.delete(e)
      }
    // No room either to note that the interview went on from it.
    const there = everywhere()
    if (full) for (const e of told) if (!there.has(e)) drawn.delete(e)
    forget(page)
    const id = page.screen?.id ?? home()
    page.screen = null
    page.tab.die()
    enter(page)
    open(page, id)
  }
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
    const page = active1()
    if (!page.screen?.draw || convex.projects.size >= 10) return
    const id = `copy${++edits}`
    say(`page ${page.n} duplicated as ${id}`)
    put(id)
    const json = toJson(page.screen.draw)
    const work = { drawn: true, decided: [] }
    on.run(page, () => page.tab.store.keep(id, json, [null], work))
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
        ...copiesIn(page, id).flat(),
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
    const page = active1()
    if (page.screen?.id !== "d") return
    const { turns } = interview()!
    // Back to one of the earlier questions; the first answer follows none.
    const answers = turns.flatMap((t, i) => (t.role === "user" && i ? [i] : []))
    if (answers.length && !eachMakesIt && random() < 0.4) {
      const turnIndex = pick(answers)
      say(`page ${page.n} goes back to turn ${turnIndex - 1}`)
      await convex.run(rewind, { id: "talk", turnIndex })
    }
    // What the page has counts too while it is still loading.
    for (const e of [...(page.screen.draw ?? []), ...heldBy(page, "d")])
      if (e[0] === "i") {
        told.add(e)
        drawn.add(e)
      }
    const askedBy = on.run(page, () => {
      page.screen!.owner.wentOn()
      return page.tab.store.asking("d")
    })
    await convex.run(submitAnswer, { id: "talk", answer: "yes", askedBy })
    const change = `i${++edits}`
    say(`asked on page ${page.n}; the interviewer wants ${change}`)
    const words = { role: "assistant", kind: "question", text: "Done?" }
    const turn = { ...words, change, ops: [{}] }
    await convex.run(appendAssistantTurn, { id: "talk", turn, askedBy })
    tell()
  }
  const undo = () => {
    const page = active1()
    const { screen, made } = page
    if (!screen?.draw || !made) return
    const asked = changeAsked(page.interview)
    if (!asked || !isSame(made.of, changeOf("talk", asked))) return
    say(`page ${page.n} undoes ${made.what}`)
    // As on `master`: with what was drawn since the change.
    for (const e of screen.draw) if (!made.before.includes(e)) given.add(e)
    page.made = null
    on.run(page, () =>
      screen.owner.change(() => made.before, { ...made.of, made: false })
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
          const page = active1()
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
            later(() => {
              if (!screen.left.signal.aborted) screen.owner.setBusy(false)
            }, 2500)
          })
        },
      ],
      [0.5, duplicate],
      [0.4, remove1]
    )
  if (interviewer) acts.push([2, ask], [handsOff ? 0 : 1, undo])
  if (trouble)
    acts.push(
      [1, () => say(`uploads ${(up = !up) ? "work" : "fail"}`)],
      [1, () => say(`downloads ${(down = !down) ? "work" : "fail"}`)],
      [
        1,
        () => {
          fill(!full)
          say(`browser storage ${full ? "full" : "free"}`)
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
          const draw = [...other.draw, `${pick(["a", "c"])}${++edits}x?`]
          const file = convex.store(toJson(draw))
          const saved = await commit("other device", "d", file, [other.file])
          if (saved?.id === "d") other = { draw: filledIn(draw), file }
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
    loses = false
    fill(false)
    delay = 50
    for (const page of pages) if (!page.screen) open(page, home())
    await pass(60_000)
    pages.forEach(isShown)
    for (const page of pages) {
      const unsaved = [...convex.projects.keys()].filter(
        (id) => copiesIn(page, id).length
      )
      for (const id of [...unsaved, home()]) {
        leave(page)
        open(page, id)
        await pass(60_000)
        isShown(page)
      }
    }
    for (const page of pages)
      for (const id of convex.projects.keys())
        if (copiesIn(page, id).length) wrong(`${id} is still unsaved here`)
    const waiting = changeAsked(interview())
    if (waiting && waiting.turn.applied === undefined) {
      // This browser had no room to note where the answer was given.
      if (!wasFull) wrong(`${wanted(waiting.turn)} is still waiting`)
      // Somebody presses the button that is there then.
      leave(pages[0])
      open(pages[0], "d")
      await pass(60_000)
      on.run(pages[0], () => make(pages[0], changeOf("talk", waiting)))
      await pass(60_000)
      if (changeAsked(interview())?.turn.applied !== true)
        wrong(`${wanted(waiting.turn)} cannot be made`)
    }
    const there = everywhere()
    for (const e of drawn)
      if (!there.has(e) && !given.has(e)) wrong(`${e} is nowhere`)
  }
  for (const page of pages) {
    leave(page)
    forget(page)
  }
  return { seed, problem, log, copies, needless }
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
  const needless = results.filter((r) => r.needless)
  return {
    broken: broken.length,
    copied: copied.length,
    needless: needless.length,
    first: shortest(broken),
    copy: shortest(needless),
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
    "two devices, one person who draws on one",
    { pages: 2, active: 1, interviewer: true },
  ],
  [
    "three tabs of one browser, one person who draws in one",
    { pages: 3, tabs: true, active: 1, interviewer: true },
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
    expect(r.needless, told(r.copy)).toBe(0)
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
  ["two more tabs", { pages: 3, tabs: true, interviewer: true }],
  [
    "two more tabs, trouble",
    { pages: 3, tabs: true, interviewer: true, trouble: true },
  ],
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
// it, and a second drawing appeared although nobody drew. Now the server alone
// would prevent that.
test("even when each page makes the change, it is there once", async () => {
  const options = { pages: 2, interviewer: true, handsOff: true }
  const r = await playAll({ ...options, eachMakesIt: true })
  expect(r.broken, told(r.first)).toBe(0)
  expect(r.needless, told(r.copy)).toBe(0)
}, 60_000)

// be085a0: the last save won, whatever it replaced. Without the rule these
// sequences find that, so the tests above can fail.
test("without the rule on the server, two devices lose work", async () => {
  const r = await playAll({ device: true, rule: false }, 100)
  expect(r.broken).toBeGreaterThan(50)
  expect(r.first.problem).toMatch(/the server lost/)
})
