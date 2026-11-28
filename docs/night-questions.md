# Night questions

## Task 104: "today" in plan-inputs and the run-chat AI clock tool
`/api/academy/plan-inputs` (the `weeksToRace` countdown) and the run-chat AI's "what is the date" tool used the server's UTC date. Between 00:00 and 03:00 Israel time that date is still yesterday. PR 104's second commit switches both to `israelToday()`. That changes behaviour: during that window the countdown and the AI's answer move to Israel's date. Should both follow Israel's calendar?
Safe default chosen: yes, Israel's date, as `israelToday()` already does everywhere else. The change is a separate commit, so it can be reverted alone.

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 190 — private coach notes per athlete

- **Who should see a runner's coach notes?** Default shipped: the same scope as their pain reports (admins + club coaches for club runners; the academy manager + the runner's own academy coaches for trainees); edit/delete by the author or an admin; soft delete. Never the runner (even if staff), never any member response — a test fails if any other file reads `athlete_coach_notes`.
## Task 187 — pain report staff follow-up

- **Should a follow-up "closed" also resolve the runner's report (stop the 2-day check-in questions)?** Default shipped: no — follow-up status is the staff side only; closing the report stays on `POST /api/pain-reports/{id}/close`. Who may work it: the report's routed recipients (`painRecipientIds`, i.e. the `pain_report` routing rows) plus admins; a coach the routing screen switched off can still read the report but gets 403 on the follow-up.
## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.
