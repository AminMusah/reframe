import { spacePath, type Resolver } from "./resolve"
import { emptyFacts, MODULE, type FileFacts, type Import } from "./syntax/facts"
import {
  clip,
  show,
  within,
  type Call,
  type Entry,
  type Member,
  type Shape,
  type Type,
  type Value,
} from "./syntax/value"

/**
 * The one place that follows a name to where it comes from: through variables,
 * imports, re-exports, `module.exports` and other files. Whoever asks about a
 * library asks here, so a new way to write an import is taught once.
 */

/** `db = drizzle(); db.query` is { module: "drizzle-orm", path: ["drizzle()", "query"] }. */
export type Origin = { module: string; path: string[] }

/** A function of a library, how it was called, and where. */
export type Mark = { origin: Origin; call: Call | null; file: string }

/** A call to a library, and where it is. */
export type Placed = { call: Call; file: string; origin: Origin }

/** A value and the file whose names it uses. */
export type Found = { value: Value; file: string }

/** A declaration of the project: a file and a name in it. */
export type Target = { file: string; name: string }

type Entries = { entries: (Entry & { file: string })[]; whole: boolean }

/** `leansOn`: the level of an open question it depends on, or Infinity. */
type Answer = { is: unknown; leansOn: number }

const MOST_STEPS = 600

export class Linker {
  /** Calls that somebody followed a value to, so none is left unexplained. */
  readonly reached = new Set<Call>()

  /** What a parameter must be, by file and name; see `Library.handed`. */
  private handed = new Map<string, Origin>()

  constructor(
    files: ReadonlyMap<string, FileFacts>,
    private resolver: Resolver,
    /** Of several places a name can be from, one that a library claims. */
    private claimed: (module: string) => boolean = () => false
  ) {
    const { all, spaces, forAll } = withSpaces(files)
    this.facts = all
    this.forAll = forAll
    resolver.addSpaces(spaces)
  }

  private facts: ReadonlyMap<string, FileFacts>
  /** Language → namespaces that each of its files uses. */
  private forAll: ReadonlyMap<string, string[]>

  /* Code may lead back to itself: barrels that re-export each other, a schema
   * that contains itself. Every question is therefore asked once: while it is
   * open, asking it again gives `empty`, and afterwards the answer is kept. An
   * answer that leans on an open question only counts until that one is closed,
   * which is what `leansOn` (its level) is for. */
  private answers = new Map<string, Map<unknown, Answer>>()
  private passing: [Map<unknown, Answer>, unknown][] = []
  private level = 0
  private leansOn = Infinity

  private once<T>(
    kind: string,
    key: object | string,
    empty: T,
    work: () => T
  ): T {
    let answers = this.answers.get(kind)
    if (!answers) this.answers.set(kind, (answers = new Map()))
    const old = answers.get(key)
    if (old) {
      this.leansOn = Math.min(this.leansOn, old.leansOn)
      return old.is as T
    }
    // Nobody writes this; it keeps generated code from exhausting the stack.
    if (this.level > MOST_STEPS) return empty
    const level = this.level++
    const outer = this.leansOn
    this.leansOn = Infinity
    answers.set(key, { is: empty, leansOn: level })
    const is = work()
    const leansOn = this.leansOn < level ? this.leansOn : Infinity
    answers.set(key, { is, leansOn })
    if (leansOn !== Infinity) this.passing.push([answers, key])
    this.leansOn = Math.min(outer, leansOn)
    this.level = level
    if (level === 0) {
      for (const [from, k] of this.passing) from.delete(k)
      this.passing = []
      this.leansOn = Infinity
    }
    return is
  }

  suppose(name: string, file: string, is: Origin) {
    this.handed.set(`${file}\0${name}`, is)
    this.answers.clear()
  }

  /** What a value really is once every name in the way is followed. */
  values(value: Value, file: string): Found[] {
    return this.once("values", value, [], () => this.valuesOf(value, file))
  }

