# Round 16: what the PWA shows that native doesn't (gap hunt for round 17)

Scope: the 8 round-16 native screens on `native-private` `origin/r16-cand` (it merges
`polish/{week,run-detail,profile,club,inbox,mgmt-waiting,mgmt-packs,mgmt-messages}-v30`),
compared with the PWA on `origin/main` @ `7f9afa551` (`src/app/**` and the components it renders).
Research only: no code was changed in either repo.

Method: I started from the "PWA vs native" list in each branch's commit body
(`git log origin/r16-base..origin/polish/<b> --format=%B`). I checked each item against the PWA
source and the native tree (`git archive origin/r16-cand ios`), then extended the list.
"Server" means what native would need: **exists** = the route is on main (the PWA already calls it),
**exists + native client** = native already reads it on some other screen, **missing** = no route,
**none** = computed on the client.

Rank: **High** = a core question of the screen goes unanswered, or an action is missing.
**Med** = useful information is missing. **Low** = cosmetic or rare.

## Corrections to the commit bodies

- **Run detail:** the commit body calls `RunFeedback` a "post-run feeling form". It is the mentor's
  written review of the run, and native already has it (`RunCoachReview.swift`, "PW3 gap 1").
  It is not a gap. The share / sync editor is also already native: `RunShareSheet` does the
  PATCH on `/api/feed/items/[id]` (name, hidden stats) and opens from run detail.
- **Mgmt waiting / mgmt messages:** the commit bodies say `/api/admin/overview` and
  `/api/admin/content` / `/api/admin/celebrations` have "no native client". They do:
  - `AdminOps` and `Coach` read `admin/overview`.
  - `ContentHub` reads `admin/content`, `drafts`, `post`, `surveys` and `admin/celebrations`.
  - `ManagerHome` reads `admin/needs-you`.
  - `Finance` reads `admin/finance` and `finance/remind`.

  The gap is only that the r16 screens don't show this data. The client code is already there, so
  these gaps cost less to close.
- **Week share:** native does have a "השבוע שלך" week story (`WeekStoryView`, `api/week-story`).
  The only way in is ניהול › תוכן › עוד (`ContentHubView`, behind `native_mgmt_content`), so a
  runner cannot reach it from השבוע.

## Top 10 across all screens

| # | Screen | Gap | Rank | Server |
|---|--------|-----|------|--------|
| 1 | Week | **"מה נשאר השבוע"**: required km left over N days, the next session, optional km. Native never says what is left. | High | exists (`/api/athletes/[id]/stats` planWeek + `/api/plans/week`); no native client |
| 2 | Week | **Ring "where" lines**: "היעד עד סוף היום" (should-be-by-tonight, dashed) and "באותה נקודה בשבוע שעבר" (same point last week, with delta). Native has neither, so "how am I doing" has no reference. | High | exists (same `stats` read) |
| 3 | Run detail | **"השיאים בריצה הזו"**: the records this run set, with remove / restore for the owner. Native only has a read-only teammate view. | High | exists (`athletes/[id]/records/run/[activityId]` + `athletes/prs/exclusions`) |
| 4 | Profile | **Needs-attention block**: broken watch connection, or pushes no longer reaching the phone, with one fix button each. Native shows neither on the profile. | High | exists (`/api/push/health`, `/api/strava/account-check`) |
| 5 | Mgmt waiting | **New app reports** (`needs-you.reports`) are not in "מחכה לך". | High | exists + native client (`admin/needs-you` in ManagerHome) |
| 6 | Mgmt waiting | **Pain report close / "טופל בלי תשובה"**: the list can only reply. A report you won't answer stays in the list forever. | High | exists + native client (`pain-reports/[id]/close` in StaffPain; `workout-feedback/handled`) |
| 7 | Inbox | **Dead-end rows**: `/updates`, `/dashboard/run-together`, `/dashboard/settings`, `/dashboard/move` land on the inbox (`NotificationRoute.inboxLanded`). Native has ClubUpdates and RunTogether screens, but the route table doesn't map those paths to them. | High | none (client routing) |
| 8 | Mgmt messages | **Scheduled messages and published-post results** (likes / delivered / opened) are missing from "הודעות ועדכונים". | Med | exists + native client (ContentHub) |
| 9 | Week | **Week share** ("שיתוף השבוע") is missing from השבוע (staff-only door today). | Med | exists (`api/week-story`, native client) |
| 10 | Profile | **Club rank per record** + pace + "this year's best" on the records tab, and the "לטבלת המועדון" link. | Med | exists (`/api/club/records?view=buckets`; native reads it on Club) |

