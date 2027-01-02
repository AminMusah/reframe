# Reframe verification map

What a person can do in Reframe, and how to prove that it works. Read this first, then the file of the feature you touched.

## Baseline preconditions

- `node .claude/skills/verify-reframe/scripts/instance.mjs launch` ended with `ready:`.
- `… instance.mjs doctor` passes. It fails when the source changed since `launch`.
- Each journey starts with a new guest who has one empty drawing called `Untitled`.
- Only drive the instance that `launch` started, never the app on port 3000.

## Driving conventions

- Use titles, labels and visible text, as in `scripts/browser.mjs`. Positions are only for the canvas itself.
- Wait for what a person would wait for (`poll`), not for a fixed time.
- Prove a change with a second view: the database or another device.

## Proof and skip reporting

- Proof is in `.verify/<time>-<feature>/`. Name the feature and its folder in the report.
- A step that could not be reached is a failure with its reason, never a pass by another way in.
- Say which ways in and which sub-features were not driven. Those marked *not driven* have no journey yet.

## Features

- [Draw and save](./save-drawing.md): drawing, saving by itself, reload, another device.
- [Two devices](./two-devices.md): one drawing open in two places or tabs: the other one follows, two versions are both kept, also during an interview.
- [Drawings](./drawings.md): rename, new, switch, delete.
- [Keep work safe](./keep-work-safe.md): failed saves, drawings that do not load, changes from another device.
- [Interview](./interview.md): the example, the key, answering, changes to the drawing, Undo, sketches. What a real model says needs a paid key.
- [Live map](./live-map.md): a project as a diagram that follows its code.

Not mapped yet: signing in and deleting the account (avatar, bottom left), ☰ for export, tidy up and Mermaid, and the phone layout.