  private valuesOf(value: Value, file: string): Found[] {
    switch (value.is) {
      case "either":
        return value.options.flatMap((o) => {
          const found = this.values(o, file)
          // One of these cannot be told, and that must not go unnoticed.
          const lost: Value = { is: "opaque", what: "unknown" }
          return found.length ? found : [{ value: lost, file }]
        })
      case "name":
        if (value.local)
          return value.means ? this.values(value.means, file) : []
        return this.named(value.name, file)
      case "module": {
        if (value.file) return [{ value, file }]
        const to = this.resolver.resolve(value.spec, file)
        return to ? this.exported("*", to) : [{ value, file }]
      }
      case "member": {
        const inside = this.values(value.of, file).flatMap((f) => {
          if (f.value.is === "record") {
            const e = f.value.entries.findLast((x) => x.key === value.name)
            return e ? this.values(e.value, f.file) : []
          }
          if (f.value.is === "list") {
            const item = /^\d+$/.test(value.name) && f.value.items[+value.name]
            return item ? this.values(item, f.file) : []
          }
          if (f.value.is === "module" && f.value.file) {
            return this.exported(value.name, f.value.file)
          }
          if (f.value.is === "class") {
            const m = f.value.shape.members.find((x) => x.name === value.name)
            return m?.value ? this.values(m.value, f.file) : []
          }
          return []
        })
        if (inside.length) return inside
        return this.inFull(value, file) ?? [{ value, file }]
      }
      case "call": {
        // `dated()`, where `const dated = () => ({ … })`, is what it gives.
        const given = this.values(value.callee, file).flatMap((f) =>
          f.value.is === "function" && f.value.gives
            ? this.values(f.value.gives, f.file)
            : []
        )
        if (given.length) return given
        const loaded = this.loaded(value, file)
        if (loaded) return this.values(loaded, file)
        return [{ value, file }]
      }
      default:
        return [{ value, file }]
    }
  }

  /** `const need = createRequire(here); need("x")` is the module x. */
  private loaded(call: Call, file: string): Value | null {
    const spec = call.args[0]
    if (spec?.is !== "text") return null
    const by = this.origin(call.callee, file)
    return by?.path.join() === "createRequire()" &&
      /^(node:)?module$/.test(by.module)
      ? this.once<Value>("loaded", call, call, () => ({
          is: "module",
          spec: spec.text,
        }))
      : null
  }

  /** The library something comes from, or null when it is the project's own. */
  origin(value: Value, file: string): Origin | null {
    return this.once("origin", value, null, () => this.originOf(value, file))
  }

  private originOf(value: Value, file: string): Origin | null {
    if (value.is === "name" && value.local) {
      const known = value.means && this.origin(value.means, file)
      return known ?? this.handed.get(`${file}\0${value.name}`) ?? null
    }
    if (value.is === "call") {
      const loaded = this.loaded(value, file)
      if (loaded) return this.origin(loaded, file)
      const o = this.origin(value.callee, file)
      if (!o) return null
      const last = o.path.at(-1)
      return last === undefined
        ? { ...o, path: ["()"] }
        : { ...o, path: [...o.path.slice(0, -1), `${last}()`] }
    }
    for (const f of this.values(value, file)) {
      if (f.value.is === "module") {
        if (!f.value.file) return { module: f.value.spec, path: [] }
      } else if (f.value.is === "member") {
        const o = this.origin(f.value.of, f.file)
        // `import pg from "pg"` and `import * as pg` lead to the same things.
        if (o) {
          return f.value.name === "default" && !o.path.length
            ? o
            : { ...o, path: [...o.path, f.value.name] }
        }
      } else if (f.value.is === "call") {
        const o = this.origin(f.value, f.file)
        if (o) return o
      } else if (f.value.is === "class") {
        // `class Order extends Model`: `Order.init` is `Model.init`.
        for (const b of f.value.shape.bases) {
          const o = this.origin(b, f.file)
          if (o) return o
        }
      }
    }
    return null
  }

