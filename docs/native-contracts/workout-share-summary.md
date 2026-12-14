# Workout share: the card's `workout` line

Native: `r-workout-share` (`WorkoutShare.parse`, `WorkoutShare.Summary`), flag `native_workout_share`.
Server: on top of PR #463 (`lib/workout-shares`). The flag gate is unchanged: off → every route is `404 feature_off`.

Every `WorkoutShare` (in `POST /api/workout-shares`, `GET /api/workout-shares`, `POST /api/workout-shares/:id/respond`)
now carries:

```json
"workout": { "title": "8×400 מ׳", "sub": "9.5 ק״מ" }
```

or `"workout": null` when it can't be named.

| share | `title` | `sub` |
|---|---|---|
| plan day `{weekStart, day}` | the workout's name on that day in the **club** week (`weekly_plans`, `athlete_id IS NULL`), in the sender's pack lane for that date (`loadPackLanes`) | planned distance (`workoutDistanceMeters`), `"9.5 ק״מ"` |
| activity | the run's name, else `ריצה` | its distance |

`null` = no club plan that week, a rest day, the activity is gone, or the activity is not the sender's own.

What is never in it: a pace, a time, a heart rate, anything from the track, or a trainee's personal week
(a personal academy week is never read for this). The app keeps its fallback (`אימון מהתוכנית` / the day) for `null`.

Cost: at most three reads per page (club weeks named, the activities, the senders' pack lanes), best effort:
a failed read leaves `workout: null` and the share still answers.
