import type { Field } from "../types"

/**
 * Just enough SQL to replay a migrations folder: tables and columns as they
 * stand after the last file. Anything else in the files is skipped.
 */
export type SqlTable = {
  name: string
  fields: Field[]
  refs: { field: string; table: string }[]
  file: string
  line: number
}

type Token = { text: string; line: number; quoted?: boolean }

export function tokenize(sql: string, firstLine = 1): Token[] {
  const out: Token[] = []
  let line = firstLine
  let i = 0
  const count = (s: string) => {
    for (const c of s) if (c === "\n") line++
  }
  while (i < sql.length) {
    const rest = sql.slice(i, i + 200)
    let m: RegExpExecArray | null
    if ((m = /^\s+/.exec(rest))) {
      count(m[0])
      i += m[0].length
    } else if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", i)
      i = end < 0 ? sql.length : end
    } else if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", i + 2)
      const stop = end < 0 ? sql.length : end + 2
      count(sql.slice(i, stop))
      i = stop
    } else if ((m = /^\$(\w*)\$/.exec(rest))) {
      // A function body; whatever it contains has not run yet.
      const end = sql.indexOf(m[0], i + m[0].length)
      const stop = end < 0 ? sql.length : end + m[0].length
      out.push({ text: "$$", line })
      count(sql.slice(i, stop))
      i = stop
    } else if (rest[0] === "'") {
      let j = i + 1
      while (j < sql.length && (sql[j] !== "'" || sql[j + 1] === "'")) {
        j += sql[j] === "'" ? 2 : 1
      }
      out.push({ text: "''", line })
      count(sql.slice(i, j + 1))
      i = j + 1
    } else if (rest[0] === '"' || rest[0] === "`" || rest[0] === "[") {
      const close = rest[0] === "[" ? "]" : rest[0]
      const end = sql.indexOf(close, i + 1)
      if (end < 0) break
      const text = sql.slice(i + 1, end)
      if (close === "]" && !/^[A-Za-z_]\w*$/.test(text)) {
        out.push({ text: "[", line }) // an array, not a quoted name
        i++
      } else {
        out.push({ text, line, quoted: true })
        i = end + 1
      }
    } else if ((m = /^[A-Za-z_][\w$]*/.exec(rest))) {
      out.push({ text: m[0].toLowerCase(), line })
      i += m[0].length
    } else {
      out.push({ text: sql[i], line })
      i++
    }
  }
  return out
}

const NOT_COLUMNS = new Set([
  "constraint",
  "primary",
  "foreign",
  "unique",
  "check",
  "exclude",
  "like",
  "index",
  "key",
])
const TYPE_ENDS = new Set([
  "not",
  "null",
  "default",
  "primary",
  "unique",
  "references",
  "check",
  "constraint",
  "generated",
  "collate",
  "auto_increment",
  "on",
])

export function replay(
  files: { file: string; text: string; line?: number }[]
): SqlTable[] {
  const tables = new Map<string, SqlTable>()
  for (const { file, text, line } of files) {
    for (const st of statements(tokenize(text, line))) apply(st, file, tables)
  }
  return [...tables.values()]
}

function statements(tokens: Token[]): Token[][] {
  const out: Token[][] = [[]]
  for (const t of tokens) {
    if (t.text === ";" && !t.quoted) out.push([])
    else out[out.length - 1].push(t)
  }
  return out.filter((s) => s.length)
}