  /**
   * Everything a record can hold, in any of its versions, and whether some of
   * it could not be read. Of two values for one key, the last one counts.
   */
  record(value: Value | undefined, file: string): Entries | null {
    if (!value) return null
    const lost: Entries = { entries: [], whole: false }
    return this.once<Entries | null>("record", value, lost, () => {
      const all: Entries[] = []
      let whole = true
      for (const { value: v, file: at } of this.values(value, file)) {
        if (v.is === "function" && v.gives) {
          const given = this.record(v.gives, at)
          if (given) all.push(given)
          else whole = false
        } else if (v.is === "module" && v.file) all.push(this.contents(v.file))
        else if (v.is === "record") all.push(this.entriesOf(v, at))
        // `flag && { … }` may also be false, which adds nothing.
        else if (v.is !== "literal") whole = false
      }
      if (!all.length) return null
      const byKey = new Map<string, Entry & { file: string }>()
      for (const e of all.flatMap((r) => r.entries)) byKey.set(e.key, e)
      return {
        entries: [...byKey.values()],
        whole: whole && all.every((r) => r.whole),
      }
    })
  }

  private entriesOf(v: Value & { is: "record" }, file: string): Entries {
    const byKey = new Map<string, Entry & { file: string }>()
    let whole = true
    const spread = (i: number) => {
      v.spreads.forEach((s, n) => {
        if ((v.spreadAt?.[n] ?? 0) !== i) return
        const more = this.record(s, file)
        for (const e of more?.entries ?? []) byKey.set(e.key, e)
        whole &&= !!more?.whole || s.is === "literal"
      })
    }
    v.entries.forEach((e, i) => {
      spread(i)
      byKey.set(e.key, { ...e, file })
    })
    spread(v.entries.length)
    return { entries: [...byKey.values()], whole }
  }

