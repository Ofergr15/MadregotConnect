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
