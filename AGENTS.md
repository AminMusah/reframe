<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Project design

A decision is written next to the code it explains, and the table below says what enforces it. There is no separate design document to read or to keep up to date.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->

# Checks

`pnpm check` is what GitHub runs: types, lint with no warnings, tests, and the scanner's scored run over public projects. Run it before you push.

To see a change work in the real app, use the `verify-reframe` skill (`.claude/skills/verify-reframe/SKILL.md`): it runs a private copy with its own database. Do it before you say that something on screen works.

Each rule here has something that fails when it is broken. Add a rule only together with its check.

| Rule | Enforced by |
| --- | --- |
| What the interviewer can say, drawing edits included, is defined in `lib/llm/turn.ts` and derived everywhere else | ESLint in `convex/`; types |
| A save never replaces a version it was not made from. The server decides (`saveScene`), and keeps both | `convex/projects.test.ts`; `lib/saving.random.test.ts` plays random edits, failures, reloads and second devices |
| A stored file that any drawing or interview uses is never deleted, and never handed to another one. `deleteFile` and `requireFree` in `convex/helpers.ts` decide | ESLint, `storage.delete` in `convex/`; `convex/files.test.ts`, which also fails for a new field that keeps a file and is not looked at |
| Unsaved work has one owner, `lib/autosave.ts`; React only subscribes. Its copy in the browser belongs to one page (`lib/page.ts`), and another page takes it only once that one is gone | `lib/autosave.test.ts`; `lib/two-owners.test.ts`; `lib/scene-store.test.ts` |
| What a model answers in is made with `answerAs()` and has nothing a provider refused before: one object at the top, no `oneOf`, no key that may be left out | `lib/llm/portable.test.ts`; ESLint, `Output` import in `lib/` and `convex/` |
| The interviewer's change is made by the page that was answered on, at once, as an edit (`change` in `lib/autosave.ts`). Whether it was made or undone is saved with the drawing, never on its own (`decided` in `saveScene`) | `convex/interviews.test.ts`, `lib/interviewer-change.test.ts`, `lib/saving.random.test.ts` |
| A turn of the interviewer goes by the id that the server gives it (`turnId` in `lib/interviewer-change.ts`), and a request for one by its name (`askedBy`). Never by place, number or words: after going back to an earlier question another turn has the same | `convex/interviews.test.ts`, `lib/interviewer-change.test.ts`, `lib/scene-store.test.ts`; `lib/saving.random.test.ts` goes back at random, and every turn there says the same words |
| A change that the interview went on from is never dropped: it is saved, or kept as a drawing of its own (`wentOn`, `canMakeAgain`) | `lib/interviewer-change.test.ts`, `lib/saving.random.test.ts` |
| Pages change through `useNavigation()` or `leaveTo()` only | ESLint, `next/navigation` and `location`; `lib/navigation.test.ts` |
| A file that nothing uses is deleted, not kept for later | `scripts/unused.test.ts` |
| The app reads the scanner's `view`, `protocol` and `types` only, and those use nothing else; the rest can bring the TypeScript compiler into the browser | ESLint, `packages/codemap` import |
| The scanner reads meaning, not spelling: the same code written another way gives the same map | `packages/codemap/test/spellings.test.ts` |
| A table the scanner finds today is still found tomorrow, and none are invented | `pnpm corpus`, against `packages/codemap/corpus/scores.json` |
| The scanner is also asked about tables that we did not list: a project's own tools did, in a file it never sees. A lost table or a crash fails | `EXAMINED` in `pnpm corpus`; `packages/codemap/test/generated.test.ts` proves that the file stays hidden |
| Twice the code is not many times the work, and no scan runs forever or crashes | `packages/codemap/test/growth.test.ts`; add a shape to `growth.shapes.ts` before fixing one |
| In the sample projects, one whose tables are missed has at least one gap that says so | `silent` in `pnpm corpus` must be empty; `packages/codemap/src/gaps.ts` is where a miss is reported |
| "Not used" is not said while a file or an import went unread, or while some text names the file it is in | `packages/codemap/test/scan.test.ts`, "what the map does not know" |
| Only `packages/codemap/src/syntax/` knows how a language is written; everything else sees Values | ESLint, `typescript` import |
| A library file decides by Values and `link.origin()`, never by source text, and never turns "could not read" into an empty list | ESLint, `packages/codemap/src/libraries/` |
| Names are followed in `link.ts` and nowhere else | Review. `packages/codemap/test/libraries.test.ts` fails for a library that follows names its own way and misses an import style |
| A library reads its tables however it is imported, and without it the map says what is missing | `packages/codemap/test/libraries.test.ts`; every library needs an example there |
| A shop written in any language, in any layout, gives the same map | `packages/codemap/test/languages.test.ts`; every language and library needs an example (`examples.test.ts`) |
| What a review found once stays fixed | `packages/codemap/test/review.test.ts` and `circles.test.ts`; add the case there before fixing it |
| Known answers (`corpus/projects.ts`, `test/history.expected.ts`) come from the projects, never from scanner output | Review: a change to either needs its source in the PR |
