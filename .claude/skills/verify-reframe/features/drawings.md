# Drawings

A person keeps several drawings, moves between them and removes the ones they no longer need, without losing what they just drew.

## Sub-features

- `drawings-rename` changes a name.
- `drawings-new` opens an empty one.
- `drawings-switch` saves the one that is left, at once.
- `drawings-delete` asks first, then opens the latest one that is left.
- `drawings-rescued` lists work that got its own drawing, just below the one it came from. See [Two devices](./two-devices.md).
- `drawings-duplicate` copies the open one (☰). *Not driven.*
- `drawings-limit` stops at 10 per person. Rescued work may go past that, up to 20. Driven by `two-devices`, up to 11.

## How to get to it (user POV)

- The button with the drawing's name, top right, opens the list on the left.
- ☰, top left, opens the same list, and has rename, duplicate and delete for the open drawing. *Not driven.*

## Driving it with drive.mjs

Preconditions: the baseline.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs drawings`.

- **Rename.** In the list, `Rename Untitled`, type `First`, `Rename`. The row in `projects` has the new name.
- **New.** `New drawing` opens another address with an empty canvas.
- **Draw and switch.** Draw, then choose `First` within 1.5 s. It opens without the shape, and the one that was left has a `sceneFileId`.
- **Come back.** Choose `Untitled`. The shape is there.
- **Delete.** `Delete Untitled` offers `Delete` and `Keep`. After `Delete`, `First` is open and the row is gone, also 3 s later.

## Gotchas

- The pencil and the bin show when the pointer is on the row. Hover first.
- `Keep` is also how a button in the toolbar begins. Match the whole name.
- Wait 3 s after a delete: a save that was under way must not bring the drawing back.
