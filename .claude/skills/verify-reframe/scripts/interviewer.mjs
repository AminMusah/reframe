/**
 * An interviewer that says what it was told to, so a journey can go through an
 * interview with the real panel, the real server and no paid key.
 *
 * It is put into the private copy of the app that `launch` makes, and only
 * there: the app in this repo has nothing of it, so neither has what is
 * deployed. What it says comes with the key.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const KEY = "sk-ant-scripted-"
const SCRIPT = `
  const script = input.apiKey.startsWith("${KEY}")
    ? JSON.parse(atob(input.apiKey.slice(${KEY.length}).replace(/-/g, "+").replace(/_/g, "/")))
    : null
`
const INTERVIEW = `${SCRIPT}
  if (script) {
    await new Promise((r) => setTimeout(r, script.thinks ?? 300))
    const said = input.history.filter((turn) => turn.role === "assistant")
    const isAgain = input.history.some(
      (turn) => turn.role === "user" && turn.answer.endsWith("Staff")
    )
    const turns = (isAgain && script.again) || script.turns
    return turns[said.length] as InterviewTurn
  }
`
const SKETCH = `${SCRIPT}
  if (script) {
    await new Promise((r) => setTimeout(r, script.thinks ?? 300))
    return normalize(script.sketch)
  }
`

export function installIn(app) {
  const inside = path.relative(path.join(os.tmpdir(), "reframe-verify"), app)
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside))
    throw new Error(`Not a private copy: ${app}`)
  const after = (file, starts, code) => {
    const to = path.join(app, file)
    let text = fs.readFileSync(to, "utf8").replaceAll("\r\n", "\n")
    for (const start of starts) {
      const at = text.search(start)
      if (at < 0) throw new Error(`${file} changed: ${start} is not in it`)
      const body = at + text.slice(at).match(start)[0].length
      text = text.slice(0, body) + code + text.slice(body)
    }
    fs.writeFileSync(to, text)
  }
  after("lib/llm/interview.ts", [/\): Promise<InterviewTurn> \{\n/], INTERVIEW)
  after(
    "lib/llm/sketch.ts",
    [
      /export async function sketchFromDescription\([^{]*\{\n/,
      /export async function sketchFromReference\([^{]*\{\n/,
    ],
    SKETCH
  )
}

/**
 * `turns`, `sketch`, and how many milliseconds it `thinks`. With `again`, those
 * are its turns once somebody answers `Staff`.
 */
export const keyFor = (script) =>
  KEY + Buffer.from(JSON.stringify(script)).toString("base64url")

export const question = (text, more = {}) => ({
  kind: "question",
  text,
  options: ["Customers", "Staff"],
  reason: "The drawing does not say.",
  elementIds: [],
  ops: [],
  change: null,
  ...more,
})
const ops = (label) => [
  {
    op: "add",
    ref: "new1",
    type: "rectangle",
    label,
    place: { relative: "right", of: "r1" },
  },
]
/** A question that comes with a new box in the drawing. */
export const adds = (label) =>
  question(`What is in ${label}?`, {
    ops: ops(label),
    change: `Added ${label}`,
  })
/** The box alone; the interviewer goes on by itself after it. */
export const addsFirst = (label) => ({
  kind: "edit",
  text: `Adding ${label}`,
  ops: ops(label),
})
export const redraws = {
  kind: "sketch",
  text: "Drawing the flow",
  instruction: "a flow",
  mode: "add",
}
export const twoBoxes = {
  canvas: { w: 100, h: 60 },
  nodes: ["Alpha", "Beta"].map((label, i) => ({
    ref: `n${i + 1}`,
    type: "rectangle",
    label,
    x: 5 + 55 * i,
    y: 5,
    w: 30,
    h: 20,
  })),
  arrows: [{ from: "n1", to: "n2", label: null, bidirectional: false }],
}
