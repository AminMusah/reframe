<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Project design

Architecture and product decisions live in `docs/DESIGN.md`. Read it before implementing features; do not re-litigate decisions recorded there.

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

Each rule here has something that fails when it is broken. Add a rule only together with its check.

| Rule | Enforced by |
| --- | --- |
| The scanner reads meaning, not spelling: the same code written another way gives the same map | `packages/codemap/test/spellings.test.ts` |
| A table the scanner finds today is still found tomorrow, and none are invented | `pnpm corpus`, against `packages/codemap/corpus/scores.json` |
| In the sample projects, one whose tables are missed has at least one gap that says so | `silent` in `pnpm corpus` must be empty; `packages/codemap/src/gaps.ts` is where a miss is reported |
| "Not used" is not said while a file or an import went unread, or while some text names the file it is in | `packages/codemap/test/scan.test.ts`, "what the map does not know" |
| Known answers (`corpus/projects.ts`, `test/history.expected.ts`) come from the projects, never from scanner output | Review: a change to either needs its source in the PR |
