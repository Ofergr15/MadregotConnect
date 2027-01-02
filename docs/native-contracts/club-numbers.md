# The club in numbers

`GET /api/club/numbers`, any signed-in member. The screen is behind `native_club_numbers` (off, needs `native_club_tabs`); the route reads no switch.

| parameter | |
|---|---|
| `period` | `week` (default) or `month` |
| `month` | `YYYY-MM`, this month or up to 12 back. Without it: this month |
| `week=plan` | the week is Sunday to Saturday, and the answer says `weekStartsOn: "sunday"`. Without it Monday to Sunday |

```json
{
  "period": "month", "today": "2027-01-14", "from": "2027-01-01", "to": "2027-01-31",
  "older": "2026-12", "newer": null,
  "totalKm": 1308, "compareKm": -281, "unplacedKm": 0,
  "groups": [
    { "key": "club", "members": 30, "km": 1010, "columns": [{ "key": "pack1", "km": 420 }, { "key": "pack2", "km": 360 }, { "key": "pack3", "km": 230 }] },
    { "key": "academy", "members": 9, "km": 298, "columns": [{ "key": "teams", "km": 190 }, { "key": "online", "km": 108 }] }
  ],
  "days": [{ "date": "2027-01-01", "km": 90, "club": 70, "academy": 20, "columns": { "pack1": 30, "pack2": 25, "pack3": 15, "teams": 12, "online": 8 } }],
  "busiestDay": "2027-01-09",
  "podium": [{ "id": "…", "name": "…", "avatarUrl": null, "column": "pack1", "km": 92.4, "rank": 1, "mine": false }],
  "mine": { "group": "club", "column": "pack2", "km": 44, "rank": 5, "of": 11, "gapKm": 9, "bars": [{ "km": 71.2, "mine": false }] }
}
```

- `pack4` (the club's fourth pack) is a column, in `groups` and in `days`, only when somebody is in it.
- Km of groups, columns, days and the total are whole and add up: total = both groups + `unplacedKm` (members with no pack; say it only above 0).
- An academy member counts in the academy only, also with a pack. No track chosen = `teams`.
- `days` holds every day of the period, oldest first, the coming ones with 0.
- `compareKm`: this period minus the one before it, both up to the same day. Null for a month that is over, and when the one before has no km.
- `podium`: up to three, most km first. Equal km share a `rank`. `column` is null without a pack or track. Empty before anybody ran, and for a test account or a U21 youth. Whoever left the boards is never there.
- `mine` is null for somebody with no pack and no track, and for a test account or a U21 youth (who get 0 everywhere).
- `mine.rank` and `gapKm` are null before the first run of the period; `gapKm` is null in first place too. Equal km share a place.
- `mine.bars`: everybody in the same pack or track, first place first, 0 km too, no names. Whoever left the boards is not there for others.

400 `bad-period`: an unknown period, or a month that can't be opened. 500: a read failed; keep the last answer on screen.
