# Two devices

When one drawing is open in two places and changed in one, the other shows the change by itself. When it is changed in both before either knows, both versions are kept. The server decides: a save made from an older version never replaces a newer one, and becomes a drawing of its own.

## Sub-features

- `two-devices-follow` shows what the other device saved, without a message, and leaves the view and the selection as they are.
- `interview-open-twice` makes a change by the interviewer once, on the page that was answered on. The others follow. When that page is gone, another one offers it.
- `second-tab` opens a tab right after an edit, and closes one right after an edit.
- `two-devices-rescue` shows the newer drawing, and says in one line, with a link, where the work done here went.
- `two-devices-reopen` does the same for unsaved work that this browser still had from before.
- `two-devices-at-once` keeps both of two saves that arrive at the same moment.
- `two-devices-limit` keeps rescued work beyond the 10 drawings a person may make, up to 20.
- `two-devices-full` is at 20 drawings: it says that one has to be deleted, keeps the work in the browser, and saves it by itself once there is room.
- `two-devices-while-typing` waits with showing the newer drawing until a text on the canvas is finished. *Not driven.*
- `two-devices-interview` leaves the open panel as it is when the newer drawing arrives: a half-typed answer, the focus. A change by the interviewer waits for the newer drawing, and is made in that.

## How to get to it (user POV)

- Open the same drawing on two devices, or in two tabs. Draw on one and look at the other. For two versions, draw on both at once, or on one that has a slow or no connection.

## Driving it with drive.mjs

Preconditions: the baseline.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs two-devices two-devices-follow second-tab interview-open-twice two-devices-interview`. It takes about seven minutes.

- **Only look.** The second device has a shape selected and is scrolled. The first one draws; the shape appears on the second, whose view and selection stay. Undo there does nothing. For 12 s the row keeps its file: neither saves it again. Drawing on there goes on in the same drawing. While a shape is dragged, nothing is replaced; then both versions are kept.
- **The interview on three pages.** Two devices and a second tab; one is answered on. All three show one `Shop`, there is one drawing, no message and no banner, and that page offers `Undo`. The undo arrives on all.
- **A page that stops.** Its upload is held, it is reloaded, and the change is there once.
- **A device that is gone.** It is cut off and closed after the answer. After about 10 s the other one offers `Do it here`, and then the change is there once.
- **A second tab.** It is opened 0 to 0.9 s after an edit, four times: it shows the edit, and there is one drawing. A tab is closed right after an edit: the other one shows it within about 10 s.
- **Draw on both.** Uploads of the first device are held while it draws, and the second one saves first. `projects` gets a second row, `Untitled (other version)`, and the first row keeps its file.
- **See the newer one.** The first device now shows what the second one drew, and `This drawing was changed somewhere else too. Your version is saved as …`.
- **Follow the link.** It opens the other version. Together the two have all three shapes. Drawing on there makes no third.
- **Come back to unsaved work.** Uploads are cut off, a shape is drawn, and the page is left. The other device saves. Opening the drawing again shows the newer one, and the shape is in a drawing of its own.
- **At the same moment.** Both uploads are held and let go together. Every shape is in one of two drawings.
- **At the limit.** With 10 drawings the same happens again and there are 11, while `New drawing` is refused.
- **Files.** Every drawing has a file that exists, and none is shared.
- **No room.** Nine more rows make 20 drawings. The same again gives `No room to save this. Delete a drawing first.` One is deleted from the list, and within 10 s the work is in a drawing of its own.
- **Half an answer.** A question is open and its answer half typed while the save is held. The newer drawing arrives; typing goes on in the same box. The message can be pressed beside the panel and on a phone, where closing it leaves the panel and the answer. Undo does not bring the older drawing back.
- **A change by the interviewer.** It comes while work here is unsaved and the drawing was changed elsewhere. The panel says `Updating the drawing…`. Then it is made once, in the newer drawing, and the other version has only what was drawn here.

## Gotchas

- An open page follows within a second. For two versions, hold its uploads (`hold`) before it draws.
- Compare shapes by `id`. A drawing may open scrolled, so places differ per device.
- The older drawing stays until the newer one is loaded, and the message comes with the newer one. `poll`.
- The nine rows are put in the database with `add`.
- `projects` has the rows of every visitor of this instance. Use `drawingsWith(id)`.
- Without the rule, the second save wins and a shape is gone: put `saveScene` and the client files of `be085a0` in `app/` to see the journey fail.