function apply(t: Token[], file: string, tables: Map<string, SqlTable>) {
  let i = 0
  const at = (...words: string[]) =>
    words.every((w, k) => t[i + k]?.text === w && !t[i + k].quoted)
  const eat = (...words: string[]) =>
    at(...words) && ((i += words.length), true)
  /** schema.name → name */
  const name = () => {
    let n = t[i++]?.text ?? ""
    while (t[i]?.text === "." && t[i + 1]) {
      n = t[i + 1].text
      i += 2
    }
    return n
  }

  if (eat("create")) {
    // A temporary table is gone when the session ends.
    if (at("temp") || at("temporary") || at("global") || at("local")) return
    eat("unlogged")
    if (!eat("table")) return
    eat("if", "not", "exists")
    const line = t[0].line
    const exists = t.slice(0, i).some((x) => x.text === "exists")
    const n = name()
    if (!n || (exists && tables.has(n))) return
    const table: SqlTable = { name: n, fields: [], refs: [], file, line }
    if (t[i]?.text === "(") {
      for (const part of split(t, i + 1)) column(part, table)
    }
    tables.set(n, table)
    return
  }
  if (eat("drop", "table")) {
    eat("if", "exists")
    do tables.delete(name())
    while (eat(","))
    return
  }
  if (!eat("alter", "table")) return
  eat("if", "exists")
  eat("only")
  const n = name()
  const table = tables.get(n)
  if (!table) return
  for (const part of split(t, i)) {
    i = t.indexOf(part[0])
    if (eat("rename", "to")) {
      tables.delete(n)
      table.name = name()
      tables.set(table.name, table)
      for (const other of tables.values()) {
        for (const r of other.refs) if (r.table === n) r.table = table.name
      }
    } else if (eat("rename")) {
      eat("column")
      const from = name()
      if (!eat("to")) continue
      const to = name()
      for (const f of table.fields) if (f.name === from) f.name = to
      for (const r of table.refs) if (r.field === from) r.field = to
    } else if (eat("add")) {
      const explicit = eat("column")
      eat("if", "not", "exists")
      const rest = part.slice(part.indexOf(t[i]))
      if (explicit || !NOT_COLUMNS.has(rest[0]?.text)) column(rest, table)
      else foreign(rest, table)
    } else if (eat("drop")) {
      if (at("constraint")) continue
      eat("column")
      eat("if", "exists")
      const c = name()
      table.fields = table.fields.filter((f) => f.name !== c)
      table.refs = table.refs.filter((r) => r.field !== c)
    } else if (eat("alter")) {
      eat("column")
      const c = name()
      eat("set", "data")
      if (!eat("type")) continue
      const f = table.fields.find((x) => x.name === c)
      if (f) f.type = typeText(part.slice(part.indexOf(t[i])))
    }
  }
}

/** Split on top-level commas from `start` to the closing bracket. */
function split(t: Token[], start: number): Token[][] {
  const parts: Token[][] = [[]]
  let depth = 0
  for (let i = start; i < t.length; i++) {
    const x = t[i].quoted ? "" : t[i].text
    if (x === ")" && depth === 0) break
    if (x === "(" || x === "[") depth++
    if (x === ")" || x === "]") depth--
    if (x === "," && depth === 0) parts.push([])
    else parts[parts.length - 1].push(t[i])
  }
  return parts.filter((p) => p.length)
}

function typeText(t: Token[]): string {
  let out = ""
  let depth = 0
  for (const x of t) {
    if (depth === 0 && TYPE_ENDS.has(x.text)) break
    if (x.text === "(") depth++
    if (x.text === ")") depth--
    out += /^\w/.test(x.text) && /\w$/.test(out) ? ` ${x.text}` : x.text
  }
  return out
}

function column(t: Token[], table: SqlTable) {
  if (!t[0]) return
  if (!t[0].quoted && NOT_COLUMNS.has(t[0].text)) return foreign(t, table)
  const name = t[0].text
  if (table.fields.some((f) => f.name === name)) return
  table.fields.push({ name, type: typeText(t.slice(1)) })
  const target = referenced(t)
  if (target) table.refs.push({ field: name, table: target })
}

function foreign(t: Token[], table: SqlTable) {
  const k = t.findIndex((x) => x.text === "foreign" && !x.quoted)
  const target = referenced(t)
  if (k < 0 || !target) return
  const open = t.findIndex((x, i) => i > k && x.text === "(")
  const close = t.findIndex((x, i) => i > open && x.text === ")")
  const cols = t.slice(open + 1, close).filter((x) => x.text !== ",")
  table.refs.push({ field: cols.map((c) => c.text).join(", "), table: target })
}

function referenced(t: Token[]): string | null {
  let k = t.findIndex((x) => x.text === "references" && !x.quoted)
  if (k < 0) return null
  let n = t[++k]?.text ?? null
  while (t[k + 1]?.text === "." && t[k + 2]) {
    n = t[k + 2].text
    k += 2
  }
  return n
}

/** Table names a query mentions. */
export function mentioned(sql: string): string[] {
  const out = new Set<string>()
  const re =
    /\b(?:from|join|into|update)\s+(?:only\s+)?(?:"?\w+"?\.)?"?([a-z_]\w*)"?/gi
  for (let m; (m = re.exec(sql));) out.add(m[1].toLowerCase())
  return [...out]
}
