# Test-account isolation — contract

A test account (`athletes.is_test_account = true`, migration 201 — written, **not
applied**) is a synthetic QA athlete. Rule, on every surface:

- its content is **hidden from other non-staff members** (a per-item read answers 404,
  exactly like a missing item or a pending runner);
- it stays **visible to itself and to staff**;
- **fail open**: a missing column or any read error hides nobody (today's behaviour).

Helpers, `src/lib/athletes/test-accounts.ts`: `testAccountIds`, `isTestAccount`,
`hiddenTestAccountsFor(testIds, viewer)` (lists/aggregates) and
`hiddenFromCaller(db, caller, targetId)` (single-athlete reads; also folds in the pending
-runner rule of #77, so the two can't drift).

Tests: `src/__tests__/testAccountIsolation.test.ts` (feed, notifications) and
`src/__tests__/testAccountReadPaths.test.ts` (everything below; "RP" = that file).

## Per-surface table

| Surface | Route / file:line | Filtered | Rule | Test |
|---|---|---|---|---|
| Club feed | `api/feed/route.ts:147` | yes | hidden authors join the pending set; filtered after the slice, so `nextCursor` walks the raw order (an emptied page still returns a cursor) | testAccountIsolation › feed filtering; testAccountGaps › feed paging |
| Feed likes/comments (card preview + counts) | `lib/feed/context.ts`, `lib/feed/project.ts` (`likeCount`/`commentCount`) | yes | test account's likes/comments dropped for other non-staff; counts = stored total − hidden rows | testAccountGaps › likes and comments |
| Like list / comment thread | `api/feed/likes`, `api/feed/comments` (GET + POST/DELETE `commentCount`), `api/feed/like` (`likeCount`, preview) | yes | same, via `lib/feed/test-account-filter.ts` | testAccountGaps › full lists |
| Single feed item | `api/feed/items/[id]/route.ts:57` | yes | 404 via `hiddenFromCaller` | RP › routes apply the gate; hiddenFromCaller member/self/staff |
| Feed highlight | `api/feed/highlight/route.ts:88` | n/a | caller's own runs only (`auth.user.athleteId`) | — |
| Run detail | `api/activities/details/route.ts:108` | yes | 404, mirrors pending path | RP |
| Run stream / analysis | `api/activities/stream/route.ts:48`, `analysis/route.ts:82` | yes | 404 | RP |
| Segments / verdict (by activity) | `api/academy/segments/route.ts:103` | yes | 404 on `?activityId` path | RP › segments |
| Profile header | `api/athletes/[id]/public/route.ts:45` | yes | 404 | RP › public profile |
| Profile runs / stats / record run | `api/athletes/[id]/runs/route.ts:35`, `stats/route.ts:90`, `records/run/[activityId]/route.ts:44` | yes | 404 | RP |
| Profile badges | `api/athletes/badges/route.ts:51` | yes | 404 | RP |
| Followers/following | `api/athletes/[id]/connections/route.ts:42` | yes | 404 on target; dropped from lists | RP |
| Member discover | `api/athletes/discover/route.ts:68` | yes | dropped from roster | RP |
| Roster `GET /api/athletes` | `api/athletes/route.ts:76` | yes (non-staff) | staff unchanged | RP |
| Search: people + pack | `api/search/route.ts:40,101` | yes | dropped | RP |
| Search: runs | `lib/search/runs.ts:51` | yes | joins pending set | RP |
| Group standings / leaderboard | `api/groups/standings`, `api/groups/leaderboard` | yes (pre-existing, b2a2ebb1) | — | — |
| Club today (top-7, pack rank) | `api/club/today/route.ts:50` | yes | not in member map unless self/staff | RP |
| Champions boards | `api/club/champions/route.ts:22` | yes | rows dropped for members | RP |
| Survey who-picked / counts | `api/surveys/[id]/route.ts:68` | yes | dropped from people lists (counts derive from them) | RP |
| Challenges | `api/challenges/route.ts:31` | n/a | self-or-staff (`mayActFor`), one athlete's own progress | — |
| Weekly recap push | `api/cron/tick/route.ts:~560` | n/a | each runner gets only their own km; `packRank: null` | — |
| U21 registrations | `api/u21/registrations/route.ts:22` | no (by design) | admin-only staff view, unchanged | — |
| Club records | `api/club/records` → `computeClubRecordsSnapshot` (`lib/prs/club-records-store.ts`) | yes (for everyone) | shared cached snapshot, so test accounts are excluded when it is computed — staff lose them too | testAccountGaps › club records snapshot |
| Weekly/monthly km board, squad standings, champions | `lib/records/server.ts` `readRoster` (`records/weekly`, `records/champions`, club records podium, PR cards) | yes (2026-12-01) | test accounts dropped from the roster except `keepId` (the caller) | reviewerVisibility |
| Group list `GET /api/groups` | `api/groups/route.ts` `forCaller` | yes (non-staff, 2026-12-01) | test athletes dropped (except self); a group whose every member is a test account is not listed unless the caller is in it | reviewerVisibility |
| Group pickers | `api/public/groups`, `api/join/groups`, `api/onboarding/group-change`, `api/public/signup` | yes (2026-12-01) | `testOnlyGroupIds`: a test-only group is not listed, not a valid target, and a signup naming it reads as no group | reviewerVisibility |
| Meetups | `api/runs/meetups` (board), `meetups/[id]` (detail, chat), `meetups/group-runs` | yes (2026-12-01) | a test host's run doesn't exist for others; test joins/requests/invites/messages dropped | reviewerVisibility (pin) |
| Event participants | `api/events/[id]/registrations` | yes (2026-12-01) | dropped from the list and its counts. The capacity check in `register` still counts the spot | reviewerVisibility (pin) |
| Practice lineup | `api/attendance/lineup` | yes (2026-12-01) | dropped | reviewerVisibility (pin) |
| Birthdays | `lib/feed/birthday-publish.ts`, `api/club/upcoming` | yes (2026-12-01) | never a club birthday post; not in the upcoming lane (cached club-wide, so not even for self) | reviewerVisibility (pin) |
| Photo tags / face names | `api/photos/tags` GET, `api/photos?date=` | yes (2026-12-01) | tags of or by a test account hidden; a face matched to one shows unnamed | reviewerVisibility (pin) |
| Race board / results | `api/race-live/[eventId]` (ids memoised 60 s), `…/results` | yes (2026-12-01) | dropped except self; staff see all | reviewerVisibility (pin) |
| Counts only (no names) | club-update reactions, photo like counts, week-story club totals | no | a test account's reaction/like/km is in the number | — |
| Run chat | `api/run-chat/**`, `lib/run-chat/access.ts` | n/a | `canAccessChat`: owner, assigned coach, staff only — no member path | — |
| Avatars / storage URLs | public bucket | **no — gap** | see below | — |
| Realtime (Stream chat, academy threads) | Stream channels | **gap** | see below | — |

## The other direction: what a test-account CALLER sees (App Review, 2026-12-01)

Security review of #477 (HIGH): the App Review account must see **only itself and the members of its
demo group(s)** (a group whose every member is a test account) — never a real member's name, photo,
GPS or birthday. One gate, `callerVisibility(db, caller)` in `src/lib/athletes/test-caller-scope.ts`
(core in `test-accounts.ts` `visibilityFromIds`): `scope` is null for a real member or staff (and
`hidden` is exactly `hiddenTestAccountsFor`, so nothing changes for them); for a test caller `scope`
is the allow list and `hidden` is an `AllowOnlyHidden` set (`has(id)` = not allowed, so an id the
roster read never returned is hidden too; never `size 0`). Fails **closed** for a test caller: a
roster read that fails leaves the caller alone. `hiddenFromCaller` (single-athlete reads) applies the
same rule; `isTestCaller` is the cheap yes/no for routes that answer "nothing" to a test caller.

Tests: `src/__tests__/reviewerCallerScope.test.ts` — per route, the reviewer's whole JSON body
carries no real member and a real member's still does.

| Surface | What the reviewer (a test-account caller) gets | Test |
|---|---|---|
| Feed `GET /api/feed` | its own + demo-group items only, narrowed **in the query** (`author_athlete_id in …`, so a page isn't 20 real runs filtered to nothing); no author-less club posts | reviewerCallerScope › GET /api/feed |
| Single feed item `GET /api/feed/items/[id]` | 404 for a real member's item and for a club post | › GET /api/feed/items/[id] |
| Likes / comments lists, feed-card previews + counts | demo-group interactors only; counts drop the rest (`hiddenCountsByItem` filters in memory, never ships the roster in the URL) | › likes and comments; › hiddenCountsByItem |
| Kudos `GET /api/activities/[id]/kudos` | demo-group givers only; who may be named comes from the verified caller, no longer from `?athleteId=` | kudosCountsConsistent › ?athleteId= never decides |
| Celebrations `GET /api/feed/celebrations` | none (real members' birthdays + staff stories) | › celebrations |
| Pinned `GET /api/feed/pinned` | none (club posts) | › pinned |
| Run detail / stream / analysis | 404 for a real member's run (`hiddenFromCaller`) | › hiddenFromCaller + pins |
| Profile header / runs / stats / record run / badges, birthday-year story | 404 / `{ story: null }` for a real member (`hiddenFromCaller`) | › public profile; › hiddenFromCaller + pins |
| Followers / following | 404 on a real profile; its own lists name the demo group only | › connections |
| Discover, roster `GET /api/athletes`, search (people, pack, runs, albums) | demo group only; no photo albums | › discover; › athletes; › search |
| Club today | demo group only | › club/today |
| Km board, squad standings, champions (`readRoster` with `viewer`), records progress | demo group only | › records/weekly; › readRoster({ viewer }) |
| Monthly champions `club/champions` | demo group only | › club/champions |
| Club records + podium (shared snapshot) | snapshot narrowed per request (`scopeRecordsSnapshot`): tables, history, buckets, 2000 m | › club/records; › podium |
| Academy benchmark board `GET /api/academy/benchmarks` | itself + demo group; results with no account (a guest a coach entered) are left out, since they are other people, apart from the ones it submitted itself; a youth the same (self + staff); a member does not see a result (linked or name-only) that a test account or a youth submitted; `submitted_by` reaches only the submitter and staff | youthAdultRoutesY6 › GET /api/academy/benchmarks |
| Group leaderboard (club-wide cache) | every ranking empty (the cache holds real members only) | › groups/leaderboard |
| Group list `GET /api/groups` | the demo group only | reviewerVisibility › GET /api/groups |
| Group chat `GET /api/group-chat` | the demo group's chat only, even if moved into a real group | › group-chat |
| Meetups board / detail + chat / group runs | real hosts' runs don't exist; real joins/requests/invites/messages dropped | pins |
| Meetup WhatsApp link `runs/meetups/[id]/wa`, join `POST runs/meetups/requests` | a real host's run doesn't exist (404), so no real member's number and no join push to a real host; `to=` a real member → 403 (2026-12-02) | › runs/meetups/[id]/wa; › POST runs/meetups/requests |
| Event participants | demo group only | › registrations |
| Practice lineup | demo group only | › lineup |
| Birthdays lane `club/upcoming` | empty | › club/upcoming |
| Photos `?date=`, albums `photos/browse` + `browse/folder` | none (real faces; no signed image link minted) | › photos; › photos/browse |
| Photo tags | demo group only | › photos/tags |
| Race board + results | itself + demo group (no real name or position) | › race-live board; › results |
| Notification inbox | its own one-to-one rows from no actor or a demo-group actor; no club-wide/group/academy broadcast, no club posts | › notifications/inbox |
| Week story pack card (`packFor`) | demo-group pack-mates only | pin |
| Surveys who-picked | demo group only | pin |
| Run chat | membership-scoped already (owner, assigned coach, staff) | — |
| Counts only, never a name | group standings (squad totals), week-story club km, photo like counts, club-update reactions, unread counts | not filtered |
| Club updates | staff-authored news: the author shown is staff | not filtered (staff names only) |

## Gaps and design notes

- **Club records** (`getClubRecords`) is one shared, cached snapshot for every viewer,
  so it cannot be viewer-scoped: `testAccountIds` are excluded when the snapshot is
  computed (staff also lose test rows there, acceptable for a members' honours board).
  A snapshot cached before migration 201 is applied still holds them until its TTL
  (6 h) — force a `?refresh=1` once the migration is pasted.
- **Avatars / storage**: objects live in a public bucket; a URL, once known, is readable
  by anyone. Every server route above stops handing the URL out, which is the only
  lever without changing bucket permissions (out of scope). Real isolation would need a
  private bucket + signed URLs.
- **Realtime / Stream**: run-chat channels are membership-scoped by our server
  (`canAccessChat`) and a test account's chat has no other members. Academy threads and
  any client-side Stream query are enforced by Stream channel membership, not by a
  route here; if a test account is ever added to a shared channel, its messages are
  visible there. Guard at channel-membership time (don't add test accounts to shared
  channels) if that path appears.
- Feed **comments/likes** by a test account are filtered from other non-staff viewers'
  previews, lists and counts (`lib/feed/test-account-filter.ts`); counts are the trigger
  total minus that item's hidden rows (one extra query, only when a test account exists).
  `GET /api/activities/[id]/kudos` uses `hiddenInteractorsFor` too (checked 2026-12-01).
