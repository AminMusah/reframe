#!/usr/bin/env node
/**
 * Goes through features of the running instance like a person would.
 *
 *   node .claude/skills/verify-reframe/scripts/drive.mjs save-drawing [more…] | all
 */
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { canvasReady, Device, launchChrome, poll, Proof } from "./browser.mjs"
import { app, convex, env, home, kill, repo, state } from "./instance.mjs"
import {
  adds,
  addsFirst,
  keyFor,
  question,
  redraws,
  twoBoxes,
} from "./interviewer.mjs"

/** The rows as the database has them. */
const rows = (table) => {
  const out = convex("data", table, "--format", "json")
  // An empty table prints nothing at all.
  return out.includes("[") ? JSON.parse(out.slice(out.indexOf("["))) : []
}
const saved = (id) => rows("projects").find((p) => p._id === id)
/** Every save makes a new file, so another id means another save arrived. */
const savedAgain = (id, before) =>
  poll(
    () => saved(id)?.sceneFileId,
    (f) => f && f !== before,
    20_000
  )

/** Every drawing of whoever has this one. */
const drawingsWith = (id) => {
  const all = rows("projects")
  const { ownerId } = all.find((p) => p._id === id)
  return all.filter((p) => p.ownerId === ownerId)
}
const rescuedFrom = (id, known) =>
  poll(
    () => drawingsWith(id).find((p) => !known.includes(p._id)),
    Boolean,
    20_000
  )
/** Rows that would take a person too long to make here. */
const add = (table, list) => {
  const file = path.join(home, `${table}.jsonl`)
  fs.writeFileSync(file, list.map((row) => JSON.stringify(row)).join("\n"))
  const before = rows(table).length
  try {
    convex("import", "--table", table, "--append", file)
  } catch (e) {
    // On Windows the command can stop with an error after it has done its work.
    if (rows(table).length !== before + list.length) throw e
  }
}
/** The interview that the panel of this drawing shows. */
const interviewOf = (projectId) =>
  rows("interviews")
    .filter((row) => row.projectId === projectId)
    .sort((a, b) => b.createdAt - a.createdAt)[0]
const toggle = (page) => page.getByTitle(/^A short interview/).first()
/** Opens the panel, gives the key and starts, until the first question is there. */
const begin = async ({ page }, script) => {
  await toggle(page).click()
  await page.getByPlaceholder(/^sk-ant/).fill(keyFor(script))
  await page.getByRole("button", { name: "Save key" }).click()
  await page.getByRole("button", { name: "Start the interview" }).click()
  await page.getByText(script.turns[0].text).waitFor()
}
/** The same for a new visitor, who draws a box first. */
const interview = async (me, script) => {
  const id = me.drawing()
  await me.draw(300)
  await savedAgain(id)
  await poll(me.saveLabel, (l) => l === "")
  await begin(me, script)
  return id
}
const answer = (page, name = "Customers") =>
  page.getByRole("button", { name }).first().click()
const button = (page, name) =>
  page.locator(".reframe-panel").getByRole("button", { name, exact: true })
/** Opens an earlier answer, the first by default, to give another one. */
const change = async (page, at = 0) => {
  const open = button(page, "Change").nth(at)
  if (!(await open.count()))
    await page.getByRole("button", { name: /\d answered/ }).click()
  await open.hover({ force: true })
  await open.click({ force: true })
}
/** What can be pressed or filled in, apart from the list of answers. */
const waysOn = (page) =>
  page
    .locator(".reframe-panel")
    .first()
    .locator("button:enabled, input:enabled")
    .evaluateAll((all) =>
      all
        .map((one) => one.innerText || one.placeholder)
        .filter((text) => text && !/answered/.test(text))
    )
const times = (all, label) => all.filter((text) => text === label).length
/** The answer to the first question brings a change; then there is one more. */
const goBackScripts = {
  question: [adds("Shop"), { ...adds("Shop"), text: "What else is in Shop?" }],
  edit: [addsFirst("Shop"), { ...addsFirst("Shop"), text: "One more Shop" }],
  redraw: [redraws, { ...redraws, text: "Drawing it again" }],
}
/**
 * 1295f91: a change went by the place and the words of its turn, so the same
 * ones after going back counted as made or undone before.
 */
const goBack =
  (kind) =>
  async ({ proof, me }) => {
    const first = question("Who signs in here?")
    const last = question("Anything else?")
    const [same, other] = goBackScripts[kind]
    const label = kind === "redraw" ? "Alpha" : "Shop"
    const cases = [
      ["undone", "the same words", same],
      ["deleted by hand", "the same words", same],
      ["still there", "the same words", same],
      ["undone", "other words", other],
    ]
    for (const [state, words, next] of cases) {
      const one = await Device.open(me.browser, me.url)
      await one.ready()
      const { page } = one
      const id = await interview(one, {
        turns: [first, same, last],
        again: [first, next, last],
        sketch: twoBoxes,
      })
      await answer(page)
      await button(page, "Undo").waitFor({ timeout: 20_000 })
      if (kind === "redraw" && state !== "undone")
        await button(page, "Keep it").click()
      if (state === "undone") await button(page, "Undo").click()
      if (kind !== "question") await page.getByText(last.text).waitFor()
      if (state === "deleted by hand") {
        await page.mouse.click(500, 780)
        for (let left = true; left;) {
          const at = await page.evaluate((text) => {
            const all = window.__reframe.api.getSceneElements()
            const it = all.find((e) => e.type === "text" && e.text === text)
            return it ? all.findIndex((e) => e.id === it.containerId) : -1
          }, label)
          left = at >= 0
          if (!left) break
          await page.mouse.click(...(await one.edge(at)))
          await page.keyboard.press("Delete")
        }
      }
      await page.waitForTimeout(2500)
      await poll(one.saveLabel, (l) => l === "")
      const before = times(await labels(page), label)
      await change(page)
      await answer(page, "Staff")
      await poll(
        () => labels(page),
        (all) => times(all, label) === before + 1,
        20_000
      )
      const offered = await button(page, "Undo")
        .waitFor({ timeout: 5000 })
        .then(
          () => true,
          () => false
        )
      const turn = () => interviewOf(id).turns[2]
      await poll(() => turn()?.applied, Boolean)
      const there = await one.elsewhere()
      const counts = [before]
      for (const at of [page, there.page])
        counts.push(times(await labels(at), label))
      await there.close()
      await proof.see(
        `${state}, then ${words}: the change is made once more`,
        same3(counts, state === "still there" ? 1 : 0) &&
          turn().applied === true &&
          offered &&
          drawingsWith(id).length === 1,
        page,
        { counts, turn: turn(), offered }
      )
      if (kind === "redraw") await button(page, "Keep it").click()
      if (kind !== "question")
        await proof.see(
          "and the interviewer goes on",
          await page
            .getByText(last.text)
            .waitFor()
            .then(
              () => interviewOf(id).turns.length === 5,
              () => false
            )
        )
      await one.close()
    }
  }
