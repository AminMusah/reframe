import type { DATABASES } from "../catalog"
import type { Linker, Origin } from "../link"
import type { Call, Shape, Value } from "../syntax/value"
import type { Field } from "../types"

export type Engine = keyof typeof DATABASES

export type TableClaim = {
  name: string
  /** null: there should be fields, and they could not be read. */
  fields: Field[] | null
  /** Some fields come from code that could not be followed. */
  partial?: boolean
  refs: Ref[]
  /** Where it is defined, when that is not where it was found. */
  at?: { file: string; line: number }
}
export type Ref = {
  field: string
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
  /** Where its tables are; "sql" when only the connection can tell. */
  database: (o: Origin) => Engine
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
  ) => Engine | "unknown" | null
  /** Functions that declare tables. */
  calls?: {
    declares: (o: Origin) => boolean
    read: (call: Call, file: string, link: Linker) => Found
  }
  /** Annotations and base classes that make a class a table. */
  classes?: {
    declares: (o: Origin) => boolean
    read: (
      shape: Shape,
      file: string,
      link: Linker,
      by: { origin: Origin; call: Call | null }
    ) => Found
  }
  /**
   * `(db) => db.model("Order", …)`: nothing says what `db` is, but the call
   * can only mean one thing. What the receiver must be, or null. Only asked in projects that use the library.
   */
  handed?: (method: string, args: Value[]) => Origin | null
  /**
   * Things that only matter as part of a table. One that no table turned out
   * to use is reported, in these words.
   */
  parts?: { is: (o: Origin) => boolean; called: string }[]
}

/** The words that drivers and connection strings use. */
export function sqlEngine(word: string | null | undefined): Engine | null {
  if (!word) return null
  const engines: [RegExp, Engine][] = [
    [
      /^(postgres|postgresql|postgis|cockroachdb|aurora-postgres|pg)$/,
      "postgres",
    ],
    [/^(mysql|mysql2|mariadb|aurora-mysql)$/, "mysql"],
    [/sqlite|^(sqljs|libsql|file)$/, "sqlite"],
    [/^(mssql|sqlserver|tedious)$/, "mssql"],
    [/^mongodb(\+srv)?$/, "mongodb"],
  ]
  return engines.find(([re]) => re.test(word))?.[1] ?? null
}
