import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"

import { scanAt, summary } from "./history"
import { HISTORY } from "./history.expected"

const repo = fileURLToPath(new URL("../../..", import.meta.url))

test.each(HISTORY)("$commit: $why", ({ commit, why, ...expected }) => {
  void why
  expect(summary(scanAt(repo, commit))).toEqual(expected)
}, 30_000)