const same3 = ([before, ...after], was) =>
  before === was && after.every((n) => n === was + 1)
const rightClick = async (page) => {
  await page.mouse.click(700, 700, { button: "right" })
  await page.keyboard.press("Escape")
}

const note = (device) =>
  device.page.getByText("This drawing was changed somewhere else too")
/** Can it be pressed: on the screen, and nothing over it? */
const pressable = (locator) =>
  locator.click({ trial: true, timeout: 3000 }).then(
    () => true,
    () => false
  )

const labels = (page) =>
  page.evaluate(() =>
    window.__reframe.api
      .getSceneElements()
      .flatMap((e) => (e.type === "text" ? [e.text] : []))
  )
const same = (a, b) => `${a}` === `${b}`
/** Uploads of a device wait until told: a slow connection. */
const hold = async (device) => {
  let go
  const gate = new Promise((r) => (go = r))
  const wait = async (r) => {
    await gate
    await r.continue().catch(() => {})
  }
  await device.context.route(UPLOAD, wait)
  return async () => {
    go()
    await device.context.unroute(UPLOAD, wait)
  }
}

const ids = async (device) => (await device.shapes()).map((s) => s.id)

const UPLOAD = /\/api\/storage\/upload/
const FILE = /\/api\/storage\/(?!upload)[^/]+$/
const MESSAGE = "This drawing can’t be loaded right now"

