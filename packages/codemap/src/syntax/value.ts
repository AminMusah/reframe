/**
 * What an expression says, whatever language or style it was written in. There
 * is no `new`, no cast, no `await` and no parenthesis here, so nothing that
 * reads a Value can depend on them.
 */
export type Value =
  | { is: "text"; text: string }
  /** `${host}/v1`: text made of other values. */
  | { is: "joined"; parts: Value[] }
  /** A number, a boolean, a pattern: shown, never followed. */
  | { is: "literal"; text: string }
  /**
   * `local` names belong to a surrounding function, not to the file. `means`
   * is what one was given there; a parameter has none.
   */
  | { is: "name"; name: string; local?: true; means?: Value }
  /** A whole module: `require("x")`. `file` once it is known to be ours. */
  | { is: "module"; spec: string; file?: string }
  | { is: "member"; of: Value; name: string }
  | Call
  /** `spreadAt`: before which entry each spread stands; 0 when absent. */
  | { is: "record"; entries: Entry[]; spreads: Value[]; spreadAt?: number[] }
  | { is: "list"; items: Value[] }
  /** `a || b`, `a ?? b`, `c ? a : b`: it is one of these. */
  | { is: "either"; options: Value[] }
  | { is: "function"; gives: Value | null; params?: string[] }
  | { is: "class"; shape: Shape }
  /** Something with no meaning here. It can be named in a gap, never ignored. */
  | { is: "opaque"; what: string }

export type Call = {
  is: "call"
  callee: Value
  args: Value[]
  line: number
  /** `Set<Order>()`: what was filled in for its types. */
  types?: Value[]
  /** The function it is written in. */
  by?: string
}
/** A class, and what is written on it: decorators, annotations, attributes. */
export type Shape = {
  name: string
  line: number
  bases: Value[]
  marks: Value[]
  members: Member[]
  /** An enum or an interface: a class that holds no data of its own. */
  kind?: "enum" | "interface"
  /** Only there to be built on. */
  abstract?: true
  /** Other files may hold more of it. */
  partial?: true
}
export type Member = {
  name: string
  line: number
  type: Type | null
  marks: Value[]
  value: Value | null
  /** Belongs to the class itself, or cannot be set: never a column. */
  fixed?: true
  /** There is only a method that gives it, no field. */
  getter?: true
}
/** `Order[]` is a "[]" of Order; `Ref<Order>` is a Ref of Order. */
export type Type = {
  name: string
  of: Type[]
  /** What it was written behind: `users` in `users.User`. */
  from?: string[]
}

export function showType(t: Type | null): string {
  if (!t) return ""
  if (t.name === "[]") return `${showType(t.of[0] ?? null)}[]`
  return t.of.length ? `${t.name}<${t.of.map(showType).join(", ")}>` : t.name
}

export type Entry = { key: string; value: Value; line: number }

/** A few words for the screen. Nothing may be decided by reading them. */
export function show(v: Value): string {
  switch (v.is) {
    case "text":
      return JSON.stringify(v.text)
    case "joined":
      return v.parts.map(show).join(" + ")
    case "literal":
      return v.text
    case "name":
      return v.name
    case "module":
      return v.spec
    case "member":
      return `${show(v.of)}.${v.name}`
    case "call":
      return `${show(v.callee)}(${v.args.map(show).join(", ")})`
    case "record": {
      const parts = [
        ...v.entries.map((e) => `${e.key}: ${show(e.value)}`),
        ...v.spreads.map((s) => `...${show(s)}`),
      ]
      return parts.length ? `{ ${parts.join(", ")} }` : "{}"
    }
    case "list":
      return `[${v.items.map(show).join(", ")}]`
    case "either":
      return v.options.map(show).join(" | ")
    case "function":
      return "function"
    case "class":
      return v.shape.name
    case "opaque":
      return "…"
  }
}

export const clip = (text: string) =>
  text.length > 60 ? `${text.slice(0, 57)}…` : text

/** Starts at a module, so it means the same in every file. */
function isOutside(v: Value): boolean {
  while (v.is === "member") v = v.of
  return v.is === "module"
}

/**
 * What a function gives when it is called with these arguments. Only texts,
 * numbers and things from a library are filled in: anything else has names that belong to another file.
 */
export function called(
  { gives, params = [] }: Value & { is: "function" },
  args: Value[]
): Value | null {
  const given = new Map<string, Value>()
  const keep = (name: string | undefined, v: Value) => {
    if (name && (/^(text|literal)$/.test(v.is) || isOutside(v)))
      given.set(name, v)
  }
  args.forEach((a, i) => {
    if (a.is !== "record") keep(params[i], a)
    else
      for (const e of a.entries)
        if (params.includes(e.key)) keep(e.key, e.value)
  })
  const all = (vs: Value[]) => vs.map(fill)
  const fill = (v: Value): Value => {
    switch (v.is) {
      case "name":
        return (v.local && !v.means && given.get(v.name)) || v
      case "member":
        return { ...v, of: fill(v.of) }
      case "call":
        return { ...v, callee: fill(v.callee), args: all(v.args) }
      case "record":
        return {
          ...v,
          entries: v.entries.map((e) => ({ ...e, value: fill(e.value) })),
          spreads: all(v.spreads),
        }
      case "joined":
        return { ...v, parts: all(v.parts) }
      case "list":
        return { ...v, items: all(v.items) }
      case "either":
        return { ...v, options: all(v.options) }
      default:
        return v
    }
  }
  return gives && given.size ? fill(gives) : gives
}

/** Every value inside a value, itself first. */
export function* within(v: Value): Generator<Value> {
  yield v
  switch (v.is) {
    case "member":
      yield* within(v.of)
      break
    case "call":
      yield* within(v.callee)
      for (const a of v.args) yield* within(a)
      break
    case "record":
      for (const e of v.entries) yield* within(e.value)
      for (const s of v.spreads) yield* within(s)
      break
    case "joined":
      for (const p of v.parts) yield* within(p)
      break
    case "list":
      for (const i of v.items) yield* within(i)
      break
    case "either":
      for (const o of v.options) yield* within(o)
      break
    case "function":
      if (v.gives) yield* within(v.gives)
  }
}
