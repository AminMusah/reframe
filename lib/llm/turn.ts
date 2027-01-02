import { z } from "zod"

/**
 * What the interviewer can say, defined once. The model is asked for these
 * shapes, the app's types come from them, and `convex/schema.ts` derives what
 * the database accepts. Only the sdk-free parts live here, so the database
 * functions can load it.
 *
 * Old interviews stay in the database as they are. A field added to a stored
 * turn has to be optional in `convex/schema.ts`, or the deploy is refused.
 */

export const errorCodeSchema = z.enum([
  "bad_key",
  "billing",
  "rate_limit",
  "invalid_output",
  "network",
])
export type ErrorCode = z.infer<typeof errorCodeSchema>

export const questionSchemaBase = z.object({
  kind: z.literal("question"),
  text: z
    .string()
    .min(1)
    .describe("The question, one sentence, addressed to the author."),
  options: z
    .array(z.string().min(1))
    .min(2)
    .max(5)
    .describe(
      "Concrete answers the author can pick with one click. Do not add a 'something else' option; the client provides it."
    ),
  reason: z
    .string()
    .min(1)
    .describe(
      "One sentence on what in the drawing prompted this question, citing element ids."
    ),
  elementIds: z
    .array(z.string())
    .describe(
      "Ids from the graph this question is about; the client highlights them."
    ),
})

export const doneSchema = z.object({
  kind: z.literal("done"),
  summary: z
    .string()
    .min(1)
    .describe(
      "Two or three sentences on what the drawing is and what was learned."
    ),
})

// Agent edits: a handful of constrained ops, never raw element JSON.
const idRef = z
  .string()
  .describe(
    "A graph id (r1, d2, f1 …) or the ref of an element added in this edit."
  )

// Plain unions (anyOf): OpenAI structured outputs reject the oneOf that
// discriminatedUnion compiles to. TypeScript still narrows on the literal.
export const editOpSchema = z.union([
  z.object({
    op: z.literal("add"),
    ref: z
      .string()
      .min(1)
      .describe(
        "A temporary name (new1, new2 …) other ops in this edit can refer to."
      ),
    type: z.enum(["rectangle", "ellipse", "diamond", "text"]),
    label: z.string().min(1),
    place: z.object({
      relative: z.enum(["right", "left", "above", "below", "inside"]),
      of: idRef,
    }),
  }),
  z.object({
    op: z.literal("connect"),
    from: idRef,
    to: idRef,
    label: z.string().nullable(),
    bidirectional: z.boolean(),
  }),
  z.object({ op: z.literal("update"), id: idRef, label: z.string().min(1) }),
  z.object({ op: z.literal("delete"), id: idRef }),
  z.object({
    op: z.literal("move"),
    id: idRef,
    place: z.object({
      relative: z.enum(["right", "left", "above", "below"]),
      of: idRef,
    }),
  }),
])

/** A question may carry a drawing change the answer before it called for. */
export const questionSchema = questionSchemaBase.extend({
  ops: z
    .array(editOpSchema)
    .max(6)
    .describe(
      "Changes to the drawing that the author's last answer calls for; empty when none."
    ),
  change: z
    .string()
    .nullable()
    .describe(
      "One short sentence describing the change, or null when ops is empty."
    ),
})

export const editSchema = z.object({
  kind: z.literal("edit"),
  text: z
    .string()
    .min(1)
    .describe(
      "One sentence for the author: what you are changing in the drawing and why."
    ),
  ops: z.array(editOpSchema).min(1).max(6),
})

// Draw editable shapes with real layout: a picture on the canvas redrawn, or
// a diagram from words (the client runs the sketcher and asks the author to accept).
export const sketchTurnSchema = z.object({
  kind: z.literal("sketch"),
  text: z
    .string()
    .min(1)
    .describe("One sentence for the author: what you are drawing and why."),
  instruction: z
    .string()
    .describe(
      "What to draw: what to reproduce from the picture or leave out, or the description to draw from — passed to the sketching model."
    ),
  mode: z
    .enum(["add", "replace"])
    .describe(
      "replace: the existing shapes are earlier attempts at the same diagram and should go; add: keep them and draw below."
    ),
})

export const turnSchema = z.union([
  questionSchema,
  editSchema,
  sketchTurnSchema,
  doneSchema,
])

/**
 * What the model is asked to produce: one flat object, since providers differ
 * in what they accept: OpenAI strict mode wants an object with every key
 * required (nullable is fine) and no oneOf at the top level. It is validated
 * into `turnSchema` afterwards.
 */
export const flatTurnSchema = z.object({
  kind: z
    .enum(["question", "edit", "sketch", "done"])
    .describe(
      "question: ask the author; edit: change the drawing; sketch: draw editable shapes with real layout — a picture on the canvas redrawn, or a diagram from a description; done: finish."
    ),
  text: z
    .string()
    .nullable()
    .describe(
      "question: the question. edit/sketch: what you are changing and why. done: null."
    ),
  options: z
    .array(z.string())
    .nullable()
    .describe(
      'question only: 2 to 5 concrete answers, no "something else". Otherwise null.'
    ),
  reason: z
    .string()
    .nullable()
    .describe(
      "question only: what in the drawing prompted it, citing ids. Otherwise null."
    ),
  elementIds: z
    .array(z.string())
    .nullable()
    .describe("question only: ids this question is about. Otherwise null."),
  ops: z
    .array(editOpSchema)
    .nullable()
    .describe(
      "edit: 1 to 6 ops. question: ops the last answer calls for, or null. Otherwise null."
    ),
  change: z
    .string()
    .nullable()
    .describe(
      "question with ops only: one short sentence describing the change. Otherwise null."
    ),
  instruction: z
    .string()
    .nullable()
    .describe(
      "sketch only: what to draw — what to reproduce from the picture or leave out, or the description to draw from. Otherwise null."
    ),
  mode: z
    .enum(["add", "replace"])
    .nullable()
    .describe(
      "sketch only: replace earlier attempts at the same diagram, or add below. Otherwise null."
    ),
  summary: z
    .string()
    .nullable()
    .describe(
      "done only: two or three sentences on what this is and what you learned. Otherwise null."
    ),
})

export function fromFlatTurn(
  flat: z.infer<typeof flatTurnSchema>
): InterviewTurn | null {
  const candidate =
    flat.kind === "question"
      ? {
          kind: "question",
          text: flat.text ?? "",
          options: flat.options ?? [],
          reason: flat.reason ?? "",
          elementIds: flat.elementIds ?? [],
          ops: flat.ops ?? [],
          change: flat.ops?.length ? (flat.change ?? flat.text ?? "") : null,
        }
      : flat.kind === "edit"
        ? { kind: "edit", text: flat.text ?? "", ops: flat.ops ?? [] }
        : flat.kind === "sketch"
          ? {
              kind: "sketch",
              text: flat.text ?? "",
              instruction: flat.instruction ?? "",
              mode: flat.mode ?? "add",
            }
          : { kind: "done", summary: flat.summary ?? flat.text ?? "" }
  const parsed = turnSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

export type Question = z.infer<typeof questionSchema>
export type Edit = z.infer<typeof editSchema>
export type SketchTurn = z.infer<typeof sketchTurnSchema>
export type EditOp = z.infer<typeof editOpSchema>
export type Done = z.infer<typeof doneSchema>
export type InterviewTurn = z.infer<typeof turnSchema>

export type HistoryEntry =
  { role: "assistant"; turn: InterviewTurn } | { role: "user"; answer: string }
