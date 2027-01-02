/** `growth.measure.ts <shape>`: started by growth.test.ts, once for each shape. */
import { scan } from "../src/scan"
import { loadLanguages } from "../src/syntax"
import { SHAPES } from "./growth.shapes"

const { size, files } = SHAPES[process.argv[2]]
await loadLanguages(["a.ts"])

const unreadable = new Set<string>()
/** Processor time, so that waiting for other programs is not counted. */
function work(n: number): number {
  const project = new Map(Object.entries(files(n)))
  const before = process.cpuUsage()
  for (const file of scan(project, "x").broken) unreadable.add(file)
  const { user, system } = process.cpuUsage(before)
  return (user + system) / 1000
}

// A busy machine can only make a scan look slower, never faster. So the best
// of several counts, and only a scan that is slow every time is too slow.
work(3)
let once = Infinity
let twice = Infinity
let tooSlow = true
for (let i = 0; i < 6 && tooSlow; i++) {
  once = Math.min(once, work(size))
  twice = Math.min(twice, work(2 * size))
  tooSlow = twice > 200 && twice > 6 * once
}
console.error(`${once.toFixed(0)} ms, then ${twice.toFixed(0)} ms`)
console.log(JSON.stringify({ unreadable: [...unreadable], tooSlow }))
