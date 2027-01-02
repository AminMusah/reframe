"use client"

import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { useAction, useMutation, useQuery } from "convex/react"
import { ConvexError } from "convex/values"
import * as React from "react"

import {
  ArrowTurnBackwardIcon,
  Image02Icon,
  PencilEdit02Icon,
  Sent02Icon,
  SparklesIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { BriefView } from "@/components/brief-view"
import { Markdown as MarkdownView } from "@/components/markdown"
import { KeyForm } from "@/components/key-form"
import { ModelSelect } from "@/components/model-select"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "cn"
import { api } from "@/convex/_generated/api"
import type { Doc, Id } from "@/convex/_generated/dataModel"
import type { DrawingOwner, Snapshot } from "@/hooks/use-autosave"
import { applyEdit } from "@/lib/edits/apply"
import { describeProblems } from "@/lib/edits/layout"
import { applySketch, placeSketch } from "@/lib/edits/sketch-apply"
import {
  answerTo,
  canMake,
  changeAsked,
  changeOf,
  drawnOnce,
  isCurrent,
  isMade,
  isSame,
  OFFER_MS,
  turnId,
  type Asked,
  type ChangeId,
} from "@/lib/interviewer-change"
import { useApiKey, useModel } from "@/lib/llm-settings"
import { pointAt, type Canvas as HighlightCanvas } from "@/lib/highlight"
import {
  consumeGenerate,
  GENERATE_EVENT,
  isIdle,
  startsFresh,
} from "@/lib/panel"
import { sceneStore } from "@/lib/scene-store"
import {
  hashScene,
  serializeScene,
  type SerializedScene,
} from "@/lib/serializer"

type Interview = Doc<"interviews">

const isConvexCode = (err: unknown, code: string) =>
  err instanceof ConvexError &&
  (err.data as { code?: string } | undefined)?.code === code
type Turn = Interview["turns"][number]

/** What is on the canvas, and who saves it. */
export type Drawing = { api: ExcalidrawImperativeAPI; owner: DrawingOwner }

/**
 * A change that this page makes or made. Whether it is in the drawing the
 * interview says (`applied`), on every page the same, once that is saved.
 */
export type MadeChange = {
  of: ChangeId
  kind: Turn extends infer T ? (T extends { kind: infer K } ? K : never) : never
  text: string
  status: "working" | "failed" | "made" | "undone"
  failed?: string
  /** What Undo puts back. */
  before: readonly ExcalidrawElement[]
  skipped: string[]
  /** Told to the model with the next answer, so its ids stay right. */
  note?: string
}

export function InterviewPanel({
  projectId,
  projectName,
  scene,
  sceneHash,
  savedHash,
  drawing,
  change: changeState,
  setChange: setChangeState,
  latestInterview,
}: {
  projectId: Id<"projects">
  projectName: string
  scene: SerializedScene | null
  /** Hash of what is on the canvas now; differs from the interview's once the drawing changes. */
  sceneHash: string | null
  /** The same of the version that the server has, which may be on its way here. */
  savedHash: string | null
  drawing: Drawing | null
  /** These three live as long as the drawing is open, also without the panel. */
  change: MadeChange | null
  setChange: React.Dispatch<React.SetStateAction<MadeChange | null>>
  latestInterview: React.RefObject<Interview | null | undefined>
}) {
  const interview = useQuery(api.interviews.latestForProject, { projectId })
  const [apiKey, setApiKey] = useApiKey()
  const [model, setModel] = useModel()
  const start = useMutation(api.interviews.start)
  const finish = useMutation(api.interviews.finish)
  const rebase = useMutation(api.interviews.rebase)
  const setPicture = useMutation(api.interviews.setPicture)
  const rewind = useMutation(api.interviews.rewind)
  const generateUploadUrl = useMutation(api.projects.generateUploadUrl)
  const step = useAction(api.interviewActions.step)
  const sketchFromReference = useAction(api.sketchActions.fromReference)
  const [busy, setBusy] = React.useState(false)
  const [startError, setStartError] = React.useState<string | null>(null)
  // "Keep going" silences the banner for one particular drawing state.
  const [ignoredHash, setIgnoredHash] = React.useState<string | null>(null)
  // The question being re-answered; the interview rewinds when that is sent.
  const [changing, setChanging] = React.useState<string | null>(null)
  // Its answer. There is none once the interview was rewound, here or elsewhere.
  const editing = interview ? answerTo(interview.turns, changing) : null

  const currentQuestion = interview ? lastQuestion(interview.turns) : null
  const openTurn = interview
    ? turnId(interview.turns, interview.turns.length - 1)
    : undefined
  // The change that came with the latest turn. An edit is made on arrival (Undo
  // stays available); a sketch replaces things, so it waits for Keep it.
  const asked = changeAsked(interview)
  const pendingChange = asked?.turn ?? null
  const sketchPending = pendingChange?.kind === "sketch" ? pendingChange : null
  const nodeCount = scene?.graph.nodes.length ?? 0
  const interviewId = interview?._id

  const change =
    changeState && interview && isCurrent(changeState, interview)
      ? changeState
      : null

  // While a change is open the drawing is meant to differ. And the version that
  // the interview is about may be on its way to this page.
  const drawingChanged =
    !!interview &&
    !!sceneHash &&
    !pendingChange &&
    interview.sceneHash !== sceneHash &&
    interview.sceneHash !== savedHash

  /**
   * Goes on with the interview. This page makes the change that comes back.
   * `to` is the turn that is answered.
   */
  const ask = async (id: Id<"interviews">, answer?: string, to?: string) => {
    drawing?.owner.wentOn()
    const askedBy = sceneStore().asking(projectId)
    try {
      const request = { interviewId: id, apiKey: apiKey!, askedBy }
      await step({ ...request, answer, to })
    } catch (err) {
      // That turn was answered already, or is gone; the doc tells the truth.
      if (!isConvexCode(err, "not_awaiting")) throw err
    }
  }

  const pinned = React.useRef<Promise<unknown>>(Promise.resolve())
  /**
   * Pin the interview to whatever is on the canvas now: hash and graph, and the
   * picture once it is uploaded. Until then the model can do with the graph.
   */
  const pin = async ({ api }: Drawing, id: Id<"interviews">) => {
    const { text } = serializeScene(api.getSceneElements())
    const png = exportPng(api, generateUploadUrl)
    const done = (async () => {
      const sceneHash = await hashScene(text)
      await rebase({ id, sceneHash, graph: text })
      return sceneHash
    })()
    const picture = Promise.all([done, png])
      .then(([sceneHash, pngFileId]) =>
        pngFileId ? setPicture({ id, sceneHash, pngFileId }) : null
      )
      .catch((err) => console.warn("no picture of the changed drawing", err))
    pinned.current = done.catch(() => {})
    await done
    return { graph: text, picture }
  }

  const canMakeNow = ({ owner }: Drawing, of: Interview, asked: Asked) =>
    canMake(owner, latestInterview.current, changeOf(of._id, asked))
  /**
   * As it is now, and not when this was rendered: a newer version may have come
   * without the change, and then it is made again.
   */
  const isMadeNow = ({ owner }: Drawing, of: Interview, asked: Asked) => {
    const now = changeAsked(latestInterview.current)
    return isMade(owner, of._id, now?.id === asked.id ? now : asked)
  }

  /** Puts it on the canvas, as an edit of this page. */
  const put = (
    { api, owner }: Drawing,
    of: Interview,
    asked: Asked,
    elements: readonly ExcalidrawElement[],
    changedIds: string[],
    relaid = false
  ) => {
    const decision = { ...changeOf(of._id, asked), made: true }
    const onto = (snapshot: Snapshot) => ({ ...snapshot, elements })
    if (!owner.change(onto, decision)) return false
    api.updateScene({
      appState: {
        selectedElementIds: Object.fromEntries(
          changedIds.map((id) => [id, true])
        ),
      },
    })
    const all = api.getSceneElements()
    const changed = all.filter((el) => changedIds.includes(el.id))
    if (relaid || (changed.length > 0 && !inView(api, changed)))
      void api.setViewport({
        target: relaid ? all : changed,
        fit: "scale-down",
        animation: true,
        offsets: { ui: true },
      })
    return true
  }

  const makeEdit = async (drawing: Drawing, of: Interview, asked: Asked) => {
    const { turn } = asked
    if (turn.kind !== "edit" && turn.kind !== "question") return
    const { convertToExcalidrawElements } =
      await import("@excalidraw/excalidraw")
    if (!canMakeNow(drawing, of, asked)) return
    const { api } = drawing
    const before = api.getSceneElements()
    const { idMap, boxes } = serializeScene(before)
    const { elements, changedIds, skipped, relaid } = applyEdit({
      elements: before,
      ops: turn.ops ?? [],
      idMap,
      boxes,
      convert: convertToExcalidrawElements,
    })
    if (!put(drawing, of, asked, elements, changedIds, relaid)) return
    const text =
      turn.kind === "question"
        ? (turn.change ?? "Updated the drawing")
        : turn.text
    // What the tidy pass could not fix, so the model can move things itself.
    const live = api.getSceneElements()
    const now = serializeScene(live)
    const untidy = describeProblems(live, now.idMap)
    const note = `${MADE} The drawing is now:\n\n${now.text})${
      untidy.length
        ? `\n\n(Still overlapping after tidying — fix with "move" ops if it matters: ${untidy.join("; ")})`
        : ""
    }`
    setChangeState({
      of: changeOf(of._id, asked),
      kind: turn.kind,
      text: relaid ? `${text} — and tidied the whole drawing` : text,
      status: "made",
      before,
      skipped,
      note,
    })
    const { picture } = await pin(drawing, of._id)
    if (turn.kind === "question") return
    // A standalone edit has no question to answer; hand the model the new
    // graph so it continues. The Undo link stays until the next answer.
    await picture
    const isIn = isMadeNow(drawing, of, asked)
    if (!apiKey || isIn === undefined) return
    await ask(of._id, isIn ? note : NOT_MADE, asked.id)
  }

  const makeSketch = async (
    drawing: Drawing,
    of: Interview,
    asked: Asked & { turn: { kind: "sketch" } }
  ) => {
    const { turn } = asked
    const { api } = drawing
    const change = changeOf(of._id, asked)
    const base = {
      of: change,
      kind: turn.kind,
      text: turn.text,
      before: [],
      skipped: [],
    }
    // By the time this ends, there may be another one to talk about.
    const tell = (next: MadeChange | null) =>
      setChangeState((now) => (now && isSame(now.of, change) ? next : now))
    setChangeState({ ...base, status: "working" })
    try {
      const { convertToExcalidrawElements } =
        await import("@excalidraw/excalidraw")
      // With a picture on the canvas: photograph it and ask the vision model
      // for shapes on a grid (the PNG upload is transient; the action deletes
      // it). Without one, the instruction alone is the brief — a drawing from
      // a description.
      const hasPicture = api
        .getSceneElements()
        .some((el) => el.type === "image")
      const sketch = await drawnOnce(change, async () => {
        const result = await sketchFromReference({
          pngFileId: hasPicture
            ? await exportPng(api, generateUploadUrl)
            : undefined,
          apiKey: apiKey!,
          model: of.model,
          instruction: turn.instruction || undefined,
        })
        if ("error" in result) throw new Error(result.message)
        if (result.sketch.nodes.length === 0)
          throw new Error("No diagram was found in the picture")
        return result.sketch
      })
      // Something is being drawn, or a newer version arrives: after that.
      while (
        changeAsked(latestInterview.current)?.id === asked.id &&
        !drawing.owner.getState().ready
      )
        await new Promise((r) => setTimeout(r, 200))
      if (!canMakeNow(drawing, of, asked)) return tell(null)
      // As it is now, with what was drawn since.
      const before = api.getSceneElements()
      const built = applySketch(
        sketch,
        placeSketch(before, turn.mode),
        convertToExcalidrawElements
      )
      const stays = (el: ExcalidrawElement) =>
        turn.mode === "add" ||
        ["image", "frame", "magicframe"].includes(el.type)
      const elements = [
        ...before.map((el) =>
          stays(el) ? el : { ...el, isDeleted: true, version: el.version + 1 }
        ),
        ...built.elements,
      ]
      if (!put(drawing, of, asked, elements, built.ids)) return tell(null)
      // Big and destructive: the author confirms before the interview moves on.
      tell({ ...base, before, status: "made" })
    } catch (err) {
      tell({
        ...base,
        status: "failed",
        failed: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const ready = React.useSyncExternalStore(
    drawing?.owner.subscribe ?? neverChanges,
    () => drawing?.owner.getState().ready ?? false
  )
  const isIn =
    asked && interviewId
      ? isMade(drawing?.owner, interviewId, asked)
      : undefined
  const undecided = !!asked && !!drawing && isIn === undefined

  const changeId = asked?.id ?? null
  // A tab from before requests had names leaves none.
  const request = interview?.askedBy ?? changeId
  const goneOn = React.useRef<string | null>(null)
  /** What this page owes the interview, since the answer was given here. */
  const takeUp = async () => {
    if (!drawing || !interview || !asked) return
    const { turn } = asked
    if (undecided)
      return turn.kind === "sketch"
        ? makeSketch(drawing, interview, { ...asked, turn })
        : makeEdit(drawing, interview, asked)
    if (turn.kind === "sketch" || goneOn.current === asked.id) return
    goneOn.current = asked.id
    // It was decided before this page was reloaded; what comes after that may
    // not have been done.
    const { graph, picture } = await pin(drawing, interview._id)
    if (turn.kind !== "edit" || !apiKey) return
    await picture
    const made = isMadeNow(drawing, interview, asked)
    if (made === undefined) return
    const note = made ? `${MADE} The drawing is now:\n\n${graph})` : NOT_MADE
    await ask(interview._id, note, asked.id)
  }
  const takeUpRef = React.useRef(takeUp)
  React.useEffect(() => {
    takeUpRef.current = takeUp
  })
  const open = changeId !== null && !change
  React.useEffect(() => {
    if (!open || !ready || request === null) return
    const over = new AbortController()
    void sceneStore()
      .askedHere(projectId, request, over.signal)
      .then((mine) =>
        mine && !over.signal.aborted ? takeUpRef.current() : undefined
      )
    return () => over.abort()
  }, [open, ready, projectId, request, changeId])

  // Any other page follows the drawing. Should the one that was asked be gone,
  // or not get to go on after it, the person can have it done here.
  const [offeredFor, setOfferedFor] = React.useState<string | null>(null)
  const offered =
    changeId !== null &&
    offeredFor === changeId &&
    (undecided || pendingChange?.kind === "edit")
  React.useEffect(() => {
    if (changeId === null) return
    const t = setTimeout(() => setOfferedFor(changeId), OFFER_MS)
    return () => clearTimeout(t)
  }, [changeId])
  const takeOver = () => {
    if (request === null) return
    sceneStore().asking(projectId, request)
    goneOn.current = null
    void takeUp()
  }

  /** Put back what was there before the change, at once. */
  const undo = ({ of, before }: MadeChange) =>
    !!drawing?.owner.change((snapshot) => ({ ...snapshot, elements: before }), {
      ...of,
      made: false,
    })

  const undoEdit = async () => {
    if (!change || !drawing || !interview || !undo(change)) return
    const { text } = serializeScene(drawing.api.getSceneElements())
    const note = `(You undid the last drawing change; the drawing is unchanged:\n\n${text})`
    setChangeState({ ...change, status: "undone", note })
    setBusy(true)
    try {
      await pin(drawing, interview._id)
    } finally {
      setBusy(false)
    }
  }

  const keepSketch = async () => {
    if (!interview || !apiKey || !drawing || !asked) return
    setBusy(true)
    try {
      const { graph, picture } = await pin(drawing, interview._id)
      await picture
      if (!isMadeNow(drawing, interview, asked)) return
      const text = `Applied. The drawing is now:\n\n${graph}`
      await ask(interview._id, text, asked.id)
    } finally {
      setBusy(false)
    }
  }

  /** Undo it, or go on without it. */
  const undoSketch = async () => {
    if (!interview || !apiKey || !asked) return
    setBusy(true)
    try {
      if (change?.status === "made" && !undo(change)) return
      const text = "Undone — keep the drawing as it was."
      await ask(interview._id, text, asked.id)
    } finally {
      setBusy(false)
    }
  }

  // Highlight the elements a question cites, if the drawing still matches.
  useHighlight(
    drawing,
    interview?.status === "awaiting_answer" && !drawingChanged
      ? (currentQuestion?.elementIds ?? null)
      : null,
    scene?.idMap ?? null
  )

  /** Start an interview; `priorId` carries an earlier one's answers along. */
  const reframe = async (priorId?: Id<"interviews">) => {
    const excalidraw = drawing?.api
    if (!excalidraw || !apiKey) return
    setBusy(true)
    setStartError(null)
    try {
      const elements = excalidraw.getSceneElements()
      const serialized = serializeScene(elements)
      const sceneHash = await hashScene(serialized.text)
      const pngFileId = await exportPng(excalidraw, generateUploadUrl)
      const interviewId = await start({
        projectId,
        sceneHash,
        graph: serialized.text,
        pngFileId,
        model,
        language: navigator.language,
        priorInterviewId: priorId,
      })
      await ask(interviewId)
    } catch (err) {
      console.error(err)
      setStartError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // Synchronous guard: a held key or a double tap fires again before the
  // re-render that disables the controls, and the server rejects the second
  // answer ("not_awaiting").
  const inFlight = React.useRef(false)
  const answer = async (text: string) => {
    if (!interview || !apiKey || inFlight.current) return
    if (interview.status !== "awaiting_answer" && editing === null) return
    inFlight.current = true
    setBusy(true)
    try {
      if (editing !== null) {
        // Drop the old answer and what followed, pin to the canvas as it is
        // now, then answer the question again.
        await rewind({ id: interview._id, turnIndex: editing })
        if (drawing) await (await pin(drawing, interview._id)).picture
        setChanging(null)
        setChangeState(null)
        await ask(interview._id, text, changing!)
        return
      }
      // Whether the change was made travels with the answer, so the model's ids
      // match.
      await pinned.current
      const isHere = change && drawing?.owner.decided(change.of) !== undefined
      const made = asked && drawing && isMadeNow(drawing, interview, asked)
      const note =
        (isHere ? change.note : undefined) ??
        (typeof made === "boolean" ? (made ? MADE + ")" : NOT_MADE) : null)
      await ask(
        interview._id,
        note ? `${note}\n\nAnswer: ${text}` : text,
        openTurn
      )
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const retry = async () => {
    if (!interview || !apiKey) return
    setBusy(true)
    try {
      await ask(interview._id)
    } finally {
      // The answer before this may never have come back.
      inFlight.current = false
      setBusy(false)
    }
  }

  // ⌘/Ctrl+Enter (see chrome.tsx): open the panel; when idle with a drawing
  // and a key, start straight away.
  const latest = React.useRef({ interview, busy, apiKey, nodeCount })
  React.useEffect(() => {
    latest.current = { interview, busy, apiKey, nodeCount }
  })
  const startIfIdle = () => {
    const { interview, busy, apiKey, nodeCount } = latest.current
    if (isIdle(interview) && !busy && apiKey && nodeCount > 0) void reframe()
  }
  React.useEffect(() => {
    // Pressed while the panel was closed: the chrome opened it, and the
    // request is waiting for us — but only once the interview query is in.
    if (interview !== undefined && consumeGenerate()) startIfIdle()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interview === undefined])
  React.useEffect(() => {
    const onGenerate = () => {
      if (consumeGenerate()) startIfIdle()
    }
    window.addEventListener(GENERATE_EVENT, onGenerate)
    return () => window.removeEventListener(GENERATE_EVENT, onGenerate)
    // reframe is recreated every render; the ref carries the live state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (interview === undefined) return null

  const fresh = startsFresh(interview, nodeCount)
  const needsKey = !apiKey || interview?.lastError === "bad_key"
  const editingQuestion =
    editing !== null && interview
      ? (interview.turns[editing - 1] as Extract<Turn, { kind: "question" }>)
      : null
  const editingAnswer =
    editing !== null && interview
      ? (interview.turns[editing] as Extract<Turn, { role: "user" }>)
      : null
  const doneTurn = interview?.turns.find(
    (t): t is Extract<Turn, { kind: "done" }> =>
      t.role === "assistant" && t.kind === "done"
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
        {drawingChanged && !fresh && ignoredHash !== sceneHash && (
          <Notice tone="warn" className="enter">
            <p className="font-medium">
              The drawing changed since this interview started.
            </p>
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                onClick={() => reframe(interview._id)}
                disabled={busy}
              >
                Restart with the new drawing
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setIgnoredHash(sceneHash)}
              >
                Keep going
              </Button>
            </div>
          </Notice>
        )}

        {fresh && <EmptyState nodeCount={nodeCount} />}

        {interview && !fresh && (
          <Transcript
            turns={interview.turns}
            editing={editing}
            onEdit={
              interview.status === "thinking" || busy
                ? undefined
                : (i) => setChanging(turnId(interview.turns, i - 1) ?? null)
            }
          />
        )}

        {editingQuestion && editingAnswer && (
          <QuestionCard
            key={`edit-${editing}`}
            number={countQuestions(interview!.turns.slice(0, editing!))}
            question={editingQuestion}
            change={null}
            disabled={busy}
            onAnswer={answer}
            onEnough={() => finish({ id: interview!._id })}
            editing={{
              previous: stripNote(editingAnswer.answer),
              later:
                interview!.turns
                  .slice(editing!)
                  .filter((t) => t.role === "user").length - 1,
              onCancel: () => setChanging(null),
            }}
          />
        )}

        {interview?.status === "thinking" && (
          <Thinking key={interview.askedBy} onAskAgain={retry} />
        )}

        {sketchPending && (
          <Card className="enter space-y-3">
            <CardTitle icon={Image02Icon}>{sketchPending.text}</CardTitle>
            <p className="text-xs text-muted-foreground">
              {sketchPending.mode === "replace"
                ? "Redrawing the picture as editable shapes and clearing the earlier attempt."
                : "Redrawing the picture as editable shapes below the drawing."}
            </p>
            {(change
              ? change.status === "working"
              : isIn === undefined && !offered) && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner /> Reading the picture…
              </p>
            )}
            {change?.failed && (
              <p className="text-xs text-destructive">{change.failed}</p>
            )}
            <div className="flex gap-2">
              {change?.status === "made" || isIn ? (
                <>
                  <Button
                    size="sm"
                    onClick={keepSketch}
                    disabled={busy || !ready}
                  >
                    Keep it
                  </Button>
                  {change?.status === "made" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={undoSketch}
                      disabled={busy}
                    >
                      Undo
                    </Button>
                  )}
                </>
              ) : (
                <>
                  {undecided && (change ? change.failed : offered) && (
                    <Button
                      size="sm"
                      onClick={takeOver}
                      disabled={busy || !ready}
                    >
                      {change?.failed ? "Try again" : "Redraw now"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={undoSketch}
                    disabled={busy}
                  >
                    {isIn === false ? "Go on without it" : "Skip"}
                  </Button>
                </>
              )}
            </div>
          </Card>
        )}

        {interview?.status === "awaiting_answer" &&
          !sketchPending &&
          editing === null && (
            <QuestionCard
              key={openTurn}
              number={countQuestions(interview.turns)}
              question={currentQuestion}
              change={
                change || pendingChange
                  ? {
                      text:
                        change?.text ??
                        (pendingChange?.kind === "question"
                          ? pendingChange.change
                          : pendingChange?.text) ??
                        "Updated the drawing",
                      status:
                        change?.status === "undone"
                          ? "undone"
                          : change?.status === "made" || isIn
                            ? "made"
                            : isIn === false
                              ? "left-out"
                              : "working",
                      skipped: change?.skipped ?? [],
                      failed: change?.failed,
                      onUndo: change?.status === "made" ? undoEdit : undefined,
                      onTakeOver: offered && ready ? takeOver : undefined,
                    }
                  : null
              }
              disabled={busy}
              onAnswer={answer}
              onEnough={() => finish({ id: interview._id })}
            />
          )}

        {interview?.status === "error" && (
          <Notice tone="error" className="enter">
            <p>{ERROR_TEXT[interview.lastError ?? "network"]}</p>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={retry}
              disabled={busy}
            >
              Retry
            </Button>
          </Notice>
        )}

        {interview?.status === "done" && (
          <div className="enter space-y-5">
            {doneTurn && (
              <div className="space-y-1.5 rounded-2xl bg-forest p-4 text-forest-foreground">
                <p className="flex items-center gap-2 text-xs font-medium tracking-wide uppercase opacity-80">
                  <HugeiconsIcon
                    icon={SparklesIcon}
                    strokeWidth={2}
                    className="size-3.5"
                  />
                  What we settled on
                </p>
                <p className="text-sm leading-relaxed">{doneTurn.summary}</p>
              </div>
            )}
            {apiKey && (
              <BriefView
                interviewId={interview._id}
                apiKey={apiKey}
                fileName={projectName}
                below={
                  <PastPrompts
                    projectId={projectId}
                    currentInterviewId={interview._id}
                  />
                }
                actions={
                  <Button
                    size="sm"
                    variant="ghost"
                    title="A new interview that already knows your earlier answers"
                    onClick={() => reframe(interview._id)}
                    disabled={busy || nodeCount === 0}
                  >
                    {busy ? <Spinner /> : "Interview again"}
                  </Button>
                }
              />
            )}
          </div>
        )}
      </div>

      {needsKey && (
        <div className="enter px-5 py-4">
          <KeyForm
            rejected={interview?.lastError === "bad_key"}
            onSave={setApiKey}
          />
        </div>
      )}

      {fresh && !needsKey && (
        <div className="space-y-2 px-5 py-4">
          <div className="space-y-1.5 pb-1">
            <p className="font-mono text-[11px] tracking-wide text-muted-foreground uppercase">
              Model
            </p>
            <ModelSelect apiKey={apiKey!} value={model} onChange={setModel} />
          </div>
          <Button
            size="lg"
            className="w-full"
            onClick={() => reframe()}
            disabled={busy || nodeCount === 0}
          >
            {busy ? (
              <Spinner />
            ) : (
              <>
                <HugeiconsIcon
                  icon={SparklesIcon}
                  strokeWidth={2}
                  data-icon="inline-start"
                />
                Start the interview
              </>
            )}
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            {nodeCount === 0
              ? "Draw something first."
              : `Sends ${nodeCount} element${nodeCount === 1 ? "" : "s"} and a picture of the canvas.`}
          </p>
          {startError && (
            <p className="text-center text-xs text-destructive">{startError}</p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Earlier finished prompts for this drawing, collapsed under the current
 * one — so "Interview again" never loses anything.
 */
function PastPrompts({
  projectId,
  currentInterviewId,
}: {
  projectId: Id<"projects">
  currentInterviewId: Id<"interviews">
}) {
  const history = useQuery(api.briefs.historyForProject, { projectId })
  const [open, setOpen] = React.useState(false)
  const [shown, setShown] = React.useState<Id<"briefs"> | null>(null)
  const past = (history ?? []).filter(
    (h) => h.interviewId !== currentInterviewId
  )
  if (past.length === 0) return null
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="pressable flex w-full items-center justify-between rounded-xl bg-secondary px-4 py-2.5 text-left text-sm"
      >
        <span>
          Previous prompt{past.length === 1 ? "" : "s"}{" "}
          <span className="text-muted-foreground">({past.length})</span>
        </span>
        <span className="text-xs text-muted-foreground">
          {open ? "Hide" : "Show"}
        </span>
      </button>
      {open && (
        <ul className="enter-stagger space-y-2">
          {past.map((h) => {
            const expanded = shown === h.briefId
            const date = new Date(h.createdAt).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })
            return (
              <li key={h.briefId} className="rounded-xl bg-secondary p-3">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShown(expanded ? null : h.briefId)}
                    className="pressable min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-sm">{firstLine(h.text)}</p>
                    <p className="text-xs text-muted-foreground">
                      {date} · {h.model}
                    </p>
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await navigator.clipboard.writeText(h.text)
                    }}
                  >
                    Copy
                  </Button>
                </div>
                {expanded && (
                  <div className="enter mt-3 rounded-lg bg-background px-3 py-2">
                    <MarkdownView>{h.text}</MarkdownView>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function firstLine(text: string) {
  const line =
    text
      .split("\n")
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .find((l) => l && !/^goal$/i.test(l)) ?? "Prompt"
  return line
}

/* ---------- surfaces ---------- */

function Card({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "rounded-xl bg-secondary p-4 text-sm text-card-foreground",
        className
      )}
    >
      {children}
    </div>
  )
}

function CardTitle({
  icon,
  children,
}: {
  icon: typeof SparklesIcon
  children: React.ReactNode
}) {
  return (
    <p className="flex items-start gap-2 font-medium">
      <HugeiconsIcon
        icon={icon}
        strokeWidth={2}
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <span>{children}</span>
    </p>
  )
}

function Notice({
  tone,
  className,
  children,
}: {
  tone: "warn" | "error"
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "rounded-xl p-4 text-sm",
        tone === "warn" && "bg-peach/30",
        tone === "error" && "bg-destructive/10",
        className
      )}
    >
      {children}
    </div>
  )
}

function EmptyState({ nodeCount }: { nodeCount: number }) {
  const steps = [
    ["Draw", "Boxes, arrows, scribbles, a screenshot — whatever says it."],
    ["Answer", "Usually 6–10 questions, one at a time, about what you drew."],
    ["Paste", "A prompt your coding agent can build from, in your words."],
  ] as const
  return (
    <div className="enter flex h-full flex-col justify-center gap-6 py-6">
      <div className="space-y-1">
        <p className="text-lg font-semibold tracking-tight">
          {nodeCount === 0 ? "Start on the canvas" : "Ready when you are"}
        </p>
        <p className="text-sm text-muted-foreground">
          {nodeCount === 0
            ? "Reframe turns a drawing into a prompt for your coding agent by asking you about it."
            : `${nodeCount} element${nodeCount === 1 ? "" : "s"} on the canvas. A short interview first, then the prompt.`}
        </p>
      </div>
      <ol className="enter-stagger space-y-3">
        {steps.map(([title, body], i) => (
          <li key={title} className="flex gap-3">
            <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand font-mono text-[11px] font-medium text-brand-foreground">
              {i + 1}
            </span>
            <div>
              <p className="text-sm font-medium">{title}</p>
              <p className="text-xs text-muted-foreground">{body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** The model takes seconds. After this long its answer may never come. */
const TOO_LONG_MS = 60_000

function Thinking({ onAskAgain }: { onAskAgain: () => void }) {
  const [tooLong, setTooLong] = React.useState(false)
  React.useEffect(() => {
    const t = setTimeout(() => setTooLong(true), TOO_LONG_MS)
    return () => clearTimeout(t)
  }, [])
  return (
    <div className="enter space-y-2.5 rounded-xl border p-4" aria-live="polite">
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Looking at the drawing…
      </p>
      <div className="space-y-2">
        <div className="h-2.5 w-4/5 animate-pulse rounded bg-muted" />
        <div className="h-2.5 w-3/5 animate-pulse rounded bg-muted" />
      </div>
      {tooLong && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>This takes longer than usual.</span>
          <Button size="sm" variant="outline" onClick={onAskAgain}>
            Ask again
          </Button>
        </div>
      )}
    </div>
  )
}

function countQuestions(turns: Turn[]) {
  return turns.filter((t) => t.role === "assistant" && t.kind === "question")
    .length
}

const ERROR_TEXT: Record<NonNullable<Interview["lastError"]>, string> = {
  bad_key: "The API key was rejected.",
  billing:
    "The provider says this key has no remaining credit. Top up your account, then retry.",
  rate_limit: "The provider is rate-limiting this key. Try again in a moment.",
  invalid_output:
    "The model returned something unusable. Retry usually fixes it.",
  network: "Couldn't reach the model. Check your connection and retry.",
}

function lastQuestion(turns: Turn[]) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]
    if (t.role === "assistant" && t.kind === "question") return t
  }
  return null
}

function Transcript({
  turns,
  editing,
  onEdit,
}: {
  turns: Turn[]
  editing: number | null
  /** Re-answer the user turn at this index; absent while the model is busy. */
  onEdit?: (turnIndex: number) => void
}) {
  // Everything except the turn currently being acted on.
  const last = turns[turns.length - 1]
  const settled =
    last && last.role === "assistant" && last.kind !== "done"
      ? turns.slice(0, -1)
      : turns
  const [open, setOpen] = React.useState(false)
  const shown = open || editing !== null
  const answered = settled.filter((t) => t.role === "user").length
  if (answered === 0) return null
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="pressable flex w-full items-center justify-between rounded-md px-1 py-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <span>{answered} answered</span>
        <span>{open ? "Hide" : "Show"}</span>
      </button>
      {shown && (
        <ol className="enter space-y-3 rounded-xl bg-secondary p-3 text-sm">
          {settled.map((t, i) => (
            <li key={i} className={cn(editing === i && "opacity-50")}>
              {t.role === "user" ? (
                <p className="group flex items-start justify-between gap-2 text-foreground">
                  <span>{stripNote(t.answer)}</span>
                  {onEdit && editing === null && isQuestion(settled[i - 1]) && (
                    <button
                      type="button"
                      onClick={() => onEdit(i)}
                      className="pressable shrink-0 rounded px-1 text-xs text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"
                    >
                      Change
                    </button>
                  )}
                </p>
              ) : t.kind === "question" ? (
                <div className="space-y-0.5">
                  {t.change && (
                    <p className="text-xs text-muted-foreground">
                      ✎ {t.change}
                      {t.applied === false && " (undone)"}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">{t.text}</p>
                </div>
              ) : t.kind === "edit" || t.kind === "sketch" ? (
                <p className="text-xs text-muted-foreground">
                  ✎ {t.text}
                  {t.applied === false && " (undone)"}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** What follows a change without a question was not said by the author. */
const isQuestion = (turn: Turn | undefined) =>
  turn?.role === "assistant" && turn.kind === "question"

const neverChanges = () => () => {}

/** What the model is told of a change that it asked for. */
const MADE = "(Your drawing change was applied."
const NOT_MADE = "(Your drawing change was not made.)"

/** Answers carry a graph note for the model; the author only wrote the part after "Answer:". */
function stripNote(answer: string) {
  const i = answer.lastIndexOf("\n\nAnswer: ")
  if (i >= 0) return answer.slice(i + "\n\nAnswer: ".length)
  if (answer.startsWith("Applied.") || answer.startsWith("(Your drawing"))
    return "Applied the change."
  if (answer.startsWith("Undone")) return "Undid the change."
  return answer
}

type ShownChange = {
  text: string
  status: "working" | "made" | "undone" | "left-out"
  skipped: string[]
  failed?: string
  /** Only on the page that made it, which has what was there before. */
  onUndo?: () => void
  /** The page that was to make it, or to go on after it, may be gone. */
  onTakeOver?: () => void
}

function ChangeLine({
  change,
  disabled,
}: {
  change: ShownChange
  disabled: boolean
}) {
  return (
    <div className="rounded-xl bg-lavender px-3 py-2.5 text-xs text-foreground">
      <div className="flex items-center gap-2.5">
        <HugeiconsIcon
          icon={PencilEdit02Icon}
          strokeWidth={2}
          className="size-4 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {change.status === "left-out"
              ? "Not in the drawing"
              : change.status === "working"
                ? change.onTakeOver
                  ? "Not in the drawing yet"
                  : "Updating the drawing…"
                : "Drawing updated"}
          </p>
          <p className="opacity-80">{change.text}</p>
        </div>
        {change.status === "working" && !change.onTakeOver && (
          <Spinner className="size-3.5" />
        )}
        {change.onTakeOver && (
          <button
            type="button"
            onClick={change.onTakeOver}
            disabled={disabled}
            className="pressable shrink-0 rounded-full bg-card px-3 py-1.5 font-medium shadow-xs"
          >
            {change.status === "working" ? "Do it here" : "Go on"}
          </button>
        )}
        {change.onUndo && (
          <button
            type="button"
            onClick={change.onUndo}
            disabled={disabled}
            className="pressable inline-flex shrink-0 items-center gap-1 rounded-full bg-card px-3 py-1.5 font-medium shadow-xs"
          >
            <HugeiconsIcon
              icon={ArrowTurnBackwardIcon}
              strokeWidth={2}
              className="size-3"
            />
            Undo
          </button>
        )}
        {change.status === "undone" && (
          <span className="shrink-0 opacity-70">Undone</span>
        )}
      </div>
      {change.failed && (
        <p className="mt-1.5 text-destructive">{change.failed}</p>
      )}
      {change.skipped.length > 0 && (
        <p className="mt-1.5 text-destructive">
          Skipped: {change.skipped.join("; ")}
        </p>
      )}
    </div>
  )
}

function QuestionCard({
  number,
  question,
  change,
  disabled,
  onAnswer,
  onEnough,
  editing,
}: {
  number: number
  question: Extract<Turn, { kind: "question" }> | null
  /** A drawing change that came with this question. */
  change: ShownChange | null
  disabled: boolean
  onAnswer: (text: string) => void
  onEnough: () => void
  /** Re-answering an earlier question: the old answer, how many later ones go. */
  editing?: { previous: string; later: number; onCancel: () => void }
}) {
  // Keyed on the turn by the parent, so a new question starts blank.
  const [other, setOther] = React.useState(editing?.previous ?? "")
  const [writing, setWriting] = React.useState(false)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const options = React.useMemo(() => question?.options ?? [], [question])

  // 1–5 answer with the keyboard; no animation on keyboard-driven actions.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (disabled || writing || e.repeat) return
      const target = e.target as HTMLElement | null
      if (target?.closest("input, textarea, [contenteditable]")) return
      const n = Number(e.key)
      if (n >= 1 && n <= options.length && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        onAnswer(options[n - 1])
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [disabled, writing, options, onAnswer])

  React.useEffect(() => {
    if (writing) textareaRef.current?.focus()
  }, [writing])

  // The interviewer may change the drawing before it asks anything.
  if (!question)
    return change && <ChangeLine change={change} disabled={disabled} />
  return (
    <div className="enter space-y-4">
      {change && <ChangeLine change={change} disabled={disabled} />}

      {editing && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-peach/30 px-3 py-2.5 text-xs">
          <span>
            Changing your answer
            {editing.later > 0 &&
              ` — the ${editing.later} after it will be asked again`}
            .
          </span>
          <button
            type="button"
            onClick={editing.onCancel}
            className="pressable shrink-0 font-medium hover:underline"
          >
            Cancel
          </button>
        </div>
      )}

      <div className="space-y-1">
        <p className="font-mono text-[11px] tracking-wide text-muted-foreground uppercase">
          Question {number}
        </p>
        <p
          className="text-[15px] leading-snug font-medium"
          title={question.reason}
        >
          {question.text}
        </p>
      </div>

      <ol className="enter-stagger space-y-1.5">
        {options.map((opt, i) => (
          <li key={opt}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAnswer(opt)}
              className="option-row pressable group flex w-full items-start gap-3 rounded-xl border border-transparent bg-secondary px-3 py-2.5 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
            >
              <kbd className="option-key mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary font-mono text-[10px] text-muted-foreground group-hover:bg-brand group-hover:text-brand-foreground">
                {i + 1}
              </kbd>
              <span className="leading-snug">{opt}</span>
            </button>
          </li>
        ))}
      </ol>

      {writing ? (
        <form
          className="enter space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (other.trim()) onAnswer(other.trim())
          }}
        >
          <Textarea
            ref={textareaRef}
            placeholder="Say it in your own words. Enter to send, Shift+Enter for a new line."
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && other.trim()) {
                e.preventDefault()
                onAnswer(other.trim())
              }
            }}
            disabled={disabled}
            rows={3}
          />
          <div className="flex items-center justify-between">
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setWriting(false)}
                className="pressable text-xs text-muted-foreground hover:text-foreground"
              >
                Back to the options
              </button>
              <button
                type="button"
                onClick={onEnough}
                disabled={disabled}
                className="pressable text-xs text-muted-foreground hover:text-foreground"
              >
                Enough — write the prompt
              </button>
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={disabled || !other.trim()}
            >
              <HugeiconsIcon
                icon={Sent02Icon}
                strokeWidth={2}
                data-icon="inline-start"
              />
              Send
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setWriting(true)}
            disabled={disabled}
            className="pressable rounded-md px-1 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            Something else…
          </button>
          {number < ENOUGH_AFTER && (
            <button
              type="button"
              onClick={onEnough}
              disabled={disabled}
              className="pressable rounded-md px-1 py-1 text-xs text-muted-foreground hover:text-foreground"
            >
              Enough — write the prompt
            </button>
          )}
        </div>
      )}

      {number >= ENOUGH_AFTER && !editing && (
        <Button
          variant="outline"
          className="enter w-full"
          onClick={onEnough}
          disabled={disabled}
        >
          <HugeiconsIcon
            icon={SparklesIcon}
            strokeWidth={2}
            data-icon="inline-start"
          />
          That&apos;s enough — write the prompt
        </Button>
      )}
    </div>
  )
}

/** From this question on, stopping is offered as a real button. */
const ENOUGH_AFTER = 5

/** True when every element's box is already inside the visible canvas. */
function inView(
  excalidraw: ExcalidrawImperativeAPI,
  elements: readonly ExcalidrawElement[]
) {
  const { scrollX, scrollY, zoom, width, height } = excalidraw.getAppState()
  // Excalidraw measures its own UI (toolbar, docked panel) for us.
  const m = excalidraw.getViewportOffsets({ padding: 0 })
  const o = { top: 0, right: 0, bottom: 0, left: 0, ...m }
  const z = zoom.value
  return elements.every((el) => {
    const x = (el.x + scrollX) * z
    const y = (el.y + scrollY) * z
    return (
      x >= o.left &&
      y >= o.top &&
      x + el.width * z <= width - o.right &&
      y + el.height * z <= height - o.bottom
    )
  })
}

/** Light-theme PNG capped at 1568 px on the long edge, uploaded to Convex storage. */
export async function exportPng(
  excalidraw: ExcalidrawImperativeAPI,
  generateUploadUrl: () => Promise<string>
): Promise<Id<"_storage"> | undefined> {
  const elements = excalidraw.getSceneElements()
  if (elements.length === 0) return undefined
  // Loaded on demand so Excalidraw stays out of the main bundle.
  const { exportToBlob } = await import("@excalidraw/excalidraw")
  const blob = await exportToBlob({
    elements,
    files: excalidraw.getFiles(),
    appState: {
      ...excalidraw.getAppState(),
      exportBackground: true,
      exportWithDarkMode: false,
      viewBackgroundColor: "#ffffff",
      theme: "light",
    },
    mimeType: "image/png",
    maxWidthOrHeight: 1568,
    exportPadding: 32,
  })
  const res = await fetch(await generateUploadUrl(), {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: blob,
  })
  if (!res.ok) throw new Error(`PNG upload failed: ${res.status}`)
  const { storageId } = (await res.json()) as { storageId: Id<"_storage"> }
  return storageId
}

/**
 * Select + scroll to the cited elements whenever the question changes, and
 * clear the selection when there is nothing to show. Short ids map back to
 * Excalidraw ids through the serializer's idMap.
 */
function useHighlight(
  drawing: Drawing | null,
  elementIds: string[] | null,
  idMap: Record<string, string> | null
) {
  const key = elementIds?.join(",") ?? ""
  React.useEffect(() => {
    const api = drawing?.api
    if (!api || !idMap) return
    const ids = (key ? key.split(",") : [])
      .map((short) => idMap[short])
      .filter((id): id is string => !!id)
    const container = document.querySelector<HTMLElement>(".excalidraw")
    const canvas: HighlightCanvas = {
      select: async (ids) => {
        const { CaptureUpdateAction } = await import("@excalidraw/excalidraw")
        api.updateScene({
          appState: {
            selectedElementIds: Object.fromEntries(ids.map((id) => [id, true])),
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        })
      },
      hideIsland: (hidden) =>
        container?.toggleAttribute("data-highlighting", hidden),
    }
    void pointAt(canvas, ids)
    // The author touching the canvas itself (not the panel or a menu) takes over.
    const release = (e: Event) => {
      if (e.target instanceof HTMLCanvasElement) canvas.hideIsland(false)
    }
    container?.addEventListener("pointerdown", release)

    const elements = api.getSceneElements().filter((el) => ids.includes(el.id))
    if (elements.length > 0 && !inView(api, elements)) {
      void api.setViewport({
        target: elements,
        fit: "scale-down",
        animation: true,
        offsets: { ui: true },
      })
    }
    return () => {
      container?.removeEventListener("pointerdown", release)
      if (ids.length > 0) void pointAt(canvas, [])
    }
    // idMap changes with every autosave; only the question should retrigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, drawing])
}
