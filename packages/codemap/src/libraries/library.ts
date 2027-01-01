import type { DATABASES } from "../catalog"
import type { Ledger } from "../ledger"
import type { Linker, Mark, Origin, Placed } from "../link"
import type { Call, Shape, Value } from "../syntax/value"
import type { Field } from "../types"

export type Engine = keyof typeof DATABASES

export type TableClaim = {
  name: string
  /** null: there should be fields, and they could not be read. */
  fields: Field[] | null
  /** A class that is kept in the table of its parent, with these fields too. */
  adds?: true
  /** Some fields come from code that could not be followed. */
  partial?: boolean
  refs: Ref[]
  /** The class it is for, when that is not the one that was asked about. */
  of?: Shape
  /** How code reaches it: `context.Orders`. */
  via?: string
  /** It only connects two others; the same one may be claimed from both. */
  joins?: true
  /** Migrations make the table; this is only a class for it. */
  elsewhere?: true
  /** Where it is defined, when that is not where it was found. */
  at?: { file: string; line: number }
}
export type Ref = {
  field: string
  /** The other table is the one that points here. */
  back?: true
  /** By the table's name, its class's name, or the call or class itself. */
  to: { name: string } | { class: string } | { made: Call | Shape }
}

/** "It is one, and this is why it cannot be read" is an answer; silence is not. */
export type Unreadable = { unreadable: string }
type Found = (TableClaim | Unreadable)[]

/**
 * How one library declares tables. It is asked about calls and classes that
 * use something from the library, and sees values and origins: no syntax, no
 * source text.
 */
export type Library = {
  name: string
  modules: RegExp
  /** Other packages with base classes for its tables. What those bring along
   * is not known, which is then said. */
  beyond?: RegExp
  /** Where its tables are; "sql" when only the connection can tell. */
  database: (o: Origin) => Engine
  /** The connection is in settings that are never read, not in code. */
  configured?: true
  /** Migrations written in code, applied in order. */
  history?: {
    /** Of all files, SQL included: those it runs, in that order. */
    files: (all: string[]) => string[]
    apply: (at: Placed, ledger: Ledger, link: Linker) => void
  }
  /** A call that opens a connection, and to what. null: it does not. */
  connects?: (
    call: Call,
    o: Origin,
    file: string,
    link: Linker
  ) => Engine | "unknown" | null
  /** The same for a setting: `DATABASES = {…}`. */
  settings?: (
    name: string,
    value: Value,
    file: string,
    link: Linker
  ) => (Engine | "unknown")[]
  /** Functions that declare tables. */
  calls?: {
    declares: (o: Origin) => boolean
    read: (call: Call, file: string, link: Linker, o: Origin) => Found
  }
  /** Annotations and base classes that make a class a table. */
  classes?: {
    declares: (o: Origin) => boolean
    read: (shape: Shape, file: string, link: Linker, by: Mark) => Found
    /** Something in the class itself proves it, whatever it is built on. */
    shows?: (shape: Shape, file: string, link: Linker) => Mark | null
    /** What only a table has. A class with one, built on something nobody
     * knows, is probably a table. */
    column?: (o: Origin) => boolean
  }
  /**
   * `(db) => db.model("Order", …)`: nothing says what `db` is, but the call
   * can only mean one thing. What the receiver must be, or null. Only asked in
   * projects that use the library.
   */
  handed?: (method: string, args: Value[]) => Origin | null
  /**
   * Things that only matter as part of a table. One that no table turned out
   * to use is reported, in these words.
   */
  parts?: { is: (o: Origin) => boolean; called: string }[]
}

/** Migrations run by the number in front of their names, wherever they are. */
export const byNumber = (files: string[]) => {
  const name = (f: string) => f.slice(f.lastIndexOf("/") + 1)
  return files.sort(
    (a, b) =>
      name(a).localeCompare(name(b), "en", { numeric: true }) ||
      (a < b ? -1 : 1)
  )
}

/** An argument that is given by its name: `null: false`, `primary_key=True`. */
export function byName(args: Value[], ...names: string[]): Value | undefined {
  for (const a of args) {
    if (a.is !== "record") continue
    const e = a.entries.find((x) => names.includes(x.key))
    if (e) return e.value
  }
  return undefined
}

/** The words that drivers and connection strings use. */
export function sqlEngine(word: string | null | undefined): Engine | null {
  if (!word) return null
  const engines: [RegExp, Engine][] = [
    [
      /^(postgres|postgresql|postgis|cockroachdb|aurora-postgres|pgx|pg)$/,
      "postgres",
    ],
    [/^(mysql|mysql2|mariadb|aurora-mysql)$/, "mysql"],
    [/sqlite|^(sqljs|libsql|file)$/, "sqlite"],
    [/^(mssql|sqlserver|tedious)$/, "mssql"],
    [/^mongodb(\+srv)?$/, "mongodb"],
  ]
  return engines.find(([re]) => re.test(word))?.[1] ?? null
}
