import type { Field } from "./types"

export type LedgerTable = {
  name: string
  fields: Field[]
  refs: { field: string; table: string }[]
  file: string
  line: number
}

/**
 * Tables as they stand after every migration so far, whoever wrote those down:
 * SQL, Rails or Laravel. What is done to a table nobody made is ignored.
 */
export class Ledger {
  readonly tables = new Map<string, LedgerTable>()
  /** Tables that are made here, and whose names nobody can tell. */
  readonly lost: { file: string; line: number }[] = []

  /** Table → the schema it was made in. */
  readonly schemas = new Map<string, string>()
  /** Tables with columns whose names nobody can tell. */
  readonly unsure = new Map<string, { file: string; line: number }>()

  /** As it was first written: SQL does not tell `Users` and `users` apart. */
  known(name: string): string {
    if (this.tables.has(name)) return name
    const low = name.toLowerCase()
    for (const t of this.tables.keys()) if (t.toLowerCase() === low) return t
    return name
  }

  /** What one table has, another gets too. */
  copy(from: string, to: string) {
    for (const f of this.tables.get(from)?.fields ?? [])
      this.column(to, f.name, f.type)
  }

  create(name: string, file: string, line: number): LedgerTable {
    const table = { name, fields: [], refs: [], file, line }
    this.tables.set(name, table)
    return table
  }

  drop(name: string) {
    this.tables.delete(name)
  }

  rename(from: string, to: string) {
    const table = this.tables.get(from)
    if (!table) return
    this.tables.delete(from)
    table.name = to
    this.tables.set(to, table)
    for (const t of this.tables.values()) {
      for (const r of t.refs) if (r.table === from) r.table = to
    }
  }

  /** Without a name when that is only known while running. */
  column(
    table: string,
    name: string | null,
    type: string,
    ref?: string | null
  ) {
    const t = this.tables.get(table)
    if (!t) return
    if (!name) {
      this.unsure.set(t.name, { file: t.file, line: t.line })
      return
    }
    if (!t.fields.some((f) => f.name === name)) t.fields.push({ name, type })
    if (ref) this.ref(table, name, ref)
  }

  ref(table: string, field: string, to: string) {
    const refs = this.tables.get(table)?.refs
    if (refs && !refs.some((r) => r.field === field)) {
      refs.push({ field, table: to })
    }
  }

  retype(table: string, name: string, type: string) {
    const f = this.tables.get(table)?.fields.find((x) => x.name === name)
    if (f) f.type = type
  }

  renameColumn(table: string, from: string, to: string) {
    const t = this.tables.get(table)
    for (const f of t?.fields ?? []) if (f.name === from) f.name = to
    for (const r of t?.refs ?? []) if (r.field === from) r.field = to
  }

  dropColumn(table: string, name: string) {
    const t = this.tables.get(table)
    if (!t) return
    t.fields = t.fields.filter((f) => f.name !== name)
    t.refs = t.refs.filter((r) => r.field !== name)
  }
}
