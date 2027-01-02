# Interview

A person asks for a prompt, gives their own model key, and answers a few questions about the drawing. The journey goes up to the start; the questions need a key that costs money.

## Sub-features

- `interview-example` puts an example drawing on an empty canvas.
- `interview-key` asks for a key and says whose it looks like.
- `interview-start` can start once there is a key and a drawing.
- `interview-open-twice` makes a change to the drawing once when the interview is open on several pages. See [Two devices](./two-devices.md).
- `interview-two-devices` keeps a half-typed answer when a newer drawing arrives. See [Two devices](./two-devices.md).
- `interview-answers` asks questions and writes the prompt. *Not driven: needs a paid key. `pnpm eval` tests the questions themselves.*

## How to get to it (user POV)

- `Generate prompt`, top right, or Ctrl/⌘+Enter. *The keys are not driven.*
- The key can also be set from the avatar, bottom left. *Not driven.*

## Driving it with drive.mjs

Preconditions: the baseline. No real key, here or anywhere near it.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs interview`.

- **Example.** `Load an example drawing` fills the canvas.
- **Open.** `Generate prompt` opens the panel, which says `Bring your own model`.
- **Key.** A made-up key that begins with `sk-ant-` gives `Looks like an Anthropic key.`
- **Save key.** `Start the interview` is there and can be clicked within 4 s.
- **Privacy.** The key is in no row of `projects` or `interviews`.

## Gotchas

- `Start the interview` is off, with `Draw something first.`, until the drawing was saved once, about 1.5 s after the last change.
- Do not click it with the made-up key: that sends a request to the real provider.
- The button's label for a screen reader is `A short interview, then a prompt for your coding agent`, not `Generate prompt`.
