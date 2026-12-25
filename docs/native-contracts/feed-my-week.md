# GET /api/feed/my-week

**מה המשתמש רואה:** בראש הפיד כרטיס "השבוע שלי": האימון של היום לדבוקה שלי, למה המאמן נתן אותו, ושני האירועים הקרובים.

"השבוע שלי" — the card at the top of the feed (T124, Roi 12.12 item 5): this week's workouts
for the caller's own pack, today's one picked out, the coach's note on each, and the next two
club events.

- **Flag:** `feed_my_week` (default off), resolved for the caller's athlete row. Off, or a
  caller with no athlete row → `404 { code: "feature_off" }`. Hide the card on 404.
- **Auth:** `Authorization: Bearer <supabase jwt>`; any verified club member.
- **Scope:** own pack only. The pack is read from the caller's athlete row; no query params are
  read (a `packId`/`athleteId` in the URL is ignored).
- **Week:** plan week = Sunday (`weekStart`); from Saturday 20:00 Israel it is next week's (`getDisplayWeekStart`, like השבוע; Q-208). Compare `date` strings, never `dayOfWeek`
  against the device's weekday — after Saturday evening the app may show next week elsewhere,
  but this route always answers the week containing Israel's `today`.

## Request

`GET /api/feed/my-week`

## Response 200

```json
{
  "today": "2026-12-15",
  "weekStart": "2026-12-13",
  "pack": { "id": "uuid", "name": "קבוצה 2", "groupIndex": 2 },
  "hasPlan": true,
  "todayWorkout": {
    "date": "2026-12-15", "dayOfWeek": 2, "title": "8 × 400",
    "why": "לעבוד על קצב", "isToday": true
  },
  "days": [
    { "date": "2026-12-13", "dayOfWeek": 0, "title": "קל", "why": null, "isToday": false },
    { "date": "2026-12-15", "dayOfWeek": 2, "title": "8 × 400", "why": "לעבוד על קצב", "isToday": true }
  ],
  "events": [
    { "id": "uuid", "kind": "race", "name": "מרוץ", "date": "2026-12-20",
      "endDate": null, "startTime": "07:00", "location": "ת\"א" }
  ]
}
```

- `days`: only days that have a workout, Sunday first. Empty when `hasPlan` is false.
- `todayWorkout`: the entry of `days` with `isToday`, or `null` (rest day / no plan).
- `why`: the coach's note on the workout (the plan's `description`), trimmed; `null` if none.
- `pack: null`, `weekStart: null` = the caller is in no pack; `events` still filled.
- `events`: at most 2, still on from `today` (multi-day events count until `endDate`), date
  ascending, published only (drafts only for staff). `startTime` `HH:MM` or `null` = all day.
  `kind` ∈ race, camp, lecture, social, photo_shoot, sponsor, workout. Open details with
  `GET /api/events/{id}`.
- `eventsNotRead: true` (only then present): the events were not read, so the empty list is not "no events".

## Errors

| status | body | when |
|---|---|---|
| 401 | `{ error }` | no / bad session |
| 404 | `{ error: "not found", code: "feature_off" }` | flag off, or no athlete row |
| 404 | `{ error: "not found", code: "pack_unclear" }` | which of the week's lists is this pack's is not known (`lib/groups/pack-lane.ts`). Hide the card |
| 500 | `{ error, code: "internal" }` | server failure, also when the pack or the plan was not read |

## Native neighbour

`Features/Feed/FeedView.swift` — a card above the first feed item (next to
`Features/Feed/FeedHighlightBanner.swift`). Events open `Features/Events/EventPageView.swift`
via `Features/Events/EventsClient.swift`.

## Screen states

| state | show |
|---|---|
| loading | one card-height skeleton; never push the feed down after it loads |
| `pack: null` | events only, plus "עוד לא שובצת לדבוקה" |
| `hasPlan: false` | "התוכנית לשבוע הזה עוד לא פורסמה" + events |
| `todayWorkout: null`, `hasPlan: true` | "היום מנוחה" + the next day that has a workout |
| no events | omit the events row |
| error / network | hide the card (the feed is the screen; this is extra) |
| 404 | hide the card |
