# Two devices

When one drawing is changed in two places, both versions are kept. The server decides: a save made from an older version never replaces a newer one, and becomes a drawing of its own.

## Sub-features

- `two-devices-rescue` shows the newer drawing, and says in one line, with a link, where the work done here went.
- `two-devices-reopen` does the same for unsaved work that this browser still had from before.
- `two-devices-at-once` keeps both of two saves that arrive at the same moment.
- `two-devices-limit` keeps rescued work beyond the 10 drawings a person may make, up to 20.
- `two-devices-full` is at 20 drawings: the save fails, is tried again, and the work stays in the browser. *Not driven; covered by `convex/projects.test.ts`.*
- `two-devices-while-typing` waits with showing the newer drawing until a text is finished. *Not driven.*

## How to get to it (user POV)

- Open the same drawing on two devices, or in two tabs. Draw on one, then on the other without reloading it.

## Driving it with drive.mjs

Preconditions: the baseline.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs two-devices`. It takes about two minutes.

- **Draw on both.** The first device draws on without having seen what the second one saved. `projects` gets a second row, `Untitled (other version)`, and the first row keeps its file.
- **See the newer one.** The first device now shows what the second one drew, and `This drawing was changed somewhere else too. Your version is saved as …`.
- **Follow the link.** It opens the other version. Together the two have all three shapes. Drawing on there makes no third.
- **Come back to unsaved work.** Uploads are cut off, a shape is drawn, and the page is left. The other device saves. Opening the drawing again shows the newer one, and the shape is in a drawing of its own.
- **At the same moment.** Both uploads are held and let go together. Every shape is in one of two drawings.
- **At the limit.** With 10 drawings the same happens again and there are 11, while `New drawing` is refused.
- **Files.** Every drawing has a file that exists, and none is shared.

## Gotchas

- Compare shapes by `id`. A drawing may open scrolled, so places differ per device.
- While the newer drawing loads, the canvas is gone for a moment. `poll`.
- `projects` has the rows of every visitor of this instance. Use `drawingsWith(id)`.
- Without the rule, the second save wins and a shape is gone: put `saveScene` and the client files of `be085a0` in `app/` to see the journey fail.
