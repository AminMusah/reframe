import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { describe, expect, test } from "vitest"

import { SHAPES } from "./growth.shapes"

const run = promisify(execFile)
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href
const measure = fileURLToPath(new URL("growth.measure.ts", import.meta.url))

/** It takes about 1.5 seconds, and took 23 on a machine with far too much to do. */
const LIMIT = 120_000

/**
 * Work has to grow in step with the code. Each scan has a process of its own,
 * because one that never ends can only be stopped from outside.
 */
describe("twice the code is not many times the work", () => {
  test.concurrent.each(Object.keys(SHAPES))(
    "%s",
    async (shape) => {
      const args = ["--import", tsx, measure, shape]
      const { stdout } = await run(process.execPath, args, {
        timeout: LIMIT,
        killSignal: "SIGKILL",
      }).catch((e) => {
        throw new Error(
          e.killed
            ? `The scan did not end within ${LIMIT / 1000} seconds.`
            : `The scan crashed.\n${e.stderr}`
        )
      })
      expect(JSON.parse(stdout)).toEqual({ unreadable: [], tooSlow: false })
    },
    LIMIT + 10_000
  )
})
