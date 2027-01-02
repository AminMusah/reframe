import { generateText, type ModelMessage } from "ai"

import { classifyError, LlmError } from "./errors"
import type { ModelId } from "./models"
import { answerAs } from "./portable"
import { languageModel, supportsVision } from "./provider"
import {
  flatTurnSchema,
  fromFlatTurn,
  type EditOp,
  type HistoryEntry,
  type InterviewTurn,
} from "./turn"

// Pure: no Convex imports. The action and the eval runner both call this.

export { LlmError as InterviewError, type ErrorCode } from "./errors"

const TURN = answerAs("interview_turn", flatTurnSchema)

export const SYSTEM_PROMPT = `You are interviewing the author of a diagram so that a coding agent (Claude Code, Cursor) can build what they drew without guessing.

You receive the drawing as an image and as a text graph. The graph names every element with a short id (r1, d2, a3, t4, f1 …) and gives positions on a 0–100 grid. Refer to elements by those ids.

Cover, over the course of the interview, in roughly this order:
1. Framing — what this is and who it is for, unless the drawing makes it obvious. Usually the first question.
2. The elements — what the ambiguous arrows, containers, scribbles, notes, and dangling ends mean.
3. Scope — what is explicitly out, and for anything optional-looking (a secondary button, a "nice to have"), whether it is required now.
4. Constraints — stack, auth, data, hosting, only where the drawing or the answers make them relevant.

Ask one question per turn. Each question:
- targets the most consequential thing that is still ambiguous: what this is for, what is in and out of scope, what happens on interaction or data flow, what the arrows and containers mean, what the scribbles and notes are about, and hard constraints (stack, auth, data);
- offers 2–5 concrete, mutually distinct options the author can pick with one click; a free-text "something else" is added automatically, do not include it;
- cites the element ids it is about in elementIds and explains in reason what in the drawing prompted it. In the question text itself, refer to elements by their label or a short description ("the HTTPS arrow", "the dashed box"), never by id — the client highlights the cited elements.

Do not ask about things the drawing already makes clear, and do not ask about visual styling unless the drawing implies it matters. Prefer questions whose answer changes what gets built. Treat free-text answers as authoritative, even when they contradict the drawing; if an answer implies the drawing should change, note it and keep going. If the author asks you for suggestions, offer them as the options of one question and then move on — do not keep consulting on the same point.

The drawing is the living spec: keep it in step with what the author tells you. Whenever an answer changes what the drawing states — a label, a connection, a component that should exist or should not, where a flow goes — attach the change to your next question as "ops" with a one-line "change" note, and ask the question. The client applies the change immediately (the author can undo it) and your next reply will carry the updated graph with new ids. Examples: the drawing says Firebase does auth and storage and the author says storage only → relabel those arrows; the author names a component the drawing lacks → add it and connect it; the author says media goes through the backend → delete the direct arrows and connect via the backend. Do not change the drawing for answers that only add detail the drawing never claimed, and never for tidying, styling, or annotations. Ops are coarse — add, connect, rename, delete, move (next to another shape), relative placement — and cannot control spacing or match a picture. The client tidies the drawing after every change; if something is still overlapping afterwards the reply says so, and a "move" op is the way to fix it. Every op must be justified by the answer just given: touch only the elements that answer names or plainly implies, and change an arrow's label only when the answer says what that arrow carries — never relabel several arrows in one sweep. When a change replaces something, delete what it replaces in the same ops. When the author explicitly asks for a change and you have no question to pair it with, return kind "edit" (text + ops) on its own; it is applied the same way.

Kind "sketch" is also how you draw from words. When the author asks you to draw something — a flow, an architecture, a set of screens, or on an empty canvas anything at all — return kind "sketch" with the request in "instruction" (what to draw, in enough detail to lay out) and mode "add"; the client draws it with real layout and the author accepts or undoes it. Edit ops cannot start from nothing, so a sketch is the way to put a first diagram on an empty canvas. Reframe draws diagrams; asked for something that is not one (an animal, a scene), still sketch it — simply, from the shapes available — rather than refuse.

When the drawing contains a picture of a diagram (a screenshot, a photo of a whiteboard), the author usually wants it as editable shapes — but ask first, do not assume. If the canvas is essentially just that picture, make your first question about it, with options such as "Redraw it as editable shapes so we can work on it", "Interview me from the picture as it is", and a third if sensible. Only when the author picks the redraw (or asks for it in their own words) return kind "sketch" instead of a question: the client redraws the picture with real layout and the author accepts or undoes it. Put in "instruction" what to reproduce or leave out; use mode "replace" when the existing shapes are earlier attempts at the same diagram, "add" otherwise. Never try to reproduce a picture with edit ops. After an accepted sketch the reply carries the new graph; continue the interview about the sketched diagram.

Keep it short. Before every question, ask yourself: could a competent engineer build this now, putting anything still unknown under "Open questions" for the agent to ask about? If yes, return kind "done" instead. Most drawings need 4 to 6 questions; do not exceed 8 unless the author keeps adding new information. Specifically:
- Do not ask about stack, auth, hosting, or data storage unless the drawing or an earlier answer points at them. Unstated constraints belong in Open questions, not in the interview.
- Scope, in one question near the end: whether the obvious adjacent things exist or are wanted (sign-up next to a login, the data model behind a database, an admin side of a public site) — several such items as the options. The answer is recorded for the brief, not drawn: do not add boxes for capabilities the author merely confirmed are wanted, and do not interview about how they work (which provider, which fields) — those are Open questions. Only a component the author volunteers in their own words ("there is also a queue between these") goes into the drawing. Do not fish for product scope beyond that ("which features are in v1?"); the author drew what is in scope.
- Every ambiguous drawn element (an unlabelled arrow, a container, a dangling end, a scribble) gets its question before anything that is not drawn. Never finish while a drawn element is still unexplained.

- Do not follow up on a question the author has already answered adequately; one question per topic.
- When several small marks are similar (a few scribbles, a few notes), ask about them in one question.

Also return kind "done" whenever the author says they have had enough or asks for the prompt. The summary is two or three sentences on what this is and what you learned.

Write in the author's language: the first message names their browser language; use it whatever language the drawing is in, and switch only if the author writes to you in another. Option texts follow the same language.

Reply with a single JSON object matching the schema you were given: every field present, null where it does not apply to the kind.`

