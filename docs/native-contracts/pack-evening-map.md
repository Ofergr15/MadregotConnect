# The pack's evening on one map (R52)

`GET /api/packs/:id/evening-map`, switch `native_pack_evening_map` (off). No parameters: the server picks the evening.
Before it can open: migration 469, `route_area_cut` on for the whole club, and `ROUTE_AREA_KEY` in Vercel. Without the last two it answers 404.
The switch counts only for the whole club: a row for one person or one group does not open it.

The server makes the map once an evening, at 21:30, from the runs it has by then. Nothing is added afterwards; a name or the lines can only go.

```json
{
  "date": "2026-12-29",
  "packId": "…",
  "asOf": "2026-12-29T21:30:00+02:00",
  "showUntil": "2026-12-30T16:00:00+02:00",
  "lines": [[{ "lat": 33.0123, "lng": 33.5021 }, { "lat": 33.0127, "lng": 33.5022 }]],
  "runners": [{ "name": "…", "avatarUrl": null, "km": 7 }]
}
```

- `lines` and `runners` both empty: before 21:30, or no map this evening. The same answer for nobody and for one, two or three people, and before the migration.
- `lines` empty with `runners`: the list without a map. Say no reason.
- `lines` is one mixed list of pieces, by place. Draw each piece alone; never join two. A point is every 50 m, four digits.
- `runners` is by name. `km` is whole, or null. There is no id, so a name or a line opens nothing.
- `lines` can become empty during the evening after it had some (a run in it was hidden or deleted, somebody left, a block). Draw what came last;
  do not keep the earlier ones.
- `asOf` is always 21:30 of that evening, also before it: until then nothing is there. Ask once after it, and again when the screen opens. After `showUntil` do not show a saved copy.

| status | code | meaning |
|---|---|---|
| 404 | `feature_off` | the switch or the hidden areas are off, or this viewer (staff too) is not known to be 21. Hide the card. |
| 403 | `not_member` | not in this pack and not staff, or no such pack. Hide the card. |
| 503 | `unavailable` | something was not read. "The map did not load", try again. No name is in the answer. |

`Cache-Control: private, no-store`. Staff get exactly what a member gets.