---

## 1. Week (`polish/week-v30`)

PWA: `src/app/(app)/dashboard/program/page.tsx` › `src/components/week/WeekTab.tsx`
(and the same ring in `src/components/profile/MyWeekCard.tsx`).
Native: `Features/Today/WeekView.swift` (+ WeekV2/4/5/6, WeekHealthViews, WeekSummary).

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| High | "מה נשאר השבוע": `{km} ק״מ חובה · N ימים`, "עברת את יעד החובה 💪", "הבא: <day> · <session> · km", "+N ק״מ אופציה" | WeekTab.tsx `left` section (`weekLeft`) | Missing. `WeekChartsView` shows the week's required range ("חובה בשבוע"), never what is left | exists: `/api/athletes/[id]/stats` (planWeek) + `/api/plans/week?lane=mine`; native reads neither |
| High | Ring "should be by tonight" dashed line, with ± delta | WeekTab.tsx `Where dashed` (`ringNumbers().shouldBy`) | Missing | exists (same) |
| High | "באותה נקודה בשבוע שעבר · <day hh:mm>" with ± delta | WeekTab.tsx `Where` (`pw.lastWeekSoFar`) | Missing. Native compares with last week only in the Sun–Mon summary card (`WeekSummaryCard`, flag `week_summary`) or, with no plan, as last week's total (`HLastWeekCard`) | exists (same) |
| Med | "10 שבועות": average + last week, linked to profile stats | WeekTab.tsx bottom Link | Missing on the week (12w bars live on the profile) | exists (same) |
| Med | "שיתוף השבוע" (week story share sheet) | WeekTab.tsx + `ShareSheet` kind `week` | Not on the week. `WeekStoryScreen` is reachable only from ניהול › תוכן | exists (`api/week-story`, native client) |
| Low | "✓ N מתוך M ימים בוצעו" under the ring | WeekTab.tsx `daysDone` | Equivalent: "3 מתוך 5 אימונים · 32 מתוך 48 ק״מ" (`WeekText`) | none |
| Low | "היום עוד פתוח — ריצה שתסונכרן עד חצות תיכנס לכאן" on today without a run | WeekTab.tsx `openToday` | Missing ("עוד לא נרשמה ריצה" on the compact card only) | none |
| Low | Morning / evening prefix on a two-session day ("ערב ·") | WeekTab.tsx `part` | Not verified per layout; native de-duplicates session names (`WeekSessionNames`) | none |
| Low | "תכנון מול ביצוע" link per run inside the day row | WeekTab.tsx run Link | Native opens the day sheet first (one more tap) | none |

Native-only (not gaps): meetup time + place, ring rule per day line, verdict-capped ring,
watch / weather rows, coach pin, poll.

## 2. Run detail (`polish/run-detail-v30`)

