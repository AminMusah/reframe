import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { asSchema } from "ai"
import { beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"

import { formats } from "./portable"

// No provider is called here. These are the three things one of them has
// refused before; passing does not prove that every provider says yes.

type Json = { [key: string]: unknown }
const isJson = (x: unknown): x is Json =>
  typeof x === "object" && x !== null && !Array.isArray(x)

/** What a provider would refuse in a format, and what to write instead. */
function refusals(schema: Json): string[] {
  const found: string[] = []
  if (schema.type !== "object")
    found.push(
      "the top is a choice, not one object: use one z.object with a `kind`, as flatTurnSchema does"
    )
  const walk = (s: unknown, at: string) => {
    if (!isJson(s)) return
    if (s.oneOf)
      found.push(
        `${at || "the top"} is a oneOf: use z.union, not z.discriminatedUnion`
      )
    const required = Array.isArray(s.required) ? s.required : []
    for (const [key, value] of Object.entries(
      isJson(s.properties) ? s.properties : {}
    )) {
      const here = at ? `${at}.${key}` : key
      if (!required.includes(key))
        found.push(
          `${here} may be left out: use .nullable(), not .optional() or .nullish()`
        )
      walk(value, here)
    }
    for (const list of [s.anyOf, s.oneOf, s.allOf, s.items])
      if (Array.isArray(list)) list.forEach((each) => walk(each, at))
    walk(s.items, `${at}[]`)
    walk(s.additionalProperties, `${at}{}`)
    for (const shared of [s.definitions, s.$defs])
      if (isJson(shared))
        for (const [key, value] of Object.entries(shared)) walk(value, key)
  }
  walk(schema, "")
  return found
}

/** The JSON Schema as the sdk puts it in the request. */
const sent = async (schema: z.ZodType) =>
  (await asSchema(schema).jsonSchema) as Json

describe("the formats we ask models to answer in", () => {
  beforeAll(async () => {
    for (const name of ["lib", "convex"]) {
      const folder = path.resolve(import.meta.dirname, "../..", name)
      for (const file of fs.readdirSync(folder, {
        recursive: true,
        encoding: "utf8",
      })) {
        const full = path.resolve(folder, file)
        if (!/(?<!\.test|\.d|portable)\.ts$/.test(full)) continue
        if (/\banswerAs\b/.test(fs.readFileSync(full, "utf8")))
          await import(pathToFileURL(full).href)
      }
    }
  })

  it("have nothing that a provider refused before", async () => {
    expect(formats.map((f) => f.name)).toEqual(
      expect.arrayContaining(["interview_turn", "sketch"])
    )
    const refused: string[] = []
    for (const { name, schema } of formats)
      for (const why of refusals(await sent(schema)))
        refused.push(`${name}: ${why}`)
    expect(refused).toEqual([])
  })
})

// The shapes that broke on 12 September 2026, made small.
describe("the check sees what was refused before", () => {
  const question = z.object({ kind: z.literal("question"), text: z.string() })
  const done = z.object({ kind: z.literal("done"), summary: z.string() })

  it.each<[string, z.ZodType, string[]]>([
    [
      "5e96f1a, a discriminated union",
      z.discriminatedUnion("kind", [question, done]),
      ["the top is a choice", "the top is a oneOf"],
    ],
    [
      "3de2643, a plain union",
      z.union([question, done]),
      ["the top is a choice"],
    ],
    [
      "6998d1d, keys that may be left out",
      z.object({
        kind: z.enum(["question", "done"]),
        text: z.string().nullish(),
        ops: z.array(z.object({ label: z.string().optional() })),
      }),
      ["text may be left out", "ops[].label may be left out"],
    ],
    [
      "6164def, the repair",
      z.object({
        kind: z.enum(["question", "done"]),
        text: z.string().nullable(),
        ops: z.array(z.union([question, done])).nullable(),
      }),
      [],
    ],
  ])("%s", async (_, schema, expected) => {
    const found = refusals(await sent(schema))
    expect(found).toHaveLength(expected.length)
    expected.forEach((start, i) => expect(found[i]).toContain(start))
  })
})
