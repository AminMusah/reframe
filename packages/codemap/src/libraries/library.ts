import type { DATABASES } from "../catalog"
import type { Linker, Origin } from "../link"
import type { Call } from "../syntax/value"
import type { Field } from "../types"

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
  /** By name, or by the call that declares it. */
  to: { name: string } | { call: Call }
}

/** "It is one, and this is why it cannot be read" is an answer; silence is not. */
export type Unreadable = { unreadable: string }

/**
 * How one library declares tables. It is asked about calls whose function comes
 * from the library, and sees values and origins: no syntax, no source text.
 */
export type Library = {
  name: string
  modules: RegExp
  /** Which database the tables are in; "sql" when the connection decides. */
  database: keyof typeof DATABASES | "sql"
  declares: (o: Origin) => boolean
  /**
   * Things that only matter as part of a table. One that no table turned out
   * to use is reported, in these words.
   */
  parts?: { is: (o: Origin) => boolean; called: string }[]
  read: (call: Call, file: string, link: Linker) => (TableClaim | Unreadable)[]
}
