# Native contracts — Roi 12.12

One file per route, written so the native app can be built from the file alone. Every route is
behind a default-off flag; a 404 with `code: "feature_off"` / `"not_found"` means "hide the feature".

| Roi item | PR | file | flag |
|---|---|---|---|
| ask-coach → pack leader | #525 | `academy-ask-coach-leader.md` | `ask_coach_leader_routing` |
| pack-only coach posts | #526 | `feed-pack-posts.md` | `pack_feed_audience` |
| "לא טופל" list | #527 | `academy-threads-unhandled.md` | `ask_coach_unhandled` |
| "לא טופל" reminder hours (G8) | this PR | `academy-threads-unhandled.md` § settings | `ask_coach_unhandled` |
| "בלי ריצה X ימים": בטיפול (item 150) | this PR | `no-run-handled.md` | `no_run_alert_handled` |
| workout library | #528 | `workouts-library.md` | `workout_library` |
| pack-leader status (8) | #532 | `packs-leader-status.md` | `pack_leader_status` |
| "השבוע שלי" (5) | #533 | `feed-my-week.md` | `feed_my_week` |
| coach packs overview + push (10) | #534 | `coach-packs-overview.md` | `coach_packs_overview` |
| content items (12) | #535 | `content-items.md` | `content_items` |
| season change (B5) | this PR | `season-change.md` | `native_season_change` |
| questionnaire assignment (13) | #536 | `signup-assignment.md` | `signup_assignment` |
| correct a waiting join request | S15 | `signup-correction.md` | none (only with `request`) |
| pack page — Sub 3 (17) | this PR | `pack-page.md` | `native_pack_page` |
| the pack's evening on one map (R52) | this PR | `pack-evening-map.md` | `native_pack_evening_map` (migration 469; needs `route_area_cut`) |
| pro tab: focus / strength / nutrition (4) | this PR | `pro-week.md` | `native_pro_tab` |
| pro tab: white papers, summaries and posters (R140) | this PR | `pro-white-papers.md` | `native_white_papers` |
| sponsors (18) | #550 | `sponsors.md` | `native_sponsors` |
| sponsors staff add / edit / remove (13.12 B6) | this PR | `sponsors.md` | `native_sponsors` |
| club board day bars `groupDayKm` + `lastWeek` (13.12) | #562 + this PR | `club-board-days.md` | `native_club_day_bars` (native-only; fields always sent) |
| week story `highlight.biggestInWeeks` (day 13.12, 9) | #558 | `week-story-highlight.md` | none (additive) |
| online academy (13.12, E11) | #557 | `academy-online.md` | `native_academy_online` |
| public shelters, the red button (2.1.2027) | this PR | `shelters.md` | `shelter_button` (the route is not behind it) |
| academy applicant: track, level, move to the club (1.1.2027) | this PR | `academy-applicant-place.md` | `native_mgmt_applicant_card` (app only) |
| online academy staff: track + season Zoom (13.12 B5) | #568 | `academy-online.md` | `native_academy_online` |
| choosing a trainee's track (item 165, 25.12): `academy/members` `academyTrack`, where null = nobody chose yet (in `auth/me` null = under 21); `academyTrackOff: "u21"` = nothing to choose | this PR | `academy-online.md` | `academy_track_choice` |
| pack leader: who is new, and the welcome (Q11, 25.12) | this PR | `packs-newcomers.md` | `pack_leader_welcome` |
| who may manage the club's packs, and a pack's goal line (160, 168, 28.12, staff) | this PR | `packs-manage.md` | `pack_manage_right`, `academy_manages_club_packs` |
| packs 1-3 and the academy's levels on one page, the staff's goal line, a move without a message, the watch after a move (160, 28.12, staff) | this PR | `packs-both.md` | `packs_both`, `academy_sees_club_injured` (app: `native_packs_both`) |
| the academy's own packs: a coach or whoever runs the academy opens one and puts people in it (1.1, staff) | this PR | `academy-packs.md` | `academy_open_packs` (app: inside `native_packs_both`) |
| pack-leader assign (13.12, staff) | #559 | `packs-leader-assign.md` | `pack_leader_status` |
| pack-leader list GET (13.12 B9, staff) | this PR | `packs-leader-assign.md` | `pack_leader_status` |
| week suggestion (12, option a) | this PR | `coach-week-suggestion.md` | `ai_week_suggest` |
| payments "may pay?" (day 13.12, 11) | #561 | `academy-payments-eligible.md` | none (caller-only answer) |
| workout share `workout { title, sub }` (13.12) | #551 | `workout-share-summary.md` | `native_workout_share` |
| feed `author.isStaff` (13.12 X3) | this PR | `feed-author-is-staff.md` | — (additive, no flag) |
| joiners: the list behind the count + remind (owner 13.12 F2) | this PR | `joiners-in-progress.md` | `joiners_in_progress` |
| feed `author.isStaff` (13.12 X3) | #578 | `feed-author-is-staff.md` | — (additive, no flag) |
| weekly dashboard `planCoach` (13.12 X4) | this PR | `dashboard-weekly-plan-coach.md` | — (additive, no flag) |
| weekly dashboard `weekTarget`, stats `planKmMax`, one plan week (Q-208/Q-220) | this PR | `q208-week-target.md` | — (additive, no flag) |
| feed `author.isStaff` (13.12 X3) | #578 | `feed-author-is-staff.md` | — (additive, no flag) |
| who sees a run's post: `visibilityChosen` (23.12) | #357 | `run-post-visibility.md` | — (needed before `onlyMeEnforced` is turned on; migration 463) |
| hide or show stats on a post without sending the whole list: `hiddenChange` (28.12) | this PR | `feed-hidden-change.md` | — (additive; `item.hiddenChangeKnown` says that the server takes it) |
| youth ↔ staff messages, tab הודעות (13.12 C10) | this PR | `youth-messages.md` | `youth_u21` (club scope; migration 415) |
| notifications: mark all read syncs across devices (owner 13.12 F3, migration 417) | this PR | `notifications-read-sync.md` | `notif_read_sync` |
| pace band setting (F1 13.12) | #583 | `pace-band.md` | `pace_band_setting` |
| pace band extras: overrides, pack members, last 3 runs (G11) | this PR | `pace-band-extras.md` | `pace_band_setting` |
| feed like sets the state `{ itemId, liked }` (13.12) | this PR | `feed-like.md` | — (optional field; absent = toggle) |
| coach stats: nothing sent = `deliverySuccessRate: null` + `deliveryCount: 0` (14.12) | #606 | `dashboard-stats.md` | — (additive; null was already the app's "no data") |
| youth coach registration queue + approve / hold (Y4, 14.12) | #599 | `youth-coach-queue.md` | `youth_u21` (club scope) |
| parent sign-off in the queue + enforced on approve (Y7, 14.12) | #600 | `youth-coach-queue.md` § guardian | `youth_u21` (club scope) |
| youth coach role: queue gated to youth coach + admin; youth-group leaders admin-only, staff-only (Y8, 14.12) | this PR | `youth-coach-queue.md`, `packs-leader-assign.md` | `youth_u21` / `pack_leader_status` |
| youth photos: no location, closed world (Y3, 14.12) | this PR | `youth-media.md` | — (data-based, `athletes.is_youth`) |
| own track: `auth/me?setup=1` `academyTrack` `online` / `frontal`; an academy member nobody marked is `frontal`; absent = not read, null = under 21, no label (item 152, 25.12) | this PR | — (this row) | — (own row only) |
| reports about content: `noteHeld`, and none about the reader | this PR | `content-reports.md` | none |
| a coach is away, another one covers (item 83, 27.12) | this PR | `academy-coach-cover.md` | `coach_cover` (club scope) |
| Apple link: `auth/me` `appleLinked` + link 409 `already-linked-self` / `apple-taken` (M-1, 15.12) | this PR | `apple-link.md` | `apple_signin` (link only; `appleLinked` always sent) |
| a password, "forgot", the staff's link, one account (28.12) | this PR | `signin-v2.md` | `signin_password`, `staff_password_reset`, `join_account_first` |
| "update the watches": how many workouts stay on the day of one that comes off, `removed[].stays` (28.12) | this PR | `watch-changes.md` | `watch_second_workout` |

Native neighbours are paths under `ios/Madregot/` on `native-private/release/tf-12.12`.
