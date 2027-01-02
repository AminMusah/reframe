import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { beforeAll, describe, expect, test } from "vitest"

import type { Measured } from "./growth.measure"
import { SHAPES } from "./growth.shapes"

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href
const measure = fileURLToPath(new URL("growth.measure.ts", import.meta.url))

/** All of it takes about 4 seconds; a machine with too much to do gets this. */
const LIMIT = 120_000

/**
 * Work has to grow in step with the code. The scans run in a process of their
 * own, because one that never ends can only be stopped from outside.
 */
describe("twice the code is not many times the work", () => {
  const shapes = Object.keys(SHAPES)
  const results = new Map<string, Measured>()
  let ended = ""

  beforeAll(
    () =>
      new Promise<void>((done) => {
        execFile(
          process.execPath,
          ["--import", tsx, measure],
          { timeout: LIMIT, killSignal: "SIGKILL" },
          (error, stdout, stderr) => {
            for (const line of stdout.split("\n").filter(Boolean)) {
              const result: Measured = JSON.parse(line)
              results.set(result.shape, result)
            }
            const why = error?.killed
              ? `did not end within ${LIMIT / 1000} seconds`
              : `stopped the process: ${stderr}`
            ended = `"${shapes[results.size]}" ${why}`
            done()
          }
        )
      }),
    LIMIT + 10_000
  )

  test.each(shapes)("%s", (shape) => {
    const result = results.get(shape)
    if (!result) throw new Error(ended)
    expect(result).toMatchObject({
      crashed: null,
      unreadable: [],
      tooSlow: false,
    })
  })
})
