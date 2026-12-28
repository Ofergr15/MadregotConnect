# "Update the watches": what comes off (`GET` / `POST /api/watch/changes`)

Only with `detail=1` (GET) or a draft (POST), and only while `watch_second_workout` (off, admin-only) is on for whoever asks. Off, or not read: no `stays`
in the answer, and `removed` is as before.

`removed: [{ key, dayOfWeek, date, athletes, was, stays }]`

- `stays`: how many workouts stay on the watch that day, for the people this one comes off from. `0` = the day is left with none.
- `null` = not known, or not one number for all of them: say only that this workout comes off. It is null also when something else was sent for that date
  (their own coach's week, a one-day session), when a send is still on its way or arrived while this was being counted, and when it could not be read. Missing = the same as null.
- Two that come off one day are two rows; neither is counted in the other's `stays`.
