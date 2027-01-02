/** Headless Chrome, used the way a person uses it: labels, mouse, keys. */
import fs from "node:fs"
import path from "node:path"

import { chromium } from "playwright-core"

/** The Chrome that is installed; nothing is downloaded. */
export const launchChrome = () =>
  chromium.launch({ channel: process.env.VERIFY_BROWSER ?? "chrome" })

const drawingIn = (url) => new URL(url).searchParams.get("p")

/** Ready means usable: signed in, drawing loaded, tools there. */
export async function canvasReady(page) {
  await page.waitForURL((u) => !!drawingIn(u), { timeout: 60_000 })
  await page
    .getByTitle(/^Rectangle/)
    .first()
    .waitFor({ timeout: 60_000 })
  await page
    .getByText("Loading scene")
    .waitFor({ state: "hidden", timeout: 30_000 })
  // The text may not be there yet either.
  await page.waitForFunction(
    () => window.__reframe?.api.getAppState().isLoading === false,
    undefined,
    { timeout: 30_000 }
  )
}

export async function visit(url) {
  const browser = await launchChrome()
  try {
    const page = await browser.newPage()
    await page.goto(url, { timeout: 90_000 })
    await canvasReady(page)
    return { ok: true }
  } catch (e) {
    return { ok: false, why: e.message.split("\n")[0] }
  } finally {
    await browser.close()
  }
}

/** One browser profile: a person on one device. */
export class Device {
  static async open(browser, url, { storageState, to = url } = {}) {
    const context = await browser.newContext({
      viewport: { width: 1300, height: 850 },
      storageState,
    })
    const d = new Device()
    Object.assign(d, { browser, context, url, errors: [] })
    d.page = await context.newPage()
    d.page.on("pageerror", (e) => d.errors.push(e.message))
    await d.page.goto(to, { timeout: 90_000 })
    return d
  }

  ready = () => canvasReady(this.page)
  drawing = () => drawingIn(this.page.url())

  /** The same person elsewhere: signed in, and no drawing kept in the browser. */
  async elsewhere() {
    const storageState = await this.context.storageState()
    for (const o of storageState.origins)
      o.localStorage = o.localStorage.filter(
        (x) => !/^reframe:(scene|asked):/.test(x.name)
      )
    const d = await Device.open(this.browser, this.url, {
      storageState,
      to: this.page.url(),
    })
    await d.ready()
    return d
  }

  /** Reading only. Nothing is ever put on the canvas this way. */
  shapes = () => this.shapesOn(this.page)
  shapesOn = (page) =>
    page.evaluate(() =>
      (window.__reframe?.api.getSceneElements() ?? []).map((e) => ({
        id: e.id,
        type: e.type,
        stroke: e.strokeColor,
      }))
    )

  /** A point on the left edge of a shape: an empty shape has no inside to click. */
  edge = (i) =>
    this.page.evaluate((i) => {
      const a = window.__reframe.api
      const s = a.getAppState()
      const e = a.getSceneElements()[i]
      const at = (v, scroll, offset) => (v + scroll) * s.zoom.value + offset
      return [
        at(e.x, s.scrollX, s.offsetLeft),
        at(e.y + e.height / 2, s.scrollY, s.offsetTop),
      ]
    }, i)

  async draw(x, y = 320) {
    const before = (await this.shapes()).length
    await this.page
      .getByTitle(/^Rectangle/)
      .first()
      .click()
    await this.page.mouse.move(x, y)
    await this.page.mouse.down()
    await this.page.mouse.move(x + 100, y + 70, { steps: 5 })
    await this.page.mouse.up()
    return (await this.shapes()).length - before
  }

  /** What the label at the bottom says; empty when there is nothing to say. */
  saveLabel = () =>
    this.page.evaluate(() => {
      const all = [...document.querySelectorAll('span[aria-live="polite"]')]
      const on = all.find((e) => +getComputedStyle(e).opacity > 0.5)
      return on?.textContent?.trim() ?? ""
    })

  /** The list on the left; the button carries the drawing's name. */
  async openList() {
    const heading = this.page.getByRole("button", { name: "New drawing" })
    if (!(await heading.isVisible()))
      await this.page.locator("button.sidebar-trigger").first().click()
    await heading.waitFor()
  }
  row = (name) =>
    this.page.getByRole("listitem").filter({
      has: this.page.getByRole("button", { name, exact: true }),
    })

  async choose(name) {
    const from = this.drawing()
    await this.openList()
    await this.row(name).getByRole("button", { name, exact: true }).click()
    await this.page.waitForURL((u) => drawingIn(u) !== from)
  }

  close = () => this.context.close()
}

export const poll = async (read, good, ms = 15_000) => {
  let last
  for (const end = Date.now() + ms; Date.now() < end;) {
    last = await read()
    if (good(last)) return last
    await new Promise((r) => setTimeout(r, 200))
  }
  return last
}

/** What was done, what was seen, and the pictures that show it. */
export class Proof {
  steps = []
  constructor(dir) {
    this.dir = dir
    fs.mkdirSync(dir, { recursive: true })
  }
  async see(what, good, page, detail) {
    const n = String(this.steps.length + 1).padStart(2, "0")
    const step = { what, ok: !!good, ...(detail !== undefined && { detail }) }
    this.steps.push(step)
    console.log(
      `  ${step.ok ? "ok  " : "FAIL"} ${what}${step.ok ? "" : ` — ${JSON.stringify(detail)}`}`
    )
    if (!page) return
    const file = path.join(
      this.dir,
      `${n}-${what
        .replace(/[^a-z0-9]+/gi, "-")
        .slice(0, 50)
        .toLowerCase()}`
    )
    await page.screenshot({ path: `${file}.png` })
    fs.writeFileSync(
      `${file}.aria.txt`,
      `${page.url().split("#")[0]}\n\n${await page.locator("body").ariaSnapshot()}`
    )
  }
  end(extra) {
    const ok = this.steps.length > 0 && this.steps.every((s) => s.ok)
    fs.writeFileSync(
      path.join(this.dir, "result.json"),
      JSON.stringify({ ok, ...extra, steps: this.steps }, null, 2)
    )
    return ok
  }
}
