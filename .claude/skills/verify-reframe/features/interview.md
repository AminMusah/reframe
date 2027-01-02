# Interview

A person asks for a prompt, gives their own model key, and answers a few questions about the drawing. The interviewer may change the drawing. Journeys that answer use the scripted interviewer, so they need no paid key.

## Sub-features

- `interview-example` puts an example drawing on an empty canvas.
- `interview-key` asks for a key and says whose it looks like.
- `interview-start` can start once there is a key and a drawing.
- `interview-answers` answers, gets a box, and keeps a redrawn flow.
- `interview-slow-upload` makes two changes at once while every upload takes 9 s.
- `interview-draw-after-undo` keeps what is drawn right after `Undo`, which is still offered after the panel was closed.
- `interview-go-back-question`, `-edit` and `-redraw` change an earlier answer, after which the interviewer wants the same change again, in the same words and in others. The first one was undone, deleted by hand, or is still there.
- `interview-went-on` goes on from a change that is not saved yet, while another device draws.
- `interview-redraw-newer` draws on another device while a flow is being redrawn.
- `interview-ways-on` looks for something to press where there was nothing: no key on this device, an answer being changed that is gone, a redraw under way, a change before the first question.
- `interview-right-click` starts, follows and changes the drawing after a right click.
- `open-drawing-with-change` opens a drawing that holds a change, which saves nothing.
- `interview-open-twice` makes a change to the drawing once when the interview is open on several pages. See [Two devices](./two-devices.md).
- `interview-two-devices` keeps a half-typed answer when a newer drawing arrives. See [Two devices](./two-devices.md).
- `interview-prompt` writes the prompt at the end. *Not driven: needs a paid key. `pnpm eval` tests the questions of a real model.*

## How to get to it (user POV)

- `Generate prompt`, top right, or Ctrl/⌘+Enter. *The keys are not driven.*
- The key can also be set from the avatar, bottom left. *Not driven.*

## Driving it with drive.mjs

Preconditions: the baseline. No real key, here or anywhere near it.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs interview interview-answers interview-slow-upload interview-draw-after-undo interview-right-click open-drawing-with-change`. It takes about three minutes. Then `interview-go-back-question interview-go-back-edit interview-go-back-redraw interview-went-on interview-redraw-newer interview-ways-on`, about six.

- **Example.** `Load an example drawing` fills the canvas.
- **Open.** `Generate prompt` opens the panel, which says `Bring your own model`.
- **Key.** A made-up key that begins with `sk-ant-` gives `Looks like an Anthropic key.`
- **Save key.** `Start the interview` is there and can be clicked within 4 s.
- **Privacy.** The key is in no row of `projects` or `interviews`.
- **Answer.** `Customers` is pressed. `Shop` is in the drawing at once, and the interview goes on by itself after a change without a question.
- **Redraw.** Two boxes appear with `Keep it`. After that `Stock` comes without a question and `Till` with the next one. The interview is about the version the server has.
- **Slow connection.** Both changes are on the canvas within 2 s of their question, and in the end on another device.
- **Undo.** `Shop` is gone at once. A shape drawn right after it is there on another device.
- **Going back.** Point at an answer in the list and press `Change`. The change is made once more, with `Undo`, and is on another device too.
- **Went on.** The newer drawing takes the place of this one, with the message and the link. The change is in `… (other version)`.
- **Redraw and a newer version.** The model is asked once. The flow is in the newer version, and `Undo` takes only the flow away.
- **Right click.** The page starts an interview, follows another device, and makes a change.
- **Only open it.** The row keeps its file, also when the stored drawing lacks what the canvas fills in (`index`).

## Gotchas

- `Start the interview` is off, with `Draw something first.`, until the drawing was saved once, about 1.5 s after the last change.
- Do not click it with the made-up key: that sends a request to the real provider.
- The button's label for a screen reader is `A short interview, then a prompt for your coding agent`, not `Generate prompt`.
