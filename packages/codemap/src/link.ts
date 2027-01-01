import type { Resolver } from "./resolve"
import { MODULE, type FileFacts, type Import } from "./syntax/facts"
import {
  clip,
  show,
  type Call,
  type Entry,
  type Member,
  type Shape,
  type Value,
} from "./syntax/value"

/**
 * The one place that follows a name to where it comes from: through variables,
 * imports, re-exports, `module.exports` and other files. Whoever asks about a
 * library asks here, so a new way to write an import is taught once.
 */

/** `db = drizzle(); db.query` is { module: "drizzle-orm", path: ["drizzle()", "query"] }. */
export type Origin = { module: string; path: string[] }

/** A value and the file whose names it uses. */
export type Found = { value: Value; file: string }

/** A declaration of the project: a file and a name in it. */
export type Target = { file: string; name: string }

const DEEP = 24

export class Linker {
  /** Calls that somebody followed a value to, so none is left unexplained. */
  readonly reached = new Set<Call>()

  /** What a parameter must be, by file and name; see `Library.handed`. */
  private handed = new Map<string, Origin>()

  constructor(
    private facts: ReadonlyMap<string, FileFacts>,
    private resolver: Resolver
  ) {}

  suppose(name: string, file: string, is: Origin) {
    this.handed.set(`${file}\0${name}`, is)
  }

  /** What a value really is once every name in the way is followed. */
  values(value: Value, file: string, depth = 0): Found[] {
    if (depth > DEEP) return []
    switch (value.is) {
      case "either":
        return value.options.flatMap((o) => this.values(o, file, depth + 1))
      case "name": {
        if (value.local) {
          return value.means ? this.values(value.means, file, depth + 1) : []
        }
        return this.named(value.name, file, depth)
      }
      case "module": {
        if (value.file) return [{ value, file }]
        const to = this.resolver.resolve(value.spec, file)
        return to ? this.exported("*", to, depth) : [{ value, file }]
      }
      case "member": {
        const from = this.values(value.of, file, depth + 1)
        const inside = from.flatMap((f) => {
          if (f.value.is === "record") {
            const e = f.value.entries.find((x) => x.key === value.name)
            return e ? this.values(e.value, f.file, depth + 1) : []
          }
          if (f.value.is === "module" && f.value.file) {
            return this.exported(value.name, f.value.file, depth + 1)
          }
          if (f.value.is === "class") {
            const m = f.value.shape.members.find((x) => x.name === value.name)
            return m?.value ? this.values(m.value, f.file, depth + 1) : []
          }
          return []
        })
        return inside.length ? inside : [{ value, file }]
      }
      case "call": {
        // `dated()`, where `const dated = () => ({ … })`, is what it gives.
        const given = this.values(value.callee, file, depth + 1).flatMap((f) =>
          f.value.is === "function" && f.value.gives
            ? this.values(f.value.gives, f.file, depth + 1)
            : []
        )
        return given.length ? given : [{ value, file }]
      }
      default:
        return [{ value, file }]
    }
  }

  /** The library something comes from, or null when it is the project's own. */
  origin(value: Value, file: string, depth = 0): Origin | null {
    if (depth > DEEP) return null
    if (value.is === "name" && value.local && !value.means) {
      return this.handed.get(`${file}\0${value.name}`) ?? null
    }
    if (value.is === "call") {
      const o = this.origin(value.callee, file, depth + 1)
      if (!o) return null
      const last = o.path.at(-1)
      return last === undefined
        ? { ...o, path: ["()"] }
        : { ...o, path: [...o.path.slice(0, -1), `${last}()`] }
    }
    for (const f of this.values(value, file, depth)) {
      if (f.value.is === "module") {
        if (!f.value.file) return { module: f.value.spec, path: [] }
      } else if (f.value.is === "member") {
        const o = this.origin(f.value.of, f.file, depth + 1)
        // `import pg from "pg"` and `import * as pg` lead to the same things.
        if (o)
          return f.value.name === "default" && !o.path.length
            ? o
            : { ...o, path: [...o.path, f.value.name] }
      } else if (f.value.is === "call") {
        const o = this.origin(f.value, f.file, depth + 1)
        if (o) return o
      } else if (f.value.is === "class") {
        // `class Order extends Model`: `Order.init` is `Model.init`.
        for (const b of f.value.shape.bases) {
          const o = this.origin(b, f.file, depth + 1)
          if (o) return o
        }
      }
    }
    return null
  }

