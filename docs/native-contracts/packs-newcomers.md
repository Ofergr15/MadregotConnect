# /api/packs/{id}/newcomers

**מה המשתמש רואה:** מוביל הדבוקה רואה מי חדש בדבוקה, ושולח ברכה בלחיצה אחת, עם שורה אישית אם רוצים. החדש מקבל "ברוכים הבאים לדבוקה N" בתיבה ובהתראה.

- **Flag:** `pack_leader_welcome` (default off), resolved for the leader. Off → `404 { code: "feature_off" }`: hide the section.
- **Auth:** bearer. The CURRENT leader of this pack (`pack_leaders`) and nobody else. Staff who do not lead it get 403 too.
  With no leader set, nobody sees it. An admin sets one with `POST /api/packs/{id}/leaders` (`packs-leader-assign.md`, flag `pack_leader_status`).
- **Packs:** the club's packs 1, 2 and 3. Any other group, or one of under-21s only, → `404 not_found`.
- `GET /api/packs/mine` says which packs the caller leads (`role: "leader"`); ask only for those.

## GET → 200

```json
{
  "pack": { "id": "uuid", "name": "Group 2", "groupIndex": 2 },
  "newcomers": [{ "athleteId": "uuid", "firstName": "נועה", "avatarUrl": null, "since": "2026-12-23T09:00:00Z" }],
  "text": { "title": "ברוכים הבאים לדבוקה 2", "body": "מאת דנה כהן" },
  "lineMax": 140,
  "notify": false
}
```

- Newest first: let in to the club, or moved into this pack by staff, in the last 14 days, and not welcomed yet (by any leader).
- Not listed: a pack somebody picked for themselves later, under-21, test accounts, who is not approved or was removed, and who
  staff marked as paused or injured. The answer does not say why somebody is missing.
- `text` is what goes out with no personal line. With one, the body is `"<leader>: <line>"`. It is sent in the receiver's language.
- `[]` = read, and nobody is new: hide the section.

## POST `{ athleteId, line? }` → 200 `{ ok: true, athleteId }`

`line`: one line of up to `lineMax` characters after trimming, no links, addresses or phone numbers. Once per person and pack, ever: there is no
second welcome and no taking it back. In the receiver's quiet hours the inbox has it now and the push goes in the morning.

## PATCH `{ notify: boolean }` → 200 `{ notify }`

The leader's own switch: one push when somebody joined (09:00-20:59 Israel, never in their quiet hours). Off until switched on.

## Errors (`{ error, code }`)

| status | code | show |
|---|---|---|
| 400 | `line_too_long` / `line_has_link` | under the field: up to 140 characters / no links or phone numbers |
| 400 | `bad_request` | a bug in the request |
| 403 | `forbidden` | not this pack's leader (any more), or a write in view-as: hide the section |
| 404 | `feature_off` / `not_found` | hide the section |
| 409 | `already_welcomed` | "כבר נשלחה ברכה", take the row off |
| 409 | `not_new` | the person left the list meanwhile: load again |
| 409 | `in_progress` | somebody is sending it right now: load again, no error |
| 503 | `not_known` | "לא ידוע אם הברכה נשלחה". Take the row off; it comes back by itself after 6 minutes if nothing arrived |
| 500 | `internal` | not read or not known: "לא הצלחנו לטעון" + retry, never "nobody new" |