  /** `import * as tables`: everything a file offers, as if it were a record. */
  private contents(file: string): Entries {
    return this.once("contents", file, { entries: [], whole: true }, () => {
      const f = this.facts.get(file)!
      const of: Value = { is: "module", spec: file, file }
      const entry = (key: string) => ({
        key,
        value: { is: "member", of, name: key } as Value,
        line: 1,
        file,
      })
      const keys = new Set(Object.keys(f.exports))
      let whole = true
      for (const r of f.reexports) {
        if (r.as !== "*") {
          keys.add(r.as)
          continue
        }
        const to = this.resolver.resolve(r.spec, file)
        if (!to) whole = false
        else {
          const more = this.contents(to)
          whole &&= more.whole
          for (const e of more.entries) if (e.key !== "default") keys.add(e.key)
        }
      }
      return { entries: [...keys].map(entry), whole }
    })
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
  marks(marks: Value[], file: string): Mark[] {
    return marks.flatMap((mark) =>
      this.once<Mark[]>("marks", mark, [], () =>
        this.values(mark, file).flatMap(({ value, file }) => {
          // Everything a class is, through all its parents.
          if (value.is === "class") return this.marks(value.shape.bases, file)
          const call = value.is === "call" ? value : null
          const origin = this.origin(call ? call.callee : value, file)
          return origin ? [{ origin, call, file }] : []
        })
      )
    )
  }

  /** Something a library works out once about the whole project. */
  about<T>(key: string, work: (link: Linker) => T): T {
    return this.once<T>("about", key, null as T, () => work(this))
  }

  /** Every call to something from these modules. */
  callsTo(modules: RegExp): Placed[] {
    return this.about(`calls ${modules}`, () =>
      [...this.facts].flatMap(([file, f]) =>
        Object.values(f.decls).flatMap((d) =>
          d.calls.flatMap((call) => {
            const origin = this.origin(call.callee, file)
            return origin && modules.test(origin.module)
              ? [{ call, file, origin }]
              : []
          })
        )
      )
    )
  }

  /** `: Base<Order>(options)` is written like a call, and is a class. */
  private baseClass(base: Value, file: string) {
    return (
      this.classOf(base, file) ??
      (base.is === "call" ? this.classOf(base.callee, file) : null)
    )
  }

  /** The project's class behind a type: `List<Order>` is about Order. */
  classOfType(type: Type | null, file: string) {
    for (let t = type; t; t = t.of.at(-1) ?? null) {
      const [first, ...rest] = [...(t.from ?? []), t.name]
      const name = rest.reduce<Value>(
        (of, name) => ({ is: "member", of, name }),
        { is: "name", name: first }
      )
      const found = this.classOf(name, file)
      if (found) return found
    }
    return null
  }

  /** The project's classes a class is built on, nearest first. */
  parents(shape: Shape, file: string): { shape: Shape; file: string }[] {
    return this.once<{ shape: Shape; file: string }[]>(
      "parents",
      shape,
      [],
      () =>
        shape.bases.flatMap((b) => {
          const up = this.baseClass(b, file)
          return up ? [up, ...this.parents(up.shape, up.file)] : []
        })
    )
  }

  /** The other parts of a class that is written in several files. */
  private twins(shape: Shape, file: string): { shape: Shape; file: string }[] {
    const space = this.facts.get(file)?.space
    if (!shape.partial || space === undefined) return []
    const all = this.about("partial", () => {
      const byName = new Map<string, { shape: Shape; file: string }[]>()
      for (const [path, f] of this.facts) {
        for (const v of Object.values(f.values)) {
          if (v.is !== "class" || !v.shape.partial) continue
          const key = `${f.space}.${v.shape.name}`
          const list = byName.get(key) ?? []
          byName.set(key, [...list, { shape: v.shape, file: path }])
        }
      }
      return byName
    })
    const same = all.get(`${space}.${shape.name}`) ?? []
    return same.filter((x) => x.shape !== shape)
  }

  /** What a class has, its parents' part first, and whether any is lost. */
  members(
    shape: Shape,
    file: string
  ): { members: (Member & { file: string })[]; whole: boolean } {
    const none = { members: [], whole: false }
    return this.once("members", shape, none, () => {
      let whole = true
      const found = new Map<string, Member & { file: string }>()
      for (const b of shape.bases) {
        const parent = this.baseClass(b, file)
        if (parent) {
          const up = this.members(parent.shape, parent.file)
          whole &&= up.whole
          for (const m of up.members) found.set(m.name, m)
        } else if (b.is !== "record" && !this.origin(b, file)) whole = false
      }
      for (const m of shape.members) found.set(m.name, { ...m, file })
      for (const t of this.twins(shape, file)) {
        for (const m of t.shape.members) {
          if (!found.has(m.name)) found.set(m.name, { ...m, file: t.file })
        }
      }
      return { members: [...found.values()], whole }
    })
  }

  /** What a name stands for, or the value itself: a field kept in a variable. */
  meant(value: Value, file: string): Found {
    if (value.is !== "name" && value.is !== "member") return { value, file }
    return this.values(value, file)[0] ?? { value, file }
  }

  /** Every value inside a value, also in the variables it is made from. */
  inside(value: Value, file: string): Found[] {
    return this.once<Found[]>("inside", value, [], () => {
      const out: Found[] = []
      for (const v of within(value)) {
        out.push({ value: v, file })
        if (v.is !== "name") continue
        for (const f of this.values(v, file)) {
          if (f.value !== v && f.value.is !== "module") {
            out.push(...this.inside(f.value, f.file))
          }
        }
      }
      return out
    })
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
    return this.once("parts", value, "", () => {
      for (const f of this.values(value, file)) {
        if (f.value.is === "text") return f.value.text
        if (f.value.is === "joined") {
          return f.value.parts.map((p) => this.parts(p, f.file)).join("")
        }
      }
      return ""
    })
  }

  /** Every text a value can be. */
  texts(value: Value, file: string): string[] {
    return this.once<string[]>("texts", value, [], () => {
      if (value.is === "member" && value.name === "name") {
        const named = this.classOf(value.of, file)
        if (named) return [named.shape.name]
      }
      const found = this.values(value, file).flatMap((f) => {
        if (f.value.is === "text") return [f.value.text]
        if (f.value.is !== "joined") return []
        const parts = f.value.parts.map((p) => this.text(p, f.file))
        return parts.includes(null) ? [] : [parts.join("")]
      })
      return [...new Set(found)]
    })
  }

  /** The text a value is, or null when it can be several or none. */
  text(value: Value | undefined, file: string): string | null {
    const all = value ? this.texts(value, file) : []
    return all.length === 1 ? all[0] : null
  }

  /**
   * The call that made something, past what is chained onto it:
   * `defineTable(…).index(…)` was made by `defineTable`. `sure` is false when
   * it may just as well be another one.
   */
  madeBy(
    value: Value | undefined,
    file: string,
    is: (o: Origin) => boolean
  ): { call: Call; file: string; sure: boolean } | null {
    const found = (value ? this.values(value, file) : []).flatMap((f) => {
      for (let v: Value = f.value; v.is === "call" || v.is === "member";) {
        if (v.is === "call") {
          const o = this.origin(v.callee, f.file)
          if (o && is(o)) {
            this.reached.add(v)
            return [{ call: v, file: f.file }]
          }
          v = v.callee
        } else v = v.of
      }
      return []
    })
    return found[0] ? { ...found[0], sure: found.length === 1 } : null
  }

  /** The project declarations a reference in a file leads to. */
  targets(f: FileFacts, root: string, path: string[]): Target[] {
    if (root === "exports" && path[0]) return this.definition(f.path, path[0])
    if (Object.hasOwn(f.decls, root)) return [{ file: f.path, name: root }]
    const i = this.importOf(f, root)
    if (!i) {
      for (const [spec, name] of this.opened(f).map((s) => inSpace(s, root))) {
        const to = this.resolver.resolve(spec, f.path)
        const hit = to ? this.definition(to, name) : []
        if (hit.length) return hit
      }
      for (let n = path.length; n && f.opens && !f.loose; n--) {
        const spec = [root, ...path.slice(0, n - 1)].join(".")
        const to = this.resolver.resolve(spec, f.path)
        const hit = to ? this.definition(to, path[n - 1]) : []
        if (hit.length) return hit
      }
      return []
    }
    if (i.typeOnly) return []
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
      if (i) return i.typeOnly ? [] : from(i.spec, i.name)
      return this.opened(f).flatMap((spec) => from(spec, local))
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

  private named(name: string, file: string): Found[] {
    const f = this.facts.get(file)
    if (!f) return []
    const i = this.importOf(f, name)
    if (i) {
      const to = this.resolver.resolve(i.spec, file)
      if (to) return this.exported(i.name, to)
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
      return this.values(f.values[name], file)
    }
    // `from x import *`
    if (f.reexports.some((r) => r.as === "*") && !f.whole) {
      return this.exported(name, file)
    }
    return this.fromSpaces(f, name)
  }

  /** `shop.people.User`: written with its package, so nobody imported it. */
  private inFull(value: Value, file: string): Found[] | null {
    const f = this.facts.get(file)
    const path = namesOf(value)
    if (!f?.opens || f.loose || !path) return null
    if (this.importOf(f, path[0]) || Object.hasOwn(f.values, path[0])) {
      return null
    }
    const name = path.pop()!
    const spec = path.join(".")
    for (const open of ["", ...this.opened(f)]) {
      const in_ = [open, spec].filter(Boolean).join(".")
      const to = this.resolver.resolve(in_, file)
      const hit = to ? this.exported(name, to) : []
      if (hit.length) return hit
    }
    if (!this.claimed(spec)) return null
    const of: Value = { is: "module", spec }
    return [{ file, value: { is: "member", of, name } }]
  }

  private opened(f: FileFacts): string[] {
    if (!f.opens) return []
    return [...f.opens, ...(this.forAll.get(languageOf(f.path)) ?? [])]
  }

  /** A name nobody imported: from the same package, or one that is open. */
  private fromSpaces(f: FileFacts, name: string): Found[] {
    const beyond: string[] = []
    for (const open of this.opened(f)) {
      const [spec, last] = inSpace(open, name)
      const to = this.resolver.resolve(spec, f.path)
      const hit = to ? this.exported(last, to) : []
      if (hit.length) return hit
      if (!to && open) beyond.push(open)
    }
    if (f.loose) return [{ file: f.path, value: { is: "module", spec: name } }]
    const spec = beyond.find(this.claimed) ?? beyond.find((s) => s !== f.space)
    if (!spec || !/^[A-Z]/.test(name)) return []
    const of: Value = { is: "module", spec }
    return [{ file: f.path, value: { is: "member", of, name } }]
  }

  private exported(name: string, file: string): Found[] {
    return this.once<Found[]>("exported", `${file}\0${name}`, [], () =>
      this.exportedBy(name, file)
    )
  }

  private exportedBy(name: string, file: string): Found[] {
    const f = this.facts.get(file)
    if (!f) return []
    if (name === "*") {
      if (f.whole) return this.named(f.whole, file)
      // Its members are looked up one at a time, through this same function.
      return [{ file, value: { is: "module", spec: file, file } }]
    }
    if (Object.hasOwn(f.exports, name)) {
      return this.named(f.exports[name], file)
    }
    for (const r of f.reexports) {
      if (r.as !== name && r.as !== "*") continue
      const to = this.resolver.resolve(r.spec, file)
      const asked = r.as === "*" ? name : r.name
      if (to) {
        const hit = this.exported(asked, to)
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
    if (!f.whole) return name === "default" ? this.exported("*", file) : []
    const whole: Value = { is: "name", name: f.whole }
    return name === "default"
      ? this.values(whole, file)
      : this.values({ is: "member", of: whole, name }, file)
  }
}

/** `a.b.C` as its names, when it is nothing but names. */
function namesOf(value: Value): string[] | null {
  if (value.is === "name") return value.local ? null : [value.name]
  const of = value.is === "member" ? namesOf(value.of) : null
  return of && value.is === "member" ? [...of, value.name] : null
}

const languageOf = (path: string) => path.slice(path.lastIndexOf(".") + 1)

/** `Admin::User`, asked in Shop, can be User in Shop::Admin. */
function inSpace(space: string, name: string): [string, string] {
  const at = name.lastIndexOf("::")
  if (at < 0) return [space, name]
  return [
    [space, name.slice(0, at)].filter(Boolean).join("::"),
    name.slice(at + 2),
  ]
}

/**
 * Where files share names through a package or a namespace, each of those
 * becomes a file of its own here, which passes on what the real ones have. So
 * everything that follows names through files follows them through packages.
 */
function withSpaces(files: ReadonlyMap<string, FileFacts>) {
  const spaces = new Map<string, FileFacts>()
  const forAll = new Map<string, string[]>()
  for (const [path, f] of files) {
    const lang = languageOf(path)
    if (f.opensForAll) {
      forAll.set(lang, [...(forAll.get(lang) ?? []), ...f.opensForAll])
    }
    if (f.space === undefined) continue
    const key = spacePath(f.space, path)
    const s = spaces.get(key) ?? emptyFacts(key, false)
    spaces.set(key, s)
    for (const name of Object.keys(f.exports)) {
      if (Object.hasOwn(s.exports, name)) continue
      s.exports[name] = name
      s.imports[name] = { spec: path, name, typeOnly: false, line: 1 }
    }
  }
  return {
    all: spaces.size ? new Map([...files, ...spaces]) : files,
    spaces: new Set(spaces.keys()),
    forAll,
  }
}
