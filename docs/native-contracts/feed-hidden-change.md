# Hide or show stats on a post: `hiddenChange` in `PATCH /api/feed/items/{id}`

**מה המשתמש רואה:** נתון שהוסתר במכשיר אחד לא חוזר להופיע כששומרים במכשיר אחר.

Author only, like the rest of this route. No new route, no flag, no migration.

`hiddenFields` replaces the whole list. A list that was read earlier then undoes a hide that was made elsewhere meanwhile.
`hiddenChange` says only what changed, and the server applies it to the list as it is stored at that moment.

## Does this server know it

`GET` and `PATCH /api/feed/items/{id}` answer the post's author with `item.hiddenChangeKnown: true`. The key is absent for everyone else
and on a server that does not know `hiddenChange`, so decode it as optional.

- `true`: send `hiddenChange`.
- absent: send `hiddenFields`, as before. Never send `hiddenChange` then: an older server ignores it, and answers `200` when something else
  was saved with it, `400` ("Nothing to update", no `code`) when nothing was.

The proof after a save: only an answer to a `hiddenChange` that was applied has `hiddenFields` at its top level.

## Sending

```json
{ "hiddenChange": { "hide": ["pace"], "show": ["calories"] } }
```

- Both lists are optional; together they hold at least one value.
- The values are those of `hiddenFields`: `calories`, `heart_rate`, `pace`, `power`, `weights`. Another value is a `400`: it is not skipped in
  silence, as it is in `hiddenFields`.
- The same value in both lists is a `400`.
- `hide` of what is hidden already, or `show` of what is not, changes nothing and is a `200`. So the same save can be sent again.
- It can go with `body`, `tag`, `visibility`, `media` and `activityName`. Not with `hiddenFields`.

## The answer

```json
{ "item": { "id": "…", "visibility": "club", "hiddenChangeKnown": true, "…": "…" }, "hiddenFields": ["heart_rate", "pace"] }
```

`hiddenFields` is the final list as it is stored: set the switches from it. It may hold a value that the app does not know: skip it, and do not
send it back.

| status | `code` | what it means |
|---|---|---|
| 400 | `hidden_both` | `hiddenFields` and `hiddenChange` in one save. Nothing was saved |
| 400 | `bad_request` | `hiddenChange` is not as above. Nothing was saved |
| 403, 404 | | as for every save of a post |
| 409 | `conflict` | the post was changed twice while it was being saved. The list was not changed: read the post again and send the same change. `activityName`, and a `visibility` without `visibilityChosen`, may have been saved; sending them again is harmless |

## How it is written

One write, only over the `payload` that the new list was worked out from. When the post was changed in between, the server reads it once more
and tries once more. A `hiddenFields` save of an older app has no such condition: it still replaces the list.
