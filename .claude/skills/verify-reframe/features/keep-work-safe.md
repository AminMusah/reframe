# Keep work safe

When the connection fails or another device changed the drawing, nobody loses work, and the screen says what is going on.

## Sub-features

- `safe-failed-save` says a save failed and tries again.
- `safe-failed-load` never shows a blank or older drawing for one that did not load, and never saves over it.
- `safe-other-device` shows what another device saved, also when only a colour changed.
- `safe-full-storage` works when the browser has no room for a copy. *Not driven; covered by `lib/open-drawings.test.ts`.*
- `safe-leave-and-return` covers leaving while a load or save is being retried. *Not driven; covered by `lib/open-drawings.test.ts`.*

## How to get to it (user POV)

- Lose the connection while drawing, or open a drawing while it is down.
- Use the same account on two devices.

## Driving it with drive.mjs

Preconditions: the baseline.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs keep-work-safe`.

- **Save fails.** Uploads are cut off. After drawing, the label says `Save failed — retrying`, and the row has no file.
- **Connection returns.** Within about 10 s the row has a file.
- **Load fails.** On another device the file answers 503. The page says `This drawing can’t be loaded right now. Trying again…`. Dragging on the canvas saves nothing.
- **File is back.** The drawing appears by itself and the message goes.
- **Recolour elsewhere.** The other device makes the shape red. After a reload this device shows red, and stays red on the server after its own next save.

## Gotchas

- Clicking `Selection` while it is active switches to the lasso, and a click then selects nothing.
- An empty shape is selected by its edge, and another device may have scrolled. Use `edge()`.
- Another save means another `sceneFileId`. `sceneHash` does not change for a colour or a small move, by design.
- A drawing nobody reloads does not follow another device live. Reload before looking. Drawing on without a reload makes a second drawing; that is [Two devices](./two-devices.md).
