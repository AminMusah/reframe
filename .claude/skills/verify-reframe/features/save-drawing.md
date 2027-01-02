# Draw and save

A visitor draws right away, without an account. The drawing saves itself and is there again after a reload and on the person's other devices.

## Sub-features

- `save-first-visit` gives a new visitor an empty drawing.
- `save-auto` saves about 1.5 s after the last change, and says so while it has not.
- `save-reload` keeps what was drawn, also right before the reload.
- `save-elsewhere` shows the drawing on another device of the same person.
- `save-slow` survives reloads at any moment of a slow save, and never makes a second drawing.
- `save-other-tools` covers text, arrows, images and paste. *Not driven.*

## How to get to it (user POV)

- Open `/`. It goes to the latest drawing, `/?p=<id>`.
- Pick a tool in the bar at the top, or press its key (`R` for a rectangle), and drag.

## Driving it with drive.mjs

Preconditions: the baseline.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs save-drawing`.

- **Arrive.** Open `/`. The canvas is empty.
- **Draw.** Click `Rectangle` and drag. The label at the bottom says `Unsaved`.
- **Wait.** The label goes away, and the drawing's row in `projects` has a `sceneFileId`.
- **Reload.** The shape is there.
- **Draw and reload at once.** Both shapes are there.
- **Another device.** The same person without a copy in the browser sees both.
- **Slow save.** Uploads take 0.7 s longer. Five times: draw, reload at another moment. Every shape is there, and the person still has one row in `projects`.

## Gotchas

- There is no "Saved" to wait for: the label fades out. Ask the database.
- A reload in the same browser proves only the copy in that browser. Use another device for the server.
- A tool's key does nothing until the canvas has focus. Click the tool.
