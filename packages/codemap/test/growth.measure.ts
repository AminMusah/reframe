/** Started by growth.test.ts. Writes one line of JSON for each shape. */
import { writeSync } from "node:fs"

import { scan } from "../src/scan"
import { loadLanguages } from "../src/syntax"
import { SHAPES, type Shape } from "./growth.shapes"

export type Measured = {
  shape: string
  /** Processor time in milliseconds, at the size and at twice the size. */
  once: number
  twice: number
  tooSlow: boolean
  /** Files the scanner gave up on: that is quick, and proves nothing. */
  unreadable: string[]
  crashed: string | null
}

function measure(shape: string, { size, files }: Shape): Measured {
  const unreadable = new Set<string>()
  // Processor time, so that waiting for other programs is not counted.
  const work = (n: number) => {
    const project = new Map(Object.entries(files(n)))
    const before = process.cpuUsage()
    for (const file of scan(project, "x").broken) unreadable.add(file)
    const { user, system } = process.cpuUsage(before)
    return Math.round((user + system) / 1000)
  }
  let once = Infinity
  let twice = Infinity
  let tooSlow = false
  let crashed: string | null = null
  try {
    work(3)
    // A busy machine can only make a scan look slower, never faster. So the
    // best of several counts, and only one that is slow every time is too slow.
    for (let i = 0; i < 6; i++) {
      once = Math.min(once, work(size))
      twice = Math.min(twice, work(2 * size))
      // Windows counts in steps of 16 ms, so a short time says nothing.
      tooSlow = twice > 1000 && twice > 6 * once
      if (!tooSlow) break
    }
  } catch (e) {
    crashed = String(e)
  }
  return { shape, once, twice, tooSlow, unreadable: [...unreadable], crashed }
}

await loadLanguages(["a.ts"])
for (const [name, shape] of Object.entries(SHAPES)) {
  // At once: a scan that never ends would keep an ordinary write from leaving.
  writeSync(1, JSON.stringify(measure(name, shape)) + "\n")
}
