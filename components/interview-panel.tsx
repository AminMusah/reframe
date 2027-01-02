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
import type { DrawingOwner } from "@/hooks/use-autosave"
import { applyEdit } from "@/lib/edits/apply"
import { describeProblems } from "@/lib/edits/layout"
import { applySketch, placeSketch } from "@/lib/edits/sketch-apply"
import {
  askedHere,
  askingFor,
  GO_ON_MS,
  makeChange,
  OTHERS_WAIT_MS,
  untilCurrent,
} from "@/lib/interviewer-change"
import { useApiKey, useModel } from "@/lib/llm-settings"
import { pointAt, type Canvas as HighlightCanvas } from "@/lib/highlight"
import {
  consumeGenerate,
  GENERATE_EVENT,
  isIdle,
  startsFresh,
} from "@/lib/panel"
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

export function InterviewPanel({
  projectId,
  projectName,
  scene,
  sceneHash,
  savedHash,
  drawing,
  replaced,
}: {
  projectId: Id<"projects">
  projectName: string
  scene: SerializedScene | null
  /** Hash of what is on the canvas now; differs from the interview's once the drawing changes. */
  sceneHash: string | null
  /** The same of the version that the server has, which may be on its way here. */
  savedHash: string | null
  drawing: React.RefObject<Drawing | null>
  /** How often another version took the place of the one on the canvas. */
  replaced: number
}) {
  const interview = useQuery(api.interviews.latestForProject, { projectId })
  const [apiKey, setApiKey] = useApiKey()
  const [model, setModel] = useModel()
  const start = useMutation(api.interviews.start)
  const finish = useMutation(api.interviews.finish)
  const rebase = useMutation(api.interviews.rebase)
  const changeDrawing = useMutation(api.interviews.changeDrawing)
  const setPicture = useMutation(api.interviews.setPicture)
  const rewind = useMutation(api.interviews.rewind)
  const generateUploadUrl = useMutation(api.projects.generateUploadUrl)
  const step = useAction(api.interviewActions.step)
  const sketchFromReference = useAction(api.sketchActions.fromReference)
  const [busy, setBusy] = React.useState(false)
  const [trouble, setTrouble] = React.useState<string | null>(null)
  // "Keep going" silences the banner for one particular drawing state.
  const [ignoredHash, setIgnoredHash] = React.useState<string | null>(null)
  // Index of a user turn being re-answered; the interview rewinds when sent.
  const [editing, setEditing] = React.useState<number | null>(null)

  const currentQuestion = interview ? lastQuestion(interview.turns) : null
  const turnCount = interview?.turns.length ?? 0
  const lastTurn = interview?.turns[turnCount - 1]
  // A drawing change riding on the latest assistant turn: ops attached to a
  // question, a standalone edit, or a sketch. Edits are applied on arrival
  // (Undo stays available); a sketch replaces things, so it waits for Keep it.
  const pendingChange =
    interview?.status === "awaiting_answer" &&
    lastTurn?.role === "assistant" &&
    (lastTurn.kind === "edit" ||
      lastTurn.kind === "sketch" ||
      (lastTurn.kind === "question" && (lastTurn.ops?.length ?? 0) > 0))
      ? lastTurn
      : null
  const changeKey = pendingChange ? turnCount : null
  const sketchPending = pendingChange?.kind === "sketch" ? pendingChange : null
  const nodeCount = scene?.graph.nodes.length ?? 0

  // What this page knows of a change that it makes or made. Whether it is in
  // the drawing the interview says (`applied`), on every page the same.
  const [changeState, setChangeState] = React.useState<{
    key: number
    kind: "edit" | "sketch"
    text: string
    status: "working" | "failed" | "made" | "undone"
    failed?: string
    /** As it was before, and how often another version had taken its place. */
    before?: { elements: readonly ExcalidrawElement[]; replaced: number }
    skipped: string[]
    /** Told to the model with the next answer, so its ids stay right. */
    note?: string
  } | null>(null)
  // Once another version is on the canvas, what was done here is not undone in
  // that one. A standalone edit is shown until the question after it has one.
  const change =
    changeState &&
    (!changeState.before || changeState.before.replaced === replaced) &&
    (changeKey === null
      ? changeState.kind === "edit" && changeState.key + 2 === turnCount
      : changeState.key === changeKey)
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

  // Read by what goes on over many renders, and after the panel is closed.
  const latest = React.useRef({ interview, busy, apiKey, nodeCount, replaced })
  React.useEffect(() => {
    latest.current = { interview, busy, apiKey, nodeCount, replaced }
  })
  const here = React.useRef(false)
  React.useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])

  /** Goes on with the interview. Another page may have done so just before. */
  const ask = async (id: Id<"interviews">, turns: number, text?: string) => {
    askingFor(id, turns + (text === undefined ? 1 : 2))
    try {
      await step({ interviewId: id, apiKey: apiKey!, answer: text })
    } catch (err) {
      // The answer already landed; the doc tells the truth.
      if (!isConvexCode(err, "not_awaiting")) throw err
    }
  }

  /** The canvas, once it is saved and is the version that the server has. */
  const currentDrawing = async () => {
    const { api, owner } = drawing.current ?? {}
    if (!api || !owner) return null
    if (await untilCurrent(owner)) return api
    setTrouble("This drawing is not saved yet. Try again in a moment.")
    return null
  }

  /** Pin the interview to whatever is on the canvas now: hash, graph, PNG. */
  const rebaseToCanvas = async (excalidraw: ExcalidrawImperativeAPI) => {
    const { text } = serializeScene(excalidraw.getSceneElements())
    const sceneHash = await hashScene(text)
    const pngFileId = await exportPng(excalidraw, generateUploadUrl)
    await rebase({ id: interview!._id, sceneHash, graph: text, pngFileId })
    return text
  }

  /** Makes a change, or undoes it, unless another page does (lib/interviewer-change.ts). */
  const changeTo = async (
    key: number,
    made: boolean,
    make: (elements: ExcalidrawElement[]) => readonly ExcalidrawElement[],
    isOver: () => boolean,
    onTrouble?: () => void
  ) => {
    const { api, owner } = drawing.current ?? {}
    if (!api || !owner || !interview) return false
    const { _id: id } = interview
    let pinned = ""
    const taken = await makeChange({
      owner,
      make: (snapshot) => ({
        ...snapshot,
        elements: make(snapshot.elements.filter((el) => !el.isDeleted)),
      }),
      commit: ({ file, from, scene, sceneHash }) =>
        changeDrawing({
          id,
          turnIndex: key - 1,
          made,
          from: from as Id<"_storage"> | null,
          storageId: file as Id<"_storage">,
          sceneHash: (pinned = sceneHash),
          graph: scene.text,
        }),
      isOver,
      onTrouble: (err) => {
        console.warn("could not change the drawing, trying again", err)
        onTrouble?.()
      },
    })
    if (!taken) return false
    // The model can do with the graph alone.
    const picture = exportPng(api, generateUploadUrl)
      .then((pngFileId) =>
        pngFileId ? setPicture({ id, sceneHash: pinned, pngFileId }) : null
      )
      .catch((err) => console.warn("no picture of the changed drawing", err))
    return { api, picture }
  }

  /** Is this still the change that waits to be made? */
  const waiting = (id: Id<"interviews">, key: number) => {
    const now = latest.current.interview
    const turn = now?.turns[key - 1]
    return (
      here.current &&
      now?._id === id &&
      now.status === "awaiting_answer" &&
      now.turns.length === key &&
      !(turn && "applied" in turn && turn.applied)
    )
  }

  const show = (api: ExcalidrawImperativeAPI, ids: string[], all = false) => {
    api.updateScene({
      appState: {
        selectedElementIds: Object.fromEntries(ids.map((id) => [id, true])),
      },
    })
    const changed = api.getSceneElements().filter((el) => ids.includes(el.id))
    if (all || (changed.length > 0 && !inView(api, changed)))
      void api.setViewport({
        target: all ? api.getSceneElements() : changed,
        fit: "scale-down",
        animation: true,
        offsets: { ui: true },
      })
  }

  const makeEdit = async (
    { _id: id }: Interview,
    turn: Extract<Turn, { kind: "edit" | "question" }>,
    key: number
  ) => {
    const { convertToExcalidrawElements } =
      await import("@excalidraw/excalidraw")
    const text =
      turn.kind === "question"
        ? (turn.change ?? "Updated the drawing")
        : turn.text
    const base = { key, kind: "edit" as const, skipped: [] as string[] }
    let before: readonly ExcalidrawElement[] = []
    let result: ReturnType<typeof applyEdit> | null = null
    const taken = await changeTo(
      key,
      true,
      (elements) => {
        before = elements
        const { idMap, boxes } = serializeScene(elements)
        result = applyEdit({
          elements,
          ops: turn.ops ?? [],
          idMap,
          boxes,
          convert: convertToExcalidrawElements,
        })
        return result.elements
      },
      () => !waiting(id, key),
      () =>
        setChangeState({
          ...base,
          text,
          status: "failed",
          failed: "It can’t be saved right now. Trying again…",
        })
    )
    if (!taken || !result) return setChangeState(null)
    const { changedIds, skipped, relaid } = result as ReturnType<
      typeof applyEdit
    >
    show(taken.api, changedIds, relaid)
    // What the tidy pass could not fix, so the model can move things itself.
    const live = taken.api.getSceneElements()
    const { text: graph, idMap } = serializeScene(live)
    const untidy = describeProblems(live, idMap)
    const note = `${MADE} The drawing is now:\n\n${graph})${
      untidy.length
        ? `\n\n(Still overlapping after tidying — fix with "move" ops if it matters: ${untidy.join("; ")})`
        : ""
    }`
    setChangeState({
      ...base,
      text: relaid ? `${text} — and tidied the whole drawing` : text,
      status: "made",
      before: { elements: before, replaced: latest.current.replaced },
      skipped,
      note: turn.kind === "question" ? note : undefined,
    })
    if (turn.kind === "question") return note
    // A standalone edit has no question to answer; hand the model the new
    // graph so it continues. The Undo link stays until the next answer.
    await taken.picture
    if (apiKey) await ask(id, key, note)
  }

  const makeSketch = async (
    { _id: id, model }: Interview,
    turn: Extract<Turn, { kind: "sketch" }>,
    key: number
  ) => {
    const base = { key, kind: "sketch" as const, text: turn.text, skipped: [] }
    setChangeState({ ...base, status: "working" })
    try {
      const excalidraw = drawing.current?.api
      if (!excalidraw || !apiKey) throw new Error("Nothing to draw with")
      const { convertToExcalidrawElements } =
        await import("@excalidraw/excalidraw")
      // With a picture on the canvas: photograph it and ask the vision model
      // for shapes on a grid (the PNG upload is transient; the action deletes
      // it). Without one, the instruction alone is the brief — a drawing from
      // a description.
      const hasPicture = excalidraw
        .getSceneElements()
        .some((el) => el.type === "image")
      const pngFileId = hasPicture
        ? await exportPng(excalidraw, generateUploadUrl)
        : undefined
      const result = await sketchFromReference({
        pngFileId,
        apiKey,
        model,
        instruction: turn.instruction || undefined,
      })
      if ("error" in result) throw new Error(result.message)
      const { sketch } = result
      if (sketch.nodes.length === 0)
        throw new Error("No diagram was found in the picture")
      let before: readonly ExcalidrawElement[] = []
      let ids: string[] = []
      const taken = await changeTo(
        key,
        true,
        (elements) => {
          before = elements
          const built = applySketch(
            sketch,
            placeSketch(elements, turn.mode),
            convertToExcalidrawElements
          )
          ids = built.ids
          const stays = (el: ExcalidrawElement) =>
            turn.mode === "add" ||
            ["image", "frame", "magicframe"].includes(el.type)
          return [
            ...elements.map((el) =>
              stays(el)
                ? el
                : { ...el, isDeleted: true, version: el.version + 1 }
            ),
            ...built.elements,
          ]
        },
        () => !waiting(id, key)
      )
      if (!taken) return setChangeState(null)
      show(taken.api, ids)
      // It replaces things: the author confirms before the interview moves on.
      setChangeState({
        ...base,
        status: "made",
        before: { elements: before, replaced: latest.current.replaced },
      })
    } catch (err) {
      setChangeState({
        ...base,
        status: "failed",
        failed: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // Gives what to tell the model, for an answer that comes before it is done.
  const making = React.useRef<Promise<string | void> | null>(null)
  const makePending = () => {
    if (!interview || !pendingChange || changeKey === null || making.current)
      return
    making.current = (
      pendingChange.kind === "sketch"
        ? makeSketch(interview, pendingChange, changeKey)
        : makeEdit(interview, pendingChange, changeKey)
    ).finally(() => void (making.current = null))
  }
  const makePendingRef = React.useRef(makePending)
  React.useEffect(() => {
    makePendingRef.current = makePending
  })
  // A change arrives: make it. A sketch takes a model call that costs money and
  // it replaces things, so only the page that asked starts one by itself; any
  // other offers to.
  const interviewId = interview?._id
  const first =
    !!interviewId && changeKey !== null && askedHere(interviewId, changeKey)
  const toMake =
    !!pendingChange &&
    pendingChange.applied === undefined &&
    (first || !sketchPending)
  React.useEffect(() => {
    if (!toMake || changeKey === null) return
    const t = setTimeout(
      () => makePendingRef.current(),
      first ? 0 : OTHERS_WAIT_MS
    )
    return () => clearTimeout(t)
  }, [interviewId, changeKey, toMake, first])

  // Nobody has to answer a standalone edit: whoever made it goes on. Should
  // that page be gone, another one does.
  const stuck =
    pendingChange?.kind === "edit" && !!pendingChange.applied && !change
  const goOn = () => {
    if (interview && apiKey && changeKey !== null)
      void ask(interview._id, changeKey, MADE + ")")
  }
  const goOnRef = React.useRef(goOn)
  React.useEffect(() => {
    goOnRef.current = goOn
  })
  React.useEffect(() => {
    if (!stuck) return
    const t = setTimeout(() => goOnRef.current(), GO_ON_MS)
    return () => clearTimeout(t)
  }, [stuck])

  /** Put back what was there before the change. False when that did not work. */
  const undo = async (made: NonNullable<typeof change>) => {
    const { before, key } = made
    if (!before) return false
    const end = Date.now() + 15_000
    const taken = await changeTo(
      key,
      false,
      () => before.elements,
      // Another version has come: what was before is not that one's.
      () => Date.now() > end || latest.current.replaced !== before.replaced
    )
    if (!taken) setTrouble("That could not be undone. Try again in a moment.")
    return taken
  }

  const undoEdit = async () => {
    if (!change) return
    setBusy(true)
    setTrouble(null)
    try {
      const taken = await undo(change)
      if (!taken) return
      const { text } = serializeScene(taken.api.getSceneElements())
      const note = `(You undid the last drawing change; the drawing is unchanged:\n\n${text})`
      setChangeState({ ...change, status: "undone", note })
    } finally {
      setBusy(false)
    }
  }

  const keepSketch = async () => {
    if (!interview || !apiKey || changeKey === null) return
    setBusy(true)
    setTrouble(null)
    try {
      const excalidraw = await currentDrawing()
      if (!excalidraw) return
      const graph = await rebaseToCanvas(excalidraw)
      const text = `Applied. The drawing is now:\n\n${graph}`
      await ask(interview._id, changeKey, text)
    } finally {
      setBusy(false)
    }
  }

  const undoSketch = async () => {
    if (!interview || !apiKey || changeKey === null) return
    setBusy(true)
    setTrouble(null)
    try {
      if (change?.status === "made" && !(await undo(change))) return
      await ask(
        interview._id,
        changeKey,
        "Undone — keep the drawing as it was."
      )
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
    if (!apiKey) return
    setBusy(true)
    setTrouble(null)
    try {
      const excalidraw = await currentDrawing()
      if (!excalidraw) return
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
      await ask(interviewId, 0)
    } catch (err) {
      console.error(err)
      setTrouble(err instanceof Error ? err.message : String(err))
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
        const excalidraw = await currentDrawing()
        if (!excalidraw) return
        await rewind({ id: interview._id, turnIndex: editing })
        await rebaseToCanvas(excalidraw)
        setEditing(null)
        setChangeState(null)
        await ask(interview._id, editing, text)
        return
      }
      // Whether the change was made travels with the answer, so the model's ids
      // match. One that is being made now gets a moment to arrive.
      const soon = await Promise.race([
        making.current,
        new Promise<void>((r) => setTimeout(r, 3000)),
      ])
      const last = latest.current.interview?.turns[turnCount - 1]
      const note =
        soon ||
        change?.note ||
        (pendingChange && last && "applied" in last && last.applied
          ? MADE + ")"
          : pendingChange && NOT_MADE)
      await ask(
        interview._id,
        turnCount,
        note ? `${note}\n\nAnswer: ${text}` : text
      )
      setChangeState(null)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const retry = async () => {
    if (!interview || !apiKey) return
    setBusy(true)
    try {
      await ask(interview._id, turnCount)
    } finally {
      setBusy(false)
    }
  }

  // ⌘/Ctrl+Enter (see chrome.tsx): open the panel; when idle with a drawing
  // and a key, start straight away.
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

  const idle = isIdle(interview)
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

        {trouble && !fresh && (
          <Notice tone="error" className="enter">
            <p role="alert">{trouble}</p>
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
                : (i) => setEditing(i)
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
              onCancel: () => setEditing(null),
            }}
          />
        )}

        {interview?.status === "thinking" && <Thinking />}

        {sketchPending && (
          <Card className="enter space-y-3">
            <CardTitle icon={Image02Icon}>{sketchPending.text}</CardTitle>
            <p className="text-xs text-muted-foreground">
              {sketchPending.mode === "replace"
                ? "Redrawing the picture as editable shapes and clearing the earlier attempt."
                : "Redrawing the picture as editable shapes below the drawing."}
            </p>
            {change?.status === "working" && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner /> Reading the picture…
              </p>
            )}
            {change?.failed && (
              <p className="text-xs text-destructive">{change.failed}</p>
            )}
            <div className="flex gap-2">
              {sketchPending.applied ? (
                <>
                  <Button size="sm" onClick={keepSketch} disabled={busy}>
                    Keep it
                  </Button>
                  {change?.before && (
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
              ) : change?.status === "working" ? null : (
                <>
                  <Button size="sm" onClick={makePending} disabled={busy}>
                    {change?.failed ? "Try again" : "Redraw now"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={undoSketch}
                    disabled={busy}
                  >
                    Skip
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
              key={interview.turns.length}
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
                          : change?.status === "made" || pendingChange?.applied
                            ? "made"
                            : pendingChange?.applied === false
                              ? "left-out"
                              : "working",
                      skipped: change?.skipped ?? [],
                      failed: change?.failed,
                      onUndo: change?.status === "made" ? undoEdit : undefined,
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

      {idle && needsKey && (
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
          {trouble && (
            <p className="text-center text-xs text-destructive">{trouble}</p>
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

function Thinking() {
  return (
    <div className="enter space-y-2.5 rounded-xl border p-4" aria-live="polite">
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Looking at the drawing…
      </p>
      <div className="space-y-2">
        <div className="h-2.5 w-4/5 animate-pulse rounded bg-muted" />
        <div className="h-2.5 w-3/5 animate-pulse rounded bg-muted" />
      </div>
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
                  {onEdit && editing === null && (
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
  change: {
    text: string
    status: "working" | "made" | "undone" | "left-out"
    skipped: string[]
    failed?: string
    /** Only on the page that made it, which has what was there before. */
    onUndo?: () => void
  } | null
  disabled: boolean
  onAnswer: (text: string) => void
  onEnough: () => void
  /** Re-answering an earlier question: the old answer, how many later ones go. */
  editing?: { previous: string; later: number; onCancel: () => void }
}) {
  // Keyed on the turn count by the parent, so a new question starts blank.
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

  if (!question) return null
  return (
    <div className="enter space-y-4">
      {change && (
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
                    ? "Updating the drawing…"
                    : "Drawing updated"}
              </p>
              <p className="opacity-80">{change.text}</p>
            </div>
            {change.status === "working" && <Spinner className="size-3.5" />}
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
      )}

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
  drawing: React.RefObject<Drawing | null>,
  elementIds: string[] | null,
  idMap: Record<string, string> | null
) {
  const key = elementIds?.join(",") ?? ""
  React.useEffect(() => {
    const api = drawing.current?.api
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
