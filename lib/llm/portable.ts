// The one file that may use `Output`; see eslint.config.mjs.
// eslint-disable-next-line no-restricted-imports
import { Output } from "ai"
import type { z } from "zod"

/** Every format a model is asked to answer in. `portable.test.ts` checks them all. */
export const formats: { name: string; schema: z.ZodType }[] = []

/**
 * The format a model must answer in. Call it at the top of a file, not inside
 * a function: the test only sees the formats that exist once a file is loaded.
 */
export function answerAs<T>(name: string, schema: z.ZodType<T>) {
  formats.push({ name, schema })
  return Output.object({ schema, name })
}