const journeys = {
  async "save-drawing"({ proof, me }) {
    const id = me.drawing()
    await proof.see(
      "a new visitor gets an empty drawing",
      (await me.shapes()).length === 0,
      me.page
    )
    const drew = await me.draw(420)
    const label = await poll(
      me.saveLabel,
      (l) => /Unsaved|Saving/.test(l),
      2000
    )
    await proof.see(
      "drawing a shape says it is not saved yet",
      drew === 1 && /Unsaved|Saving/.test(label),
      me.page,
      { drew, label }
    )
    const first = await savedAgain(id)
    const quiet = await poll(me.saveLabel, (l) => l === "")
    await proof.see("it is saved by itself", first && quiet === "", me.page, {
      file: first,
      label: quiet,
    })

    await me.page.reload()
    await me.ready()
    await proof.see(
      "it is there after a reload",
      (await me.shapes()).length === 1,
      me.page
    )
    await me.draw(620)
    await me.page.reload()
    await me.ready()
    await proof.see(
      "a shape drawn right before a reload is kept",
      (await me.shapes()).length === 2,
      me.page
    )
    await savedAgain(id, first)
    const other = await me.elsewhere()
    await proof.see(
      "another device of the same person shows both",
      (await other.shapes()).length === 2,
      other.page
    )
    await other.close()

    // Left at a different moment of a slow save each time.
    await me.context.route(UPLOAD, async (r) => {
      await new Promise((done) => setTimeout(done, 700))
      await r.continue()
    })
    for (const ms of [1400, 1900, 2250, 2400, 2700]) {
      await me.draw(420, 450)
      await me.page.waitForTimeout(ms)
      await me.page.reload()
      await me.ready()
    }
    await poll(me.saveLabel, (l) => l === "")
    await me.page.waitForTimeout(4000)
    const last = await me.elsewhere()
    const end = { shapes: (await last.shapes()).length, drawings: 0 }
    end.drawings = drawingsWith(id).length
    await proof.see(
      "reloading during a save loses nothing and makes no second drawing",
      end.shapes === 7 && end.drawings === 1,
      last.page,
      end
    )
    await last.close()
  },

  async "two-devices"({ proof, me }) {
    const { page } = me
    const id = me.drawing()
    await me.draw(380)
    const first = await savedAgain(id)
    const other = await me.elsewhere()
    let letGo = await hold(me)
    await me.draw(740)
    const mine = await ids(me)
    await other.draw(560)
    const second = await savedAgain(id, first)
    const theirs = await ids(other)
    await letGo()
    const rescued = await rescuedFrom(id, [id])
    await proof.see(
      "drawing on both before either is saved makes a second drawing",
      rescued && saved(id).sceneFileId === second,
      undefined,
      rescued
    )
    await poll(
      () => ids(me),
      (now) => `${now}` === `${theirs}`
    )
    await proof.see(
      "this device shows the newer drawing, and says where its own work went",
      `${await ids(me)}` === `${theirs}` &&
        (await note(me).isVisible()) &&
        me.drawing() === id,
      page
    )
    await page.getByRole("button", { name: rescued?.name, exact: true }).click()
    await page.waitForURL((u) => u.href.includes(rescued._id))
    await me.ready()
    await poll(
      () => ids(me),
      (now) => now.length === 2
    )
    await proof.see(
      "the link opens it, with what was drawn here",
      `${await ids(me)}` === `${mine}` && !(await note(me).isVisible()),
      page
    )
    const all = new Set([...theirs, ...(await ids(me))])
    await proof.see(
      "all three shapes are there",
      all.size === 3,
      undefined,
      all.size
    )
    await me.draw(740, 450)
    await savedAgain(rescued._id, rescued.sceneFileId)
    await proof.see(
      "drawing on in it saves it there",
      saved(rescued._id).sceneFileId !== rescued.sceneFileId &&
        drawingsWith(id).length === 2,
      page
    )

    // Unsaved work that is found again after the drawing went on elsewhere.
    await page.goto(other.page.url())
    await me.ready()
    await me.context.route(UPLOAD, (r) => r.abort())
    await me.draw(380, 450)
    const unsaved = await ids(me)
    await page.goto("about:blank")
    await me.context.unroute(UPLOAD)
    await other.draw(560, 450)
    await savedAgain(id, second)
    const newer = await ids(other)
    const known = drawingsWith(id).map((p) => p._id)
    await page.goto(other.page.url())
    await me.ready()
    const found = await rescuedFrom(id, known)
    await poll(
      () => ids(me),
      (now) => `${now}` === `${newer}`
    )
    await proof.see(
      "older unsaved work is kept apart when its drawing is opened again",
      found &&
        `${await ids(me)}` === `${newer}` &&
        (await note(me).isVisible()),
      page
    )
    await page.getByRole("button", { name: found?.name, exact: true }).click()
    await page.waitForURL((u) => u.href.includes(found._id))
    await me.ready()
    await poll(
      () => ids(me),
      (now) => now.length === unsaved.length
    )
    await proof.see(
      "and has every shape",
      `${await ids(me)}` === `${unsaved}`,
      page
    )

    // Both saves are let go at the same moment.
    await page.goto(other.page.url())
    await me.ready()
    let go
    const gate = new Promise((r) => (go = r))
    let waiting = 0
    for (const device of [me, other])
      await device.context.route(UPLOAD, async (r) => {
        waiting++
        await gate
        await r.continue()
      })
    await Promise.all([me.draw(380, 580), other.draw(560, 580)])
    const before = drawingsWith(id).map((p) => p._id)
    const drawn = new Set([...(await ids(me)), ...(await ids(other))])
    await poll(
      () => waiting,
      (n) => n === 2
    )
    go()
    const loser = await rescuedFrom(id, before)
    for (const device of [me, other]) await device.context.unroute(UPLOAD)
    const a = await me.elsewhere()
    const kept = new Set(await ids(a))
    await a.page.goto(a.page.url().replace(id, loser._id))
    await a.ready()
    for (const shape of await ids(a)) kept.add(shape)
    await proof.see(
      "two saves at the same moment are both kept",
      [...drawn].every((shape) => kept.has(shape)) &&
        drawingsWith(id).length === before.length + 1,
      a.page,
      { drawn: drawn.size, kept: kept.size }
    )
    await a.close()

    // The same with as many drawings as one may make.
    while (drawingsWith(id).length < 10) {
      const at = me.drawing()
      await me.openList()
      await page.getByRole("button", { name: "New drawing" }).click()
      await page.waitForURL((u) => !u.href.includes(at))
      await me.ready()
    }
    await page.goto(other.page.url())
    await me.ready()
    await other.page.reload()
    await other.ready()
    const was = saved(id).sceneFileId
    letGo = await hold(me)
    await me.draw(900, 450)
    await other.draw(900)
    await savedAgain(id, was)
    const ten = drawingsWith(id).map((p) => p._id)
    await letGo()
    const eleventh = await rescuedFrom(id, ten)
    await note(me).waitFor()
    await me.openList()
    await page.getByRole("button", { name: "New drawing" }).click()
    const refused = page.getByText(
      "You can have up to 10 drawings. Delete one first.",
      { exact: true }
    )
    await refused.waitFor()
    await proof.see(
      "with 10 drawings the work is still kept, and a new one still refused",
      ten.length === 10 && eleventh && drawingsWith(id).length === 11,
      page
    )
    const files = new Set(rows("_storage").map((f) => f._id))
    const used = drawingsWith(id).flatMap((p) => p.sceneFileId ?? [])
    await proof.see(
      "every drawing has a file of its own",
      used.every((f) => files.has(f)) && new Set(used).size === used.length,
      undefined,
      { files: files.size, used: used.length }
    )

    // And with no room for a rescued one either.
    const { ownerId } = saved(id)
    add(
      "projects",
      Array.from({ length: 9 }, (_, i) => ({
        ownerId,
        name: `Full ${i}`,
        updatedAt: 1,
      }))
    )
    await page.reload()
    await me.ready()
    const last = saved(id).sceneFileId
    letGo = await hold(me)
    await me.draw(740, 200)
    const kept20 = await ids(me)
    await other.draw(560, 200)
    await savedAgain(id, last)
    await letGo()
    const full = await poll(me.saveLabel, (l) => /No room/.test(l), 20_000)
    await proof.see(
      "with 20 drawings it says that one has to be deleted first",
      full === "No room to save this. Delete a drawing first." &&
        drawingsWith(id).length === 20,
      page,
      full
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    await proof.see("also on a phone", await me.saveLabel(), page)
    await page.setViewportSize({ width: 1300, height: 850 })
    const twenty = drawingsWith(id).map((p) => p._id)
    await me.openList()
    await me.row("Full 0").hover()
    await page.getByRole("button", { name: "Delete Full 0" }).click()
    const inList = page.getByRole("listitem")
    await inList.getByRole("button", { name: "Delete", exact: true }).click()
    const freed = await rescuedFrom(id, twenty)
    await note(me).waitFor()
    const b = await me.elsewhere()
    await b.page.goto(b.page.url().replace(id, freed?._id))
    await b.ready()
    await proof.see(
      "and is saved by itself once one is",
      `${await ids(b)}` === `${kept20}` && drawingsWith(id).length === 20,
      page
    )
    await b.close()
    await other.close()
  },

  async "two-devices-interview"({ proof, me }) {
    const { page } = me
    const turns = [question("Who signs in here?"), adds("Shop")]
    const id = await interview(me, { turns })
    const first = saved(id).sceneFileId
    const other = await me.elsewhere()
    await other.page.getByText("Who signs in here?").waitFor()

    // An answer is half typed when the newer drawing arrives.
    let letGo = await hold(me)
    await me.draw(560)
    await page.getByRole("button", { name: /^Something else/ }).click()
    await page.keyboard.type("Customers sign in, but")
    await other.draw(380, 450)
    await savedAgain(id, first)
    const theirs = await ids(other)
    await letGo()
    await poll(
      () => ids(me),
      (now) => `${now}` === `${theirs}`
    )
    const before = saved(id).sceneFileId
    await page.keyboard.type(" staff use a code")
    const box = page.getByPlaceholder(/^Say it in your own words/)
    const typed = await box.inputValue()
    await proof.see(
      "a half-typed answer stays, and can be typed on, when the newer drawing arrives",
      typed === "Customers sign in, but staff use a code" &&
        `${await ids(me)}` === `${theirs}`,
      page,
      typed
    )
    const line = page.getByRole("status").filter({ has: note(me) })
    const link = line.getByRole("button", { name: /other version/ })
    const close = line.getByRole("button", { name: "Close" })
    await proof.see(
      "the message about the other version can be used beside the open panel",
      (await pressable(link)) && (await pressable(close))
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    await proof.see(
      "and on a phone",
      (await pressable(link)) && (await pressable(close)),
      page
    )
    await close.click()
    await page.waitForTimeout(500)
    await proof.see(
      "closing the message on a phone leaves the panel and the answer",
      !(await note(me).isVisible()) &&
        (await box.isVisible()) &&
        (await box.inputValue()) === typed,
      page
    )
    await page.setViewportSize({ width: 1300, height: 850 })
    // Until the canvas knows its new size, a click beside the panel closes it.
    await page.waitForTimeout(500)
    await page.mouse.click(600, 700)
    for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z")
    await page.waitForTimeout(3000)
    await proof.see(
      "undo does not bring the older drawing back, and nothing is saved again",
      `${await ids(me)}` === `${theirs}` && saved(id).sceneFileId === before,
      page
    )

    // Work here is not saved yet, and the drawing is changed elsewhere. Then the
    // interviewer wants to change it.
    letGo = await hold(me)
    await me.draw(560, 600)
    const mine = await ids(me)
    await other.draw(380, 600)
    await savedAgain(id, before)
    const newer = await ids(other)
    await other.close()
    const known = drawingsWith(id).map((p) => p._id)
    await box.press("Enter")
    await page.getByText("What is in Shop?").waitFor()
    await page.waitForTimeout(4000)
    await proof.see(
      "a change by the interviewer waits for the newer drawing",
      same(await ids(me), mine) &&
        (await page.getByText("Updating the drawing…").isVisible()),
      page
    )
    await letGo()
    const rescued = await rescuedFrom(id, known)
    await page.getByText("Drawing updated").waitFor()
    await page.waitForTimeout(4000)
    const withShop = await ids(me)
    const made = interviewOf(id).turns.at(-1)
    await proof.see(
      "it is made once, in the newer drawing, and the interview is about that",
      newer.every((shape) => withShop.includes(shape)) &&
        (await labels(page)).filter((text) => text === "Shop").length === 1 &&
        made.applied === true &&
        interviewOf(id).sceneHash === saved(id).sceneHash &&
        drawingsWith(id).length === known.length + 1,
      page,
      { newer: newer.length, withShop: withShop.length, made }
    )
    await link.click()
    await page.waitForURL((u) => u.href.includes(rescued._id))
    await me.ready()
    await poll(
      () => ids(me),
      (now) => same(now, mine)
    )
    await proof.see(
      "the other version has what was drawn here, without that change",
      same(await ids(me), mine),
      page
    )
  },

  // Nobody draws on the second device; it is only left open.
  async "two-devices-follow"({ proof, me }) {
    const id = me.drawing()
    await me.page
      .getByRole("button", { name: /Load an example drawing/ })
      .click()
    await savedAgain(id)
    await poll(me.saveLabel, (l) => l === "")
    const other = await me.elsewhere()
    await other.page.mouse.click(...(await other.edge(0)))
    const looks = () =>
      other.page.evaluate(() => {
        const s = window.__reframe.api.getAppState()
        const on = Object.keys(s.selectedElementIds)
        return [s.scrollX, s.scrollY, s.zoom.value, ...on]
      })
    await other.page.mouse.wheel(0, 40)
    await other.page.waitForTimeout(1000)
    const looked = await looks()
    await proof.see(
      "a second device has the drawing open, with a shape selected",
      looked.length === 4,
      other.page,
      looked
    )
    let file = saved(id).sceneFileId
    await me.draw(300, 700)
    file = await savedAgain(id, file)
    const now = await ids(me)
    await poll(
      () => ids(other),
      (there) => same(there, now)
    )
    await proof.see(
      "it follows by itself, without a message, and the view and selection stay",
      same(await ids(other), now) &&
        same(await looks(), looked) &&
        !(await note(other).isVisible()),
      other.page,
      { before: looked, after: await looks() }
    )
    for (let i = 0; i < 3; i++) await other.page.keyboard.press("Control+z")
    await other.page.waitForTimeout(12_000)
    await proof.see(
      "undo there does nothing, and neither device saves it again",
      same(await ids(other), now) && saved(id).sceneFileId === file,
      other.page
    )
    await other.page.keyboard.press("Escape")
    await other.draw(560, 700)
    await savedAgain(id, file)
    const both = await ids(other)
    await poll(
      () => ids(me),
      (there) => same(there, both)
    )
    await proof.see(
      "drawing on there goes on in the same drawing, and comes back here",
      same(await ids(me), both) &&
        both.length === now.length + 1 &&
        drawingsWith(id).length === 1,
      me.page
    )
    // Dragged, and not let go of yet; on a slow connection, so not saved either.
    const letGo = await hold(other)
    const [x, y] = await other.edge(both.length - 1)
    await other.page.mouse.move(x, y)
    await other.page.mouse.down()
    await other.page.mouse.move(x + 60, y + 30, { steps: 5 })
    file = saved(id).sceneFileId
    await me.draw(820, 700)
    await savedAgain(id, file)
    const newest = await ids(me)
    await other.page.waitForTimeout(3000)
    const held = await ids(other)
    await other.page.mouse.up()
    await letGo()
    await poll(
      () => ids(other),
      (there) => same(there, newest),
      25_000
    )
    await proof.see(
      "a shape that is being dragged stays until it is let go; then both versions are kept",
      same(held, both) &&
        same(await ids(other), newest) &&
        (await note(other).isVisible()) &&
        drawingsWith(id).length === 2,
      other.page,
      { held: held.length, both: both.length, newest: newest.length }
    )
    await other.close()
  },

  async "interview-open-twice"({ proof, me }) {
    const id = await interview(me, {
      turns: [
        question("Who signs in here?"),
        adds("Shop"),
        adds("Stock"),
        adds("Till"),
      ],
    })
    const other = await me.elsewhere()
    const tab = await me.context.newPage()
    await tab.goto(me.page.url())
    let pages = [me.page, other.page, tab]
    for (const page of pages)
      await page.getByText("Who signs in here?").waitFor()
    await tab.waitForTimeout(1500)
    const count = (page, label) =>
      labels(page).then((all) => all.filter((text) => text === label).length)
    const counts = (label) => Promise.all(pages.map((p) => count(p, label)))
    const changeIs = (at) => interviewOf(id).turns[at].applied

    await answer(other.page)
    for (const page of pages) await poll(() => count(page, "Shop"), Boolean)
    const undo = (page) =>
      page.locator(".reframe-panel").getByRole("button", { name: "Undo" })
    // Longer than any of them waits before it saves or tries again.
    await tab.waitForTimeout(12_000)
    await proof.see(
      "two devices and a second tab: the change is made once, and nobody drew",
      same(await counts("Shop"), [1, 1, 1]) && drawingsWith(id).length === 1,
      me.page,
      { shops: await counts("Shop"), drawings: drawingsWith(id).length }
    )
    let quiet = true
    for (const page of pages)
      for (const text of [
        "The drawing changed since this interview started",
        "This drawing was changed somewhere else too",
      ])
        quiet &&= !(await page.getByText(text).isVisible())
    await proof.see("without a message or a warning on any of them", quiet)
    const offers = await Promise.all(pages.map((page) => undo(page).count()))
    await proof.see(
      "the one that was answered on can undo it",
      same(offers, [0, 1, 0]),
      other.page,
      offers
    )
    await undo(other.page).click()
    for (const page of pages)
      await poll(
        () => count(page, "Shop"),
        (n) => !n
      )
    await tab.waitForTimeout(6000)
    await proof.see(
      "the undo arrives on all, and the change does not come back",
      same(await counts("Shop"), [0, 0, 0]) &&
        changeIs(2) === false &&
        drawingsWith(id).length === 1,
      me.page,
      await counts("Shop")
    )

    // A page that stops in the middle of it.
    await other.close()
    const letGo = await hold(me)
    await answer(me.page)
    await poll(() => count(me.page, "Stock"), Boolean)
    await me.page.reload()
    await letGo()
    await me.ready()
    pages = [me.page, tab]
    for (const page of pages) await poll(() => count(page, "Stock"), Boolean)
    await me.page.waitForTimeout(4000)
    await proof.see(
      "reloading while it is being saved: it is there once",
      same(await counts("Stock"), [1, 1]) &&
        changeIs(4) === true &&
        drawingsWith(id).length === 1,
      me.page,
      await counts("Stock")
    )
    await me.page.reload()
    await me.ready()
    await me.page.waitForTimeout(5000)
    await proof.see(
      "and not again after another reload",
      (await count(me.page, "Stock")) === 1,
      me.page
    )

    // The page that was answered on is gone for good: another device.
    await tab.close()
    const gone = await me.elsewhere()
    await gone.page.getByText("What is in Stock?").waitFor()
    await gone.context.route(/./, (r) => r.abort())
    await answer(gone.page)
    await me.page.getByText("What is in Till?").waitFor()
    await gone.close()
    const here = me.page.getByRole("button", { name: "Do it here" })
    await here.waitFor({ timeout: 20_000 })
    await proof.see(
      "when the device that was answered on is gone, the change is offered",
      (await count(me.page, "Till")) === 0,
      me.page
    )
    await here.click()
    await poll(() => changeIs(6), Boolean)
    await proof.see(
      "and is made here once",
      (await count(me.page, "Till")) === 1 && drawingsWith(id).length === 1,
      me.page
    )
  },

  // 60d3a37: after a right click the page neither followed nor made changes.
  async "interview-right-click"({ proof, me }) {
    const id = me.drawing()
    await me.draw(300)
    await savedAgain(id)
    await rightClick(me.page)
    await begin(me, { turns: [question("Who signs in here?"), adds("Shop")] })
    await proof.see("an interview starts after a right click", true, me.page)
    const other = await me.elsewhere()
    await rightClick(me.page)
    await other.draw(300, 560)
    const both = await ids(other)
    await poll(
      () => ids(me),
      (now) => same(now, both)
    )
    await proof.see(
      "after a right click the page still follows the other device",
      same(await ids(me), both),
      me.page
    )
    await rightClick(me.page)
    await answer(me.page)
    await me.page.getByText("What is in Shop?").waitFor()
    await poll(
      () => labels(me.page),
      (all) => all.includes("Shop"),
      5000
    )
    await proof.see(
      "and makes the change by the interviewer",
      (await labels(me.page)).includes("Shop"),
      me.page
    )
    await other.close()
  },

  // 60d3a37: the first change was lost, and the second one never came.
  async "interview-slow-upload"({ proof, me }) {
    const last = question("Anything else?")
    const id = await interview(me, {
      turns: [
        question("Who signs in here?"),
        adds("Shop"),
        adds("Stock"),
        last,
      ],
    })
    const slowly = async (route) => {
      const json = /json/.test(route.request().headers()["content-type"])
      if (json) await new Promise((r) => setTimeout(r, 9000))
      await route.continue().catch(() => {})
    }
    await me.context.route(UPLOAD, slowly)
    for (const label of ["Shop", "Stock"]) {
      await answer(me.page)
      await me.page.getByText(`What is in ${label}?`).waitFor()
      const before = Date.now()
      await poll(
        () => labels(me.page),
        (all) => all.includes(label),
        5000
      )
      await proof.see(
        `${label} is in the drawing at once, with uploads of 9 s`,
        Date.now() - before < 2000,
        me.page,
        Date.now() - before
      )
    }
    await answer(me.page)
    await me.page.getByText(last.text).waitFor()
    const made = () =>
      interviewOf(id)
        .turns.filter((turn) => turn.ops?.length)
        .map((turn) => turn.applied)
    await poll(made, (all) => same(all, [true, true]), 40_000)
    await poll(me.saveLabel, (l) => l === "", 30_000)
    const there = await me.elsewhere()
    await proof.see(
      "another device gets both, once, and the interview says so",
      same(made(), [true, true]) &&
        same((await labels(there.page)).sort(), ["Shop", "Stock"]) &&
        drawingsWith(id).length === 1,
      there.page,
      { made: made(), labels: await labels(there.page) }
    )
    await there.close()
  },

  // 60d3a37: Undo put back a canvas from before, without what was just drawn.
  async "interview-draw-after-undo"({ proof, me }) {
    const turns = [question("Who signs in here?"), adds("Shop")]
    const id = await interview(me, { turns })
    await answer(me.page)
    await poll(
      () => labels(me.page),
      (all) => all.includes("Shop")
    )
    const undo = me.page
      .locator(".reframe-panel")
      .getByRole("button", { name: "Undo" })
    await undo.waitFor()
    await toggle(me.page).click()
    await undo.waitFor({ state: "hidden" })
    await toggle(me.page).click()
    await proof.see(
      "Undo is still offered after the panel was closed and opened",
      await undo.waitFor().then(
        () => true,
        () => false
      ),
      me.page
    )
    await undo.click()
    const gone = !(await labels(me.page)).includes("Shop")
    await me.draw(300, 560)
    const drawn = (await ids(me)).at(-1)
    await proof.see("Undo works at once", gone, me.page)
    await me.page.waitForTimeout(8000)
    const there = await me.elsewhere()
    await proof.see(
      "a shape drawn right after Undo stays, here and on the server",
      (await ids(me)).includes(drawn) &&
        (await ids(there)).includes(drawn) &&
        !(await labels(there.page)).includes("Shop") &&
        interviewOf(id).turns.at(-1).applied === false &&
        drawingsWith(id).length === 1,
      me.page
    )
    await there.close()
  },

  // 60d3a37: both tabs saved the same unsaved work, and a copy appeared.
  async "second-tab"({ proof, me }) {
    const id = me.drawing()
    const seen = []
    for (const [i, ms] of [0, 300, 600, 900].entries()) {
      await me.draw(300 + 130 * i)
      await me.page.waitForTimeout(ms)
      const tab = await me.context.newPage()
      await tab.goto(me.page.url())
      await canvasReady(tab)
      const now = await ids(me)
      const shows = await poll(
        () => ids({ shapes: () => me.shapesOn(tab) }),
        (there) => same(there, now)
      )
      await tab.waitForTimeout(3000)
      seen.push([shows.length, drawingsWith(id).length])
      if (i === 3)
        await proof.see(
          "a second tab opened right after an edit shows it, and nobody gets a second drawing",
          same(seen, [
            [1, 1],
            [2, 1],
            [3, 1],
            [4, 1],
          ]),
          tab,
          seen
        )
      await tab.close()
    }
    const tab = await me.context.newPage()
    await tab.goto(me.page.url())
    await canvasReady(tab)
    await me.draw(300, 560)
    const now = await ids(me)
    await me.page.close({ runBeforeUnload: false })
    const shows = await poll(
      () => ids({ shapes: () => me.shapesOn(tab) }),
      (there) => same(there, now),
      25_000
    )
    await proof.see(
      "the edit of a tab that was closed right after it arrives in the other tab",
      same(shows, now) && drawingsWith(id).length === 1,
      tab
    )
  },

  // 60d3a37: the change had been stored without what the canvas fills in, so
  // every page that opened it saved it again.
  async "open-drawing-with-change"({ proof, me }) {
    const turns = [question("Who signs in here?"), adds("Shop")]
    const id = await interview(me, { turns })
    await answer(me.page)
    await poll(() => interviewOf(id).turns.at(-1).applied, Boolean)
    await poll(me.saveLabel, (l) => l === "")
    // And one that is stored without it, as 60d3a37 did.
    let stripped = 0
    const bare = async (route) => {
      const response = await route.fetch()
      const scene = JSON.parse(await response.text())
      for (const element of scene.elements) element.index = null
      stripped++
      await route.fulfill({ response, json: scene })
    }
    const file = saved(id).sceneFileId
    for (const old of [false, true])
      for (let i = 0; i < 2; i++) {
        const there = await me.elsewhere()
        if (old) {
          await there.context.route(FILE, bare)
          await there.page.reload()
          await there.ready()
        }
        await there.page.waitForTimeout(4000)
        if (i) {
          await proof.see(
            old
              ? "nor when it was stored as an earlier version did"
              : "opening a drawing that holds a change saves nothing",
            saved(id).sceneFileId === file &&
              drawingsWith(id).length === 1 &&
              (!old || stripped > 0) &&
              (await labels(there.page)).includes("Shop"),
            there.page
          )
        }
        await there.close()
      }
  },

  "interview-go-back-question": goBack("question"),
  "interview-go-back-edit": goBack("edit"),
  "interview-go-back-redraw": goBack("redraw"),

  // 1295f91: the change was gone, and the interviewer had been told it was there.
  async "interview-went-on"({ proof, me }) {
    const turns = [question("Who signs in here?"), adds("Shop")]
    const id = await interview(me, { turns: [...turns, question("And?")] })
    const first = saved(id).sceneFileId
    const other = await me.elsewhere()
    const letGo = await hold(me)
    await answer(me.page)
    await me.page.getByText("What is in Shop?").waitFor()
    await poll(
      () => labels(me.page),
      (all) => all.includes("Shop")
    )
    await other.draw(300, 600)
    await savedAgain(id, first)
    const theirs = await ids(other)
    await answer(me.page)
    await me.page.getByText("And?").waitFor()
    await letGo()
    const rescued = await rescuedFrom(id, [id])
    await note(me).waitFor()
    await proof.see(
      "a change that the interview went on from is not lost: the page says where it is",
      same(await ids(me), theirs) && rescued,
      me.page,
      rescued
    )
    await me.page
      .getByRole("button", { name: rescued?.name, exact: true })
      .click()
    await me.page.waitForURL((u) => u.href.includes(rescued._id))
    await me.ready()
    await poll(
      () => labels(me.page),
      (all) => all.includes("Shop")
    )
    await proof.see(
      "and it is there",
      same(await labels(me.page), ["Shop"]) && drawingsWith(id).length === 2,
      me.page
    )
    await other.close()
  },

  // 1295f91: the model, which costs money, was asked twice, and Undo was gone.
  async "interview-redraw-newer"({ proof, me }) {
    const turns = [question("Who signs in here?"), redraws, question("And?")]
    let asked = 0
    me.page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        if (/sketchActions:fromReference/.test(`${payload}`)) asked++
      })
    )
    await me.page.reload()
    await me.ready()
    const id = await interview(me, { thinks: 6000, turns, sketch: twoBoxes })
    const other = await me.elsewhere()
    await answer(me.page)
    await me.page.getByText("Drawing the flow").waitFor()
    const before = saved(id).sceneFileId
    await other.draw(300, 640)
    await savedAgain(id, before)
    const theirs = await ids(other)
    await button(me.page, "Undo").waitFor({ timeout: 20_000 })
    const now = await ids(me)
    await proof.see(
      "a redraw is asked for once, and drawn in the version that came meanwhile",
      asked === 1 &&
        theirs.every((shape) => now.includes(shape)) &&
        times(await labels(me.page), "Alpha") === 1,
      me.page,
      { asked }
    )
    await button(me.page, "Undo").click()
    await me.page.getByText("And?").waitFor()
    await proof.see(
      "and Undo leaves what came meanwhile",
      same(await ids(me), theirs) && drawingsWith(id).length === 1,
      me.page
    )
    await other.close()
  },

  // 1295f91: in each of these the panel had nothing to press that did anything.
  async "interview-ways-on"({ proof, me }) {
    const last = question("And?")
    const open = async (script) => {
      const one = await Device.open(me.browser, me.url)
      await one.ready()
      return [one, await interview(one, script)]
    }
    const showPanel = async ({ page }) => {
      if (!(await page.locator(".reframe-panel").count()))
        await toggle(page).click()
    }

    const second = question("And then?")
    const script = { turns: [question("Who signs in here?"), second, last] }
    let [one] = await open({ ...script, sketch: twoBoxes })
    const keyless = await one.elsewhere()
    await keyless.page.evaluate(() =>
      localStorage.removeItem("reframe:anthropic-key")
    )
    await keyless.page.reload()
    await keyless.ready()
    await showPanel(keyless)
    await keyless.page.getByText("Who signs in here?").waitFor()
    await proof.see(
      "a device without the key asks for it during an interview",
      await keyless.page.getByPlaceholder(/^sk-ant/).isVisible(),
      keyless.page
    )
    await keyless.close()

    const other = await one.elsewhere()
    await showPanel(other)
    for (const text of ["And then?", "And?"]) {
      await answer(one.page)
      await one.page.getByText(text, { exact: true }).waitFor()
    }
    await change(one.page, 1)
    await change(other.page, 0)
    await answer(other.page, "Staff")
    await poll(
      () => {
        const { status, turns } = interviewOf(one.drawing())
        return status === "awaiting_answer" && turns.length
      },
      (n) => n === 3
    )
    const ways = await poll(
      () => waysOn(one.page),
      (all) => all.some((text) => /Customers/.test(text)),
      5000
    )
    await proof.see(
      "when the answer that is being changed is gone, the open question is there",
      ways.some((text) => /Customers/.test(text)),
      one.page,
      ways
    )
    await one.close()
    await other.close()

    ;[one] = await open({
      thinks: 5000,
      turns: [question("Who signs in here?"), redraws, last],
      sketch: twoBoxes,
    })
    await answer(one.page)
    await one.page.getByText("Drawing the flow").waitFor()
    const skip = button(one.page, "Skip")
    await proof.see(
      "a redraw can be skipped while it is made",
      await pressable(skip),
      one.page
    )
    await skip.click()
    await one.page.getByText("And?", { exact: true }).waitFor()
    await one.page.waitForTimeout(6000)
    await proof.see(
      "and does not come after all",
      !(await labels(one.page)).length,
      one.page
    )
    await one.close()

    one = await Device.open(me.browser, me.url)
    await one.ready()
    const id = one.drawing()
    await one.draw(300)
    await savedAgain(id)
    await poll(one.saveLabel, (l) => l === "")
    const key = keyFor({ thinks: 3000, turns: [addsFirst("Shop"), last] })
    await toggle(one.page).click()
    await one.page.getByPlaceholder(/^sk-ant/).fill(key)
    await button(one.page, "Save key").click()
    await button(one.page, "Start the interview").click()
    await poll(() => interviewOf(id)?.status === "thinking", Boolean)
    await one.page.waitForTimeout(500)
    const there = await one.elsewhere()
    await one.page.close()
    await showPanel(there)
    const here = button(there.page, "Do it here")
    await here.waitFor({ timeout: 25_000 }).catch(() => {})
    await proof.see(
      "a change before the first question is offered when its page is gone",
      await pressable(here),
      there.page
    )
    await here.click()
    await there.page.getByText("And?", { exact: true }).waitFor()
    await proof.see(
      "and the interviewer goes on after it",
      same(await labels(there.page), ["Shop"]) && drawingsWith(id).length === 1,
      there.page
    )
    await there.close()
  },

  async "interview-answers"({ proof, me }) {
    const id = await interview(me, {
      turns: [
        question("Who signs in here?"),
        addsFirst("Shop"),
        question("What is next?"),
        redraws,
        addsFirst("Stock"),
        adds("Till"),
      ],
      sketch: twoBoxes,
    })
    await answer(me.page)
    await me.page.getByText("What is next?").waitFor()
    await proof.see(
      "a box is added, the interviewer goes on by itself, and it can be undone",
      (await labels(me.page)).includes("Shop") &&
        (await me.page
          .locator(".reframe-panel")
          .getByRole("button", { name: "Undo" })
          .isVisible()),
      me.page
    )
    await answer(me.page)
    const keep = me.page.getByRole("button", { name: "Keep it" })
    await keep.waitFor()
    await proof.see(
      "a flow is drawn, and waits for an answer",
      same((await labels(me.page)).sort(), ["Alpha", "Beta", "Shop"]),
      me.page,
      await labels(me.page)
    )
    await keep.click()
    await me.page.getByText("What is in Till?").waitFor()
    const all = ["Alpha", "Beta", "Shop", "Stock", "Till"]
    await poll(
      () => labels(me.page),
      (now) => same(now.sort(), all)
    )
    await proof.see(
      "a change without a question and one with the next are both made",
      same((await labels(me.page)).sort(), all),
      me.page,
      await labels(me.page)
    )
    await poll(me.saveLabel, (l) => l === "")
    await poll(() => interviewOf(id).sceneHash === saved(id).sceneHash, Boolean)
    await proof.see(
      "the interview is about the drawing as it is now",
      interviewOf(id).sceneHash === saved(id).sceneHash &&
        drawingsWith(id).length === 1,
      me.page
    )
  },

  async drawings({ proof, me }) {
    const { page } = me
    const one = me.drawing()
    await me.openList()
    await me.row("Untitled").hover()
    await page.getByRole("button", { name: "Rename Untitled" }).click()
    await page.getByRole("textbox", { name: "Drawing name" }).fill("First")
    await page.getByRole("button", { name: "Rename", exact: true }).click()
    await me.row("First").waitFor()
    await proof.see(
      "a drawing can be renamed",
      (await poll(
        () => saved(one)?.name,
        (n) => n === "First"
      )) === "First",
      page
    )

    await page.getByRole("button", { name: "New drawing" }).click()
    await page.waitForURL((u) => !u.href.includes(one))
    await me.ready()
    const two = me.drawing()
    await proof.see(
      "a new drawing opens empty",
      two !== one && (await me.shapes()).length === 0,
      page
    )

    await me.draw(520)
    await me.choose("First")
    await me.ready()
    await proof.see(
      "the other drawing opens, without that shape",
      (await me.shapes()).length === 0,
      page
    )
    await proof.see(
      "what was drawn just before leaving is saved",
      await savedAgain(two),
      undefined,
      saved(two)
    )
    await me.choose("Untitled")
    await me.ready()
    await poll(
      async () => (await me.shapes()).length,
      (n) => n === 1
    )
    await proof.see(
      "and is there on coming back",
      (await me.shapes()).length === 1,
      page
    )

    await me.openList()
    await me.row("Untitled").hover()
    await page.getByRole("button", { name: "Delete Untitled" }).click()
    await proof.see(
      "deleting asks first",
      await page.getByRole("button", { name: "Keep", exact: true }).isVisible(),
      page
    )
    await page.getByRole("button", { name: "Delete", exact: true }).click()
    await page.waitForURL((u) => u.href.includes(one))
    await me.ready()
    await page.waitForTimeout(3000)
    const left = rows("projects").map((p) => p._id)
    await proof.see(
      "the drawing is gone and the other one opens",
      !left.includes(two) && left.includes(one),
      page,
      left
    )
  },

  async "keep-work-safe"({ proof, me }) {
    const { page, context } = me
    const id = me.drawing()

    await context.route(UPLOAD, (r) => r.abort())
    await me.draw(420)
    const failed = await poll(me.saveLabel, (l) => /failed/i.test(l))
    await proof.see(
      "a save that fails says so",
      /failed/i.test(failed),
      page,
      failed
    )
    await proof.see("nothing reached the database", !saved(id).sceneFileId)
    await context.unroute(UPLOAD)
    const first = await savedAgain(id)
    await proof.see(
      "it is saved by itself once the connection is back",
      first,
      page
    )

    let tries = 0
    const other = await me.elsewhere()
    await other.context.route(
      FILE,
      (r) => (tries++, r.fulfill({ status: 503 }))
    )
    await other.page.reload()
    await other.page.getByText(MESSAGE).waitFor({ timeout: 30_000 })
    await other.page.mouse.move(400, 500)
    await other.page.mouse.down()
    await other.page.mouse.move(520, 600, { steps: 4 })
    await other.page.mouse.up()
    await other.page.waitForTimeout(4000)
    await proof.see(
      "a drawing that does not load says so, and is not saved over",
      saved(id).sceneFileId === first && tries > 1,
      other.page,
      { tries }
    )
    await other.context.unroute(FILE)
    const back = await poll(
      async () => (await other.shapes()).length,
      (n) => n === 1
    )
    await proof.see(
      "it appears by itself",
      back === 1 && !(await other.page.getByText(MESSAGE).isVisible()),
      other.page
    )

    // The same shape in another colour, on the other device.
    await other.page.mouse.click(...(await other.edge(0)))
    await other.page.getByRole("button", { name: "#e03131" }).first().click()
    const recoloured = await savedAgain(id, first)
    await proof.see(
      "a colour is changed on another device",
      (await other.shapes())[0].stroke === "#e03131" && recoloured !== first,
      other.page
    )
    await other.close()
    await page.reload()
    await me.ready()
    await proof.see(
      "this device shows the new colour",
      (await me.shapes())[0]?.stroke === "#e03131",
      page,
      await me.shapes()
    )
    await me.draw(700)
    await savedAgain(id, recoloured)
    const third = await me.elsewhere()
    const end = await third.shapes()
    await proof.see(
      "and does not change it back on its next save",
      end.length === 2 && end[0].stroke === "#e03131",
      third.page,
      end
    )
    await third.close()
  },

  async interview({ proof, me }) {
    const { page } = me
    await page.getByRole("button", { name: /Load an example drawing/ }).click()
    const n = await poll(
      async () => (await me.shapes()).length,
      (x) => x > 5
    )
    await proof.see("the example drawing loads", n > 5, page, n)
    await page
      .getByTitle(/^A short interview/)
      .first()
      .click()
    const key = page.getByPlaceholder(/^sk-ant/)
    await key.waitFor()
    await proof.see(
      "without a key, the panel asks for one",
      await page.getByText("Bring your own model").isVisible(),
      page
    )
    await key.fill("sk-ant-verification-only")
    await proof.see(
      "it says whose key it looks like",
      await page.getByText("Looks like an Anthropic key.").isVisible(),
      page
    )
    await page.getByRole("button", { name: "Save key" }).click()
    const begin = page.getByRole("button", { name: "Start the interview" })
    await begin.waitFor()
    await proof.see(
      "then the interview can start",
      await poll(() => begin.isEnabled(), Boolean, 4000),
      page
    )
    await proof.see(
      "the key is not in the database",
      !JSON.stringify([rows("projects"), rows("interviews")]).includes("sk-ant")
    )
  },

  async "live-map"({ proof, me, url }) {
    const shop = path.join(home, "shop")
    fs.rmSync(shop, { recursive: true, force: true })
    fs.cpSync(new URL("../fixture-shop", import.meta.url), shop, {
      recursive: true,
    })
    const map = spawn(
      process.execPath,
      [
        path.join(app, "node_modules/tsx/dist/cli.mjs"),
        path.join(app, "packages/codemap/src/cli.ts"),
        shop,
        ...["--no-open", "--port", "4870", "--reframe", url],
        ...["--store", path.join(home, "maps")],
      ],
      {
        cwd: app,
        env: env(),
        windowsHide: true,
        detached: process.platform !== "win32",
      }
    )
    try {
      let said = ""
      for (const out of [map.stdout, map.stderr])
        out.on("data", (d) => (said += d))
      const address = await poll(
        () => /Live map: (\S+)/.exec(said)?.[1],
        Boolean,
        60_000
      )
      if (!address) throw new Error(`pnpm map did not start: ${said}`)
      const { page } = me
      await page.goto(address)
      await page.getByText("Live", { exact: true }).waitFor({ timeout: 60_000 })
      const boxes = () =>
        page.evaluate(() => {
          const a = window.__reframeMap
          const s = a.getAppState()
          return Object.fromEntries(
            a
              .getSceneElements()
              .filter((e) => e.type === "rectangle")
              .map((e) => [
                e.customData.box,
                [
                  (e.x + e.width / 2 + s.scrollX) * s.zoom.value + s.offsetLeft,
                  (e.y + e.height / 2 + s.scrollY) * s.zoom.value + s.offsetTop,
                ],
              ])
          )
        })
      const top = await poll(boxes, (b) => b["database:postgres"])
      await page.waitForTimeout(600)
      await proof.see(
        "the project's database is on the map",
        top["database:postgres"],
        page,
        Object.keys(top)
      )
      await page.mouse.dblclick(...(await boxes())["database:postgres"])
      const tables = await poll(boxes, (b) => b["table:postgres/orders"])
      await proof.see(
        "opening it shows its tables",
        tables["table:postgres/orders"] && tables["table:postgres/users"],
        page,
        Object.keys(tables)
      )
      await page.waitForTimeout(600)
      await page.mouse.click(...(await boxes())["table:postgres/orders"])
      const panel = page.getByLabel("Details")
      await panel.waitFor()
      const text = await panel.innerText()
      await proof.see(
        "a table shows its fields",
        /total/.test(text) && /user_?id/i.test(text),
        page,
        text
      )

      const schema = path.join(shop, "src/schema.ts")
      fs.appendFileSync(
        schema,
        '\nexport const coupons = pgTable("coupons", { code: text("code").primaryKey() })\n'
      )
      const t = Date.now()
      const after = await poll(
        boxes,
        (b) => b["table:postgres/coupons"],
        10_000
      )
      await proof.see(
        "a table added in the code appears by itself",
        after["table:postgres/coupons"],
        page,
        { ms: Date.now() - t }
      )
      await proof.see(
        "the map says what changed",
        await page.getByTestId("changes").isVisible(),
        page
      )
    } finally {
      kill(map.pid)
    }
  },
}

