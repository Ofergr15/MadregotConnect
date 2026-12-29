# The pack at the top of the feed: `/api/packs/{id}/pace-view`

Switch `pack_pace_view`: the whole club's, for an admin alone to turn on, **off by default**. Off = 404 `feature_off` from every route
here, and nothing else in the app changes. A row for one person or one pack opens nothing.

Drawing: `design/native-ux/feed-28-12-v2/` on `ops-plan` (`REVIEW-FINAL.md`, `notes.md`).
Code: `src/lib/packs/pace-view.ts`, `pace-range.ts`, `pack-cheer.ts`, `result-hidden.ts`. Tests: `src/__tests__/packPaceView.test.ts`.

| route | what |
|---|---|
| `GET /api/packs/{id}/pace-view?date=` | the card |
| `PUT /api/activities/{activityId}/pack-result` | "hide my result from the pack" / "show again", for one run |
| `POST` / `DELETE /api/packs/{id}/cheer` | "cheer the pack" and its undo |
| `GET` / `PUT /api/packs/{id}/pace-range` | the range, for the pack's leader and staff. No screen yet |

Every answer has `Cache-Control: private, no-store`.

## The card: `GET /api/packs/{id}/pace-view`

`?date=YYYY-MM-DD`, the runner's day. Today when left out; today and the six days before it, nothing else.
`state` picks the layout of the card, and when it is `ran`, `workout.kind` picks the one of the three.

### `rest`: the pack has no workout that day

```jsonc
{ "state": "rest", "date": "2026-12-28",
  "last": { "date": "2026-12-27", "name": "טמפו", "type": "tempo" },     // or null
  "next": { "date": "2026-12-29", "name": "6x1000", "type": "intervals" } }  // or null
```

`last` and `next` are of the published weeks alone, never a draft: the week of that day, the one before and the one after. null = there is
none in them. For "yesterday, 9 of 11 ran", ask this route again with `date=last.date`, when that is not more than six days back.

### `before`: there is a workout, and no run of the pack is seen yet

```jsonc
{ "state": "before", "date": "…", "workout": { … }, "last": { … }, "next": { … } }
```

The hour and the place are not here: the app has them in the next session of the feed (`feed-top.md`).

### `workout`, in `before` and in `ran`

```jsonc
{ "name": "טמפו",              // or null
  "type": "tempo",             // easy | long_run | tempo | intervals | … as in the plan
  "kind": "steady",            // "steady" | "repeats" | "distance": which layout
  "km": 10,                    // the whole workout, about; null when it is not known
  "target": { "minSec": 280, "maxSec": 290 },  // sec per km of the main part; null in "distance"
  "repeats": null }            // in "repeats": { "count": 6, "metres": 1000 }; metres null when written in time
```

`distance` is a long run, an easy one, a workout with no pace written, and a one-day session: nothing is said about pace. Word it by `type`.

### `ran`

```jsonc
{ "state": "ran", "date": "…", "asOf": "2026-12-29T18:15:00.000Z", "workout": { … },
  "size": 11,                  // the pack. A number only
  "ran": 9,                    // runs that the viewer finds in the feed, one for each person, with the viewer's own
  "notYet": 2,                 // size - ran. A number only: never write who
  "range": 10,                 // sec per km from the target that still count as in range that day; null in "distance"
  "steady": { … },             // one of the three, by kind; the other two are null
  "repeats": null,
  "distance": null,
  "you": { … },
  "cheer": { "people": 8, "given": 0 } }   // people = everybody in `ran` but the viewer
```

The count follows the feed: whoever ran and is in the viewer's feed is in `ran`, so two viewers can get a `ran` that differs. A cheer reaches
everybody who is counted: `cheer.people` is `ran` without the viewer (all of `ran` when the viewer is not in it). Take it as it comes.

**The three can all be null: too few people to name.** Then the card is the sentence and the number, and `you`. It does not say why.

`steady` (null under 6 people with a pace, the viewer among them):

```jsonc
{ "inRange": { "count": 6, "includesYou": true,  "people": [{ "athleteId": "…", "name": "…", "avatarUrl": null }] },
  "faster":  { "count": 1, "includesYou": false, "people": [{ "athleteId": "…", "name": "…", "avatarUrl": null, "sec": -12, "orMore": false }] },
  "slower":  { "count": 1, "includesYou": false, "people": [{ …, "sec": 30, "orMore": true }] },
  "noPace": 1 }                // inRange + faster + slower + noPace = ran
```

`repeats` (null under 6 people whose watch kept the repeats, the viewer among them):

```jsonc
{ "inRangeByRepeat": [8, 8, 7, 7, 6, 5],   // how many people were in range in repeat 1, 2, …
  "watches": 8,                            // of how many
  "groups": [ { "inRange": 6, "count": 3, "includesYou": false, "people": [ … ] },   // from the most down; an empty one is not there
              { "inRange": 5, "count": 3, "includesYou": true,  "people": [ … ] } ],
  "noRepeats": 1 }                         // the counts of the groups + noRepeats = ran
```

`distance` (`full` null under 4 people who ran all of it, the viewer among them; `less` is then null too):

```jsonc
{ "km": 195,                               // of everybody in `ran`, whole kilometres; null when ran is under 4
  "full": { "count": 9, "includesYou": true, "people": [ … ] },
  "less": 1 }                              // full.count + less = ran. A number only: never who, and never their km
```

- **The viewer is never in `people`.** `count` has them, and `includesYou` says so ("including you").
- `people` comes in the order to show: `faster` and `slower` from the smallest difference to the largest, the others by name. Keep it. Those with
  `orMore` are by name among themselves.
