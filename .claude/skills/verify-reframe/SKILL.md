---
name: verify-reframe
description: Launch a throwaway Reframe (real app, real local database, no account) and drive it in headless Chrome like a person, with screenshots as proof. Use before saying that a change to the canvas, saving, drawings, the interview panel or the live map works, when reproducing a bug in the app, or when asked to run or screenshot Reframe.
---

# Verify Reframe

Reframe is a web app: an Excalidraw canvas (Next.js) on a Convex backend, plus a live map that a local program (`pnpm map`) feeds. This skill runs a private copy of both and uses them as a person would.

All commands run from the root of the repo. They need Node 24, pnpm, an installed Chrome, and `pnpm install` done here.

```bash
V=.claude/skills/verify-reframe/scripts
node $V/instance.mjs launch        # about 50 s; 2 min the first time
node $V/instance.mjs doctor
node $V/drive.mjs save-drawing     # or several names, or: all
node $V/instance.mjs stop
```

On a slow machine run `launch` in the background: it ends by itself, and the app keeps running.

## Launch

`launch` copies this checkout, uncommitted work included, to `<temp>/reframe-verify/<id>/app`, and starts there:

- a **local Convex backend** with an empty database, in Convex's agent mode. It gets a home folder of its own, so it cannot see the person's Convex login, and `launch` stops if the address it gets is not local.
- **`next dev`** on the first free port from 3120.
- **a scripted interviewer** in place of the model, for keys that `keyFor()` makes (`scripts/interviewer.mjs`). It is written into the copy only. The app in this repo has nothing of it, so it cannot be reached where the app is deployed.

Ready is the line `ready: http://localhost:…`. It is printed after a new visitor was signed in and got a canvas, not when a port answers.

The copy is why this never disturbs anyone: Next allows one dev server per folder, and the person's own one usually runs on port 3000. Never drive that one, and never stop it.

There is one instance per checkout; a second `launch` refuses. Two worktrees can each have one.

## Doctor

`doctor` changes no code and no drawing. It checks that the processes are ours, that the database is local and answers, that the app runs **the code that is in this checkout now**, and that a new visitor gets a canvas. Run it first when anything looks odd. After changing source files it fails on purpose: `stop`, then `launch`.

Logs: `next.log` and `convex.log`, in `<temp>/reframe-verify/<id>/`.

## Drive

`drive.mjs <feature>` runs a journey from [the feature map](features/README.md). Every journey starts as a new visitor, so they do not share drawings.

To check something that has no journey yet, add one to `journeys` in `scripts/drive.mjs`. `scripts/browser.mjs` has the handles:

| To do | Use |
| --- | --- |
| Draw a rectangle | `me.draw(x, y)` picks the tool and drags |
| Know which shape is which, on any device | the `id` in `me.shapes()` |
| Know where a shape is | `me.edge(i)`. An empty shape is only hit on its edge |
| Read what is on the canvas | `me.shapes()`. Reading only; never put shapes there from code |
| Read the save label | `me.saveLabel()` gives `Unsaved`, `Saving…`, `Save failed — retrying`, `No room to save this…`, or nothing. It reads the text; the canvas lies over the label except for `No room` |
| Switch drawings | `me.choose("First")` |
| Be the same person on another device | `await me.elsewhere()`. It has no copy in the browser, so it shows what the server has |
| Go through an interview | `interview(me, { turns })` in `drive.mjs`, with turns from `scripts/interviewer.mjs`; then `answer(page)` |
| Break the network | `context.route(UPLOAD, …)` and `context.route(FILE, …)` |
| Read the database | `rows("projects")`, or `saved(id)` for one drawing |

## Evidence

Each journey writes to `.verify/<time>-<feature>/` in this repo (ignored by git): a screenshot and the accessible page text per step, and `result.json` with every step, the commit and a fingerprint of the code that ran. Look at the screenshots before you report. Name the folder in the report.

What counts as proof:

- The way a person does it: clicks, drags and keys. Not `updateScene`, not a mutation called by hand.
- Two views of a result. "Saved" on screen is a claim; the row in the database, or the drawing on another device, is the proof.
- For a fix: the journey **fails on the old code**. Put the old files in the instance's `app/` folder (`git show <commit>:<file>`), run it, then `stop` and `launch` for the real code.
- Only the network is ever faked, to make it fail, and what the model says. The panel, the backend and sign-in are real.

Not proven here, and to be said in a report: GitHub and Google sign-in, real model answers (they need the person's own paid key; never take one from `.env.local`), Chrome only, and the static build that is deployed (this runs `next dev`).

## Cleanup

`stop` ends the processes that `launch` started, by id, and deletes the database. Always run it, also after a failure. `.verify/` stays. `purge` also removes the copy with its packages, after which the next `launch` installs again.

Never stop processes by name: the person's own Node and Chrome would go too.
