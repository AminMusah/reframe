#!/usr/bin/env node
/**
 * Goes through features of the running instance like a person would.
 *
 *   node .claude/skills/verify-reframe/scripts/drive.mjs save-drawing [more…] | all
 */
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { Device, launchChrome, poll, Proof } from "./browser.mjs"
import { app, convex, env, home, kill, repo, state } from "./instance.mjs"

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
