import type { FileFacts } from "./facts"
import { csharp } from "./csharp"
import { go } from "./go"
import { java } from "./java"
import { extract } from "./javascript"
import { php } from "./php"
import { python } from "./python"
import { ruby } from "./ruby"
import { loadParser, readTree, type Grammar } from "./tree"

/**
 * Every language that is read. A new one is one file and one line here, and
 * goes in once it does well on projects it was not written with. Until then the
 * map says that its files were not read.
 */
type Language = { files: RegExp; grammar?: Grammar }

export const JAVASCRIPT = /\.[cm]?[jt]sx?$/
const LANGUAGES: Language[] = [
  { files: JAVASCRIPT },
  { files: /\.py$/, grammar: python },
  { files: /\.java$/, grammar: java },
  { files: /\.cs$/, grammar: csharp },
  { files: /\.go$/, grammar: go },
  { files: /\.rb$/, grammar: ruby },
  { files: /\.php$/, grammar: php },
]

export const isCode = (path: string) =>
  LANGUAGES.some((l) => l.files.test(path))

/** Has to be done once before code in other languages is read. */
export async function loadLanguages(paths: Iterable<string>) {
  const needed = new Set<string>()
  for (const p of paths) {
    const g = LANGUAGES.find((l) => l.files.test(p))?.grammar
    if (g) needed.add(g.parser)
  }
  await Promise.all([...needed].map(loadParser))
}

export function readCode(path: string, text: string): FileFacts {
  const g = LANGUAGES.find((l) => l.files.test(path))?.grammar
  return g ? readTree(g, path, text) : extract(path, text)
}
