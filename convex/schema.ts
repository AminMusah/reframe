import { defineSchema, defineTable } from "convex/server"
import { v } from "convex/values"
import { zodToConvex } from "convex-helpers/server/zod4"

import {
  doneSchema,
  editSchema,
  errorCodeSchema,
  questionSchema,
  questionSchemaBase,
  sketchTurnSchema,
} from "../lib/llm/turn"

// What the model may say is defined in lib/llm/turn.ts; a stored turn is that
// plus whose turn it is and, for a drawing change, what the author decided.
const said = { role: v.literal("assistant") }
/**
 * Which turn it is: after a rewind another one can have its place and its
 * words. Made by the server when the turn is added (`appendAssistantTurn`).
 * Older turns have none; `turnId` in lib/interviewer-change.ts says what they
 * go by.
 */
const named = { id: v.optional(v.string()) }
/** Absent while the change is pending. */
const decided = { applied: v.optional(v.boolean()) }

export const doneTurn = zodToConvex(doneSchema).extend(said)
export const editTurn = zodToConvex(editSchema).extend({
  ...said,
  ...named,
  ...decided,
})
export const sketchTurn = zodToConvex(sketchTurnSchema).extend({
  ...said,
  ...named,
  ...decided,
})
export const questionTurn = zodToConvex(questionSchemaBase).extend({
  ...said,
  ...named,
  ...decided,
  // A drawing change the previous answer called for, applied on arrival.
  // Older rows have neither.
  ops: v.optional(zodToConvex(questionSchema.shape.ops)),
  change: v.optional(v.string()),
})

export const answerTurn = v.object({
  role: v.literal("user"),
  answer: v.string(),
})

export const turn = v.union(
  questionTurn,
  editTurn,
  sketchTurn,
  doneTurn,
  answerTurn
)

/** What a save says of a turn's change: it is in this version, or not any more. */
export const decision = v.object({
  interview: v.id("interviews"),
  /** Its `turnId`. */
  turn: v.string(),
  made: v.boolean(),
  /** The interview went on from it, so the page will not make it again. */
  wentOn: v.optional(v.boolean()),
})

export const interviewStatus = v.union(
  v.literal("thinking"),
  v.literal("awaiting_answer"),
  v.literal("done"),
  v.literal("error")
)

export const briefTarget = v.union(
  v.literal("generic"),
  v.literal("claude-code"),
  v.literal("cursor")
)

export const briefStatus = v.union(
  v.literal("streaming"),
  v.literal("done"),
  v.literal("error")
)

export const errorCode = zodToConvex(errorCodeSchema)

// What the author sees as a drawing and a prompt is called a project and a
// brief in the code.
export default defineSchema({
  projects: defineTable({
    // Better Auth user id (the component's user document _id).
    ownerId: v.string(),
    name: v.string(),
    // Scene JSON (Excalidraw file format) lives in file storage; docs cap at 1 MB.
    sceneFileId: v.optional(v.id("_storage")),
    // SHA-256 of the serializer output — cosmetic edits don't change it.
    sceneHash: v.optional(v.string()),
    pngFileId: v.optional(v.id("_storage")),
    updatedAt: v.number(),
  })
    .index("by_owner_and_updatedAt", ["ownerId", "updatedAt"])
    // Who uses a file: see helpers.ts. Every field that keeps one needs this.
    .index("by_sceneFileId", ["sceneFileId"])
    .index("by_pngFileId", ["pngFileId"]),

  // One interview is a pure function of one scene snapshot (graph + PNG + hash).
  interviews: defineTable({
    projectId: v.id("projects"),
    ownerId: v.string(),
    sceneHash: v.string(),
    graph: v.string(),
    pngFileId: v.optional(v.id("_storage")),
    model: v.string(),
    // The author's browser language when the interview started (BCP 47).
    language: v.optional(v.string()),
    status: interviewStatus,
    lastError: v.optional(errorCode),
    turns: v.array(turn),
    // The last request for a turn. The page that made it knows it, and makes the
    // change that comes back. Absent when a tab from before this asked.
    askedBy: v.optional(v.string()),
    // Restart-with-context: the interview this one continues from.
    priorInterviewId: v.optional(v.id("interviews")),
    createdAt: v.number(),
  })
    .index("by_project_and_createdAt", ["projectId", "createdAt"])
    .index("by_ownerId", ["ownerId"])
    .index("by_pngFileId", ["pngFileId"]),

  // Streamed by the brief action: `text` grows every ~250 ms until `done`.
  briefs: defineTable({
    interviewId: v.id("interviews"),
    ownerId: v.string(),
    // Absent on rows from before per-target briefs; read as "generic".
    // Legacy: briefs were once written per target; there is one prompt now.
    target: v.optional(briefTarget),
    model: v.string(),
    text: v.string(),
    status: briefStatus,
    lastError: v.optional(errorCode),
    createdAt: v.number(),
  })
    .index("by_interview_and_createdAt", ["interviewId", "createdAt"])
    .index("by_ownerId", ["ownerId"]),

  // An anonymous user's claim on their work across an OAuth sign-in (see users.ts).
  pendingLinks: defineTable({
    token: v.string(),
    fromUserId: v.string(),
    expiresAt: v.number(),
  }).index("by_token", ["token"]),
})
