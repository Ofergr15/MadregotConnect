# Feature-flag audit (task 167)

Every switch the server and web know about, where each is read, which ones look stale,
and a plan to remove them. Regenerate the inventory with `node scripts/gen-flags-audit.mjs`
(`--check` to see whether it is stale); everything outside the generated block is hand-written.
Nothing here was read from the database: which keys are actually switched on lives only in
`feature_enablements`, so the "is it on in prod" column is a query for the owner, below.

## Three kinds of switch

1. **Enablement keys** — `FEATURES` in `src/lib/features/flags.ts`, resolved per athlete from
   `feature_enablements` (migration 191), most specific scope wins, default off. The native app gets
   all of them in one call (`GET /api/features/me`; the 4 public ones also via `GET /api/features/public`).
   A key the server also *gates on* is "server-gated"; a key only the app reads is "catalog-only" here.
2. **Code constants** — `export const X_FOR_ALL = true|false`. A deploy flips them; there is no runtime switch.
3. **`app_settings` kill switches** — rows read by key (`maintenance_mode`, `cron_paused`, `stories_paused`, …).

## What "read on iOS" means here

The only iOS source this repo may grep is the local `native-ios` branch, which is a skeleton from
2026-11-18 (11 Swift files). It reads one key (`calendar`). The real native app that reads the other
~100 keys is not in this repo, so **"catalog-only" means "no reader in this repo", not "stale"**. The
key comments in `flags.ts` name the native screen each one gates; that is the evidence the key is
live, and only the native source can prove a key dead.

## Findings

- **100 of 113 enablement keys are catalog-only.** They cost nothing at runtime (one shared read in
  `featureResolutions`), but every one is a toggle on the staff screen and a row in `/api/features/me`.
- **The server enforces 12 keys.** For the other 100, turning a key off hides a native screen but the
  API behind it still answers — the gate is UI only. That is by design for read-only screens; it matters
  for the write paths a key names in its comment (`native_mgmt_staff_week` → `PUT /api/plans`,
  `native_mgmt_packs` → `PUT /api/athletes`, `native_club_updates`, `profile_edit`, `academy_chat_send`).
  Those routes have their own role gates; the flag is not a second gate.
- **`native_mgmt_staff_week` must stay off** (its label says so): the native PlanEdit it gates writes
  `PUT /api/plans` and bypasses `weekly_plan_versions`.
- **Four `*_FOR_ALL` constants have been `true` for 5–6 weeks** (`SETUP_GATE_FOR_ALL` and
  `JOIN_UNIFIED_FOR_ALL` since 2026-10-20, `DAY_SESSION_FOR_ALL` since 10-18, `MANDATORY_UPDATE_FOR_ALL`).
  The `false` branch behind each is dead code.
- **Two `*_FOR_ALL` constants have been `false` for 7–8 weeks** (`ONBOARDING_V2_FOR_ALL` since 10-06,
  `TRAINEE_V2_FOR_ALL` since 10-11). Either the v2 path ships or it should go.
- Generic key names (`events`, `calendar`, `search`, `history`) also match table names, routes and
  i18n keys; the generator only counts a line that names the key *and* talks about features.

## Removal plan

Order is cheapest-and-safest first. Each step is its own small PR; none needs a migration.

1. **Retire the `true` constants** (`SETUP_GATE_FOR_ALL`, `JOIN_UNIFIED_FOR_ALL`, `DAY_SESSION_FOR_ALL`,
   `MANDATORY_UPDATE_FOR_ALL`): inline `true`, delete the else-branches and the constant. Pure code; the
   readers are listed in the table. Tests that toggle them go with them.
2. **Decide the `false` constants** (`ONBOARDING_V2_FOR_ALL`, `TRAINEE_V2_FOR_ALL`): ship (step 1 shape)
   or delete the v2 code. Owner call.
3. **Find the rolled-out and the never-used enablement keys** with the read-only query below, in the
   Supabase SQL editor:

   ```sql
   -- Per key: is it on for the whole club, how many rows, when it last changed.
   SELECT feature,
          bool_or(scope_type = 'club' AND enabled)            AS club_on,
          count(*)                                             AS rows,
          count(*) FILTER (WHERE enabled)                      AS rows_on,
          max(set_at)                                          AS last_set
   FROM feature_enablements
   GROUP BY feature
   ORDER BY club_on DESC, last_set;
   ```

   - `club_on = true` and unchanged for 30+ days → **rolled out**. Make the native app treat it as on
     (or keep answering `true` for it from `/api/features/me` for old builds), then drop the key from
     `FEATURES` and its server gates, and delete its rows.
   - A key that is in `FEATURES` but absent from the result, added 60+ days ago → **never used**. Ask
     whether the screen behind it still exists in the native app; if not, drop the key.
   - A row whose `feature` is not in `FEATURES` → **orphan**. `isFeatureKey` already ignores it;
     delete the rows.
