import { Ledger } from "../ledger"

/**
 * Just enough SQL to replay a migrations folder: tables and columns as they
 * stand after the last file. Anything else in the files is skipped.
 */
type Token = { text: string; line: number; quoted?: boolean }

/** Marks between which a file says how to undo it: goose, dbmate, sql-migrate, Play. */
const DOWN =
  /^[ \t]*(--|#)[- \t]*(\+(goose|migrate)[ \t]+|migrate:|[!@])(down|undo)/i
const UP = /^[ \t]*(--|#)[- \t]*(\+(goose|migrate)[ \t]+|migrate:|[!@])up/i

/** SQL Server renames with a procedure: `EXEC sp_rename N'dbo.a.x', N'y', 'COLUMN'`. */
function renamed(line: string): string {
  const m =
    /\bexec(?:ute)?\s+(?:sys\.)?sp_rename\s+N?'([^']+)'\s*,\s*N?'([^']+)'(\s*,\s*N?'COLUMN')?/i.exec(
      line
    )
  if (!m) return line
  const parts = m[1].replace(/[[\]]/g, "").split(".")
  const column = m[3] ? `column [${parts.pop()}] ` : ""
  return `;alter table [${parts.pop()}] rename ${column}to [${m[2]}];`
}

/** What runs, line by line: no undoing, and a ";" where a tool ends a batch. */
function running(sql: string): string {
  let down = false
  return sql
    .split("\n")
    .map((line) => {
      if (DOWN.test(line)) down = true
      else if (UP.test(line)) down = false
      // SQL Server's GO, Oracle's /, and commands for psql itself.
      if (/^\s*(go(\s+\d+)?|\/)\s*;?\s*$/i.test(line)) return ";"
      return down || /^\\[a-z!]/i.test(line) ? "" : renamed(line)
    })
    .join("\n")
}

/** Where a text in quotes ends. MySQL also writes a quote as \'. */
function endOfText(sql: string, from: number, mysql: boolean): number {
  for (let j = from + 1; j < sql.length; j++) {
    if (sql[j] === "\\" && mysql) j++
    else if (sql[j] === "\\" && sql[j + 1] === "'") {
      // 'C:\', is a whole text; 'it\'s' goes on.
      if (!/^'\s*([,);]|$)/.test(sql.slice(j + 1, j + 40))) j++
    } else if (sql[j] === "'") {
      if (sql[j + 1] !== "'") return j
      j++
    }
  }
  return -1
}

export function tokenize(text: string, firstLine = 1): Token[] {
  const sql = running(text)
  const mysql = /`\w+`|\bengine\s*=|\bauto_increment\b/i.test(sql)
  const out: Token[] = []
  let line = firstLine
  let i = 0
  const count = (s: string) => {
    for (const c of s) if (c === "\n") line++
  }
  const skipTo = (end: number) => {
    const stop = end < 0 ? sql.length : end
    count(sql.slice(i, stop))
    i = stop
  }
  while (i < sql.length) {
    const rest = sql.slice(i, i + 200)
    let m: RegExpExecArray | null
    if ((m = /^\s+/.exec(rest))) skipTo(i + m[0].length)
    else if (
      (m = /^##?\w+/.exec(rest)) &&
      /^(table|into|from|join|update|exists|on)$/.test(out.at(-1)?.text ?? "")
    ) {
      // SQL Server's `#orders`: a place to work, not a comment.
      out.push({ text: m[0], line })
      i += m[0].length
    } else if (rest.startsWith("--") || /^#(?![>-])/.test(rest)) {
      const end = sql.indexOf("\n", i)
      i = end < 0 ? sql.length : end
    } else if ((m = /^(\{\{.*?\}\}|\$\{\w*\})\.?(?=[\w"`])/.exec(rest))) {
      // `{{.prefix}}orders`: a template; the name is what follows.
      i += m[0].length
    } else if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", i + 2)
      skipTo(end < 0 ? end : end + 2)
    } else if ((m = /^\$(\w*)\$/.exec(rest))) {
      const end = sql.indexOf(m[0], i + m[0].length)
      // `do $$ … $$` runs at once; any other body has not run yet.
      const last = out.findLastIndex((t) => t.text === ";")
      if (out[last + 1]?.text === "do") {
        const body = sql.slice(i + m[0].length, end < 0 ? undefined : end)
        out.push({ text: ";", line }, ...tokenize(body, line))
        out.push({ text: ";", line })
      } else out.push({ text: "$$", line })
      skipTo(end < 0 ? end : end + m[0].length)
    } else if (rest[0] === "'") {
      const end = endOfText(sql, i, mysql)
      const inside = end < 0 ? "" : sql.slice(i, end)
      // A quote that belongs to nobody would swallow the tables after it.
      if (end < 0 || /;[^;]*\n\s*create\s+table\b/i.test(inside)) i++
      else {
        out.push({ text: "''", line })
        skipTo(end + 1)
      }
    } else if (rest[0] === '"' || rest[0] === "`" || rest[0] === "[") {
      const close = rest[0] === "[" ? "]" : rest[0]
      const end = sql.indexOf(close, i + 1)
      const name = sql.slice(i + 1, end < 0 ? i + 1 : end)
      if (close === "]" && !/^[\p{L}_][\p{L}\p{N}_ ]*$/u.test(name)) {
        out.push({ text: "[", line }) // an array, not a quoted name
        i++
      } else if (end < 0 || name.includes("\n")) i++
      else {
        out.push({ text: name, line, quoted: true })
        i = end + 1
      }
    } else if ((m = /^copy\b[^;]*\bfrom\s+stdin\b[^;]*;/i.exec(rest))) {
      // Rows follow, as they are, up to a line with a dot.
      const end = sql.indexOf("\n\\.", i)
      skipTo(end < 0 ? i + m[0].length : end + 3)
    } else if ((m = /^[\p{L}_][\p{L}\p{N}_$]*/u.exec(rest))) {
      out.push({ text: m[0].toLowerCase(), line })
      i += m[0].length
    } else if ((m = /^\d+(\.\d+)?/.exec(rest))) {
      out.push({ text: m[0], line })
      i += m[0].length
    } else {
      out.push({ text: sql[i], line })
      i++
    }
  }
  return out
}

/** `unique (a, b)` is a rule about columns; `key text` is a column called key. */
function isRule(t: Token[]): boolean {
  const word = (i: number) => (t[i]?.quoted ? "" : t[i]?.text)
  const first = word(0) ?? ""
  if (/^(constraint|primary|foreign|unique|check|exclude)$/.test(first))
    return true
  if (first === "period") return word(1) === "for"
  if (!/^(index|key|fulltext|spatial)$/.test(first)) return false
  let i = /^(index|key)$/.test(word(1) ?? "") ? 2 : 1
  if (t[i]?.text !== "(" && t[i]?.text !== "using") i++
  if (word(i) === "using") return true
  // `key name (a)`, but `key varchar(20)`.
  return t[i]?.text === "(" && !/^\d/.test(t[i + 1]?.text ?? "1")
}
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

const AFTER_NAME =
  /^(like|as|using|partition|of|on|with|without|engine|select|clone|comment|inherits|default|character|charset|collate|tablespace|row|stored|location|strict|cluster|options?|in|begin|end|if|go|insert|set|exec|print)$/

export function replay(
  files: { file: string; text: string; line?: number }[],
  ledger = new Ledger()
): Ledger {
  for (const { file, text, line } of files) {
    for (const st of statements(tokenize(text, line))) {
      apply(st, file, ledger)
    }
  }
  return ledger
}

function statements(tokens: Token[]): Token[][] {
  const out: Token[][] = [[]]
  let depth = 0
  tokens.forEach((t, i) => {
    const x = t.quoted ? "" : t.text
    if (x === "(") depth++
    if (x === ")") depth = Math.max(0, depth - 1)
    if (x === ";") depth = 0
    // SQL Server needs no ";": `if … begin create table`.
    const starts =
      depth === 0 &&
      /^(create|alter|drop|rename)$/.test(x) &&
      onTable(tokens, i)
    if (x === ";" || starts) out.push([])
    if (x !== ";") out[out.length - 1].push(t)
  })
  return out.filter((s) => s.length)
}

const KINDS =
  /^(or|replace|temp|temporary|global|local|unlogged|virtual|foreign|external)$/
function onTable(t: Token[], i: number): boolean {
  do i++
  while (t[i] && !t[i].quoted && KINDS.test(t[i].text))
  return t[i]?.text === "table" && !t[i].quoted
}

function apply(t: Token[], file: string, ledger: Ledger) {
  const { tables, schemas } = ledger
  let i = 0
  const at = (...words: string[]) =>
    words.every((w, k) => t[i + k]?.text === w && !t[i + k].quoted)
  const eat = (...words: string[]) =>
    at(...words) && ((i += words.length), true)
  /** schema.name → name, unless another schema has one of that name. */
  const name = () => {
    let n = t[i++]?.text ?? ""
    let schema = ""
    while (t[i]?.text === "." && t[i + 1]) {
      schema = n
      n = t[i + 1].text
      i += 2
    }
    n = ledger.known(n)
    schema = schema.toLowerCase()
    const taken = schema && schemas.get(n)
    if (schema && !tables.has(n)) schemas.set(n, schema)
    return taken && taken !== schema && tables.has(n)
      ? ledger.known(`${schema}.${n}`)
      : n
  }

  if (eat("create")) {
    // A temporary table is gone when the session ends.
    const from = i
    while (t[i] && !t[i].quoted && KINDS.test(t[i].text)) i++
    const kinds = t.slice(from, i).map((x) => x.text)
    if (kinds.some((k) => /^(temp|global|local)/.test(k))) return
    if (!eat("table")) return
    eat("if", "not", "exists")
    const line = t[0].line
    const exists = t.slice(0, i).some((x) => x.text === "exists")
    const n = name()
    // `create table %s`: the program fills it in.
    if (!/^[\p{L}\p{N}_.$ -]+$/u.test(n) || !/[\p{L}_]/u.test(n)) {
      ledger.lost.push({ file, line })
      return
    }
    if (exists && tables.has(n)) return
    if (n.startsWith("#")) return
    // "Create table orders failed": not SQL after all.
    if (
      t[i] &&
      !t[i].quoted &&
      /^\w/.test(t[i].text) &&
      !AFTER_NAME.test(t[i].text)
    )
      return
    // A piece of another table.
    if (at("partition", "of")) return
    ledger.create(n, file, line)
    if (eat("like")) return ledger.copy(name(), n)
    if (eat("using")) i++
    if (t[i]?.text === "(") {
      for (const part of split(t, i + 1)) column(part, n, ledger)
    }
    return
  }
  if (eat("drop", "table")) {
    eat("if", "exists")
    do ledger.drop(name())
    while (eat(","))
    return
  }
  if (eat("rename", "table")) {
    do {
      const from = name()
      if (eat("to")) ledger.rename(from, name())
    } while (eat(","))
    return
  }
  if (!eat("alter", "table")) return
  eat("if", "exists")
  eat("only")
  const n = name()
  if (!tables.has(n)) return
  for (const part of split(t, i)) {
    i = t.indexOf(part[0])
    if (eat("rename", "to")) {
      ledger.rename(n, name())
    } else if (eat("rename")) {
      eat("column")
      const from = name()
      if (!eat("to")) continue
      ledger.renameColumn(n, from, name())
    } else if (eat("add")) {
      const explicit = eat("column")
      eat("if", "not", "exists")
      const rest = part.slice(part.indexOf(t[i]))
      if (explicit || !isRule(rest)) column(rest, n, ledger)
      else foreign(rest, n, ledger)
    } else if (eat("change") || eat("modify")) {
      const renames = t[i - 1].text === "change"
      eat("column")
      const from = name()
      const to = renames ? name() : from
      ledger.renameColumn(n, from, to)
      ledger.retype(n, to, typeText(part.slice(part.indexOf(t[i]))))
    } else if (eat("drop")) {
      if (
        /^(constraint|primary|foreign|index|key|check)$/.test(t[i]?.text) &&
        t[i + 1] &&
        part.includes(t[i + 1])
      )
        continue
      eat("column")
      eat("if", "exists")
      ledger.dropColumn(n, name())
    } else if (eat("alter")) {
      eat("column")
      const c = name()
      eat("set", "data")
      if (!eat("type")) continue
      ledger.retype(n, c, typeText(part.slice(part.indexOf(t[i]))))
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

function column(t: Token[], table: string, ledger: Ledger) {
  if (!t[0]) return
  if (isRule(t)) return foreign(t, table, ledger)
  // `like orders including all`
  const like = t[0].text === "like" && !t[0].quoted && t[1]?.text
  if (like && ledger.tables.has(like)) return ledger.copy(like, table)
  ledger.column(table, t[0].text, typeText(t.slice(1)), referenced(t))
}

function foreign(t: Token[], table: string, ledger: Ledger) {
  const k = t.findIndex((x) => x.text === "foreign" && !x.quoted)
  const target = referenced(t)
  if (k < 0 || !target) return
  const open = t.findIndex((x, i) => i > k && x.text === "(")
  const close = t.findIndex((x, i) => i > open && x.text === ")")
  const cols = t.slice(open + 1, close).filter((x) => x.text !== ",")
  ledger.ref(table, cols.map((c) => c.text).join(", "), target)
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