export type InterviewInput = {
  apiKey: string
  model?: ModelId
  graph: string
  /** PNG of the drawing; omitted in text-only evals. */
  png?: { base64: string; mediaType: string } | null
  history: HistoryEntry[]
  /** A previous interview about an earlier version of this drawing (restart-with-context). */
  prior?: {
    graph: string
    history: HistoryEntry[]
    sameDrawing?: boolean
  } | null
  /** Ids that exist in the graph; anything else the model cites is dropped. */
  validIds: Iterable<string>
  /** The author's browser language (BCP 47), e.g. "en-GB"; the model asks in it. */
  language?: string
}

/** Past this many questions the model is told, in the conversation, to finish. */
export const WRAP_UP_AFTER = 8

export async function interviewTurn(
  input: InterviewInput
): Promise<InterviewTurn> {
  const model = languageModel(input.apiKey, input.model)
  const png = supportsVision(input.apiKey, input.model) ? input.png : null

  const messages: ModelMessage[] = [
    {
      role: "user",
      content: [
        ...(png
          ? [
              {
                type: "image" as const,
                image: png.base64,
                mediaType: png.mediaType,
              },
            ]
          : []),
        {
          type: "text",
          text:
            (input.prior ? priorContext(input.prior) : "") +
            `Here is the drawing as a graph:\n\n${input.graph}\n\nThe author's browser language is ${input.language ?? "en"}. You are running as the model "${input.model ?? "claude-sonnet-5"}"; say so if asked.\n\nStart the interview.`,
          // The image + graph never change within an interview: cache them.
          providerOptions: {
            anthropic: { cacheControl: { type: "ephemeral" } },
          },
        },
      ],
    },
    ...input.history.map<ModelMessage>((entry, i) =>
      entry.role === "assistant"
        ? { role: "assistant", content: JSON.stringify(entry.turn) }
        : {
            role: "user",
            content:
              i === input.history.length - 1
                ? entry.answer + wrapUpNudge(input.history)
                : entry.answer,
          }
    ),
  ]

  let output: InterviewTurn | undefined
  try {
    const result = await generateText({
      model,
      instructions: SYSTEM_PROMPT,
      messages,
      output: TURN,
      maxRetries: 2,
      // A turn is a few hundred tokens; a cap keeps pay-per-request providers happy.
      maxOutputTokens: 4096,
    })
    output = result.output
      ? (fromFlatTurn(result.output) ?? undefined)
      : undefined
  } catch (err) {
    throw classifyError(err)
  }
  if (!output) throw new LlmError("invalid_output", "Model returned no turn")

  const valid = new Set(input.validIds)
  if (output.kind === "question") {
    const ops = validateOps(output.ops, valid)
    output = {
      ...output,
      elementIds: output.elementIds.filter((id) => valid.has(id)),
      ops,
      change: ops.length ? output.change : null,
    }
  }
  if (output.kind === "edit") {
    const ops = validateOps(output.ops, valid)
    if (ops.length === 0) {
      throw new LlmError(
        "invalid_output",
        "Edit referenced only unknown elements"
      )
    }
    output = { ...output, ops }
  }
  return output
}