- `sec` is the difference from the target, below 0 = faster. At 30 or more it is 30 (or -30) with `orMore: true`: write "30 and more". The real
  number is not in the answer.
- `noPace` / `noRepeats` is one number for all the reasons together: the watch kept nothing, another workout, a pace that is hidden, a result that is
  hidden, somebody the card only counts. Write "N without a pace to show" and no reason. In `distance` they are in `less`.
- After hiding or showing, **do not change the numbers on the screen by hand**: read again. A number that moves at that moment tells who it was.
- In range: from the target's fast end less `range` to its slow end plus `range`. In repeats only the slow side counts: faster than the
  target is in range. The app does not work it out itself.

### `you`

```jsonc
{ "ran": true,
  "seenAs": "name",            // what the pack gets: "name" | "number" (counted, no name) | "none" (not in the numbers either)
  "result": { "group": "inRange", "sec": 0, "paceSec": 283 },   // steady. Their own real number, no "or more"
                               // repeats:  { "inRange": 5, "of": 6 }      distance: { "full": true }
                               // null = nothing to say: "you ran"
  "hide": { "activityId": "…", "hidden": false, "always": false } }
```

`ran: false` = no run of theirs came in that day: `seenAs`, `result` and `hide` are null. `result` is theirs alone and comes also when the pack does
not see it. `hide.always` = their pace is hidden by their own setting or on the run itself: that wins, so "show again" is not offered.

### Errors, for every route here

| status | code | when |
|---|---|---|
| 401 | | no session |
| 403 | `not_member` | another pack, an id that is not one of packs 1-3, a caller who is waiting, paused, removed or a test account |
| 403 | `not_open` | the caller is under 21, or their age is not known. The app shows nothing and does not say why |
| 403 | `view_as` | a write while an admin is viewing as a member |
| 400 | `bad_date` | not a date, in the future, or more than six days back |
| 404 | `feature_off` | the switch is off |
| 409 | `pack_unclear` | nobody can say which week is this pack's |
| 503 | `not_read` | something was not read. Never a shorter list, never "nobody ran" |

## Hide my result from the pack: `PUT /api/activities/{activityId}/pack-result`

`{ "hidden": true }` or `{ "hidden": false }` → `{ "activityId": "…", "hidden": true, "paceHidden": true }`. `activityId` is `you.hide.activityId`. Pressing twice is the same as once.

- Only the runner, for their own run: anybody else, staff too, gets 404 `not_found`. 400 `bad_body`. 503 `not_saved`: nothing changed, or it is not known; read again.
- It is this run alone. Hidden = in the numbers, without a name, **and the run's pace is hidden from others everywhere**: `pace` goes into `hiddenFields` of
  the run's card (and of its copies), which the feed, the run's page, sharing and the records go by already. The run itself stays in the feed. The runner
  still sees their own pace where they do today.
- `paceHidden` = is this run's pace hidden from others now, whoever hid it. Draw the run's own card by it, or read the card again.
- **Showing again takes back only what this hide set.** The card remembers it on the server; it is in no answer. `{ "hidden": false }` with `paceHidden: true` = the pace stays
  hidden because the runner hid it themselves: on this run before, on every run (`default_hidden_fields`), or in the run's hidden details after this hide.
  Then there is still no name in the pack, and `you.hide.always` is true. When it is not known who hid it, it stays hidden: a save of the run's details that sends the
  whole `hiddenFields` list with `pace` in it counts as the runner's own.
- 503 in the middle: the result stays hidden, and the same press again goes on from there.
- One hidden run of the day takes the person's whole day out of the names. Showing again clears that day's marks.

## Cheer the pack: `/api/packs/{id}/cheer`

`POST { "date": "…" }` → `{ "added": 7, "press": "2026-12-29T18:20:00.123Z", "people": 8, "given": 8 }`

- The ordinary cheer of the feed, from the viewer, on one run of everybody who is counted in `ran`, but the viewer: the longest of the day. The same run that the viewer could cheer alone.
- Whoever has a cheer from the viewer on that run already is skipped. A second press adds nothing: `added: 0, press: null`.
- Each person gets the notice of one ordinary cheer, and by the same rules may get none. Cheering again after an undo tells nobody a second time.

`DELETE { "date": "…", "presses": ["…"] }` → `{ "removed": 7, "people": 8, "given": 1 }`. Send the `press` of every answer that had one (up to 5). It takes off only what
those presses added; a cheer that was there before stays. Once the app forgot the `press` there is no undo for all, only for one run in the feed.

The button is "done" when `cheer.given === cheer.people` and `people > 0`. `people: 0` = no button.

## The range: `/api/packs/{id}/pace-range`

For a leader of that pack, and staff. Anybody else 403 `forbidden`. The runners get the day's range in the card.

`GET` →
```jsonc
{ "steady": 10, "repeats": 3,                                  // in force today, sec per km
  "next": { "from": "2026-12-30", "steady": 15, "repeats": 3 },  // saved and not started; or null
  "changed": { "at": "2026-12-29T18:00:00.000Z", "byName": "…" },  // the last save; null = never. byName null = not known any more
  "version": "…",                                              // or null; goes back as it came
  "limits": { "steady": { "min": 5, "max": 20 }, "repeats": { "min": 2, "max": 8 } } }
```

`PUT { "steady": 15, "repeats": 3, "version": "…" }` → the same shape. Whole numbers inside the limits, both of them, else 400 `invalid_range`; no `version` key = 400 `version_required`.
It starts **tomorrow**: today's workout and those before it stay by the range of their own day. Somebody saved since that version: 409 `changed`, with the
stored state in `current`, and nothing is written.

## The coach's note above the card

Not here. It is the pinned message: `GET /api/feed/pinned`, which the feed reads already.
