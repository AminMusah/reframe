import { readFileSync } from "node:fs"

import { expect, test } from "vitest"

import { LIBRARIES } from "../src/libraries"

test("every library has an example", () => {
  const files = ["libraries.test.ts", "languages.test.ts"]
  const text = files
    .map((f) => readFileSync(new URL(f, import.meta.url), "utf8"))
    .join("\n")
  const without = LIBRARIES.filter(
    ({ name }) =>
      !new RegExp(`^  ("${name}"|${name}): \\{|library: "${name}"`, "m").test(
        text
      )
  )
  expect(without.map((l) => l.name)).toEqual([])
})