PWA: `src/app/(app)/dashboard/activities/[activityId]/page.tsx` › `src/components/activity/ActivityDetailBody.tsx`,
`RunAnalysis.tsx`, `RunSections.tsx`, `src/components/records/RunRecords.tsx`.
Native: `Features/RunDetail/**` (legacy + V2).

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| High | "השיאים בריצה הזו": which records this run set; the owner can take the run out of the records without deleting it, then restore it (undo toast) | `RunRecords.tsx` (page.tsx bottom) | Missing on run detail. `TeammateRunRecordsView` reads the same route read-only, only from a teammate's record screen | exists: `athletes/[id]/records/run/[activityId]` (native client) + `athletes/prs/exclusions` (write; native has `PRCorrections` for manual times only) |
| Med | Linked warm-up / cool-down run: "the warm-up was a separate activity at hh:mm, N km — open it" | RunAnalysis.tsx `a.linked` | Missing | exists (`/api/activities/analysis`, native client) |
| Med | Rep HR recovery chart (drop between reps) | ActivityDetailBody `RecoveryChart` | Missing. Native has HR / cadence / power / elevation stream charts | exists (analysis `recovery[]`) |
| Med | Per-rep technique chart (cadence + stride per rep) | ActivityDetailBody `TechniqueChart` | Missing per rep (cadence stream only) | exists (analysis `technique[]`) |
| Med | "N חזרות מול היעד" (reps vs target pace) for watch laps without a planned workout | ActivityDetailBody `RepsVsTarget` (`details.repTarget`) | Missing | exists (`activities/details`, native client) |
| Low | Pace × HR scatter with rep bands | ActivityDetailBody `PaceHrScatter` | Missing | exists (`activities/stream`) |
| Low | Time-in-zones "hard share" insight ("N% above …") | RunAnalysis.tsx `ZoneBars` | Zones present; insight line not verified | none |
| Low | "Map & graph" mode (`?view=map`) for the trainee screen | page.tsx `mapOnly` | n/a (native trainee flow differs) | none |