const asked = process.argv.slice(2)
const names = asked[0] === "all" ? Object.keys(journeys) : asked
const wrong = names.filter((n) => !journeys[n])
if (!names.length || wrong.length) {
  console.error(`drive.mjs ${Object.keys(journeys).join(" | ")} | all`)
  process.exit(2)
}
const at = state()
if (!at) {
  console.error("Nothing is running: instance.mjs launch")
  process.exit(1)
}
const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
  cwd: repo,
  encoding: "utf8",
}).trim()
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")
const browser = await launchChrome()
let good = true
try {
  for (const name of names) {
    console.log(name)
    const proof = new Proof(path.join(repo, ".verify", `${stamp}-${name}`))
    // Everybody starts as a new visitor, so journeys do not share drawings.
    const me = await Device.open(browser, at.url)
    try {
      await me.ready()
      await journeys[name]({ proof, me, url: at.url })
      await proof.see(
        "no errors on the page",
        !me.errors.length,
        undefined,
        me.errors
      )
    } catch (e) {
      // Every device, since it may not be the first one that got stuck.
      for (const context of browser.contexts())
        for (const page of context.pages())
          await proof.see(
            `stopped: ${e.message.split("\n")[0]}`,
            false,
            page,
            e.message
          )
    }
    await me.close()
    good = proof.end({ feature: name, commit, code: at.code }) && good
    console.log(`  proof: ${proof.dir}`)
  }
} finally {
  await browser.close()
}
process.exitCode = good ? 0 : 1
