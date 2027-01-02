#!/usr/bin/env node
/**
 * A throwaway Reframe: this checkout's source (uncommitted work included) in a
 * folder of its own, with its own local Convex backend and dev server.
 *
 *   node .claude/skills/verify-reframe/scripts/instance.mjs launch | doctor | stop | purge
 */
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { installIn } from "./interviewer.mjs"

export const repo = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
)
const sha = (x) => createHash("sha256").update(x).digest("hex").slice(0, 12)
/** One per checkout; outside it, so no tool here watches or lints it. */
export const home = path.join(os.tmpdir(), "reframe-verify", sha(repo))
export const app = path.join(home, "app")
const stateFile = path.join(home, "instance.json")
const win = process.platform === "win32"

export const state = () => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"))
  } catch {
    return null
  }
}

/** Nothing of the person's own accounts, keys or deployments gets in. */
export const env = () => {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^(CONVEX|NEXT_PUBLIC|VERCEL|BETTER_AUTH|GITHUB|GOOGLE|SITE_URL)|(KEY|TOKEN|SECRET)$/i.test(
          k
        )
    )
  )
  const user = path.join(home, "user")
  fs.mkdirSync(user, { recursive: true })
  return {
    ...clean,
    // Convex keeps its login in the home folder: here there is none.
    HOME: user,
    USERPROFILE: user,
    CONVEX_AGENT_MODE: "anonymous",
    NEXT_TELEMETRY_DISABLED: "1",
  }
}

const git = (...args) =>
  execFileSync("git", ["-c", "core.safecrlf=false", ...args], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  })

/** Tracked and new files, as they are on disk. Ignored files (.env.local) stay out. */
const sources = () =>
  git("ls-files", "-coz", "--exclude-standard")
    .split("\0")
    .filter(
      (f) =>
        f &&
        !/^(\.agents|\.claude|\.github|docs)\//.test(f) &&
        !/(^|\/)\.env/.test(f) &&
        fs.existsSync(path.join(repo, f))
    )

/** Says which code is running, so old code is never mistaken for new. */
const fingerprint = () => {
  const h = createHash("sha256")
  for (const f of sources())
    h.update(f).update(fs.readFileSync(path.join(repo, f)))
  return h.digest("hex").slice(0, 12)
}

const freePort = async (from) => {
  for (let port = from; ; port++) {
    const free = await new Promise((done) => {
      const s = net.createServer()
      s.once("error", () => done(false))
      s.listen(port, () => s.close(() => done(true)))
    })
    if (free) return port
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export const kill = (pid) => {
  if (!pid || !alive(pid)) return
  if (win)
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      })
    } catch {}
  else
    try {
      process.kill(-pid, "SIGKILL")
    } catch {}
}