Already native (removed from the commit's list): mentor review (`RunCoachReview`), share / sync
editor (`RunShareSheet`), best efforts, conditions, training effect / load, PR badge, run chat,
similar runs.

## 3. Profile (`polish/profile-v30`)

PWA: `src/app/(app)/dashboard/profile/page.tsx` › `ProfileOverview.tsx` (header + week slot),
`AthleteProfileBody.tsx`, `PrRecordList.tsx`. Native: `Features/Profile/**`, `Features/Settings/**`.

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| High | Needs-attention block: "reconnect your watch" / "no data source" and "pushes stopped reaching you", one fix button each | profile/page.tsx `(pushDead \|\| connectionBroken)` | Missing for the runner (push health only in AdminOps for staff) | exists: `/api/push/health`, `/api/strava/account-check`, Garmin state via `/api/athletes/me` |
| Med | Setup-progress card (new members, until done) | ProfileOverview `SetupProgressCard` | Missing on the profile (onboarding flow only) | exists (`/api/onboarding`, native client in `OnboardingClient`) |
| Med | Records rows: club rank per distance, pace per record, "set this year" / this year's best, "broken N times, last …" | `PrRecordList.tsx` | Native rows show time + manual/from-run + date; no club rank, no year best | exists (`/api/club/records?view=buckets` + `stats`) |
| Med | "לטבלת המועדון" link from the records tab | AthleteProfileBody.tsx Link `/dashboard/records` | Missing link (records reachable from the Club tab) | none |
| Med | Week slot: `MyWeekCard` (ring, should-by, same-point-last-week, RSVP) | ProfileOverview `part="week"` | Native profile has its own week hero (12w/plan line) without the "where" lines or RSVP | exists (`stats`, `attendance`) |
| Low | Followers / following counts on the own header + following sheet | ProfileOverview `onFollowingClick` | Teammate profile only (`TeammateSocial`) | exists (`athletes/[id]/connections`, native client) |
| Low | Change-photo badge on the avatar, "עריכת פרופיל" button on the header | ProfileOverview header | Through ⚙︎ › personal | exists (`/api/athletes/avatar`) |
| Low | Goal-race banner (weeks-to-race squares) | `GoalRaceBanner.tsx` | Not on the profile (Valencia has its own screen; not re-checked) | none (`lib/goal-race` constant) |
| Low | Academy band + coach as chips | ProfileOverview `HeroChip` | Coach is a row; band not verified | exists (`athletes/[id]/public`) |
| Low | Inline ShoeManager in settings | AthleteProfileBody settings slot | A settings row | exists (`/api/shoes`, native client) |

Native-only: 12w/6m/year bars with the plan line, year strip, activities / progress tabs, pace-at-HR,
public preview, badges.

## 4. Club / records (`polish/club-v30`)

PWA: `src/app/(app)/dashboard/records/page.tsx` + `src/components/records/Champions.tsx`.
Native: `Features/Records/**`.

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| Low | "derivedNote": says the board is a snapshot computed from runs (computedAt) | records/page.tsx | Not shown | exists (`/api/club/records`) |
| Low | My row highlighted with a brand tint | records/page.tsx `RecordRow isMe` | Native: ink outline (design choice) | none |

The commit's verdict holds: the PWA records page is a subset of native. Native also has champions
with manage / approve (`ClubChampionsManage*`), podium, filters, history and the privacy sheet.

## 5. Inbox (`polish/inbox-v30`)

PWA: `src/app/(app)/dashboard/notifications/page.tsx`. Native: `Features/Inbox/**`,
`Features/NotificationArea/NotificationRoute.swift`.

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| High | Every row opens its target (`router.push(it.url)`) | notifications/page.tsx `renderRow` | `/updates`, `/dashboard/run-together`, `/dashboard/settings`, `/dashboard/move` fall into `inboxLanded`, so the tap stays on the inbox. Native has `ClubUpdatesScreen` and `RunTogether`, but `NotificationRoute` doesn't map those paths to them | none (client route table) |
| Med | Prefs shortcut (sliders → profile notifications) | notifications/page.tsx `href=/dashboard/profile?tab=notifications` | Missing (Profile › Settings) | none |
| Med | Folded "X finished a run" days (names, "+N", open/close) | `foldRuns` section | Native coalesces repeats; no per-day fold | none |
| Med | Folded likes ("<name> and N more liked …") and folded bug reports ("N reports · #12 · #13") | same section `entry.kind === 'likes' \| 'reports'` | Claps coalesced; reports fold not ported | none |
| Low | Closed-polls archive fold ("N closed polls", dimmed inside) | `oldSurveys` section | Native dims closed polls in place | none |
| Low | "חדש · N" section, fixed for the visit | `newItems` | Native: one header per day, unread bold + dot (design choice) | none |
| Low | Actor avatar on rows | `InsetRow avatarUrl` | Kind glyphs on tile circles (r12-329 design) | exists (`actorAvatarUrl` in `notifications/inbox`) |

Already native: two tabs (+ ניהול), mark all read, inline RSVP, feel prompt, kudos (flag).

## 6. ניהול › מחכה לך (`polish/mgmt-waiting-v30`)

PWA sources: `src/components/home/NewsHome.tsx` (needs-you), `src/components/admin/AdminAttention.tsx`,
`src/components/coach-space/Today.tsx`, `dashboard/entry-queue`, `dashboard/workout-feedback`.
Native: `Features/MgmtV3/MgmtWaiting*.swift`.

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| High | New app reports ("דיווחים חדשים · מה לא עובד לאנשים") | Today.tsx / NewsHome `needs.reports` → `/dashboard/review/all` | Not in the list | exists + native client (`admin/needs-you`, ManagerHome) |
| High | Close a pain report / "handled without a reply" | `dashboard/workout-feedback` triage | Reply only on this list; an item you won't answer can't leave it (close exists in StaffPain triage) | exists + native client (`PainTriageClient` close; `workout-feedback/handled`) |
| Med | Reject / resend / nudge / remove a join request | `dashboard/entry-queue` | One tap away in the queue (`openQueue`) | exists (`admin/entry-queue/*`, native client) |
| Med | Unfinished profile setup (count → users) | AdminAttention `unfinishedOnboarding` | Not in the list | exists + native client (`admin/overview`) |
| Med | Money to collect | home area | Not in the list | exists + native client (`admin/finance`, `finance/remind`) |
| Med | Who hasn't run today's session yet; tomorrow published? who confirmed | Today.tsx (`attendance?roster=full`) | Not in "מחכה לך" (StaffWeek / DaySession elsewhere) | exists (`attendance`) |
| Low | Comment-only feedback (no pain, no reply request) | workout-feedback triage | Deliberately not listed | exists |

Native-only: approve inline with group pick, publish next week's draft inline, misses in a row for the club.

## 7. ניהול › דבוקות ורצים (`polish/mgmt-packs-v30`)

PWA: `dashboard/groups/page.tsx`, `dashboard/packs/[n]/page.tsx`, `dashboard/athletes`, coach runners.
Native: `MgmtPackBoard*`. I checked these items against the commit body and the two pack pages. I did
not re-read the athletes / coach-runners pages.

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| Med | Pack week: run count ("ריצות") beside km and ran X/Y | packs/[n] `Stat runs` | km + ran X/Y; run count missing | exists (`/api/groups/leaderboard`) |
| Med | Weekly leaderboard per pack (distance / … metric toggle), board windowed to "you" | groups/page.tsx, packs/[n] | Pack standings elsewhere, not on the board | exists + native client (`PackStandings`, `PacksModel`) |
| Med | "Open the pack's feed" | packs/[n] | Missing (needs a feed scope) | exists (feed with pack filter on PWA); native feed-scope change |
| Med | Filters: A/B/C, not-run, pain, no-watch | coach runners | Packs + quiet list; no no-watch (roster has no device field) | **missing** field: `coach/roster` has no device |
| Low | Garmin chip per member | groups/page.tsx expanded rows | Missing (same missing field) | **missing** field |
| Low | Goal + pace offset on the pack card; edit sheet | groups/page.tsx | In group edit (PacksView), not on the board | exists (`PUT /api/groups`) |
| Low | Move / pause / maintenance / delete from the athletes list | dashboard/athletes | From the athlete page / People | exists |

## 8. ניהול › הודעות ועדכונים (`polish/mgmt-messages-v30`)

PWA: `src/app/(app)/updates/page.tsx`, `dashboard/club-updates`, `dashboard/content`, `content/messages`,
`content/publish`. Native: `MgmtMessages*`, `ClubUpdates*`. Taken from the commit body and
spot-checked against the routes; I did not re-read the /updates components line by line.

| Rank | PWA item | Where in PWA | Native today | Server |
|------|----------|--------------|--------------|--------|
| Med | Scheduled messages + published posts with results (likes, delivered, opened) | content hub, `content/messages` | Not on this screen. ContentHub (flag `native_mgmt_content`) already reads these | exists + native client (`admin/content`, `admin/celebrations`) |
| Med | Pin a feed post from the staff list (and pin at publish: evening / day / 3d / week / date) | `content/publish` | Unpin only here; pin from the feed's session-photos card | **missing**: no route lists unpinned club posts; publish-time pin exists in `admin/content/post` |
| Med | Copy link to an update (`/updates?u=`) | UpdateMenu | Missing (no native deep link for `/updates`, see Inbox #1) | none |
| Low | Live pill, "updated X ago", hold-back pill for new arrivals | /updates | Count line in the full stream only | none |
| Low | Day separators in the stream | /updates | "נעוץ עכשיו" section, no separators | none |
| Low | React, restore, edit, breaking on/off, delete | /updates UpdateMenu | One tap away in the full stream (`ClubUpdatesView`) | exists (native client) |
| Low | Club-updates admin (on/off + writers) | `dashboard/club-updates` | From the full stream's gear (`ClubUpdatesAdminView`) | exists |

Native-only: club-update pins and feed pins in one list with the action beside each. Native is also
the only client of `PATCH /api/feed/items/[id]/pin`.
