# One week for some of the people

Switch: `group_weeks`, admin-only, **off**. Asked for the signed-in coach. Off = every route here answers `404 feature_off`, and the app
does not offer these options. No migration: a draft is a row of `plan_parse_jobs` (`stage = 'group_week'`), of its coach alone.

`to` is one of `pack:1` … `pack:3` (a pack of the club), `level:<number>` (a level of the academy), `coach:<id>` (one coach's trainees).

## Who

- A pack: whoever may write the club's week (the staff gate, and `club_week_club_staff_only` where it is on).
- A level or a coach: only the caller's own trainees; whoever manages the academy, all of them. Another coach's list → `403 not_yours`.

## `/api/plan-builder/group-week`

| | |
|---|---|
| `GET ?week=` | `{ week, clubWeek, packs: [{ to, pack, runners, watches, own }], levels: [{ to, name, trainees }], coaches: [{ to, name, mine, trainees }], copyFromTrainee }`. What is empty is not there. |
| `GET ?week=&to=` | the state, below |
| `PUT { week, to, rev, workouts }` | saves the draft; `rev: null` = there was none. Nobody hears of it. |
| `POST { week, to, rev, send, notify, message? }` | publishes. `send` = to the watches, `notify` = a message. Both are required. `message` is for a pack only. |
| `DELETE ?week=&to=&rev=` | throws the draft away |
| `DELETE ?week=&to=pack:N&own=1&send=0/1&notify=0/1` | the pack goes back to the club's week |

State: `{ week, to, name, rev, workouts, from: 'draft' | 'now' | 'empty', runners, watches, messageApproval? }`.
- a pack also: `own` (it has a week of its own now), `clubWeek` (the club's week is out). With no draft, `workouts` is what the pack has now.
  After a publish `published: { scope, notified, pushed, garmin, … }`, as the club's publish answers.
- an academy group also: `gets`, `ownWeek`, `away`, `online` by name, `canPublish`, `publishing`, `out`, and `publication` as in
  academy-one-programme.md.

Refusals: `400 bad_week | bad_to | bad_body | bad_day`, `403 not_yours`, `404 no_draft`, `409 rev_changed` (with `state`) `| publishing |
already_published | nobody`, `503 not_read`. A pack's publish also: `409 no_club_week` (the club's week goes first, or the other packs would be
shown an empty one), `being_edited`, `no_days_left`, `no_change`, `club_week_changed`, `422 packs_differ`.

## A pack's own week

- It is a layer of the club's version: `body.packWeeks[n]` (lib/plan-builder/pack-weeks.ts). `body.workouts` stays the club's week.
- `weekly_plans` holds what each pack gets, as three lists, the shape every reader knows from the web planner; `builder` beside them is the
  builder's own copy. The web planner's save writes its lists over it, and then the pack's week is one of them, as always.
- The club's next publish leaves the pack's own week as it is, and neither sends to that pack nor tells it. `GET weeks/:week` says
  `ownPacks: [n]`. Taking the club's week back takes the pack's too.
- In the week that is running, the days that passed stay what the pack had.
- It is published at once: there is no hour to choose.

## An academy group

Each trainee gets a week of their own, exactly as one programme gives it: a week somebody has is never written over, and the answer names
who did not get it and why. The workouts are the same for all of them, with the paces that were written: nothing is priced per trainee.

## Another trainee's week, as a draft

`POST /api/plan-builder/weeks/:week/copy-last?athleteId=<this trainee>` with `from: { athleteId, week }` → `{ draft, copiedFrom: 'trainee', paced? }`.
The caller must be allowed to open both trainees. The paces are this trainee's, by the rule of `academy/copy-week`; `paced: false` = some workouts
came without paces. Nothing is published. `404 empty_source` = the other one has no week of their own then.
