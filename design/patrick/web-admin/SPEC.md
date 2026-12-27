# מדרגות web: admin panel, step 1 (SPEC)

Task from Patrick 22.12 09:20 (computer 2). Server repo only (`Ofergr15/MadregotConnect`), branch `c2/web-admin-1`.
No new data model and no migration: every job below maps to tables and routes that exist today.

## Who uses it

- **Coaches** (`coach`) on a laptop, on Thursday/Friday evening, building next week's plan.
- **Academy coaches** (`academy_coach`) and the academy manager: their trainees and the trainees' personal weeks.
- **Admin / owner** (`admin`, super user): registrations, broadcasts, release and flags.

Desktop first (>= 1280 px, keyboard + mouse, paste from Excel / Google Sheets), Hebrew RTL, gender-neutral copy
("שמירה", "פרסום", "הדבקה"), a pack is "דבוקה", never "קבוצה". Design language: `docs/design-language.md`
(grey page `bg-page`, white cards `rounded-card`, `brand` blue primary, `ink-*` text, Heebo, no dark cards,
group colours only through `resolveGroup()`).

## Where it lives

- Pages: `src/app/(admin)/madregot-admin/*` — its own route group with its own desktop shell (side nav), outside
  the mobile `(app)` shell, like `/patrick` is.
- Gate: flag `web_admin` (FEATURES row, default OFF, resolved for the caller) AND a JWT-verified staff caller
  (`requireStaffCaller`, never `x-user-email`). One new read `GET /api/admin/web-admin/access` answers
  401 (no session) / 403 (not staff) / 404 (flag off for this caller) / 200 `{ ok, role, name, athleteId }`.
  The page renders nothing of the panel until that answer is 200. Every data call then goes to the existing
  route, which keeps its own gate (the panel never widens what a role can read).

## The 5 jobs, mapped to what exists

### 1. Weekly workouts: enter / edit fast (STEP 1, built in this PR)

Table editor, one row per block: יום · שם האימון · סוג · חזרות · משך · קצב · מנוחה · הערות.
- **Paste from Excel / Sheets** (tab-separated, header row optional, Hebrew or numeric day). Cells like
  `1000`, `1 ק״מ`, `10 דק׳`, `90 שנ׳`; per-pack paces in the club notation `3:30 (3:40) ((3:50))`
  (plain = דבוקה 1, single brackets = דבוקה 2, double = דבוקה 3), or one pace for all packs.
- **Copy last week**, **save draft**, **publish** (scheduled Friday 20:00 by default, or now) which notifies and
  pushes to the watches.
- Untouched sessions are saved back byte-for-byte (the table only rewrites a session someone edited), so a rich
  step tree parsed from a PDF is never flattened by just opening the page.

Existing backend used (no new write path):
| Need | Route | Lib / table |
|---|---|---|
| read the week (draft + published + lock + push status) | `GET /api/plan-builder/weeks/{week}` | `lib/plan-builder/server.ts` `weekState`, `weekly_plan_versions`, `plan_edit_locks` |
| save draft | `PUT /api/plan-builder/weeks/{week}` `{ body: { workouts } }` | `saveDraft` |
| soft edit lock (heartbeat 30 s) | `POST/DELETE /api/plan-builder/weeks/{week}/lock` | `takeLock` / `releaseLock` |
| copy week | `POST /api/plan-builder/weeks/{week}/copy-last` | `copyLastWeek` |
| publish + notify + push to watches | `POST /api/plan-builder/weeks/{week}/publish` `{ mode? }` | `publishVersion` → `writeLegacyPlan` (`weekly_plans`, status `pushed`) → `pushWeekToAthlete` (same Garmin converter as `POST /api/garmin/push-workouts`), scheduled via `cron/tick` `runScheduledPlanPublishes` |
| push status / retry | `GET/POST /api/plan-builder/weeks/{week}/push` | `pushSummary` / `retryPush` |
| pace notation | client-side only | `lib/ai/splitGroups.ts` (`lanePaceFromNotes`), `lib/garmin/pace.ts` (`joinGroupPaces`) |
| AI parse of a PDF / photo (not in step 1 UI) | `POST /api/plan-builder/parse-jobs` | `lib/ai/parser.ts` |

This is the path the native ניהול plan builder uses. The PWA's `/dashboard/plan/new` is the older path
(`POST /api/plans` + a client loop over `POST /api/garmin/push-workouts`); `/api/plans` already records a
plan-builder version (`recordLegacyPlanWrite`), so both doors land in the same tables. Step 1 takes the
server-side publish because it pushes the whole club in one call, with retries and status, instead of a
browser loop that dies when the laptop sleeps.

Trainee personal weeks: the same routes with `?athleteId=` (gated by `requireTraineeAccess`); the panel's week
screen takes the param but the trainee picker is step 2.

### 2. Athletes, packs, registrations (stuck-first funnel)

| Need | Route |
|---|---|
| funnel counts per stage | `GET /api/admin/onboarding-funnel` |
| who is stuck (approval queue with reasons, undo) | `GET/POST /api/admin/signup-queue`, `GET /api/admin/registrations`, `.../approve`, `.../link`, `.../resend` |
| approved but never entered | `GET /api/admin/entry-queue`, `.../nudge`, `.../remove` |
| join requests | `GET /api/admin/join-requests`, `/api/admin/join-requests/{id}` |
| people + roles | `GET /api/admin/people`, `/api/admin/roles` |
| pack moves | `/api/admin/pack-move`, `/api/admin/group-change-requests`, `/api/groups`, `/api/packs/*` |
Order on screen: stuck first (pending approval > approved-not-entered > no watch connected > active).

### 3. Academy trainees overview

`GET /api/academy/members` (one call: roster + manager overview), `GET /api/academy/members/people`,
`/api/academy/members/bulk`, `/api/academy/members/invite*`; personal weeks through job 1 with `?athleteId=`.
Accuracy % stays self-or-staff (the routes enforce it); nothing here shows a per-athlete number to non-staff.

### 4. Notifications / broadcast

`POST /api/admin/publish/message` (feed post + optional push now / at `scheduleAt`),
`/api/admin/scheduled-composer*` (scheduled messages and polls), `GET/PUT /api/admin/notifications`
(admin-only control surface), `GET /api/admin/push-health`.

### 5. Release / flags

`GET /api/features/owner`, `GET/PUT /api/features/{feature}/enablements` (scope rules in `mayToggle`: only the
owner writes the club scope), `GET/PUT /api/admin/native-min-version`, `GET /api/release/approved`.

## Step 1 scope (this PR)

Built: flag + gate + access route, the desktop shell with the 5 jobs in the side nav (2-5 shown as "בשלב הבא"),
and the workout-entry screen end to end on the plan-builder routes. Unit tests: paste parser / table glue and the
gate. NOT built: jobs 2-5 screens, trainee picker, AI parse upload in the panel, per-row drag reorder, nested
repeat blocks in the table (a session with a nested tree shows read-only rows and is kept as it was unless
retyped), English polish of the copy.

## Screenshots (computer 2, synthetic)

`workouts-demo.png`, `workouts-after-paste.png`: `next dev` with a fake local Supabase URL (nothing reachable, no env pulled) and the API answers mocked in the browser by Playwright (demo week, no real people). Real-data shots on the main Mac.
