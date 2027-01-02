# Reframe — Design

_Agreed 2026-09-12. Reframe turns a freeform diagram into a coding-agent prompt by interviewing the author about what they drew._

## Product loop

1. User draws in Excalidraw. That is the only input — no intent field, no diagram-type picker. (The live map, below, is a second and separate one: it reads code, and never mixes with drawings.)
2. User clicks **Reframe**. The client exports a PNG and a compacted scene graph; both go to the model.
3. The model **interviews** the user one question at a time. Each question has options plus a free-text "something else" escape hatch. The model decides when it has enough; the user can also end it at any point with a quiet **"Enough — write the brief"** link under the options (no model round-trip). There is no hard cap on turns.
4. A separate call writes a **brief** (streamed) in a fixed structure, ready to paste into Claude Code or Cursor.

Reframe is domain-agnostic: UI sketches, architecture diagrams, flows, data models — anything that describes software to be built. The output shape is the same for all; only what the interviewer asks differs.

## Stack

| Concern   | Choice                                                                                                                                                                                                                                                                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework | Next.js 16 (App Router), React 19, Tailwind 4, shadcn — static export (`output: "export"`), no route handlers or server actions. Single page; the project id is `?p=<id>` (dynamic segments are unsupported under export). Route groups: `app/(app)` holds the workspace and its layout mounts the Convex/auth `Providers` (which wait for a session before rendering); `app/(site)` holds plain pages such as `/privacy`, which render without any of that.                                                                                                                          |
| Canvas    | `@excalidraw/excalidraw` (pinned `0.18.0-afa3a65`, the `next` tag; `latest` is 0.18.1)                                                                                                                                                                                                                                                              |
| Backend   | Convex — DB, file storage, `"use node"` actions (**Node 22** required by AI SDK 7; set in `convex.json`)                                                                                                                                                                                                                                            |
| Auth      | Better Auth via `@convex-dev/better-auth`, handler served from Convex HTTP actions (`convex/http.ts`), **anonymous plugin** for auto sign-in, GitHub + Google as upgrade. Follow the component's **React (Vite SPA)** guide, not the Next.js one: `registerRoutes(http, createAuth, { cors: true })`, `crossDomain` plugin both sides, client `baseURL` = Convex `.site` URL, OAuth callbacks on `*.convex.site`. **Anonymous → OAuth linking is done by the app** (`users.prepareLink` / `completeLink`, table `pendingLinks`): the plugin's own `onLinkAccount` needs the anonymous session cookie at the OAuth callback — a cross-site navigation to the Convex origin, where the browser has no such cookie (the session lives in localStorage via the crossDomain plugin) — so Better Auth created a fresh user and the visitor's drawings stayed with the orphaned anonymous user (seen on prod, 2026-09-15). Now the anonymous user mints a 15-minute token before the redirect, the browser keeps it, and `Providers` redeems it as the new user before rendering, retrying while the Convex connection still carries the anonymous identity. Navigation home is `useGoHome` (open the most recent drawing directly): on the static export `router.replace("/")` from `/?p=…` did not take and left a blank page. |
| LLM       | Vercel AI SDK v7. Providers: Anthropic (`sk-ant-`), OpenAI (`sk-`), OpenRouter (`sk-or-`), Google (`AIza`/`AQ.`) — inferred from the key prefix. Dropdown per provider (`lib/llm/models.ts`): Sonnet 5 / Opus 5 / Haiku 4.5; GPT-5.6 Terra / Sol / Luna; Gemini 3.8 Flash / 3.1 Pro / 3.5 Flash Lite; via OpenRouter Sonnet 5 / Gemini 3.8 Flash / Terra / Haiku 4.5. Every listed model must take images. Choice remembered in `localStorage`, pinned to `interviews.model` at Reframe; a model from the wrong provider for the key falls back to that provider's default (`lib/llm/provider.ts`). The model-facing turn schema is one flat object validated into the `question|edit|done` union afterwards, because providers disagree about top-level unions/oneOf. **Groq was tried and dropped** (2026-09-12): its catalogue has no vision models, and a text-only interviewer scored 2/4 must-ask where Sonnet scores 4/4; re-add only when it hosts a vision model. Listing rule: a model earns a dropdown slot by passing the eval (≥ 13/16 must-ask over 3 reps, no fixture over its turn limit); only Sonnet 5 has numbers so far.                                                  |
| Keys      | BYOK. Key lives in `localStorage`, sent per request to the Convex action, **never persisted**.                                                                                                                                                                                                                                                      |
| Streaming | Reactive doc updates: the brief action buffers tokens and flushes `briefs.text` via mutation every ~250 ms; the client `useQuery`s the doc. (Not `persistent-text-streaming`: it streams from an `httpAction`, which runs in Convex's V8 runtime where AI SDK 7 — Node ≥ 22 — is not guaranteed to load.)                                          |
| Hosting   | Vercel (static `out/`). Convex dev deployment for `npx convex dev`, prod via `npx convex deploy` in the Vercel build. `SITE_URL` per deployment; separate GitHub/Google OAuth apps for dev and prod.                                                                                                                                                 |

### AI SDK v7 notes

- `generateObject` / `streamObject` are deprecated. Use `generateText({ output: Output.object({ schema }) })` and `streamText`.
- Interview turn schema is a Zod discriminated union: `question | edit | done`.
- Requires Node ≥ 22 and ESM.
- Every turn resends the full message history (the API is stateless); the PNG + graph live in the first user message. Prompt-cache the system prompt and that first message via `@ai-sdk/anthropic` provider options.

### Code layout

- `lib/serializer/` — pure, deterministic, Vitest-tested.
- `lib/llm/turn.ts` — what the interviewer can say, including drawing edits, defined once. The model's output schema, the app's types and the database validators (`convex/schema.ts`, through `zodToConvex`) all come from it. What is stored must stay readable: a new field is optional in the stored turn.
- `lib/llm/interview.ts`, `lib/llm/brief.ts` — pure functions `(model, apiKey, graph, pngBase64, history) → typed result`, **no Convex imports**. Convex actions are thin wrappers (load storage → call → write). `scripts/eval.ts` imports the same functions.
- Excalidraw: client-component wrapper importing `@excalidraw/excalidraw/index.css`, loaded with `next/dynamic` + `ssr: false` from a client component.

## Serializer (client, deterministic, unit-tested)

Input: `excalidrawAPI.getSceneElements()`. Output: a compact text graph the model can read, cite, and (later) edit against.

- **Containers:** frames are top-level containers named by their label (`frameId` is authoritative; ≥ 90 % geometric coverage is the fallback). Inside a frame (or at root), build a geometric containment tree (B is inside A if ≥ 90 % of B's box is within A's).
- **Groups:** `groupIds` are emitted as "siblings that belong together".
- **Arrows:** resolve `from → to` via `startBinding` / `endBinding`; when unbound, use nearest endpoint-to-box. Note `elbowed`.
- **Text:** bound text (`containerId`) becomes the container's label; loose text is its own node.
- **Freedraw:** summarized ("scribble near r3"), or "scribble through r3" when it crosses an element — worth a question.
- **Sticky notes:** emitted as author notes.
- **Images / embeds:** noted by type and position only.
- **IDs:** short stable tokens (`r1`/`d1`/`e1` for rectangle/diamond/ellipse, `t1`, `n1`, `i1`, `s1`, `a1`, `f1`, `g1`) mapped to Excalidraw IDs client-side. Assigned by a tree walk (frames → root, parent before children) with siblings in row-clustered reading order, so ids survive cosmetic edits. The model only ever sees the short IDs.
- **Coordinates:** normalized to a coarse 0–100 grid per frame (root otherwise), plus one relative hint per node ("below r3", else "right of r1"). Never raw pixels.

Fixtures in `fixtures/*.excalidraw` drive Vitest for the serializer and the interview evals (below). `pnpm dump-graph <file>` prints the text for a fixture.

## Interview action (Convex `"use node"`)

```
interview.step({ interviewId, apiKey, answer? })
  → { kind: "question", text, options: string[], reason, elementIds: string[] }
  | { kind: "edit", ... }            // v1.1, see below
  | { kind: "done", summary }
```

- First turn sends the PNG (from Convex storage) and the graph; later turns carry conversation history only.
- Each question cites `elementIds`; the client selects them (`updateScene` with `CaptureUpdateAction.NEVER`, so no undo entry) and calls `setViewport({ target, fit: "scale-down", animation: true })` — this Excalidraw build has no `scrollToContent`. Ids the model returns are validated against the graph; unknown ones are dropped.
- `reason` is shown on hover — forces the model to ground questions in the drawing.
- No hard cap. The model is instructed to stop when the brief would be complete, and to treat free text like "just generate it" as a `done` signal. `interview.finish` (a mutation) ends it from the Enough link; the pending question stays unanswered and lands under Open questions.
- **Wrap-up nudge** (2026-09-15). The system prompt's "do not exceed 8" did not hold: a real session on `gpt-5.6-luna` ran 22 questions, drilling into capabilities the author had merely confirmed were wanted (which identity provider, which fields in D1/KV). Two changes: from question `WRAP_UP_AFTER` (8) on, the latest user message carries a line telling the model to return `done` unless a drawn element is still unexplained — a cap in the conversation holds where one in the system prompt does not; and the scope question's answers are *recorded, not drawn* — the model adds a box only for a component the author volunteers, never for an adjacent capability it asked about itself.
- **Edits are justified by the answer.** The same session relabelled five arrows "dispatches jobs" in one sweep, two of them wrongly, and spent two turns undoing it. The prompt now says each op must be justified by the answer just given and an arrow's label changes only when the answer says what that arrow carries.
- **Language.** The first question of that session was in Japanese because the drawing's title was; the author spoke English. The client sends `navigator.language` at `interviews.start` (stored on the interview, so a device switch mid-way does not flip it); the model asks in it whatever language the drawing uses and switches only if the author writes in another. The brief is written in the same language with the section headings kept in English (`nameFromBrief` keys on "# Goal"). Reframe's own UI stays English for now; Excalidraw's chrome (`langCode`) and our strings would be localised together, when non-English users show up.
- **Two-phase write.** (1) mutation appends the user's answer and sets `status: "thinking"` — rejected unless status was `awaiting_answer` (kills double-submits); (2) model call; (3) mutation appends the question and sets `awaiting_answer` or `done`. On failure: `status: "error"`, `lastError: bad_key | rate_limit | invalid_output | network`. Retry re-runs (2)–(3) without resending the answer; `bad_key` also opens the key dialog.
- The Reframe button is disabled while the serializer yields zero nodes.

## Brief generation (separate action)

Own system prompt, streamed into a `briefs` doc (see Streaming above). **Triggered by the client** as soon as it sees the `done` turn — the key is in `localStorage` and must not go through `ctx.scheduler` (scheduled-function args are persisted). If the tab closes mid-way the doc stays `partial`/`error` and a "Generate brief" button appears on reload. Fixed skeleton:

```
# Goal
# Scope            (in / explicitly out)
# Structure        (screens / services / nodes — one section each)
# Behavior         (interactions, transitions, edge cases)
# Constraints      (stack, styling, auth …)
# Open questions   (what the interview did not resolve — tell the agent to ask, not guess)
# Appendix: source diagram   (the compacted graph)
```

Copy button. Targets (Generic / Claude Code / Cursor) differ only in a framing note appended to the brief prompt; the six sections are identical. One brief per (interview, target); Regenerate inserts a new row, the newest wins. The generic brief auto-starts; others generate on demand.

## Vocabulary (what the author sees)

Four nouns, one verb. Code and model prompts keep the older internal names in parentheses; only the UI copy changed.

| Author sees | Meaning | In code |
|---|---|---|
| **Drawing** | one Excalidraw canvas with its history | `projects` table, `projectId` |
| **Interview** | the one-question-at-a-time Q&A about a drawing | `interviews` |
| **Prompt** | the Markdown the author pastes into a coding agent | `briefs`, `generateBrief`, `BriefView` |
| **Generate prompt** | the verb / the panel trigger (top-right) | Excalidraw `Sidebar.Trigger name="reframe"` |
| Reframe | the product name — never a button label | — |

**One prompt for every agent** (decided 2026-09-13). The per-target variants (Generic / Claude Code / Cursor) differed by three lines of house rules, so they were folded into the standing instructions every prompt ends with: follow the repo's agent-instructions file (CLAUDE.md / AGENTS.md / .cursor/rules), run existing tests and linters, work in small steps; ask before work that depends on an open question, or state the assumption and continue if asking is impossible (Codex). `briefs.target` stays in the schema as a legacy optional field.

## UI

- **One design language.** Excalidraw's chrome (toolbar, ☰ menu, properties island, dialogs, zoom) is themed through its CSS variables, every one of which points at our shadcn tokens (`app/globals.css` → "Excalidraw wears our tokens"): font, surfaces, borders, radius, shadows, and a neutral accent in place of the purple. Change the tokens in `:root` / `.dark` and the editor follows. Excalidraw's help button and dialog are hidden; `components/help-dialog.tsx` (☰ → Keyboard shortcuts, `?`) lists only the shortcuts that matter here. "Save to…" (the `.excalidraw` JSON export) is not offered; "Export image…" is. "Diagram from Mermaid…" (☰) opens the Mermaid tab of Excalidraw's TTD dialog via `appState.openDialog`, reworded through CSS; the AI tab is off (`aiEnabled={false}`) and the toolbar's Web Embed / Mermaid entries are hidden. Rule: never rebuild Excalidraw's panels — theme them.
- **Everything floats.** No drawers, no modals for lists: the Drawings list (left, under the menu button, with the current drawing's name editable in place), the interview panel, Excalidraw's search and its shape library are all Excalidraw sidebars styled as floating inset cards. Our two are declared `docked` — Excalidraw closes an *undocked* sidebar on any canvas click, which is unusable while drawing during an interview — and CSS gives docked sidebars the same floating look and cancels the editor-UI shift. The dock button is hidden everywhere.
- **Shape library** works: `useHandleLibrary` with a localStorage adapter (`lib/library-store.ts`) installs libraries arriving via `#addLibrary` from libraries.excalidraw.com, and `libraryReturnUrl` brings the author back to the same drawing. Opened from ☰ → Shape library (Excalidraw's own top-right trigger stays hidden).
- **Phones and tablets.** Below 640 px every sidebar is full-screen; the top-right controls become icons (the interview badge becomes a dot); on coarse pointers the 1–5 key hints are hidden and option rows grow. A drawing is fitted to the viewport on load when the screen is narrower than 900 px or the scene has no saved scroll.
- **The canvas is the whole window** (v1.3). There is no app header. Everything else lives in Excalidraw's own slots (`components/canvas/chrome.tsx`):
  - Main menu (☰): project group (Projects…, Rename, Delete project…), Excalidraw's export/find/clear, Model & API key, Dark/Light mode, Sign in/out, Help.
  - Top-right: the drawing's name (opens the Drawings sheet) and the **Generate prompt** trigger for the panel. While the panel is closed and an interview is underway the trigger carries a badge ("Question 4", or "Needs you" on error); while it is open it reads as pressed.
  - Welcome screen on an empty canvas: wordmark, one-line pitch, *Load an example drawing* (`public/examples/signup-flow.excalidraw`, a six-box sign-up flowchart with one decision — short, obvious gaps, arrow labels; also `fixtures/signup-flow` for evals), *How it works* (opens the panel), hints pointing at the toolbar and menu.
- **The interview panel is an Excalidraw `Sidebar`** (`name="reframe"`, 420 px, floating over the canvas as an inset card; nothing docks (the pin is hidden everywhere)). Docked, Excalidraw shifts its UI and `setViewport({offsets:{ui:true}})` keeps cited elements out from under it; on narrow screens Excalidraw overlays it instead. It opens on its own when a project has an interview underway.
- Panel states: empty (Draw → Answer → Paste, "usually 6–10 questions") with the key form as its footer until a key exists; "Start the interview"; the current question; the prompt with a sticky Copy prompt / Write it again / Interview again bar.
- Canvas stays interactive during the interview. Cited elements are selected, but the shape-properties island stays hidden until the author touches the canvas (`data-highlighting`), and the viewport only moves when they are off-screen.
- Naming: a drawing is "Untitled" until it names itself from its largest free-standing text (`lib/scene-title.ts`, applied in `saveScene`) or, failing that, from the prompt's Goal sentence when the first prompt completes (`nameFromBrief` in `convex/briefs.ts`); the author can type a name any time in the Drawings panel's "This drawing" field (or ☰ → Rename). Deleting a project cascades to its files, interviews and briefs.
- Any earlier answer can be changed: *Change* on a transcript line re-asks that question; on send, `interviews.rewind` drops that answer and everything after it (briefs included), the client rebases to the current canvas and answers again.
- From question 5 on, "That's enough — write the brief" is a real button, not a link.

### Design system (2026-09-15)

**Ink on white, softly.** White ground and canvas, near-black ink, lavender-grey surfaces, fill over outline (no borders, no shadows), pill buttons, big radii, a geometric rounded sans (**Outfit**, Geist Mono for code). There is no accent colour: emphasis is ink, meaning is shades of the one grey. Everything is a token in `app/globals.css` (`:root` / `.dark`), and the Excalidraw chrome reads the same tokens.

| Token | Light | Role |
|---|---|---|
| `--background` | white | the ground; the canvas is white too (`viewBackgroundColor #ffffff`) |
| `--card` / `--popover` | `#f5f4f7` | floating panels, islands, dialogs |
| `--secondary` / `--input` | white | rows and fields inside a panel |
| `--muted` / `--accent` | `#eae8ee` / `#e1dee6` | secondary surface; hover and the selected row |
| `--foreground` / `--primary` | `#1b1a1e` | ink; ink pill buttons (default 40 px tall) |
| `--muted-foreground` | `#716d77` | secondary text |
| `--brand` | = ink | where an accent would go: the Generate prompt pill and disc, badge, the logo dots, step numbers, Excalidraw's selected tool and links. Kept as its own token so an accent can be tried by changing one value |
| `--lavender` / `--peach` | `#e1dee6` / `#cfcbd6` | "done for you" (drawing-change pill) / "needs you" (drawing changed, changing an answer) |
| `--forest` | = ink | the headline card ("What we settled on") |
| `--destructive` | `#e5484d` | the only colour: delete, clear, errors |
| `--radius` | 1rem | cards 16–29 px; every button a pill; icon buttons discs |

**The mark** is three dots in a triangle, light to ink — draw, answer, paste (`components/logo.tsx` in currentColor; `app/icon.svg` in the palette's greys for the favicon). It echoes the four-dot mark on the author's portfolio.

Dark mode is the same ladder inverted (`#151417` ground, `#222126` panels, `#2c2b31` rows, `#f1eff4` ink). Tried and rejected on the way here: lime, olive and cobalt accents on a warm ground; the author's navy/slate palette; the birthday-site pastels; pure black and white; five cool/warm neutral greys and five white-plus-one-accent sets (cobalt, violet, orange, teal, electric blue). The lavender-grey neutral won for keeping the canvas quiet; the accent question stays open and would land on `--brand` alone.

### Design pass (v1.2)

The canvas is the hero; the panel is one calm conversation. Rules that came out of the pass:

- **One thing at a time.** Answered pairs collapse behind an "N answered · Show" toggle (also once the interview is done, so the brief leads). The current question is the only large text in the panel, numbered ("Question 3") so the author feels progress without a cap.
- **Options are a numbered list** answerable with keys 1–5 (ignored while typing in any field). "Something else…" is a link that opens the textarea on demand; the Enough link stays visible in both modes.
- **Drawing changes are a quiet pill** above the question (pencil icon, one line, Undo), not a card. The sketch card keeps its Keep it / Undo pair because it is destructive.
- **Empty state** explains Draw → Answer → Paste; the key form is the panel's first screen when no key is set.
- **The prompt is rendered Markdown** via **Streamdown** (`components/markdown.tsx`): GFM, per-block memoisation, and `parseIncompleteMarkdown` so a flush that ends inside `**bold` or an open fence renders finished instead of flickering. Styling is a `components` map hoisted to module scope (inline it would remount the tree on every flush) using our tokens, not Streamdown's stylesheet; `controls={false}`. Fences get a borderless mono block with a language tag and a Copy button — no syntax colour, the design has none to spend. Below it: a word count, Write it again, Interview again and Copy prompt → ✓ Copied (copies the raw Markdown).
- **Header**: wordmark + project name as a breadcrumb; save state is a coloured dot that fades in only when there is something to say.
- **Account surface** (2026-09-17): an avatar floats bottom-left above the zoom island (beside ☰ on phones). It is "you": sign-in buttons for a guest (with a dot and a one-line note that guest drawings live in this browser), the picture, name and email once signed in, then Model & API key, theme, Privacy, Sign out and Delete account. ☰ is only ever about the drawing. Delete account is real: Better Auth's `deleteUser` with `beforeDelete` → `users.purge` (every drawing with its files, interviews, prompts, pending links), a typed "delete" confirmation listing the counts (`users.footprint`), then a fresh guest session; no grace period, no "disable". The guest nudge is one dismissible line under the first finished prompt (`reframe:nudge-dismissed`), with the sign-in buttons, never a banner. Also: previous prompts of a drawing collapsed under the current one (`briefs.historyForProject`), Duplicate drawing (client-side: a new project seeded through the scene mirror, so no storage file is shared), Download as Markdown, and Ctrl/⌘+Enter for Generate prompt — the chrome opens the panel and leaves a note in `lib/panel.ts` that the panel reads on mount, because the panel is only mounted while open.
- **Motion** (`globals.css`): every `[data-slot=button]` and `.pressable` scales to 0.97 on press over 160 ms with a strong ease-out; new cards use `.enter` (`@starting-style`, 6 px rise, 200 ms) and option lists `.enter-stagger` (40 ms steps); the streaming caret is a blinking bar. Transform/opacity only, nothing over 300 ms, keyboard answers do not animate, and `prefers-reduced-motion` disables all of it. Pass of 2026-09-15 (the design-engineering checklist): buttons transition named properties, not `all`, and have one press effect (the scale — the shadcn 1 px nudge is gone); dialogs enter over 200 ms on the strong ease-out from scale .95 and leave faster (120 ms, scale .98), overlay 60 % not 80 %; the floating panels arrive over 200 ms from 8 px beside their place, Excalidraw's menus scale in over 150 ms from the corner they hang off (never from nothing), and its toolbar tools answer a press with the same scale; the spinner turns in 0.7 s; a swapped state (Copy → Copied) crossfades through 2 px of blur (`.swap`, keyed) instead of snapping. Tooltips are unused, so no delay-skip logic exists.

## Scene change handling

`sceneHash` = SHA-256 of the **serializer output**, so cosmetic nudges within the same coarse grid cell or style changes do not count as a change; anything that alters what the model would read does. Each interview pins `sceneHash` at its first turn. If the scene hash changes mid-interview or after a brief exists, show a banner: **Drawing changed — restart with new drawing / keep going**. The interview is always a pure function of one snapshot. An accepted agent edit (v1.1) becomes the new baseline without a restart.

## Data model (Convex)

```
projects   { ownerId, name, sceneFileId, pngFileId, sceneHash, updatedAt }
interviews { projectId, sceneHash, graph, pngFileId, model, turns: Turn[], status, lastError? }
briefs     { interviewId, target, text, status }
```

Scenes and PNGs go in file storage (docs are capped at 1 MB). Turns live as an array on the interview doc; split into a table only if restart-with-context lands.

- **Projects:** `/` with no `?p=` opens the most-recent project (creating one if none).
- **One owner for unsaved work:** `lib/autosave.ts` holds the newest drawing, its timers, the copy in this browser and the upload; `hooks/use-autosave.ts` only connects it to Excalidraw. Leaving a drawing saves it at once, and coming back while that upload runs finds the same owner (`lib/open-drawings.ts`). Deleting goes through `discardDrawing`, after which nothing is written again.
- **One owner for going somewhere else:** `useNavigation()` (`lib/navigation.ts`), and `leaveTo()` for a fresh load.
- **Autosave:** `onChange` → ignore if no element `version` changed → debounce ~1.5 s idle (max ~10 s) → upload scene JSON to file storage → mutation swaps `sceneFileId`/`sceneHash` and deletes the old file, unless the drawing was changed elsewhere meanwhile: then this save becomes a drawing of its own (`saveScene`). An open drawing with nothing unsaved shows a version that another page saved by itself. Every debounced tick also mirrors the scene to `localStorage` so reload is instant and a failed upload loses nothing. That copy names the files it is based on, and once saved is used only while the server still has that file; `sceneHash` cannot tell, since it leaves out colour and small moves. PNGs are exported only on Reframe.
- **PNG export:** `exportToBlob`, scaled so the long edge ≤ 1568 px (Anthropic downscales beyond that), light theme + white background regardless of canvas theme, `exportPadding` ~32. Action loads it via `ctx.storage.get` → base64 image part.
- **Restart with context:** any restart from an existing interview (banner, or "Interview again") passes `priorInterviewId`; the action prepends the earlier graph + transcript to the first message and tells the model not to re-ask what was settled.
- **Interviews per project:** append-only. On load the panel shows the latest interview (+ brief) if its `sceneHash` matches the current scene, else the idle Reframe state. Reframe on an unfinished interview with the same hash focuses it; a different hash creates a new one (after the banner). No history UI in v1.

## Auth

- On first load, `signIn.anonymous()`. Every Convex row has an owner from the start.
- Sign in with GitHub / Google upgrades the account; `onLinkAccount` reassigns `ownerId` on the anonymous user's projects to the new user. Enables cross-device.
- Auth is optional from the user's point of view; there is no logged-out code path.

## Evals

- `fixtures/`: 5–10 `.excalidraw` files (login screen, 3-tier architecture, checkout flow, ambiguous scribble, empty canvas).
- Per fixture, a rubric: must ask about X, must not ask about Y, must cite element IDs, must finish within N turns.
- `scripts/eval.ts` (`pnpm eval [fixture] [--brief]`) imports `lib/llm/*` directly — no Convex deployment involved. Each `fixtures/<name>.eval.json` holds a hidden `intent` note and a `rubric` (`mustAsk`, `mustNotAsk`, `maxTurns`). A Haiku 4.5 "simulated user" answers from the intent (picking an option, writing "something else", or saying enough); Sonnet 5 grades the transcript. Text-only: the interviewer gets the graph but no PNG, since Node cannot render Excalidraw. Results land in `.eval/` (git-ignored). Run on every prompt change.
- Hill-climb log (Sonnet 5, 4 fixtures × 3 reps, `pnpm eval --reps 3`). Baseline: must-ask 15/16 ± 0, total turns 33.7 ± 1.5, 1.7 fixtures over their limit per rep. Round 1 (stopping discipline: per-turn "could an engineer build this now?", no unmotivated stack/auth/hosting questions, one question per topic, batch similar marks): turns 23.3 ± 1.5, 0 over limit, must-ask 14.3 ± 1.2 — kept. Typical remaining miss: scope questions being deferred to Open questions instead of asked.
- Anthropic and OpenAI credit ran out mid-loop, so rounds 2–3 were measured on **GPT-5.6 Terra** (Luna as author, Terra as judge) as an A/B against the round-1 prompt on the same model. Arm A (round 1): must-ask 11.7 ± 0.6, turns 27.7 ± 1.5. Round 2 ("always settle scope"): 12.3 ± 1.5, turns 29.3 — login-screen fixed (4/4 ×3) but three-tier fell to 1/4 because the model fished for product scope instead of asking about drawn elements; rejected. Round 3 (every ambiguous drawn element first, then one bounded scope question, no product-scope fishing): **12.7 ± 0.6**, turns 29.0 ± 1.7; three-tier now asks Redis + auth every rep — kept, **provisional until re-measured on Sonnet 5**. Remaining Terra misses: "which cloud provider" (it asks managed-vs-self-hosted instead) and the schema-scope question. Round 4 (edits only on an explicit request or a chosen "add it for me" option; clarifying answers are not requests; replacements delete what they replace): edits per pass **5.0 → 0.3**, must-ask 13.3 ± 2.1, turns 30.0 ± 6.1 (one three-tier run hit the runner's 12-turn cap) — kept. Loop paused here (OpenAI credit ~spent); next: re-measure rounds 3–4 on Sonnet 5, then look at turn variance.
- Track the **"something else" rate** from day one — it is the primary quality metric for the interviewer.
- Later: opt-in recording of real sessions as new fixtures.

## Scope

| #   | Piece                                                                                             | Status |
| --- | ------------------------------------------------------------------------------------------------- | ------ |
| 1   | Excalidraw canvas, autosave to Convex project                                                     | v1     |
| 2   | Serializer                                                                                        | v1     |
| 3   | PNG export → Convex storage                                                                       | v1     |
| 4   | Interview action (`question \| done`), options + "something else", model-decided end + Enough link | v1     |
| 5   | Element highlighting per question                                                                 | v1     |
| 6   | Brief generation, streamed, fixed skeleton + appendix, copy                                       | v1     |
| 7   | Better Auth (anonymous + GitHub/Google), BYOK key, model dropdown                                 | v1     |
| 8   | Scene-changed banner → restart                                                                    | v1     |
| 9   | Fixture evals + serializer unit tests                                                             | v1     |
| 10  | Agent `edit` turn with Accept / Undo                                                              | ✅ v1.1 |
| 11  | Restart carrying previous answers as context                                                      | ✅ v1.1 |
| 12  | Multiple briefs per interview (regenerate, per-target)                                            | ✅ v1.1 |
| 13  | OpenAI provider (Gemini later)                                                                    | ✅      |
| 14  | Public share links                                                                                | later  |

### Agent edits (v1.1) — built; auto-applied since 2026-09-13

**The drawing is the living spec.** Whenever an answer changes what the drawing states (a label, a connection, whether a component exists, where a flow goes), the interviewer attaches `ops` + a one-line `change` note to its **next question**. One page that has the interview open uploads the changed drawing, and the server takes it together with the decision and the interview's hash and graph (`interviews.changeDrawing`); only then does it appear, there and on every other page, with "✎ change · Undo" above the question. Undo, on the page that made the change, restores the snapshot the same way; either way the outcome travels with the next answer ("(Your drawing change was applied. The drawing is now: …)") so the model's ids stay right. Standalone `edit` turns (explicit asks with nothing to ask back) apply the same way and the client answers for the author automatically. Only **sketches** keep Accept / Undo, because they replace things. This replaced the "edits only on explicit request" rule from eval round 4: that rule cut Terra's tidy-up noise but also stopped the legitimate case — the author saying "Firebase only does storage" and the drawing still claiming auth. The prompt now draws the line at "changes a stated fact" vs "adds detail the drawing never claimed"; tidying and annotations remain off-limits.

**Breathing room after every edit** (`lib/edits/tidy.ts`, 2026-09-14). The converter wraps a label to whatever width the box had and grows it downward, and nothing else moves — a renamed box landed on its neighbour, a long arrow label hid under a shape, and a new arrow ran straight through whatever was in between (reproduced with one edit on the three-tier fixture). Rather than asking the model to lay things out, `applyEdit` runs a deterministic pass over what the edit touched: (1) a changed box is sized for its label — one line up to 320 px, else a few lines — keeping its centre; (2) a labelled arrow gets enough length for its label, which wraps beyond 200 px, by moving the end the edit brought in (never a box that just grew; at most 260 px); (3) anything a grown or moved box now overlaps is pushed away along the pusher's direction of travel, cascading, and containers (shapes holding others, frames) grow to keep their children while non-children are pushed off their borders; (4) arrows bound to moved boxes are re-anchored, and a new straight arrow that would cross another box is routed over or under it as an elbow. Steps 2–3 run twice so one fix does not undo another. Lessons from a real session (2026-09-14, the sign-up example): `add … below X` now places the box *adjacent* and lets the push cascade insert a row (the old collision-dodging skipped past everything to the bottom of the drawing); a box the edit just added never counts as a container's child (dropped onto a diamond it was being treated as "inside" it and left there); boxes only ever grow (a box that merely gained an arrow was being shrunk to its label); free-standing text is pushed like a box; pushes follow the pusher's travel only for boxes ahead of it; a hand-drawn multi-point arrow's ends stay on the same edge of their box (fixedPoints are centres in orbit mode); straight-in-practice polylines are re-anchored like straight arrows; bent arrows' labels get extra room. In development `window.__reframe` exposes `applyEdit`/`serializeScene`/the API so an op sequence can be replayed against the live canvas headlessly. Text is measured with a canvas in the browser (fallback 0.6 em per character). Undo still restores the pre-edit snapshot, so the pass is never a one-way door.

**Check the work, then lay it all out if needed** (`lib/edits/layout.ts`, 2026-09-15). The tidy pass only makes room locally, and a real session (the sign-up drawing after five agent edits) still ended with arrows through boxes, labels on shapes and a box dropped onto an arrow — the author had to click a label to read it. So after tidying, `applyEdit` **audits** the drawing (box–box overlaps under 8 px, an arrow segment through a box it is not bound to, an arrow label over a box) and, if anything is wrong, lays the whole drawing out again as a layered graph with **dagre** (`@dagrejs/dagre`): boxes keep their sizes, arrow labels reserve their space in the layout, the flow keeps its direction (down or right, whichever most arrows do), nodes enter in the author's reading order so ties keep it, and the drawing keeps its top-left corner so a title stays a title. Arrows become straight-legged polylines from dagre's route, squared off so they arrive vertically or horizontally; a diamond or ellipse is entered at the side midpoint facing the other box. The change pill says "… — and tidied the whole drawing" and the viewport fits the result; Undo restores the snapshot. The same pass is the main menu's **Tidy up the drawing** (one undoable step). Drawings with frames or boxes inside boxes are left to the tidy pass alone (dagre's compound support is not wired). Fixture: `fixtures/messy-signup.excalidraw`, the real scene. When the pass has to bow out, what is still wrong travels to the model with the next answer in words ("the label a3 'validate' sits on r5 …") and a new **`move`** op (`{op:"move", id, place:{relative, of}}`, applied inside the tidy pass so arrows follow and neighbours are pushed) lets it fix placement itself — the tldraw agent starter kit's "lint, then prompt again" loop, with the deterministic pass first.

**Sketch from description** (2026-09-15). A tester cleared the canvas and typed "draw a cat"; the model returned a `sketch` turn, but the sketcher only knew how to redraw a picture on the canvas — with no picture it found "no diagram" and the author undid it. Now `sketchActions.fromReference` takes an optional PNG: with a picture on the canvas the client photographs it as before; without one it sends the instruction alone and `sketchFromDescription` (`DESCRIBE_PROMPT`) lays the diagram out from words on the same grid schema. That is also how a first diagram gets onto an empty canvas — edit ops need an anchor, a sketch does not — and the interview prompt says so. Non-diagrams are drawn simply from the shapes available rather than refused; in `sketch-apply`, an unlabelled shape is treated as pure drawing: it keeps its grid geometry (no label floor) and may touch its neighbours, so a cat's eyes stay in its head. The model is also told which model it is running as; testers kept asking.

Deleting a node deletes the arrows bound to it (and their labels); a one-ended arrow is junk in a diagram.



- Turn kind `edit` = `{ text, ops }`, 1–6 ops: `add { ref, type: rectangle|ellipse|diamond|text, label, place: { relative: right|left|above|below|inside, of } }`, `connect { from, to, label, bidirectional }`, `update { id, label }`, `delete { id }`. Ids are graph ids or refs added earlier in the same edit; the module drops ops with unknown ids and rejects an edit with none left.
- `lib/edits/apply.ts` (client, pure over `(elements, ops, idMap, boxes, convert)`): new shapes via `convertToExcalidrawElements` with ids we pick; placement is next to the anchor, stepping outward until it overlaps nothing of similar size; arrows are bound by hand (`startBinding`/`endBinding` + `boundElements`) because the converter only binds within one call; `update` rebuilds the shape under the same id so bindings survive; `delete` also unbinds arrows and detaches frame children. The serializer exposes `boxes` (pixel boxes by short id) for this.
- Panel applies, once the server took it, with `CaptureUpdateAction.IMMEDIATELY` (so Ctrl+Z works too), selects + scrolls to the changed elements, shows the ops in words with **Accept / Undo**. The interview already has the new hash and graph, so no banner appears; accepting answers "Applied. The drawing is now: <graph>"; Undo restores the pre-edit snapshot and answers "Undone". The decision is kept in state until the next turn so the apply effect cannot fire twice. The banner is suppressed while an edit is pending.
- Prompt: edits only when the author's answer implies a drawing change; never unprompted; "Add it to the drawing for me" is a legitimate option to offer.

## Build order (v1)

1. `lib/serializer` + `fixtures/` + Vitest. ✅
2. Convex + anonymous auth + `?p=` project autosave + Excalidraw mount. ✅
3. `lib/llm/interview` + action + panel (options, "something else", Enough). ✅
4. Brief action + reactive streaming + copy. ✅
5. Highlighting, scene-changed banner, model dropdown, key dialog. ✅
6. `scripts/eval.ts`. ✅
7. GitHub/Google upgrade + Vercel deploy. ✅ (code + README; OAuth apps and the Vercel project are set up by hand)

### Sketch from reference (v1.2) — built

The canvas is the input, so the interviewer handles this itself — but it asks first: when the canvas is essentially a picture of a diagram, its first question offers "Redraw it as editable shapes" / "Interview me from the picture as it is"; only when the author picks the redraw (or asks in their own words) does the model return a **`sketch` turn** `{ text, instruction, mode: add|replace }` instead of a question. The client then, behind the scenes: exports the canvas PNG → `sketchActions.fromReference` (Node, stores nothing, deletes the PNG after reading) asks a vision model for `{ canvas: {w,h}, nodes: [{ref,type,label,x,y,w,h}], arrows: [{from,to,label,bidirectional}] }` on a grid whose longer side is 100 (`lib/llm/sketch.ts`) → `lib/edits/sketch-apply.ts` lays it out and builds shapes via `convertToExcalidrawElements` plus hand-bound arrows (`buildArrow`, shared with edits). The card shows progress, then the same **Accept / Undo** as an edit; Accept rebases the interview onto the sketched drawing. `replace` deletes non-image, non-frame elements and places the sketch under the pictures; `add` goes below everything.

Layout is corrected client-side because the model cannot be trusted with it: every box is at least wide/tall enough for its label (~11 px per character, 28 px per line, plus padding); the whole sketch (positions and sizes together, so containers keep containing) is scaled up until no two boxes are within 32 px — or, for boxes joined by a labelled arrow, within the label's width — capped at 2×; container-ish pairs (much larger box holding ≥ 50 % of the smaller) are not crowding. Arrows sharing a pair of boxes (one each way) attach at offset points so they run side by side. Sketches are ≥ 1100 px wide. Text nodes that duplicate an arrow's label are dropped, and the sketch prompt keeps arrow labels to a few words. There is no manual "sketch" box in the UI (tried, removed: it made the author do the deciding).

### Live map — stage 1 built on branch `live-map` (2027-01-01)

A map of a real codebase, kept in step with it while you or an agent work. `pnpm map <folder>` scans the project, opens `/map` and watches until stopped. Development only: production shows one line of text there.

- **Scanner** (`packages/codemap`): a pure `scan(files, name)` over the syntax tree of each file. No AI model, nothing in the project is run, env **names** are read but never values. Reads JavaScript, TypeScript, Python, Java, C#, Go, Ruby and PHP, the usual table libraries of each, and SQL files. Every box and line carries the file and line that prove it. What it cannot identify is "Unknown service", dotted, never a guess. Fix general rules; never special-case a project, and never edit `test/history.expected.ts` to match the output.
- **Local program**: reads the project and never writes to it. Listens on 127.0.0.1 only, accepts Reframe's origin and a token made fresh each run. Nothing about the project goes to Convex. Layout, corrections and the last map seen are in `~/.reframe/maps`.
- **Levels**: the top shows only what runs or stores data; three or more services of one kind are grouped. Opening an app shows its folders and shared packages; opening a database shows its tables. Another app that only shares a package is left out.
- **Changes** stay marked (new / changed / removed) until **Mark as seen**; a change further in marks the box that holds it. Formatting and edits inside functions are not changes. A file with a syntax error keeps what it last said.
- **Layout**: a box that has a place keeps it; only new ones are placed.
- **Corrections** (rename, hide, group) change the map only, can be undone, and ask for a second look when the code they were based on changes. No adding boxes by hand.
- Client code imports `view`, `protocol` and `types` directly, not the package index, which would pull in the TypeScript compiler.

Agreed, not built: **stage 2**, edits on the map become dashed *proposals*; "Make this change in the codebase?" is asked once per set; the agent collects the approved task over MCP (copy/paste as fallback) and works on its own git branch; a proposal turns solid only when the scanner finds it in the code. The program itself never changes code or starts agents. Also later: a switcher for agent worktrees, and testing the deployed site's connection to a local program before any public release.

**What it does not know is part of the map.** Files in a language it cannot read, libraries that define tables their own way, databases without tables, and names it could not follow each become one *gap*: a sentence, on the box it concerns, with the lines to look at. A box says "Not used" when every file and import could be read, nothing that runs leads to it, and no text or script names its file; otherwise it says "Use unclear". Packages nobody recognised are listed in the same place without counting as gaps. A table function handed to other code is a gap as well.

**How a table is found.** `syntax/` turns each file into *Values* (text, name, member, call, record, class), in which `new`, casts and parentheses do not exist. `link.ts` follows a name to where it comes from, through variables, files, re-exports and `module.exports`. Each file in `libraries/` says which of a library's functions declare tables or which annotations and base classes make a class a table, and reads them. Tables are always drawn, also when no connection was found; the map then says so. A new way of writing something is taught to `syntax/` or `link.ts` once, and every library has it. Of a choice (`a ? b : c`) both sides are shown. Every question `link.ts` answers goes through `once`, so code that leads back to itself ends, and the answer does not depend on what was asked before. Values never contain themselves.

**Tables are made in one of three ways**, and a library says which: a call or class declares them (Drizzle, JPA, Django), migrations build them up step by step in a `Ledger` (Rails, Laravel, SQL files), or settings decide where they are (`configured`). A model class of a library with migrations only points at a table that the migrations made. A class kept in its parent's table adds its fields there. A base class from a package nobody here knows means the table may have more fields, and the map says so.

**Another language** is one grammar in `syntax/` on the shared tree reader (`syntax/tree.ts`, parsers from `@vscode/tree-sitter-wasm`), one entry in `ecosystems.ts` (where packages are listed, which are frameworks, drivers and services), its way of finding files in `resolve.ts`, and its libraries in `libraries/`. Languages that find names through packages or namespaces instead of files (`space` and `opens` in the facts) get a virtual file per package in `link.ts`, and need nothing else. It ships only once it does well on projects it was not written with; until then its files are a "not read" gap.

**When a scan fails**, the map on screen stays, and says it is out of date and why.

## Open items (decide when reached)

- What "something else" does when the user's text implies a redraw: v1.1 edits handle small changes; "reproduce this picture" goes to Sketch from reference (the interviewer says so).
