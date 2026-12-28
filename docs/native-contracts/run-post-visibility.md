# Who sees a run's post: `PATCH /api/feed/items/{id}`

**מה המשתמש רואה:** ריצה שסומנה "Only You" בסטראבה מגיעה כ"רק אני", ושמירת כיתוב לא פותחת אותה למועדון.

Author only. No new route, no flag.

## Sending

```json
{ "visibility": "club", "visibilityChosen": true }
```

- Send `visibility` only when the runner moved the control, and always together with `visibilityChosen: true`.
- **A build that turns `RunPostRules.onlyMeEnforced` on must send `visibilityChosen: true`.** Without it the server
  ignores `club` / `group` while the post is private and still answers 200 with the rest of the save applied, so the
  runner could never open the post again from the app. (Old website tabs send `club` on every save; this is what stops
  them.)
- `private` is always accepted.
- A chosen value is the member's: a later Strava sync never makes that post more visible.

## Reading

`GET` and `PATCH /api/feed/items/{id}` return `item.visibility` (`club` | `group` | `private`) to the post's **author
only**. It is absent for everyone else and on every other feed read, so decode it as optional. Set the control from it.

A run can turn private, or open again, without the app: Strava's "Only You" is followed (`src/lib/strava/privacy.ts`,
migration 463). Read the item again when the editor opens.

## `visibilityEnforced` (switch `only_me_everywhere`, off)

With the switch on, both answers also carry `item.visibilityEnforced: true` beside `visibility`, to the author only. With
it off the key is absent. It says that a run marked "רק אני" also stays out of these, for everybody but its runner and
staff: the club record boards (`/api/club/records`, `/podium`, `/api/records/champions`), the best time on the pack page and
on a teammate's run page, the records on a teammate's profile (`/api/athletes/{id}/stats`: `prs`, `prHistory`, `prYearBests`,
`prExcluded`), the records of one run (`/api/athletes/{id}/records/run/{activityId}`, `instead` included), race results, and the
record cards in the feed. The runner's next best run takes its place on the
boards. Opening the run again brings everything back; nothing is written or deleted for it.

A second copy of the run from another source (Garmin and Strava) goes with it, everywhere the run itself is not shown: the feed
and its card, likes, comments and kudos, the run page (`/api/activities/details`, `stream`, `analysis`, `records/run/{activityId}`:
the same `404` as a missing run), the profile's runs, search, and the club's today. No mark is written on the copy.

For everybody but the runner and staff, also with the switch on:

- `/api/athletes/badges`: `context` comes without `activityId`, `date` and `seconds`. `awardedAt` stays.
- `/api/athletes/prs`: `clubRank` is the place on the table the caller gets, and `null` when the marks could not be read.
- `/api/records/progress`: `squad` is counted without marked runs, and `null` when the marks could not be read.
- `/api/birthday-year` of another member: the whole year is counted without marked runs and their copies (its km too), and what the admin
  prepared for the run of the year (`momentSeconds`, `momentTitle`, its photo) comes only when that run is the one shown.
- `/api/runs/meetups/group-runs`: a second copy of a marked run is not on the card, as the run itself already is not.

Km totals everywhere else still count the run (the owner's decision), and the time of the race itself (chip, organizer, live tracking)
stays in the race results.

When the marks could not be read, nobody gets another member's run by mistake:

| answer | what it says |
|---|---|
| `/api/club/records`, `/podium`, `/api/records/champions` | `503 { error, code: "unavailable" }`: keep the board on screen and show the usual line |
| `/api/feed` | `500`: keep the feed on screen |
| one post by id (`/api/feed/items/{id}`), of another member | `500`: the usual error line, not "deleted" |
| the run page, of another member | `404`, as a missing run; asking again asks again |
| `/api/pack-page`, race results (`/results`, `/results-v2`), `/api/athletes/{id}/stats` (with no list of runs), `/records/run/{activityId}` | `200` with `"missing": ["marks"]`: other members' times that depend on it are `null` or left out because they were not read |
| `/api/birthday-year`, of another member | `200`: the year as it is, with `bests` empty and `longest` and `moment` `null` |
| `/api/runs/meetups/group-runs` | `200` with no cards and `"missing": ["marks"]` |

`missing` is absent in every other case, so decode it as optional.

Before the switch goes on for the whole club: `feed_items.visibility` has no index, and the boards look for the marked posts
in every answer. That is a migration, and it is not part of this change.
