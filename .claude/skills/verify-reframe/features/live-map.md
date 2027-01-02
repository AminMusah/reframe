# Live map

`pnpm map <folder>` shows a codebase as a diagram that follows the code while it changes. It works in development only.

## Sub-features

- `map-open` shows the services and databases of a project.
- `map-tables` shows the tables in a database and the fields of a table.
- `map-follow` shows a change in the code by itself and marks it.
- `map-seen` takes the marks away. *Not driven.*
- `map-corrections` renames and hides boxes, and undoes that. *Not driven.*
- `map-gaps` says what could not be read. *Not driven here; `packages/codemap/test/` covers what it says.*

## How to get to it (user POV)

- Run `pnpm map <folder>`. It opens the browser.
- A map that is open is also in the list of drawings, as `<name> (live map)`. *Not driven.*

## Driving it with drive.mjs

Preconditions: the baseline. The project is a copy of `fixture-shop/`, so no real project is read or changed.

Run `node .claude/skills/verify-reframe/scripts/drive.mjs live-map`.

- **Open.** The map says `Live` and has a PostgreSQL box.
- **Tables.** Double-click the box. `orders` and `users` are there.
- **Fields.** Click `orders`. The panel on the right lists `total` and `user_id`.
- **Change the code.** A table `coupons` is added to `src/schema.ts`. Within a second or so it is on the map, without a reload, and the bar counts the change.

## Gotchas

- The address has a token after the `#` that is made anew each time. Take the address from the program's output, and keep the part after the `#` out of reports.
- Always pass `--no-open`, or it opens the person's own browser.
- Pass `--store` with a folder of the instance, or it writes to the person's own maps in `~/.reframe/maps`.
- The boxes are on a canvas, so the accessible text does not have them. Read positions from `window.__reframeMap`, and click for real.
- Whether the right tables are found in all kinds of projects is not proven here: that is `pnpm corpus`.
