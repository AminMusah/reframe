import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { DEFAULT_PORT } from "./protocol"
import { serve } from "./server"

/**
 * `pnpm map <folder>`: scan a project, keep watching it, and open the map in
 * Reframe on this machine. Stops with Ctrl+C.
 */
const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i < 0 ? undefined : args.splice(i, 2)[1]
}
const has = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && !!args.splice(i, 1)
}
const home = join(dirname(fileURLToPath(import.meta.url)), "../../..")
/** Next allows one dev server per folder; if yours is up, this is where. */
const running = () => {
  try {
    const lock = readFileSync(join(home, ".next/dev/lock"), "utf8")
    return (JSON.parse(lock) as { appUrl?: string }).appUrl
  } catch {
    return undefined
  }
}
const reframe = (
  flag("reframe") ??
  running() ??
  "http://localhost:3000"
).replace(/\/$/, "")
const wanted = Number(flag("port") ?? DEFAULT_PORT)
const store = flag("store") ?? join(homedir(), ".reframe", "maps")
const quiet = has("no-open")
const root = resolve(args[0] ?? ".")

if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`There is no folder at ${root}`)
  process.exit(1)
}

const up = async () => {
  try {
    const res = await fetch(`${reframe}/map`, {
      signal: AbortSignal.timeout(20_000),
    })
    return res.ok
  } catch {
    return false
  }
}

const token = randomBytes(24).toString("base64url")
const origins = [
  ...new Set([
    new URL(reframe).origin,
    new URL(reframe).origin.replace("//localhost", "//127.0.0.1"),
  ]),
]
const name = basename(root)
let port = wanted
for (;;) {
  try {
    await serve({
      root,
      name,
      port,
      token,
      origins,
      store,
      onError: (m) => console.error(`Could not scan: ${m}`),
    })
    break
  } catch (e) {
    // Another project's map may already be open.
    if (
      (e as NodeJS.ErrnoException).code !== "EADDRINUSE" ||
      port > wanted + 20
    )
      throw e
    port++
  }
}
console.log(`Watching ${root}`)

if (!(await up())) {
  console.log(`Starting Reframe at ${reframe}…`)
  const dev = spawn(
    process.execPath,
    [
      join(home, "node_modules/next/dist/bin/next"),
      "dev",
      "--port",
      new URL(reframe).port || "3000",
    ],
    { cwd: home, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }
  )
  let failed = false
  let said = ""
  for (const out of [dev.stdout, dev.stderr]) {
    out.on("data", (b: Buffer) => (said = (said + b.toString()).slice(-2000)))
  }
  dev.on("exit", () => (failed = true))
  process.on("exit", () => dev.kill())
  for (let i = 0; i < 60 && !failed && !(await up()); i++) {
    await new Promise((r) => setTimeout(r, 1000))
  }
  if (!(await up())) {
    console.error(`Reframe did not start.\n\n${said.trim()}`)
    process.exit(1)
  }
}
for (const s of ["SIGINT", "SIGTERM"] as const)
  process.on(s, () => process.exit(0))

// After the "#", so it is never sent to a server or written to a log.
const url = `${reframe}/map#port=${port}&token=${token}`
console.log(`\nLive map: ${url}\n\nCtrl+C stops it.`)
if (!quiet) {
  const [cmd, list] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]]
  spawn(cmd as string, list as string[], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref()
}
