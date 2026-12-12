# Writing another client (an Obsidian plugin, a script)

A client of the sync server is anything that signs in like the apps do and
then syncs rows. There is no separate API: a plugin talks to the same
endpoints, with the same rows, as the Windows app, the iPhone app and the web
version. This page is what such a client has to know. The source of truth is
[`src/shared/schema.ts`](../src/shared/schema.ts) (the data model and
`SYNC_PROTOCOL`) and [`server/src/index.ts`](../server/src/index.ts).

Everything is JSON over HTTPS. The server sends `access-control-allow-origin: *`
and allows the `authorization` and `content-type` headers, so `fetch` works from
Obsidian (desktop and mobile) as well as from its `requestUrl`.

## 1. Check the server

```
GET /v1/health
→ { "ok": true, "version": "0.26.0", "protocol": 3, "accounts": true, "calendars": true, "google": false }
```

`protocol` is the sync protocol (`SYNC_PROTOCOL`). An entity listed in
`ENTITY_SINCE` (schema.ts) exists on a server only from that protocol on:
`duties` needs 3. Servers set up from the published image update themselves.

## 2. Sign in: a device key

```
POST /v1/login   { "username": "patrick", "password": "…", "device": "Obsidian" }
→ { "token": "vt_…", "me": { user, spaces: [{ id, name, role, members }], devices, … } }
```

- The token is a **device key**: keep it (Obsidian: the plugin's data), send it
  as `authorization: Bearer vt_…` from then on, and never the password again.
- `device` names the key in the apps (Settings → Sync → the account → Devices),
  where it can be removed. A removed key answers 401: sign in again.
- `GET /v1/me` lists the spaces again (a space added, a member removed).
- `POST /v1/logout` (with the key) removes this key.
- Wrong passwords are throttled per username.

The server's own `VITRO_TOKEN` also syncs the first space (`POST /v1/sync`, no
space in the path), as the apps did before accounts. A plugin should use an
account instead.

## 3. Sync a space

Each space has its own lists, sections, tasks, settings and rotation jobs.

```
POST /v1/spaces/<space id>/sync
{ "since": <cursor>, "changes": { "tasks": [row, …], "lists": [ … ] } }
→ { "cursor": 1234, "changes": { "lists": [ … ], "tasks": [ … ], … }, "server": { "protocol": 3, "version": "0.26.0" } }
```

- **Cursor.** Start with `since: 0` (everything), then send the `cursor` of the
  last answer. Every accepted write gets the next number of one sequence, so the
  answer holds every row changed since then, your own included.
- **One call does both.** Your changes are written first, then everything newer
  than `since` comes back, in the same transaction.
- **Last write wins per row, by `updated_at`** (milliseconds). A write whose
  `updated_at` is not newer than the stored row's is ignored. Set it to
  `Date.now()` on every change.
- **Rows may be partial.** A new row takes the defaults for what it leaves out;
  a known row keeps every field the incoming one leaves out. So an update can
  be `{ "id", "updated_at", "title" }` alone, and a new task can be
  `{ "id": crypto.randomUUID(), "updated_at", "title", "list_id" }`.
- **Answers are whole rows**, every column.
- **Fields of your own survive.** A field the server has no column for is kept
  with the row (in `extra`, at most 32 KB per row) and comes back merged into
  it; the apps keep it when they change the row, because a field missing from a
  write keeps its value. A plugin can mark its tasks this way, say
  `"obsidian": "Projects/Paper.md#^a1b2"`.
- **Deletes are soft.** `deleted: 1` is in the trash (the apps can restore it),
  `deleted: 2` is deleted for good (its text cleared). The row stays, so the
  deletion reaches every device. Never drop a row to delete it.
- Ids are free text up to 200 characters; the apps use UUIDs. Make them once and
  keep them, so a retried call cannot add a task twice.

## 4. The rows

Columns, in order, from `ENTITIES` in schema.ts. Every row also has `id`,
`updated_at` and `deleted`.

| Entity | Columns |
|---|---|
| `lists` | `name`, `color` (`#rrggbb`), `parent_id` (a sublist's parent), `position`, `view_mode` (`list`/`kanban`/`timeline`), `group_by`, `sort_by`, `collapsed` |
| `sections` | `list_id`, `name`, `position`, `kind` (`""` a section; `rotation` or `description`: a module), `config` (a module's JSON) |
| `tasks` | `list_id` (null: the Inbox), `section_id`, `parent_id` (a subtask's task), `title`, `notes`, `priority`, `status`, `start_date`, `start_time`, `end_date`, `end_time`, `deadline_date`, `deadline_time`, `completed_at`, `position`, `pinned`, `created_at`, `repeat`, `horizon` |
| `settings` | `value` (the id is the key: view preferences, `sidebar:hidden`, fonts, …) |
| `duties` | a rotation's jobs: `module_id`, `title`, `position`, `every`, `unit`, `turn`, `due`, `last_done`, `last_by`, `undo` |

What the task fields mean:

- **Dates are floating local values**: `YYYY-MM-DD` and `HH:MM`, the same wall
  clock on every device, no time zone. `start_*` is the planned date (when it
  happens, or when to work on it), `end_*` its end (a span, or a time range),
  `deadline_*` when it must be done.
- `status`: 0 open, 1 done, 2 won't do. `completed_at`: milliseconds.
- `priority`: 0 none, 1 low, 2 medium, 3 high.
- `notes`: markdown, one line per block (`#`, `-`, `1.`, `>`, `**bold**`,
  `*italic*`, `~~struck~~`, `<u>u</u>`, `[label](link)`). A link to a Google Maps
  search is shown as a place. `obsidian://` links open the vault (see
  `APP_SCHEMES` in `src/lib/markdown.ts`): a plugin can link a task back to its note.
- `repeat`: an RRULE as `src/lib/repeat.ts` writes it, for example
  `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH`, with `UNTIL=YYYYMMDD` or `COUNT=n`,
  `X-FROM=DONE` (the next one counts from the day it was done) and
  `EXDATE=YYYYMMDD,…` (single occurrences left out). Completing a repeating task
  in an app moves its dates on to the next occurrence and adds a done copy.
- `horizon`: `week:<that week's Monday>` (This Week) instead of a date.
- `position`: the order within a list (ascending); any number works. The apps
  give a new task the highest position plus one.

## 5. Being a good client

- Sync when something changed and every few minutes otherwise; the apps also
  sync when they come to the front.
- Send only rows you changed. Keep the cursor per space.
- Keep what you do not understand: write back only fields you mean to change.
- Linked calendars are the server's own work (Settings → Calendars, see the
  README): their tasks arrive like any other rows.