  /** The record a value holds, spreads included, and whether any part is lost. */
  record(
    value: Value | undefined,
    file: string
  ): { entries: (Entry & { file: string })[]; whole: boolean } | null {
    if (!value) return null
    for (const f of this.values(value, file)) {
      const v = f.value.is === "function" ? f.value.gives : f.value
      if (v?.is === "module" && v.file) {
        const names = Object.entries(this.facts.get(v.file)!.exports)
        return {
          whole: true,
          entries: names.map(([key, name]) => ({
            key,
            value: { is: "name", name },
            line: 1,
            file: v.file!,
          })),
        }
      }
      if (v?.is !== "record") continue
      let whole = true
      const entries: (Entry & { file: string })[] = []
      for (const s of v.spreads) {
        const more = this.record(s, f.file)
        if (more) entries.push(...more.entries)
        whole &&= !!more?.whole
      }
      entries.push(...v.entries.map((e) => ({ ...e, file: f.file })))
      return { entries, whole }
    }
    return null
  }

  classOf(
    value: Value | undefined,
    file: string
  ): { shape: Shape; file: string } | null {
    if (!value) return null
    for (const f of this.values(value, file)) {
      if (f.value.is === "class") return { shape: f.value.shape, file: f.file }
    }
    return null
  }

  /**
   * The functions behind what is written on a class or a field, also when the
   * project wraps them: `@Money()` may be a `Column("decimal")`.
   */
  marks(
    marks: Value[],
    file: string,
    depth = 0
  ): { origin: Origin; call: Call | null }[] {
    return marks.flatMap((mark) =>
      this.values(mark, file).flatMap(({ value, file }) => {
        // Everything a class is, through all its parents.
        if (value.is === "class" && depth < DEEP) {
          return this.marks(value.shape.bases, file, depth + 1)
        }
        const call = value.is === "call" ? value : null
        const origin = this.origin(call ? call.callee : value, file)
        return origin ? [{ origin, call }] : []
      })
    )
  }

  /** What a class has, its parents' part first, and whether any is lost. */
  members(
    shape: Shape,
    file: string,
    depth = 0
  ): { members: (Member & { file: string })[]; whole: boolean } {
    let whole = depth < DEEP
    const found = new Map<string, Member & { file: string }>()
    for (const b of whole ? shape.bases : []) {
      const parent = this.classOf(b, file)
      if (parent) {
        const up = this.members(parent.shape, parent.file, depth + 1)
        whole &&= up.whole
        for (const m of up.members) found.set(m.name, m)
      } else if (b.is !== "record" && !this.origin(b, file)) whole = false
    }
    for (const m of shape.members) found.set(m.name, { ...m, file })
    return { members: [...found.values()], whole }
  }

  /** One word for the kind of thing a field holds: `Types.ObjectId` → ObjectId. */
  word(value: Value, file: string): string {
    if (value.is === "function" && value.gives)
      return this.word(value.gives, file)
    if (value.is === "member") return value.name
    if (value.is === "call") return this.word(value.callee, file)
    return this.text(value, file) ?? clip(show(value))
  }

  /** A text as far as it is known: `postgres://${host}` is "postgres://". */
  parts(value: Value | undefined, file: string): string {
    if (!value) return ""
    for (const f of this.values(value, file)) {
      if (f.value.is === "text") return f.value.text
      if (f.value.is === "joined") {
        return f.value.parts.map((p) => this.parts(p, f.file)).join("")
      }
    }
    return ""
  }

  text(value: Value | undefined, file: string): string | null {
    if (!value) return null
    if (value.is === "member" && value.name === "name") {
      const named = this.classOf(value.of, file)
      if (named) return named.shape.name
    }
    for (const f of this.values(value, file)) {
      if (f.value.is === "text") return f.value.text
      if (f.value.is === "joined") {
        const parts = f.value.parts.map((p) => this.text(p, f.file))
        if (!parts.includes(null)) return parts.join("")
      }
    }
    return null
  }

  /**
   * The call that made something, past what is chained onto it:
   * `defineTable(…).index(…)` was made by `defineTable`.
   */
  madeBy(
    value: Value | undefined,
    file: string,
    is: (o: Origin) => boolean
  ): { call: Call; file: string } | null {
    if (!value) return null
    for (const f of this.values(value, file)) {
      for (let v: Value = f.value; v.is === "call" || v.is === "member";) {
        if (v.is === "call") {
          const o = this.origin(v.callee, f.file)
          if (o && is(o)) {
            this.reached.add(v)
            return { call: v, file: f.file }
          }
          v = v.callee
        } else v = v.of
      }
    }
    return null
  }

  /** The project declarations a reference in a file leads to. */
  targets(f: FileFacts, root: string, path: string[]): Target[] {
    if (root === "exports" && path[0]) return this.definition(f.path, path[0])
    if (Object.hasOwn(f.decls, root)) return [{ file: f.path, name: root }]
    const i = this.importOf(f, root)
    if (!i || i.typeOnly) return []
    const file = this.resolver.resolve(i.spec, f.path)
    if (!file) return []
    const name = i.name === "*" && path[0] ? path[0] : i.name
    const found = this.definition(file, name)
    // A library passed straight on: the file that sets it up still runs.
    return found.length ? found : [{ file, name: MODULE }]
  }

