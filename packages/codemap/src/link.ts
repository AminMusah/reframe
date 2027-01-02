import { spacePath, type Resolver } from "./resolve"
import {
  CHECKS_TYPE,
  emptyFacts,
  MODULE,
  type FileFacts,
  type Import,
} from "./syntax/facts"
import {
  called,
  clip,
  show,
  parts,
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
type Answer = { is: unknown; leansOn: number; open?: true }
const final = (is: unknown): Answer => ({ is, leansOn: Infinity })

const MOST_DEEP = 600
const MOST_STEPS = 2_000

export class Linker {
  /** Calls that somebody followed a value to, so none is left unexplained. */
  readonly reached = new Set<Call>()

  /** What a parameter must be, by file and name; see `Library.handed`. */
  private handed = new Map<string, Origin>()

  constructor(
    files: ReadonlyMap<string, FileFacts>,
    private resolver: Resolver,
    /** Of several places a name can be from, one that a library claims. */
    private claimed: (module: string) => boolean = () => false,
    /** Language → namespaces that the project's settings open everywhere. */
    opened: ReadonlyMap<string, string[]> = new Map()
  ) {
    const { all, spaces, forAll } = withSpaces(files, opened)
    this.facts = all
    this.forAll = forAll
    resolver.addSpaces(spaces)
  }

  private facts: ReadonlyMap<string, FileFacts>
  /** Language → namespaces that each of its files uses. */
  private forAll: ReadonlyMap<string, string[]>

  /* Code may lead back to itself: barrels that re-export each other, a schema
   * that contains itself. Every question is therefore asked once: while it is
   * open, asking it again gives `empty`, and afterwards the answer is kept.
   *
   * An answer that leans on a question that is still open (`leansOn`, its
   * level) is only right for whoever asked. It is used again until that question
   * is closed, which is fast and may miss something. So when that happened, the
   * closed question is asked a second time without using any (`exact`). */
  private answers = new Map<string, Map<unknown, Answer>>()
  private passing: [Map<unknown, Answer>, unknown, unknown][] = []
  private level = 0
  private leansOn = Infinity
  private guesses = 0
  private steps = 0
  private exact = false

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
      if (!old.open && old.leansOn !== Infinity) this.guesses++
      this.leansOn = Math.min(this.leansOn, old.leansOn)
      return old.is as T
    }
    // Nobody writes this; it keeps generated code from exhausting the stack.
    // What was cut short leans on a question that is never closed.
    if (this.level > MOST_DEEP || (this.exact && this.steps > MOST_STEPS)) {
      this.leansOn = -1
      return empty
    }
    this.steps++
    const level = this.level++
    const outer = this.leansOn
    const { guesses, passing } = this
    const from = passing.length
    const ask = () => {
      this.leansOn = Infinity
      answers.set(key, { is: empty, leansOn: level, open: true })
      return work()
    }
    let is = ask()
    const leansOn = this.leansOn < level ? this.leansOn : Infinity
    if (leansOn === Infinity || level === 0) {
      const inside = passing.splice(from)
      for (const [of, k] of inside) of.delete(k)
      let keep = leansOn === Infinity
      if (keep && this.guesses > guesses && !this.exact) {
        this.exact = true
        this.steps = 0
        const again = ask()
        this.exact = false
        if (this.steps <= MOST_STEPS) is = again
        // Too large to do for each question in it: the first answers stay.
        else for (const [of, k, was] of inside) of.set(k, final(was))
      } else if (!keep && this.steps > MOST_STEPS) {
        keep = true
        for (const [of, k, was] of inside) of.set(k, final(was))
      }
      if (keep) answers.set(key, final(is))
      else answers.delete(key)
    } else if (this.exact) answers.delete(key)
    else {
      answers.set(key, { is, leansOn })
      passing.push([answers, key, is])
    }
    this.level = level
    this.leansOn = level === 0 ? Infinity : Math.min(outer, leansOn)
    if (level === 0) this.steps = 0
    return is
  }

  /** What only its use gives away: `db` in `(db) => db.model("Order", …)`. */
  suppose(value: Value, file: string, is: Origin) {
    if (value.is === "name" && value.name !== "this")
      this.handed.set(`${file}\0${value.name}`, is)
    else this.supposed.set(value, is)
    this.answers.clear()
  }
  private supposed = new Map<Value, Origin>()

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
          f.value.is === "function" ? this.given(f.value, value, f.file) : []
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

  private given(f: Value & { is: "function" }, call: Call, file: string) {
    const gives = this.once("given", call, f.gives, () =>
      called(
        f,
        call.args.map((a) => this.anywhere(a, file))
      )
    )
    return gives ? this.values(gives, file) : []
  }

  /** A library's thing, written so that it means the same in any file. */
  private anywhere(value: Value, file: string): Value {
    if (value.is === "record")
      return {
        ...value,
        entries: value.entries.map((e) => ({
          ...e,
          value: this.anywhere(e.value, file),
        })),
      }
    if (value.is !== "name" && value.is !== "member") return value
    const o = this.origin(value, file)
    if (!o || o.path.some((p) => p.endsWith("()"))) return value
    return o.path.reduce<Value>((of, name) => ({ is: "member", of, name }), {
      is: "module",
      spec: o.module,
    })
  }

  /** `const need = createRequire(here); need("x")` is the module x. */
  private loaded(call: Call, file: string): Value | null {
    const spec = call.args[0]
    if (spec?.is !== "text") return null
    const { callee } = call
    if (callee.is === "name" && callee.name === "config" && !callee.local)
      return this.once("loaded", call, null, () =>
        this.setting(spec.text, file)
      )
    const by = this.origin(call.callee, file)
    return by?.path.join() === "createRequire()" &&
      /^(node:)?module$/.test(by.module)
      ? this.once<Value>("loaded", call, call, () => ({
          is: "module",
          spec: spec.text,
        }))
      : null
  }

  /** Laravel's `config("shop.tables")`: `tables` of what config/shop.php returns. */
  private setting(path: string, file: string): Value | null {
    if (!file.endsWith(".php")) return null
    const [name, ...keys] = path.split(".")
    let dir = file
    while (dir) {
      dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")))
      const at = `${dir && `${dir}/`}config/${name}.php`
      if (!this.facts.has(at)) continue
      const whole: Value = { is: "module", spec: at, file: at }
      return ["return", ...keys].reduce<Value>(
        (of, key) => ({ is: "member", of, name: key }),
        whole
      )
    }
    return null
  }

  /** The library something comes from, or null when it is the project's own. */
  origin(value: Value, file: string): Origin | null {
    return this.once("origin", value, null, () => this.originOf(value, file))
  }

  private originOf(value: Value, file: string): Origin | null {
    const supposed = this.supposed.get(value)
    if (supposed) return supposed
    if (value.is === "name" && value.local) {
      const known = value.means && this.origin(value.means, file)
      return known ?? this.handed.get(`${file}\0${value.name}`) ?? null
    }
    if (value.is === "call") {
      const loaded = this.loaded(value, file)
      if (loaded) return this.origin(loaded, file)
      const o = this.origin(value.callee, file)
      if (!o) {
        // `open()`, a function of the project that gives a library's thing.
        const [given] = this.values(value, file)
        return given && given.value !== value
          ? this.origin(given.value, given.file)
          : null
      }
      const last = o.path.at(-1)
      // `Column = partial(db.Column, nullable=False)` is still that function.
      if (o.module === "functools" && last === "partial" && value.args[0])
        return this.origin(value.args[0], file)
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
      const of: Value = { is: "module", spec: file, file }
      const entry = (key: string) => ({
        key,
        value: { is: "member", of, name: key } as Value,
        line: 1,
        file,
      })
      const keys = new Set<string>()
      let whole = true
      // Files that pass on each other's names: a search, which ends by itself.
      const seen = new Set([file])
      for (const at of seen) {
        const { exports, reexports } = this.facts.get(at)!
        const own = [
          ...Object.keys(exports),
          ...reexports.flatMap((r) => (r.as === "*" ? [] : [r.as])),
        ]
        for (const k of own) if (at === file || k !== "default") keys.add(k)
        for (const r of reexports) {
          if (r.as !== "*") continue
          const to = this.resolver.resolve(r.spec, at)
          if (to && this.facts.has(to)) seen.add(to)
          else whole = false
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

  /** `new(Order)` in Go: what is made somewhere, as an empty one. */
  made(): ReadonlySet<Shape> {
    return this.about(
      "made",
      () =>
        new Set(
          [...this.facts].flatMap(([file, f]) =>
            Object.values(f.decls).flatMap((d) =>
              d.calls.flatMap((c) =>
                c.callee.is === "name" && c.callee.name === "new"
                  ? (this.classOf(c.args[0], file)?.shape ?? [])
                  : []
              )
            )
          )
        )
    )
  }

  /** What one function asks about types: `type.IsSubclassOf(typeof(Entity))`. */
  checksIn(file: string, by: string | undefined): Call[] {
    return Object.values(this.facts.get(file)?.decls ?? {}).flatMap((d) =>
      d.calls.filter(
        (c) =>
          c.by === by &&
          c.callee.is === "member" &&
          CHECKS_TYPE.test(c.callee.name)
      )
    )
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
        } else if (b.is !== "record" && !this.bringsNothing(b, file)) {
          whole = false
        }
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

  /** What a class has that it does not get from this parent. */
  membersSince(
    shape: Shape,
    file: string,
    parent: { shape: Shape; file: string }
  ) {
    const up = new Set(this.members(parent.shape, parent.file).members)
    const { members, whole } = this.members(shape, file)
    return { members: members.filter((m) => !up.has(m)), whole }
  }

  /** A base class that adds no fields, or whose fields a library knows. */
  bringsNothing(base: Value, file: string): boolean {
    const o = this.origin(base, file)
    if (!o) return false
    if (this.claimed(o.module)) return true
    const name = o.path.at(-1) ?? ""
    return NO_FIELDS[languageOf(file)]?.(o.module, name) ?? false
  }

  /** Every class of the project, also those inside others. */
  classes(): { shape: Shape; file: string }[] {
    return this.about("classes", () =>
      [...this.facts].flatMap(([file, f]) =>
        Object.values(f.decls).flatMap((d) =>
          d.classes.map((shape) => ({ shape, file }))
        )
      )
    )
  }

  /** What a file calls something, without following it. */
  valueIn(file: string, name: string): Value | undefined {
    const f = this.facts.get(file)
    return f && Object.hasOwn(f.values, name) ? f.values[name] : undefined
  }
  /** Whether any file imports such a package. */
  uses(name: string, specs: RegExp): boolean {
    return this.about(`uses ${name}`, () =>
      [...this.facts.values()].some((f) =>
        f.specs.some((s) => specs.test(s.spec))
      )
    )
  }
  files(): string[] {
    return this.about("files", () => [...this.facts.keys()])
  }

  /** What a name stands for, or the value itself: a field kept in a variable. */
  meant(value: Value, file: string): Found {
    if (value.is !== "name" && value.is !== "member") return { value, file }
    return this.values(value, file)[0] ?? { value, file }
  }

  /**
   * Every value inside a value, each once, also in the variables it is made
   * from. What a function gives is only mentioned: `() => users.id` leads to
   * another table, which is not part of this one.
   */
  inside(value: Value, file: string): Found[] {
    return this.once<Found[]>("inside", value, [], () => {
      const out = new Map<Value, Found>()
      const todo: Found[] = [{ value, file }]
      for (let next = todo.pop(); next; next = todo.pop()) {
        if (out.has(next.value)) continue
        out.set(next.value, next)
        const { value: v, file } = next
        if (v.is === "function") continue
        for (const part of parts(v)) todo.push({ value: part, file })
        if (v.is !== "name") continue
        for (const f of this.values(v, file))
          if (f.value.is !== "module") todo.push(f)
      }
      return [...out.values()]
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
    let known = this.led.get(f)
    if (!known) this.led.set(f, (known = new Map()))
    const key = [root, ...path].join("\0")
    const old = known.get(key)
    if (old) return old
    const to = this.targetsOf(f, root, path)
    known.set(key, to)
    return to
  }
  private led = new Map<FileFacts, Map<string, Target[]>>()

  private targetsOf(f: FileFacts, root: string, path: string[]): Target[] {
    if (root === "exports" && path[0]) return this.definition(f.path, path[0])
    if (Object.hasOwn(f.decls, root)) return [{ file: f.path, name: root }]
    const i = this.importOf(f, root)
    if (!i) {
      for (const open of this.opened(f)) {
        const [spec, name] = inSpace(open, root)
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
    if (found.length) return found
    // A library passed straight on: the file that sets it up still runs.
    return this.filesOf(file).map((file) => ({ file, name: MODULE }))
  }

  /** A file, or all those of a package. */
  filesOf(file: string): string[] {
    const f = file.startsWith("space:") ? this.facts.get(file) : null
    return f
      ? [...new Set(Object.values(f.imports).map((i) => i.spec))]
      : [file]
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

  private openIn = new Map<FileFacts, string[]>()
  private opened(f: FileFacts): string[] {
    if (!f.opens) return []
    let all = this.openIn.get(f)
    if (!all) {
      const everywhere = this.forAll.get(languageOf(f.path)) ?? []
      all = [...new Set([...f.opens, ...everywhere])]
      this.openIn.set(f, all)
    }
    return all
  }

  /** A name nobody imported: from the same package, or one that is open. */
  private fromSpaces(f: FileFacts, name: string): Found[] {
    // Ruby lets a project add to a library's class; it stays the library's.
    if (f.loose && name.includes("::") && this.claimed(name))
      return [{ file: f.path, value: { is: "module", spec: name } }]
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
    // In PHP a name without a namespace around it is one of everybody's.
    if (
      !spec &&
      f.space === "" &&
      /^[A-Z]\w*$/.test(name) &&
      f.path.endsWith(".php")
    ) {
      const of: Value = { is: "module", spec: "\\" }
      return [{ file: f.path, value: { is: "member", of, name } }]
    }
    if (!spec || !/^[A-Z]/.test(name)) return []
    const of: Value = { is: "module", spec }
    return [{ file: f.path, value: { is: "member", of, name } }]
  }

  private exported(name: string, file: string): Found[] {
    return this.once<Found[]>("exported", `${file}\0${name}`, [], () =>
      this.exportedBy(name, file)
    )
  }

  private exportedBy(
    name: string,
    file: string,
    seen = new Set<string>()
  ): Found[] {
    const f = this.facts.get(file)
    const key = `${file}\0${name}`
    if (!f || seen.has(key)) return []
    seen.add(key)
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
        const hit = this.exportedBy(asked, to, seen)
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

/** Base classes from outside that hold no data, per language. */
const NO_FIELDS: Record<string, (module: string, name: string) => boolean> = {
  py: (m) =>
    /^(abc|typing|typing_extensions|enum|dataclasses|collections|functools|types|builtins)(\.|$)/.test(
      m
    ),
  java: (m) => /^java\./.test(m),
  cs: (m, name) => /^System(\.|$)/.test(m) || /^I[A-Z]/.test(name),
  // The standard library has no address in front.
  go: (m) => !m.includes("."),
  ts: (m) => /^(node:)?events$/.test(m),
  js: (m) => /^(node:)?events$/.test(m),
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
function withSpaces(
  files: ReadonlyMap<string, FileFacts>,
  opened: ReadonlyMap<string, string[]>
) {
  const spaces = new Map<string, FileFacts>()
  const forAll = new Map(opened)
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