const convexCli = path.join(app, "node_modules/convex/bin/main.js")
/** Runs the Convex CLI against this instance only. */
export const convex = (...args) =>
  execFileSync(process.execPath, [convexCli, ...args], {
    cwd: app,
    env: env(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 300_000,
  })

/** Keeps running after this script ends; its output goes to a file. */
const start = (name, args) => {
  const log = path.join(home, `${name}.log`)
  const out = fs.openSync(log, "w")
  const child = spawn(process.execPath, args, {
    cwd: app,
    env: env(),
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  })
  child.unref()
  return { pid: child.pid, log }
}

const until = async (what, ms, ready, { pid, log }) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await ready()) return
    if (!alive(pid)) break
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${what} did not start. ${log}:\n${tail(log)}`)
}
const tail = (log) => fs.readFileSync(log, "utf8").slice(-1500)
const ok = async (url) => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(30_000) })).ok
  } catch {
    return false
  }
}

async function launch() {
  const old = state()
  if (old && (alive(old.next) || alive(old.convex)))
    throw new Error(
      `Already running at ${old.url}. Drive that one, or \`stop\` it first.`
    )
  const say = (x) => console.log(`[${((Date.now() - t0) / 1000) | 0}s] ${x}`)
  const t0 = Date.now()

  say(`copying the source to ${app}`)
  fs.mkdirSync(app, { recursive: true })
  for (const f of fs.readdirSync(app))
    if (f !== "node_modules") await remove(path.join(app, f))
  const code = fingerprint()
  for (const f of sources()) {
    const to = path.join(app, f)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(repo, f), to)
  }
  installIn(app)

  const lock = sha(fs.readFileSync(path.join(app, "pnpm-lock.yaml")))
  const installed = path.join(home, "installed")
  if (
    !fs.existsSync(installed) ||
    fs.readFileSync(installed, "utf8") !== lock
  ) {
    say("installing packages (about a minute, only when they changed)")
    execFileSync("pnpm install --frozen-lockfile --prefer-offline", {
      cwd: app,
      shell: true,
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, CI: "1" },
    })
    fs.writeFileSync(installed, lock)
  }

  const port = await freePort(3120)
  const url = `http://localhost:${port}`
  say("creating an empty local database (the first time it is downloaded)")
  convex("init")
  convex("env", "set", "BETTER_AUTH_SECRET", randomBytes(32).toString("hex"))
  convex("env", "set", "SITE_URL", url)
  const file = path.join(app, ".env.local")
  const written = fs.readFileSync(file, "utf8")
  const cloud = /NEXT_PUBLIC_CONVEX_URL=(\S+)/.exec(written)?.[1]
  const { ports } = JSON.parse(
    fs.readFileSync(path.join(app, ".convex/local/default/config.json"), "utf8")
  )
  if (!cloud || !/\/\/(127\.0\.0\.1|localhost):/.test(cloud))
    throw new Error("Convex did not give a local address; stopping here.")
  if (!written.includes("NEXT_PUBLIC_CONVEX_SITE_URL"))
    fs.appendFileSync(
      file,
      `\nNEXT_PUBLIC_CONVEX_SITE_URL=http://127.0.0.1:${ports.site}\n`
    )

  const info = {
    url,
    port,
    cloud,
    code,
    app,
    started: new Date().toISOString(),
  }
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(info, null, 2))
  try {
    say("pushing the functions")
    const backend = start("convex", [
      convexCli,
      "dev",
      "--typecheck",
      "disable",
      "--codegen",
      "disable",
      "--tail-logs",
      "disable",
    ])
    info.convex = backend.pid
    save()
    await until(
      "Convex",
      120_000,
      () => /functions ready/i.test(tail(backend.log)),
      backend
    )
    say("starting the app")
    const next = start("next", [
      path.join(app, "node_modules/next/dist/bin/next"),
      "dev",
      "--port",
      String(port),
    ])
    info.next = next.pid
    save()
    await until("Next", 120_000, () => ok(url), next)
    say("opening it once, as a new visitor")
    await doctor()
  } catch (e) {
    await stop()
    throw e
  }
  say(`ready: ${url}`)
}

/** Read-only for the app: is this instance worth driving? */
export async function doctor() {
  const s = state()
  const checks = []
  const check = (name, good, hint) => checks.push({ name, good: !!good, hint })
  check("an instance was launched", s, "run `launch`")
  if (s) {
    check("Convex process is ours and up", alive(s.convex), "`stop`, `launch`")
    check("Next process is ours and up", alive(s.next), "`stop`, `launch`")
    check("database is local", /127\.0\.0\.1|localhost/.test(s.cloud), "stop!")
    check("database answers", await ok(`${s.cloud}/version`), "see convex.log")
    check(
      "it runs the code in this checkout",
      s.code === fingerprint(),
      "the source changed since `launch`: `stop`, `launch`"
    )
    if (checks.every((c) => c.good)) {
      const { visit } = await import("./browser.mjs")
      const seen = await visit(s.url)
      check("a new visitor gets a canvas", seen.ok, seen.why)
    }
  }
  for (const c of checks)
    console.log(
      `${c.good ? "ok  " : "FAIL"} ${c.name}${c.good ? "" : ` — ${c.hint}`}`
    )
  if (checks.some((c) => !c.good)) throw new Error("Not worth driving yet.")
}

/** Windows lets go of the files of a stopped process a moment later. */
async function remove(file) {
  for (let left = 40; ; left--)
    try {
      return fs.rmSync(file, { recursive: true, force: true })
    } catch (e) {
      if (!left) throw e
      await new Promise((r) => setTimeout(r, 250))
    }
}

/** Stops what `launch` started and empties the database. Evidence stays. */
async function stop() {
  const s = state()
  if (s) {
    kill(s.next)
    kill(s.convex)
  }
  await remove(path.join(app, ".convex"))
  await remove(path.join(app, ".env.local"))
  await remove(stateFile)
  console.log(s ? `stopped ${s.url}` : "nothing was running")
}

const run = {
  launch,
  doctor,
  stop,
  purge: async () => {
    await stop()
    await remove(home)
    console.log(`removed ${home}`)
  },
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const what = run[process.argv[2]]
  if (!what) {
    console.error("instance.mjs launch | doctor | stop | purge")
    process.exit(2)
  }
  try {
    await what()
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