  /** Through re-exports to the files that really define a name. */
  definition(file: string, name: string, seen = new Set<string>()): Target[] {
    const key = `${file}\0${name}`
    const f = this.facts.get(file)
    if (!f || seen.has(key)) return []
    seen.add(key)
    const own = (local: string): Target[] => {
      if (Object.hasOwn(f.decls, local)) return [{ file, name: local }]
      const i = this.importOf(f, local)
      return i && !i.typeOnly ? from(i.spec, i.name) : []
    }
    const from = (spec: string, asked: string) => {
      const to = this.resolver.resolve(spec, file)
      return to ? this.definition(to, asked, seen) : []
    }
    if (name === "*") {
      return [
        ...Object.values(f.exports).flatMap(own),
        ...f.reexports.flatMap((r) => from(r.spec, r.name)),
      ]
    }
    if (Object.hasOwn(f.exports, name)) return own(f.exports[name])
    const exact = f.reexports.find((r) => r.as === name)
    if (exact) return from(exact.spec, exact.name)
    for (const r of f.reexports) {
      const hit = r.as === "*" ? from(r.spec, name) : []
      if (hit.length) return hit
    }
    // `const Order = require("./order")`: `Order.find` is a member of the whole.
    return f.whole ? own(f.whole) : []
  }

  /**
   * Whether a file has anything by this name. "outside" when it passes on a
   * library's export, where the name cannot be checked.
   */
  offers(
    file: string,
    name: string,
    seen = new Set<string>()
  ): "yes" | "outside" | "no" {
    const f = this.facts.get(file)
    if (!f || seen.has(file)) return "no"
    seen.add(file)
    if (name === "*" || f.whole || Object.hasOwn(f.exports, name)) return "yes"
    let out: "outside" | "no" = "no"
    for (const r of f.reexports) {
      if (r.as === name) return "yes"
      if (r.as !== "*") continue
      const to = this.resolver.resolve(r.spec, file)
      const there = to ? this.offers(to, name, seen) : "outside"
      if (there === "yes") return "yes"
      if (there === "outside") out = "outside"
    }
    return out
  }

  /** `from app import models` may ask for a file instead of a name in one. */
  private importOf(f: FileFacts, local: string): Import | null {
    if (!Object.hasOwn(f.imports, local)) return null
    const i = f.imports[local]
    const sub = this.resolver.within(i.spec, i.name, f.path)
    return sub ? { ...i, spec: sub, name: "*" } : i
  }

  private named(name: string, file: string, depth: number): Found[] {
    const f = this.facts.get(file)
    if (!f) return []
    const i = this.importOf(f, name)
    if (i) {
      const to = this.resolver.resolve(i.spec, file)
      if (to) return this.exported(i.name, to, depth)
      const whole: Value = { is: "module", spec: i.spec }
      return [
        {
          file,
          value:
            i.name === "*" || i.name === "default"
              ? whole
              : { is: "member", of: whole, name: i.name },
        },
      ]
    }
    if (Object.hasOwn(f.values, name)) {
      return this.values(f.values[name], file, depth + 1)
    }
    // `from x import *`
    return f.reexports.some((r) => r.as === "*") && !f.whole
      ? this.exported(name, file, depth + 1)
      : []
  }

  private exported(name: string, file: string, depth: number): Found[] {
    const f = this.facts.get(file)
    if (!f || depth > DEEP) return []
    if (name === "*") {
      if (f.whole) return this.named(f.whole, file, depth + 1)
      // Its members are looked up one at a time, through this same function.
      return [{ file, value: { is: "module", spec: file, file } }]
    }
    if (Object.hasOwn(f.exports, name)) {
      return this.named(f.exports[name], file, depth + 1)
    }
    for (const r of f.reexports) {
      if (r.as !== name && r.as !== "*") continue
      const to = this.resolver.resolve(r.spec, file)
      const asked = r.as === "*" ? name : r.name
      if (to) {
        const hit = this.exported(asked, to, depth + 1)
        if (hit.length) return hit
      } else if (r.as === name) {
        const of: Value = { is: "module", spec: r.spec }
        return [
          {
            file,
            value: asked === "*" ? of : { is: "member", of, name: asked },
          },
        ]
      }
    }
    // `export * from "mongoose"`: what is not found here may be in there.
    const beyond = f.reexports.find(
      (r) => r.as === "*" && !this.resolver.resolve(r.spec, file)
    )
    if (beyond && name !== "default") {
      const of: Value = { is: "module", spec: beyond.spec }
      return [{ file, value: { is: "member", of, name } }]
    }
    // `import x from "./common"`, where the file fills in `exports.a`.
    if (!f.whole)
      return name === "default" ? this.exported("*", file, depth) : []
    const whole: Value = { is: "name", name: f.whole }
    return name === "default"
      ? this.values(whole, file, depth + 1)
      : this.values({ is: "member", of: whole, name }, file, depth + 1)
  }
}