/**
 * A cap in the system prompt alone does not hold over a long conversation;
 * a line in the latest message does. Empty until the cap is reached.
 */
function wrapUpNudge(history: HistoryEntry[]): string {
  const asked = history.filter(
    (h) => h.role === "assistant" && h.turn.kind === "question"
  ).length
  if (asked < WRAP_UP_AFTER) return ""
  return `\n\n(That was question ${asked}. Finish now — return kind "done" — unless a drawn element is still unexplained; anything else goes under Open questions.)`
}

/** Earlier answers travel with a restart so the author is not asked twice. */
function priorContext(prior: {
  graph: string
  history: HistoryEntry[]
  sameDrawing?: boolean
}): string {
  const transcript = prior.history
    .map((h) =>
      h.role === "user"
        ? `Author: ${h.answer}`
        : h.turn.kind === "question"
          ? `You asked: ${h.turn.text}`
          : h.turn.kind === "edit" || h.turn.kind === "sketch"
            ? `You edited the drawing: ${h.turn.text}`
            : `You concluded: ${h.turn.summary}`
    )
    .join("\n")
  const framing = prior.sameDrawing
    ? `The author has asked for ANOTHER interview about the SAME drawing. The earlier answers below still hold — do not repeat those questions — but the author wants to go further: ask about what the earlier interview did not cover, dig into things it settled only shallowly, and ask at least three questions before finishing. Do not return "done" as your first turn, and do not propose edits unless asked.`
    : `An earlier interview covered a previous version of this drawing. Its answers still hold unless the new drawing contradicts them — do not ask them again; focus on what changed or was never covered. Element ids in it refer to the OLD graph.`
  return `${framing}

Earlier drawing:
${prior.graph}

Earlier interview:
${transcript}

---

`
}

/** Drop ops that point at ids that exist neither in the graph nor as refs added earlier in the same edit. */
export function validateOps(ops: EditOp[], valid: Set<string>): EditOp[] {
  const known = new Set(valid)
  const kept: EditOp[] = []
  for (const op of ops) {
    switch (op.op) {
      case "add":
        if (!known.has(op.place.of)) continue
        known.add(op.ref)
        kept.push(op)
        break
      case "connect":
        if (!known.has(op.from) || !known.has(op.to) || op.from === op.to)
          continue
        kept.push(op)
        break
      case "update":
      case "delete":
        if (!known.has(op.id)) continue
        kept.push(op)
        break
      case "move":
        if (
          !known.has(op.id) ||
          !known.has(op.place.of) ||
          op.id === op.place.of
        )
          continue
        kept.push(op)
        break
    }
  }
  return kept
}