4. **Old native builds**: `/api/features/me` returns `false` for a key it no longer knows only because
   the client defaults to off. Before deleting a rolled-out key, keep it in the response as a constant
   `true` until no build still in use reads it (the native version is in `client_logs` / the What's New releases table).
5. **Keep**: the 4 public keys (read signed out), the `native_mgmt_*` admin-only keys while the coach shell
   is still rolling out, and the `app_settings` kill switches (they are operations, not rollouts).

## Inventory

<!-- BEGIN:generated by scripts/gen-flags-audit.mjs -->

Generated from `src/lib/features/flags.ts` and a grep of `src/**` (tests excluded). No local `native-ios` branch, so the iOS column is empty.

**788 enablement keys**: 251 server-gated, 17 read only by web UI, 0 read only on the native branch, **520 catalog-only** (no reader in this repo — served to the app by `GET /api/features/me` and nothing else).

| key | label | default | public | server gate | web UI | other mentions | iOS (native-ios) | status |
|---|---|---|---|---|---|---|---|---|
| `feedback_pain` | משוב ודיווח כאב | off |  | `app/api/coach/athlete/[id]/route.ts`, `app/api/feedback-prompts/route.ts`, `app/api/pain-reports/route.ts` +3 | — | `lib/notifications/copy.ts` | — | server-gated |
| `personal_race_workout` | אימון אישי לשעון (מרוץ) | off |  | `app/api/staff/personal-workout/route.ts` | `app/(app)/dashboard/coach-tools/page.tsx`, `app/(app)/dashboard/personal-workout/page.tsx`, `components/feed/NextSessionCard.tsx` | — | — | server-gated |
| `records_tab` | לשונית שיאים | off |  | `lib/records/club-record-card-server.ts`, `lib/records/gate.ts` | — | `app/api/records/champions/route.ts`, `app/api/records/weekly/route.ts` | — | server-gated |
| `coach_week_km` | צוות: ק״מ מתוכנן מול ק״מ בפועל לכל רץ | on |  | `app/api/coach/week-km/route.ts` | — | — | — | server-gated |
| `routed_alerts_all_roles` | התראות צוות: לפי כל התפקידים, וגם שליחות אקדמיה שנכשלו | off |  admin-only | `lib/notifications/routing.ts` | — | `lib/academy/watch-failed-alert.ts`, `lib/access/access-map.ts` | — | server-gated |
| `personal_record_feed` | כרטיס שיא אישי בפיד | off |  | `lib/prs/new-record-alert.ts` | — | — | — | server-gated |
| `week_health` | השבוע — עיצוב בריאות | off |  | — | — | — | — | catalog-only |
| `race_live` | מעקב חי במרוץ | off |  | `app/api/race-live/[eventId]/link/route.ts`, `app/api/race-live/[eventId]/results/route.ts`, `app/api/race-live/[eventId]/route.ts` +1 | — | `lib/dev-seed/review-demo.ts` | — | server-gated |
| `race_official_results` | תוצאות רשמיות מהמארגנים (מרוץ) | off |  | `app/api/cron/tick/route.ts`, `lib/race-live/official-results-server.ts` | — | — | — | server-gated |
| `race_results_v2` | תוצאות מרוץ: רשמי מול שעון | off |  | `app/api/race-live/[eventId]/official-backfill/route.ts`, `app/api/race-live/[eventId]/results-v2/route.ts`, `app/api/race-live/[eventId]/watch-link/route.ts` +1 | — | — | — | server-gated |
| `native_official_results` | תוצאות רשמיות — הזנה ידנית (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `race_live_vercel_cron` | מעקב חי במרוץ: משיכת תוצאות כל דקה (Vercel) | off |  | `lib/race-live/vercel-cron-gate.ts` | `app/(app)/dashboard/race-day/[eventId]/page.tsx` | `app/api/admin/race-live/pull/route.ts`, `app/api/cron/race-live/route.ts` | — | server-gated |
| `valencia_v3` | ולנסיה — עיצוב חדש | off |  | — | — | `lib/dev-seed/review-demo.ts` | — | catalog-only |
| `valencia_v4` | ולנסיה v4 — עיצוב מלא חדש | off |  | — | — | — | — | catalog-only |
| `valencia_v4_extras` | ולנסיה v4 — מסלול, לו״ז ומידע בעיצוב החדש | off |  | — | — | — | — | catalog-only |
| `race_live_phone` | שיתוף מיקום מהטלפון במרוץ | off |  | `app/api/race-live/[eventId]/position/route.ts` | — | `lib/dev-seed/review-demo.ts` | — | server-gated |
| `history` | היסטוריית אימונים | off |  | — | — | `app/(app)/dashboard/academy/progress/page.tsx`, `app/(app)/dashboard/coach-tools/page.tsx` +16 | — | catalog-only |
| `coach_workouts_table` | צוות: טבלת כל האימונים בטווח תאריכים | on |  | `app/api/coach/workouts/route.ts` | — | — | — | server-gated |
| `garmin_reauth_banner` | באנר: לחבר מחדש את גרמין | on |  | — | `components/GarminReauthBanner.tsx` | — | — | web-read |
| `garmin_account_change` | חיבור חשבון גרמין אחר: לשלוח שוב את הימים הקרובים | off |  admin-only | `lib/garmin/account-change.ts` | — | — | — | server-gated |
| `attendance_newest_mark` | נוכחות: כשמאמן ומוביל דבוקה סימנו אחרת, הסימון האחרון קובע | off |  | — | — | `lib/attendance/newest-mark-from.ts`, `lib/attendance/newest-mark.ts` | — | catalog-only |
| `feedback_quality_hour` | משוב: השאלה רק אחרי אימון שסומן בתוכנית, מ-7:30 | off |  admin-only | `lib/feedback/quality-hour-tick.ts`, `lib/post-workout.ts` | — | `app/api/cron/tick/route.ts`, `lib/feedback/quality-hour.ts` | — | server-gated |
| `important_workout_mark` | תכנון: מתג "אימון חשוב" לכל אימון, במקום ימי האיכות | off |  admin-only | — | `app/(app)/dashboard/plan/new/page.tsx` | `app/(app)/dashboard/plan/new/ImportantWorkouts.tsx`, `app/api/quality-session/plan-days/route.ts` +2 | — | web-read |
| `quality_summary_page` | אתר: סיכום אימונים חשובים לצוות | off |  | `app/api/quality-summary/route.ts`, `lib/admin/manage-groups.ts` | `app/(app)/dashboard/staff/daily-summary/page.tsx` | `lib/quality-session/morning-summary.ts` | — | server-gated |
| `quality_morning_summary` | סיכום אימון חשוב לצוות, בבוקר שאחרי ב-8:00 | off |  admin-only | `lib/quality-session/morning-summary.ts` | `components/quality-summary/DailySummary.tsx` | `app/api/cron/tick/route.ts` | — | server-gated |
| `native_coach` | מסכי מאמן באפליקציה | off |  | — | — | — | — | catalog-only |
| `coach_compliance_grid` | צוות: טבלת עמידה בתוכנית לכל הדבוקות | on |  | `app/api/coach/compliance-grid/route.ts` | — | — | — | server-gated |
| `injury_staff_only` | פציעה: רק הצוות מסמן ומסיר, והרץ מסמן הפסקה עם תאריכים | off |  admin-only | `lib/athletes/away-server.ts`, `lib/athletes/injury-list.ts`, `lib/plans/injured-pack-server.ts` | — | `app/api/athletes/[id]/availability/route.ts`, `app/api/pain-reports/route.ts` +1 | — | server-gated |
| `native_easy_week` | שבוע קל למתאמן אקדמיה פצוע (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `easy_week_club` | שבוע קל למי שחוזר מפציעה, במועדון (שרת ואפליקציה) | off |  admin-only | — | — | `app/api/staff/easy-week/route.ts`, `lib/packs/leader-status.ts` +3 | — | catalog-only |
| `easy_week_club_person` | מי נמצא עכשיו בשבוע קל (נקבע בעמוד של כל אחד) | off |  admin-only | — | — | `lib/watch/easy-hold.ts` | — | catalog-only |
| `injured_pack` | דבוקת פצועים: עמוד לצוות המועדון עם שבוע קל לכמה רצים יחד (שרת) | off |  admin-only | — | — | `app/api/admin/needs-you/route.ts`, `app/api/easy-week/route.ts` +3 | — | catalog-only |
| `native_injured_pack` | דבוקת פצועים: העמוד לצוות והשורה לרצים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `coach_runner_month` | צוות: לוח חודשי של רץ — תוכנית מול ביצוע | off |  | `app/api/coach/athlete/[id]/month/route.ts` | — | — | — | server-gated |
| `events` | אירועים | off |  | — | — | `app/(app)/dashboard/content/page.tsx`, `app/(app)/dashboard/search/page.tsx` +50 | — | catalog-only |
| `coach_alerts` | צוות: התראות — בלי ריצה, לא בשעון, שינה ודופק במנוחה | on |  | `app/api/coach/alerts/route.ts` | — | — | — | server-gated |
| `run_together` | ריצות משותפות | off |  | — | — | `lib/dev-seed/review-demo.ts` | — | catalog-only |
| `program_files` | רשימת קבצי התוכנית | off |  | — | — | — | — | catalog-only |
| `academy_register` | הרשמה לאקדמיה מהאפליקציה | off | yes | — | — | — | — | catalog-only |
| `u21_entry` | הרשמה ל-U21 (מאמן אישי) | off | yes | `lib/u21/flag.ts`, `lib/youth/world.ts` | `app/register/U21RegisterEntry.tsx` | `app/api/u21/register/route.ts`, `app/u21/U21Frame.tsx` +2 | — | server-gated |
| `u21_contact_only` | U21: השארת פרטים והצוות מתקשר, בלי חשבון (לכל המועדון) | off | yes admin-only | `lib/join/signup-flow-server.ts`, `lib/u21/contact-server.ts` | `components/admin/AdminControlRoom.tsx` | `app/api/u21/contact/route.ts`, `app/api/u21/move/route.ts` +6 | — | server-gated |
| `youth_no_weather_point` | נוער: בלי שליחת נקודת ההתחלה לשירות מזג האוויר | off |  | `app/api/activities/analysis/route.ts`, `lib/youth/no-weather-point.ts` | — | — | — | server-gated |
| `youth_u21` | U21: אפליקציית הנוער (מעטפת נוער) | off |  | `app/api/youth/messages/route.ts`, `app/api/youth/registrations/[id]/approve/route.ts`, `app/api/youth/registrations/[id]/hold/route.ts` +4 | — | `lib/youth/messages-server.ts` | — | server-gated |
| `youth_no_ai` | נוער: בלי מאמן AI בצ׳אט הריצה | off |  | `app/api/run-chat/[chatId]/ai/route.ts`, `lib/youth/flag-guard.ts`, `lib/youth/no-ai.ts` | — | `lib/ai-coach/service.ts` | — | server-gated |
| `run_chat_ai` | צ׳אט ריצה: מאמן AI (אתר ואפליקציה) | off |  admin-only | `app/api/run-chat/[chatId]/ai/route.ts`, `app/api/run-chat/[chatId]/plan/route.ts` | `components/run-chat/RunChatPanel.tsx` | — | — | server-gated |
| `gateway_v4` | מסך כניסה חדש (v4) | off | yes | — | — | — | — | catalog-only |
| `native_update_gate` | מסך "יש גרסה חדשה" (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `apple_signin` | כניסה עם Apple (אפליקציה) | off | yes admin-only | `lib/auth/apple-signin.ts` | — | `app/api/auth/apple/route.ts` | — | server-gated |
| `native_apple_signin` | כפתור כניסה עם Apple (אפליקציה) | off | yes admin-only | — | — | — | — | catalog-only |
| `native_garmin_accepts_new` | גרמין מקבלת עכשיו חיבורים חדשים (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `profile_badges` | כרטיס תגים בפרופיל | off |  | — | — | — | — | catalog-only |
| `calendar` | לוח המועדון | off |  | — | — | `app/(app)/dashboard/calendar/page.tsx`, `app/(app)/dashboard/coach-tools/page.tsx` +8 | — | catalog-only |
| `native_mgmt_attendance` | נוכחות באימונים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `academy_coach` | לשונית מאמן אקדמיה (אפליקציה) | off |  | — | — | `app/(app)/dashboard/academy/page.tsx`, `app/(app)/dashboard/coach-tools/page.tsx` +56 | — | catalog-only |
| `academy_trainee` | בית מתאמן אקדמיה (אפליקציה) | off |  | — | — | `lib/packs/leader-status.ts` | — | catalog-only |
| `native_mgmt_entry_queue` | תור כניסה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_onboarding_funnel` | משפך הצטרפות (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_control_room` | חדר בקרה (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_push_health` | בריאות התראות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_data_check` | בדיקת נתונים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_numbers` | מדרגות במספרים (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_coach_insights` | תובנות מאמן (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_plan_history` | היסטוריית תוכניות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `new_record_sheet` | מסך שיא חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `wellness_strip` | פס בריאות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `your_week_push` | התראת "השבוע שלך" ביום ראשון (ניסוי) | off |  | `app/api/cron/your-week/route.ts` | — | — | — | server-gated |
| `shoe_retire_alert` | התראת החלפת נעל (ברירת מחדל 700 ק״מ) | off |  | `lib/shoes/mileage.ts`, `lib/shoes.ts` | — | — | — | server-gated |
| `web_week_today_first` | היום והקצב של הדבוקה בראש העמוד (אתר) | off |  | — | `app/(app)/dashboard/page.tsx` | — | — | web-read |
| `web_feed_quiet` | פיד שקט באתר (כרטיס בשורה אחת) | off |  | — | `components/FeedCard.tsx` | — | — | web-read |
| `chat_mentions` | תיוג @ בצ׳אט קבוצה באתר | off |  | — | `components/group-chat/GroupChatThread.tsx` | — | — | web-read |
| `chat_reactions` | תגובות אימוג׳י בצ׳אט קבוצה | off |  | `app/api/group-chat/reactions/route.ts` | `components/group-chat/GroupChatThread.tsx` | — | — | server-gated |
| `chat_receipts_web` | אישורי קריאה בצ׳אט קבוצה באתר | off |  | — | `app/(app)/chat/[groupId]/page.tsx`, `components/group-chat/GroupChatThread.tsx` | — | — | web-read |
| `week_summary` | סיכום שבועי (אפליקציה) | off |  | — | `app/(app)/dashboard/my-week/page.tsx` | `app/api/athletes/notification-prefs/route.ts`, `app/api/cron/tick/route.ts` +6 | — | web-read |
| `week_summary_push` | התראת סיכום שבועי ביום ראשון 19:00 (ניסוי) | off |  | `lib/weekly-summary/summary-push-server.ts` | — | `lib/week-summary/model.ts`, `lib/week-summary/sender.ts` +1 | — | server-gated |
| `birthday_year_card` | כרטיס שנה ביום הולדת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `apple_health` | Apple Health (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `academy_pack` | חבילת אקדמיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `academy_chat_send` | שליחה בצ׳אט אקדמיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `academy_week_moments` | רגעי השבוע באקדמיה (אפליקציה) | off |  | `app/api/academy/week-moments/route.ts`, `app/api/academy/week-moments/send/route.ts`, `lib/academy/week-moments-server.ts` | — | `app/api/academy/read-nudge/route.ts`, `app/api/academy/week-moments/receipts/route.ts` +1 | — | server-gated |
| `notif_prefs` | העדפות התראות (אפליקציה) | off |  | — | — | `lib/dev-seed/review-demo.ts` | — | catalog-only |
| `notif_settings_v2` | מסך התראות חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_packs` | ניהול דבוקות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `data_sources` | חיבור שעון באפליקציה | off |  | — | — | — | — | catalog-only |
| `season_program` | תוכנית העונה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `profile_edit` | עריכת פרופיל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_club_updates` | עדכוני מועדון (אפליקציה) | off |  | — | — | `lib/dev-seed/review-demo.ts` | — | catalog-only |
| `native_mgmt_day_session` | אימון איכות ויום אימון (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_registrations` | אישורי הרשמה (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_groups` | דבוקות וחברים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_roles` | תפקידים וניתוב התראות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_scheduled` | התראות מתוזמנות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_staff_week` | תוכנית שבוע לצוות (אפליקציה) — לא להפעיל עדיין | off |  admin-only | — | — | — | — | catalog-only |
| `native_help` | עזרה ומה חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_viewer_feed` | פיד לחשבון צפייה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_coach_tools` | כלי מאמן (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_athletes` | רשימת הרצים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_photos` | גלריית תמונות (אפליקציה) | off |  | — | `app/(app)/dashboard/photos/albums/page.tsx` | — | — | web-read |
| `perf_cache_first` | פתיחה מיידית מהעותק השמור (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `perf_server_shapes` | נתונים קלים יותר מהשרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `club_tab` | לשונית מועדון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_benefits` | הטבות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_club_stories` | סטוריז מועדון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_core_perks` | הטבות ליבה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_access` | ניהול גישה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_birthdays` | ימי הולדת (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_finance` | כספים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_content` | ניהול תוכן (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_pack_moves` | העברות בין דבוקות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_pain` | דיווחי כאב (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_people` | אנשים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_plan_builder` | בונה תוכניות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_review` | סקירה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_signup_tests` | מבחני הרשמה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_team_volume` | נפח קבוצתי (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_training` | ניהול אימונים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_practice` | אימונים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_share` | שיתוף ריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_store` | חנות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_surveys` | סקרים (אפליקציה) | off |  | — | — | `lib/dev-seed/review-demo.ts` | — | catalog-only |
| `perf_get_memo` | זיכרון בקשות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `profile_trend` | מגמה בפרופיל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `run_chat` | צ׳אט ריצה (אפליקציה) | off |  | `app/api/run-chat/[chatId]/plan/route.ts`, `lib/youth/chat.ts` | — | — | — | server-gated |
| `search` | חיפוש (אפליקציה) | off |  | — | — | `app/(app)/dashboard/club-updates/page.tsx`, `app/(app)/dashboard/roles/page.tsx` +17 | — | catalog-only |
| `teammate_full` | פרופיל חבר מלא (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_pack_stories` | סטוריז דבוקה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_u21_admin` | הרשמות U21 (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `youth_no_gps_store` | נוער: הסנכרון לא שומר מיקום ומסלול | off |  | `app/api/garmin/activity-details/route.ts`, `app/api/garmin/sync-activities/route.ts`, `app/api/strava/sync-activities/route.ts` +5 | — | `lib/wellness/west-nights.ts`, `lib/youth/gps-purge.ts` | — | server-gated |
| `strava_poll_both` | סטרבה: בדיקה קבועה גם למי שמחובר גם לגרמין | off |  | `lib/strava/poll-both.ts` | — | — | — | server-gated |
| `native_mgmt_release_rehearsal` | חזרה לפני שחרור (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_review` | סקירה (אפליקציה, מתאמן) | off |  | — | — | — | — | catalog-only |
| `native_resend_workout` | שליחה חוזרת לשעון (אפליקציה) | off |  | `app/api/me/watch/resend/route.ts` | — | — | — | server-gated |
| `run_detail_v2` | פרטי ריצה — עיצוב חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_onboarding_setup` | הצטרפות — צ׳קליסט הגדרה (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `native_first_guide` | הצטרפות: סיור קצר אחרי האישור, ונפתח שוב ממסך העזרה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_completeness_card` | כרטיס אחד למה שחסר בפרופיל, במקום הכרטיסים הנפרדים (אפליקציה) | off |  | — | — | `app/api/onboarding/route.ts`, `lib/onboarding/missing-card.ts` | — | catalog-only |
| `strength_training` | אימוני כוח | off |  | `app/api/activities/strength/route.ts`, `app/api/activities/strength/week/route.ts`, `lib/academy/strength-rows-server.ts` +3 | — | `lib/activities/kinds.ts` | — | server-gated |
| `photos_drive_v2` | תמונות מ-Drive v2: סטטוס, קישור לאימון, בלי כפילויות | off |  | `app/api/admin/photos-status/route.ts`, `app/api/photos/browse/route.ts`, `app/api/photos/session/route.ts` +2 | — | — | — | server-gated |
| `native_self_group_change` | שינוי דבוקה עצמי (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `club_stats_monthly` | המועדון חודש מול חודש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_leads` | לידים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_manager_home_v2` | בית מנהל חדש (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `photos_social` | תמונות: תיוג ידני (התמונות שלי) ולייקים (אהבתי) | off |  | `app/api/photos/likes/route.ts`, `app/api/photos/tags/route.ts`, `lib/photos/tags-gate.ts` | — | — | — | server-gated |
| `academy_pack_attendance` | נוכחות בדבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `academy_pack_leader` | מוביל/ת דבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `academy_race_plan` | תוכנית מרוץ ממאמן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `athlete_races` | המרוצים שלי (אפליקציה) | off |  | — | — | `app/api/academy/my-races/route.ts`, `app/api/academy/race-plan/route.ts` +3 | — | catalog-only |
| `native_next_race` | המרוץ הבא שלי: מרוצים עם אמוג׳י לכל רץ, והספירה בווידג׳ט (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `academy_pack_chat` | צ׳אט דבוקה + סיכום שבועי (אפליקציה) | off |  | `app/api/packs/[id]/moments/[mid]/send/route.ts`, `lib/group-chat/switch.ts` | — | — | — | server-gated |
| `academy_read_nudge` | תזכורת למי שלא קרא (אפליקציה) | off |  | `app/api/academy/read-nudge/route.ts` | — | `lib/notifications/send-approval-kinds.ts` | — | server-gated |
| `member_change_messages` | הודעות על שינויים: טסט שלא נשמר, מטרה שעודכנה, יציאה מדבוקה, תוצאת מרוץ למאמן | off |  admin-only | `lib/notifications/change-messages.ts` | — | `lib/groups/pack-move-api.ts` | — | server-gated |
| `pack_move_true_words` | מעבר דבוקה: הודעה מדויקת כשאין אימונים בשעון | off |  admin-only | `lib/groups/pack-move.ts` | — | `lib/notifications/copy.ts` | — | server-gated |
| `event_update_true_words` | אירועים: הודעה על עדכון אומרת עדכון ולא אירוע חדש | off |  admin-only | `app/api/events/[id]/publish/route.ts` | — | `lib/notifications/copy.ts` | — | server-gated |
| `volume_by_run_day` | ק״מ לפי חודש ולפי שנה: כל ריצה נספרת ביום שלה (כל המועדון) | off |  admin-only | `app/api/athletes/volume-history/route.ts` | — | `lib/athletes/volume-by-day.ts` | — | server-gated |
| `pack_request_declined_push` | הודעה לרץ: הבקשה לעבור דבוקה לא אושרה | off |  admin-only | `app/api/admin/group-change-requests/route.ts` | — | — | — | server-gated |
| `club_week_post_sunday` | הפוסט השבועי של המועדון מתעדכן פעם אחת ביום ראשון בבוקר | off |  | `lib/week-story/club-post.ts` | — | — | — | server-gated |
| `academy_queue_message_counts` | אקדמיה: הודעה למי שפספס אימון מורידה מרשימת המשוב | off |  | `app/api/academy/queue/route.ts` | — | — | — | server-gated |
| `native_week_boards_batch` | לוח שבוע אקדמיה בבקשה אחת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_group_edit` | עריכת קבוצת צ׳אט (אפליקציה) | off |  | `app/api/chat/group/route.ts` | — | — | — | server-gated |
| `mgmt_home_v3` | ניהול חדש: לשונית ניהול לצוות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_access_groups` | משתמשים וקבוצות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `feed_banner` | באנר עליון בפיד: ציון איכות, שיאים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `coach_late` | מאמן מאחר: הזזת שעת האימון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `data_check` | בדיקת נתונים לרץ (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `signin_magic` | כניסה במייל: הדבקת קוד וקישור קסם (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `native_strava_signin` | כניסה עם Strava (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `native_pack_chat` | צ׳אט קבוצה (אפליקציה) | off |  | `app/api/packs/[id]/moments/[mid]/send/route.ts`, `lib/group-chat/switch.ts` | `app/(app)/chat/[groupId]/page.tsx`, `app/(app)/chat/page.tsx` | `app/api/group-chat/route.ts`, `lib/group-chat/keep-right.ts` | — | server-gated |
| `native_club_today` | היום במועדון ואירועים קרובים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pack_standings` | טבלת הדבוקות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pack_week_aggregate` | הדבוקה שלי: תוכנית מול ביצוע בק״מ (אפליקציה) | off |  | `app/api/packs/[id]/week-aggregate/route.ts`, `lib/club/pack-week.ts` | — | — | — | server-gated |
| `native_pack_evening_map` | הדבוקה שלי: הערב על מפה אחת (אפליקציה) | off |  | `app/api/packs/[id]/evening-map/route.ts`, `lib/evening-map/server.ts` | — | `lib/evening-map/lines.ts` | — | server-gated |
| `native_race_history` | היסטוריית מרוצים בפרופיל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_plan_story` | סיפור המאמן ליום האימון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mentions` | תיוג חברים עם @ (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_mute` | השתקת צ׳אט קבוצה (אפליקציה) | off |  | `app/api/group-chat/mute/route.ts` | `app/(app)/chat/[groupId]/page.tsx`, `app/(app)/chat/page.tsx` | — | — | server-gated |
| `native_chat_photos` | שליחת תמונות בצ׳אט קבוצה (אפליקציה) | off |  | — | `app/(app)/chat/[groupId]/page.tsx` | — | — | web-read |
| `native_chat_live` | צ׳אט קבוצה בזמן אמת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_unread_divider` | צ׳אט קבוצה: קו הודעות חדשות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_history` | צ׳אט קבוצה: גלילה להודעות ישנות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_reactions` | צ׳אט קבוצה: תגובות אימוג׳י (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_links` | צ׳אט קבוצה: קישורים לחיצים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_photos_v2` | צ׳אט קבוצה: תמונות משופרות ושליחה חוזרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_app_badge` | מספר הודעות שלא נקראו על סמל האפליקציה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_chat_scroll` | צ׳אט ריצה: גלילה בלי קפיצות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_app_badge` | מספר ההתראות שלא נקראו על סמל האפליקציה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_offline_launch` | פתיחה בלי רשת: הצגת התוכן השמור (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_converge` | צ׳אט ריצה: אחידות עם צ׳אט קבוצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `group_chat_notif_kind` | צ׳אט קבוצה: ערוץ התראות נפרד | off |  | `lib/group-chat/notif-kind.ts` | `app/(app)/dashboard/notifications/page.tsx` | `lib/group-chat/push-server.ts` | — | server-gated |
| `native_share_v2` | שיתוף ריצה — עיצוב חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_staff_pin` | הצמדת פוסט בפיד לצוות (אפליקציה) | off |  | — | — | `lib/dev-seed/review-demo.ts` | — | catalog-only |
| `native_inbox_kudos` | תיבת התראות: מחיאת כפיים מהשורה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_waiting` | ניהול: רשימת ״מחכה לך״ (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_store_orders` | ניהול הזמנות החנות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_metrickit` | דוחות קריסה ואיטיות מהטלפון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_crash_reports` | דוחות קריסה מהטלפון (אפליקציה) | off |  | `app/api/client-diagnostics/route.ts` | — | — | — | server-gated |
| `native_ai_consent` | הסכמה לשליחה ל-AI (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_comment_preview` | תצוגת תגובות בכרטיס בפיד (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_podium_admin` | ניהול פודיום (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_rewards` | חנות והטבות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `event_rsvp_reminder` | תזכורת הרשמה לאירוע (צוות) | off |  | `app/api/events/[id]/rsvp-reminder/route.ts` | — | `lib/events/rsvp-reminder.ts` | — | server-gated |
| `club_numbers_activity_week` | מדרגות במספרים: שבוע שני–ראשון | off |  | `app/api/admin/club-numbers/route.ts`, `lib/club-numbers/compute.ts` | — | — | — | server-gated |
| `club_numbers_age_groups` | מדרגות במספרים: גילאים בקבוצות בלבד | off |  | `lib/club-numbers/access.ts`, `lib/club-numbers/use-club-numbers.ts` | — | `app/api/admin/club-numbers/route.ts`, `components/club-numbers/ClubNumbers.tsx` +1 | — | server-gated |
| `club_runs_once` | מספרי המועדון: ריצה שהגיעה גם מגרמין וגם מסטרבה נספרת פעם אחת (כל המועדון) | off |  | `lib/club/runs-once.ts` | — | `app/api/admin/club-numbers/route.ts`, `lib/club/summary.ts` +2 | — | server-gated |
| `native_mgmt_users` | משתמשים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_pack_board` | דבוקות ורצים: מי בכל דבוקה ומי שקט (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_messages` | הודעות ועדכוני מועדון לצוות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_bug_report` | דיווח על תקלה מההגדרות (אפליקציה) | off |  | `lib/feedback/submit-guard.ts` | — | — | — | server-gated |
| `native_week_left` | השבוע: מה נשאר השבוע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_where` | טבעת השבוע: היעד עד סוף היום ובשבוע שעבר (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_records` | השיאים בריצה הזו, עם הסרה והחזרה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_record_line` | ריצה: שורה אחת על שיא אישי שנקבע בה (אפליקציה) | off |  | — | — | `app/api/activities/analysis/route.ts`, `lib/features/app-build.ts` +1 | — | catalog-only |
| `native_profile_attention` | פרופיל: דורש תשומת לב — חיבור שעון והתראות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_waiting_reports` | מחכה לך: דיווחים חדשים מהאפליקציה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_waiting_close` | מחכה לך: סגירת דיווח כאב וטופל בלי הודעה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_share` | השבוע: שיתוף השבוע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_messages_results` | הודעות ועדכונים: מתוזמנות ופורסמו עם תוצאות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_profile_record_ranks` | פרופיל: דירוג במועדון ושיא השנה לכל מרחק (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_push_links` | התראות וקישורים פותחים את המסך (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `open_in_app_link` | קישורי מייל: כפתור פתיחה באפליקציה (אייפון) | off | yes | `lib/open-in-app.ts` | `components/install/OpenInAppLink.tsx` | — | — | server-gated |
| `native_academy_action_cards` | אקדמיה: כרטיסי פעולה בבית (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_home_today` | אקדמיה: היום שלי בבית האקדמיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_move_in_band` | אקדמיה: הזזה בתוך טווח הקצב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_celebrations` | חגיגות ורגעים מיוחדים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_posts` | פיד: פוסטים, הודעות ותגים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_composer` | פיד: כתיבת פוסט חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_open_run` | השבוע: ריצות היום נפתחות לפירוט (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_approve_handoff` | אישור הרשמה: שליחת קישור ההצטרפות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_story_prefs` | הגדרות: העדפות סיפורים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_setup_progress` | ניהול: כרטיס התקדמות סידור השבוע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_tool_search` | ניהול: חיפוש כלים ואנשים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_quick_actions` | ניהול: פעולות מהירות נוספות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_release_approval` | מה חדש: אישור הגרסה הבאה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_entry_queue_search` | תור הכניסה: חיפוש לפי שם או מייל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_roles_resend_push` | תפקידים: שליחת התראת התפקיד שוב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_likers` | פיד: מי מחא כפיים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pinned_social` | פיד: מחיאות ותגובות על פוסטים נעוצים ותמונות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_scope` | פיד: בחירת תצוגה ומי (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_pr_badge` | פיד: תג שיא אישי (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_run_chat` | פיד: כפתור צ׳אט ריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_v5` | פיד v5: כותרת, פילוח וכרטיס ריצה חדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_pack_card` | פיד: כרטיס הדבוקה בראש הפיד (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_week_tomorrow_rsvp` | השבוע: אישור הגעה למחר בכל שעות היום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_session_headline` | השבוע: כותרת האימון בכל יום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_intervals` | ריצה: כרטיס אינטרוולים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_profile_follows` | פרופיל: עוקבים ונעקבים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_runner_challenges` | פרופיל: האתגרים הפעילים שלי והתקדמות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_post_caption` | ריצה: כיתוב, תגית ותמונות לפוסט הריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_past_week_summary` | השבוע: סיכום של כל שבוע קודם (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_teammate_week_plan` | פרופיל: השבוע מול התוכנית בפרופיל של חברי המועדון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_club_leaderboards` | מועדון: טבלאות המועדון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_composer_story_place` | הודעה למועדון: איפה זה מופיע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_not_synced` | ניהול: בלי סנכרון 7 ימים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_profile_pr_new_7d` | פרופיל: תג "חדש" לכל שיא מ-7 הימים האחרונים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_rep_charts` | ריצה: גרפים לכל חזרה — התאוששות, קדנס ודופק (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_whats_new_unseen` | מה חדש: תג לעדכונים שלא נקראו (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_watch_alerts_tip` | הגדרות: טיפ התראות קוליות בשעון גרמין (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_team_volume_profile` | נפח קבוצתי: מעבר לפרופיל של רץ (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_open_today` | השבוע: "היום עוד פתוח" כשעוד אין ריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_coach_card_actions` | מאמן: פעולות מהירות בכרטיס הרץ (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_map_thumb` | פיד: מפה קטנה בכרטיס הריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_podium_real_heights` | מועדון: פודיום עם תמונות וגבהים לפי התוצאות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_past_day_direct` | השבוע: לחיצה על יום שעבר פותחת ישר את הריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_profile_week_ring` | פרופיל: טבעת התקדמות ליעד השבועי (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_profile_v5_more` | פרופיל v5: השבוע, תאריך הצטרפות ובלוק "עוד" (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_packs_sparkline` | ניהול: מגמת ק"מ לדבוקה והרץ השקט ביותר (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_pack_today` | פיד: פעילות החבר׳ה היום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_swipe` | השבוע: החלקה בין שבועות התוכנית (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_best_km` | ריצה: סימון הק״מ המהיר בפיצולים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_profile_year_card` | פרופיל: השנה במספרים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pack_week_leaderboard` | טבלאות המועדון: השורה שלי נעוצה בתחתית (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_swipe_actions` | התראות: החלקה לסימון כנקרא ולהשתקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_today_session` | ניהול: האימון היום — מי מגיע ומי הגיע (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_pain_list` | ניהול: רשימת דיווחי כאב חדשה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_notif_categories_v2` | התראות: קטגוריות לפי תפקיד, כמו באתר (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_next_workout` | אקדמיה: האימון הבא בדף הבית של המתאמן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_recap` | סיכום שבועי עם תמונה לשיתוף (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_challenges_hub` | מרכז האתגרים בפרופיל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_race_hub` | מרכז מרוץ לכל מרוץ (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_dark_mode` | מצב כהה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_shoes` | נעליים בפרופיל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_staff_athlete` | דף הרץ לצוות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_attendance_day` | נוכחות לפי יום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_scheduled_composer` | הודעות וסקרים מתוזמנים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_annual_story` | השנה שלך: הסיפור השנתי (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_delete_own_post` | פיד: מחיקת פוסט שלי (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_plan_match` | ריצה: לפי התוכנית — מול הק"מ המתוכנן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_club_podium` | מועדון: פודיום המדליות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `notif_unified_senders` | כל ההתראות דרך שולח אחד (שרת) | off |  | `lib/notifications/legacy-transport.ts`, `lib/notifications/unified-flag.ts` | — | `lib/notifications/send.ts` | — | server-gated |
| `native_waiting_money` | מחכה לך: כספים לגבייה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_waiting_setup` | מחכה לך: מי שלא סיים להגדיר את האפליקציה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_ten` | השבוע: 10 שבועות אחרונים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_linked` | פרטי ריצה: חימום ושחרור שנשמרו כריצה נפרדת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_reps_target` | פרטי ריצה: החזרות מול היעד של הדבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_fold_runs` | התראות: ריצות שהסתיימו מקובצות לפי יום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_fold_likes` | התראות: לייקים מקובצים לפי פוסט ודיווחי תקלה מקובצים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_prefs` | התראות: קיצור דרך להעדפות ההתראות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_profile_setup_card` | פרופיל: כרטיס התקדמות ההגדרה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pack_runs` | דבוקות ורצים: מספר ריצות לכל דבוקה השבוע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_account_delete` | מחיקת חשבון מיידית (אפליקציה) | off |  | `app/api/account/delete/route.ts` | — | `app/api/account/delete-request/route.ts` | — | server-gated |
| `native_tabbar_round2` | סרגל לשוניות: מרווחים ופס אטום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_detail_v3` | פירוט ריצה v3 (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pending_email_step` | הרשמה: מייל ודבוקה לפני ההמתנה (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `native_manual_run` | רישום אימון ידני (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_search_start` | חיפוש: מסך פתיחה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_waiting` | תיבה: מחכה לתשובה שלך (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_chat_attachments` | צ׳אט ריצה: כרטיסי אימון, ריצה ותמונה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_chat_plan_edit` | צ׳אט ריצה: עריכת אימון עם הנחיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_watch_changes` | ניהול: שינויים מאז השליחה לשעון (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_match_review` | ניהול: בדיקת התאמת ריצה לאימון (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_pack_home` | דף הדבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_clipboards` | ניהול: לוחות אימון לדבוקות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_rt_strip_hide` | ריצות משותפות: הסתרה מהפס (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_settings_map_prefs` | הגדרות: צבע מפה לפי קצב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_design_n0312` | עיצובי n0312: כרטיס חזרות, בית הניהול, לוח דבוקות והגדרות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_foreground_refresh` | רענון המסכים בחזרה לאפליקציה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_keyboard_forms` | מקלדת בטפסים: הבא / סיום וגלילה לשדה (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `native_reviewer_polish` | תיקוני תצוגה לחשבון הבדיקה של App Review (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_chat_polish` | צ׳אט ריצה: מונה לא נקראו ושליחה חוזרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_route` | ניווט לריצה וקישורים עמוקים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_same_number` | אותו מספר בכל המסכים: ק״מ שבועי, ציון ותכנון היום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_score_explain` | פירוט ריצה: הסבר הציון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_watch_sent_status` | היום: נשלח לשעון או לא, ולנסות שוב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_workout_share` | שיתוף אימון עם חברי המועדון (אפליקציה) | off |  | `lib/workout-shares/server.ts` | — | — | — | server-gated |
| `academy_level_people` | אקדמיה: המתאמנים לפי רמה, והעברה בין רמות (אפליקציה) | off |  | `app/api/academy/members/route.ts` | — | `app/api/academy/trainee-setup/route.ts`, `lib/academy/members.ts` | — | server-gated |
| `native_academy_bulk_band` | אקדמיה: שיוך רמה לכמה מתאמנים יחד (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_feel` | אקדמיה: איך הרגשת? באימון של המתאמן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_pack_capacity` | אקדמיה: קיבולת רמה בהגדרות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_undo_move` | אקדמיה: ביטול העברה של חבר מועדון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_workout_talk` | אקדמיה: השיחה על האימון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_weekly_report` | אקדמיה: הדוח השבועי באפליקציה (תצוגה בלבד) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_surveys` | ניהול: סקרים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_rsvp_ink` | מגיעים לאימון: כפתורי התשובה בעיצוב החדש (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_settings_design` | הגדרות ושיאים אישיים בשפת העיצוב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_status_tone` | פירוט ריצה: צבעי עמידה ביעד (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_inbox_runs_today` | תיבה: ריצות החברים היום בשורה אחת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_type_match` | השבוע: התאמת ריצה לאימון לפי סוג (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_flag_catalog` | ניהול: קטלוג הדגלים להפעלה מדורגת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `workout_library` | ספריית אימונים | off |  | `lib/workouts/library.ts` | — | `app/api/workouts/library/route.ts`, `lib/workouts/library-backfill.ts` | — | server-gated |
| `workout_library_save` | ספריית אימונים: שמירת אימון לספר מתוך המתכנן | off |  | `lib/workouts/library.ts` | — | `app/api/workouts/library/route.ts` | — | server-gated |
| `workout_book_history` | ספר האימונים: כל האימונים מהתוכניות שפורסמו, ועדכון אימון שנשמר ביד | off |  | `lib/workouts/library.ts` | — | `app/api/workouts/library/route.ts`, `lib/features/app-build.ts` +2 | — | server-gated |
| `workout_book_no_duplicates` | ספר האימונים: אותו אימון לא נשמר פעמיים בשמות שונים | off |  admin-only | `lib/workouts/library.ts` | — | `app/api/academy/library/import/route.ts`, `app/api/academy/library/route.ts` +4 | — | server-gated |
| `workout_book_tidy` | ספר האימונים: שם וסוג לפי האימון עצמו, וכל אימון פעם אחת | off |  admin-only | `lib/workouts/library.ts` | — | `app/api/academy/library/route.ts`, `app/api/workouts/library/route.ts` +2 | — | server-gated |
| `book_club_to_trainee` | ספר האימונים: אימון של המועדון נכנס לשבוע של מתאמן אחד בקצבים שלו | off |  admin-only | `lib/academy/club-fit-server.ts` | — | `app/api/academy/day-plan/club-fit/route.ts`, `app/api/academy/day-plan/route.ts` +1 | — | server-gated |
| `pack_manage_right` | מי מנהל את הדבוקות של המועדון: הרשאה אחת בשם | off |  admin-only | `lib/groups/pack-manage-right.ts` | — | `app/api/admin/pack-people/route.ts`, `app/api/athletes/route.ts` +3 | — | server-gated |
| `academy_manages_club_packs` | מי מנהל את הדבוקות של המועדון: גם מנהל האקדמיה, בדבוקות 1-3 | on |  admin-only | `lib/groups/pack-manage-right.ts` | — | `app/api/admin/pack-move/route.ts`, `app/api/admin/pack-people/route.ts` +1 | — | server-gated |
| `packs_both` | הדבוקות והרמות במקום אחד: הרשימה, המטרה לצוות והעברה בלי הודעה | off |  admin-only | `lib/groups/packs-both.ts` | — | `app/api/admin/pack-move/route.ts`, `app/api/admin/packs-both/goal/route.ts` +4 | — | server-gated |
| `academy_open_packs` | אקדמיה: מאמנים ומנהלים פותחים דבוקות ומוסיפים אליהן מתאמנים | off |  admin-only | `lib/academy/open-packs.ts` | — | `app/api/academy/packs/route.ts`, `app/api/admin/registrations/to-academy/route.ts` +1 | — | server-gated |
| `native_packs_both` | ניהול: הדבוקות והרמות במסך אחד (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `academy_sees_club_injured` | הדבוקות והרמות: ניהול האקדמיה רואה את שמות הפצועים של המועדון | off |  admin-only | `lib/groups/packs-both.ts` | — | — | — | server-gated |
| `pack_pace_view` | הדבוקה באימון: שמות וסטייה מקצב היעד, לחברי הדבוקה | off |  admin-only | `lib/packs/pace-view.ts` | — | `app/api/activities/[id]/pack-result/route.ts`, `app/api/packs/[id]/cheer/route.ts` +3 | — | server-gated |
| `coach_packs_overview` | ממשק מאמן: דבוקות ודחיפה מהספרייה | off |  | `app/api/coach/packs/overview/route.ts`, `lib/coach/packs-overview.ts` | — | — | — | server-gated |
| `pack_send_record` | אימון מהספרייה לדבוקה: שליחה חוזרת מחליפה את הקודמת בגרמין | off |  | `lib/garmin/pack-send.ts` | — | `app/api/garmin/push-workouts/route.ts`, `lib/garmin/push-week.ts` | — | server-gated |
| `ask_coach_unhandled` | שאלות למאמן שלא טופלו + תזכורת למאמן, ואחרי יום למובילי הדבוקה | off |  | `lib/academy/ask-coach-unhandled-server.ts` | — | `app/api/academy/threads/unhandled/close/route.ts`, `app/api/academy/threads/unhandled/route.ts` +4 | — | server-gated |
| `ask_coach_close` | שאלות למאמן: סגירת שאלה בלי לכתוב תשובה | off |  | `lib/academy/ask-coach-unhandled-server.ts` | — | `app/api/academy/threads/unhandled/close/route.ts` | — | server-gated |
| `survey_by_pack` | סקרים: תוצאות לפי דבוקה (צוות) | off |  | `app/api/surveys/[id]/by-pack/route.ts`, `lib/survey-by-pack.ts` | — | — | — | server-gated |
| `pack_leader_status` | מוביל דבוקה: מי עשה את האימון ומי מחכה לתשובה | off |  | `app/api/packs/[id]/leader-status/route.ts`, `app/api/packs/[id]/leaders/route.ts`, `lib/packs/leader-status.ts` | — | `lib/academy/missed-streak-leaders-server.ts`, `lib/access/org-overview.ts` +1 | — | server-gated |
| `pain_answers_to_leaders` | תשובת הכאב אחרי ריצה: למוביל הדבוקה ולמאמן של המתאמן | off |  admin-only | `lib/feedback/pain-relations.ts` | — | `app/api/packs/[id]/pain-answers/route.ts`, `lib/access/access-map.ts` +2 | — | server-gated |
| `native_pack_page` | עמוד דבוקה (Sub 3): שם, מאמן, השבוע וחברים עם שיא | off |  | `app/api/pack-page/route.ts`, `lib/packs/pack-page.ts` | — | — | — | server-gated |
| `native_pro_tab` | טאב מקצועי: דגשים, כוח ותזונה לשבוע | off |  | `app/api/admin/pro/week/route.ts`, `app/api/pro/week/route.ts`, `lib/pro/week.ts` | — | — | — | server-gated |
| `native_sponsors` | חסויות: כרטיס נותני חסות בבית המועדון ובעמוד אירוע | off |  | `app/api/sponsors/route.ts`, `lib/sponsors/manage-server.ts`, `lib/sponsors/sponsors.ts` | — | — | — | server-gated |
| `watch_plan_diff_log` | שליחה לשעון: רישום כשהאימון שונה מהתוכנית | off |  | `lib/watch/plan-diff.ts` | — | `lib/garmin/push-week.ts`, `lib/watch/types.ts` | — | server-gated |
| `native_season_change` | מעבר עונה: אישור דבוקה ופתיחת עונה | off |  | `app/api/admin/season/next/route.ts`, `app/api/season/next/route.ts`, `lib/season/change.ts` | — | `app/api/admin/season/next/open/route.ts` | — | server-gated |
| `native_academy_online` | האקדמיה ONLINE: תוכן, זום ויעדים אישיים (אפליקציה) | off |  | `lib/academy/online-server.ts`, `lib/academy/online.ts` | — | `app/api/academy/online/track/route.ts` | — | server-gated |
| `academy_track_choice` | אקדמיה: בחירת מסלול לכל מתאמן, TEAMS או ONLINE (מנהל האקדמיה) | on |  | `lib/academy/online-server.ts`, `lib/academy/online.ts` | — | `app/api/academy/online/track/route.ts` | — | server-gated |
| `academy_track_from_form` | אקדמיה: מסלול לפי הטופס, כשהצוות עוד לא בחר | off |  | `lib/academy/track-rule.ts` | `components/academy/TrackPacks.tsx` | `app/api/academy/summary/route.ts`, `app/api/academy/track-packs/route.ts` +10 | — | server-gated |
| `academy_online_apart` | אקדמיה: מתאמני ONLINE בנפרד מהאימונים של המועדון | off |  | `lib/academy/online-apart.ts` | — | `app/api/attendance/real/route.ts`, `app/api/attendance/route.ts` +3 | — | server-gated |
| `academy_track_audience` | אקדמיה: הודעה או סקר למסלול אחד | off |  | `lib/academy/track-audience.ts` | — | `app/api/academy/track-audience/route.ts` | — | server-gated |
| `coach_cover` | אקדמיה: מאמן מחליף לימים שבהם המאמן לא נמצא (לכל המועדון) | off |  admin-only | `lib/academy/coach-cover.ts` | — | `app/api/academy/coach-cover/route.ts`, `components/academy/AcademyThreadPanel.tsx` +3 | — | server-gated |
| `native_academy_track_marks` | אקדמיה: סימון המסלול ברשימות (אפליקציה) | off |  | `lib/academy/online.ts` | — | `lib/academy/online-server.ts` | — | server-gated |
| `academy_no_plan_said` | אקדמיה: "אין תוכנית" ברשימת המתאמנים ובשבוע שלהם באתר, למי שאין לו דבוקה ולא שבוע משלו | off |  | `lib/academy/no-plan-said.ts` | — | `app/api/academy/adherence/route.ts`, `app/api/academy/members/route.ts` | — | server-gated |
| `native_no_plan_said` | אקדמיה: "אין תוכנית" וכפתור לכתיבת השבוע למי שאין לו דבוקה ולא שבוע משלו (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_track_audience` | אקדמיה: הודעה למסלול אחד (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_academy_form_track` | טופס האקדמיה לפי מסלול: מי שבחר ONLINE לא נשאל על רמה, וגם מי שכבר מתאמן נשאל על המסלול (אפליקציה; גם לפני כניסה) | off | yes | — | — | — | — | catalog-only |
| `native_academy_hub` | מרכז האקדמיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `ai_week_suggest` | הצעה לשבוע הבא לדבוקה (מאמן) | off |  | `lib/coach/week-suggestion-server.ts`, `lib/coach/week-suggestion.ts` | — | — | — | server-gated |
| `native_club_records_partial` | שיאים: מציג חלק בזמן טעינה | off |  | — | — | — | — | catalog-only |
| `native_week_rings_own_feed` | טבעות השבוע מהפיד שלי | off |  | — | — | — | — | catalog-only |
| `native_mgmt_quiet` | ניהול: מסך בית שקט | off |  admin-only | — | — | — | — | catalog-only |
| `native_joiners_in_progress` | בקשות הצטרפות: גם מי שבתהליך | off |  | — | — | — | — | catalog-only |
| `native_club_day_bars` | מועדון: עמודות ק״מ יומיות לדבוקות וקו "שבוע חדש" (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `pack_feed_audience` | הודעה לדבוקה: רק הדבוקה רואה בפיד | off |  | `lib/feed/audience.ts` | — | `lib/feed/announce.ts`, `lib/publish/reach.ts` | — | server-gated |
| `ask_coach_leader_routing` | שאלה למאמן: גם למובילי הדבוקה | off |  | `app/api/academy/threads/messages/route.ts` | — | `lib/academy/ask-coach.ts` | — | server-gated |
| `native_owner_flags` | ניהול: הפיצ׳רים שלי — הדלקה אצלי או לכולם (בעלים בלבד) | off |  | — | — | — | — | catalog-only |
| `signup_assignment` | שאלון הרשמה: שיוך לדבוקה או לאקדמיה | off |  | `app/api/public/signup/status/route.ts`, `lib/join/assignment.ts` | — | — | — | server-gated |
| `content_items` | כלי תוכן: אירוע, זום ופריט תוכן | off |  | `app/api/content/items/route.ts`, `lib/content/items.ts` | — | `app/api/pro/white-papers/[id]/route.ts`, `app/api/pro/white-papers/route.ts` +2 | — | server-gated |
| `feed_my_week` | פיד: "השבוע שלי" בראש הפיד (אפליקציה) | off |  | `app/api/feed/my-week/route.ts`, `lib/feed/my-week.ts` | — | — | — | server-gated |
| `notif_workout_share` | התראה על שיתוף אימון | off |  | `lib/workout-shares/server.ts` | — | — | — | server-gated |
| `joiners_in_progress` | מצטרפים: רשימת "בדרך" ותזכורת לכל מי שנספר למעלה | off |  | `lib/onboarding/in-progress.ts` | `components/admin/OnboardingFunnel.tsx` | — | — | server-gated |
| `notif_official_result_self` | מרוץ: הרץ מקבל התראה על התוצאה הרשמית שלו | off |  | `lib/race-live/official-results-server.ts` | — | — | — | server-gated |
| `notif_broadcast_inbox` | התראות: הודעות מועדון נשמרות גם בתיבת ההתראות | off |  | `lib/notifications/send.ts` | — | — | — | server-gated |
| `notif_pain_alert_job` | התראת כאב שלא יצאה נשלחת לצוות מעצמה | off |  | `lib/feedback/pain-alert-job.ts` | — | — | — | server-gated |
| `day_report` | היום: דיווח ״לא רצתי היום״ בלי סיבה, בלי התראה לאף אחד | off |  | `lib/feedback/day-report.ts` | — | `app/api/day-report/route.ts` | — | server-gated |
| `notif_hard_ask_alert_retry` | התראות "קשה מאוד" ו"בקשת משוב" שלא יצאו נשלחות לצוות מעצמן | off |  | `lib/feedback/hard-ask-alert.ts` | — | — | — | server-gated |
| `pain_alert_management` | התראת כאב למאמן: נחשבת ניהול המועדון, מחכה לבוקר ומגיעה פעם אחת | off |  admin-only | `lib/feedback/pain-alert-management.ts` | — | — | — | server-gated |
| `push_neutral_text` | התראות: על מסך נעול בלי כאב, פציעה, דופק, שינה או סכומים. הפרטים במסך ההתראות | off |  | `lib/notifications/neutral-push.ts` | — | — | — | server-gated |
| `notif_quiet_hold` | שעות שקט: תוכנית ותזכורת אימון נשלחות בסוף החלון במקום להיעלם | off |  | `lib/notifications/quiet-hours.ts` | — | — | — | server-gated |
| `notif_thread_replies` | התראות: תגובה בשרשור מגיעה לכל מי שהגיב בו | off |  | `lib/feed/notify.ts` | — | — | — | server-gated |
| `notif_read_sync` | התראות: "סימון הכל כנקרא" מסונכרן בין מכשירים | off |  | `lib/notifications/read-sync.ts` | `app/(app)/dashboard/notifications/page.tsx` | — | — | server-gated |
| `pace_band_setting` | טווח קצב כהגדרה: מתאמן > דבוקה > מועדון (ברירת מחדל ±2) | off |  | `app/api/pace-band/club/route.ts`, `app/api/pace-band/overrides/route.ts`, `app/api/pace-band/pack/[id]/members/route.ts` +9 | — | `app/api/academy/segments/route.ts`, `app/api/plan-execution/route.ts` +5 | — | server-gated |
| `profile_v5` | פרופיל v5: חמש לשוניות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `pack_standing` | פרופיל v5: המקום שלי בדבוקה (שרת) | off |  | `lib/profile/pack-standing.ts` | — | `app/api/athletes/[id]/pack-rank/route.ts` | — | server-gated |
| `native_error_card_screenshot` | דיווח תקלה: צילום מסך מוסתר של כרטיס השגיאה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_msg_open_post` | הודעות: הקשה על עדכון מועדון או פוסט נעוץ פותחת אותו (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_unhandled_hours` | שעות עד "לא טופל" (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_summary` | השבוע: סיכום שבועי, עריכה ושיתוף (אפליקציה) | off |  | `lib/week-summary/model.ts`, `lib/week-summary/sender.ts` | — | — | — | server-gated |
| `native_offline_reconnect` | בלי רשת: רענון אוטומטי כשהרשת חוזרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_race_day_staff` | יום מרוץ: מצב הצוות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_stories_admin` | סיפורים: ניהול (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_server_errors` | שגיאות השרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_plan_execution_server` | ביצוע מול תוכנית מהשרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_signups_pipeline` | הצטרפות: מסלול ההרשמות לצוות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_teammate_profile_v2` | פרופיל חבר v2 (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_social_notifications` | התראות חברתיות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `staff_color_contrast` | צוות: בדיקת ניגודיות (WCAG) בבחירת צבע | off |  | — | `components/share/PackShareFlow.tsx`, `components/share/WorkoutShareEditor.tsx` | — | — | web-read |
| `editor_phone_preview` | עורכי הודעות: תצוגת טלפון חיה (צוות, אתר) | off |  | `lib/scheduled-composer/view.ts` | `app/(app)/dashboard/content/publish/page.tsx`, `app/(app)/dashboard/staff/scheduled/page.tsx`, `components/publish/PublishPreview.tsx` | `components/publish/PhonePreview.tsx` | — | server-gated |
| `ai_personal_chat` | מאמן AI אישי (צ׳אט פרטי על האימונים שלי) | off |  | `app/api/ai-coach/route.ts`, `lib/ai-coach/limits.ts`, `lib/ai-coach/service.ts` | `app/(app)/dashboard/coach-chat/page.tsx` | — | — | server-gated |
| `week_km_unified` | השבוע ופרופיל: מספר ק״מ מתוכנן אחד לשבוע (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `week_hero_v2` | השבוע: כרטיס טבעות, רצועת ימים ודירוג דבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `club_v2` | מועדון v2: ביצוע · בריאות · אנשים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `dark_mode_v1` | מצב כהה: שלושה מסכי ניסיון (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `mgmt_money_admin_without_flag` | כסף: נפתח למנהלים גם בלי דגל הכספים (אפליקציה) — החלטת בעלים | off |  | — | — | — | — | catalog-only |
| `native_feed_pencil_on_bar` | פיד: עיפרון הכתיבה צמוד מעל סרגל הלשוניות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_scope_pack_default` | פיד: פתיחה על "הדבוקה שלי" לרצים בדבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_new_screen_states` | מסכים חדשים: מצבי ריק ושגיאה בלי מסך לבן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_roi_set` | הפיצ׳רים שלי: מתג "סט רועי" (אפליקציה, בעלים בלבד) | off |  | — | — | — | — | catalog-only |
| `native_inapp_video` | כוח: סרטוני תרגילים בתוך האפליקציה (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_chat_kit` | צ׳אט דבוקה: בועות, רשימה ושורת כתיבה אחידות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_chat_bubbles` | צ׳אט: מראה חדש לבועות ההודעות (אפליקציה) | off |  | — | — | `lib/academy/thread-ticks.ts`, `lib/features/app-build.ts` | — | catalog-only |
| `native_mgmt_v4_parity` | ניהול v4: כותרות, כרטיס לא משובצים, דיסקית דבוקה וחיפוש חברים (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_lifecycle` | ניהול: מחזור חיי חבר — עזיבה, הפסקה וחזרה (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_pack_requests` | ניהול: בקשות מעבר דבוקה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_registrations_v2` | ניהול: בקשות הצטרפות — רשימה חדשה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_week_shift` | אקדמיה: הזזת שבוע — שורת הזזת ימים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pace_alerts_pref` | אקדמיה: בחירת התראות קצב בשעון למתאמנים (אפליקציה) | off |  | `lib/academy/pace-alerts.ts` | — | `app/api/academy/me/pace-alerts/route.ts` | — | server-gated |
| `native_after_workout` | אחרי אימון: מי רץ היום לפי דבוקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_coach_publish` | צוות: מרכז פרסום — כניסה לעורכים הקיימים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_photo_admin` | תמונות: עריכת מנהלים — ביטול, תמונת שער והצמדה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `academy_monitoring_v1` | אקדמיה: מעקב RPE וכאב בלוח השבוע ובהיום של המאמן | on |  | `app/api/academy/coach-today/route.ts`, `app/api/academy/week-board/route.ts`, `lib/academy/monitoring-server.ts` +2 | — | — | — | server-gated |
| `web_admin` | מדרגות web: פאנל ניהול למחשב (צוות בלבד) | off |  | `app/api/admin/web-admin/access/route.ts`, `lib/web-admin/gate.ts` | `components/plan-deadline/PlanDeadlineCard.tsx`, `components/web-admin/WeekEditor.tsx` | `components/web-admin/PlannerDoor.tsx` | — | server-gated |
| `web_plan_table` | האתר: טבלת השבוע במקום המתכנן הישן | off |  | — | `components/web-admin/AdminShell.tsx`, `components/web-admin/WeekEditor.tsx` | `components/web-admin/PlannerDoor.tsx`, `components/web-admin/WeekSource.tsx` +1 | — | web-read |
| `web_old_planner_closed` | האתר: המתכנן הישן סגור, והכתובת שלו פותחת את טבלת השבוע | off |  | — | `components/web-admin/WeekEditor.tsx` | `components/web-admin/PlannerDoor.tsx`, `lib/web-admin/planner-door.ts` | — | web-read |
| `web_quiet_line` | האתר, אקדמיה: משפט אחד על מי שלא רצו, וכפתור לשיחה | off |  | `lib/academy/quiet-line.ts` | `components/academy/AcademyMembers.tsx`, `components/academy/AcademyShell.tsx`, `components/academy/MemberSheet.tsx` | — | — | server-gated |
| `plan_push_down_retry` | תוכנית שבועית: שליחה חוזרת אוטומטית לשעון אחרי תקלה ב-Garmin | off |  | `lib/plan-builder/server.ts` | — | — | — | server-gated |
| `watch_new_before_old` | שליחה לשעון Garmin: האימון החדש נכנס לפני שהקודם נמחק | off |  admin-only | `lib/watch/new-first.ts` | — | `lib/day-session/watch.ts`, `lib/garmin/push-week.ts` +1 | — | server-gated |
| `watch_sent_date` | מילים: אימון שנשלח לגרמין נאמר עם יום השליחה, ולא "בשעון" | off |  | `app/api/academy/week-board/route.ts`, `lib/academy/sent-date.ts` | `app/(app)/dashboard/plan/new/page.tsx` | `lib/academy/day-cards.ts`, `lib/academy/today-server.ts` +3 | — | server-gated |
| `academy_one_programme` | אקדמיה: תוכנית אחת לכל הרמות, רמה אחרי רמה, ופרסום אחד | off |  admin-only | `lib/academy/programme/route-gate.ts` | — | `app/api/academy/programme/route.ts` | — | server-gated |
| `native_academy_one_programme` | אקדמיה: המסכים של תוכנית אחת לכל הרמות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `watch_changed_days_only` | שליחה לשעון Garmin: תיקון בשבוע של מתאמן שולח רק את הימים שהשתנו | off |  admin-only | `lib/plan-builder/server.ts` | — | `app/api/plan-builder/weeks/[week]/route.ts`, `lib/garmin/push-week.ts` | — | server-gated |
| `academy_resend_apple` | אקדמיה: שליחת השבוע השמור גם ל-Apple Watch | off |  admin-only | `app/api/academy/dispatch/resend/route.ts`, `app/api/academy/members/route.ts` | — | `lib/academy/members.ts` | — | server-gated |
| `resend_published_only` | אקדמיה: שליחה חוזרת לשעון רק של שבוע שפורסם | off |  admin-only | `app/api/academy/dispatch/resend/route.ts`, `app/api/academy/dispatch/route.ts`, `lib/watch/send-preview-server.ts` | — | `app/api/watch/preview/route.ts`, `lib/watch/send-words.ts` | — | server-gated |
| `usage_view` | שימוש באפליקציה ובאתר: טבלאות לבעלים בלבד | off |  admin-only | `app/api/admin/usage/route.ts` | `components/admin/AdminControlRoom.tsx` | — | — | server-gated |
| `super_user_roles` | תפקיד מנהל: נתינה והסרה רק מחשבון ההרשאות הראשי | off |  admin-only | — | — | `app/api/admin/roles/route.ts`, `app/api/admin/super/roles/route.ts` +2 | — | catalog-only |
| `super_user_all_roles` | שאר התפקידים: נתינה והסרה מחשבון ההרשאות הראשי, עם רישום | off |  admin-only | — | — | `app/api/admin/super/roles/route.ts`, `lib/admin/super-roles.ts` | — | catalog-only |
| `signin_ledger` | כניסה: רישום של כל כניסה | off |  admin-only | `lib/auth/phone-step.ts` | — | `lib/auth/sign-in-record.ts`, `lib/auth/synthetic-session.ts` | — | server-gated |
| `staff_old_browser_refused` | כניסה: דפדפן שנזכר לא פותח חיבור חדש לצוות | off |  admin-only | — | — | `app/api/auth/silent-session/route.ts`, `lib/auth/sign-in-record.ts` | — | catalog-only |
| `staff_new_device_step` | כניסה: טלפון חדש של הצוות מחכה לאישור | off |  admin-only | `lib/auth/phone-step.ts` | — | — | — | server-gated |
| `signin_any_case` | כניסה: אותיות גדולות או קטנות במייל לא משנות | off |  admin-only | — | — | `app/api/athletes/connect/route.ts`, `app/api/auth/email-code/route.ts` +3 | — | catalog-only |
| `removed_reason_line` | כניסה: שורה שמסבירה למי שהוסרו למה יצאו מהחשבון | off |  admin-only | — | — | `lib/auth/ended-line.ts` | — | catalog-only |
| `signin_neutral_answer` | כניסה עם מייל: אותה תשובה לכל כתובת (לכל המועדון) | off |  admin-only | `lib/auth/neutral-answer.ts` | — | `app/api/auth/email-code/route.ts`, `components/auth/EmailCodeSheet.tsx` | — | server-gated |
| `signin_password` | כניסה: סיסמה שבוחרים, ואחריה קוד במייל | off |  admin-only | `app/api/auth/password/forgot/route.ts`, `app/api/auth/password/route.ts`, `app/api/public/join/password/route.ts` | — | `app/api/me/password/route.ts`, `lib/auth/member-password.ts` +1 | — | server-gated |
| `join_account_first` | הרשמה חדשה: קודם חשבון, אחר כך טופס, וחשבון אחד לכל אדם (לכל המועדון) | off |  admin-only | `lib/auth/apple-signin.ts`, `lib/auth/one-account.ts` | — | `app/api/admin/registrations/approve/route.ts`, `app/api/auth/apple/route.ts` +3 | — | server-gated |
| `staff_password_reset` | כניסה: אדמין שולח לחבר קישור לבחירת סיסמה | off |  admin-only | — | — | `lib/auth/password-link-switch.ts`, `lib/auth/password-link.ts` | — | catalog-only |
| `staff_shared_password_closed` | כניסה: הסיסמה המשותפת של הצוות סגורה (לכל המועדון) | off |  admin-only | `lib/auth/shared-password.ts` | — | `app/api/admin/login/route.ts` | — | server-gated |
| `self_delete_proven_address` | מחיקת חשבון: טופס נפרד מחפשים רק לפי כתובת מייל שאומתה | off |  admin-only | — | — | `lib/account/proven-address.ts`, `lib/account/self-delete.ts` | — | catalog-only |
| `self_delete_form_note` | מחיקת חשבון: שורה על טופס שמולא בנפרד | off |  admin-only | — | `components/profile/DeleteFormNote.tsx` | `app/api/account/delete/route.ts`, `lib/account/form-note.ts` | — | web-read |
| `deletion_finish` | מחיקת חשבון: השלמה של מחיקה שנקטעה, בידי מנהל-על (לכל המועדון) | off |  admin-only | `app/api/admin/people/finish-deletion/route.ts` | — | `lib/account/deletion-finish.ts` | — | server-gated |
| `deletion_left_open_notice` | מחיקת חשבון: התראה לצוות על מחיקות שנקטעו (לכל המועדון) | off |  admin-only | `app/api/account/delete/route.ts`, `app/api/account/delete-request/route.ts`, `lib/account/left-open.ts` | — | `app/api/cron/tick/route.ts` | — | server-gated |
| `club_records_serve_old` | שיאי המועדון: הטבלה השמורה מוצגת מיד ומתעדכנת ברקע (לכל המועדון) | off |  admin-only | `lib/prs/club-records-store.ts` | — | — | — | server-gated |
| `only_me_everywhere` | ריצה שסומנה "רק אני": גם לא בשיאים, בתוצאות מרוץ ובכרטיסי שיא (לכל המועדון) | off |  admin-only | `lib/feed/only-me.ts` | — | `app/api/activities/analysis/route.ts`, `app/api/athletes/[id]/records/run/[activityId]/route.ts` +17 | — | server-gated |
| `club_result_approval` | תוצאה שנכנסת לעשירייה הראשונה ממתינה לאישור מנהל (לכל המועדון) | off |  admin-only | `app/api/features/[feature]/enablements/route.ts`, `lib/result-approval/store.ts`, `lib/result-approval/tables.ts` | `app/(app)/dashboard/teammate/[id]/records/[bucket]/page.tsx`, `components/profile/AthleteProfileBody.tsx`, `components/result-approvals/ResultApprovalsRow.tsx` | `app/api/academy/benchmarks/route.ts`, `app/api/activities/analysis/route.ts` +17 | — | server-gated |
| `file_library` | ספריית קבצים למנהלים (לכל המועדון) | off |  admin-only | — | `components/file-library/FilesRow.tsx` | `app/(app)/dashboard/files/page.tsx`, `app/api/admin/files/folders/route.ts` +3 | — | web-read |
| `club_sponsors` | חסויות: פתיחה, סגירה ועריכה למנהלים (לכל המועדון) | off |  admin-only | — | `components/sponsors/SponsorsRow.tsx` | `app/(app)/dashboard/sponsors/page.tsx`, `app/api/admin/sponsors/route.ts` +1 | — | web-read |
| `club_sponsor_benefits` | חסויות: הטבות לפי קהל, לחברי המועדון (לכל המועדון) | off |  admin-only | `app/api/sponsors/benefits/route.ts` | — | — | — | server-gated |
| `merge_moves_apple` | חיבור שני חשבונות: הכניסה עם Apple עוברת לחשבון שנשאר | off |  admin-only | — | — | `app/api/admin/registrations/link/route.ts`, `lib/auth/merge-apple.ts` +1 | — | catalog-only |
| `member_set_email` | הגדרות: הוספת כתובת מייל עם קוד, למי שנכנסו עם Strava | off |  admin-only | — | — | `app/api/me/data-sources/disconnect/route.ts`, `app/api/me/email/route.ts` +3 | — | catalog-only |
| `watch_club_after_academy` | שליחה לשעון Garmin אחרי עזיבת האקדמיה: אימון המועדון במקום הקודם (לחשבון אחד בלבד) | off |  admin-only | `lib/watch/left-academy.ts` | — | — | — | server-gated |
| `watch_cancelled_off` | שליחה לשעון Garmin: אימון שבוטל יורד מהשעון (לחשבון אחד בלבד) | off |  admin-only | `lib/watch/cancelled-off.ts` | — | `lib/garmin/push-week.ts` | — | server-gated |
| `watch_send_after_approval` | שליחה לשעון Garmin: מי שאושר באמצע השבוע מקבל את השבוע מיד | off |  admin-only | `lib/watch/after-approval.ts` | — | — | — | server-gated |
| `watch_ran_by_content` | שליחה לשעון Garmin: אימון שכבר רצו לא נשלח שוב כשמשתנה הסדר באותו יום | off |  admin-only | `lib/watch/ran-sessions.ts` | — | `lib/garmin/push-week.ts` | — | server-gated |
| `watch_second_workout` | אימון שני באותו יום: הוספה ממסך היום, וטיפול בו בשעון (שרת) | off |  admin-only | `app/api/academy/day-plan/route.ts`, `app/api/academy/dispatch/route.ts`, `app/api/garmin/push-workouts/route.ts` +2 | — | `lib/academy/unsent-days.ts`, `lib/watch/changes.ts` | — | server-gated |
| `day_session_second` | אימון ליום אחד: אימון שני באותו תאריך, לדבוקות אחרות (מוצג, לא נשלח לשעון) | off |  admin-only | `lib/day-session/second.ts` | — | `app/api/day-session/route.ts`, `app/api/day-session/second/route.ts` +7 | — | server-gated |
| `native_day_session_second` | אימון שני באותו תאריך: המסכים של המאמן באפליקציה (להפעיל יחד עם "אימון ליום אחד: אימון שני באותו תאריך") | off |  admin-only | — | — | — | — | catalog-only |
| `native_prep_week_dates` | תכנון: מספר השבוע בהכנה והתאריכים שלו (אפליקציה) | off |  admin-only | `lib/plan-builder/prep.ts` | — | `app/api/plan-builder/config/route.ts` | — | server-gated |
| `native_opening_film` | פתיחת האפליקציה המצוירת (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_today_screen` | מסך "היום" בראש השבוע: האימון של היום, והאם הוא ב-Garmin (אפליקציה) | off |  admin-only | `lib/plans/today-change.ts` | — | — | — | server-gated |
| `native_trainee_pro` | מקצועי למתאמן: העיצוב החדש, עם תמונה למעלה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_coach_pro` | מקצועי למאמן: תמונת מצב לפי דבוקה, ומסך ריצה עם מפה וגרפים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_pack_vs_plan` | מקצועי למאמן: דבוקה שלמה מול התכנון, סט אחרי סט (אפליקציה) | off |  admin-only | `app/api/coach/pack-runs/route.ts` | — | — | — | server-gated |
| `no_run_alert_handled` | צוות: התראת "בלי ריצה" אפשר לסמן "בטיפול", עם מי ומתי | off |  admin-only | — | — | `app/api/academy/members/route.ts`, `app/api/coach/alerts/handled/route.ts` +4 | — | catalog-only |
| `plan_kept_outside` | אקדמיה: סימון "התוכנית נכתבת מחוץ למערכת", מעקב בלבד בלי שליחה לשעון (לכל המועדון) | off |  admin-only | — | — | `lib/watch/monitor-only.ts` | — | catalog-only |
| `plan_kept_outside_person` | הסימון של מי שהתוכנית שלהם נכתבת מחוץ למערכת (נקבע בעמוד המתאמנים) | off |  admin-only | — | — | `lib/watch/monitor-only.ts` | — | catalog-only |
| `native_second_workout_app` | אימון שני באותו יום: המסכים באפליקציה | off |  admin-only | — | — | `app/api/activities/route.ts`, `lib/features/app-build.ts` | — | catalog-only |
| `native_club_second_workout` | המתכנן באפליקציה: הוספת אימון שני לאותו יום בשבוע המועדון (להפעיל אחרי ששליחה לשעון לא שולחת שוב אימון שכבר רצו) | off |  admin-only | — | — | — | — | catalog-only |
| `plan_days_while_reading` | בונה התוכנית: הימים שכבר נקראו, עוד לפני שהקריאה נגמרת (שרת) | off |  | `lib/plan-builder/server.ts` | — | — | — | server-gated |
| `watch_send_preview` | לפני שליחה לשעון: תצוגה של מה שיישלח, ומה השתנה בשליחה חוזרת | off |  | — | — | `app/api/academy/day-plan/route.ts`, `app/api/garmin/push-workouts/route.ts` +3 | — | catalog-only |
| `delete_sent_refused` | מחיקה: השרת לא מוחק שבוע שנשלח לשעון, סבב או הזמנה שנשלחו לפודיום, ותג של אתגר | off |  admin-only | `lib/deletes/sent.ts` | — | `app/api/admin/podium/orders/[id]/route.ts`, `app/api/plans/route.ts` | — | server-gated |
| `saturday_plan_push` | הודעה על התוכנית לשבוע: פעם אחת לכל אחד, בשעה העגולה או בשבת ב-18:00 | off |  admin-only | `lib/plan-builder/week-told.ts` | `components/web-admin/WeekEditor.tsx` | `app/api/plan-builder/weeks/[week]/publish/route.ts`, `app/api/plan-builder/weeks/[week]/route.ts` +1 | — | server-gated |
| `coach_plan_deadline` | תוכנית לשבוע הבא: תזכורת למאמנים בשישי ב-12:00, הזנה עד שבת ב-14:00, ויציאה בשבת ב-18:00 | off |  admin-only | `app/api/plan-builder/config/route.ts`, `app/api/plan-builder/weeks/[week]/publish/route.ts`, `lib/plan-builder/deadline.ts` +1 | `components/plan-deadline/PlanDeadlineCard.tsx`, `components/web-admin/WeekEditor.tsx` | `app/api/plan-builder/deadline/route.ts`, `app/api/plan-builder/weeks/[week]/route.ts` +2 | — | server-gated |
| `send_approval_gate` | שליחה לקבוצה: יוצאת רק אחרי אישור של בעל המועדון, שעה לפני | off |  admin-only | `lib/notifications/send-approval-switch.ts` | — | `app/api/academy/copy-week/route.ts`, `app/api/academy/day-plan/route.ts` +19 | — | server-gated |
| `plan_timed_stopped_notice` | תכנון: שבוע מתוזמן שנעצר בגלל שינוי של מישהו אחר, הודעה למי שתזמן | off |  | `lib/plan-builder/timed-stopped.ts` | — | — | — | server-gated |
| `no_source_nudge` | תזכורת אחת למי שעוד לא חיבר מקור נתונים (24 שעות אחרי האישור) | off |  | `lib/data-sources/no-source-nudge.ts` | — | — | — | server-gated |
| `pack_leader_welcome` | מוביל דבוקה: חדשים בדבוקה וברכה בלחיצה | off |  admin-only | `app/api/packs/[id]/newcomers/route.ts`, `lib/packs/welcome.ts` | — | `lib/packs/welcome-server.ts` | — | server-gated |
| `pack_chat_joined_line` | צ׳אט דבוקה: שורה כשמישהו מצטרף לדבוקה | off |  admin-only | `lib/group-chat/joined-line.ts` | — | — | — | server-gated |
| `native_mgmt_trends` | ניהול: מגמות (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_money_v5` | ניהול: כסף וניהול, כלים בקבוצות (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_weather_next` | מזג האוויר על האימון הבא (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_tester_screen` | מסך בדיקות, רק בגרסאות TestFlight (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_rows` | ניהול: האקדמיה כשורות (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_person_rows` | ניהול: שורה אחת לכל אדם בדבוקה ובחברים (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_watch_flow` | אקדמיה: מצב השעון לכל יום ושליחה באישור (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_club_plan_guard` | תכנון: שאלה לפני שמירה על שבוע קיים (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_trainee_week_editor` | אקדמיה: עריכת שבוע שלם למתאמן אחד (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_chat_people` | צ׳אט קבוצה: מי נמצא בשיחה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_chat_photo_gallery` | צ׳אט קבוצה: כל התמונות בגלריה אחת (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_trainee_charts` | אקדמיה: גרפי ההתקדמות של המתאמן (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_trainee_reminder_time` | אקדמיה: שעת התזכורת של הבוקר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_photo_albums` | תמונות: אלבומים לפי שבוע ואירוע (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_mgmt_design_rest` | ניהול: העתקת שבוע, יומן ומאיפה הגיעו (אפליקציה) | on |  admin-only | — | — | — | — | catalog-only |
| `native_hebrew_default` | עברית למי שלא בחרו שפה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_content_desk` | תוכן: מה פורסם ותיקיות תמונות (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_fold` | תוכנית: ימים מקופלים, והתוכנית בעמוד הריצה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_clear_answers` | תוכן ותכנון: תשובה ברורה כשלא ידוע אם נשמר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_connect_v2` | חיבורים: הסבר לפני חיבור Garmin או Strava ואפשרות לדחות (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_garmin_page_style` | חיבורים: דף הכניסה של Garmin בעיצוב של Garmin (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_week_sun_sat` | ק״מ שבועי מיום ראשון עד שבת (אפליקציה ואתר) | off |  admin-only | `lib/week-choice-club.ts` | — | `app/(app)/dashboard/activities/page.tsx`, `lib/week-choice-client.ts` | — | server-gated |
| `native_academy_manager_report` | אקדמיה: סיכום שבועי למנהלים (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_plan_note` | תכנון: הסבר לצוות האקדמיה על שבוע המועדון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_pain_scope_words` | דיווחי כאב: של מי הדיווחים שבמסך (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_unhandled_on_home` | אקדמיה: ״לא טופל״ בראש הרשימה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_waiting_to_send` | פיד: מה שלא נשלח מחכה בטלפון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_quiet_chat` | אקדמיה: מעבר מהודעה לשיחה הפרטית (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_weather_pace_hint` | מזג האוויר: הצעת קצב בחום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_queue_last_week` | משובים: ריצות מהשבוע שעבר שעוד מחכות (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_remove_workout` | תכנון: הסרה והוספה של אימון בשבוע המועדון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_bold_text` | תצוגה: טקסט מודגש לפי הגדרת הטלפון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_own_runs_no_plan` | מקצועי: הריצות שלי בשבוע בלי תוכנית (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_step_edit` | תכנון: להזיז ולהסיר שלב בעריכת אימון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_run_map_point` | ריצה ביחד: בחירת נקודת מפגש על המפה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_undo_decline` | הרשמות: ביטול דחייה עד עשר דקות אחריה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_ask_unsent_week` | תכנון: שאלה לפני החלפת שבוע שמור שלא נשלח (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_trainee_take_back` | אקדמיה: ביטול פרסום של שבוע מתאמן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_review_newer` | אקדמיה: שאלה לפני שמשוב מחליף משוב של מאמן אחר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_same_day` | אקדמיה: שני אימונים ביום, ולכל אחד תוצאה משלו (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_new_day_reread` | תצוגה: קריאה מחדש כשמתחיל יום חדש והאפליקציה פתוחה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_tabs_remembered` | תצוגה: סרגל הלשוניות נפתח כמו בפעם הקודמת (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_pack_request_waiting` | הפרטים שלי: בקשה לעבור דבוקה שעוד מחכה לתשובה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_trainee_week_row` | אקדמיה: התוכנית של השבוע בעמוד המתאמן (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_coach_draft_delete` | אקדמיה: מחיקת טיוטה של שבוע מתאמן (אפליקציה) | on |  | `app/api/plan-builder/weeks/[week]/draft/route.ts` | — | — | — | server-gated |
| `native_trainee_limitation` | אקדמיה: המגבלה מהשאלון בעמוד השבוע של המתאמן (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_who_is_coming_names` | אימון: השמות של כל מי שמגיע (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_test_invite_times` | אקדמיה: הזמנה לטסט שהמועדים שלה עברו אומרת את זה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_event_fields` | אירועים: שעה, יום אחרון, מרחקים ומספר מקומות בטופס האירוע (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_watch_earlier_plan` | תכנון: כשבשעונים עדיין הגרסה הקודמת, זה נאמר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_pack_move` | אקדמיה: שינוי דבוקה של מתאמן בידי מנהל האקדמיה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_packs_numbers` | אקדמיה: כל הדבוקות במספרים למנהל האקדמיה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_academy_levels` | תכנון: רמות האקדמיה מתחת לדבוקות (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_feed_academy_levels` | פיד: סינון לפי רמה באקדמיה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_range` | תכנון: יום שנכתב כטווח נמדד לפי שני הקצוות (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_send_anyone` | תכנון: שליחת אימון לכל מי שבוחרים (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_coach_week` | ניהול: תמונת השבוע של המאמן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_coach_month` | ניהול: סיכום חודשי למאמן (אפליקציה) | off |  | `app/api/coach/month-summary/route.ts` | — | — | — | server-gated |
| `native_coach_month_doors` | ניהול: קיצור לסיכום החודשי מהדבוקה ומהאקדמיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_coach_week_summary` | ניהול: סיכום שבועי למאמן (אפליקציה) | off |  | `app/api/coach/month-summary/route.ts` | — | — | — | server-gated |
| `runner_month_story` | סיפור החודש של הרץ: הנתונים בלבד, עדיין בלי מסך | off |  | `app/api/month-story/route.ts` | — | `lib/features/app-build.ts` | — | server-gated |
| `own_load_sleep` | פרופיל: עומס ושינה, הנתונים של כל אחד על עצמו | off |  | `app/api/load-sleep/route.ts` | — | — | — | server-gated |
| `native_own_load_sleep` | פרופיל: כרטיס עומס ושינה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_own_load_form` | פרופיל: רעננות, כושר ועייפות בכרטיס העומס, לאקדמיה (אפליקציה) | off |  | `app/api/load-sleep/route.ts` | — | — | — | server-gated |
| `native_month_story` | פרופיל: הסיכום החודשי שלך, חמישה עמודים (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_month_plan_vs_run` | צוות: בחודש של רץ או מתאמן, התוכנית והריצה זו לצד זו ביום שרצו בו (אפליקציה) | off |  | `app/api/coach/athlete/[id]/month/route.ts` | — | `lib/coach/runner-month-numbers.ts`, `lib/coach/runner-month.ts` | — | server-gated |
| `native_academy_move_staff` | אקדמיה: העברה לאקדמיה והוצאה ממנה לכל הצוות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_watch_older_version` | תכנון: אימון שנשלח בגרסה קודמת, זה נאמר (אפליקציה) | off |  | — | — | `app/api/plans/watch-status/route.ts`, `lib/watch/older-version.ts` | — | catalog-only |
| `native_academy_coach_bulk` | אקדמיה: הוספת מאמן לכמה מתאמנים יחד (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_send_waiting` | התראות: שליחה שעוד מחכה, זה נאמר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_notif_skip_week` | התראות: דילוג על שבוע אחד בהתראה חוזרת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_back_online_reads` | קריאה חוזרת כשהחיבור חוזר: מסך שלא נטען נקרא שוב מעצמו (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_academy_connect_card` | אקדמיה: כרטיס חיבור שעון בבית האקדמיה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_help_no_strava_line` | עזרה ואודות: בלי שורת Strava בתחתית (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_shoes_hidden` | נעליים: מוסתרות באפליקציה ובאתר, בלי התראת החלפה | on |  | `lib/notifications/shoe-alerts.ts`, `lib/shoes.ts` | — | `lib/features/use-shoes-shown.ts` | — | server-gated |
| `native_own_track` | פרופיל: המסלול שלי מתחת לשם (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_pack_one_door` | הדבוקות שלי: שליחת אימון לדבוקה מהדף "לשלוח אימון" (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_gordon_start` | ריצות המועדון מתחילות במדרגות גורדון, אם המאמן לא כתב מקום אחר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_feedback_words` | השאלה אחרי ריצה: המאמנים משנים את המילים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_week_text` | בונה התוכנית: השבוע שפורסם כטקסט לוואטסאפ, להעתקה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_my_week_text` | השבוע: תוכנית המועדון כטקסט להעתקה ולשיתוף, עם הקצבים של הדבוקה שלי (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_plan_week_open` | תכנון: כל מסכי התכנון נפתחים על אותו שבוע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_attendance_kept` | נוכחות: סימונים שלא נשלחו נשארים בטלפון גם אחרי סגירת האפליקציה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_connect_watch_card` | פיד: כרטיס חיבור למי שאין Garmin ואין Strava (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_settings_search` | הגדרות: חיפוש בתוך מסך ההגדרות (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_run_file` | דף הריצה: קובץ המסלול (GPX) של הריצה שלי (אפליקציה) | off |  | `app/api/activities/gpx/route.ts` | — | `lib/features/app-build.ts` | — | server-gated |
| `native_week_saved_at_once` | השבוע: בפתיחה מחדש השבוע השמור מופיע מיד (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_strava_in_use` | חיבור Strava: מילים ברורות כשחשבון ה-Strava כבר מחובר לחשבון אחר (אפליקציה) | off |  | `app/api/strava/callback/route.ts` | — | — | — | server-gated |
| `native_inbox_keeps_place` | התראות: שורה נפתחת מעל ההתראות, וחזרה מחזירה אליהן (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_plan_ask_day` | בניית תוכנית: אימון שהיום שלו לא נקרא מהקובץ שואל באיזה יום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_push_offer_existing` | התראות: הצעה אחת להפעיל, לחבר מועדון שהאייפון שלו עוד לא נשאל (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_open_once` | פתיחת האפליקציה: שאלה אחת לשרת על החשבון במקום שתיים (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_bell_window` | התראות: המספר על הפעמון נשמר לדקה ולא נשאל שוב בכל מסך (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_pro_day_actions` | מקצועי: האימון המלא ושליחה לשעון מכרטיס היום (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_page_more` | מסך הריצה: שינוי שם, דבוקה, משוב המאמן, כל הנתונים וכל התגובות (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_deletion_ask_again` | הגדרות › מחיקת החשבון: שליחה נוספת של בקשה פתוחה, כשאפשר (אפליקציה) | off |  admin-only | `app/api/account/delete-request/route.ts` | — | — | — | server-gated |
| `native_quality_session_editor_page` | אימון איכות: ההתראה פותחת את העמוד, לקריאה, גם למי שמשתף ואינו בצוות (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_strength_library` | ספריית הכוח: תרגילים לפי אזור, תוויות וסרטון בתוך האפליקציה | on |  | — | — | — | — | catalog-only |
| `native_strength_split` | אימון כוח מהתוכנית גם ככמה אימונים קצרים לפי סוג (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_decline_reasons` | דחיית בקשת הצטרפות: בחירת סיבה מרשימה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_event_cancel` | אירועים: ביטול אירוע עם הודעה למי שנרשם | off |  admin-only | `app/api/events/[id]/cancel/route.ts` | — | — | — | server-gated |
| `native_watch_try_own` | אימון ליום אחד: לנסות על השעון שלי לפני שהמועדון רואה | off |  admin-only | `app/api/day-session/watch/try/route.ts` | — | — | — | server-gated |
| `native_plan_no_second_reading` | בונה התוכנית: קובץ שנשלח לא נקרא פעמיים, וההתראה פותחת את הקריאה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_file_dates` | בונה התוכנית: שורה כשהתאריכים בקובץ הם של שבוע אחר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_reading` | בונה התוכנית: הדף עצמו ליד מה שנקרא, השלמת ימים מצילום נוסף ואימון מהספר (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_library_add_to_week` | ספריית האימונים: הוספת אימון ליום בתוכנית השבוע (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_days_so_far` | בונה התוכנית: להציג את הימים שכבר נקראו בזמן הקריאה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_plan_same_reading` | בונה התוכנית: ההתראה פותחת את הקריאה שלה, ואותו צילום לא נקרא שוב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_plan_file_week` | בונה התוכנית: לשאול לפני שמכניסים קובץ של שבוע אחר (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_run_calendar` | רצים ביחד: הוספת ריצה ליומן של הטלפון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_daily_summary_row` | ניהול: שורת "סיכום יומי" בכלי התכנון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_event_delete` | עריכת אירוע: מחיקת האירוע (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_photos_auto_publish` | תמונות: המתג "לפרסם לבד כשעולות תמונות" (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_event_calendar` | אירועים: הוספת אירוע ליומן הטלפון (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_plan_step_card` | תכנון: כרטיס השלב בעריכת אימון (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_plan_from_book` | תכנון: בניית השבוע מספר האימונים וביד (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_club_tabs` | לשונית המועדון: חמש לשוניות משנה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_club_numbers` | המועדון › מספרים: המקום שלי, בוגרת מול אקדמיה וימים עמוסים (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_pro_four_tabs` | הלשונית המקצועית: ארבע לשוניות משנה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_white_papers` | מקצועי: סיכומים ופוסטרים לקריאה | off |  admin-only | `app/api/pro/white-papers/[id]/route.ts`, `app/api/pro/white-papers/route.ts`, `lib/pro/white-papers-server.ts` +1 | — | — | — | server-gated |
| `pro_white_papers_pdf` | מקצועי: סיכומים גם כקובצי PDF | off |  admin-only | `lib/pro/white-papers.ts` | — | `app/api/pro/white-papers/route.ts` | — | server-gated |
| `native_mgmt_one_group` | ניהול: ניהול מקצועי מציג קבוצה אחת בכל פעם (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_two_tabs` | ניהול: שני טאבים, מקצועי ומועדון, עם חיפוש אדם או פעולה (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_polls_page` | ניהול: עמוד תוכן עם יצירת סקרים על הכרטיס עצמו (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_mgmt_applicant_card` | ניהול: הכרטיס החדש של מי שנרשם לאקדמיה (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_feed_filter_simple` | הפיד: בחירה אחת מתוך שלוש: כל המועדון, הדבוקה שלי, מועדפים (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_feed_levels_staff` | הפיד: סינון לפי רמה באקדמיה, לצוות בלבד (אפליקציה) | off |  | `lib/academy/feed-levels.ts` | — | — | — | server-gated |
| `native_runner_card_week_row` | ניהול: התוכנית של השבוע גם בכרטיס הרץ של מתאמן אקדמיה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_mgmt_club_management` | ניהול: מסך ההרשמות של ניהול מועדון, בלי מספרים קטנים (אפליקציה) | off |  admin-only | `lib/admin/club-management-server.ts` | — | `app/api/admin/club-management/route.ts` | — | server-gated |
| `native_mgmt_access_map` | ניהול: מפת ההרשאות, מה רואים ומי עם מי (אפליקציה) | off |  admin-only | `app/api/admin/access/map/route.ts`, `lib/access/access-map.ts` | — | — | — | server-gated |
| `native_mgmt_org_overview` | ניהול: מי מאמן את מי ומי מוביל כל דבוקה, לקריאה בלבד (אפליקציה) | off |  admin-only | `app/api/org/overview/route.ts`, `lib/access/org-overview.ts` | — | — | — | server-gated |
| `native_photo_link` | תוכן: קישור לתמונות מהאימון, לכרטיס בפיד (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_look_six` | מראה: שש נקודות, כותרות, שיאים, רשימת הרצים, אקדמיה וריצה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_profile_one_page` | פרופיל: עמוד אחד לפי השרטוט (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_training_log` | פרופיל: יומן אימונים לפי שבועות (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_week_vs_plan` | סיכום של שבוע קודם: שורה אחת עם הק״מ בתוכנית והק״מ שבוצעו (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_run_kind_from_plan` | פרופיל: סוג הריצה (איכות, ארוכה, קלה) לפי התוכנית (אפליקציה) | off |  | — | — | `app/api/activities/details/route.ts`, `app/api/activities/route.ts` +1 | — | catalog-only |
| `web_run_kind_from_plan` | דף הריצה ורשימת הריצות באתר: סוג הריצה (איכות, ארוכה, קלה) לפי התוכנית | off |  | `app/api/activities/details/route.ts`, `app/api/activities/route.ts` | — | `lib/activities-client.ts` | — | server-gated |
| `run_kind_warmup_parts` | סוג הריצה לפי התוכנית: אימון עם חימום בכמה חלקים הוא איכות גם מ־20 ק״מ | off |  | `lib/plans/run-plan-kind.ts` | — | — | — | server-gated |
| `native_week_builder_save` | אקדמיה: "בניית שבוע" שומרת טיוטה לכל מתאמן שנבחר (אפליקציה) | off |  | `app/api/plan-builder/weeks/[week]/begin/route.ts` | — | — | — | server-gated |
| `native_draft_returned` | תוכן שלא אושר חוזר לכותב עם הסיבה (אפליקציה) | off |  | `app/api/admin/content/drafts/mine/route.ts`, `app/api/admin/content/drafts/route.ts` | `components/content/DraftsReturned.tsx`, `components/content/DraftsWaiting.tsx` | `lib/access/drafts.ts` | — | server-gated |
| `native_library_author_filter` | אקדמיה: סינון ספר האימונים לפי מי שכתב (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_one_workout_book` | ספר האימונים: עמוד אחד עם מדפים, המועדון, האקדמיה ושלי (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_birthday_video` | סיפור יום ההולדת: סרטון לסטורי, רק שלי (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_older_garmin_runs` | שעון וסנכרון: מצב הריצות הישנות מ-Garmin (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_connect_both_line` | שעון וסנכרון: שורה שמומלץ לחבר גם את Garmin וגם את Strava (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_choose_pack_no_plan` | השבוע: הכרטיס "עוד לא נבחרה דבוקה" גם בשבוע בלי תוכנית (אפליקציה; להפעיל יחד עם watch_week_needs_pack) | off |  | — | — | — | — | catalog-only |
| `native_first_week_connect` | השבוע: הכרטיס "חיבור שעון" בשבוע שאין בו תוכנית, למי שלא חיברו שום מקור (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_online_home_more` | דף הבית של מתאמני ONLINE: שאלות קצרות, מבחנים, עדכון קצב, השאלה שאחרי ריצה, ושורת שיחה גם בלי מאמן (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_trainee_contact_more` | ניהול › אקדמיה: שיחה, חיוג, וואטסאפ והחלפת מאמן בעמוד המתאמן ובחלון של מתאמן ONLINE (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_trainee_menu_page` | ניהול › אקדמיה: תפריט שלוש הנקודות של המתאמן בעמוד הראשי במקום בעמוד השבוע (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_trainee_week_ways` | עורך השבוע של מתאמן: "איך מתחילים?" בשבוע ריק, ואימון מהספר או משורה אחת, אל הטיוטה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_one_share_sheet` | שיתוף: גיליון אחד לכל מה שהאפליקציה משתפת, קודם לאן ואז תצוגה של מה שיוצא (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_share_simple` | שיתוף ריצה: תמונה אחת גדולה, רקע, פרטים וכפתור שיתוף אחד (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_new_look` | כל שאר מסכי החברים בשפה החדשה: פרופיל, שיאים, המועדון במספרים, אירועים, הגדרות, התראות והטבות (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_outside_switches` | גרסאות: Firebase יכול לסגור כל מסך ולפתוח מסכים חדשים; כבוי = שום דבר לא נשלח ל-Google (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_release_tester` | גרסאות: בודק או בודקת של גרסאות, לפי אדם; לא פותח שום מסך (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_feed_new` | פיד חדש: רשימה אחת בלי לשוניות, מפות בצבע, ריצה משותפת בכרטיס אחד והודעות המועדון (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_chat_look` | הצאט בעיצוב החדש: פנים לכל שיחה, תמונת הפרופיל לפני הצבע, ומסך "למי כותבים?" לפי דבוקה (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_library_r3` | ספר האימונים: לפי סוג אימון, מיון אחד ושם מלא על כל כרטיס (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `group_weeks` | מתכנן אחד: שבוע לדבוקה אחת או לקבוצה באקדמיה, והעתקת שבוע ממתאמן אחר | off |  admin-only | `app/api/plan-builder/weeks/[week]/copy-last/route.ts`, `lib/plan-builder/group-week-gate.ts` | — | `app/api/plan-builder/group-week/route.ts`, `lib/features/app-build.ts` +3 | — | server-gated |
| `native_one_planner` | מתכנן אחד לכולם: קודם למי השבוע, ואז אותם עמודים למועדון ולמתאמן (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_run_lane` | עמוד ריצה: תכנון מול ביצוע, כל חזרה בעמודה של היעד שלה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_entry_tour` | סיור בכניסה הראשונה לאפליקציה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_profile_setup` | מקצועי: כרטיס למה שחסר בפרופיל ובחיבור (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_member_card_more` | כרטיס חבר: המידע הנוסף על רץ מהמועדון (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_today_v28g` | היום: הכרטיס של אימון שבוצע, עם טבעת ההתאמה לתוכנית (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_day_detail_r17` | פירוט היום: האימון כמדרגות, גובה לפי מאמץ ורוחב לפי אורך (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_pro_subtabs_r4` | מקצועי: הלשוניות הפנימיות עם קו מתחת לנבחרת (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_postrun_sheet` | אחרי ריצה: "איך היה?" בשני שלבים (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_postrun_v5` | אחרי ריצה: סימון השלב, מי רואה ומה קורה עכשיו (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_report_sheet_v28b` | דיווח: פציעה, לא רצתי וריצה בלי שעון בגיליון אחד (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_pain_followup_r8` | הדיווחים שלי: שורות בכרטיסים, ומי רואה אותם (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_comments_r8` | תגובות בפיד: המצב שבו עוד אין תגובות (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_feed_v13` | פיד: כרטיסי ריצה בלבד (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_share_run_r15` | שיתוף ריצה: חלק נפרד לקצב, מוצג או מוסתר (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_profile_u21` | הפרופיל שלי: ריבועי השיאים, וציר בצד שמאל של הגרפים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_my_data` | פרופיל: "הנתונים שלי", דופק במנוחה, גובה ומשקל (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_sleep_nights` | פרופיל: שינה, 7 לילות, לילה אחר לילה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_teammate_r15` | עמוד של חבר: קו הממוצע בגרף השבועי, עם המספר שלו (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_club_flagship` | מועדון: המספרים, ק״מ המועדון והדבוקות בעמודות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_event_flagship` | עמוד אירוע: תמונה, כרטיס, מתי ואיפה, ולוח הזמנים של היום (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_event_editor_r19` | עריכת אירוע: תמונת האירוע, החלפה ובחירה מהספרייה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_sponsors_r5` | הטבות: קישור לשותף, בלי קוד ובלי הוראות מימוש (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_notifications_v4` | התראות: רשימה עם שעות השקט והכניסה להגדרות בתחתית (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_connections_flagship` | השעון והחיבורים: כרטיס ל-Garmin וכרטיס ל-Strava, והדרך של התוכנית לשעון (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_strava_connected_r2` | חיבורים: עמוד של Strava מחובר (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_connect_staff_hint` | חיבור שנכשל: אפשר לפנות לצוות המועדון (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_settings_r5` | הגדרות: פרטיות בטבלה, היסטוריית שיאים ומצבי קורא ה-PDF (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_settings_hub_r20` | הגדרות: שלושה ריבועים למעלה, Garmin, Strava והתראות (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_settings_personal_read` | הגדרות: הפרטים האישיים לקריאה, עם כפתור עריכה (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_settings_signout_sheet` | הגדרות: גיליון ליציאה מהחשבון (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_help_about_r3` | עזרה ואודות: כותרת אחת וקבוצה "צריך עזרה?" (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_edge_states_r10` | השרת לא זמין, חשבון מושהה וצפייה בלבד: בתוך המסגרת של האפליקציה (אפליקציה) | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_academy_home_order` | בית המתאמן באקדמיה: קודם היום, ואחריו הבקשות מהמאמן (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_coach_shell_r14` | מסך המאמן: מצבים ריקים ושורות פציעה והפסקה בעמוד הרץ (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `manager_share_run` | שיתוף ריצה של כל אחד על ידי מנהל, בלי שם ובלי תמונה | off |  admin-only | `app/api/activities/[id]/share/route.ts` | — | `lib/share/manager-run.ts` | — | server-gated |
| `native_share_hidden_door` | שיתוף ריצה: מנתון שמוסתר בפיד לעמוד "מה מוצג בפיד" של אותה ריצה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_plan_detail` | מקצועי: האימון שלב אחר שלב, באותן שורות כמו בתוכנית המלאה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_trainee_health_rows` | עמוד השבוע של מתאמן: שורה לדיווח כאב פתוח, והמגבלה כהערה שקטה עם מי רשם ומתי (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_messages_by_bell` | ליד הפעמון, בכל לשונית: כפתור הודעות עם מספר ההודעות שלא נקראו, ורשימה אחת של כל השיחות (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_messages_new` | הודעות: כפתור "הודעה חדשה" ובחירה למי כותבים (אפליקציה) | off |  | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `native_member_chat` | הודעות: שיחה פרטית עם כל חבר במועדון, עם חסימה ודיווח (אפליקציה) | off |  | — | — | `lib/features/app-build.ts`, `lib/member-chat/rules.ts` +1 | — | catalog-only |
| `native_watch_send_words` | שליחה לשעונים, במסכי הצוות: מילים אחידות, ועמוד עם מי שקיבלו ומי שלא אחרי שליחת השבוע (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_watch_fix_send` | פרסום של שינוי בשבוע שכבר יצא שולח אותו גם לשעון, עם "בלי שעון" מתחת לכפתור (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_watch_send_ready` | אקדמיה, "השבוע בשעונים": שליחת השבוע השמור בכפתור אחד לכל מי שהוא מוכן בשבילם (אפליקציה) | off |  admin-only | `app/api/academy/members/route.ts` | — | `lib/academy/members.ts` | — | server-gated |
| `native_send_from_book` | לשלוח אימון: עריכת אימון מתוך הספר לפני השליחה (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_pack_send_one_page` | דבוקות: כפתור השליחה פותח את "לשלוח אימון" עם הדבוקה מסומנת (אפליקציה) | off |  | — | — | — | — | catalog-only |
| `native_draft_version` | בניית שבוע: אזהרה כשמישהו אחר שמר את השבוע בינתיים (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_trainee_records` | אקדמיה: כרטיס השיאים בעמוד המתאמן (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_trainee_plan_import` | אקדמיה: מילוי השבוע של מתאמן מתמונה, מ־PDF או מטקסט, לתוך הטיוטה (אפליקציה) | on |  | — | — | — | — | catalog-only |
| `native_u21_soon_hidden` | לפני הרשמה: להסתיר את U21 האפור עם "בקרוב" (אפליקציה) | off | yes | — | — | — | — | catalog-only |
| `inquiries_access` | פניות: מי רואה את הרשימה (לפי אדם בלבד) | off |  admin-only | `lib/admin/inquiries-access.ts` | — | `app/api/admin/leads/contact/route.ts`, `app/api/admin/leads/route.ts` +2 | — | server-gated |
| `photo_folder_closes` | תיקיות התמונות: מ-15:00 למחרת הקישור לצפייה בלבד (כל המועדון; לפני שמדליקים: לבדוק את הקישור של תיקיית האב) | off |  admin-only | `lib/quality-session/folder-close.ts` | — | `app/api/cron/tick/route.ts`, `lib/week-setup/server.ts` | — | server-gated |
| `waiting_names_guarded` | ממתינים לאישור: השם רק למי שמאשר (כל המועדון) | off |  admin-only | `lib/admin/not-let-in.ts` | — | `app/api/groups/route.ts` | — | server-gated |
| `signup_rejection_mail` | הרשמה: מייל גם כשהבקשה נדחית | off | yes admin-only | `app/api/features/[feature]/enablements/route.ts`, `lib/onboarding/declined-mail.ts` | — | `components/onboarding/SignupPendingWords.tsx`, `lib/auth/one-account.ts` +1 | — | server-gated |
| `signup_received_mail_app` | הרשמה: מייל ״קיבלנו״ גם למי ששולח בקשה מהאפליקציה (לכל המועדון) | off |  admin-only | `lib/onboarding/app-mail.ts` | — | `app/api/public/signup/route.ts`, `lib/join-flow/requests.ts` | — | server-gated |
| `signup_approved_mail_app` | הרשמה: מייל האישור למי ששלח מהאפליקציה, בלי הוראות התקנה (לכל המועדון) | off |  admin-only | `lib/onboarding/app-mail.ts` | — | — | — | server-gated |
| `approved_app_link` | הרשמה: קישור להורדת האפליקציה לאייפון במייל האישור ובדף ההצטרפות (לכל המועדון) | off |  admin-only | `lib/onboarding/app-mail.ts` | — | `lib/onboarding/app-link.ts` | — | server-gated |
| `signup_pending_words` | הרשמה באתר: שתי שורות הסבר במסך ההמתנה (לכל המועדון) | off | yes admin-only | — | — | `components/onboarding/SignupPendingWords.tsx` | — | catalog-only |
| `shelter_button` | חירום: כפתור אדום קטן למעלה, למקלט הקרוב (אפליקציה ואתר) | off |  admin-only | — | `components/shelter/ShelterButton.tsx` | — | — | web-read |
| `shelter_alert_read` | חירום: באזעקה בתל אביב נפתח באנר אדום עם המקלט הקרוב (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `web_signup_v3` | הרשמה באתר: העיצוב החדש, ארבעה מסלולים בדף אחד (לכל המועדון) | on |  admin-only | `lib/join/signup-flow-server.ts` | — | `app/academy/page.tsx`, `app/join/onboard/layout.tsx` +5 | — | server-gated |
| `signup_mail_follows_routing` | הרשמה: המייל על בקשה חדשה נשלח למי שנבחר במסך ההתראות (לכל המועדון) | off |  admin-only | `lib/notifications/signup-mail.ts` | — | `lib/email/index.ts` | — | server-gated |
| `shared_address_room` | הרשמה: מקום להרבה אנשים מאותה רשת, לשעות של אירוע (לכל המועדון) | off |  admin-only | `lib/onboarding/shared-address.ts` | — | — | — | server-gated |
| `club_week_club_staff_only` | השבוע של המועדון: רק צוות המועדון שומר, מפרסם, מוחק ושולח אותו (לכל המועדון) | off |  admin-only | `lib/plans/write-gate.ts` | — | `lib/plan-builder/route-helpers.ts` | — | server-gated |
| `plan_ready_one_message` | הודעה על תוכנית: פעם אחת בתיבה גם כשהטלפון בשעות שקט (לכל המועדון) | off |  admin-only | `lib/plan-builder/server.ts` | — | — | — | server-gated |
| `wellness_west_nights` | שינה: קריאה שנייה באותו יום למי שנמצא ממערב לישראל (לכל המועדון) | off |  admin-only | `app/api/cron/wellness-west/route.ts` | — | — | — | server-gated |
| `birth_date_first_jan_check` | תאריך לידה באתר: שאלה אחת כשנבחר 1 בינואר | off | yes admin-only | — | `components/PersonalInfo.tsx`, `components/setup/SetupGate.tsx` | `components/FirstJanAsk.tsx` | — | web-read |
| `native_join_sent_before` | הרשמה באפליקציה: לפני בקשה נוספת מאותו אייפון, עמוד שאומר מתי נשלחה הקודמת | off | yes admin-only | — | — | — | — | catalog-only |
| `native_join_mail_check` | הרשמה באפליקציה: שאלה על טעות הקלדה בכתובת המייל | off | yes admin-only | — | — | — | — | catalog-only |
| `native_join_flow` | הרשמה חדשה: קוד לפני הטופס, תאריך לידה, מסך המתנה אחד (אפליקציה; רק יחד עם מייל הדחייה) | off | yes | `lib/join-flow/http.ts` | — | `lib/auth/one-account.ts`, `lib/join-flow/account.ts` | — | server-gated |
| `pause_staff_only` | השהיה: רק הצוות מסיים אותה, לא כניסה לאפליקציה | off |  | `lib/auth/pause.ts` | — | — | — | server-gated |
| `run_no_distance_half_time` | תוכנית מול ביצוע: ריצה בלי מרחק (הליכון) נחשבת בוצעה, בלי אחוז, אם רצו לפחות חצי מהזמן (כל המועדון) | off |  | `lib/academy/settings-server.ts` | — | `lib/academy/adherence.ts` | — | server-gated |
| `athlete_workout_pieces` | תוכנית מול ביצוע: אימון שהוקלט בכמה חלקים מקבל ציון אחד (כל המועדון) | off |  | `app/api/features/[feature]/enablements/route.ts`, `lib/plan-execution/pieces.ts` | — | — | — | server-gated |
| `athlete_moved_workout_in_packs` | אחוזי הדבוקות: אימון שבוצע ביום אחר באותו שבוע נספר (כל המועדון) | off |  | `lib/club/pack-week.ts` | — | — | — | server-gated |
| `academy_missed_streak` | אקדמיה: אימונים ברצף שלא בוצעו, כרטיס והודעה למאמני האקדמיה | off |  admin-only | `app/api/academy/settings/route.ts`, `lib/academy/missed-streak-server.ts` | — | `app/api/academy/coach-today/route.ts`, `app/api/academy/missed-streak/route.ts` +5 | — | server-gated |
| `missed_streak_leaders` | דבוקות: הודעה למובילי הדבוקה על אימונים ברצף שלא בוצעו, מספר בלי שמות | off |  admin-only | `lib/academy/missed-streak-leaders-server.ts` | — | `app/api/cron/tick/route.ts` | — | server-gated |
| `coach_garmin_link_broken` | אקדמיה: הודעה למאמני האקדמיה כשחיבור Garmin של מתאמנים שלהם הופסק | off |  admin-only | `lib/academy/link-broken-server.ts` | — | `app/api/cron/tick/route.ts` | — | server-gated |
| `academy_report_no_plan` | אקדמיה: הדוח השבועי נשלח גם כשלא היו אימונים מתוכננים, ואומר את זה (כל המועדון) | off |  admin-only | `app/api/academy/weekly-report/preview/route.ts`, `app/api/cron/academy-report/route.ts` | — | `lib/email/index.ts` | — | server-gated |
| `academy_report_sunday_week` | אקדמיה: הדוח השבועי למאמנים סופר ק״מ מיום ראשון עד שבת (כל המועדון) | off |  admin-only | `lib/academy/report-sent.ts` | — | `app/api/academy/weekly-report/preview/route.ts`, `app/api/cron/academy-report/route.ts` +2 | — | server-gated |
| `cancelled_run_tell_rest` | ריצה משותפת שבוטלה: הודעה למי שלא קיבלו אותה, פעם אחת (כל המועדון) | off |  admin-only | `lib/runs/cancel-rest.ts` | — | `app/api/cron/tick/route.ts` | — | server-gated |
| `told_by_last_message` | אקדמיה: שינוי שחזר למה שהיה (מטרה, טסט, סיכום) נשלח שוב אם לא נשלח קודם (כל המועדון) | off |  admin-only | `lib/notifications/told.ts` | — | — | — | server-gated |
| `native_inquiries_card` | פניות: השלבים, שיחה ו־WhatsApp מכל שורה, והכרטיס החדש | off |  admin-only | `lib/admin/inquiries-card.ts` | — | `app/api/admin/leads/contact/route.ts`, `app/api/admin/leads/route.ts` +1 | — | server-gated |
| `native_mgmt_signup_answers` | הרשמות: מה ביקשו ומה מילאו בטופס, בשורה, בחיפוש ובכרטיס (אפליקציה) | off |  admin-only | `lib/admin/signup-answers.ts` | — | `app/api/admin/leads/route.ts`, `app/api/admin/signup-search/route.ts` +2 | — | server-gated |
| `native_mgmt_status_filter` | ניהול: סינון הרשמות וחברים לפי סטטוס (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_applicant_decide` | כרטיס מועמד: החלק התחתון החדש, המלצה והישגים (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_mgmt_signup_twins` | הרשמות: "אולי אותו אדם", השוואה ואיחוד של הרשמה כפולה (אפליקציה) | off |  admin-only | `lib/admin/signup-twins.ts` | — | `app/api/admin/signup-twins/route.ts` | — | server-gated |
| `native_mgmt_account_join` | הרשמות: איחוד של חשבון שני לחשבון הקיים של אותו אדם, עם ביטול (אפליקציה) | off |  admin-only | `lib/admin/account-join.ts` | — | `app/api/admin/account-join/route.ts`, `lib/admin/signup-twins.ts` | — | server-gated |
| `academy_left_read_only` | אקדמיה: מי שעזבו קוראים את השיחה הישנה ולא כותבים בה (כל המועדון) | off |  | `app/api/academy/threads/messages/route.ts` | — | — | — | server-gated |
| `watch_week_needs_pack` | שליחה לשעון: בלי דבוקה אין שבוע מועדון, ומבקשים לבחור דבוקה (כל המועדון) | off |  | `lib/watch/needs-pack.ts` | — | — | — | server-gated |
| `coach_trainee_last_sync` | אקדמיה: בעמוד המתאמן כתוב מתי הגיעו הנתונים האחרונים מהשעון | off |  | `app/api/academy/week-board/route.ts` | — | `lib/academy/week-board.ts` | — | server-gated |
| `coach_runs_without_plan` | אקדמיה: ריצות בלי אימון מתוכנן אצל המאמנים, ביום שלי, בשבוע ובתור המשוב | off |  admin-only | `app/api/academy/coach-today/route.ts`, `app/api/academy/queue/route.ts`, `app/api/academy/week-board/route.ts` | — | `lib/academy/coach-today.ts`, `lib/academy/queue.ts` +1 | — | server-gated |
| `native_runs_without_plan` | אקדמיה: ריצות בלי אימון מתוכנן אצל המאמנים, במסכי האפליקציה (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_academy_planning_look` | אקדמיה: מראה אחד למסכי התכנון, קודם דף היום של מתאמן (אפליקציה) | off |  admin-only | — | — | — | — | catalog-only |
| `native_week_tab_homes` | מקצועי: כל שורה בבית שלה, שבועות קודמים בעמוד אחד, ועמוד אירועים אחד במועדון | off |  admin-only | — | — | `lib/features/app-build.ts` | — | catalog-only |
| `search_hides_unlisted` | חיפוש: מי שביקשו לא להופיע לא נמצאים גם בחיפוש לפי שם (כל המועדון) | off |  | `lib/search/unlisted.ts` | — | — | — | server-gated |
| `pace_slower_when_hr_rose` | הצעת קצב למאמנים: מציעים להאט גם כשהדופק עלה (כל המועדון) | off |  | `lib/academy/coach-tools-build.ts` | — | `lib/academy/coach-tools.ts` | — | server-gated |
| `academy_report_per_run` | אקדמיה: דיווח נפרד לכל ריצה ביום עם שני אימונים (כל המועדון) | off |  | `app/api/academy/self-report/route.ts` | — | — | — | server-gated |
| `pack_count_one_rule` | מספר הרצים בדבוקה: אותו כלל בכל המסכים, חברי מועדון פעילים בלבד (כל המועדון) | off |  | `lib/packs/counted.ts` | — | — | — | server-gated |
| `week_watches_all_packs` | שבוע שפורסם בלי שעונים: כשמוסיפים את השעונים הוא נשלח לכל הדבוקות (כל המועדון) | off |  | `lib/plan-builder/server.ts` | — | `app/api/plan-builder/weeks/[week]/route.ts` | — | server-gated |
| `publish_cut_giveback` | פרסום שבוע שנקטע באמצע: חוזר להיות טיוטה מעצמו, גם בלי לחיצה נוספת (כל המועדון) | off |  admin-only | `lib/plan-builder/server.ts` | — | — | — | server-gated |
| `route_area_cut` | מפת הריצה: בלי אזורי ההתחלה והסיום אצל שאר המועדון | off |  | `app/api/packs/[id]/evening-map/route.ts`, `lib/feed/feed-cache.ts`, `lib/privacy/hidden-areas.ts` +1 | `app/(app)/dashboard/pack-stories/page.tsx`, `app/(app)/feed/page.tsx`, `components/birthday/YearStory.tsx` +2 | `app/api/activities/gpx/route.ts`, `app/api/feed/items/[id]/route.ts` +10 | — | server-gated |
| `athlete_saturday_run_on_sunday` | תוכנית מול ביצוע: אימון של שבת שבוצע ביום ראשון מהשעון נספר לשבת (כל המועדון) | off |  | `lib/plan-execution/day-late.ts` | — | `lib/plan-execution/grade-dates.ts` | — | server-gated |
| `athlete_score_all_main_parts` | תוכנית מול ביצוע: הציון לפי כל החלקים המרכזיים באימון, בריצות חדשות (כל המועדון) | off |  | `lib/plan-execution/score-rules.ts` | — | `lib/plan-execution/grade-dates.ts` | — | server-gated |
| `athlete_score_no_warmup` | תוכנית מול ביצוע: החימום והשחרור לא נספרים כחזרות בציון, בריצות חדשות (כל המועדון) | off |  | `lib/plan-execution/score-rules.ts` | — | `lib/plan-execution/grade-dates.ts` | — | server-gated |
| `score_one_truth` | תוכנית מול ביצוע: ציון אחד לריצה בכל המסכים, גם בהקפות אוטומטיות ובלי חימום מוקלט, בריצות חדשות (כל המועדון) | off |  admin-only | `lib/plan-execution/score-rules.ts` | — | `app/api/academy/segments/route.ts`, `lib/academy/report.ts` +8 | — | server-gated |
| `one_line_reader_new` | אימון במשפט אחד: הקריאה החדשה, רק אחרי שהגרסה של האפליקציה שקוראת אותו דבר אצל כולם (כל המועדון) | off |  | `lib/academy/one-line-reader.ts` | — | `lib/academy/reader-new/index.ts`, `lib/academy/reader-new/quick-words.ts` | — | server-gated |
| `entry_same_result` | תוכנית למתאמן אחד: אותה קריאה מתמונה, מקובץ ומטקסט, בלי חימום ושחרור שלא נכתבו (כל המועדון) | off |  | `app/api/parse-workout/route.ts` | — | `lib/ai/as-written.ts`, `lib/ai/parser.ts` +2 | — | server-gated |
| `question_after_match` | שאלת "איך היה" אחרי ריצה: קודם ההתאמה לתוכנית, ואז השאלה | off |  | `lib/plans/match-then-ask.ts` | — | `app/api/garmin/sync-activities/route.ts`, `app/api/strava/sync-activities/route.ts` +1 | — | server-gated |
| `match_at_publish` | פרסום תוכנית: ריצות שכבר נשמרו באותו שבוע מותאמות אליה מיד (כל המועדון) | off |  admin-only | `lib/plans/match-at-publish.ts` | — | — | — | server-gated |
| `own_week_takes_run` | תוכנית אישית שפורסמה אחרי הריצה: הריצה עוברת אליה מהתוכנית של המועדון (כל המועדון) | off |  admin-only | `lib/plans/match-athlete-activities.ts`, `lib/plans/own-week-daily.ts` | — | `app/api/cron/badges/route.ts` | — | server-gated |
| `match_by_hour` | התאמת ריצה לתוכנית: ביום עם אימון בוקר ואימון ערב, גם לפי שעת הריצה (כל המועדון) | off |  admin-only | `lib/plans/match-by-hour.ts` | — | `lib/plans/activity-matcher.ts` | — | server-gated |
| `academy_coach_match` | אקדמיה: שיוך ריצה לאימון ביד, על ידי מי שמאמן את המתאמן (כל המועדון) | off |  admin-only | `app/api/academy/run-match/route.ts` | — | `lib/academy/coach-match.ts` | — | server-gated |
| `month_no_club_week` | החודש באקדמיה: בלי אימוני המועדון למי שאין לו דבוקה ולא תוכנית אישית. רק אחרי גרסת אפליקציה שמציירת ריצה בלי אימון (כל המועדון) | off |  admin-only | `app/api/academy/month/route.ts` | — | — | — | server-gated |
| `club_week_copy_checked` | אקדמיה: בדיקה נוספת לפני העתקת השבוע של המועדון (כל המועדון) | off |  admin-only | `lib/academy/club-week-copy.ts` | — | `app/api/academy/copy-week/route.ts` | — | server-gated |
| `member_lifecycle` | עזיבות: סיבה, ביטול עד 7 ימים ורשימת העוזבים (לצוות) | off |  admin-only | `lib/lifecycle/reasons.ts` | — | — | — | server-gated |
| `self_delete_everything` | מחיקת חשבון מהאפליקציה: נמחק גם כל השאר (כל המועדון) | off |  admin-only | `app/api/account/delete/route.ts`, `app/api/account/delete-request/route.ts` | — | `components/profile/DeleteAccountText.tsx`, `lib/account/chat-switch.ts` +3 | — | server-gated |
| `analytics_id_only` | סטטיסטיקת שימוש באתר: מזהה בלבד, בלי שם ומייל (לכל המועדון) | off |  admin-only | — | — | `components/PostHogIdentity.tsx`, `lib/analytics/identity.ts` | — | catalog-only |
| `health_declaration` | הצהרת בריאות לחברי המועדון (אתר) | off |  admin-only | `lib/health-declaration/reminders.ts`, `lib/health-declaration/service.ts`, `lib/health-declaration/staff.ts` | `components/health-declaration/StaffRow.tsx` | `app/health-declaration/page.tsx` | — | server-gated |
| `health_declaration_reminders` | הצהרת בריאות: שליחת תזכורת לפני סוף התוקף | off |  admin-only | `lib/health-declaration/reminders.ts` | — | — | — | server-gated |
| `chat_reports_in_list` | דיווח על הודעה בצ׳אט דבוקה, בריצה משותפת או באימון ששותף נכנס לרשימת הדיווחים (לכל המועדון) | off |  admin-only | `lib/moderation/list-switch.ts` | — | `app/api/moderation/report/route.ts`, `lib/moderation/blocks.ts` +1 | — | server-gated |
| `native_chat_reports_list` | דיווחים על תוכן במסך כל הדיווחים של הצוות (אפליקציה) | off |  admin-only | `lib/moderation/list-switch.ts` | — | `app/api/moderation/report/route.ts` | — | server-gated |
| `chat_reports_mail_ends` | דיווח מהצ׳אט ברשימת הדיווחים: בלי מייל נוסף לתיבה הטכנית (לכל המועדון) | off |  admin-only | `lib/moderation/tech-mail.ts` | — | — | — | server-gated |
| `removed_member_chat_closes` | הסרה מהמועדון סוגרת גם את הצ׳אטים של מי שהוסר (לכל המועדון) | off |  admin-only | `lib/stream/close-removed.ts`, `lib/stream/closes-switch.ts` | — | `app/api/run-chat/route.ts`, `lib/group-chat/server.ts` +3 | — | server-gated |
| `pack_chat_hourly_right` | צ׳אט דבוקה: פעם בשעה החדרים מתעדכנים לבד לפי מי שבדבוקה (לכל המועדון) | off |  admin-only | `lib/group-chat/keep-right.ts` | — | — | — | server-gated |

### Code-constant rollout switches (`*_FOR_ALL`)

| constant | value | defined in | read by |
|---|---|---|---|
| `DAY_SESSION_FOR_ALL` | `true` | `lib/day-session/flag.ts` | `app/(app)/dashboard/coach-tools/page.tsx`, `app/(app)/dashboard/day-session/page.tsx`, `app/api/day-session/route.ts`, `lib/day-session/model.ts` +1 |
| `JOIN_UNIFIED_FOR_ALL` | `true` | `lib/join/flag.ts` | `app/api/admin/tests/route.ts`, `app/register/page.tsx`, `components/join/JoinFlow.tsx` |
| `MANDATORY_UPDATE_FOR_ALL` | `true` | `components/UpdatePrompt.tsx` | — |
| `ONBOARDING_V2_FOR_ALL` | `false` | `lib/install/flag.ts` | `app/api/admin/registrations/approve/route.ts`, `app/api/public/signup/route.ts`, `lib/admin/join-link-resend.ts`, `lib/install/v2.ts` +1 |
| `SETUP_GATE_FOR_ALL` | `true` | `lib/setup/flag.ts` | `app/api/admin/tests/route.ts`, `app/api/setup/route.ts`, `app/join/[token]/page.tsx`, `lib/email/index.ts` +1 |
| `TRAINEE_V2_FOR_ALL` | `false` | `lib/trainee/flag.ts` | `app/api/academy/completion/request/route.ts`, `app/api/admin/trainee-data-coverage/route.ts`, `app/api/athletes/notification-prefs/route.ts`, `lib/academy/deep-links.ts` +3 |

### `app_settings` switches read by key

| key | read/written in |
|---|---|
| `academy_registration_open` | `lib/testing/readiness.ts` |
| `cron_paused` | `app/api/admin/move/route.ts`, `lib/cron-pause.ts`, `lib/move/checks.ts` |
| `maintenance_mode` | `app/api/admin/overview/route.ts`, `app/api/maintenance/route.ts` |
| `stories_paused` | `app/api/admin/stories/route.ts`, `app/api/admin/stories/upcoming/route.ts`, `lib/stories/gate.ts` |

<!-- END:generated -->
