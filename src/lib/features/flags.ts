// ═════════════════════════════════════════════════════════════════════════════
// FEATURE ENABLEMENT — a gated rollout, OFF unless someone turned it on.
//
// Ofer (2026-11-21), about runner feedback + pain reports: "we won't use it at
// first; we need to see it's right for trainees". So a feature is invisible to an
// athlete until a row in `feature_enablements` (migration 191) says otherwise, and
// the people who may write such a row are scoped by who they are responsible for:
//
//   coach            → an athlete they coach (club coach: any club runner;
//                      academy coach: their own trainees)
//   academy manager  → any academy trainee, one by one, or the whole academy
//   admin            → anyone: athlete, squad, role, academy (not the club, not self)
//   super (owner)    → all of the above, plus the whole club and his own row (12.12)
//
// Precedence is MOST SPECIFIC WINS, and an explicit `enabled: false` is an answer,
// not an absence: a coach can switch one runner off inside a squad an admin turned on.
//
//   athlete > squad > academy > role > club > default (off)
//
// Everything in this file is pure; the DB reads live in ./server.ts.
// ═════════════════════════════════════════════════════════════════════════════

export const FEATURES = {
  /** Post-workout feedback prompts + pain reports (design/feedback-prototype). */
  feedback_pain: { label: 'משוב ודיווח כאב', defaultEnabled: false },
  /** Staff write a race/one-off workout for ONE runner and it is sent to their Garmin (POST /api/staff/personal-workout,
   *  /dashboard/personal-workout); also turns the feed's red watch pill into a send button. Resolved for the CALLER. */
  personal_race_workout: { label: 'אימון אישי לשעון (מרוץ)', defaultEnabled: false },
  /** שיאים tab: weekly board, champions, squad comparison (design/records-prototype). */
  records_tab: { label: 'לשונית שיאים', defaultEnabled: false },
  /** TP §2 rank 8: GET /api/coach/week-km — per runner in the caller's staff scope, planned vs done km per plan week
   *  (Sun–Sat, the roster's weekTarget / planKm rule). Resolved for the CALLER; off = 404. */
  coach_week_km: { label: 'צוות: ק״מ מתוכנן מול ק״מ בפועל לכל רץ', defaultEnabled: true },
  /** F-13: a routed staff alert finds people by every role they hold, "academy manager" can be chosen, and an academy
   *  send that did not reach the watch raises the delivery alert too (lib/notifications/routing.ts). Club scope only. */
  routed_alerts_all_roles: { label: 'התראות צוות: לפי כל התפקידים, וגם שליחות אקדמיה שנכשלו', defaultEnabled: false },
  /** A feed card ("🏆 שיא אישי חדש ב־5 ק״מ") when a sync breaks a PR — no time on it (lib/prs/new-record-alert.ts). */
  personal_record_feed: { label: 'כרטיס שיא אישי בפיד', defaultEnabled: false },
  /** Native השבוע in the בריאות grammar: structure bar, squad switch, week chart (design/week-health). */
  week_health: { label: 'השבוע — עיצוב בריאות', defaultEnabled: false },
  /** Race-day live tracking + milestone pushes (lib/race-live, migration 196). */
  race_live: { label: 'מעקב חי במרוץ', defaultEnabled: false },
  /** Race day: the cron tick reads OUR runners' official chip times off the organizer's public results search and
   *  pushes the staff once per finisher (lib/race-live/official-results*.ts). Club scope only; off = no request is made. */
  race_official_results: { label: 'תוצאות רשמיות מהמארגנים (מרוץ)', defaultEnabled: false },
  /** S4: race results v2 — official time ranks, the watch run is a reference, watch-only runs listed apart and tagged;
   *  the staff backfill / cross-check routes; records + podium read the official time (lib/race-results). Default off. */
  race_results_v2: { label: 'תוצאות מרוץ: רשמי מול שעון', defaultEnabled: false },
  /** Native coach-only "תוצאות רשמיות" (round 17): set the gun, paste "bib time" lines, preview, save through the job's
   *  own write path (GET/PUT /api/race-live/[eventId]/start, POST …/official-results). Staff only. */
  native_official_results: { label: 'תוצאות רשמיות — הזנה ידנית (אפליקציה)', defaultEnabled: false },
  /** R12: the Vercel cron (vercel.json, every minute → GET /api/cron/race-live) that replaces the GitHub Actions
   *  race-live loop. Club scope only (lib/race-live/vercel-cron-gate.ts); even on, it ticks only while an active
   *  race_live_config is in its poll window (or the purge day after). Off = the scheduled call answers {skipped}. */
  race_live_vercel_cron: { label: 'מעקב חי במרוץ: משיכת תוצאות כל דקה (Vercel)', defaultEnabled: false },
  /** Native ולנסיה v3: Mediterranean timeline, countdown ring, a colour per stop (design/b24/valencia-v3, direction B). */
  valencia_v3: { label: 'ולנסיה — עיצוב חדש', defaultEnabled: false },
  /** Native ולנסיה v4: full redesign of the Valencia marathon tab (race 2026-12-06); reads clubGroup off the race-live board. */
  valencia_v4: { label: 'ולנסיה v4 — עיצוב מלא חדש', defaultEnabled: false },
  /** Native ולנסיה v4 extras (owner 01.12): the v4 מסלול · לו״ז · מידע tabs. Off = v4 ships only בית · חי · תוצאות, and
   *  לו״ז · מידע are the existing screens under the v4 header. Needs valencia_v4 on to matter. */
  valencia_v4_extras: { label: 'ולנסיה v4 — מסלול, לו״ז ומידע בעיצוב החדש', defaultEnabled: false },
  /** b24: a runner on the board shares their phone's location during the race (POST /api/race-live/{id}/position). */
  race_live_phone: { label: 'שיתוף מיקום מהטלפון במרוץ', defaultEnabled: false },
  /** Native היסטוריית אימונים: every own run, paged, month/type/plan filters (ios Features/History). */
  history: { label: 'היסטוריית אימונים', defaultEnabled: false },
  /** TP §2 rank 2: GET /api/coach/workouts — every run of the runners in the caller's staff scope in a date range
   *  (≤ 31 days), sortable, pack filter, paged; plan % is the feed ring's score. Resolved for the CALLER; off = 404. */
  coach_workouts_table: { label: 'צוות: טבלת כל האימונים בטווח תאריכים', defaultEnabled: true },
  /** Q-192: the PWA feed's "reconnect Garmin" banner (components/GarminReauthBanner) for a member whose Garmin credential
   *  is flagged needs-reauth (`garmin_auth_failed_at`, set by the sync / wellness / history passes). Off = the flag is still
   *  set and exposed (GET /api/me/data-sources `needsReauth`, /api/athletes/me `garminReconnect`), only the banner hides.
   *  R22 G1 (feedback 197/155): default ON. The banner was complete but never turned on, so members were not told. */
  garmin_reauth_banner: { label: 'באנר: לחבר מחדש את גרמין', defaultEnabled: true },
  /** R134-04: a runner connected ANOTHER Garmin account → the coming workouts of the earlier one are marked as not on their
   *  watch, and the send after a connect sends them again (lib/garmin/account-change.ts). Club scope only; unreadable = off.
   *  Off = sends are as they always were; only the account mark and a "same account: yes/no/not known" log line are written.
   *  Turn on only after one known account reconnected and the log said yes: if Garmin's account id changed at every
   *  login, each ordinary reconnect would send the coming days twice. */
  garmin_account_change: { label: 'חיבור חשבון גרמין אחר: לשלוח שוב את הימים הקרובים', defaultEnabled: false },
  /** Who came to a practice: the newest mark by hand decides, a coach's or a pack leader's, on every screen that shows it, from the
   *  day in lib/attendance/newest-mark-from.ts on (null = off, whatever this says). Earlier days stay as they are. Club scope: only
   *  the club row counts. */
  attendance_newest_mark: { label: 'נוכחות: כשמאמן ומוביל דבוקה סימנו אחרת, הסימון האחרון קובע', defaultEnabled: false },
  /** Item 159: for a runner who has feedback_pain, the question after a run goes only for a workout the coach marked in the
   *  plan (`important`), to whoever ran it, from 07:30 (lib/feedback/quality-hour.ts); never to an online trainee. While no
   *  week has a mark, nobody it is on for is asked. Per runner; off = as before. */
  feedback_quality_hour: { label: 'משוב: השאלה רק אחרי אימון שסומן בתוכנית, מ-7:30', defaultEnabled: false },
  /** The switch "אימון חשוב" on a workout in the plan entry (`important`, lib/plans/marked-workout.ts), in place of the card of quality days.
   *  For the WHOLE CLUB only: a club row makes the marks the one source of a marked week's quality days (07:30 push, photo folder;
   *  lib/quality-session/marked-days.ts). Off = the card and the days as before. */
  important_workout_mark: { label: 'תכנון: מתג "אימון חשוב" לכל אימון, במקום ימי האיכות', defaultEnabled: false },
  /** Item 161: the staff's page with the numbers of a marked workout, per pack and level, and the marked days before it (GET /api/quality-summary).
   *  Club coaches and managers only, checked on the server; decided for the caller. Off = 404. */
  quality_summary_page: { label: 'אתר: סיכום אימונים חשובים לצוות', defaultEnabled: false },
  /** Items 159-161: at 08:00, the morning after a day with a marked workout, one push saying how many ran and
   *  answered, to the club's coaches and managers (lib/quality-session/morning-summary.ts). Decided for each RECEIVER, and only
   *  for whom `quality_summary_page` is on too, the page it opens; off = nothing is sent. */
  quality_morning_summary: { label: 'סיכום אימון חשוב לצוות, בבוקר שאחרי ב-8:00', defaultEnabled: false },
  /** Native app: staff get the coach shell (CoachTabView) instead of the runner tabs. iOS build 15+. */
  native_coach: { label: 'מסכי מאמן באפליקציה', defaultEnabled: false },
  /** TP §2 rank 1: GET /api/coach/compliance-grid — runners in the caller's staff scope × the last 7 and next 7 days,
   *  each session coloured like the trainee board (complianceOf), grouped by pack. Resolved for the CALLER; off = 404. */
  coach_compliance_grid: { label: 'צוות: טבלת עמידה בתוכנית לכל הדבוקות', defaultEnabled: true },
  /** Only staff mark an injury and clear it; a runner marks a break, with dates. On only once the app that explains it is on phones (lib/athletes/away). */
  injury_staff_only: { label: 'פציעה: רק הצוות מסמן ומסיר, והרץ מסמן הפסקה עם תאריכים', defaultEnabled: false },
  /** Item 147, native app: "שבוע קל" fills the open draft of an injured academy trainee's week; the coach saves and publishes as always. The app
   *  alone reads it. On by default, but the app offers it only while `injury_staff_only` (off by default) is on. */
  native_easy_week: { label: 'שבוע קל למתאמן אקדמיה פצוע (אפליקציה)', defaultEnabled: true },
  /** Question 28 (28.12): an easy week for a CLUB runner back from injury (api/staff/easy-week). Staff choose easy runs; they take the place of the pack's
   *  workouts on that runner's watch until staff return them (lib/watch/easy-hold.ts). Server and app. Asked for the RUNNER on the server, and for whoever
   *  looks in the app: a trial is a personal row for each test account and one for the admin. Admin-only. Off = no screen and nobody is put on one; whoever
   *  is on one stays, for a hard workout must not go out because of a switch. */
  easy_week_club: { label: 'שבוע קל למי שחוזר מפציעה, במועדון (שרת ואפליקציה)', defaultEnabled: false },
  /** The state itself, one personal row a runner. Written only by api/staff/easy-week, never from the switches screen. */
  easy_week_club_person: { label: 'מי נמצא עכשיו בשבוע קל (נקבע בעמוד של כל אחד)', defaultEnabled: false },
  /** Item 158 (28.12): a staff page for the easy weeks of several club runners together: who is on one, a draft, one publish, the return
   *  (api/staff/injured-pack). Not a pack: everybody stays in theirs. It stands on `easy_week_club`, asked for each RUNNER as before; this one is asked
   *  for whoever opens the page, and for the runner about the line "not set yet". Marked runners are listed only while `injury_staff_only` is on for the
   *  caller. Admin-only. Off = 404, no new row on the staff home, and the runner is told what they were told before. */
  injured_pack: { label: 'דבוקת פצועים: עמוד לצוות המועדון עם שבוע קל לכמה רצים יחד (שרת)', defaultEnabled: false },
  /** The same in the app: the page, its row on the staff home and the runner's line. Off = nothing is drawn or asked. */
  native_injured_pack: { label: 'דבוקת פצועים: העמוד לצוות והשורה לרצים (אפליקציה)', defaultEnabled: false },
  /** TP §2 rank 3 (F-09): GET /api/coach/athlete/[id]/month — one club runner's month for staff, planned vs done per
   *  day (the grid's colours), week totals and the runs to open. Staff scope only. Resolved for the CALLER; off = 404. */
  coach_runner_month: { label: 'צוות: לוח חודשי של רץ — תוכנית מול ביצוע', defaultEnabled: false },
  // ── Native build 16: build-15 surfaces no Release user could reach (review-2026-11-20 gap audit).
  /** אירועים: the entry row on השבוע → events list / RSVP. */
  events: { label: 'אירועים', defaultEnabled: false },
  /** TP §2 rank 6: GET /api/coach/alerts — no run in N days, next session not on the Garmin, sleep / resting HR out of
   *  the runner's normal range (health only under /api/academy/body's rule). Staff scope, resolved for the CALLER; off = 404. */
  coach_alerts: { label: 'צוות: התראות — בלי ריצה, לא בשעון, שינה ודופק במנוחה', defaultEnabled: true },
  /** ריצות משותפות: the השבוע chip and the feed strip. */
  run_together: { label: 'ריצות משותפות', defaultEnabled: false },
  /** "קובץ התוכנית" opens the list of every week's files (off: this week's files only). */
  program_files: { label: 'רשימת קבצי התוכנית', defaultEnabled: false },
  /** Academy registration submitted from the app against the live club server. */
  academy_register: { label: 'הרשמה לאקדמיה מהאפליקציה', defaultEnabled: false },
  /** U21 personal coach: the entry on the registration screen + POST /api/u21/register (club scope, signed-out readable). */
  u21_entry: { label: 'הרשמה ל-U21 (מאמן אישי)', defaultEnabled: false },
  /** U21 as manual contact only (owner, 28.12): name, phone, birth date and, under 18, a parent's phone; the staff call. No account and no way
   *  into the app (lib/u21/contact.ts, /u21, POST /api/u21/contact). While it is on, the long form of `u21_entry` takes nobody.
   *  Public: the app reads it signed out. Only the club-wide row counts; admin-only. Needs supabase/drafts/u21_contact_requests.NOT-RUN.sql;
   *  until then a send says it was not sent. Off = as before. */
  u21_contact_only: { label: 'U21: השארת פרטים והצוות מתקשר, בלי חשבון (לכל המועדון)', defaultEnabled: false },
  /** S5 14.12: a U21 youth's run start point is never sent to Open-Meteo (GET /api/activities/analysis: no conditions card
   *  for a youth's run). Club scope; a failed flag read counts as on (lib/youth/flag-guard.ts). */
  youth_no_weather_point: { label: 'נוער: בלי שליחת נקודת ההתחלה לשירות מזג האוויר', defaultEnabled: false },
  /** 13.12 (native C11, r-u21-app): a caller whose role is `u21` gets the youth shell (Features/Youth) instead of the
   *  member shell. Server reader (C10): the youth ↔ staff thread, GET/POST /api/youth/messages
   *  (docs/native-contracts/youth-messages.md), club scope, fails closed; off → 404 `feature_off`. The youth closed
   *  world (lib/youth/world.ts, migration 414) is data-based and holds with this off. Owner 13.12: stays OFF. */
  youth_u21: { label: 'U21: אפליקציית הנוער (מעטפת נוער)', defaultEnabled: false },
  /** S5 14.12 (owner rule "no AI for youth"): POST /api/run-chat/[chatId]/ai refuses a model turn (403 `youth_no_ai`) on a
   *  youth's run chat or for a youth caller, staff included. Club scope; a failed flag read counts as on (fails closed). */
  youth_no_ai: { label: 'נוער: בלי מאמן AI בצ׳אט הריצה', defaultEnabled: false },
  /** The assistant in the run chat: POST /api/run-chat/[chatId]/ai (403 `run_chat_ai_off` when off, or when the switch
   *  could not be read), and on the web the @aicoach button, its name in the "@" list and the call itself. Per caller, by
   *  the normal rows; `youth_no_ai` still applies on top. Where `run_chat` is on for the
   *  runner, an edited plan is read by an outside service only with this on (POST …/plan); off, by our own parser. Everything else works the same either way. */
  run_chat_ai: { label: 'צ׳אט ריצה: מאמן AI (אתר ואפליקציה)', defaultEnabled: false },
  /** b23 GW1: the redesigned signed-out gateway in the native app (Ofer approved v4.1, 24.11). Public: read signed out. */
  gateway_v4: { label: 'מסך כניסה חדש (v4)', defaultEnabled: false },
  /** r17: the native "יש גרסה חדשה" gate — blocking screen below minAppVersion, dismissible banner below softAppVersion
   *  (GET /api/config, app_settings `native_min_version` editable via PUT /api/admin/native-min-version, env fallback).
   *  Public: read signed out (the gate sits over the sign-in screen too). Off = the app never shows either. */
  native_update_gate: { label: 'מסך "יש גרסה חדשה" (אפליקציה)', defaultEnabled: false },
  /** Sign in with Apple on the native sign-in screen + POST /api/auth/apple (App Store 4.8, next to Strava sign-in).
   *  Public: read signed out. Off → the button is hidden and the route answers 404. Needs APPLE_BUNDLE_ID. */
  apple_signin: { label: 'כניסה עם Apple (אפליקציה)', defaultEnabled: false },
  /** r17: the NATIVE gate for the Sign in with Apple button (a build-side switch: entitlement + App Store review), on top of
   *  `apple_signin`, which stays the server route's switch (POST /api/auth/apple answers 404 while it is off). The app
   *  shows the button only when BOTH are on, so the button never taps into a 404. Public: read signed out. */
  native_apple_signin: { label: 'כפתור כניסה עם Apple (אפליקציה)', defaultEnabled: false },
  /** 23.12 (item 98b): does Garmin take NEW connections from us right now. Off = the app says so before anybody tries, with a
   *  quiet "try anyway"; on = the usual connect pages. A statement about Garmin, not a gate: no route reads it, and a
   *  connected member is not affected. Turn on club-wide once a new connect succeeds. Public: read while waiting for approval. */
  native_garmin_accepts_new: { label: 'גרמין מקבלת עכשיו חיבורים חדשים (אפליקציה)', defaultEnabled: false },
  /** תגים card on Profile (read-only GET /api/athletes/badges). */
  profile_badges: { label: 'כרטיס תגים בפרופיל', defaultEnabled: false },
  /** לוח המועדון: native club calendar (practices + events) with practice RSVP via POST /api/attendance. */
  calendar: { label: 'לוח המועדון', defaultEnabled: false },
  /** Training attendance for staff (native coach shell), from GET /api/attendance/real. */
  native_mgmt_attendance: { label: 'נוכחות באימונים (אפליקציה)', defaultEnabled: false },
  /** Native academy coach tab (trainees, plans, hub) in the coach shell. */
  academy_coach: { label: 'לשונית מאמן אקדמיה (אפליקציה)', defaultEnabled: false },
  /** Native academy trainee home + coach chat send. */
  academy_trainee: { label: 'בית מתאמן אקדמיה (אפליקציה)', defaultEnabled: false },
  // ── Native admin ops (coach shell).
  native_mgmt_entry_queue: { label: 'תור כניסה (אפליקציה)', defaultEnabled: false },
  native_mgmt_onboarding_funnel: { label: 'משפך הצטרפות (אפליקציה)', defaultEnabled: true },
  /** Includes the maintenance toggle (PUT /api/maintenance, canApprove): changes the app for everyone. */
  native_mgmt_control_room: { label: 'חדר בקרה (אפליקציה)', defaultEnabled: true },
  native_mgmt_push_health: { label: 'בריאות התראות (אפליקציה)', defaultEnabled: false },
  native_mgmt_data_check: { label: 'בדיקת נתונים (אפליקציה)', defaultEnabled: false },
  /** Staff numbers: מדרגות במספרים + נפח הצוות (club-numbers, coach/volume). */
  native_mgmt_numbers: { label: 'מדרגות במספרים (אפליקציה)', defaultEnabled: true },
  /** Native coach insights screen (staff). */
  native_mgmt_coach_insights: { label: 'תובנות מאמן (אפליקציה)', defaultEnabled: false },
  /** Native plan history screen (staff). */
  native_mgmt_plan_history: { label: 'היסטוריית תוכניות (אפליקציה)', defaultEnabled: false },
  /** Native new-record celebration sheet. */
  new_record_sheet: { label: 'מסך שיא חדש (אפליקציה)', defaultEnabled: false },
  /** Native wellness strip on home. */
  wellness_strip: { label: 'פס בריאות (אפליקציה)', defaultEnabled: false },
  /** Opt-in Sunday "your week" push (activity week + plan week). DRY-RUN ONLY: GET /api/cron/your-week sends nothing. */
  your_week_push: { label: 'התראת "השבוע שלך" ביום ראשון (ניסוי)', defaultEnabled: false },
  /** Shoes without their own limit get a default retire threshold (700 km) and its push (lib/shoes/mileage). */
  shoe_retire_alert: { label: 'התראת החלפת נעל (ברירת מחדל 700 ק״מ)', defaultEnabled: false },
  /** Web home: "today + my group's pace" card is the first element on the page (task 50). */
  web_week_today_first: { label: 'היום והקצב של הדבוקה בראש העמוד (אתר)', defaultEnabled: false },
  /** Web feed: one-row "quiet" activity card (stats beside a small map), matching the approved native density. */
  web_feed_quiet: { label: 'פיד שקט באתר (כרטיס בשורה אחת)', defaultEnabled: false },
  /** Task 249: the @-autocomplete in the web group chat composer, over the room's members. Rendering tags as @Name is always on. */
  chat_mentions: { label: 'תיוג @ בצ׳אט קבוצה באתר', defaultEnabled: false },
  /** Task 304: emoji reactions on group chat messages (web + POST/DELETE /api/group-chat/reactions, server-enforced). */
  chat_reactions: { label: 'תגובות אימוג׳י בצ׳אט קבוצה', defaultEnabled: false },
  /** 15.12: WhatsApp-style ✓ / ✓✓ / blue ✓✓ on own messages, the "who read" sheet and read avatars in the web group chat
   *  (lib/group-chat/receipts.ts, from Stream read/delivery state). Web parity with the native receipts. */
  chat_receipts_web: { label: 'אישורי קריאה בצ׳אט קבוצה באתר', defaultEnabled: false },
  /** Native weekly summary card on the week tab, Sunday 19:00 – Monday (b25, GET /api/week-story?mode=summary). */
  week_summary: { label: 'סיכום שבועי (אפליקציה)', defaultEnabled: false },
  /** Task 303: the Sunday 19:00 weekly summary push. DRY RUN ONLY — GET /api/cron/week-summary-push sends nothing. */
  week_summary_push: { label: 'התראת סיכום שבועי ביום ראשון 19:00 (ניסוי)', defaultEnabled: false },
  /** Native birthday year-in-review card. */
  birthday_year_card: { label: 'כרטיס שנה ביום הולדת (אפליקציה)', defaultEnabled: false },
  /** Native Apple Health data-source row. */
  apple_health: { label: 'Apple Health (אפליקציה)', defaultEnabled: false },
  /** Native academy pack (trainee home, self-report, coach-thread send). */
  academy_pack: { label: 'חבילת אקדמיה (אפליקציה)', defaultEnabled: false },
  /** Native academy coach–trainee chat SEND (POST /api/academy/threads/messages). */
  academy_chat_send: { label: 'שליחה בצ׳אט אקדמיה (אפליקציה)', defaultEnabled: false },
  /** Native weekly moments: trainee week card + coach queue/compose/receipts + manager on-time board (academy doc p.2–3). */
  academy_week_moments: { label: 'רגעי השבוע באקדמיה (אפליקציה)', defaultEnabled: false },
  /** Native notification preferences screen (own categories). */
  notif_prefs: { label: 'העדפות התראות (אפליקציה)', defaultEnabled: false },
  // 12.12: the redesigned iPhone notifications screen — test push, quiet hours, picked runners' runs (teammateRuns), reminder time.
  notif_settings_v2: { label: 'מסך התראות חדש (אפליקציה)', defaultEnabled: false },
  /** Native packs management (staff): group edit + move runners, PUT /api/athletes, /api/groups. */
  native_mgmt_packs: { label: 'ניהול דבוקות (אפליקציה)', defaultEnabled: false },
  /** Native watch connections (Garmin/Strava connect from the app, /api/me/data-sources/**). */
  data_sources: { label: 'חיבור שעון באפליקציה', defaultEnabled: false },
  /** Native season program (read-only, member routes). */
  season_program: { label: 'תוכנית העונה (אפליקציה)', defaultEnabled: false },
  /** Native profile editing (own profile). */
  profile_edit: { label: 'עריכת פרופיל (אפליקציה)', defaultEnabled: false },
  /** Native club updates: publish from the phone (club-updates routes, resolveVerifiedCaller). */
  native_club_updates: { label: 'עדכוני מועדון (אפליקציה)', defaultEnabled: false },
  /** Native day / quality session for coaches. */
  native_mgmt_day_session: { label: 'אימון איכות ויום אימון (אפליקציה)', defaultEnabled: false },
  // ── Native management screens (coach shell, read-only), iOS native-mgmt-readonly.
  native_mgmt_registrations: { label: 'אישורי הרשמה (אפליקציה)', defaultEnabled: true },
  native_mgmt_groups: { label: 'דבוקות וחברים (אפליקציה)', defaultEnabled: false },
  native_mgmt_roles: { label: 'תפקידים וניתוב התראות (אפליקציה)', defaultEnabled: false },
  native_mgmt_scheduled: { label: 'התראות מתוזמנות (אפליקציה)', defaultEnabled: false },
  // Gates the native PlanEdit, which writes PUT /api/plans and bypasses weekly_plan_versions.
  // Keep OFF until PlanEdit moves onto /api/plan-builder/* (the single writer) or is removed.
  native_mgmt_staff_week: { label: 'תוכנית שבוע לצוות (אפליקציה) — לא להפעיל עדיין', defaultEnabled: false },
  // ── iOS: screens that replace hand-offs to the PWA (native-no-pwa).
  /** עזרה ואודות: native bug report (POST /api/feedback) + What's New (GET /api/whats-new). */
  native_help: { label: 'עזרה ומה חדש (אפליקציה)', defaultEnabled: false },
  /** Viewer accounts see the club feed inside the app instead of a link to the website. */
  native_viewer_feed: { label: 'פיד לחשבון צפייה (אפליקציה)', defaultEnabled: false },
  // ── Native build 21.
  /** Coach-tools hub in the coach shell. */
  native_mgmt_coach_tools: { label: 'כלי מאמן (אפליקציה)', defaultEnabled: false },
  /** Athletes directory for staff. */
  native_mgmt_athletes: { label: 'רשימת הרצים (אפליקציה)', defaultEnabled: false },
  /** Photos gallery (read-only, Drive-sourced). */
  native_photos: { label: 'גלריית תמונות (אפליקציה)', defaultEnabled: false },
  /** Native cache-first paint: main tabs show the saved copy instantly, refresh in the background. */
  perf_cache_first: { label: 'פתיחה מיידית מהעותק השמור (אפליקציה)', defaultEnabled: false },
  /** Native opts in to the lighter server shapes (#72): group on athletes/me, activities?shape=list. */
  perf_server_shapes: { label: 'נתונים קלים יותר מהשרת (אפליקציה)', defaultEnabled: false },
  // build 21 — every key the native app reads; all off until someone turns them on.
  club_tab: { label: 'לשונית מועדון (אפליקציה)', defaultEnabled: false },
  native_benefits: { label: 'הטבות (אפליקציה)', defaultEnabled: false },
  native_club_stories: { label: 'סטוריז מועדון (אפליקציה)', defaultEnabled: false },
  native_core_perks: { label: 'הטבות ליבה (אפליקציה)', defaultEnabled: false },
  native_mgmt_access: { label: 'ניהול גישה (אפליקציה)', defaultEnabled: false },
  native_mgmt_birthdays: { label: 'ימי הולדת (אפליקציה)', defaultEnabled: false },
  // כספים (b22, native Features/Finance): manager-only finance screen — GET /api/admin/finance, POST /api/admin/finance/remind.
  native_mgmt_finance: { label: 'כספים (אפליקציה)', defaultEnabled: false },
  native_mgmt_content: { label: 'ניהול תוכן (אפליקציה)', defaultEnabled: false },
  native_mgmt_pack_moves: { label: 'העברות בין דבוקות (אפליקציה)', defaultEnabled: false },
  native_mgmt_pain: { label: 'דיווחי כאב (אפליקציה)', defaultEnabled: false },
  native_mgmt_people: { label: 'אנשים (אפליקציה)', defaultEnabled: false },
  native_mgmt_plan_builder: { label: 'בונה תוכניות (אפליקציה)', defaultEnabled: false },
  native_mgmt_review: { label: 'סקירה (אפליקציה)', defaultEnabled: false },
  native_mgmt_signup_tests: { label: 'מבחני הרשמה (אפליקציה)', defaultEnabled: false },
  native_mgmt_team_volume: { label: 'נפח קבוצתי (אפליקציה)', defaultEnabled: false },
  native_mgmt_training: { label: 'ניהול אימונים (אפליקציה)', defaultEnabled: false },
  native_practice: { label: 'אימונים (אפליקציה)', defaultEnabled: false },
  native_run_share: { label: 'שיתוף ריצה (אפליקציה)', defaultEnabled: false },
  native_store: { label: 'חנות (אפליקציה)', defaultEnabled: false },
  native_surveys: { label: 'סקרים (אפליקציה)', defaultEnabled: false },
  perf_get_memo: { label: 'זיכרון בקשות (אפליקציה)', defaultEnabled: false },
  profile_trend: { label: 'מגמה בפרופיל (אפליקציה)', defaultEnabled: false },
  run_chat: { label: 'צ׳אט ריצה (אפליקציה)', defaultEnabled: false },
  search: { label: 'חיפוש (אפליקציה)', defaultEnabled: false },
  teammate_full: { label: 'פרופיל חבר מלא (אפליקציה)', defaultEnabled: false },
  native_mgmt_pack_stories: { label: 'סטוריז דבוקה (אפליקציה)', defaultEnabled: false },
  /** b24 U21A: native הרשמות U21 (read-only GET /api/u21/registrations, super user or admin). Held: off until enabled. */
  native_mgmt_u21_admin: { label: 'הרשמות U21 (אפליקציה)', defaultEnabled: false },
  /** S5 14.12: the Strava / Garmin / Apple syncs store no GPS for a U21 youth's run (start/end point, place, trace,
   *  polyline flag, GPX file) — left out of the write, nothing already stored is deleted (lib/youth/no-gps-store.ts).
   *  Club scope; a failed flag read counts as on. */
  youth_no_gps_store: { label: 'נוער: הסנכרון לא שומר מיקום ומסלול', defaultEnabled: false },
  /** The 5-minute sync also asks Strava about members who have both Garmin and Strava: one member every 10 minutes,
   *  after the Strava-only ones (lib/strava/poll-both.ts). Club scope; a failed flag read counts as off. */
  strava_poll_both: { label: 'סטרבה: בדיקה קבועה גם למי שמחובר גם לגרמין', defaultEnabled: false },
  /** b24 REH: native חזרה לפני שחרור (super user only; reads GET /api/whats-new, writes nothing). */
  native_mgmt_release_rehearsal: { label: 'חזרה לפני שחרור (אפליקציה)', defaultEnabled: false },
  native_review: { label: 'סקירה (אפליקציה, מתאמן)', defaultEnabled: false },
  /** "שלח שוב לשעון": a runner re-sends their own day's workout (POST /api/me/watch/resend). */
  native_resend_workout: { label: 'שליחה חוזרת לשעון (אפליקציה)', defaultEnabled: false },
  /** b22 run detail v2: short overview + charts/laps/more tabs, full plan-vs-actual, similar-workouts comparison (ios Features/RunDetail/V2). */
  run_detail_v2: { label: 'פרטי ריצה — עיצוב חדש (אפליקציה)', defaultEnabled: false },
  /** b22 native onboarding after approval: welcome, setup checklist, resume card, paused / viewer gates (ios Onboarding). */
  native_onboarding_setup: { label: 'הצטרפות — צ׳קליסט הגדרה (אפליקציה)', defaultEnabled: false },
  /** A few short cards after an approval, each opening a screen the app already has (W5). Shown once on the phone where the approval
   *  landed, and only when that was after this went on; anybody can open it from the help screen. Opens no data. Off = nothing. */
  native_first_guide: { label: 'הצטרפות: סיור קצר אחרי האישור, ונפתח שוב ממסך העזרה (אפליקציה)', defaultEnabled: false },
  /** 27.12 (G-19): one card at the top of the feed and the week for what is still missing in a profile, in place of the app's six separate
   *  ones. Nothing is sent to anybody. On: GET /api/onboarding adds `card` for that person (lib/onboarding/missing-card). Under 21: no card. */
  native_completeness_card: { label: 'כרטיס אחד למה שחסר בפרופיל, במקום הכרטיסים הנפרדים (אפליקציה)', defaultEnabled: false },
  /** אימוני כוח: קליטה מ-Garmin/Strava, כרטיס פיד, פירוט סטים, "בוצע" (review-2026-11-20/strength/plan.md). */
  strength_training: { label: 'אימוני כוח', defaultEnabled: false },
  /** Drive photos v2 (night queue #101): mirror status for staff, each folder tied to its day's session,
   *  album imports deduped. Source = the session-photos folder only. Face tagging stays off regardless. */
  photos_drive_v2: { label: 'תמונות מ-Drive v2: סטטוס, קישור לאימון, בלי כפילויות', defaultEnabled: false },
  // ── Native build 22: surfaces the app reads that had no key here, so no admin could turn them on.
  /** A runner moves themselves to another pack from the app (onboarding/group-change). */
  native_self_group_change: { label: 'שינוי דבוקה עצמי (אפליקציה)', defaultEnabled: false },
  /** Club numbers month vs month (native club tab). */
  club_stats_monthly: { label: 'המועדון חודש מול חודש (אפליקציה)', defaultEnabled: false },
  /** Leads list in the native management menu. */
  native_mgmt_leads: { label: 'לידים (אפליקציה)', defaultEnabled: false },
  /** The redesigned manager home in the native coach shell. */
  native_mgmt_manager_home_v2: { label: 'בית מנהל חדש (אפליקציה)', defaultEnabled: false },
  /** Manual photo tags ("התמונות שלי") and likes ("אהבתי"), migration 214. Members only; the tagged person approves or removes.
   *  No face recognition. Off → /api/photos/tags* and /api/photos/likes* answer 404. */
  photos_social: { label: 'תמונות: תיוג ידני (התמונות שלי) ולייקים (אהבתי)', defaultEnabled: false },
  /** b23: pack attendance — watch auto-mark ±90 min + leader marks until 12:00 next day (migration 216). */
  academy_pack_attendance: { label: 'נוכחות בדבוקה (אפליקציה)', defaultEnabled: false },
  /** b23: pack leader home — who read the plan, moments to send (migration 215). Never verdict/HR/pain. */
  academy_pack_leader: { label: 'מוביל/ת דבוקה (אפליקציה)', defaultEnabled: false },
  /** b23: a coach's race plan for a trainee's own race (migration 217). */
  academy_race_plan: { label: 'תוכנית מרוץ ממאמן (אפליקציה)', defaultEnabled: false },
  /** b23: a runner's own races list (migration 217). */
  athlete_races: { label: 'המרוצים שלי (אפליקציה)', defaultEnabled: false },
  /** "המרוצים שלי" for every runner, not only the academy's: a name and an emoji of their own, and the nearest race on the Home Screen
   *  widget (app only; nothing on the server reads it). It does not need athlete_races. Admin-only. Off = as before. */
  native_next_race: { label: 'המרוץ הבא שלי: מרוצים עם אמוג׳י לכל רץ, והספירה בווידג׳ט (אפליקציה)', defaultEnabled: false },
  /** b23: pack chat + the staff-only weekly digest (migration 218). */
  academy_pack_chat: { label: 'צ׳אט דבוקה + סיכום שבועי (אפליקציה)', defaultEnabled: false },
  /** b24 UNR: "hasn't read" nudge — the moment's coach / the pack's leader pushes a reminder to who hasn't
   *  read, one per person per Israel day (migration 219). Off → POST /api/academy/read-nudge answers 404. */
  academy_read_nudge: { label: 'תזכורת למי שלא קרא (אפליקציה)', defaultEnabled: false },
  /** 24.12 (S79): the messages nobody sent: a test result that was not kept, a goal the coach changed, leaving a pack
   *  (to the member), a goal race's time (to their coaches). Asked for that member. Off = none is sent. */
  member_change_messages: { label: 'הודעות על שינויים: טסט שלא נשמר, מטרה שעודכנה, יציאה מדבוקה, תוצאת מרוץ למאמן', defaultEnabled: false },
  /** The message to a runner a coach moved to another pack says nothing "stays on the watch" when nothing is there, or when that
   *  could not be read (lib/groups/pack-move.ts). The same people at the same moment. Off = the words as before. */
  pack_move_true_words: { label: 'מעבר דבוקה: הודעה מדויקת כשאין אימונים בשעון', defaultEnabled: false },
  /** Publishing an edit of a live event with the notification on says that the event was updated, not that it is new
   *  (api/events/:id/publish). The same people, the same moment, one message. Off = the words as before. */
  event_update_true_words: { label: 'אירועים: הודעה על עדכון אומרת עדכון ולא אירוע חדש', defaultEnabled: false },
  /** G-34: km by month and by year (api/athletes/volume-history) counts each run on its own day, not the whole week in the month
   *  of its first day. Past months and years move when it is turned on; weeks do not. Asked for the whole club only. Off = as before. */
  volume_by_run_day: { label: 'ק״מ לפי חודש ולפי שנה: כל ריצה נספרת ביום שלה (כל המועדון)', defaultEnabled: false },
  /** A-04: a runner who asked to change pack hears once that it got a "no" (api/admin/group-change-requests). Asked for that
   *  runner. Off = as before, nobody is told. */
  pack_request_declined_push: { label: 'הודעה לרץ: הבקשה לעבור דבוקה לא אושרה', defaultEnabled: false },
  /** Question 68: the club's weekly post, written on Saturday at noon, is updated once on Sunday morning with the whole week
   *  (lib/week-story/club-post.ts). No message. Club scope only. */
  club_week_post_sunday: { label: 'הפוסט השבועי של המועדון מתעדכן פעם אחת ביום ראשון בבוקר', defaultEnabled: false },
  /** R9-06: a message to a trainee after the day of a missed session takes that session off the coach's feedback list
   *  (lib/academy/queue.ts). Off = only a review does. Club scope only. */
  academy_queue_message_counts: { label: 'אקדמיה: הודעה למי שפספס אימון מורידה מרשימת המשוב', defaultEnabled: false },
  /** D-04 native: screen 7's week grid reads every trainee's board in one GET /api/academy/week-boards instead of
   *  one api/academy/week-board per trainee (up to 40). Same boards, same gate; off → the per-trainee reads. */
  native_week_boards_batch: { label: 'לוח שבוע אקדמיה בבקשה אחת (אפליקציה)', defaultEnabled: false },
  /** Native: staff edit a group chat's name / description / image (PATCH /api/chat/group). */
  native_chat_group_edit: { label: 'עריכת קבוצת צ׳אט (אפליקציה)', defaultEnabled: false },
  /** Native ניהול V3 (owner approved 28.11): staff get one ניהול tab in place of סקירה — what waits (inline
   *  approve), the week per group, quick jobs (message composer, plan, move runner, rollout), then every area. */
  mgmt_home_v3: { label: 'ניהול חדש: לשונית ניהול לצוות (אפליקציה)', defaultEnabled: false },
  /** v28 native: משתמשים וקבוצות — access groups: a group is people + a set of screens. Staff family (CoachMgmtFlag). */
  native_mgmt_access_groups: { label: 'משתמשים וקבוצות (אפליקציה)', defaultEnabled: false },
  feed_banner: { label: 'באנר עליון בפיד: ציון איכות, שיאים (אפליקציה)', defaultEnabled: false },
  /** Native "אני מאחר": the coach shifts today's session start; runners coming get a push + banner. */
  coach_late: { label: 'מאמן מאחר: הזזת שעת האימון (אפליקציה)', defaultEnabled: false },
  /** Native per-runner data check for staff (watch/sync/data health + one fix action). */
  data_check: { label: 'בדיקת נתונים לרץ (אפליקציה)', defaultEnabled: false },
  /** Native email sign-in polish: "הדבקת קוד" and the mailed magic link. Public (signed out). */
  signin_magic: { label: 'כניסה במייל: הדבקת קוד וקישור קסם (אפליקציה)', defaultEnabled: false },
  /** Native "כניסה עם Strava" on the sign-in screen. Public (signed out). */
  native_strava_signin: { label: 'כניסה עם Strava (אפליקציה)', defaultEnabled: false },
  /** Native group chat (club group or academy pack) over api/group-chat/messages. */
  native_pack_chat: { label: 'צ׳אט קבוצה (אפליקציה)', defaultEnabled: false },
  native_club_today: { label: 'היום במועדון ואירועים קרובים (אפליקציה)', defaultEnabled: false },
  native_pack_standings: { label: 'טבלת הדבוקות (אפליקציה)', defaultEnabled: false },
  /** Feed v5 pack section (gaps 4-6, 22.12): GET /api/packs/:id/week-aggregate?week= — the caller's OWN pack's plan week,
   *  pack-level numbers only (sessions + km planned/done, ran this week / today, 6-week km trend); null under 4 members.
   *  Members of that pack + staff; others 403. Resolved for the caller; off = 404 feature_off. */
  native_pack_week_aggregate: { label: 'הדבוקה שלי: תוכנית מול ביצוע בק״מ (אפליקציה)', defaultEnabled: false },
  /** 28.12, R52: the pack's evening on one map, with the names and km under it. GET /api/packs/:id/evening-map (lib/evening-map). No line says whose it
   *  is, and the areas where people start and end are left out for everyone, staff too. Needs migration 469 and `route_area_cut` with ROUTE_AREA_KEY:
   *  without them it is closed. The tick makes it once, at 21:30. Under 4 runners nothing. Club scope: only the club row counts; off = 404 feature_off. */
  native_pack_evening_map: { label: 'הדבוקה שלי: הערב על מפה אחת (אפליקציה)', defaultEnabled: false },
  native_race_history: { label: 'היסטוריית מרוצים בפרופיל (אפליקציה)', defaultEnabled: false },
  native_plan_story: { label: 'סיפור המאמן ליום האימון (אפליקציה)', defaultEnabled: false },
  native_mentions: { label: 'תיוג חברים עם @ (אפליקציה)', defaultEnabled: false },
  native_chat_mute: { label: 'השתקת צ׳אט קבוצה (אפליקציה)', defaultEnabled: false },
  native_chat_photos: { label: 'שליחת תמונות בצ׳אט קבוצה (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 1: live group chat over Stream's socket (api/run-chat/token JWT); the poll stays as the fallback. */
  native_chat_live: { label: 'צ׳אט קבוצה בזמן אמת (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 2: group chat opens at an "N new messages" divider above the first unread message. */
  native_chat_unread_divider: { label: 'צ׳אט קבוצה: קו הודעות חדשות (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 3: group chat scroll-back past the newest 200 (Stream id_lt cursor, 100 at a time). */
  native_chat_history: { label: 'צ׳אט קבוצה: גלילה להודעות ישנות (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 4: group chat reactions (long-press, one per person, counts under the bubble) on Stream. */
  native_chat_reactions: { label: 'צ׳אט קבוצה: תגובות אימוג׳י (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 5: tappable links in group chat bubbles (http/https/mailto), each in an LTR isolate. */
  native_chat_links: { label: 'צ׳אט קבוצה: קישורים לחיצים (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 6: photos v2 — older photo bubbles sign on demand (GET api/group-chat/photos); a sending photo
   *  is its own bubble with "try again" on failure. */
  native_chat_photos_v2: { label: 'צ׳אט קבוצה: תמונות משופרות ושליחה חוזרת (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 7: the app-icon badge = unread across unmuted group chats + run chats. */
  native_chat_app_badge: { label: 'מספר הודעות שלא נקראו על סמל האפליקציה (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard 8: run chat stops jumping to the bottom while reading, with a "new messages" pill; a failed send
   *  in the run-together chat keeps its text with "שוב". */
  native_run_chat_scroll: { label: 'צ׳אט ריצה: גלילה בלי קפיצות (אפליקציה)', defaultEnabled: false },
  /** IC-1 (gaps-notifications 15.12 #1): the app-icon badge follows inbox unread (the bell's count): set on foreground,
   *  after reading a row and on "mark all read"; 0 on sign-out, never in demo. Native branch r-ic1-badge. */
  native_inbox_app_badge: { label: 'מספר ההתראות שלא נקראו על סמל האפליקציה (אפליקציה)', defaultEnabled: false },
  /** IC-4 (gaps-ui-ux 15.12 #1): a launch that can't reach the server shows this account's saved feed / week / profile
   *  under the offline banner (with retry) instead of the server-unavailable card. Native branch r-ic4-offline-launch. */
  native_offline_launch: { label: 'פתיחה בלי רשת: הצגת התוכן השמור (אפליקציה)', defaultEnabled: false },
  /** r-chat-standard SOON: run chat on group chat's conventions — day separators, layout by the app language. */
  native_chat_converge: { label: 'צ׳אט ריצה: אחידות עם צ׳אט קבוצה (אפליקציה)', defaultEnabled: false },
  /** S2: group-chat pushes (kinds group_chat_message / group_chat_mention) get their own notification switch,
   *  `group_chat`, instead of sharing `teammates` with likes and comments; the inbox gives them their own icon and
   *  honours that switch. Unset `group_chat` inherits the member's `teammates`, so nothing changes at the flip.
   *  Club scope only (lib/group-chat/notif-kind.ts). Off = the pushes, the prefs API and the inbox exactly as before. */
  group_chat_notif_kind: { label: 'צ׳אט קבוצה: ערוץ התראות נפרד', defaultEnabled: false },
  /** Native redesigned share sheet (swipeable card, "what's on the card" switches). */
  native_share_v2: { label: 'שיתוף ריצה — עיצוב חדש (אפליקציה)', defaultEnabled: false },
  /** Native: staff pin / unpin a club post on the feed after publishing (PATCH /api/feed/items/[id]/pin, #429). */
  native_staff_pin: { label: 'הצמדת פוסט בפיד לצוות (אפליקציה)', defaultEnabled: false },
  /** Native: kudos toggle on a teammate's run row in the inbox (POST / DELETE /api/activities/[id]/kudos). */
  native_inbox_kudos: { label: 'תיבת התראות: מחיאת כפיים מהשורה (אפליקציה)', defaultEnabled: false },
  /** Native: management "מחכה לך" list — approve / reply / publish from the row (existing staff routes). */
  native_mgmt_waiting: { label: 'ניהול: רשימת ״מחכה לך״ (אפליקציה)', defaultEnabled: false },
  /** Native store order management for staff (PATCH /api/admin/store/orders/:id). */
  native_store_orders: { label: 'ניהול הזמנות החנות (אפליקציה)', defaultEnabled: false },
  /** Native MetricKit crash/hang/launch summaries → POST /api/client-metrics, linked to the member. */
  native_metrickit: { label: 'דוחות קריסה ואיטיות מהטלפון (אפליקציה)', defaultEnabled: false },
  /** r17: native crash / hang / CPU / disk-write / launch diagnostics (MetricKit MXDiagnosticPayload, no third-party SDK)
   *  → POST /api/client-diagnostics (client_diagnostics, migration 402), staff read GET /api/admin/client-diagnostics.
   *  Per caller (404 off). Only the athlete id is personal; everything else is allowlisted technical fields. */
  native_crash_reports: { label: 'דוחות קריסה מהטלפון (אפליקציה)', defaultEnabled: false },
  /** r17 (native-private r17-ai-consent-mockup): the one-time consent sheet before the first @aicoach reply
   *  (App Store 5.1.2(i), docs/app-store/privacy-labels.md F2). Mockup only, no server gating yet. Default off. */
  native_ai_consent: { label: 'הסכמה לשליחה ל-AI (אפליקציה)', defaultEnabled: false },
  /** Native comment preview under a feed card (newest 1–2 + "הצגת כל N התגובות"); reads the feed's commentPreview. */
  native_feed_comment_preview: { label: 'תצוגת תגובות בכרטיס בפיד (אפליקציה)', defaultEnabled: false },
  native_mgmt_podium_admin: { label: 'ניהול פודיום (אפליקציה)', defaultEnabled: false },
  /** Native b23: חנות והטבות — the store, perks, badges and challenges row in ניהול. */
  native_mgmt_rewards: { label: 'חנות והטבות (אפליקציה)', defaultEnabled: false },
  /** Task 92: staff see who hasn't answered an event (GET /api/events/[id]/rsvp-reminder). Data only, no send. */
  event_rsvp_reminder: { label: 'תזכורת הרשמה לאירוע (צוות)', defaultEnabled: false },
  /** Native משתמשים (role picker, GET/PUT/DELETE /api/admin/users). Off by default: the users manager is a pending
   *  product decision, so it ships only when an admin turns it on. */
  /** Task 81: מדרגות במספרים counts its weekly figures Mon–Sun (the activity week, CLAUDE.md)
   *  instead of Sun–Sat. Club scope; off = unchanged. */
  club_numbers_activity_week: { label: 'מדרגות במספרים: שבוע שני–ראשון', defaultEnabled: false },
  /** מדרגות במספרים, runners by age: four groups with a count, by the age on 1 January, instead of the list of ages, and none
   *  of them when one has fewer than four people. Club scope only (the answer is the same for everyone who sees the screen); off = the list, as before. */
  club_numbers_age_groups: { label: 'מדרגות במספרים: גילאים בקבוצות בלבד', defaultEnabled: false },
  /** A run that arrived from both Garmin and Strava counts once in מדרגות במספרים and in the km of the club's week
   *  (lib/club/runs-once.ts), by the rule the other screens have. Numbers people have seen go down. Club scope only; off = as before. */
  club_runs_once: { label: 'מספרי המועדון: ריצה שהגיעה גם מגרמין וגם מסטרבה נספרת פעם אחת (כל המועדון)', defaultEnabled: false },
  native_mgmt_users: { label: 'משתמשים (אפליקציה)', defaultEnabled: false },
  /** Native ניהול › דבוקות ורצים (round 16): pack cards with plan completion, the "שקטים 3+ ימים" list, a runner
   *  row → the athlete page. Reads GET /api/coach/roster only (requireStaff). */
  native_mgmt_pack_board: { label: 'דבוקות ורצים: מי בכל דבוקה ומי שקט (אפליקציה)', defaultEnabled: false },
  /** Native ניהול › הודעות ועדכונים (round 16): the club updates stream with pin / unpin, the posts pinned on the feed
   *  (unpin via PATCH /api/feed/items/[id]/pin, #429) and the existing update composer. */
  native_mgmt_messages: { label: 'הודעות ועדכוני מועדון לצוות (אפליקציה)', defaultEnabled: false },
  /** Round 17: Settings → "דיווח על תקלה" — a sheet (type, screen, text, optional screenshot) over POST /api/feedback,
   *  queued on the phone while offline and deduped by client_id. Off = no row. */
  native_bug_report: { label: 'דיווח על תקלה מההגדרות (אפליקציה)', defaultEnabled: false },
  /** Native Week (PWA gaps 01.12): "מה נשאר השבוע" — the plan's required km left this week, from GET /api/plans/week
   *  (plans.week.ring) and the plan week's km so far (athletes.stats.plan-week). */
  native_week_left: { label: 'השבוע: מה נשאר השבוע (אפליקציה)', defaultEnabled: false },
  /** Native Week ring (PWA gaps 01.12): "היעד עד סוף היום" + "באותה נקודה בשבוע שעבר" — the plan's km due by tonight
   *  (plans.week.ring dailyDistances) and last week to this same minute (planWeek.lastWeekSoFar). */
  native_week_where: { label: 'טבעת השבוע: היעד עד סוף היום ובשבוע שעבר (אפליקציה)', defaultEnabled: false },
  /** Native run detail (PWA gaps 01.12): "השיאים בריצה הזו" from GET /api/athletes/[id]/records/run/[activityId], with the
   *  owner's remove / restore over POST/DELETE /api/athletes/prs/exclusions. Optimistic with rollback. */
  native_run_records: { label: 'השיאים בריצה הזו, עם הסרה והחזרה (אפליקציה)', defaultEnabled: false },
  /** Question 29 (28.12): one line on the run page, "שיא אישי · 5 ק״מ · 21:08", or "היה שיא אישי". The app asks for it with
   *  `include=record_line` on GET /api/activities/analysis (lib/prs/run-record-line); the route itself reads no switch. Off = not asked, no line. */
  native_run_record_line: { label: 'ריצה: שורה אחת על שיא אישי שנקבע בה (אפליקציה)', defaultEnabled: false },
  /** Native profile (PWA gaps 01.12): the needs-attention block — a broken watch connection (strava/account-check) and
   *  pushes not arriving (GET /api/push/health). Own profile only. */
  native_profile_attention: { label: 'פרופיל: דורש תשומת לב — חיבור שעון והתראות (אפליקציה)', defaultEnabled: false },
  /** Native "מחכה לך" (PWA gaps 01.12): the new app reports row, from GET /api/admin/needs-you (reports). Staff. */
  native_waiting_reports: { label: 'מחכה לך: דיווחים חדשים מהאפליקציה (אפליקציה)', defaultEnabled: false },
  /** Native "מחכה לך" (PWA gaps 01.12): close a pain report (POST /api/pain-reports/[id]/close) or mark feedback handled
   *  without a reply (POST /api/workout-feedback/handled). Optimistic with rollback. Staff. */
  native_waiting_close: { label: 'מחכה לך: סגירת דיווח כאב וטופל בלי הודעה (אפליקציה)', defaultEnabled: false },
  /** Native Week (PWA gaps 01.12): the "שיתוף השבוע" door to the week story (GET /api/week-story). Shown only when
   *  GET /api/stories/weekly also allows it (lib/stories/gate.ts). */
  native_week_share: { label: 'השבוע: שיתוף השבוע (אפליקציה)', defaultEnabled: false },
  /** Native ניהול › הודעות ועדכונים (PWA gaps 01.12): scheduled messages (GET /api/admin/celebrations) and published
   *  posts with likes / comments / delivered (GET /api/admin/content recent). */
  native_messages_results: { label: 'הודעות ועדכונים: מתוזמנות ופורסמו עם תוצאות (אפליקציה)', defaultEnabled: false },
  /** Native profile records (PWA gaps 01.12): club rank per distance, this year's best (athletes.stats.year-bests)
   *  and the "לטבלת המועדון" link. Rank on the owner's own profile only, as on the web. */
  native_profile_record_ranks: { label: 'פרופיל: דירוג במועדון ושיא השנה לכל מרחק (אפליקציה)', defaultEnabled: false },
  /** Night 01.12: a push or an app link opens its native screen — comment pushes open the run's comments, staff join /
   *  pain pushes open "מחכה לך", inbox rows for /updates, /dashboard/run-together, /dashboard/settings and
   *  /dashboard/move open their screens, and universal links (/feed?item=, /feed?activity=, /dashboard/activities/:id)
   *  route like a tap. Off = the app routes exactly as before. */
  native_push_links: { label: 'התראות וקישורים פותחים את המסך (אפליקציה)', defaultEnabled: false },
  /** n3 (22.12): on an iPhone, the mail-link pages (/open and /join/<token>) also offer "פתיחה באפליקציה" (madregot://),
   *  for members who have the native app (TestFlight) when the universal link did not open it (Gmail's own browser,
   *  or no associated domains in the build yet). Club scope, public (signed-out pages). Off = the pages as before. */
  open_in_app_link: { label: 'קישורי מייל: כפתור פתיחה באפליקציה (אייפון)', defaultEnabled: false },
  /** Night 02.12 (native academy): action cards on the trainee's academy home — what to do next. Off = as before. */
  native_academy_action_cards: { label: 'אקדמיה: כרטיסי פעולה בבית (אפליקציה)', defaultEnabled: false },
  /** Night 02.12 (native academy): the "today" block on the trainee's academy home. Off = as before. */
  native_academy_home_today: { label: 'אקדמיה: היום שלי בבית האקדמיה (אפליקציה)', defaultEnabled: false },
  /** Night 02.12 (native academy): moving a trainee inside the pace band from the app. Off = no move action. */
  native_academy_move_in_band: { label: 'אקדמיה: הזזה בתוך טווח הקצב (אפליקציה)', defaultEnabled: false },
  /** Night 02.12 (native, F11): celebrations in the app. Off = no celebration surface. */
  native_celebrations: { label: 'חגיגות ורגעים מיוחדים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, F2 gap 1): the club feed's other items — member posts, announcements, badges, "a new plan is out" —
   *  read from the same GET api/feed page as the runs. Off = runs only, as before. */
  native_feed_posts: { label: 'פיד: פוסטים, הודעות ותגים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, F2 gap 2): the feed's "new post" composer — text + up to 4 photos (POST api/feed/media, then
   *  POST api/feed/posts). Off = no composer in the app. */
  native_feed_composer: { label: 'פיד: כתיבת פוסט חדש (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, F2 gap 3): a day's sheet in the week lists that day's runs, each opening its run detail. Off = as before. */
  native_week_open_run: { label: 'השבוע: ריצות היום נפתחות לפירוט (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, F2 gap 4): after approving a registration, a hand-off sheet (WhatsApp / copy / share of the join
   *  link) and whether the approval mail went out — from POST api/admin/registrations/approve. Off = the old line. */
  native_approve_handoff: { label: 'אישור הרשמה: שליחת קישור ההצטרפות (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, F2 gap 5): Settings › notifications › stories — the member's own story opt-outs
   *  (GET/PUT api/me/story-prefs). Off = no stories card. */
  native_story_prefs: { label: 'הגדרות: העדפות סיפורים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H1, PWA gap 12): the ניהול home's "סידור השבוע" card — a ring of the week's steps done, the next
   *  step and the last two "who did what" lines (GET api/week-setup). Off = no card. */
  native_week_setup_progress: { label: 'ניהול: כרטיס התקדמות סידור השבוע (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H2, PWA gap 18): a search field on the ניהול home — the caller's own tools by name or common words,
   *  then "search X in people". No new read. Off = no search field. */
  native_mgmt_tool_search: { label: 'ניהול: חיפוש כלים ואנשים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H3, PWA gap 19): three more quick jobs on the ניהול home — invite a runner, tomorrow's session text,
   *  session photos — each only when its screen is offered. Off = the old quick jobs. */
  native_mgmt_quick_actions: { label: 'ניהול: פעולות מהירות נוספות (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H4, PWA gap 13): Settings › what's new › "the next version" — staff approve / withdraw tonight's
   *  release, star and reword its notes (GET/POST/DELETE/PATCH api/whats-new). Off = no approval screen. */
  native_release_approval: { label: 'מה חדש: אישור הגרסה הבאה (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H5, PWA gap 30): ניהול › the entry queue searches by name or email, and the journey's
   *  "choose group and approve" opens it pre-searched. Local over GET api/admin/entry-queue. Off = no search. */
  native_entry_queue_search: { label: 'תור הכניסה: חיפוש לפי שם או מייל (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H6, PWA gap 25): ניהול › roles › a role holder → "send the notification again" and when it last
   *  went out (POST api/admin/roles action "notify", lastNotifiedAt). Off = no resend. */
  native_roles_resend_push: { label: 'תפקידים: שליחת התראת התפקיד שוב (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H7, PWA gap 7): who clapped — the feed card's faces + names line from `likePreview`, and the full
   *  list sheet (GET api/feed/likes). Off = count only. */
  native_feed_likers: { label: 'פיד: מי מחא כפיים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H8, PWA gap 8): claps + comments on the feed's pinned posts and the session-photos card
   *  (POST api/feed/like + the item's comments). Off = no actions on those cards. */
  native_pinned_social: { label: 'פיד: מחיאות ותגובות על פוסטים נעוצים ותמונות (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H9, PWA gap 9): the feed's scope chip — what (all / runs / updates) and of whom (club, my pack, any
   *  pack, me, favourites, academy), via GET api/feed `squad` + `types`. Off = the old three-way title menu. */
  native_feed_scope: { label: 'פיד: בחירת תצוגה ומי (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H10, PWA gap 20): "personal record · 10 km" on the feed card and the run header when the run holds
   *  a PR (one GET api/club/records?view=buckets per feed). Off = no badge. */
  native_feed_pr_badge: { label: 'פיד: תג שיא אישי (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H11, PWA gap 26): the run-chat button on the feed card for the run's athlete or staff (opens the
   *  existing run chat, so `run_chat` must be on too). No new read. Off = no button. */
  native_feed_run_chat: { label: 'פיד: כפתור צ׳אט ריצה (אפליקציה)', defaultEnabled: false },
  /** 21.12 feed v5 (native-private c2/feed-v5; Ofer approved 4-feed 21.12): the "פיד" header with the three segments
   *  כולם / הדבוקה שלי / שלי, small date headers and the v9 run card (who, title, map, 3 stats, the plan verdict on the
   *  viewer's own run only, masked under pace), no modules above the runs. Client-only switch over the reads the feed
   *  already makes; no route change. Off = the feed exactly as before. */
  native_feed_v5: { label: 'פיד v5: כותרת, פילוח וכרטיס ריצה חדש (אפליקציה)', defaultEnabled: false },
  /** The pack's card on top of the feed, in the app (Features/Feed/PackDay): who of the pack ran and how it went against the target. It shows only what
   *  `pack_pace_view` answers (GET /api/packs/{id}/pace-view, 404 = today's feed). Admin-only, as that one is. */
  native_feed_pack_card: { label: 'פיד: כרטיס הדבוקה בראש הפיד (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H12, F2 gap 6): השבוע's default layout also shows tomorrow's team-day RSVP in the today / done /
   *  evening moments (GET/POST api/attendance). Off = only in the rest moment. */
  native_week_tomorrow_rsvp: { label: 'השבוע: אישור הגעה למחר בכל שעות היום (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H13, F2 gap 23): השבוע › each planned day row adds its session headline — main block + the viewer's
   *  target pace (from api/dashboard/weekly). No new read. Off = as before. */
  native_week_session_headline: { label: 'השבוע: כותרת האימון בכל יום (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H14, PWA gap 14): the interval card on run detail — reps hit / total, each rep's pace against its
   *  target, its HR and the recovery after it (from the verdict's watch steps already read). No new request. Off = no card. */
  native_run_intervals: { label: 'ריצה: כרטיס אינטרוולים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, H15, PWA gap 10): my own followers / following on my profile — the counts, a sheet with both lists,
   *  unfollow (GET api/athletes/:id/connections, DELETE api/athletes/follow). Off = no follows on the profile. */
  native_profile_follows: { label: 'פרופיל: עוקבים ונעקבים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I4, PWA gap 11): the runner's own active challenges with progress — on my profile (under the
   *  badges) and on the club tab's "יעד החודש" screen (GET api/challenges?athleteId=, self or staff). Off = no card. */
  native_runner_challenges: { label: 'פרופיל: האתגרים הפעילים שלי והתקדמות (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I4, PWA gap 15): the run's own feed post — caption, tag, up to 4 photos and "רק אני" from run detail
   *  (GET api/feed/items/:activityId?by=activity, PATCH api/feed/items/:id, POST api/feed/media), and the caption + tag
   *  on run cards in the feed. Off = no post editor, no captions on run cards. */
  native_run_post_caption: { label: 'ריצה: כיתוב, תגית ותמונות לפוסט הריצה (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I4, PWA gap 16): the weekly summary of any past week, ‹ › between weeks, with the pack comparison
   *  and the 4-week trend (GET api/week-story/card?weekStart=). Entry row on השבוע. Off = no past-week summary. */
  native_past_week_summary: { label: 'השבוע: סיכום של כל שבוע קודם (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I4, PWA gap 17): a teammate's week against their plan on their profile — ring, "where" lines, day
   *  dots and a day sheet (stats planWeek + GET api/plans/week?lane=<id>). Off = no week-plan card on their profile. */
  native_teammate_week_plan: { label: 'פרופיל: השבוע מול התוכנית בפרופיל של חברי המועדון (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I4, PWA gap 21): מועדון › טבלאות המועדון — this week's / month's km, week streak, workouts and
   *  events, with pack + gender filters (GET api/groups/leaderboard, any member). Off = no leaderboards screen. */
  native_club_leaderboards: { label: 'מועדון: טבלאות המועדון (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I4, PWA gap 22): "הודעה למועדון" › "איפה זה מופיע" — a feed post, the Madregot circle, or both
   *  (POST api/admin/club-stories + POST api/admin/publish/message). Story editors only. Off = feed post only. */
  native_composer_story_place: { label: 'הודעה למועדון: איפה זה מופיע (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I5): the ניהול home's "בלי סנכרון 7 ימים" card — active members with no sync in 7 Israel days (or
   *  nothing linked), first names, tap → full list oldest first (GET api/athletes lastSynced + GET api/admin/people).
   *  People-family callers only. Off = no card. */
  native_mgmt_not_synced: { label: 'ניהול: בלי סנכרון 7 ימים (אפליקציה)', defaultEnabled: false },
  /** 03.12 (native, I6): the profile records grid badges "חדש" on every record set in the last 7 days (Israel
   *  calendar), not only the newest one (api/athletes/prs, no new read). Off = newest-record-only badge. */
  native_profile_pr_new_7d: { label: 'פרופיל: תג "חדש" לכל שיא מ-7 הימים האחרונים (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K, PWA gap 24): run detail › ניתוח — HR recovery between reps, cadence and stride per rep, and
   *  pace × HR (GET api/activities/analysis recovery / technique / workout.reps + the stream). Off = no rep charts. */
  native_run_rep_charts: { label: 'ריצה: גרפים לכל חזרה — התאוששות, קדנס ודופק (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K, PWA gap 27): הגדרות › עזרה ואודות › "מה חדש" — a badge with the notes this device has not seen,
   *  "חדש" on them, and a note's href opens its native screen (GET api/whats-new only). Off = the plain list. */
  native_whats_new_unseen: { label: 'מה חדש: תג לעדכונים שלא נקראו (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K, PWA gap 28): Settings › ריצה — the Garmin Audio Prompts tip (steps already beep and vibrate,
   *  Audio Prompts add spoken cues), dismissible per device, only with a Garmin linked. Copy only. Off = no tip. */
  native_watch_alerts_tip: { label: 'הגדרות: טיפ התראות קוליות בשעון גרמין (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K, PWA gap 29): נפח קבוצתי › a runner → their profile — a "לפרופיל" row on the runner's volume
   *  detail and a VoiceOver action on the table row (api/athletes/:id/public + stats). Off = no link to the profile. */
  native_team_volume_profile: { label: 'נפח קבוצתי: מעבר לפרופיל של רץ (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K, PWA gap 31): השבוע › today's row and day sheet say "היום עוד פתוח" while today has a prescribed
   *  session and no run yet (the PWA WeekTab openToday). No new read. Off = no note. */
  native_week_open_today: { label: 'השבוע: "היום עוד פתוח" כשעוד אין ריצה (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K7): the coach's runner card (RunnerView + the people wall's face card) gets three quick actions —
   *  message, the runner's last run, the runner's week plan (GET api/plans/week lane=<athleteId>). Off = the card as before. */
  native_coach_card_actions: { label: 'מאמן: פעולות מהירות בכרטיס הרץ (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K8): every feed run card with a route shows a small map thumbnail beside its numbers instead of the
   *  big map, from the item's own routePreview (no new read). No GPS = no thumbnail. Off = the big map. */
  native_feed_map_thumb: { label: 'פיד: מפה קטנה בכרטיס הריצה (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K9): the club medal podium shows each runner's profile photo and step heights scaled from the
   *  results (avatarUrl from api/club/records, /podium, api/records/weekly). Client only. Off = initials, fixed steps. */
  native_podium_real_heights: { label: 'מועדון: פודיום עם תמונות וגבהים לפי התוצאות (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K10): השבוע › a tap on a past day opens its run (one run), the day's run list (several) or the plan
   *  detail (none); today and future days unchanged (api/activities, no new read). Off = the day sheet as before. */
  native_week_past_day_direct: { label: 'השבוע: לחיצה על יום שעבר פותחת ישר את הריצה (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K11): a ring around the profile's week-km number — progress to this week's plan target (GET
   *  api/dashboard/weekly), in the member's group colour; no target = the plain number. Off = no ring. */
  native_profile_week_ring: { label: 'פרופיל: טבעת התקדמות ליעד השבועי (אפליקציה)', defaultEnabled: false },
  /** R21 profile v5 parity (native-private c2/profile-1-1): the live "השבוע" strip, the "במדרגות מ-" line from /public
   *  memberSince and the "עוד" block (the old profile's sections) at the end of סקירה. Client-only switch, no route change;
   *  each section in the block keeps its own flag. Off = profile v5 exactly as before. */
  native_profile_v5_more: { label: 'פרופיל v5: השבוע, תאריך הצטרפות ובלוק "עוד" (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, K12): ניהול › דבוקות ורצים — a weekly-km sparkline on every pack card (GET api/coach/volume?weeks=8)
   *  and a "הכי הרבה זמן בלי ריצה" hero over the quiet list (GET api/coach/quiet). Off = cards without a trend. */
  native_packs_sparkline: { label: 'ניהול: מגמת ק"מ לדבוקה והרץ השקט ביותר (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M1): "פעילות החבר׳ה היום" at the top of the feed — today's runs of the caller's pack, sideways, a card
   *  opens the run (no read of its own: the feed's loaded pages + the saved group). Off = no strip. */
  native_feed_pack_today: { label: 'פיד: פעילות החבר׳ה היום (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M2): השבוע swipes between plan weeks (Sunday → Saturday) under a pinned week header with ‹ › buttons
   *  (GET api/plans/week?weekStart&lane=mine + api/activities scope=self). Off = this week only. */
  native_week_swipe: { label: 'השבוע: החלקה בין שבועות התוכנית (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M3): run detail › הקפות › לפי ק״מ — the fastest full kilometre marked in the member's group colour
   *  with "המהיר" beside it (splits from api/activities/stream or /details, no new read). Off = no mark. */
  native_run_best_km: { label: 'ריצה: סימון הק״מ המהיר בפיצולים (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M4): the own profile's "השנה במספרים" card — km, runs, the longest run and records this calendar
   *  year (GET api/athletes/:me/stats + api/activities?since=); hidden with no runs this year. Off = no card. */
  native_profile_year_card: { label: 'פרופיל: השנה במספרים (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M5, on native_club_leaderboards): the viewer's own row stays pinned over the bottom while the board
   *  scrolls it off screen — this week's km in my pack and every other board (tap = scroll to it). Off = no pinned row. */
  native_pack_week_leaderboard: { label: 'טבלאות המועדון: השורה שלי נעוצה בתחתית (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M6): swipe actions on inbox rows — "סימון כנקרא" (POST api/notifications/seen only when nothing is
   *  left unread) and "השתקת השרשור" (local, per account on this phone). Off = no swipe actions. */
  native_inbox_swipe_actions: { label: 'התראות: החלקה לסימון כנקרא ולהשתקה (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M7): the ניהול home's "האימון היום" card on a team day — who said they're coming (GET
   *  api/attendance/lineup), who came (GET api/attendance/real), one tap to נוכחות באימון. Attendance-family callers
   *  only. Off = no card. */
  native_mgmt_today_session: { label: 'ניהול: האימון היום — מי מגיע ומי הגיע (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M8): כאב ומשוב › "כאב" — staff pain reports newest first, a row opens the runner's card, "לענות"
   *  opens the report (same list and read, GET api/pain-reports?staff=1). Off = the old rows. */
  native_mgmt_pain_list: { label: 'ניהול: רשימת דיווחי כאב חדשה (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M9): הגדרות › התראות decides two rows the way the PWA's NotificationPrefs does — "ניהול המועדון" by
   *  the prefs answer's isStaff, "תזכורת בוקר" only for a non-staff academy member (api/athletes/notification-prefs).
   *  Off = the rows as before. */
  native_notif_categories_v2: { label: 'התראות: קטגוריות לפי תפקיד, כמו באתר (אפליקציה)', defaultEnabled: false },
  /** 04.12 (native, M10): the trainee's academy home — "האימון הבא · מחר" above the night hero when it isn't showing
   *  the next workout (api/academy/today + api/academy/me, already read). The day only, no countdown. Off = no line. */
  native_academy_next_workout: { label: 'אקדמיה: האימון הבא בדף הבית של המתאמן (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O5): the weekly recap on its own screen — my km vs the plan, the best run, my place in the pack, my
   *  streak, any past week ‹ ›, and a share image without the runner's hidden fields (GET api/week-story/card +
   *  api/athletes/me). Entry Sunday 19:00 through Monday on the feed and on השבוע. Off = no recap. */
  native_week_recap: { label: 'סיכום שבועי עם תמונה לשיתוף (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O6): the challenges hub from the profile (סקירה › אתגרים) — active / upcoming / past, a progress ring
   *  per challenge (GET api/challenges?athleteId=). Join / leave and the per-challenge board stay hidden. Off = no hub. */
  native_challenges_hub: { label: 'מרכז האתגרים בפרופיל (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O7): the race hub — countdown, target pace, route, schedule, info and the live board for any race
   *  event (GET api/events/:id, api/race-live/:id); an upcoming race opens it instead of the event page. Off = the event
   *  page as before; the Valencia tab is untouched either way. */
  native_race_hub: { label: 'מרכז מרוץ לכל מרוץ (אפליקציה)', defaultEnabled: false },
  /** Native: dark mode across the whole app (R13, one cross-screen project). */
  native_dark_mode: { label: 'מצב כהה (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O8): shoes on my profile, as the PWA's ShoeManager — pairs in use with their km, tap to make one
   *  active, retired ones collapsed (GET / PATCH api/shoes). Off = no shoes card. */
  native_shoes: { label: 'נעליים בפרופיל (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O9): "דף הרץ לצוות" from the staff runner card — header, last 8 weeks of km (api/athletes/volume-history),
   *  private coach notes (needs server PR #302) and pain follow-ups (needs #283; until then read-only). Off = no page. */
  native_staff_athlete: { label: 'דף הרץ לצוות (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O10): נוכחות לפי יום — each runner's self check-in beside the coach's mark, unconfirmed first, confirm
   *  in one tap (PUT api/attendance/presence; self check-ins need server PR #355). Off = no day view. */
  native_attendance_day: { label: 'נוכחות לפי יום (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, O11): ניהול › התראות › הודעות וסקרים מתוזמנים — compose a message or poll, audience, send time, repeat
   *  days and a dry run (api/admin/scheduled-composer, server PR #349 on #347 + #267). Off = no composer. */
  native_scheduled_composer: { label: 'הודעות וסקרים מתוזמנים (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, P5b): the annual story "השנה שלך" — a card on the feed top and the profile, the full-screen paged
   *  story and a share image that respects the hidden stats (GET api/stories/annual + POST api/stories/mark). The server
   *  gates the window (31.12 at its hour → 31.1), the stories gate and the opt-out. Off = no card. */
  native_annual_story: { label: 'השנה שלך: הסיפור השנתי (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, P5a): delete your own feed post — the post card's ⋯ › מחיקת פוסט, a confirm, then
   *  DELETE api/feed/posts?id= with the card hidden at once and put back if the write fails. Own plain posts only;
   *  needs native_feed_posts. Off = no delete. */
  native_feed_delete_own_post: { label: 'פיד: מחיקת פוסט שלי (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, P5c): run detail › סקירה "לפי התוכנית: <type> · N%" — the run's km against the day's planned km
   *  (GET api/activities/[id]/plan-match), with a link to the week's plan. Off = no plan-match line. */
  native_run_plan_match: { label: 'ריצה: לפי התוכנית — מול הק"מ המתוכנן (אפליקציה)', defaultEnabled: false },
  /** 05.12 (native, r16 + K9/Q6): the club medal podium — the records podium from the server (GET api/club/records/podium,
   *  competition ranking 1·1·3) and, on the club week board + records table, profile photos, step heights scaled from
   *  the results and the group-colour ring. Off = the table's first three, initials, fixed steps. */
  native_club_podium: { label: 'מועדון: פודיום המדליות (אפליקציה)', defaultEnabled: false },
  /** d0112: the 14 senders that still called the push transport directly go through sendNotification
   *  (lib/notifications/send.ts, exact mode) — same pushes, same inbox rows. Club scope only, server-side
   *  (lib/notifications/unified-flag.ts). Off = each sender's pre-d0112 direct call, unchanged. */
  notif_unified_senders: { label: 'כל ההתראות דרך שולח אחד (שרת)', defaultEnabled: false },
  /** Native "מחכה לך" (PWA gaps 01.12, d0112): money to collect — the "לטפל" groups of GET /api/admin/finance
   *  (admin.finance todo: kind, count, amountIls, oldestDays), opening ניהול › כספים. Manager only, as the route. */
  native_waiting_money: { label: 'מחכה לך: כספים לגבייה (אפליקציה)', defaultEnabled: false },
  /** Native "מחכה לך" (d0112): people who never finished setting the app up (GET /api/admin/overview
   *  attention.unfinishedOnboarding), opening the onboarding journey. Staff. */
  native_waiting_setup: { label: 'מחכה לך: מי שלא סיים להגדיר את האפליקציה (אפליקציה)', defaultEnabled: false },
  /** Native Week (d0112): "10 שבועות" — planWeek.avgKm + weeks[] from GET /api/athletes/[id]/stats. */
  native_week_ten: { label: 'השבוע: 10 שבועות אחרונים (אפליקציה)', defaultEnabled: false },
  /** Native run detail (d0112): the warm-up / cool-down saved as a separate run (GET /api/activities/analysis
   *  `linked`, activities.analysis.linked). */
  native_run_linked: { label: 'פרטי ריצה: חימום ושחרור שנשמרו כריצה נפרדת (אפליקציה)', defaultEnabled: false },
  /** Native run detail (d0112): the reps against the pack's target (GET /api/activities/details `repTarget`,
   *  activities.details.rep-target). */
  native_run_reps_target: { label: 'פרטי ריצה: החזרות מול היעד של הדבוקה (אפליקציה)', defaultEnabled: false },
  /** Native inbox (d0112): "finished a run" rows folded into one row per day. Client only. */
  native_inbox_fold_runs: { label: 'התראות: ריצות שהסתיימו מקובצות לפי יום (אפליקציה)', defaultEnabled: false },
  /** Native inbox (d0112): likes folded per post, and bug-report rows folded. Client only. */
  native_inbox_fold_likes: { label: 'התראות: לייקים מקובצים לפי פוסט ודיווחי תקלה מקובצים (אפליקציה)', defaultEnabled: false },
  /** Native inbox (d0112): a shortcut to the notification preferences. Client only. */
  native_inbox_prefs: { label: 'התראות: קיצור דרך להעדפות ההתראות (אפליקציה)', defaultEnabled: false },
  /** Native own profile (d0112): the setup-progress card from GET /api/onboarding (onboarding). Own profile only. */
  native_profile_setup_card: { label: 'פרופיל: כרטיס התקדמות ההגדרה (אפליקציה)', defaultEnabled: false },
  /** Native ניהול › דבוקות ורצים (d0112): run count per pack this activity week, summed from
   *  GET /api/groups/leaderboard groupLeaderboards (groups.leaderboard). */
  native_pack_runs: { label: 'דבוקות ורצים: מספר ריצות לכל דבוקה השבוע (אפליקציה)', defaultEnabled: false },
  /** n0112 App Review 5.1.1(v): Settings → "מחיקת חשבון" deletes the member's own account at once
   *  (POST /api/account/delete — anonymise + sign-out + tokens revoked). Off = 404 there and the app
   *  keeps the request-to-admin flow (POST /api/account/delete-request). MUST be on for App Review. */
  native_account_delete: { label: 'מחיקת חשבון מיידית (אפליקציה)', defaultEnabled: false },
  /** 10.12 native batch (second computer, T28–T42 + T8). All app-only, default off until walked + shot. */
  native_tabbar_round2: { label: 'סרגל לשוניות: מרווחים ופס אטום (אפליקציה)', defaultEnabled: false },
  native_run_detail_v3: { label: 'פירוט ריצה v3 (אפליקציה)', defaultEnabled: false },
  native_pending_email_step: { label: 'הרשמה: מייל ודבוקה לפני ההמתנה (אפליקציה)', defaultEnabled: false },
  native_manual_run: { label: 'רישום אימון ידני (אפליקציה)', defaultEnabled: false },
  native_search_start: { label: 'חיפוש: מסך פתיחה (אפליקציה)', defaultEnabled: false },
  native_inbox_waiting: { label: 'תיבה: מחכה לתשובה שלך (אפליקציה)', defaultEnabled: false },
  native_run_chat_attachments: { label: 'צ׳אט ריצה: כרטיסי אימון, ריצה ותמונה (אפליקציה)', defaultEnabled: false },
  native_run_chat_plan_edit: { label: 'צ׳אט ריצה: עריכת אימון עם הנחיה (אפליקציה)', defaultEnabled: false },
  native_mgmt_watch_changes: { label: 'ניהול: שינויים מאז השליחה לשעון (אפליקציה)', defaultEnabled: false },
  native_mgmt_match_review: { label: 'ניהול: בדיקת התאמת ריצה לאימון (אפליקציה)', defaultEnabled: false },
  native_pack_home: { label: 'דף הדבוקה (אפליקציה)', defaultEnabled: false },
  native_mgmt_clipboards: { label: 'ניהול: לוחות אימון לדבוקות (אפליקציה)', defaultEnabled: false },
  native_rt_strip_hide: { label: 'ריצות משותפות: הסתרה מהפס (אפליקציה)', defaultEnabled: false },
  native_settings_map_prefs: { label: 'הגדרות: צבע מפה לפי קצב (אפליקציה)', defaultEnabled: false },
  // ── T96 (11.12): keys the native app (native-private o-integration-11 + t75–t79 + t92) reads that the server did
  //    not know, so /api/features/me never returned them and the app kept them dark. All app-only, default off.
  /** 03.12 n0312 night designs: reps card, inbox feel prompt, management home, pack board, settings hub. Old body when off. */
  native_design_n0312: { label: 'עיצובי n0312: כרטיס חזרות, בית הניהול, לוח דבוקות והגדרות (אפליקציה)', defaultEnabled: false },
  /** T53: back after 10+ minutes away, renew the token then re-read feed / השבוע / profile / club in place. Client only. */
  native_foreground_refresh: { label: 'רענון המסכים בחזרה לאפליקציה (אפליקציה)', defaultEnabled: false },
  /** T57: one keyboard behaviour in every form (הבא / סיום, focused field above the keyboard). Public: sign-in, join and the pending-email step are signed out. */
  native_keyboard_forms: { label: 'מקלדת בטפסים: הבא / סיום וגלילה לשדה (אפליקציה)', defaultEnabled: false },
  /** T48: what looked empty or broken for the App Review account (help links, pack chip, empty sections, 404 profile). Client only. */
  native_reviewer_polish: { label: 'תיקוני תצוגה לחשבון הבדיקה של App Review (אפליקציה)', defaultEnabled: false },
  /** T61: unread counters on every way into a run chat, failed send kept with "שוב". Stream read state, no server route. */
  native_run_chat_polish: { label: 'צ׳אט ריצה: מונה לא נקראו ושליחה חוזרת (אפליקציה)', defaultEnabled: false },
  /** T59: one route to a run from every entry point; deep links held through sign-in. Client only. */
  native_run_route: { label: 'ניווט לריצה וקישורים עמוקים (אפליקציה)', defaultEnabled: false },
  /** T58: one number everywhere — the week km, the run score and today's planned km formatted the same on every screen. */
  native_same_number: { label: 'אותו מספר בכל המסכים: ק״מ שבועי, ציון ותכנון היום (אפליקציה)', defaultEnabled: false },
  /** T63: tap the score in run detail → what counted, what did not, the tolerance. Wording only. */
  native_score_explain: { label: 'פירוט ריצה: הסבר הציון (אפליקציה)', defaultEnabled: false },
  /** T60: under today's workout, whether it reached the watch + retry (GET / POST /api/my-watch). */
  native_watch_sent_status: { label: 'היום: נשלח לשעון או לא, ולנסות שוב (אפליקציה)', defaultEnabled: false },
  /** d0112: workout sharing — the app's WorkoutShareStore loads and sends only while on (routes: PR #463). */
  native_workout_share: { label: 'שיתוף אימון עם חברי המועדון (אפליקציה)', defaultEnabled: false },
  /** Item 157: the app's page of the trainees by academy level, "no level" included, and moving or taking somebody out of a level from there and
   *  from the trainee's page, with an undo. It writes where the setup form does (PUT /api/academy/trainee-setup: the trainee's own coaches and
   *  the managers; nobody is notified). GET /api/academy/members then also names a stored level that is no longer active. Off = none of it. */
  academy_level_people: { label: 'אקדמיה: המתאמנים לפי רמה, והעברה בין רמות (אפליקציה)', defaultEnabled: false },
  /** r18 academy: one band for every selected trainee (POST /api/academy/members/bulk {action:'band'}, manager only). */
  native_academy_bulk_band: { label: 'אקדמיה: שיוך רמה לכמה מתאמנים יחד (אפליקציה)', defaultEnabled: false },
  /** r18 academy: "איך הרגשת?" on the trainee's own workout sheet, saved to POST /api/workout-feedback. */
  native_academy_feel: { label: 'אקדמיה: איך הרגשת? באימון של המתאמן (אפליקציה)', defaultEnabled: false },
  /** r18 academy: the pack-capacity stepper in academy settings (settings.packCapacity). */
  native_academy_pack_capacity: { label: 'אקדמיה: קיבולת רמה בהגדרות (אפליקציה)', defaultEnabled: false },
  /** r18 academy: undo moving a club member in, the day of the move only ({action:'undoMove'}). */
  native_academy_undo_move: { label: 'אקדמיה: ביטול העברה של חבר מועדון (אפליקציה)', defaultEnabled: false },
  /** r18 academy: the conversation about one workout (threads/messages?workoutDate); sending also needs academy_chat_send. */
  native_academy_workout_talk: { label: 'אקדמיה: השיחה על האימון (אפליקציה)', defaultEnabled: false },
  /** R20 academy 1.1: ניהול האקדמיה › "דוח שבועי" — GET /api/academy/weekly-report/preview (dry run, scope from the JWT). */
  native_academy_weekly_report: { label: 'אקדמיה: הדוח השבועי באפליקציה (תצוגה בלבד)', defaultEnabled: false },
  /** T92: survey management as its own ניהול row (before: only inside תוכן). Admin-only (native_mgmt_*). */
  native_mgmt_surveys: { label: 'ניהול: סקרים (אפליקציה)', defaultEnabled: false },
  /** T75: the RSVP answers in the colour hybrid, one component for week, day, calendar and inbox. No request changes. */
  native_rsvp_ink: { label: 'מגיעים לאימון: כפתורי התשובה בעיצוב החדש (אפליקציה)', defaultEnabled: false },
  /** T76: the personal-records screen and secondary settings forms in the design language. Client only. */
  native_settings_design: { label: 'הגדרות ושיאים אישיים בשפת העיצוב (אפליקציה)', defaultEnabled: false },
  /** T77: run detail status colours — on target green, off target alertStrong. Run detail only. */
  native_run_status_tone: { label: 'פירוט ריצה: צבעי עמידה ביעד (אפליקציה)', defaultEnabled: false },
  /** T78: bidi-safe Latin names in inbox rows; a day's teammates' runs fold into one row. Client only. */
  native_inbox_runs_today: { label: 'תיבה: ריצות החברים היום בשורה אחת (אפליקציה)', defaultEnabled: false },
  /** T79: a run done on another day matches the workout of its TYPE (client side, no new request). */
  native_week_type_match: { label: 'השבוע: התאמת ריצה לאימון לפי סוג (אפליקציה)', defaultEnabled: false },
  /** T93/T108: the native staged-rollout screen that lists every flag from the GET /api/features/me catalog. */
  native_flag_catalog: { label: 'ניהול: קטלוג הדגלים להפעלה מדורגת (אפליקציה)', defaultEnabled: false },
  /** T122: every workout saved into weekly_plans is kept in `workout_library` (migration 406), and the staff read it
   *  through GET /api/workouts/library (type / distance / pack filters). Club scope. Off = nothing written, the route 404s. */
  workout_library: { label: 'ספריית אימונים', defaultEnabled: false },
  /** 25.12 row 44: "שמירה לספר" in the planner's workout editor, POST /api/workouts/library (lib/workouts/library-save.ts). On for the
   *  club or for the person, and only together with `workout_library`. Off = the route 404s and the app shows no button. */
  workout_library_save: { label: 'ספריית אימונים: שמירת אימון לספר מתוך המתכנן', defaultEnabled: false },
  /** Item 144: the club shelf of the one workout book also has every workout of the published club weeks of the last year, read on request
   *  (GET /api/workouts/library?history=1, lib/workouts/library-history.ts), a copy may keep its pack, and a workout that was saved by hand can be
   *  updated (PATCH). Club or person, together with `workout_library`; saving also needs `workout_library_save`. Off = the route as before. */
  workout_book_history: { label: 'ספר האימונים: כל האימונים מהתוכניות שפורסמו, ועדכון אימון שנשמר ביד', defaultEnabled: false },
  /** Item 159: a workout that a person saves to the book needs a name, and the same steps and paces are not saved again under another
   *  name unless the person says so (lib/workouts/book-duplicates.ts). POST and PATCH of /api/workouts/library and /api/academy/library, and
   *  POST of /api/academy/library/import and /api/academy/workouts. Club or person. Only for people whose app knows the new answers
   *  (docs/native-contracts/workouts-library.md): apps 47 and 28 do not. */
  workout_book_no_duplicates: { label: 'ספר האימונים: אותו אימון לא נשמר פעמיים בשמות שונים', defaultEnabled: false },
  /** The club shelf of the book in order, for reading alone: each workout named and sorted by its main part, and once, not once for every day's
   *  name (lib/workouts/book-tidy.ts). GET /api/workouts/library?history=1, with `workout_book_history`. Club or person. Nothing is written. */
  workout_book_tidy: { label: 'ספר האימונים: שם וסוג לפי האימון עצמו, וכל אימון פעם אחת', defaultEnabled: false },
  /** Item 144: a club workout in a pack's paces is shown in one trainee's own paces before a coach adds it from the book to that trainee's week
   *  (POST /api/academy/day-plan/club-fit, lib/academy/club-fit.ts). Nothing is saved by it. Asked for the coach. Off = the route 404s. */
  book_club_to_trainee: { label: 'ספר האימונים: אימון של המועדון נכנס לשבוע של מתאמן אחד בקצבים שלו', defaultEnabled: false },
  /** Item 160: who may manage the club's packs is one named right, `packs.manage` (lib/groups/pack-manage-right.ts): an admin and a club coach as
   *  before; the academy's staff over academy people only. Asked by /api/groups, PUT and POST /api/athletes and athletes/update-group. It also opens
   *  a pack's goal line and GET /api/admin/pack-people. Club scope only. Off = those routes ask for any staff, as before. */
  pack_manage_right: { label: 'מי מנהל את הדבוקות של המועדון: הרשאה אחת בשם', defaultEnabled: false },
  /** Items 160 and 168: an academy manager also moves club people from one of packs 1-3 to another. By itself, with or without `pack_manage_right`;
   *  the goal line of those packs only together with it. On by default (the owner's answer, item 168); an off row closes it, for the club or for
   *  one person, and so does a switch that cannot be read (managesClubPacks). */
  academy_manages_club_packs: { label: 'מי מנהל את הדבוקות של המועדון: גם מנהל האקדמיה, בדבוקות 1-3', defaultEnabled: true },
  /** Item 160: packs 1-3 and the academy's levels in one answer, with a goal line for the staff (api/admin/packs-both and under it), and a move
   *  between packs without a message (`tellRunner: false` on api/admin/pack-move). It gives nobody a right: who manages a pack is
   *  `packs.manage`, who runs the levels is the academy manager. Off = the routes 404. */
  packs_both: { label: 'הדבוקות והרמות במקום אחד: הרשימה, המטרה לצוות והעברה בלי הודעה', defaultEnabled: false },
  /** The academy's own packs: a coach or whoever runs the academy opens one, names it and puts people in it (api/academy/packs, and `may.open` in
   *  api/admin/packs-both, where the app shows it). A pack is a level beside the six (lib/academy/open-packs.ts), never one of the club's packs, so
   *  nobody is sent the club's week by it. Off = the routes 404; a pack that was opened stays as it is. */
  academy_open_packs: { label: 'אקדמיה: מאמנים ומנהלים פותחים דבוקות ומוסיפים אליהן מתאמנים', defaultEnabled: false },
  /** Item 160, in the app: the page "הדבוקות והרמות" in management. It shows only what `packs_both` answers. */
  native_packs_both: { label: 'ניהול: הדבוקות והרמות במסך אחד (אפליקציה)', defaultEnabled: false },
  /** Item 160: whoever runs the academy also sees the names of the club's injured runners on that page: names alone, and only of those surely 21.
   *  A decision of its own. Off = that row is not in the answer. */
  academy_sees_club_injured: { label: 'הדבוקות והרמות: ניהול האקדמיה רואה את שמות הפצועים של המועדון', defaultEnabled: false },
  /** GET /api/packs/:id/pace-view (lib/packs/pace-view.ts): members of a pack see each other by name with how far each was from the workout's target
   *  pace. One answer for the whole club: only the club's row counts. Off = 404 and no change anywhere. */
  pack_pace_view: { label: 'הדבוקה באימון: שמות וסטייה מקצב היעד, לחברי הדבוקה', defaultEnabled: false },
  /** Roi 12.12 item 10: GET/POST /api/coach/packs/overview — every pack's week with the club pace notation, and a
   *  library workout (T122) pushed to one pack through POST /api/garmin/push-workouts. Club scope; off = 404. */
  coach_packs_overview: { label: 'ממשק מאמן: דבוקות ודחיפה מהספרייה', defaultEnabled: false },
  /** P-45: a library workout sent to a pack leaves a delivery record on Garmin too, and the same workout sent again to the
   *  same day replaces its first copy (lib/garmin/push-week.ts). It takes something off a watch, so the owner turns it on.
   *  Club scope only; unreadable = off. Off = no record, and a second send goes beside the first, as before. */
  pack_send_record: { label: 'אימון מהספרייה לדבוקה: שליחה חוזרת מחליפה את הקודמת בגרמין', defaultEnabled: false },
  /** T120: "לא טופל" — ask-coach messages nobody answered: GET /api/academy/threads/unhandled (staff) and a reminder to
   *  the trainee's pack leader after ASK_COACH_LEADER_REMINDER_HOURS (cron/tick). Club scope only. lib/academy/ask-coach-unhandled.ts. */
  ask_coach_unhandled: { label: 'שאלות למאמן שלא טופלו + תזכורת למאמן, ואחרי יום למובילי הדבוקה', defaultEnabled: false },
  /** Row 99 (owner, 25.12): a coach closes one question of "לא טופל" without writing an answer (POST
   *  /api/academy/threads/unhandled/close). Nothing is sent; the trainee's next message is in the list again. Needs
   *  `ask_coach_unhandled`. Club scope; off = 404, and what was closed is in the list again. */
  ask_coach_close: { label: 'שאלות למאמן: סגירת שאלה בלי לכתוב תשובה', defaultEnabled: false },
  /** Gap 7 (night review 22.12): GET /api/surveys/:id/by-pack — a poll's results per pack, counts only, packs under 4
   *  members folded into one bucket. Staff only (requireStaff). Club scope; off = 404. lib/survey-by-pack.ts. */
  survey_by_pack: { label: 'סקרים: תוצאות לפי דבוקה (צוות)', defaultEnabled: false },
  /** T123 (Roi 12.12 #8): GET /api/packs/:id/leader-status — the pack's week, who did each day, who waits for the coach. Leader of that pack + staff. */
  pack_leader_status: { label: 'מוביל דבוקה: מי עשה את האימון ומי מחכה לתשובה', defaultEnabled: false },
  /** 159 (owner, 25.12): the pain answer of a run is read by the leader of the runner's own pack (packs 1-3, GET /api/packs/:id/pain-answers)
   *  and by the coach paired with an academy or U21 trainee (lib/feedback/pain-answer-readers.ts). Resolved for the READER; only an admin
   *  opens it. Health data: off until Patrick says. Off = nobody new, and the pushes as before. */
  pain_answers_to_leaders: { label: 'תשובת הכאב אחרי ריצה: למוביל הדבוקה ולמאמן של המתאמן', defaultEnabled: false },
  /** Roi 12.12 item 17 (native r-sub3-page): GET /api/pack-page?slug= — one pack's page (name, coach, this plan week,
   *  members + best time from the club records). Any member; resolved per caller. Off = 404 feature_off. */
  native_pack_page: { label: 'עמוד דבוקה (Sub 3): שם, מאמן, השבוע וחברים עם שיא', defaultEnabled: false },
  /** Roi 12.12 item 4: GET /api/pro/week (members) + PUT /api/admin/pro/week (staff) — the native "מקצועי" tab's focus /
   *  strength / nutrition for the plan week (migration 410). Per athlete; off = 404 and the tab stays השבוע. */
  native_pro_tab: { label: 'טאב מקצועי: דגשים, כוח ותזונה לשבוע', defaultEnabled: false },
  /** Roi 12.12 item 18: GET /api/sponsors?placement=home|event — the sponsor card on the club home and an event page
   *  (table `sponsors`, migration 412). Member; per athlete, club scope for staff without a row. Off = 404. */
  native_sponsors: { label: 'חסויות: כרטיס נותני חסות בבית המועדון ובעמוד אירוע', defaultEnabled: false },
  /** Question 35: before a workout goes to a watch, its day in the plan now is compared with it and a difference is written
   *  down (`client_events`, kind 'watch_plan_diff'; codes and numbers, no person). The send is not touched. Whole club or
   *  nothing: a row for one athlete does nothing. lib/watch/plan-diff.ts. */
  watch_plan_diff_log: { label: 'שליחה לשעון: רישום כשהאימון שונה מהתוכנית', defaultEnabled: false },
  /** Set 12.12 B5: season change — GET/POST /api/season/next(/answer) (members: "continuing in your pack?" + the season
   *  that ends in numbers) and GET/PUT /api/admin/season/next + POST …/open (staff). Migration 413. Per athlete; off = 404. */
  native_season_change: { label: 'מעבר עונה: אישור דבוקה ופתיחת עונה', defaultEnabled: false },
  /** Set 13.12 (native r-academy-online): the online academy — GET /api/academy/online/me (the member's own
   *  track, coach, season Zoom, academy content/events, goals) and /api/academy/online/goals (coaches set, the
   *  member ticks). Per caller; off = 404 on every online route. Migration 411. lib/academy/online.ts. */
  native_academy_online: { label: 'האקדמיה ONLINE: תוכן, זום ויעדים אישיים (אפליקציה)', defaultEnabled: false },
  /** Item 165: the academy manager chooses each trainee's track (PUT /api/academy/online/track), and the members list says
   *  who has none yet. The online home stays behind native_academy_online; the trainee can read their own track under their
   *  name (auth/me `academyTrack`, app switch native_own_track). Off = the choice is hidden; with native_academy_online on, its
   *  pane still reads and moves. */
  academy_track_choice: { label: 'אקדמיה: בחירת מסלול לכל מתאמן, TEAMS או ONLINE (מנהל האקדמיה)', defaultEnabled: true },
  /** The academy's track by one rule: what the staff chose, else the form's answer, else not known (lib/academy/track-rule.ts).
   *  For the name on one's own profile, the words of "the plan is ready", the question after a run and the staff's summary; and on
   *  the website, the track beside "סוג הליווי" and the manager's list of tracks and packs that don't match. Whole club. Writes
   *  nothing, and nobody new gets a message. Off = an unmarked trainee is in the packs, as before. */
  academy_track_from_form: { label: 'אקדמיה: מסלול לפי הטופס, כשהצוות עוד לא בחר', defaultEnabled: false },
  /** Trainees the staff marked online, apart from the club's sessions (lib/academy/online-apart.ts): the staff's attendance lists say
   *  `online` beside them, so a screen can put them under a heading of their own. They stay in the lists and can be marked. They are
   *  not asked about the club's practice and do not get what staff send to a pack; pack, plan and chats are unchanged. Whole
   *  club. Every coach who reads those lists then sees who is online. Off = as before. */
  academy_online_apart: { label: 'אקדמיה: מתאמני ONLINE בנפרד מהאימונים של המועדון', defaultEnabled: false },
  /** The academy's managers can send a message or a survey to one track (lib/academy/track-audience.ts). Only whom staff put in it;
   *  the sender sees how many are in neither. Whole club. Off = to the whole academy alone, as before.
   *  Turn on only when this version is live everywhere. Before ANY return to an older server: cancel the waiting track messages and
   *  close the track surveys, it reads an audience it doesn't know as the whole club. */
  academy_track_audience: { label: 'אקדמיה: הודעה או סקר למסלול אחד', defaultEnabled: false },
  /** An academy coach is away for some days and another academy coach covers, set by an admin or an academy manager (lib/academy/coach-cover.ts,
   *  /api/academy/coach-cover). In those days whoever covers also gets the alerts and the unanswered questions of those trainees, pain
   *  included, and reads and writes in their conversations: things an academy coach has only of their own trainees. Both tracks, never
   *  under 21. It ends by the date. Whole club; admin-only. Off = nobody hears or sees anything more, whatever was saved. */
  coach_cover: { label: 'אקדמיה: מאמן מחליף לימים שבהם המאמן לא נמצא (לכל המועדון)', defaultEnabled: false },
  /** App: a trainee's track is marked in the academy's lists and on the inquiries card. Per caller; on for a coach, the members list
   *  also says the track of their own trainees (lib/academy/online-server.ts tracksFor), under 21 never. Off = as before. */
  native_academy_track_marks: { label: 'אקדמיה: סימון המסלול ברשימות (אפליקציה)', defaultEnabled: false },
  /** The staff's list of trainees (GET /api/academy/members): somebody with no club group and no week of their own is not counted by the
   *  club's workouts, and gets the reason `no_plan`, as on the week board. So the website and the app versions already on phones say it.
   *  The graded week (GET /api/academy/adherence) has no planned workouts for them, and all their runs in `unmatched`.
   *  Whole club. Nothing is sent, and the reports grade as before. Off = as before. */
  academy_no_plan_said: { label: 'אקדמיה: "אין תוכנית" ברשימת המתאמנים ובשבוע שלהם באתר, למי שאין לו דבוקה ולא שבוע משלו', defaultEnabled: false },
  /** App (post-launch/no-plan-said): the same people on the pages of a group, a trainee and the week of everybody, with one button to the
   *  week editor. Goes on after `academy_no_plan_said`. Off = as before. */
  native_no_plan_said: { label: 'אקדמיה: "אין תוכנית" וכפתור לכתיבת השבוע למי שאין לו דבוקה ולא שבוע משלו (אפליקציה)', defaultEnabled: false },
  /** App: the message composer offers Teams and Online to the academy's managers, with the numbers. Per caller. Works only while
   *  `academy_track_audience` is on too (without it the route is a 404 and nothing is offered). Off = as before. */
  native_academy_track_audience: { label: 'אקדמיה: הודעה למסלול אחד (אפליקציה)', defaultEnabled: false },
  native_academy_form_track: { label: 'טופס האקדמיה לפי מסלול: מי שבחר ONLINE לא נשאל על רמה, וגם מי שכבר מתאמן נשאל על המסלול (אפליקציה; גם לפני כניסה)', defaultEnabled: false },
  /** Native academy hub screen. */
  native_academy_hub: { label: 'מרכז האקדמיה (אפליקציה)', defaultEnabled: false },
  /** Roi 12.12 item 12 (option a, native r-ai-suggest): "הצעה לשבוע הבא" — GET/PUT /api/coach/week-suggestion and
   *  POST …/:id/approve. Staff only; a deterministic draft (no LLM) in its own table (migration 409) that runners
   *  never read; approve copies it into weekly_plans as a draft week. Off = 404. lib/coach/week-suggestion.ts. */
  ai_week_suggest: { label: 'הצעה לשבוע הבא לדבוקה (מאמן)', defaultEnabled: false },
  /** Native (second computer, build 41): records card shows a partial list while the rest loads. */
  native_club_records_partial: { label: 'שיאים: מציג חלק בזמן טעינה', defaultEnabled: false },
  /** Native (build 41): week rings read from the athlete's own feed. */
  native_week_rings_own_feed: { label: 'טבעות השבוע מהפיד שלי', defaultEnabled: false },
  /** Native (with #459): quiet management home — fewer nudges for staff. */
  native_mgmt_quiet: { label: 'ניהול: מסך בית שקט', defaultEnabled: false },
  /** Native (build 41): join requests show applicants still in progress. */
  native_joiners_in_progress: { label: 'בקשות הצטרפות: גם מי שבתהליך', defaultEnabled: false },
  /** 13.12 (native r-club-day-bars): the club tab's stacked per-pack day bars + the Monday "new week" line, drawn
   *  from `groupDayKm` / `lastWeek` on GET /api/groups/leaderboard (#562, additive, no gate). Client-only switch: the
   *  server never reads it; off = the board as before. docs/native-contracts/club-board-days.md. */
  native_club_day_bars: { label: 'מועדון: עמודות ק״מ יומיות לדבוקות וקו "שבוע חדש" (אפליקציה)', defaultEnabled: false },
  /** T121: a staff message to one pack (דבוקה) is written as a pack-only feed post (payload.audienceGroupId); members of
   *  other packs never get it from any feed read (lib/feed/audience.ts). Club scope. Off = the post lands club-wide, as before. */
  pack_feed_audience: { label: 'הודעה לדבוקה: רק הדבוקה רואה בפיד', defaultEnabled: false },
  /** T119: a trainee's ask-coach message also reaches the leader of THEIR pack (a nudge, no text); staff side via
   *  notification_routing kind `ask_coach` (null = today's coaches + managers). Resolved per trainee. lib/academy/ask-coach.ts. */
  ask_coach_leader_routing: { label: 'שאלה למאמן: גם למובילי הדבוקה', defaultEnabled: false },
  /** Owner 12.12: ניהול › "הפיצ'רים שלי" — every flag with two switches, for me / for everyone. Owner only
   *  (GET /api/features/owner + mayToggle club/self = super user). Default off; enable for his athlete id. */
  native_owner_flags: { label: 'ניהול: הפיצ׳רים שלי — הדלקה אצלי או לכולם (בעלים בלבד)', defaultEnabled: false },
  /** Roi 12.12 item 13: the sign-up questionnaire ends with an assignment (pack / frontal academy / online academy),
   *  answered as `assignment` by POST /api/public/signup/status (lib/join/assignment.ts). Club scope; off = no field. */
  signup_assignment: { label: 'שאלון הרשמה: שיוך לדבוקה או לאקדמיה', defaultEnabled: false },
  /** Roi 12.12 item 12: POST/GET /api/content/items — an event, a Zoom link or a content item for the club, the
   *  academy or one pack (migration 407). Staff + academy manager. Club scope; off = 404. */
  content_items: { label: 'כלי תוכן: אירוע, זום ופריט תוכן', defaultEnabled: false },
  /** T124 (Roi 12.12 #5): GET /api/feed/my-week — "השבוע שלי" at the top of the feed: own pack's week, coach's note, next 2 events. */
  feed_my_week: { label: 'פיד: "השבוע שלי" בראש הפיד (אפליקציה)', defaultEnabled: false },
  /** d0112: a share (and its answer) notifies through lib/notifications/send.ts — kind workout_share /
   *  workout_share_response, category `sharing`. Off = shares are stored but nobody is pushed or gets an inbox row. */
  notif_workout_share: { label: 'התראה על שיתוף אימון', defaultEnabled: false },
  /** Owner 13.12 F2: מצטרפים — everyone the joiners count at the top counts can be opened and reminded.
   *  GET /api/admin/joiners/in-progress (the people behind each step, with their stage; adults and youth in
   *  separate lists) + POST /api/admin/joiners/remind (the stage's existing reminder, once per person per Israel
   *  day). Approvers / super user only; per caller; off = 404 on both, and /dashboard/onboarding-funnel as before.
   *  lib/onboarding/in-progress.ts, docs/native-contracts/joiners-in-progress.md. */
  joiners_in_progress: { label: 'מצטרפים: רשימת "בדרך" ותזכורת לכל מי שנספר למעלה', defaultEnabled: false },
  /** SC-4 (15.12 gaps): a runner gets their OWN official race result (kind race_official_result_self, category `events`
   *  — there is no `races` category) once, when the chip time is first recorded (cron job or staff paste,
   *  lib/race-live/official-results-server.ts recordOfficialResult). Only that runner; the staff push is unchanged.
   *  Club scope; off = only the staff are notified, as before. */
  notif_official_result_self: { label: 'מרוץ: הרץ מקבל התראה על התוצאה הרשמית שלו', defaultEnabled: false },

  /** SC-3 (15.12 gaps): a club / group / academy broadcast through lib/notifications/send.ts (cheer, club story, perk,
   *  photos import) also writes one inbox row per member its push was addressed to, same kind (so the same category)
   *  as the push. Who receives it does not change. Club scope; off = push-only, as before. */
  notif_broadcast_inbox: { label: 'התראות: הודעות מועדון נשמרות גם בתיבת ההתראות', defaultEnabled: false },
  /** A pain alert that a failed request left open (lib/feedback/pain-alert-ledger.ts) is finished by the 5-minute tick:
   *  same people, same words, once, only from the last 24 hours (lib/feedback/pain-alert-job.ts). Club scope; off = only the
   *  runner's next save of that run finishes it, as before.
   *  KEEP THIS KEY, also when the job is always on: the iOS app reads that api/features/me names it (true or false) as the
   *  sign of the server where "copy last week" gives the club's week only to who trains by it (copyLastWeek in
   *  lib/plan-builder/server.ts, same release; app: FeatureDefaults.clubRuleMark). Without the key the app goes back to
   *  the old words, which are wrong here. Pinned in __tests__/peopleTestAccounts.test.ts. */
  notif_pain_alert_job: { label: 'התראת כאב שלא יצאה נשלחת לצוות מעצמה', defaultEnabled: false },
  /** Item 147: "I did not run today" from the app's Today screen (/api/day-report): the runner's own day, no reason, nobody is notified. Staff read
   *  it among the answers of the runners they already read. Per runner; off = 404, and nothing is written. */
  day_report: { label: 'היום: דיווח ״לא רצתי היום״ בלי סיבה, בלי התראה לאף אחד', defaultEnabled: false },
  /** The "very hard run" and "please answer" alerts are kept like the pain alert (lib/feedback/hard-ask-alert.ts): one that a
   *  failed request left open is finished by the runner's next save or by the 5-minute tick, once, to the same people. Club
   *  scope; off = sent as before, and lost when the server fails after the save. */
  notif_hard_ask_alert_retry: { label: 'התראות "קשה מאוד" ו"בקשת משוב" שלא יצאו נשלחות לצוות מעצמן', defaultEnabled: false },
  /** S21: the coach's alert about a pain in an answer counts as "management" too (only muting both it and "messages from
   *  my coach" stops it), waits for the end of the receiver's quiet hours instead of being dropped, and who is on both of the alert's lists
   *  hears once (lib/feedback/pain-alert-management.ts). Nobody new hears. Club scope; off = sent as before. */
  pain_alert_management: { label: 'התראת כאב למאמן: נחשבת ניהול המועדון, מחכה לבוקר ומגיעה פעם אחת', defaultEnabled: false },
  /** What a locked phone shows for a pain, an injury, a pulse, a sleep, a debt or a sum: what kind of message it is, and where
   *  the rest is. The inbox row keeps the full text, and the same people get both (lib/notifications/neutral-push.ts). Club
   *  scope; off = the same full text on both, as before. */
  push_neutral_text: { label: 'התראות: על מסך נעול בלי כאב, פציעה, דופק, שינה או סכומים. הפרטים במסך ההתראות', defaultEnabled: false },
  /** SC-2 (15.12 gaps): quiet hours HOLD a member's own plan_ready and training_before pushes until their window ends
   *  (the pain-report mechanism: a `quiet_deferred` row, re-sent by cron/notifications under the push's own category)
   *  instead of dropping them. The inbox row is written at send time as before. Club scope; off = dropped, as before. */
  notif_quiet_hold: { label: 'שעות שקט: תוכנית ותזכורת אימון נשלחות בסוף החלון במקום להיעלם', defaultEnabled: false },
  /** SC-1 (15.12 gaps): a new comment also notifies everyone who commented on that post before (not only its author) —
   *  once each, never the commenter, not someone this comment tags (they get the mention), not someone who blocked the
   *  commenter, not someone who can no longer see a pack post. Kind `comment`, category `teammates` (mute + quiet
   *  hours, like every comment push). Resolved for the commenter; off = only the author is notified, as before. */
  notif_thread_replies: { label: 'התראות: תגובה בשרשור מגיעה לכל מי שהגיב בו', defaultEnabled: false },
  /** Owner 13.12 F3: "mark all as read" syncs across devices — per member, per inbox (`you` / `club`) last-seen on
   *  the server (migration 417). GET /api/notifications/read-state + POST /api/notifications/mark-all-read, and
   *  GET /api/notifications/inbox applies the marks (+ `unreadByInbox`). Per athlete; off = 404 on the two routes,
   *  the inbox exactly as before. lib/notifications/read-sync.ts, docs/native-contracts/notifications-read-sync.md. */
  notif_read_sync: { label: 'התראות: "סימון הכל כנקרא" מסונכרן בין מכשירים', defaultEnabled: false },
  /** Owner 13.12 (F1): the pace band (how far from the target pace still counts as on target) becomes a setting —
   *  trainee > pack > club > default 2 s/km (lib/pace-band, migration 416), and GET/PUT /api/pace-band*. Club scope.
   *  Off = every scorer grades with academy_settings' paceSec (±10) exactly as before, and the routes answer 404. */
  pace_band_setting: { label: 'טווח קצב כהגדרה: מתאמן > דבוקה > מועדון (ברירת מחדל ±2)', defaultEnabled: false },
  /** 19.12 (owner: approved screens ship ON): the profile v5 screens in the app (design/screens-19-12/5-profile).
   *  Client-only switch; its server-backed blocks hide until their route answers. Migration 456 seeds the club row ON. */
  profile_v5: { label: 'פרופיל v5: חמש לשוניות (אפליקציה)', defaultEnabled: false },
  /** Profile v5, a member's own place in their own pack: GET /api/athletes/:id/pack-rank (nobody named).
   *  Club scope only, for the owner to turn on. Off, or unreadable = 404 and the app hides the tab. lib/profile/pack-standing-server.ts. */
  pack_standing: { label: 'פרופיל v5: המקום שלי בדבוקה (שרת)', defaultEnabled: false },
  /** Q-222 part 3 (19.12 decision: ON for everyone): an error card's report carries a masked screenshot of the card.
   *  Client-only switch; off = the report goes without it. Migration 456 seeds the club row ON. */
  native_error_card_screenshot: { label: 'דיווח תקלה: צילום מסך מוסתר של כרטיס השגיאה (אפליקציה)', defaultEnabled: false },
  /** Native (Messages): tapping a club update or pinned post opens it (native). Client-only switch: the server
   *  never reads it; off = the row is not tappable, as before. */
  native_msg_open_post: { label: 'הודעות: הקשה על עדכון מועדון או פוסט נעוץ פותחת אותו (אפליקציה)', defaultEnabled: false },
  /** Native: how many hours until an ask-coach message counts as "לא טופל" on the app's staff screens (native).
   *  Client-only switch: the server never reads it; off = the app keeps its built-in threshold, as before. */
  native_unhandled_hours: { label: 'שעות עד "לא טופל" (אפליקציה)', defaultEnabled: false },
  /** T94b: the weekly summary card on השבוע, its editor + share image, the staff club default, and the
   *  per-runner push on the runner's own week range (GET /api/week-summary, /api/week-summary/settings,
   *  /api/admin/week-summary-default, cron/tick). Off = 404 on those routes and no push. */
  native_week_summary: { label: 'השבוע: סיכום שבועי, עריכה ושיתוף (אפליקציה)', defaultEnabled: false },
  // ── rel-46 (21.12): native keys from native-private c2/46-offline-pass, c2/46-staff-data-plan-exec and
  //    c2/46-screens-8-12-core that had no row here (FeatureKeyParityTests.pendingServer). Client-only switches: no
  //    route reads them; each screen uses routes that already exist with their own access rules. Off = as today.
  /** 46 item 23: the feed, השבוע and the profile reload by themselves when the network comes back, and a refresh that
   *  fails with an HTTP error keeps the saved content under the banner. Off = as before. */
  native_offline_reconnect: { label: 'בלי רשת: רענון אוטומטי כשהרשת חוזרת (אפליקציה)', defaultEnabled: false },
  /** rel-46, staff only: the race-day staff status (GET /api/race-live/{id}/preflight + /status). The event still needs
   *  `race_live` on to have data. Off = no screen. */
  native_race_day_staff: { label: 'יום מרוץ: מצב הצוות (אפליקציה)', defaultEnabled: false },
  /** rel-46, admin only: the three club stories, their states and "pause all" (GET/PUT /api/admin/stories, which keeps
   *  its own admin check). Off = no screen. */
  native_stories_admin: { label: 'סיפורים: ניהול (אפליקציה)', defaultEnabled: false },
  /** rel-46, admin only: the server's top error groups of the last 7 days (GET /api/admin/errors?days=7, its own admin
   *  check). Off = no screen. */
  native_server_errors: { label: 'שגיאות השרת (אפליקציה)', defaultEnabled: false },
  /** rel-46: השבוע's run scores come from GET /api/plan-execution?ids= (the web's execution context); a run the server
   *  does not name, and any failed read, keeps the on-device value. Off = no request, השבוע as before. */
  native_plan_execution_server: { label: 'ביצוע מול תוכנית מהשרת (אפליקציה)', defaultEnabled: false },
  /** Screen 8 · הצטרפות (not approved yet): the staff sign-ups pipeline over the existing approve routes. Off = as before. */
  native_signups_pipeline: { label: 'הצטרפות: מסלול ההרשמות לצוות (אפליקציה)', defaultEnabled: false },
  /** Screen 10 (not approved yet): teammate profile v2 — only what the server already sends a member. Off = as before. */
  native_teammate_profile_v2: { label: 'פרופיל חבר v2 (אפליקציה)', defaultEnabled: false },
  /** Screen 11 (not approved yet): social notifications built from the existing inbox items, no second read. Off = as before. */
  native_social_notifications: { label: 'התראות חברתיות (אפליקציה)', defaultEnabled: false },
  /** T-17 (owner 14.12, N-6): the WCAG 2.1 contrast check on the staff colour pickers — today the pack-share card's
   *  background and line colours (quality session › "להחיל על N הדבוקות", components/share/PackShareFlow). Ratio
   *  against the text the colour carries and the colour it sits on, AA pass / fail (4.5:1 text, 3:1 large text + UI);
   *  a fail is warned about, saving is never held (owner 15.12; the `_warn_only` flag is removed). Web only,
   *  client-only switch. Off = no check, the pickers as before. */
  staff_color_contrast: { label: 'צוות: בדיקת ניגודיות (WCAG) בבחירת צבע', defaultEnabled: false },
  /** T-16 (owner 14.12, N-6): a live iPhone-frame preview beside the staff editors — לפרסם › הודעה / ברכה / סקר and
   *  הודעות מתוזמנות (message + poll) — drawn with the feed's own card. Web only, client-only switch: the server never
   *  reads it. Off = the editors exactly as before (the publish page keeps its "איך זה ייראה" strip). */
  editor_phone_preview: { label: 'עורכי הודעות: תצוגת טלפון חיה (צוות, אתר)', defaultEnabled: false },
  /** Personal AI coach chat (/dashboard/coach-chat, GET/POST/DELETE /api/ai-coach, migration 423): a member asks an AI
   *  coach about their OWN runs only. The owner and AI_COACH_TESTER_IDS always have it, AI_COACH_FOR_EVERYONE=true opens
   *  it to all; this flag adds people on top, per caller (athlete > squad > … > club). Nobody else → 404. Never for youth
   *  (403 `youth_no_ai` whatever this says), never in view-as. Guardrails: lib/ai-coach (docs/ai-coach-chat.md). */
  ai_personal_chat: { label: 'מאמן AI אישי (צ׳אט פרטי על האימונים שלי)', defaultEnabled: false },
  // ── 46 item 19 (19.12): native keys the app already reads that had no row here (FeatureKeyParityTests.pendingServer
  //    on native-private c2/46-prep). All client-only switches: no route reads them, nothing changes until someone turns
  //    one on. Keys already carried by an open server PR (profile_v5, ai_summaries_*, native_multi_role, …) are left to it.
  /** Q-208/Q-220: one plan-km number for the week on השבוע and the profile hero ("16" / "16–18"), from the weekly
   *  route's `weekTarget` and /stats `week=plan` + `planKmMax` (server #1238, merged). Off = every number as before. */
  week_km_unified: { label: 'השבוע ופרופיל: מספר ק״מ מתוכנן אחד לשבוע (אפליקציה)', defaultEnabled: false },
  /** Q-214: the מקצועי › השבוע hero card — km and runs rings, 7-day strip, pack rank row (design/screens-19-12/1-miktzoi).
   *  Reads only what השבוע already reads. Off = השבוע exactly as before. */
  week_hero_v2: { label: 'השבוע: כרטיס טבעות, רצועת ימים ודירוג דבוקה (אפליקציה)', defaultEnabled: false },
  /** Club v2 at the top of the מועדון tab: ביצוע · בריאות · אנשים from GET /api/club/summary (#1121, merged; names stay
   *  staff-only by that route's own rule). Off = the מועדון tab exactly as before. */
  club_v2: { label: 'מועדון v2: ביצוע · בריאות · אנשים (אפליקציה)', defaultEnabled: false },
  /** 46 task 6: the three dark-mode proof screens (בדיקת נתונים, דיווח על תקלה / שאלה למאמן, מה חדש) follow the device's
   *  light / dark setting; the rest of the app stays light. Off = light only, as today. */
  dark_mode_v1: { label: 'מצב כהה: שלושה מסכי ניסיון (אפליקציה)', defaultEnabled: false },
  /** 46 item 3b (owner decides Mon 21.12): ניהול › כסף opens for an admin without `native_mgmt_finance`. Off = כסף needs
   *  admin AND native_mgmt_finance. The finance routes keep their own admin check either way. */
  mgmt_money_admin_without_flag: { label: 'כסף: נפתח למנהלים גם בלי דגל הכספים (אפליקציה) — החלטת בעלים', defaultEnabled: false },
  /** T-33 (Q-169 a): the feed's compose pencil sits just above the tab bar. Off = the pencil where it is. */
  native_feed_pencil_on_bar: { label: 'פיד: עיפרון הכתיבה צמוד מעל סרגל הלשוניות (אפליקציה)', defaultEnabled: false },
  /** G6: with the scope chip on (native_feed_scope), a runner in a pack starts the feed on "הדבוקה שלי"; a stored choice
   *  wins; no new request. Off = the feed starts on the club, as before. */
  native_feed_scope_pack_default: { label: 'פיד: פתיחה על "הדבוקה שלי" לרצים בדבוקה (אפליקציה)', defaultEnabled: false },
  /** H2: the 13.12 / 14.12 screens never paint blank — 404 hides, 503 / offline is a quiet line with "נסו שוב", an empty
   *  list says so. Off = each screen as before. */
  native_new_screen_states: { label: 'מסכים חדשים: מצבי ריק ושגיאה בלי מסך לבן (אפליקציה)', defaultEnabled: false },
  /** H1: the owner-only "סט רועי" switch on ניהול › הפיצ׳רים שלי (writes role rows for the flags agreed with Roi, behind a
   *  confirm; youth_u21 never). The writes go through the existing enablement route and its scope rules. Off = no switch. */
  native_roi_set: { label: 'הפיצ׳רים שלי: מתג "סט רועי" (אפליקציה, בעלים בלבד)', defaultEnabled: false },
  // ── 22.12 (computer 2): the native keys still in FeatureKeyParityTests.pendingServer on native-private
  //    c2/n3-lifecycle with no row here and none in an open server PR. All client-only switches: no route reads
  //    them. Off until someone turns one on, except the three the app shows by default (owner 22.12): join requests v2,
  //    pack requests and member lifecycle, where the row is the kill switch. Keys an open PR already adds (native_feed_v5 #1350,
  //    native_academy_weekly_report #1321, native_pack_week_aggregate #1363, native_multi_role / native_ai_summaries #629) are left to those PRs.
  /** Coherence map C: a strength exercise's video plays inside the app instead of opening the browser. Off = as before. */
  native_inapp_video: { label: 'כוח: סרטוני תרגילים בתוך האפליקציה (אפליקציה)', defaultEnabled: false },
  /** Chat kit lanes 1-2: the pack chat draws with the shared bubble / list / composer. Same reads and writes. Off = the
   *  pack chat as before. */
  native_chat_kit: { label: 'צ׳אט דבוקה: בועות, רשימה ושורת כתיבה אחידות (אפליקציה)', defaultEnabled: false },
  /** The look of the message bubbles in the app's chats. App only: same reads and writes. Off = the chats as before. */
  native_chat_bubbles: { label: 'צ׳אט: מראה חדש לבועות ההודעות (אפליקציה)', defaultEnabled: false },
  /** Screen 6 ניהול v4 parity: title row, root titles, unassigned card, pack disc, members search. Reads only what ניהול
   *  already reads. Off = ניהול as before. */
  native_mgmt_v4_parity: { label: 'ניהול v4: כותרות, כרטיס לא משובצים, דיסקית דבוקה וחיפוש חברים (אפליקציה)', defaultEnabled: true },
  /** Lifecycle slice 1: the app side of the member lifecycle screens (left / paused / returned). The server routes gate on
   *  their own flag, member_lifecycle (server PR #1366); this row only lets the app show its entry. Off = no entry. */
  native_mgmt_lifecycle: { label: 'ניהול: מחזור חיי חבר — עזיבה, הפסקה וחזרה (אפליקציה)', defaultEnabled: true },
  /** Staff only: members' own asks to change pack, approve / decline (GET/POST api/admin/group-change-requests, which
   *  check staff themselves). On in the app by default (owner 22.12); false = the screen and its door are gone. */
  native_pack_requests: { label: 'ניהול: בקשות מעבר דבוקה (אפליקציה)', defaultEnabled: true },
  /** Staff only: the redesigned join-requests list (same people, reads and writes as the old one). On in the app by
   *  default (owner 22.12); false = the old list. */
  native_registrations_v2: { label: 'ניהול: בקשות הצטרפות — רשימה חדשה (אפליקציה)', defaultEnabled: true },
  /** ACADEMY-FULL B5: screen 7 הזזת שבוע, the day-shift row (no route yet, Q-A3). Off = no row. */
  native_academy_week_shift: { label: 'אקדמיה: הזזת שבוע — שורת הזזת ימים (אפליקציה)', defaultEnabled: false },
  /** 25.12 owner (item 175): a trainee's watch beeps on pace only when they chose it themselves (lib/academy/pace-alerts.ts,
   *  GET/POST /api/academy/me/pace-alerts); never asked = no beep, and the academy's setting is only a stop for all.
   *  Off = no choice shown, and no beep. */
  native_pace_alerts_pref: { label: 'אקדמיה: בחירת התראות קצב בשעון למתאמנים (אפליקציה)', defaultEnabled: false },
  /** social-v1 T5: the after-workout sheet, who ran today by pack + a pack filter, from reads the feed already makes.
   *  Off = no sheet. */
  native_after_workout: { label: 'אחרי אימון: מי רץ היום לפי דבוקה (אפליקציה)', defaultEnabled: false },
  /** social-v1 T8: the staff publish hub, doors into the existing composers (each keeps its own role check).
   *  Off = the composers where they are. */
  native_coach_publish: { label: 'צוות: מרכז פרסום — כניסה לעורכים הקיימים (אפליקציה)', defaultEnabled: false },
  /** social-v1 T7: admin photo editing polish: undo toast, optimistic cover, tile cover, pin menu (same photo routes and
   *  their admin checks). Off = photo editing as before. */
  native_photo_admin: { label: 'תמונות: עריכת מנהלים — ביטול, תמונת שער והצמדה (אפליקציה)', defaultEnabled: false },
  /** Monitoring step 1 (MONITORING-SPEC §5 #1): GET /api/academy/week-board rows carry the trainee's reported RPE
   *  (`rpe`: self-report wins, else the run questionnaire) and the day's pain (`pain`: self-report + pain_reports opened
   *  that day); GET /api/academy/coach-today adds the `rpeHigh` (RPE > 8 on 2+ days in 7) and `newPain` (an open, unseen
   *  pain report) reasons. Resolved for the CALLER; on by default (owner 22.12) and only for the staff
   *  of an academy trainee: their own coaches, the academy manager, an admin (monitoring-server.ts `monitoredTrainees`).
   *  A club-only coach, a pack leader and a runner, the trainee included, get none of it. Off = none of these fields exist. */
  academy_monitoring_v1: { label: 'אקדמיה: מעקב RPE וכאב בלוח השבוע ובהיום של המאמן', defaultEnabled: true },
  /** מדרגות web step 1 (Patrick 22.12): the desktop admin panel at /madregot-admin (workout table editor on the plan-builder
   *  routes). Resolved for the CALLER and only for staff (lib/web-admin/gate.ts; GET /api/admin/web-admin/access answers 404
   *  while off). Off = the panel does not open; every existing screen and route as before. */
  web_admin: { label: 'מדרגות web: פאנל ניהול למחשב (צוות בלבד)', defaultEnabled: false },
  /** Question 86: the panel's week table in place of the website's old planner (lib/web-admin/planner-door.ts). For staff who also
   *  have `web_admin`, on a wide screen: /dashboard/plan/new opens the table on the same week, and the table gets what the old
   *  page had and it did not (a week from its file or a photo, the check against the file, taking the week down). The old page
   *  stays, and opens from the table. Off = both as before. */
  web_plan_table: { label: 'האתר: טבלת השבוע במקום המתכנן הישן', defaultEnabled: false },
  /** 139d-N20: the closing step after `web_plan_table`. The old page's address, with `?old=1` too, opens the same week in the table;
   *  on a narrow screen it opens a short page that says where the week is built. Does nothing for a person who does not have both
   *  `web_plan_table` and `web_admin`. The page and its routes stay, and so does every draft saved there. Off = `?old=1` and a
   *  narrow screen open the old page, as before. */
  web_old_planner_closed: { label: 'האתר: המתכנן הישן סגור, והכתובת שלו פותחת את טבלת השבוע', defaultEnabled: false },
  /** Items 101 and 121 on the website: a trainee with no run this week is said in one sentence, "17 days with no run (since Sun 6.12)
   *  and 0 of 4 workouts done", in the academy's lists and first on the trainee's sheet, and the "did not run" list gets a button to
   *  the conversation (lib/academy/quiet-line.ts). The same people see the same facts. Off = the lines of before. */
  web_quiet_line: { label: 'האתר, אקדמיה: משפט אחד על מי שלא רצו, וכפתור לשיחה', defaultEnabled: false },
  /** The weekly plan's send to a watch is tried again by itself after a clear Garmin 5xx, like after "too many requests"
   *  (lib/plan-builder/server.ts). Never after a timeout. Asked for the runner it goes to; off = a failure that waits for a person. */
  plan_push_down_retry: { label: 'תוכנית שבועית: שליחה חוזרת אוטומטית לשעון אחרי תקלה ב-Garmin', defaultEnabled: false },
  /** A workout sent again to a Garmin watch: the new one is there before the earlier one goes, on every way a workout is sent
   *  (lib/garmin/push-week.ts, lib/day-session/watch.ts). Asked for the runner it goes to; admin-only. Off = the earlier one goes first. */
  watch_new_before_old: { label: 'שליחה לשעון Garmin: האימון החדש נכנס לפני שהקודם נמחק', defaultEnabled: false },
  /** "נשלח לגרמין ב־28.12" and no "בשעון": when a workout was sent, by our own record (`sentAt` beside `onWatch` in api/academy/today, asked for the
   *  trainee, and api/academy/week-board, for whoever looks), and the planner's words. Nothing is asked of Garmin: a workout that a runner took off
   *  their own calendar is still "sent", which is true, and is not known to be off. Off = the same words with no day. */
  watch_sent_date: { label: 'מילים: אימון שנשלח לגרמין נאמר עם יום השליחה, ולא "בשעון"', defaultEnabled: false },
  /** Item 156: one programme for the whole academy, read for each level apart, checked level after level and published once (api/academy/programme,
   *  docs/contracts/academy-one-programme.md). A coach reaches only their own trainees. Asked for whoever is signed in; admin-only. Off = the routes answer 404. */
  academy_one_programme: { label: 'אקדמיה: תוכנית אחת לכל הרמות, רמה אחרי רמה, ופרסום אחד', defaultEnabled: false },
  /** Item 156, in the app: the pages of that programme (Features/Academy/OneProgramme). They show only what `academy_one_programme` answers. Admin-only, as it is. */
  native_academy_one_programme: { label: 'אקדמיה: המסכים של תוכנית אחת לכל הרמות (אפליקציה)', defaultEnabled: false },
  /** A change of a trainee's week that is sent to their Garmin watch: only the days that are not on it already as they are now
   *  (lib/plan-builder/server.ts sameAsSent, lib/garmin/push-week.ts heldAsIs). Asked for the trainee; admin-only. Off = every day still ahead. */
  watch_changed_days_only: { label: 'שליחה לשעון Garmin: תיקון בשבוע של מתאמן שולח רק את הימים שהשתנו', defaultEnabled: false },
  /** "Send again" for a trainee's saved week also for whoever has an Apple Watch and no Garmin: it is put in the queue their iPhone
   *  collects (api/academy/dispatch/resend), and api/academy/members says `appleWatch`. Asked for whoever sends; admin-only. Off = "Garmin is not connected". */
  academy_resend_apple: { label: 'אקדמיה: שליחת השבוע השמור גם ל-Apple Watch', defaultEnabled: false },
  /** "Send again" of the academy sends only a week that was given to the trainee (lib/plans/given-plan.ts), also for an app that does not ask for it with
   *  `publishedOnly`, and the watches page counts only such a week as ready (api/academy/dispatch, api/academy/dispatch/resend). It goes as it was
   *  published, and api/watch/preview shows the same. Asked for whoever sends; admin-only. Off = the saved week, as before. */
  resend_published_only: { label: 'אקדמיה: שליחה חוזרת לשעון רק של שבוע שפורסם', defaultEnabled: false },
  /** Item 167: who opened the app and the website, and with which version, for the super user alone (/dashboard/usage, api/admin/usage). It reads only
   *  what is stored today and collects nothing. Asked for the super user; admin-only. Off = 404, and no row that leads there. */
  usage_view: { label: 'שימוש באפליקציה ובאתר: טבלאות לבעלים בלבד', defaultEnabled: false },
  /** Item 167: the admin role is given and taken by the super user alone, with the name confirmed and a record (lib/admin/super-roles.ts,
   *  api/admin/super/roles), and the two older routes stop doing it. Read for the whole club only; admin-only. Off = 404, and the older routes as before. */
  super_user_roles: { label: 'תפקיד מנהל: נתינה והסרה רק מחשבון ההרשאות הראשי', defaultEnabled: false },
  /** Item 167: the same route also gives and takes coach, academy coach and academy manager, with the same record, and never for oneself. The roles screens
   *  go on as before. Read for the whole club only; admin-only. Off = those roles are not given there. */
  super_user_all_roles: { label: 'שאר התפקידים: נתינה והסרה מחשבון ההרשאות הראשי, עם רישום', defaultEnabled: false },
  /** One row for each finished sign-in (lib/auth/sign-in-record.ts). Resolved for the person who signs in; admin-only. Off, or without the
   *  table or the server's key = nothing is written and every sign-in is as before. */
  signin_ledger: { label: 'כניסה: רישום של כל כניסה', defaultEnabled: false },
  /** A remembered browser of somebody with a right in the club signs in again (auth/silent-session). Resolved for that person;
   *  admin-only. Off = it opens a new session as before. */
  staff_old_browser_refused: { label: 'כניסה: דפדפן שנזכר לא פותח חיבור חדש לצוות', defaultEnabled: false },
  /** A new phone of somebody with a right in the club waits for an approval (lib/auth/phone-step.ts). Resolved for that person;
   *  admin-only. Works only with `signin_ledger` on, and only when the server's setting STAFF_PHONE_STEP is `on`. Off = as before. */
  staff_new_device_step: { label: 'כניסה: טלפון חדש של הצוות מחכה לאישור', defaultEnabled: false },
  /** Row 77: a member stored with capital letters in the address signs in as that member (lib/auth/email-row.ts). Resolved for the
   *  member found; admin-only. Off = exactly the stored letters, as before. */
  signin_any_case: { label: 'כניסה: אותיות גדולות או קטנות במייל לא משנות', defaultEnabled: false },
  /** Row 112: the answer that ends a removed person's session carries one line that says so (lib/auth/ended-line.ts). Resolved for
   *  that person; admin-only. Off = the same answer without it. */
  removed_reason_line: { label: 'כניסה: שורה שמסבירה למי שהוסרו למה יצאו מהחשבון', defaultEnabled: false },
  /** R177: sign-in with a typed address: one answer for an address the club has and for one it does not have, before anything is looked
   *  up, and one answer for every code that is not right (lib/auth/neutral-answer.ts, api/auth/email-code). The website then says "if
   *  nothing comes, write to the staff". Only the club-wide row counts; admin-only. While it is on nobody is told that they asked for too
   *  many codes, that a mail was not sent, or how many tries are left. Off = as before. */
  signin_neutral_answer: { label: 'כניסה עם מייל: אותה תשובה לכל כתובת (לכל המועדון)', defaultEnabled: false },
  /** N-SIGNIN-PWD: a member chooses a password (/api/me/password), and a right one at sign-in mails the code (/api/auth/password). It never
   *  opens a session by itself. Resolved for that member; admin-only. Needs migration 467. Off = there are no such routes. */
  signin_password: { label: 'כניסה: סיסמה שבוחרים, ואחריה קוד במייל', defaultEnabled: false },
  /** R179: one account however a person comes in (lib/join-flow/account.ts). A new person who typed the mailed code gets an account that
   *  waits, before the form, and sees the request on any phone; the approval opens that same account. An Apple account found by address
   *  goes onto no staff row, connecting one asks for a mailed code, and an approval puts none on an account that was there when the
   *  address of the request was not proven. Only the club-wide row counts; admin-only. Counts as off while `native_join_flow` is off, and
   *  the account is opened again only for people `signin_ledger` is on for. Off = as before. */
  join_account_first: { label: 'הרשמה חדשה: קודם חשבון, אחר כך טופס, וחשבון אחד לכל אדם (לכל המועדון)', defaultEnabled: false },
  /** N-SIGNIN-PWD step 7: an admin mails a member a one-time link for choosing a password (api/admin/people/password-reset,
   *  lib/auth/password-link.ts). Resolved for that member, and only together with `signin_password`; admin-only: it sends a mail. Needs
   *  supabase/drafts/member_password_links.NOT-RUN.sql, and the server's setting PASSWORD_LINK_PAGE: there is no page for it yet.
   *  Off = there are no such routes. */
  staff_password_reset: { label: 'כניסה: אדמין שולח לחבר קישור לבחירת סיסמה', defaultEnabled: false },
  /** R147: the shared staff password opens nothing (api/admin/login, lib/auth/shared-password.ts): the right one is answered as a wrong one.
   *  Only the club-wide row counts; admin-only. On only after everybody in staff was seen signing in personally, and together with
   *  `staff_old_browser_refused`. Off, or not read = as before. */
  staff_shared_password_closed: { label: 'כניסה: הסיסמה המשותפת של הצוות סגורה (לכל המועדון)', defaultEnabled: false },
  /** R95: a member's own account deletion looks for an under-21 form only at an address of theirs that was proven by a mailed code
   *  (lib/account/proven-address.ts). Asked for that member; admin-only. The proof is a recorded sign-in, so it finds something only for
   *  people `signin_ledger` is on for. It only narrows what is erased. Off = at the address of the row and of the session, as before. */
  self_delete_proven_address: { label: 'מחיקת חשבון: טופס נפרד מחפשים רק לפי כתובת מייל שאומתה', defaultEnabled: false },
  /** R94: one line after an account was deleted: a form that was filled in separately may have stayed, and the staff can be asked to
   *  remove it (lib/account/form-note.ts; the website: DeleteFormNote.tsx). The same for everybody, so it never says whether there is
   *  one. Asked for that member; admin-only. Off = no line, as before. */
  self_delete_form_note: { label: 'מחיקת חשבון: שורה על טופס שמולא בנפרד', defaultEnabled: false },
  /** A super user finishes a member's own deletion that was cut off after the login (api/admin/people/finish-deletion). Whole club only. */
  deletion_finish: { label: 'מחיקת חשבון: השלמה של מחיקה שנקטעה, בידי מנהל-על (לכל המועדון)', defaultEnabled: false },
  /** G-03: the staff hear once a day (09:00) how many deletions from the app are open for more than an hour, because they were cut off
   *  (lib/account/left-open.ts). A number, no names. Also the notice about a deletion that is held at the face data (api/account/delete),
   *  and the one when a member asks again while such a request is open (api/account/delete-request; the line in the report list is there
   *  without it). Only the club-wide row counts; admin-only: it sends a message. Off = nothing is sent. */
  deletion_left_open_notice: { label: 'מחיקת חשבון: התראה לצוות על מחיקות שנקטעו (לכל המועדון)', defaultEnabled: false },
  /** G-09: the club records table is answered as stored while it is 6 to 24 hours old, and is computed again after the answer, on one
   *  server at a time (lib/prs/club-records-store.ts). A changed record still shows at once. Only the club-wide row counts; admin-only.
   *  Off = whoever asks first waits for it, as before. */
  club_records_serve_old: { label: 'שיאי המועדון: הטבלה השמורה מוצגת מיד ומתעדכנת ברקע (לכל המועדון)', defaultEnabled: false },
  /** A run marked "רק אני" also stays out of the record boards, the race results and the record cards, for everybody but its runner and
   *  staff (lib/feed/only-me.ts). The answer about one's own post then says `visibilityEnforced`. Km totals do not change. Only the
   *  club-wide row counts; admin-only. Off = as before. */
  only_me_everywhere: { label: 'ריצה שסומנה "רק אני": גם לא בשיאים, בתוצאות מרוץ ובכרטיסי שיא (לכל המועדון)', defaultEnabled: false },
  /** 135: a result that would enter a top 10 of the club (records, champions, the 2000 m test) waits until an admin approves it; the runner
   *  sees it as theirs meanwhile (lib/result-approval). Needs migration 468; until then it acts as off. Only the club-wide row counts;
   *  admin-only: it decides what everybody sees and asks the admins. Off = every result is in the tables at once, as today. */
  club_result_approval: { label: 'תוצאה שנכנסת לעשירייה הראשונה ממתינה לאישור מנהל (לכל המועדון)', defaultEnabled: false },
  /** 136: the club's file library in the management area (/dashboard/files, lib/file-library): folders and brand files, for admins alone.
   *  Needs supabase/drafts/file_library.NOT-RUN.sql; until then the page says it is not set up. Only the club-wide row counts;
   *  admin-only: it opens a place to keep files in. Off = the routes answer 404 and there is no row for it. */
  file_library: { label: 'ספריית קבצים למנהלים (לכל המועדון)', defaultEnabled: false },
  /** 138: the club's sponsors in the management area (/dashboard/sponsors, lib/sponsors/club): open, close and edit, for admins alone. Shows a
   *  member nothing. Needs supabase/drafts/club_sponsors.NOT-RUN.sql; until then the page says it is not set up. Only the club-wide row counts. */
  club_sponsors: { label: 'חסויות: פתיחה, סגירה ועריכה למנהלים (לכל המועדון)', defaultEnabled: false },
  /** 138: a member is given the open sponsors that have a text for them (GET /api/sponsors/benefits). New exposure of what sponsors give: a
   *  decision of the owner. Off = 404. Only the club-wide row counts. */
  club_sponsor_benefits: { label: 'חסויות: הטבות לפי קהל, לחברי המועדון (לכל המועדון)', defaultEnabled: false },
  /** B17: when two rows of one person are joined, the Apple sign-in goes to the row that stays (lib/auth/merge-apple.ts). Asked for that
   *  member; admin-only. Needs a database function that is run by hand; until then such a merge waits. Off = the merge as before. */
  merge_moves_apple: { label: 'חיבור שני חשבונות: הכניסה עם Apple עוברת לחשבון שנשאר', defaultEnabled: false },
  /** B16: a member who came in with Strava and has no mail address gives one, proven by a code first (lib/account/set-email.ts,
   *  /api/me/email). Asked for that member; admin-only. Off = there is no such route. The app reads it to show the row in the settings.
   *  Turning it off also ends the seven days in which Strava stays on the row of whoever added an address (lib/account/email-added.ts).
   *  Needs `signin_ledger` on for the same people; without it the answer is "not available". */
  member_set_email: { label: 'הגדרות: הוספת כתובת מייל עם קוד, למי שנכנסו עם Strava', defaultEnabled: false },
  /** Row 113: after somebody left the academy, a send of the club's week takes their old coach's workout of the same day off the Garmin
   *  account (lib/watch/left-academy.ts). It takes real workouts off a watch: ONE personal row, of one named account, and any wider row,
   *  or a second person's, counts as off. Off = both workouts stay. */
  watch_club_after_academy: { label: 'שליחה לשעון Garmin אחרי עזיבת האקדמיה: אימון המועדון במקום הקודם (לחשבון אחד בלבד)', defaultEnabled: false },
  /** Row 174: a workout a coach cancelled from a week that was sent leaves the Garmin account at the coach's next send of that week
   *  (lib/watch/cancelled-off.ts). It takes real workouts off a watch: ONE personal row, of one test account, and any wider row, or a
   *  second person's, counts as off. Off = it stays, as before. */
  watch_cancelled_off: { label: 'שליחה לשעון Garmin: אימון שבוטל יורד מהשעון (לחשבון אחד בלבד)', defaultEnabled: false },
  /** Row 75 (25.12): somebody approved in the middle of a week gets the club week that went out already on their Garmin watch, from today on
   *  (lib/watch/after-approval.ts). Asked for the runner approved; admin-only. Off = the week waits for "send to watch", as before. */
  watch_send_after_approval: { label: 'שליחה לשעון Garmin: מי שאושר באמצע השבוע מקבל את השבוע מיד', defaultEnabled: false },
  /** Row 131: a day that had a workout run and then another one added, moved or removed: which one was run goes by what was sent, not by its
   *  place on the day alone (lib/watch/ran-sessions.ts). It changes what a send puts on a runner's watch and takes off it. Asked for the
   *  runner; admin-only. Off = by its place, as before. */
  watch_ran_by_content: { label: 'שליחה לשעון Garmin: אימון שכבר רצו לא נשלח שוב כשמשתנה הסדר באותו יום', defaultEnabled: false },
  /** Rows 131 and 110: a second workout on a day, on the watch side. Asked for the coach: `mode: "add"` from the day screen beside the workout that is
   *  there (academy/day-plan), a day of two of which one never left (academy/dispatch), and one of two that was taken
   *  out of the club's week is told in "update the watches" (watch/changes; it takes nothing off by itself), and that update is refused when a workout
   *  it takes off is back in the week (garmin/push-workouts). Asked for the runner: one of two that was
   *  cancelled leaves the watch, only by the rules of `watch_cancelled_off` and with it on (lib/watch/cancelled-off.ts). Admin-only. Off = as before. */
  watch_second_workout: { label: 'אימון שני באותו יום: הוספה ממסך היום, וטיפול בו בשעון (שרת)', defaultEnabled: false },
  /** R56: a second one-day session on a date, for some of the packs (api/day-session/second, lib/day-session/second.ts). One switch for the whole
   *  club, so that everybody reads the same day. It is shown to those packs and NOT sent to a watch; the date's own session is no longer sent or told
   *  to them. Needs the table of supabase/drafts/day_sessions_second.NOT-RUN.sql. Admin-only. Off = one a date, as before. */
  day_session_second: { label: 'אימון ליום אחד: אימון שני באותו תאריך, לדבוקות אחרות (מוצג, לא נשלח לשעון)', defaultEnabled: false },
  /** R56: the app's own key for the same, the coach's list and form only. It opens nothing without `day_session_second`: the two are opened together.
   *  Admin-only. Off = no screens. */
  native_day_session_second: { label: 'אימון שני באותו תאריך: המסכים של המאמן באפליקציה (להפעיל יחד עם "אימון ליום אחד: אימון שני באותו תאריך")', defaultEnabled: false },
  /** 153b: "שבוע 7 של ההכנה" on the planner's weeks, and the two dates it is counted from (app and server; GET and PUT /api/plan-builder/config,
   *  lib/plan-builder/prep.ts). The server goes by the club's row alone: off = the dates are not saved, and the runners' plan messages do not say
   *  the week by them. A number that a coach typed is not of this switch. Admin-only. Off = as before. */
  native_prep_week_dates: { label: 'תכנון: מספר השבוע בהכנה והתאריכים שלו (אפליקציה)', defaultEnabled: false },
  /** The app's opening as a drawing: the logo, a run on a map, a greeting by the member's own name, and into מקצועי (app only; nothing on the
   *  server reads it). It counts from the launch after the switch was read. Admin-only. Off = the greeting as before. */
  native_opening_film: { label: 'פתיחת האפליקציה המצוירת (אפליקציה)', defaultEnabled: false },
  /** "היום" on top of מקצועי › השבוע (app and server): today's workout and whether it is in Garmin. On the server it adds `todayChange` to the
   *  runner's own week (GET /api/dashboard/weekly, lib/plans/today-change.ts): when today's workout changed after it was published, and its title
   *  and main numbers before. Asked for the caller; the switch may be read up to 5 minutes late there. Admin-only. Off = as before. */
  native_today_screen: { label: 'מסך "היום" בראש השבוע: האימון של היום, והאם הוא ב-Garmin (אפליקציה)', defaultEnabled: false },
  /** The runner's מקצועי in its new look: the photo on top, today and the week's km side by side, the week as one row with what is on the watch,
   *  and כוח and תזונה in the same look (app only; nothing on the server reads it). The photo is of api/hero-photo. Admin-only. Off = as before. */
  native_trainee_pro: { label: 'מקצועי למתאמן: העיצוב החדש, עם תמונה למעלה (אפליקציה)', defaultEnabled: false },
  /** The staff's part of מקצועי in its new look: a card per pack with today's state, its runners, a runner's week, and the run page with the map,
   *  the charts and the table on one axis (app only; nothing on the server reads it, and the app shows it to staff alone). Admin-only. Off = as before. */
  native_coach_pro: { label: 'מקצועי למאמן: תמונת מצב לפי דבוקה, ומסך ריצה עם מפה וגרפים (אפליקציה)', defaultEnabled: false },
  /** A whole pack against the day's workout, set by set (GET /api/coach/pack-runs, lib/coach/pack-runs.ts; the app draws it from the pack's page of
   *  `native_coach_pro`). Staff only. Admin-only. Off = the route answers 404 and the app shows no door to it. */
  native_pack_vs_plan: { label: 'מקצועי למאמן: דבוקה שלמה מול התכנון, סט אחרי סט (אפליקציה)', defaultEnabled: false },
  /** Item 150: the staff's alert of days without a run can be marked "being handled", with who and when (lib/coach/no-run-handled.ts). It is
   *  hidden until they run or 14 days pass, and whoever is injured or on a break is listed apart, for the staff who may know. Asked for the caller:
   *  whoever has it off sees every alert. Kept in app_settings, no migration. Admin-only. Off = as before. */
  no_run_alert_handled: { label: 'צוות: התראת "בלי ריצה" אפשר לסמן "בטיפול", עם מי ומתי', defaultEnabled: false },
  /** A trainee whose coach writes their plan in another system: monitoring only, and nothing of ours goes to their watch
   *  (lib/watch/monitor-only.ts). This is the club's switch: only the club-wide row counts; admin-only. Off = no mark is read or shown. */
  plan_kept_outside: { label: 'אקדמיה: סימון "התוכנית נכתבת מחוץ למערכת", מעקב בלבד בלי שליחה לשעון (לכל המועדון)', defaultEnabled: false },
  /** The mark itself, one personal row for each such trainee. Set on the trainee's page by their coach, a manager or an admin
   *  (api/academy/monitor-only), not from the switches screen. Counts only while `plan_kept_outside` is on. */
  plan_kept_outside_person: { label: 'הסימון של מי שהתוכנית שלהם נכתבת מחוץ למערכת (נקבע בעמוד המתאמנים)', defaultEnabled: false },
  /** The app's own key for `watch_second_workout`, screens only. */
  native_second_workout_app: { label: 'אימון שני באותו יום: המסכים באפליקציה', defaultEnabled: false },
  // 143: the app's planner adds a morning or an evening workout to a day of the club's week that has one.
  native_club_second_workout: { label: 'המתכנן באפליקציה: הוספת אימון שני לאותו יום בשבוע המועדון (להפעיל אחרי ששליחה לשעון לא שולחת שוב אימון שכבר רצו)', defaultEnabled: false },
  /** P-13: while a plan file is read, the days that are finished are kept on the reading and shown to the coach who sent it
   *  (lib/plan-builder/server.ts, daysWhileReading). Names only, never final. Asked for that coach; off = nothing until the end. */
  plan_days_while_reading: { label: 'בונה התוכנית: הימים שכבר נקראו, עוד לפני שהקריאה נגמרת (שרת)', defaultEnabled: false },
  /** "כך זה ייראה בשעון" (drawing madregot-watch-preview, P-33 and P-34): what a send puts on a Garmin, shown before it is sent, and what
   *  is different before it is sent again (POST /api/watch/preview, /api/watch/changes, academy/day-plan's dryRun; it only reads).
   *  Also what the week's record keeps of a day taken out for everybody (garmin/push-workouts), so that it reaches them when put back.
   *  Asked for the coach who sends. Off = those answer 404 or leave the fields out, the record is as before, and so is what the app asks. */
  watch_send_preview: { label: 'לפני שליחה לשעון: תצוגה של מה שיישלח, ומה השתנה בשליחה חוזרת', defaultEnabled: false },
  /** The server refuses to delete a week that is on a watch, a Podium round or order after "sent", and a badge that carries a
   *  challenge (lib/deletes/sent.ts). Club scope: only the club row counts. Off = all of them are deleted, as before. */
  delete_sent_refused: { label: 'מחיקה: השרת לא מוחק שבוע שנשלח לשעון, סבב או הזמנה שנשלחו לפודיום, ותג של אתגר', defaultEnabled: false },
  /** Item 153 (Ofer, 24.12): "there is a plan for the week" once per runner and week. Published with no choice = the next round
   *  hour; Saturday 18:00 for whoever has a plan for the coming week and was not told (lib/plan-builder/week-told.ts, called by
   *  cron/tick). Club scope; off = every message as before, nothing recorded. */
  saturday_plan_push: { label: 'הודעה על התוכנית לשבוע: פעם אחת לכל אחד, בשעה העגולה או בשבת ב-18:00', defaultEnabled: false },
  /** Item 145 (Ofer, 28.12): coaches enter the coming week's plan by Saturday 14:00. Friday 12:00 one push to each coach who still owes
   *  one, a card on the staff's home (lib/plan-builder/deadline.ts), the usual publish hour is Saturday 18:00 and not Friday 20:00, and
   *  a timed week that is saved again in the week table stays timed. Club scope; off = none of it, nothing read past the switch. */
  coach_plan_deadline: { label: 'תוכנית לשבוע הבא: תזכורת למאמנים בשישי ב-12:00, הזנה עד שבת ב-14:00, ויציאה בשבת ב-18:00', defaultEnabled: false },
  /** Item 142 (Ofer, 28.12): a send to a group waits for the owner's approval, asked an hour ahead; no answer = not sent
   *  (lib/notifications/send-approval.ts, the gate in lib/push.ts). Club scope; off = every send as before. */
  send_approval_gate: { label: 'שליחה לקבוצה: יוצאת רק אחרי אישור של בעל המועדון, שעה לפני', defaultEnabled: false },
  /** Question 19: a week (the club's or a trainee's) timed for later that does not go out because somebody else changed it meanwhile: one
   *  notification to the coach who timed it (lib/plan-builder/timed-stopped.ts). Asked for that coach; off = nothing is said. */
  plan_timed_stopped_notice: { label: 'תכנון: שבוע מתוזמן שנעצר בגלל שינוי של מישהו אחר, הודעה למי שתזמן', defaultEnabled: false },
  /** Item 99b: one push, ever, to an approved member who has no data source 24 h after approval (names no provider,
   *  promises nothing). lib/data-sources/no-source-nudge.ts, called by cron/tick at 11:00. Club scope; off = nothing is sent. */
  no_source_nudge: { label: 'תזכורת אחת למי שעוד לא חיבר מקור נתונים (24 שעות אחרי האישור)', defaultEnabled: false },
  /** Q11 (25.12): GET/POST/PATCH /api/packs/:id/newcomers — the current leader of pack 1-3 sees who is new and sends one
   *  welcome (inbox + push), and may ask to be told when somebody joins (cron/tick). Per leader; off = 404, nothing is sent. */
  pack_leader_welcome: { label: 'מוביל דבוקה: חדשים בדבוקה וברכה בלחיצה', defaultEnabled: false },
  /** 167b (Ofer, 25.12): one line in the pack's chat when somebody joined it, ten minutes after they did (lib/group-chat/joined-line.ts,
   *  cron/tick). Asked for the person who joined; no push, never about under-21, staff or test accounts. Off = nothing is written. */
  pack_chat_joined_line: { label: 'צ׳אט דבוקה: שורה כשמישהו מצטרף לדבוקה', defaultEnabled: false },
  // ── S33 (24.12): the iOS app's own kill switches (FeatureDefaults.on in Core/FeatureFlags.swift, app 2f18c3d8f). The app has
  //    each of them ON when the server does not name it, so until this row existed nobody could turn one off. Default ON =
  //    the app's own default, for every caller; no audience (DEFAULT_AUDIENCE), because the app has none: each screen
  //    keeps its own role check. See APP_DEFAULT_ON below before changing a default here.
  /** the trends screen; off = the numbers screen before it. */
  native_mgmt_trends: { label: 'ניהול: מגמות (אפליקציה)', defaultEnabled: true },
  /** the grouped tools under money and management; off = the list before it. */
  native_mgmt_money_v5: { label: 'ניהול: כסף וניהול, כלים בקבוצות (אפליקציה)', defaultEnabled: true },
  /** weather on the next workout; off = no weather there. */
  native_weather_next: { label: 'מזג האוויר על האימון הבא (אפליקציה)', defaultEnabled: true },
  /** the testers screen (TestFlight builds only); off = no entry. */
  native_tester_screen: { label: 'מסך בדיקות, רק בגרסאות TestFlight (אפליקציה)', defaultEnabled: true },
  /** management, academy as rows; off = the cards before it. */
  native_academy_rows: { label: 'ניהול: האקדמיה כשורות (אפליקציה)', defaultEnabled: true },
  /** one row for a person on a pack page and in members; off = the rows before it. */
  native_person_rows: { label: 'ניהול: שורה אחת לכל אדם בדבוקה ובחברים (אפליקציה)', defaultEnabled: true },
  /** academy coaches: watch state per day and a confirmed send; off = the send before it. */
  native_academy_watch_flow: { label: 'אקדמיה: מצב השעון לכל יום ושליחה באישור (אפליקציה)', defaultEnabled: true },
  /** the club plan builder asks before it saves over a week; off = no question. */
  native_club_plan_guard: { label: 'תכנון: שאלה לפני שמירה על שבוע קיים (אפליקציה)', defaultEnabled: true },
  /** one trainee's whole week, edited and sent at once; off = day by day. */
  native_trainee_week_editor: { label: 'אקדמיה: עריכת שבוע שלם למתאמן אחד (אפליקציה)', defaultEnabled: true },
  /** who is in a pack chat; off = no list. */
  native_chat_people: { label: 'צ׳אט קבוצה: מי נמצא בשיחה (אפליקציה)', defaultEnabled: true },
  /** all the chat's photos in one viewer; off = one photo at a time. */
  native_chat_photo_gallery: { label: 'צ׳אט קבוצה: כל התמונות בגלריה אחת (אפליקציה)', defaultEnabled: true },
  /** progress charts, for the trainee and their own coach; off = no charts. */
  native_trainee_charts: { label: 'אקדמיה: גרפי ההתקדמות של המתאמן (אפליקציה)', defaultEnabled: true },
  /** the hour of the trainee's own morning reminder; off = no choice. */
  native_trainee_reminder_time: { label: 'אקדמיה: שעת התזכורת של הבוקר (אפליקציה)', defaultEnabled: true },
  /** gallery albums per week and per event; off = one grid. */
  native_photo_albums: { label: 'תמונות: אלבומים לפי שבוע ואירוע (אפליקציה)', defaultEnabled: true },
  /** copy a week, the calendar and where people came from; off = without them. */
  native_mgmt_design_rest: { label: 'ניהול: העתקת שבוע, יומן ומאיפה הגיעו (אפליקציה)', defaultEnabled: true },
  /** Hebrew for whoever never picked a language; off = the phone's language, from the next launch. */
  native_hebrew_default: { label: 'עברית למי שלא בחרו שפה (אפליקציה)', defaultEnabled: true },
  /** a post's results and the photo folders; off = the list without them. */
  native_content_desk: { label: 'תוכן: מה פורסם ותיקיות תמונות (אפליקציה)', defaultEnabled: true },
  /** folded plan days and the plan on a run's page; off = long lists and no block. */
  native_plan_fold: { label: 'תוכנית: ימים מקופלים, והתוכנית בעמוד הריצה (אפליקציה)', defaultEnabled: true },
  /** a week or a post that may or may not be saved says so; off = the general texts. */
  native_clear_answers: { label: 'תוכן ותכנון: תשובה ברורה כשלא ידוע אם נשמר (אפליקציה)', defaultEnabled: true },
  /** the pages around a first Garmin / Strava connection; off = the pages before it. Pending members always have it. */
  native_connect_v2: { label: 'חיבורים: הסבר לפני חיבור Garmin או Strava ואפשרות לדחות (אפליקציה)', defaultEnabled: true },
  /** Garmin's own stylesheet on Garmin's own sign-in page; off = the page without it. */
  native_garmin_page_style: { label: 'חיבורים: דף הכניסה של Garmin בעיצוב של Garmin (אפליקציה)', defaultEnabled: true },
  /** Item 96: km are counted Sunday to Saturday, like the plan. Goes on for the whole club at once, only after the server
   *  answers `week=plan` (lib/week-choice.ts), on a Sunday morning, with club_numbers_activity_week off. The app and the website
   *  (lib/week-choice-client.ts) read it and send `week=plan`. The counts no request asks for read its club row
   *  (lib/week-choice-club.ts): the streak badges, an event's 8-week average, the AI coach. Off = Monday to Sunday. */
  native_week_sun_sat: { label: 'ק״מ שבועי מיום ראשון עד שבת (אפליקציה ואתר)', defaultEnabled: false },
  // The morning app of 24.12 (v40 1d0eaebbe, v36 459210b79, v47 8d979625e): six more it turns on by itself, and one it keeps off.
  /** the academy managers' weekly summary, read only; off = no row. */
  native_academy_manager_report: { label: 'אקדמיה: סיכום שבועי למנהלים (אפליקציה)', defaultEnabled: true },
  /** academy-only staff are told that the club's week is read only for them; off = no card. */
  native_academy_plan_note: { label: 'תכנון: הסבר לצוות האקדמיה על שבוע המועדון (אפליקציה)', defaultEnabled: true },
  /** whose pain reports are on the screen, in words; off = the words before it. Who sees what is decided by the routes. */
  native_pain_scope_words: { label: 'דיווחי כאב: של מי הדיווחים שבמסך (אפליקציה)', defaultEnabled: true },
  /** the unhandled count at the top of the academy list; off = no row. Shows nothing without `ask_coach_unhandled`. */
  native_unhandled_on_home: { label: 'אקדמיה: ״לא טופל״ בראש הרשימה (אפליקציה)', defaultEnabled: true },
  /** a clap or a feedback that did not go waits on the phone and says so; off = it is taken back. */
  native_waiting_to_send: { label: 'פיד: מה שלא נשלח מחכה בטלפון (אפליקציה)', defaultEnabled: true },
  /** from a message to one's own trainee to the private conversation; off = no line. Needs `academy_chat_send` too. */
  native_quiet_chat: { label: 'אקדמיה: מעבר מהודעה לשיחה הפרטית (אפליקציה)', defaultEnabled: true },
  /** a pace suggestion in the heat, inside the weather sheet. OFF, in the app too, until the coach approves the numbers. */
  native_weather_pace_hint: { label: 'מזג האוויר: הצעת קצב בחום (אפליקציה)', defaultEnabled: false },
  /** how many of last week's runs still wait for the coach, on the feedback list (v58 eb1849b20); off = the list without it. */
  native_queue_last_week: { label: 'משובים: ריצות מהשבוע שעבר שעוד מחכות (אפליקציה)', defaultEnabled: true },
  /** a workout is taken out of the club week builder, or added to an empty day (v54 0a1c89745); off = the builder before it. */
  native_plan_remove_workout: { label: 'תכנון: הסרה והוספה של אימון בשבוע המועדון (אפליקציה)', defaultEnabled: true },
  /** the phone's bold-text setting reaches the app's own font, and day columns wrap at large text (v70 ecfe73c72); off = as before. */
  native_bold_text: { label: 'תצוגה: טקסט מודגש לפי הגדרת הטלפון (אפליקציה)', defaultEnabled: true },
  /** the runner's own runs in a week with no plan (v71 15271e049); off = the "no plan yet" card alone. */
  native_own_runs_no_plan: { label: 'מקצועי: הריצות שלי בשבוע בלי תוכנית (אפליקציה)', defaultEnabled: true },
  /** "…" on a step in the workout editor: move, remove, put back (app v75 9844e528a); off = steps can only be added. */
  native_plan_step_edit: { label: 'תכנון: להזיז ולהסיר שלב בעריכת אימון (אפליקציה)', defaultEnabled: true },
  /** the meeting point of a run together chosen on the map (app v87 16299ccf6); off = the club's spots only. */
  native_run_map_point: { label: 'ריצה ביחד: בחירת נקודת מפגש על המפה (אפליקציה)', defaultEnabled: true },
  /** a declined join request goes back to waiting, for ten minutes (R8-12, app v97 960b42f66); off = a decline stands. */
  native_undo_decline: { label: 'הרשמות: ביטול דחייה עד עשר דקות אחריה (אפליקציה)', defaultEnabled: true },
  /** the club builder asks before it replaces a per-pack week the website stored and nobody sent (app v102); off = it does not ask. */
  native_ask_unsent_week: { label: 'תכנון: שאלה לפני החלפת שבוע שמור שלא נשלח (אפליקציה)', defaultEnabled: true },
  /** "ביטול הפרסום" of a trainee's week, in the trainee's week editor (row 98). The workouts already on the watch stay there.
   *  Off in the app too, until the owner opens it. */
  native_trainee_take_back: { label: 'אקדמיה: ביטול פרסום של שבוע מתאמן (אפליקציה)', defaultEnabled: false },
  /** a coach whose review meets another coach's newer one is asked before it replaces it; off = it replaces it, as before. */
  native_review_newer: { label: 'אקדמיה: שאלה לפני שמשוב מחליף משוב של מאמן אחר (אפליקציה)', defaultEnabled: true },
  /** both academy workouts of a day, each with its own result (app v100, server S54); off = one workout a day, as before. */
  native_academy_same_day: { label: 'אקדמיה: שני אימונים ביום, ולכל אחד תוצאה משלו (אפליקציה)', defaultEnabled: true },
  /** an app left open overnight reads the week, the top of the feed and the trainee's home again (app v118); off = as before. */
  native_new_day_reread: { label: 'תצוגה: קריאה מחדש כשמתחיל יום חדש והאפליקציה פתוחה (אפליקציה)', defaultEnabled: true },
  /** the tab bar opens on the account's last known tabs and changes only at a quiet moment (item 171 A); off = every tab
   *  follows its own answer the moment it lands, as before. */
  native_tabs_remembered: { label: 'תצוגה: סרגל הלשוניות נפתח כמו בפעם הקודמת (אפליקציה)', defaultEnabled: true },
  /** a request to change pack that nobody answered yet is said after a restart too; off = only until the app closes. */
  native_pack_request_waiting: { label: 'הפרטים שלי: בקשה לעבור דבוקה שעוד מחכה לתשובה (אפליקציה)', defaultEnabled: true },
  /** the week's plan on the trainee's page in the academy segment, straight to the week page (item 145); off = the page as before. */
  native_academy_trainee_week_row: { label: 'אקדמיה: התוכנית של השבוע בעמוד המתאמן (אפליקציה)', defaultEnabled: true },
  /** "מחיקת הטיוטה" for a trainee's draft that was saved and not sent (item 168), only where the server says `mayDeleteDraft`.
   *  Off = no button, and the route (DELETE plan-builder/weeks/:week/draft) refuses too, also when this is not read. */
  native_coach_draft_delete: { label: 'אקדמיה: מחיקת טיוטה של שבוע מתאמן (אפליקציה)', defaultEnabled: true },
  /** the limitation from the intake form on the trainee's week page, for whoever may read it already (app v178); off = no line and no read. */
  native_trainee_limitation: { label: 'אקדמיה: המגבלה מהשאלון בעמוד השבוע של המתאמן (אפליקציה)', defaultEnabled: true },
  /** "מי מגיע" names everybody who is coming, for a runner too (item 137); off = the sheet as before. */
  native_who_is_coming_names: { label: 'אימון: השמות של כל מי שמגיע (אפליקציה)', defaultEnabled: true },
  /** a test invitation whose times passed, or a set test whose day ended, says so (app v129); off = as before. */
  native_test_invite_times: { label: 'אקדמיה: הזמנה לטסט שהמועדים שלה עברו אומרת את זה (אפליקציה)', defaultEnabled: true },
  /** the start hour, the last day, the distances and the number of places in the event form (app v137); off = the form and what it sends as before. */
  native_event_fields: { label: 'אירועים: שעה, יום אחרון, מרחקים ומספר מקומות בטופס האירוע (אפליקציה)', defaultEnabled: true },
  /** the watches still hold an earlier plan, and the coach and the runner are told (app v139); off = as before. */
  native_watch_earlier_plan: { label: 'תכנון: כשבשעונים עדיין הגרסה הקודמת, זה נאמר (אפליקציה)', defaultEnabled: true },
  /** an academy manager moves an academy trainee between packs (RR-23), only while capabilities answer `packs.move`; off = no button. */
  native_academy_pack_move: { label: 'אקדמיה: שינוי דבוקה של מתאמן בידי מנהל האקדמיה (אפליקציה)', defaultEnabled: true },
  /** the packs in numbers, with no names, for an academy manager (RR-24), only while capabilities answer `packs.view`; off = no row. */
  native_academy_packs_numbers: { label: 'אקדמיה: כל הדבוקות במספרים למנהל האקדמיה (אפליקציה)', defaultEnabled: true },
  /** the academy's levels under the packs in the planning screen (item 135); off = the three packs alone. */
  native_plan_academy_levels: { label: 'תכנון: רמות האקדמיה מתחת לדבוקות (אפליקציה)', defaultEnabled: true },
  /** the feed's filter lists each academy level (item 136), once GET /api/groups sends `academyBands`; off = one אקדמיה row. */
  native_feed_academy_levels: { label: 'פיד: סינון לפי רמה באקדמיה (אפליקציה)', defaultEnabled: true },
  /** a day the coach wrote as a range is shown and judged as one (item 134, app v153); off = one number, as before. */
  native_plan_range: { label: 'תכנון: יום שנכתב כטווח נמדד לפי שני הקצוות (אפליקציה)', defaultEnabled: true },
  /** one workout to a person, a pack, an academy level or everyone, from one page (item 141b); off = no entry to it. Off here
   * although newer builds have it on by themselves: builds before app d13834232 would open the older page. Opened later with a
   * row, when the app version with d13834232 or newer is on phones. */
  native_send_anyone: { label: 'תכנון: שליחת אימון לכל מי שבוחרים (אפליקציה)', defaultEnabled: false },
  /** the coach's week overview on the staff home (app v69); off in the app too, until the owner picks a design. */
  native_coach_week: { label: 'ניהול: תמונת השבוע של המאמן (אפליקציה)', defaultEnabled: false },
  /** 26.12 (W1): GET /api/coach/month-summary, the month of a pack, of the club's runners or of a coach's own trainees in numbers
   *  and rule-based insights, and the app's screen for it. Resolved for the CALLER; off = 404 and no door. */
  native_coach_month: { label: 'ניהול: סיכום חודשי למאמן (אפליקציה)', defaultEnabled: false },
  /** The coaches' ticket: the same page also from a pack's page and from the academy tools. In the app it changes nothing without
   *  `native_coach_month`, and the route and its rules are the same. Off = the one door on the staff home. */
  native_coach_month_doors: { label: 'ניהול: קיצור לסיכום החודשי מהדבוקה ומהאקדמיה (אפליקציה)', defaultEnabled: false },
  /** 26.12 (R160): the same page for one week (Sunday to Saturday), GET /api/coach/month-summary?week=, and the week/month choice at its
   *  top in the app. Works without the month too. Resolved for the CALLER; off = 404 for a week and no choice. Sends nothing. */
  native_coach_week_summary: { label: 'ניהול: סיכום שבועי למאמן (אפליקציה)', defaultEnabled: false },
  /** 26.12 (W2): GET /api/month-story, the runner's own month as data for a story. No screen reads it yet: its drawing comes first. */
  runner_month_story: { label: 'סיפור החודש של הרץ: הנתונים בלבד, עדיין בלי מסך', defaultEnabled: false },
  /** R168: GET /api/load-sleep, the caller's own last seven days against their usual, longest run and sleep. Off = 404. */
  own_load_sleep: { label: 'פרופיל: עומס ושינה, הנתונים של כל אחד על עצמו', defaultEnabled: false },
  /** R168: the card for it on the person's own profile (app). Draws nothing without `own_load_sleep`. */
  native_own_load_sleep: { label: 'פרופיל: כרטיס עומס ושינה (אפליקציה)', defaultEnabled: false },
  /** 156c: form, with fitness and fatigue one tap away, on the same card, for the academy's runners about themselves. The same key in the
   *  app and in GET /api/load-sleep (`form`). Draws nothing without the two above. Off = no `form` in the answer. */
  native_own_load_form: { label: 'פרופיל: רעננות, כושר ועייפות בכרטיס העומס, לאקדמיה (אפליקציה)', defaultEnabled: false },
  /** 26.12 (R160): the app's row "הסיכום החודשי שלך" on the own profile and its five pages. Also needs `runner_month_story`: no answer
   *  = no row. Reads the caller's own month only. Off = nothing. */
  native_month_story: { label: 'פרופיל: הסיכום החודשי שלך, חמישה עמודים (אפליקציה)', defaultEnabled: false },
  /** 28.12 (item 151): on a day of a runner's month, the coach reads the plan and the run side by side: distance, time and pace (app). The
   *  same key adds the times and paces to GET /api/coach/athlete/[id]/month; an academy trainee's month has them already. Off = that
   *  answer and the day's card as they were. */
  native_month_plan_vs_run: { label: 'צוות: בחודש של רץ או מתאמן, התוכנית והריצה זו לצד זו ביום שרצו בו (אפליקציה)', defaultEnabled: false },
  /** the app offers a move into or out of the academy to every staff member, not the managers only; off until the owner answers. */
  native_academy_move_staff: { label: 'אקדמיה: העברה לאקדמיה והוצאה ממנה לכל הצוות (אפליקציה)', defaultEnabled: false },
  /** what was sent for a day is an earlier version than the published one (app v152; server lib/watch/older-version.ts answers
   *  `olderVersion` / `olderDays` only for whoever has it on); off until the owner turns it on. */
  native_watch_older_version: { label: 'תכנון: אימון שנשלח בגרסה קודמת, זה נאמר (אפליקציה)', defaultEnabled: false },
  /** one coach added to several trainees at once, for an academy manager; off in the app too. */
  native_academy_coach_bulk: { label: 'אקדמיה: הוספת מאמן לכמה מתאמנים יחד (אפליקציה)', defaultEnabled: false },
  /** a send the server left for later (`waiting: true`, PR 589) is said as one, so nobody sends it twice (app v180); off = the words as before. */
  native_send_waiting: { label: 'התראות: שליחה שעוד מחכה, זה נאמר (אפליקציה)', defaultEnabled: true },
  /** a repeating notification skips one week, beside stopping the series (app v180). Needs PUT /api/notifications `skip_week` of
   * package 5; off in the app too until that is live, then a row opens it. */
  native_notif_skip_week: { label: 'התראות: דילוג על שבוע אחד בהתראה חוזרת (אפליקציה)', defaultEnabled: false },
  /** screens that failed to load read again by themselves when the connection is back; off = as before, only when the person asks. */
  native_back_online_reads: { label: 'קריאה חוזרת כשהחיבור חוזר: מסך שלא נטען נקרא שוב מעצמו (אפליקציה)', defaultEnabled: true },
  /** the card that connects a watch on the academy home, for somebody with no data source (item 151, app v249); off = no card. */
  native_academy_connect_card: { label: 'אקדמיה: כרטיס חיבור שעון בבית האקדמיה (אפליקציה)', defaultEnabled: true },
  /** עזרה ואודות without the "Powered by Strava" line at its end (item 157, app v250); off = the line is back. */
  native_help_no_strava_line: { label: 'עזרה ואודות: בלי שורת Strava בתחתית (אפליקציה)', defaultEnabled: true },
  /** no shoes anywhere in the app (item 157, owner 25.12), and no "replace your shoes" push while it is on (lib/shoes). The
   * pairs, their km and the shoe on each run stay as they are. Off (a row) = the shoes and their alert are back. */
  native_shoes_hidden: { label: 'נעליים: מוסתרות באפליקציה ובאתר, בלי התראת החלפה', defaultEnabled: true },
  /** the own track (pack, academy online or in the packs) under the name on the own profile (item 152, app v250); off = the pack alone. */
  native_own_track: { label: 'פרופיל: המסלול שלי מתחת לשם (אפליקציה)', defaultEnabled: true },
  /** the pack's button in "הדבוקות שלי" opens the one page "לשלוח אימון" (P-45); off = the pack's own sheet, as before. */
  native_pack_one_door: { label: 'הדבוקות שלי: שליחת אימון לדבוקה מהדף "לשלוח אימון" (אפליקציה)', defaultEnabled: true },
  /** the club's runs start at "מדרגות גורדון" (owner 25.12; app v288 ClubStart): said once where a club workout has no typed place, and
   *  the forecast's default place. Off = no place is said and the forecast is of פארק הירקון, as before. */
  native_gordon_start: { label: 'ריצות המועדון מתחילות במדרגות גורדון, אם המאמן לא כתב מקום אחר (אפליקציה)', defaultEnabled: true },
  /** Item 162 (app v320): club coaches and admins change the words of the question after a run, and the runner's page reads them
   *  (GET / PUT /api/feedback-question, which keeps its own gate). Open it together with `feedback_quality_hour`: only then does the push
   *  use the words. Off = the built-in words and no edit page, as in the app. */
  native_feedback_words: { label: 'השאלה אחרי ריצה: המאמנים משנים את המילים (אפליקציה)', defaultEnabled: false },
  /** Item 153 (app v320): the published week as text to copy for WhatsApp. The app sends nothing, and it opens no data that the same account
   *  cannot read today. OFF until one real paste was looked at. */
  native_week_text: { label: 'בונה התוכנית: השבוע שפורסם כטקסט לוואטסאפ, להעתקה (אפליקציה)', defaultEnabled: false },
  // 27.12: the app's "my week as text". The app reads GET /api/public/current-plan, which is unchanged; the switch only shows the row.
  native_my_week_text: { label: 'השבוע: תוכנית המועדון כטקסט להעתקה ולשיתוף, עם הקצבים של הדבוקה שלי (אפליקציה)', defaultEnabled: false },
  // 27.12, WG-19 and WG-24: the app only. The rule is getDisplayWeekStart's: this week, and from Saturday 20:00 the next.
  native_plan_week_open: { label: 'תכנון: כל מסכי התכנון נפתחים על אותו שבוע (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/attendance-kept): attendance marks that did not reach the server stay on the coach's phone after the app is closed,
   *  and wait for "try again". Ids and marks, no names; they go with a sign-out. Nothing is sent by itself. OFF = in memory only, as before. */
  native_attendance_kept: { label: 'נוכחות: סימונים שלא נשלחו נשארים בטלפון גם אחרי סגירת האפליקציה (אפליקציה)', defaultEnabled: false },
  /** 26.12 (app c2/connect-card-1): a member from age 21 with neither Garmin nor Strava has a card at the top of the feed: one sentence, the two
   *  connect pages the app already has, and "not now" for a week on that phone. Nothing is sent. Needs `data_sources`; without
   *  `native_garmin_accepts_new` it offers Strava only. */
  native_connect_watch_card: { label: 'פיד: כרטיס חיבור למי שאין Garmin ואין Strava (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/settings-search): a search field on the app's settings page, over the rows that person already has. Reads and sends nothing. */
  native_settings_search: { label: 'הגדרות: חיפוש בתוך מסך ההגדרות (אפליקציה)', defaultEnabled: false },
  /** 27.12, R159 (app post-launch/run-file): on my own run, a row that hands me the run's route file (GPX). GET /api/activities/gpx?built=1 makes
   *  it from the run's points, without the first and last 200 m, the runner's hidden areas and
   *  hours. The runner only. Needs `route_area_cut` (and ROUTE_AREA_KEY): without it every ask is 503, no file. Off = no row, and no file is made. */
  native_run_file: { label: 'דף הריצה: קובץ המסלול (GPX) של הריצה שלי (אפליקציה)', defaultEnabled: false },
  /** 27.12, G-26 (app post-launch/week-saved-first): on a cold opening the week saved on the phone today shows at once, and a placeholder stays
   *  only for what is not saved there. Read by the app only; no route changes. Off = the page waits for the week's read. */
  native_week_saved_at_once: { label: 'השבוע: בפתיחה מחדש השבוע השמור מופיע מיד (אפליקציה)', defaultEnabled: false },
  /** Connecting a Strava account that is on another member's row: the app says so, in place of "Strava did not approve, try again".
   *  The server sends `reason=strava_in_use` to the app only while this is on. It never says whose row. */
  native_strava_in_use: { label: 'חיבור Strava: מילים ברורות כשחשבון ה-Strava כבר מחובר לחשבון אחר (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/back-stays-1): an inbox row about a club page or a page of the member's own opens over the inbox, and Back returns
   *  to the row. Also: workouts sent to you, shoes, the week story, the weekly summary editor, the pack page and another week's plan.
   *  The same screens behind the same switches, so nobody sees anything new. Off = the row closes the inbox, as before. */
  native_inbox_keeps_place: { label: 'התראות: שורה נפתחת מעל ההתראות, וחזרה מחזירה אליהן (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/ask-day-1): a workout whose day could not be read from a plan file (its name has the words of lib/plans/bad-day)
   *  asks for the day in its row, in the club's builder and in a trainee's week. Off = the words stay in the name, as before. */
  native_plan_ask_day: { label: 'בניית תוכנית: אימון שהיום שלו לא נקרא מהקובץ שואל באיזה יום (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/push-offer-1, question 61): one offer to turn notifications on, for an active member whose iPhone was never asked: from the second opening of the app, once per phone; iOS asks only after "yes". Off = nothing is shown, marked or counted. */
  native_push_offer_existing: { label: 'התראות: הצעה אחת להפעיל, לחבר מועדון שהאייפון שלו עוד לא נשאל (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/open-once-1): one opening asks `auth/me?setup=1` once and not twice; the second reader waits for the answer on its way. Same person and token, nothing is kept. Off = two asks, as before. */
  native_open_once: { label: 'פתיחת האפליקציה: שאלה אחת לשרת על החשבון במקום שתיים (אפליקציה)', defaultEnabled: false },
  /** 27.12: the bell keeps a count the server confirmed for a minute, not 2 seconds; a push, the inbox, a return to the app and a mark end it.
   *  Opens only with an app that has get-memo-safe (app post-launch/get-memo-safe-1). Off = every screen's bell asks again, as before. */
  native_bell_window: { label: 'התראות: המספר על הפעמון נשמר לדקה ולא נשאל שוב בכל מסך (אפליקציה)', defaultEnabled: false },
  /** 27.12: the whole workout and a send to the watch from the day's card, for a pro runner. Off = the card as before. */
  native_pro_day_actions: { label: 'מקצועי: האימון המלא ושליחה לשעון מכרטיס היום (אפליקציה)', defaultEnabled: false },
  /** 27.12: the run screen's own name change, pack, coach's feedback, all numbers and all comments. Off = the screen as before. */
  native_run_page_more: { label: 'מסך הריצה: שינוי שם, דבוקה, משוב המאמן, כל הנתונים וכל התגובות (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/deletion-ask-again): the page of an open deletion request can offer the form again, when GET api/account/delete-request
   *  says `canAskAgain`. The server sends that only with this on, for the person who asks. With it on, asking again (the website too) answers an
   *  error when it reached nobody. Off = the page and the answers as before. */
  native_deletion_ask_again: { label: 'הגדרות › מחיקת החשבון: שליחה נוספת של בקשה פתוחה, כשאפשר (אפליקציה)', defaultEnabled: false },
  /** 27.12 (app post-launch/notice-doors): the quality workout's notifications (`story_editor`, `quality_session`) open that page, to read only,
   *  for a session editor who is not staff. GET api/quality-session already answers them. Off = the inbox, as before. Waits for the owner. */
  native_quality_session_editor_page: { label: 'אימון איכות: ההתראה פותחת את העמוד, לקריאה, גם למי שמשתף ואינו בצוות (אפליקציה)', defaultEnabled: false },
  /** the app's strength library: exercises by body area, tags, and the video plays inside the app (app c2/v286-strength-library).
   *  Off = the screens before it, where native_inapp_video decides how a video opens. */
  native_strength_library: { label: 'ספריית הכוח: תרגילים לפי אזור, תוויות וסרטון בתוך האפליקציה', defaultEnabled: true },
  /** N-STRENGTH: a planned strength workout is also shown as a few short sessions by kind, each a list of the app library's own exercises
   *  (app; no route reads it, nothing is saved or sent). Works only with native_strength_library. Waits for the drawing's approval. Off = as before. */
  native_strength_split: { label: 'אימון כוח מהתוכנית גם ככמה אימונים קצרים לפי סוג (אפליקציה)', defaultEnabled: false },
  /** Declining a join request in the app: five reasons to choose from (`reasonCode`, lib/signup-decisions). Off = the free words as before. */
  native_decline_reasons: { label: 'דחיית בקשת הצטרפות: בחירת סיבה מרשימה (אפליקציה)', defaultEnabled: true },
  /** R6-07 "ביטול האירוע": staff mark an event as cancelled and whoever is registered or waiting is told, once, after the number and the
   *  words were shown. The route (api/events/:id/cancel) asks the same switch. It sends messages to people: OFF until the owner opens
   *  it, and only when the new app version is on most phones: 46.25 and older show a cancelled event as on, with "אגיע". An event
   *  that was cancelled stays marked when this is turned off again. */
  native_event_cancel: { label: 'אירועים: ביטול אירוע עם הודעה למי שנרשם', defaultEnabled: false },
  /** R48-01, the app's one-day session form: "לנסות על השעון שלי" puts the saved session, also one that is not published, on the
   *  Garmin watch of whoever presses and of nobody else, named "ניסיון · …" (POST api/day-session/watch/try). It writes no
   *  delivery, so no status counts it and the coach's own workout of that day stays. Off = the route is not there. */
  native_watch_try_own: { label: 'אימון ליום אחד: לנסות על השעון שלי לפני שהמועדון רואה', defaultEnabled: false },
  /** The app's club week builder: a plan file that left this phone is not sent again while the list of readings cannot be read, and the
   *  push that a reading ended opens that reading (P-15, app v297). Off = it is sent again, and the push opens the first screen. */
  native_plan_no_second_reading: { label: 'בונה התוכנית: קובץ שנשלח לא נקרא פעמיים, וההתראה פותחת את הקריאה (אפליקציה)', defaultEnabled: true },
  /** One line in the same builder when the dates in the file, photo or text are of another week; it never stops anything (P-16, app
   *  v297). Off = no line, and the dates are not read. */
  native_plan_file_dates: { label: 'בונה התוכנית: שורה כשהתאריכים בקובץ הם של שבוע אחר (אפליקציה)', defaultEnabled: true },
  /** The app's club week builder: the page itself with zoom beside what was read, a second photo that fills only the missing days, last
   *  week's days before it is copied, and a workout from the library in "לשלוח אימון" (P-07, P-14, P-18, P-44, app v313). Off = as before. */
  native_plan_reading: { label: 'בונה התוכנית: הדף עצמו ליד מה שנקרא, השלמת ימים מצילום נוסף ואימון מהספר (אפליקציה)', defaultEnabled: true },
  /** A workout's page in the library: add it to a day of the club's week, for whoever has the library in the planner (P-46, app v297).
   *  Off = the page as before. */
  native_library_add_to_week: { label: 'ספריית האימונים: הוספת אימון ליום בתוכנית השבוע (אפליקציה)', defaultEnabled: true },
  /** The app's side of plan_days_while_reading: the page of a reading lists the days that were read so far (P-13, app v311).
   *  Needs it to have anything to show. OFF until its pictures were seen. */
  native_plan_days_so_far: { label: 'בונה התוכנית: להציג את הימים שכבר נקראו בזמן הקריאה (אפליקציה)', defaultEnabled: false },
  /** The same builder: the push that a reading ended opens the reading it names, and the same photo picked again joins its reading (P-15, PR 926). App only, no route reads it. Off = as before. */
  native_plan_same_reading: { label: 'בונה התוכנית: ההתראה פותחת את הקריאה שלה, ואותו צילום לא נקרא שוב (אפליקציה)', defaultEnabled: false },
  /** The same builder: a file, photo or text with the dates of one other week is asked about before its days go in (P-16, PR 927). App only, no route reads it. Works only with native_club_plan_guard. Off = as before. */
  native_plan_file_week: { label: 'בונה התוכנית: לשאול לפני שמכניסים קובץ של שבוע אחר (אפליקציה)', defaultEnabled: false },
  /** A run together's page: add it to the phone's own calendar (app v307). Off = no row. */
  native_run_calendar: { label: 'רצים ביחד: הוספת ריצה ליומן של הטלפון (אפליקציה)', defaultEnabled: true },
  /** Management, planning tools: the row that opens the daily summary's page, for whoever `quality_summary_page` is on for (app
   *  v307). Off = no row; the page and its push are as before. */
  native_daily_summary_row: { label: 'ניהול: שורת "סיכום יומי" בכלי התכנון (אפליקציה)', defaultEnabled: true },
  /** The event editor: delete the event, after a question with the number of registrations (app v307). OFF by default, as in
   *  the app: it deletes for good. Off = no button; DELETE
   *  /api/events/:id keeps its own check. */
  native_event_delete: { label: 'עריכת אירוע: מחיקת האירוע (אפליקציה)', defaultEnabled: false },
  /** The photos page: the day's "publish by themselves" switch, for content level photos 3 (app v307). OFF by default, as in
   *  the app: it sends to the whole club. Off = no switch in the app;
   *  a day that was set to publish still does. */
  native_photos_auto_publish: { label: 'תמונות: המתג "לפרסם לבד כשעולות תמונות" (אפליקציה)', defaultEnabled: false },
  /** An event's page: add the event to the phone's own calendar. OFF until its pictures were seen. */
  native_event_calendar: { label: 'אירועים: הוספת אירוע ליומן הטלפון (אפליקציה)', defaultEnabled: false },
  /** The planner's workout editor: the step card, where every step of a repeat has its own type, amount, pace and note (row 43, app
   *  v312). Off = the card as before. */
  native_plan_step_card: { label: 'תכנון: כרטיס השלב בעריכת אימון (אפליקציה)', defaultEnabled: true },
  /** The club's week built from the workout book and by hand, in the planner (row 44, app v312). The book itself stays with whoever has
   *  `workout_library`. Off = the planner as before. */
  native_plan_from_book: { label: 'תכנון: בניית השבוע מספר האימונים וביד (אפליקציה)', defaultEnabled: true },
  /** The club tab in five sub-tabs: numbers, records, events, photos, benefits (item 154). OFF until the owner decides, as in the app. */
  native_club_tabs: { label: 'לשונית המועדון: חמש לשוניות משנה (אפליקציה)', defaultEnabled: false },
  /** The club tab's "numbers": one's own place first, then the km of the club, packs 1 to 3 against the academy's tracks, and the busy days, for the
   *  week or a month (GET /api/club/numbers, which does not read it). Needs native_club_tabs. Admin-only. Off = the page as before. */
  native_club_numbers: { label: 'המועדון › מספרים: המקום שלי, בוגרת מול אקדמיה וימים עמוסים (אפליקציה)', defaultEnabled: false },
  /** The professional tab in four sub-tabs: plan, strength, nutrition, content (item 155). Needs native_pro_tab. OFF until the owner decides. */
  native_pro_four_tabs: { label: 'הלשונית המקצועית: ארבע לשוניות משנה (אפליקציה)', defaultEnabled: false },
  /** R140: summaries and posters in the professional tab (`FeatureKey.whitePapers`). GET / POST / DELETE /api/pro/white-papers ask the
   *  same key, so the app's section and the route open together. EXPOSURE: members read what an admin published for them there, and
   *  nothing else of content_items. Off = 404 on all three. OFF until the owner decides; needs migration 421. */
  native_white_papers: { label: 'מקצועי: סיכומים ופוסטרים לקריאה', defaultEnabled: false },
  /** With native_white_papers: PDF files too. Off = images only: a PDF upload is refused and PDF items are not listed. */
  pro_white_papers_pdf: { label: 'מקצועי: סיכומים גם כקובצי PDF', defaultEnabled: false },
  /** The professional management shows one group at a time: runners, teams, online, under-21 (items 158 + 143). It opens no data that the
   *  same account cannot read today. OFF until the owner decides. */
  native_mgmt_one_group: { label: 'ניהול: ניהול מקצועי מציג קבוצה אחת בכל פעם (אפליקציה)', defaultEnabled: false },
  /** The first page of ניהול in two tabs, מקצועי and מועדון, with a search for a person or an action. App only, no route reads it. While it is on,
   *  `native_mgmt_one_group` has nothing to draw. Admin-only. Off = the page as before. */
  native_mgmt_two_tabs: { label: 'ניהול: שני טאבים, מקצועי ומועדון, עם חיפוש אדם או פעולה (אפליקציה)', defaultEnabled: false },
  /** ניהול › תוכן as a page of its own with the polls on it: written on the card the members get, shown before it goes out, and with a choice of who
   *  gets the additional notification. App only, no route reads it; who may publish is unchanged. Needs native_mgmt_two_tabs. Off = the page as before. */
  native_polls_page: { label: 'ניהול: עמוד תוכן עם יצירת סקרים על הכרטיס עצמו (אפליקציה)', defaultEnabled: false },
  /** The card of an academy applicant in the quiet look: WhatsApp and a call, the next step, and for the academy manager and admins the track and
   *  the level. App only; the writes have their own gate (api/academy/candidates, `canPlace`). Admin-only. Off = the page as before. */
  native_mgmt_applicant_card: { label: 'ניהול: הכרטיס החדש של מי שנרשם לאקדמיה (אפליקציה)', defaultEnabled: false },
  /** The feed's filter is one choice of three: the whole club, my pack, favorites (item 173, app c2/v317-feed-filter). Each part only narrows
   *  the feed this account reads today. OFF until the owner decides, as in the app. */
  native_feed_filter_simple: { label: 'הפיד: בחירה אחת מתוך שלוש: כל המועדון, הדבוקה שלי, מועדפים (אפליקציה)', defaultEnabled: false },
  /** R5: the feed narrowed to one academy level ("רמה N"), for STAFF only (lib/academy/feed-levels.ts): GET /api/groups `academyBands` and
   *  GET /api/feed?squad=band:<id>. Resolved for the CALLER; a trainee gets nothing from it even when it is on for them. Off = no level is
   *  listed and that filter is refused. In the app a level stands beside the three choices of native_feed_filter_simple too. */
  native_feed_levels_staff: { label: 'הפיד: סינון לפי רמה באקדמיה, לצוות בלבד (אפליקציה)', defaultEnabled: false },
  /** T-Tmy1jjfia: "התוכנית של השבוע" on the staff's runner card of an academy trainee, to the week page that ניהול › אקדמיה opens. The page
   *  keeps its own check (own trainees, or a manager). Off = the card as before. */
  native_runner_card_week_row: { label: 'ניהול: התוכנית של השבוע גם בכרטיס הרץ של מתאמן אקדמיה (אפליקציה)', defaultEnabled: false },
  /** 'ניהול מועדון', the screen of registrations (madregot-club-management-25-12): GET /api/admin/club-management and …/people, and the app's
   *  screen. Decided for the CALLER, admins only; what is inside still follows 'פניות' and who approves. Off = 404, and ניהול as before. */
  native_mgmt_club_management: { label: 'ניהול: מסך ההרשמות של ניהול מועדון, בלי מספרים קטנים (אפליקציה)', defaultEnabled: false },
  /** ניהול ← הרשאות ← מפה: who sees what and who is with whom, for admins only (rows 20 and 23, app v322, GET /api/admin/access/map).
   *  Read only: it opens nothing to anybody. OFF until the owner decides; the route answers 404 while it is off. */
  native_mgmt_access_map: { label: 'ניהול: מפת ההרשאות, מה רואים ומי עם מי (אפליקציה)', defaultEnabled: false },
  /** ניהול › אקדמיה › מי עם מי (item 170): who coaches whom and who leads each pack, for admins and academy managers (GET /api/org/overview).
   *  Read only, and only what these roles read today. OFF until the owner decides; the route answers 404 while it is off. */
  native_mgmt_org_overview: { label: 'ניהול: מי מאמן את מי ומי מוביל כל דבוקה, לקריאה בלבד (אפליקציה)', defaultEnabled: false },
  /** ניהול › תוכן: publish, change and remove the photo card made from a link (row 157). OFF until the owner decides, as in the app. */
  native_photo_link: { label: 'תוכן: קישור לתמונות מהאימון, לכרטיס בפיד (אפליקציה)', defaultEnabled: false },
  /** The six points of the app's look (row 24). OFF until the owner decides, as in the app. */
  native_look_six: { label: 'מראה: שש נקודות, כותרות, שיאים, רשימת הרצים, אקדמיה וריצה (אפליקציה)', defaultEnabled: false },
  /** Item 156: the profile as one page, as drawn on 25.12. In the app it changes nothing without `profile_v5`. Off = the profile of before. */
  native_profile_one_page: { label: 'פרופיל: עמוד אחד לפי השרטוט (אפליקציה)', defaultEnabled: false },
  /** W3: the runs tab of the own profile as a log by weeks. In the app it changes nothing without `profile_v5`. Off = the month view alone. */
  native_training_log: { label: 'פרופיל: יומן אימונים לפי שבועות (אפליקציה)', defaultEnabled: false },
  /** The planned and the run km of a past week, as one line in its plan card. In the app it changes nothing without `native_past_week_summary`. Off = the share alone. */
  native_week_vs_plan: { label: 'סיכום של שבוע קודם: שורה אחת עם הק״מ בתוכנית והק״מ שבוצעו (אפליקציה)', defaultEnabled: false },
  /** Ticket X1: a run that matched a planned workout is quality / long / easy by the plan, not by its title and km (GET /api/activities?include=plan_kind). Off = as before, and the app does not ask. */
  native_run_kind_from_plan: { label: 'פרופיל: סוג הריצה (איכות, ארוכה, קלה) לפי התוכנית (אפליקציה)', defaultEnabled: false },
  /** The same ticket on the website: the badge on the run page and in the list of runs says what the plan says of a run that matched it, to
   *  the runner and staff (GET /api/activities/details and /api/activities, include=plan_kind_web). A run with no match keeps the guess. Off = the guess for every run. */
  web_run_kind_from_plan: { label: 'דף הריצה ורשימת הריצות באתר: סוג הריצה (איכות, ארוכה, קלה) לפי התוכנית', defaultEnabled: false },
  /** The same ticket, for whoever has one of the two switches above on: a planned workout of 20 km or more that opens with a warm-up of two
   *  parts or more and whose steps are a quality session is quality, not long. The whole club; no km line moves. Off = long, by its km. */
  run_kind_warmup_parts: { label: 'סוג הריצה לפי התוכנית: אימון עם חימום בכמה חלקים הוא איכות גם מ־20 ק״מ', defaultEnabled: false },
  /** R8: "בניית שבוע" saves the week it built as the draft of each trainee chosen (POST /api/plan-builder/weeks/:week/begin), never over a week that is there. Off = the server refuses, and the app has no such row. */
  native_week_builder_save: { label: 'אקדמיה: "בניית שבוע" שומרת טיוטה לכל מתאמן שנבחר (אפליקציה)', defaultEnabled: false },
  /** A post, cheer, survey or circle that an approver refused goes back to its writer with the reason, to correct and send
   *  again (GET /api/admin/content/drafts/mine). Off = it is dropped, as before. Nothing new is sent to anybody. */
  native_draft_returned: { label: 'תוכן שלא אושר חוזר לכותב עם הסיבה (אפליקציה)', defaultEnabled: false },
  /** The academy's workout library in the app: a filter by who wrote the workout. Off = the list as before. */
  native_library_author_filter: { label: 'אקדמיה: סינון ספר האימונים לפי מי שכתב (אפליקציה)', defaultEnabled: false },
  /** O-12: one page for browsing the workout book, with a shelf for the club's, the academy's and one's own (app; reads the two routes the
   *  pages of today read). It opens no shelf by itself: the club's still needs `workout_library`. Screens only. Off = the pages as before. */
  native_one_workout_book: { label: 'ספר האימונים: עמוד אחד עם מדפים, המועדון, האקדמיה ושלי (אפליקציה)', defaultEnabled: false },
  /** R159: on the last slide of my own birthday story, a button that makes a short video of it on the phone, for its share sheet (app; reads
   *  /api/birthday-year). Needs `birthday_year_card`. What is hidden in the settings is not in it. Off = the story as before. */
  native_birthday_video: { label: 'סיפור יום ההולדת: סרטון לסטורי, רק שלי (אפליקציה)', defaultEnabled: false },
  /** R159: the state of the runs from before Garmin was connected, on the data sources screen; staff also have a button that brings in their
   *  own (app; PATCH /api/garmin/sync-activities?mode=history, which asks who it is by itself). Off = the line inside the Garmin row. */
  native_older_garmin_runs: { label: 'שעון וסנכרון: מצב הריצות הישנות מ-Garmin (אפליקציה)', defaultEnabled: false },
  /** O-19a: one quiet line on the data sources screen for whoever has only one of Garmin and Strava: the other is recommended too (app).
   *  No new read, and nothing is sent. Off = no line. */
  native_connect_both_line: { label: 'שעון וסנכרון: שורה שמומלץ לחבר גם את Garmin וגם את Strava (אפליקציה)', defaultEnabled: false },
  /** The "choose a pack" card also in a week with no plan, for a club runner with no pack (app; no new read). Its words are true only while
   *  `watch_week_needs_pack` is on: the two are opened together. Off = the card only in a week with a plan. */
  native_choose_pack_no_plan: { label: 'השבוע: הכרטיס "עוד לא נבחרה דבוקה" גם בשבוע בלי תוכנית (אפליקציה; להפעיל יחד עם watch_week_needs_pack)', defaultEnabled: false },
  /** The "connect a watch" card in a week with no plan, for whoever connected no source (app; no new read). Never for staff, under 21, a
   *  staff member's look at somebody else's week, or a saved copy. The "choose a pack" card comes first and has its own switch. Off = no card. */
  native_first_week_connect: { label: 'השבוע: הכרטיס "חיבור שעון" בשבוע שאין בו תוכנית, למי שלא חיברו שום מקור (אפליקציה)', defaultEnabled: false },
  /** The home of the online trainees has the cards the other academy home has: short questions, tests, a pace update, the question after a run
   *  (that one needs `feedback_pain` too) and a chat row also without a coach. App only, no route reads it. Off = none of them. */
  native_online_home_more: { label: 'דף הבית של מתאמני ONLINE: שאלות קצרות, מבחנים, עדכון קצב, השאלה שאחרי ריצה, ושורת שיחה גם בלי מאמן (אפליקציה)', defaultEnabled: false },
  /** Chat, call, WhatsApp and a change of coach on two more pages of a trainee. The phone is shown only by what the server answers; the plan
   *  that is kept outside (`plan_kept_outside`) does not wait for it. App only, no route reads it. Off = no buttons, and the phone is not read. */
  native_trainee_contact_more: { label: 'ניהול › אקדמיה: שיחה, חיוג, וואטסאפ והחלפת מאמן בעמוד המתאמן ובחלון של מתאמן ONLINE (אפליקציה)', defaultEnabled: false },
  /** The "…" of a trainee is on their main page instead of the week page, in the packs' track and in the online one: the same rows, switches and
   *  permissions. The copy of a week is a button at the end of the week page. App only, no route reads it. Admin-only. Off = as before. */
  native_trainee_menu_page: { label: 'ניהול › אקדמיה: תפריט שלוש הנקודות של המתאמן בעמוד הראשי במקום בעמוד השבוע (אפליקציה)', defaultEnabled: false },
  /** Item 144 step 2, the coach's editor of one trainee's week, in both tracks: the ways to begin stand at the top of an empty week (a photo or
   *  a file, a text, the book, a copy of a week), and a workout from the book or from one typed line goes into the open draft. Nothing is saved,
   *  published or sent by it. App only, no route reads it. Off = the editor as before, and no new request. */
  native_trainee_week_ways: { label: 'עורך השבוע של מתאמן: "איך מתחילים?" בשבוע ריק, ואימון מהספר או משורה אחת, אל הטיוטה (אפליקציה)', defaultEnabled: false },
  /** R167: one share sheet for what the app already shares: one's own run, one's week, the pack's week as text, an event and a record. It asks where
   *  to first, and the preview shows what goes out. App only, no route reads it. Off = each share as before. */
  native_one_share_sheet: { label: 'שיתוף: גיליון אחד לכל מה שהאפליקציה משתפת, קודם לאן ואז תצוגה של מה שיוצא (אפליקציה)', defaultEnabled: false },
  /** The share of one's own run as one large picture: three looks to swipe between, a menu of backgrounds, a panel of details, and one button that
   *  opens the phone's share menu. App only, no route reads it. Works only where `native_one_share_sheet` is on. Admin-only. Off = as before. */
  native_share_simple: { label: 'שיתוף ריצה: תמונה אחת גדולה, רקע, פרטים וכפתור שיתוף אחד (אפליקציה)', defaultEnabled: false },
  /** 31.12: new screens that are in the app (builds 54 to 56) and had no row here, so nobody could open them. App only, no route reads them. A few
   *  need their base switch: `native_library_r3` needs `native_one_workout_book`, `native_postrun_v5` needs `native_postrun_sheet`, `native_profile_u21`
   *  needs `native_profile_one_page`, `native_club_flagship` needs `native_club_tabs`. Admin-only. Off = each screen as before. */
  native_new_look: { label: 'כל שאר מסכי החברים בשפה החדשה: פרופיל, שיאים, המועדון במספרים, אירועים, הגדרות, התראות והטבות (אפליקציה)', defaultEnabled: false },
  /** Firebase Remote Config over the app's switches: it may close any screen and open a few that are looks alone. App only, no route reads it. Off = the
   *  app never starts Firebase and nothing goes to Google. Admin-only. */
  native_outside_switches: { label: 'גרסאות: Firebase יכול לסגור כל מסך ולפתוח מסכים חדשים; כבוי = שום דבר לא נשלח ל-Google (אפליקציה)', defaultEnabled: false },
  /** One of the version's testers, per person. Opens nothing: the app only tells Firebase "tester" and not "member". Admin-only. */
  native_release_tester: { label: 'גרסאות: בודק או בודקת של גרסאות, לפי אדם; לא פותח שום מסך (אפליקציה)', defaultEnabled: false },
  /** 1.1.2027: the feed of design round 11. App only, no route reads it: same feed routes, same masking. Admin-only. Off = the feed as it was. */
  native_feed_new: { label: 'פיד חדש: רשימה אחת בלי לשוניות, מפות בצבע, ריצה משותפת בכרטיס אחד והודעות המועדון (אפליקציה)', defaultEnabled: false },
  /** 1.1.2027: the chat's new look. App only, no route reads it: who may write to whom and what is stored stay as they are. Admin-only. Off = the chat as it was. */
  native_chat_look: { label: 'הצאט בעיצוב החדש: פנים לכל שיחה, תמונת הפרופיל לפני הצבע, ומסך "למי כותבים?" לפי דבוקה (אפליקציה)', defaultEnabled: false },
  native_library_r3: { label: 'ספר האימונים: לפי סוג אימון, מיון אחד ושם מלא על כל כרטיס (אפליקציה)', defaultEnabled: false },
  /** 31.12: one planner for the club's week and for one trainee's, that asks first for whom. The old pages stay behind it. App only, no route reads it.
   *  A trainee's side also needs `native_trainee_week_editor`, `native_trainee_week_ways` and `native_trainee_plan_import`. Admin-only. Off = as before. */
  /** One planner (Ofer, 31.12): a week for one pack, for a level or a coach's trainees in the academy, and a copy of another trainee's week as
   *  a draft (docs/contracts/group-weeks.md). Asked for the signed-in coach. Off = those routes answer 404 and the app doesn't offer them. */
  group_weeks: { label: 'מתכנן אחד: שבוע לדבוקה אחת או לקבוצה באקדמיה, והעתקת שבוע ממתאמן אחר', defaultEnabled: false },
  native_one_planner: { label: 'מתכנן אחד לכולם: קודם למי השבוע, ואז אותם עמודים למועדון ולמתאמן (אפליקציה)', defaultEnabled: false },
  native_run_lane: { label: 'עמוד ריצה: תכנון מול ביצוע, כל חזרה בעמודה של היעד שלה (אפליקציה)', defaultEnabled: false },
  native_entry_tour: { label: 'סיור בכניסה הראשונה לאפליקציה (אפליקציה)', defaultEnabled: false },
  native_profile_setup: { label: 'מקצועי: כרטיס למה שחסר בפרופיל ובחיבור (אפליקציה)', defaultEnabled: false },
  native_member_card_more: { label: 'כרטיס חבר: המידע הנוסף על רץ מהמועדון (אפליקציה)', defaultEnabled: false },
  native_today_v28g: { label: 'היום: הכרטיס של אימון שבוצע, עם טבעת ההתאמה לתוכנית (אפליקציה)', defaultEnabled: false },
  native_day_detail_r17: { label: 'פירוט היום: האימון כמדרגות, גובה לפי מאמץ ורוחב לפי אורך (אפליקציה)', defaultEnabled: false },
  native_pro_subtabs_r4: { label: 'מקצועי: הלשוניות הפנימיות עם קו מתחת לנבחרת (אפליקציה)', defaultEnabled: false },
  native_postrun_sheet: { label: 'אחרי ריצה: "איך היה?" בשני שלבים (אפליקציה)', defaultEnabled: false },
  native_postrun_v5: { label: 'אחרי ריצה: סימון השלב, מי רואה ומה קורה עכשיו (אפליקציה)', defaultEnabled: false },
  native_report_sheet_v28b: { label: 'דיווח: פציעה, לא רצתי וריצה בלי שעון בגיליון אחד (אפליקציה)', defaultEnabled: false },
  native_pain_followup_r8: { label: 'הדיווחים שלי: שורות בכרטיסים, ומי רואה אותם (אפליקציה)', defaultEnabled: false },
  native_comments_r8: { label: 'תגובות בפיד: המצב שבו עוד אין תגובות (אפליקציה)', defaultEnabled: false },
  native_feed_v13: { label: 'פיד: כרטיסי ריצה בלבד (אפליקציה)', defaultEnabled: false },
  native_share_run_r15: { label: 'שיתוף ריצה: חלק נפרד לקצב, מוצג או מוסתר (אפליקציה)', defaultEnabled: false },
  native_profile_u21: { label: 'הפרופיל שלי: ריבועי השיאים, וציר בצד שמאל של הגרפים (אפליקציה)', defaultEnabled: false },
  native_my_data: { label: 'פרופיל: "הנתונים שלי", דופק במנוחה, גובה ומשקל (אפליקציה)', defaultEnabled: false },
  native_sleep_nights: { label: 'פרופיל: שינה, 7 לילות, לילה אחר לילה (אפליקציה)', defaultEnabled: false },
  native_teammate_r15: { label: 'עמוד של חבר: קו הממוצע בגרף השבועי, עם המספר שלו (אפליקציה)', defaultEnabled: false },
  native_club_flagship: { label: 'מועדון: המספרים, ק״מ המועדון והדבוקות בעמודות (אפליקציה)', defaultEnabled: false },
  native_event_flagship: { label: 'עמוד אירוע: תמונה, כרטיס, מתי ואיפה, ולוח הזמנים של היום (אפליקציה)', defaultEnabled: false },
  native_event_editor_r19: { label: 'עריכת אירוע: תמונת האירוע, החלפה ובחירה מהספרייה (אפליקציה)', defaultEnabled: false },
  native_sponsors_r5: { label: 'הטבות: קישור לשותף, בלי קוד ובלי הוראות מימוש (אפליקציה)', defaultEnabled: false },
  native_notifications_v4: { label: 'התראות: רשימה עם שעות השקט והכניסה להגדרות בתחתית (אפליקציה)', defaultEnabled: false },
  native_connections_flagship: { label: 'השעון והחיבורים: כרטיס ל-Garmin וכרטיס ל-Strava, והדרך של התוכנית לשעון (אפליקציה)', defaultEnabled: false },
  native_strava_connected_r2: { label: 'חיבורים: עמוד של Strava מחובר (אפליקציה)', defaultEnabled: false },
  native_connect_staff_hint: { label: 'חיבור שנכשל: אפשר לפנות לצוות המועדון (אפליקציה)', defaultEnabled: false },
  native_settings_r5: { label: 'הגדרות: פרטיות בטבלה, היסטוריית שיאים ומצבי קורא ה-PDF (אפליקציה)', defaultEnabled: false },
  native_settings_hub_r20: { label: 'הגדרות: שלושה ריבועים למעלה, Garmin, Strava והתראות (אפליקציה)', defaultEnabled: false },
  native_settings_personal_read: { label: 'הגדרות: הפרטים האישיים לקריאה, עם כפתור עריכה (אפליקציה)', defaultEnabled: false },
  native_settings_signout_sheet: { label: 'הגדרות: גיליון ליציאה מהחשבון (אפליקציה)', defaultEnabled: false },
  native_help_about_r3: { label: 'עזרה ואודות: כותרת אחת וקבוצה "צריך עזרה?" (אפליקציה)', defaultEnabled: false },
  native_edge_states_r10: { label: 'השרת לא זמין, חשבון מושהה וצפייה בלבד: בתוך המסגרת של האפליקציה (אפליקציה)', defaultEnabled: false },
  native_academy_home_order: { label: 'בית המתאמן באקדמיה: קודם היום, ואחריו הבקשות מהמאמן (אפליקציה)', defaultEnabled: false },
  native_coach_shell_r14: { label: 'מסך המאמן: מצבים ריקים ושורות פציעה והפסקה בעמוד הרץ (אפליקציה)', defaultEnabled: false },
  /** A manager (admin or super user) shares any runner's run, with no name and no picture of the runner on it: GET /api/activities/[id]/share
   *  (lib/share/manager-run.ts). What the runner hid stays hidden. Per caller, admin-only to switch. The app reads this same key. Off = 404. */
  manager_share_run: { label: 'שיתוף ריצה של כל אחד על ידי מנהל, בלי שם ובלי תמונה', defaultEnabled: false },
  /** Ticket 162: in the share sheet of one's own run, a stat that the run's post hides says so and leads to a page with the switches of that one
   *  post. There the runner changes what this run shows the club (PATCH /api/feed/items/[id] `hiddenFields`, as before). Never another's run.
   *  App only, no route reads it. Needs `native_run_share`. Off = no such page. */
  native_share_hidden_door: { label: 'שיתוף ריצה: מנתון שמוסתר בפיד לעמוד "מה מוצג בפיד" של אותה ריצה (אפליקציה)', defaultEnabled: false },
  /** Ticket 163: the workout of a day on the "Pro" page and on the day's page of the full plan is drawn with the same lines, step by step. The same
   *  answers of the server, only shown whole. App only, no route reads it. Off = both pages as before. */
  native_plan_detail: { label: 'מקצועי: האימון שלב אחר שלב, באותן שורות כמו בתוכנית המלאה (אפליקציה)', defaultEnabled: false },
  /** A trainee's week page: a row for an open pain report, only for whoever has that report in their own waiting list, and the limitation as a
   *  quiet note with who wrote it and when. App only, no route reads it. Off = no pain row and no read; the limitation is one line, as before. */
  native_trainee_health_rows: { label: 'עמוד השבוע של מתאמן: שורה לדיווח כאב פתוח, והמגבלה כהערה שקטה עם מי רשם ומתי (אפליקציה)', defaultEnabled: false },
  /** A messages button beside the bell on every tab, with the number of unread messages. It opens one list: "a question to the coach" first (it
   *  then leaves the header of the professional tab), the chats, the talk with the coach, and an academy coach's talks with trainees. Each
   *  conversation still needs its own switch; nobody under 21, and nobody without a conversation, gets it. App only, no route reads it. Off =
   *  nothing is read and nothing moves. */
  native_messages_by_bell: { label: 'ליד הפעמון, בכל לשונית: כפתור הודעות עם מספר ההודעות שלא נקראו, ורשימה אחת של כל השיחות (אפליקציה)', defaultEnabled: false },
  /** The pen on that list: "a new message" opens a sheet of whom to write to (the coach, an academy coach's own trainees, the member's own
   *  group chats) and a choice opens that conversation. It opens nothing that the list does not. App only, no route reads it. Works only with
   *  native_messages_by_bell. Off = the list without the pen. */
  native_messages_new: { label: 'הודעות: כפתור "הודעה חדשה" ובחירה למי כותבים (אפליקציה)', defaultEnabled: false },
  /** Private conversations between two members (owner, 31.12: every member to every member), with block and report. The server holds it for BOTH
   *  people (lib/member-chat): whoever has it off is not listed and cannot be written to. Nobody under 21, and nobody whose birth date is not known.
   *  Needs migration 471 (503 before it). Off = the routes answer 404 and the app shows nothing new. */
  native_member_chat: { label: 'הודעות: שיחה פרטית עם כל חבר במועדון, עם חסימה ודיווח (אפליקציה)', defaultEnabled: false },
  /** Item 143, on the staff's screens alone: one set of words for a send to the watches ("נשלח", "ממתין לאייפון", "לא נשלח", "עוד לא ידוע") with one
   *  result line, and after a club week's send a page with everybody's name that updates by itself and sends again only to whoever did not get it.
   *  App only, no route reads it: what a send answers is the same with it. Off = the words and the screens as before. */
  native_watch_send_words: { label: 'שליחה לשעונים, במסכי הצוות: מילים אחידות, ועמוד עם מי שקיבלו ומי שלא אחרי שליחת השבוע (אפליקציה)', defaultEnabled: false },
  /** Item 143.4: publishing a week that is already out also sends the change to the watch, for one trainee (the days are `watchSendDays` of
   *  api/plan-builder/weeks) and for the club, with "without the watch" under the button. App only, no route reads it. Admin-only: it sends to
   *  people's watches. Off = as before. */
  native_watch_fix_send: { label: 'פרסום של שינוי בשבוע שכבר יצא שולח אותו גם לשעון, עם "בלי שעון" מתחת לכפתור (אפליקציה)', defaultEnabled: false },
  /** Item 143.5: the academy's watches page sends the saved week to everybody it is ready for, with one button (POST api/academy/dispatch/resend,
   *  one after another). Open only on a server that has `partOfMany` there (this one or later), otherwise each trainee is told at once.
   *  On the server it opens `weekDraft` of every trainee on GET api/academy/members, and nothing else. Admin-only: it sends to people's watches.
   *  Off = the list of names, as before. */
  native_watch_send_ready: { label: 'אקדמיה, "השבוע בשעונים": שליחת השבוע השמור בכפתור אחד לכל מי שהוא מוכן בשבילם (אפליקציה)', defaultEnabled: false },
  /** P-44: in "לשלוח אימון" a workout from the book can be changed before it is sent; the book is not changed. App only, no route reads it. Works only with native_send_anyone. Off = as before. */
  native_send_from_book: { label: 'לשלוח אימון: עריכת אימון מתוך הספר לפני השליחה (אפליקציה)', defaultEnabled: false },
  /** P-45: a pack's send button opens "לשלוח אימון" itself with the pack chosen. App only, no route reads it. Keep OFF until that page can also send a second workout on a day that already has a club session. Works only with native_send_anyone. Off = the pack's own page. */
  native_pack_send_one_page: { label: 'דבוקות: כפתור השליחה פותח את "לשלוח אימון" עם הדבוקה מסומנת (אפליקציה)', defaultEnabled: false },
  /** An off switch: the app's week builder says when somebody else saved the week meanwhile (PUT /api/plan-builder/weeks/:week with `draftVersion`). App only, no route reads it. Off = as before. */
  native_draft_version: { label: 'בניית שבוע: אזהרה כשמישהו אחר שמר את השבוע בינתיים (אפליקציה)', defaultEnabled: true },
  /** An off switch: the records card on the trainee's page in the academy area. App only, no route reads it. Off = no card. */
  native_trainee_records: { label: 'אקדמיה: כרטיס השיאים בעמוד המתאמן (אפליקציה)', defaultEnabled: true },
  /** An off switch: one academy trainee's week from a photo, a PDF or a text, for whoever may plan that trainee. It is checked on its own page and
   *  fills the open draft; it saves, publishes and sends nothing. App only, no route reads it. Off = no such button. */
  native_trainee_plan_import: { label: 'אקדמיה: מילוי השבוע של מתאמן מתמונה, מ־PDF או מטקסט, לתוך הטיוטה (אפליקציה)', defaultEnabled: true },
  /** turned round: ON hides the grey "U21, בקרוב" option before sign-up (item 150, app v250). Off = it is shown, as in the app. */
  native_u21_soon_hidden: { label: 'לפני הרשמה: להסתיר את U21 האפור עם "בקרוב" (אפליקציה)', defaultEnabled: false },
  /** 'פניות' (owner, 25.12, Q9): who may open GET /api/admin/leads. A list of people, one row each: see PERSONAL_FEATURES.
   *  What a person on it sees still follows their role (lib/admin/inquiries-access.ts). No rows = closed for everyone. */
  inquiries_access: { label: 'פניות: מי רואה את הרשימה (לפי אדם בלבד)', defaultEnabled: false },
  /** a day's photo folder takes uploads until 15:00 the next day; from then its link is for viewing (lib/quality-session/folder-close.ts).
   *  One switch for the club: only the club row counts. Off = the link stays as it was made.
   *  Before it goes on: check that the parent folder's own link is not open for editing. A day's folder stays open through it. */
  photo_folder_closes: { label: 'תיקיות התמונות: מ-15:00 למחרת הקישור לצפייה בלבד (כל המועדון; לפני שמדליקים: לבדוק את הקישור של תיקיית האב)', defaultEnabled: false },
  /** who waits to be let in has no name, mail or picture on the staff's lists of people, but for whoever decides or is on 'פניות'
   *  (lib/admin/not-let-in.ts). One switch for the club: only the club row counts. Off = as before; the owner's decision. */
  waiting_names_guarded: { label: 'ממתינים לאישור: השם רק למי שמאשר (כל המועדון)', defaultEnabled: false },
  /** question 94: one mail after a declined join request, once staff can no longer take the "no" back (lib/onboarding/declined-mail.ts).
   *  Club scope. native_join_flow needs it: its screens promise the mail (FEATURE_NEEDS). */
  signup_rejection_mail: { label: 'הרשמה: מייל גם כשהבקשה נדחית', defaultEnabled: false },
  /** item 166: whoever asks to join from the iPhone app gets the "we got it" mail, as from the website, in words for somebody who has the
   *  app (lib/onboarding/app-mail.ts). Only the club-wide row counts; admin-only: it sends a mail. Off = as before: none from today's
   *  form, the website's words from the new one. */
  signup_received_mail_app: { label: 'הרשמה: מייל ״קיבלנו״ גם למי ששולח בקשה מהאפליקציה (לכל המועדון)', defaultEnabled: false },
  /** item 166: the approval mail of a request from the iPhone app says "open the app" and nothing about the home screen
   *  (lib/onboarding/app-mail.ts). Only the club-wide row counts; admin-only: it changes a mail. Off = the website's mail, as before. */
  signup_approved_mail_app: { label: 'הרשמה: מייל האישור למי ששלח מהאפליקציה, בלי הוראות התקנה (לכל המועדון)', defaultEnabled: false },
  /** item 170: an approved person who is surely 21 or more is told where the iPhone app is: a button in the approval mail and a line on their
   *  /join page on an iPhone. The link is the app setting native_min_version (lib/onboarding/app-link.ts); none there = nothing is
   *  shown. Only the club-wide row counts; admin-only: it changes a mail. Off = the mail and the page as before. */
  approved_app_link: { label: 'הרשמה: קישור להורדת האפליקציה לאייפון במייל האישור ובדף ההצטרפות (לכל המועדון)', defaultEnabled: false },
  /** two lines on the website's waiting pages: the sign-in code works only after the approval, and, while signup_rejection_mail is off, that
   *  no mail follows a "no" (components/onboarding/SignupPendingWords.tsx). Public: read signed out. Only the club-wide row counts;
   *  admin-only. Off = the pages as before. */
  signup_pending_words: { label: 'הרשמה באתר: שתי שורות הסבר במסך ההמתנה (לכל המועדון)', defaultEnabled: false },
  /** the red button to the nearest public shelter, in the header (components/shelter/ShelterButton.tsx; in the iPhone app
   *  Features/Shelter). For a time of emergency: it stays there while this is on, alert or not. Admin-only. Off = nothing is drawn. */
  shelter_button: { label: 'חירום: כפתור אדום קטן למעלה, למקלט הקרוב (אפליקציה ואתר)', defaultEnabled: false },
  /** the iPhone app reads Home Front Command's public alerts file while it is open, only to open the red banner over the whole top in an alert for Tel Aviv
   *  (Features/Shelter/ShelterModel.swift). The file is not an official service and can stop; the button does not depend on it. Admin-only. */
  shelter_alert_read: { label: 'חירום: באזעקה בתל אביב נפתח באנר אדום עם המקלט הקרוב (אפליקציה)', defaultEnabled: false },
  /** the website's sign-up in the 31.12 design (components/join/SignupFlow.tsx): four tracks on one page, birth date, and the academy's questions
   *  in the same flow. Read by the server alone (app/register/layout.tsx, app/u21/page.tsx); `?signup=new` shows it while this is off. Only the
   *  club-wide row counts; admin-only. On since 31.12.2026 (owner); a club row that is off brings the sign-up as before. */
  web_signup_v3: { label: 'הרשמה באתר: העיצוב החדש, ארבעה מסלולים בדף אחד (לכל המועדון)', defaultEnabled: true },
  /** who is mailed about a new join request, and about who still waits in the evening: the people chosen in התראות for "בקשת הרשמה", as the
   *  push, instead of the fixed list of approvers (lib/notifications/signup-mail.ts). Only the club-wide row counts; admin-only: it decides
   *  who gets an applicant's name and address. Off = the fixed list, as before. */
  signup_mail_follows_routing: { label: 'הרשמה: המייל על בקשה חדשה נשלח למי שנבחר במסך ההתראות (לכל המועדון)', defaultEnabled: false },
  /** many people behind one network address (a hall's Wi-Fi, a mobile carrier) at once: the public join form and the waiting screen take more
   *  from one address (lib/onboarding/shared-address.ts). What one person may send stays as it is. Only the club-wide row counts;
   *  admin-only, meant for the hours of an event. Off = the limits as before. */
  shared_address_room: { label: 'הרשמה: מקום להרבה אנשים מאותה רשת, לשעות של אירוע (לכל המועדון)', defaultEnabled: false },
  /** the club's week is written by the club's staff: somebody who is staff only through the academy cannot save, publish, take back, delete or
   *  send it, nor write a personal week for a club runner who is not a trainee of theirs (lib/plans/write-gate.ts). They still read it, and
   *  their trainees' weeks stay theirs. Only the club-wide row counts; admin-only. Not read, or off = any staff account, as before. */
  club_week_club_staff_only: { label: 'השבוע של המועדון: רק צוות המועדון שומר, מפרסם, מוחק ושולח אותו (לכל המועדון)', defaultEnabled: false },
  /** a plan goes up while a runner's phone takes nothing (quiet hours): whoever asked "tell me when the plan is up" has it once in the
   *  inbox, and the second message is for the phone alone (lib/plan-builder/server.ts notifyPlanReady). Club scope; off = both, as before. */
  plan_ready_one_message: { label: 'הודעה על תוכנית: פעם אחת בתיבה גם כשהטלפון בשעות שקט (לכל המועדון)', defaultEnabled: false },
  /** a second look for last night's sleep at 16:40 UTC, for members whose last run began west of Israel: at 05:40 UTC they have not slept
   *  yet (lib/wellness/west-nights.ts). At most one more Garmin read a day for each of them. Club scope; off = the morning's look alone. */
  wellness_west_nights: { label: 'שינה: קריאה שנייה באותו יום למי שנמצא ממערב לישראל (לכל המועדון)', defaultEnabled: false },
  /** A birth date of 1 January that was just chosen on the website (academy sign-up, the setup's details, personal details) is asked
   *  about once, and "yes" is taken (components/FirstJanAsk.tsx). Nothing is blocked, kept or changed in what is stored. Public: the
   *  sign-up form reads it signed out. Admin-only. Off = not asked. */
  birth_date_first_jan_check: { label: 'תאריך לידה באתר: שאלה אחת כשנבחר 1 בינואר', defaultEnabled: false },
  /** item 166: today's join form in the app asks "did you mean …?" about a likely typing mistake in the address, as the website does.
   *  Public: read signed out. Only the club-wide row counts; admin-only. No server work. Off = not asked. */
  native_join_sent_before: { label: 'הרשמה באפליקציה: לפני בקשה נוספת מאותו אייפון, עמוד שאומר מתי נשלחה הקודמת', defaultEnabled: false },
  native_join_mail_check: { label: 'הרשמה באפליקציה: שאלה על טעות הקלדה בכתובת המייל', defaultEnabled: false },
  /** the new way in (task 16, app join flow): a code to any address, then the form with a birth date, one waiting screen on every phone
   *  (api/public/join/*, api/onboarding/heard; lib/join-flow). Club scope, read signed out. Off = those routes answer 404 "off" and
   *  today's sign-up is untouched. Counts as off while signup_rejection_mail is off. */
  native_join_flow: { label: 'הרשמה חדשה: קוד לפני הטופס, תאריך לידה, מסך המתנה אחד (אפליקציה; רק יחד עם מייל הדחייה)', defaultEnabled: false },
  /** question 93: only staff end a pause. Off = a paused member becomes active again by signing in, by the pack step or by the join link,
   *  as before (lib/auth/pause.ts). Club scope: only the club row counts. */
  pause_staff_only: { label: 'השהיה: רק הצוות מסיים אותה, לא כניסה לאפליקציה', defaultEnabled: false },
  /** row 68: a run with no distance (a treadmill) of a session in km counts as done, with no percent and in no average, when it lasted at
   *  least half of the session's time; a session carried by its minutes is judged by them (lib/academy/adherence.ts readNoKm). A shorter one
   *  is read as before. Nothing is stored: past weeks are read this way too. Club scope: only the club row counts. */
  run_no_distance_half_time: { label: 'תוכנית מול ביצוע: ריצה בלי מרחק (הליכון) נחשבת בוצעה, בלי אחוז, אם רצו לפחות חצי מהזמן (כל המועדון)', defaultEnabled: false },
  /** item 149: a warm-up, a main part and a cool-down recorded apart are graded as one workout (lib/plan-execution/pieces.ts), for runs
   *  from the day after it is turned on. The recordings stay as they are; the saved plan matches do change: the main part
   *  is matched by the length of the whole, the short ones not at all. Club scope: only the club row counts. */
  athlete_workout_pieces: { label: 'תוכנית מול ביצוע: אימון שהוקלט בכמה חלקים מקבל ציון אחד (כל המועדון)', defaultEnabled: false },
  /** item 149: a workout done on another day of its week counts as done in the packs' percentages too, as it does everywhere else
   *  (lib/club/pack-week.ts). Past weeks are counted again. Not to be turned on before lib/club/summary.ts drops a run's Strava copy. Club scope: only the club row counts. */
  athlete_moved_workout_in_packs: { label: 'אחוזי הדבוקות: אימון שבוצע ביום אחר באותו שבוע נספר (כל המועדון)', defaultEnabled: false },
  /** row 40: planned runs missed in a row, by one rule (lib/academy/missed-streak.ts): the groups at the top of "היום שלי", the card on
   *  the academy home, the top of a trainee's page. Per caller. The 10:00 message to the trainee's own coaches also needs the academy
   *  setting `missedStreak.on`, which is off too. Off = the old count, and nothing is ever sent. */
  academy_missed_streak: { label: 'אקדמיה: אימונים ברצף שלא בוצעו, כרטיס והודעה למאמני האקדמיה', defaultEnabled: false },
  /** The same to the leader of a pack: at 10:00, at most one message a day, how many runners of their own pack were added, and no name or
   *  reason (lib/academy/missed-streak-leaders-server.ts). Per leader. Also needs `missedStreak.on` and `pack_leader_status`, the page it
   *  leads to. It sends: only with the owner's own yes. Off = nothing is read or sent. */
  missed_streak_leaders: { label: 'דבוקות: הודעה למובילי הדבוקה על אימונים ברצף שלא בוצעו, מספר בלי שמות', defaultEnabled: false },
  /** Task 137d: a trainee's own academy coaches get one message when the trainee's Garmin link breaks, and no other until it worked again
   *  and broke again (lib/academy/link-broken-server.ts). By day only, a count and no name. Per coach. Off = nothing is read or sent. */
  coach_garmin_link_broken: { label: 'אקדמיה: הודעה למאמני האקדמיה כשחיבור Garmin של מתאמנים שלהם הופסק', defaultEnabled: false },
  /** The Monday mail of the academy goes out also for a week in which nobody had a planned workout, and says so in one line
   *  (api/cron/academy-report). Once a week. Off = no mail for such a week, as before. Club scope: only the club row counts. */
  academy_report_no_plan: { label: 'אקדמיה: הדוח השבועי נשלח גם כשלא היו אימונים מתוכננים, ואומר את זה (כל המועדון)', defaultEnabled: false },
  /** The academy's weekly mail counts km Sunday to Saturday, the plan's own week, and goes out once for a week. The first such mail says
   *  that its Sunday was in the mail before too (api/cron/academy-report, lib/academy/report-sent.ts). The preview is as the mail.
   *  Off = km Monday to Sunday, the same mail as before. Club scope: only the club row counts. */
  academy_report_sunday_week: { label: 'אקדמיה: הדוח השבועי למאמנים סופר ק״מ מיום ראשון עד שבת (כל המועדון)', defaultEnabled: false },
  /** A run together was cancelled and the server stopped before everybody was told: the tick tells whoever was missed, once
   *  (lib/runs/cancel-rest.ts). Off = they hear only if the host cancels again. Club scope: only the club row counts. */
  cancelled_run_tell_rest: { label: 'ריצה משותפת שבוטלה: הודעה למי שלא קיבלו אותה, פעם אחת (כל המועדון)', defaultEnabled: false },
  /** "Told already", for a trainee's goal, a test and its summary, looks at the last message about it and not at any earlier one
   *  (lib/notifications/told.ts). A, then B, then A again and a stop: the repeat tells A. Club scope: only the club row counts. */
  told_by_last_message: { label: 'אקדמיה: שינוי שחזר למה שהיה (מטרה, טסט, סיכום) נשלח שוב אם לא נשלח קודם (כל המועדון)', defaultEnabled: false },
  /** row 41: 'פניות' as in the 25.12 drawing: the five steps, a call and a WhatsApp button on every row, the new card. Whoever is not on
   *  the personal list (`inquiries_access`) gets nothing from it. On, a person on the list who does not approve requests can also call
   *  and write: one number, on a tap (api/admin/leads/contact). Off = the old screen, and that route is a 404. */
  native_inquiries_card: { label: 'פניות: השלבים, שיחה ו־WhatsApp מכל שורה, והכרטיס החדש', defaultEnabled: false },
  /** What an applicant asked for and wrote in the form: on the row of the sign-ups, in their search and open on the card. The server
   *  sends it only to whoever reads that form already (lib/admin/signup-answers.ts). Needs `native_inquiries_card`. Off = as before. */
  native_mgmt_signup_answers: { label: 'הרשמות: מה ביקשו ומה מילאו בטופס, בשורה, בחיפוש ובכרטיס (אפליקציה)', defaultEnabled: false },
  /** Filtering the sign-ups and the members of ניהול by status (waiting, approved, missing something, fully connected, declined, paused). Read by
   *  the app alone, over lists the account already reads: no route looks at it. Off = both screens as before. */
  native_mgmt_status_filter: { label: 'ניהול: סינון הרשמות וחברים לפי סטטוס (אפליקציה)', defaultEnabled: false },
  /** The lower part of an applicant's card before the decision: the recommended pack, the result and only what has to be looked at, and a coach in
   *  place of the pack for ONLINE. Read by the app alone, over what the card already reads. Needs `native_mgmt_applicant_card`. Off = as before. */
  native_mgmt_applicant_decide: { label: 'כרטיס מועמד: החלק התחתון החדש, המלצה והישגים (אפליקציה)', defaultEnabled: false },
  /** One person who signed up twice: the mark "maybe the same person" on a waiting sign-up, the two side by side, joining them with a way back, and the
   *  app's own question before a second request (lib/admin/signup-twins.ts, api/admin/signup-twins). Needs `native_inquiries_card` and, for the
   *  answers, supabase/drafts/signup_twins.NOT-RUN.sql. Off = no mark, and the route is a 404. */
  native_mgmt_signup_twins: { label: 'הרשמות: "אולי אותו אדם", השוואה ואיחוד של הרשמה כפולה (אפליקציה)', defaultEnabled: false },
  /** One person with two accounts: the two side by side, the account with the history stays, the other goes to sleep, and the way back for 30 days
   *  (lib/admin/account-join.ts, api/admin/account-join). Admins only. Needs `native_mgmt_signup_twins`, and supabase/drafts/account_joins.NOT-RUN.sql
   *  to join. Off = the mark leads to the member's profile, and the route is a 404. */
  native_mgmt_account_join: { label: 'הרשמות: איחוד של חשבון שני לחשבון הקיים של אותו אדם, עם ביטול (אפליקציה)', defaultEnabled: false },
  /** Row 82: somebody who left the academy reads the old conversation with their coaches, and no longer writes in it
   *  (api/academy/threads/messages). Club scope: only the club row counts. */
  academy_left_read_only: { label: 'אקדמיה: מי שעזבו קוראים את השיחה הישנה ולא כותבים בה (כל המועדון)', defaultEnabled: false },
  /** Row 84: a runner with no pack gets no club week on the watch when they send it themselves or reconnect, as when a week is published;
   *  the answer asks them to choose a pack (lib/watch/needs-pack.ts). Club scope: only the club row counts. */
  watch_week_needs_pack: { label: 'שליחה לשעון: בלי דבוקה אין שבוע מועדון, ומבקשים לבחור דבוקה (כל המועדון)', defaultEnabled: false },
  /** Task 137: a trainee's week, as whoever coaches them reads it, says when their watch or Strava last answered (`lastSync`,
   *  api/academy/week-board). Per caller; never in the trainee's own read. Off = the field is not sent and the app draws no line. */
  coach_trainee_last_sync: { label: 'אקדמיה: בעמוד המתאמן כתוב מתי הגיעו הנתונים האחרונים מהשעון', defaultEnabled: false },
  /** Task 137: the runs with no planned workout, for whoever coaches the trainee: `today.unplanned` and `runsWithoutPlan` in "היום שלי"
   *  (api/academy/coach-today), what the trainee said of such a run in the week (api/academy/week-board `unplanned`), and the runs of a
   *  week with no plan in the review queue (api/academy/queue). Per caller; never in the trainee's own read. Off = as before. */
  coach_runs_without_plan: { label: 'אקדמיה: ריצות בלי אימון מתוכנן אצל המאמנים, ביום שלי, בשבוע ובתור המשוב', defaultEnabled: false },
  /** Task 137, the app's half: it draws those fields for the coach, and a run in the review queue opens its review and not the plan's sheet.
   *  Nothing shows until `coach_runs_without_plan` is on too. An app without this one opens the trainee's week from the queue. */
  native_runs_without_plan: { label: 'אקדמיה: ריצות בלי אימון מתוכנן אצל המאמנים, במסכי האפליקציה (אפליקציה)', defaultEnabled: false },
  /** 27.12, item 139: one look for the academy's planning screens, the trainee's day first: choosing a workout, changing it and sending it on one
   *  page. App only, no route reads it; what is asked before sending and what is sent stay the same. Off = the screens as before. */
  native_academy_planning_look: { label: 'אקדמיה: מראה אחד למסכי התכנון, קודם דף היום של מתאמן (אפליקציה)', defaultEnabled: false },
  /** The professional tab: every row in its own home, the earlier weeks on one page, and one page of events in the club. App only, no route
   *  reads it. Needs native_pro_tab; the club homes also need native_club_tabs. Off = the tab as before. */
  native_week_tab_homes: { label: 'מקצועי: כל שורה בבית שלה, שבועות קודמים בעמוד אחד, ועמוד אירועים אחד במועדון', defaultEnabled: false },
  /** Row 86: "members can find me" turned off counts in the search by name too, not only in the list of runners to follow
   *  (lib/search/unlisted.ts). Staff still find them; a follower does not (the daily job makes everybody one). Club scope: only the club row counts. */
  search_hides_unlisted: { label: 'חיפוש: מי שביקשו לא להופיע לא נמצאים גם בחיפוש לפי שם (כל המועדון)', defaultEnabled: false },
  /** Row 106: a suggestion to slow a trainee's paces is made also when their heart rate rose; one to go faster still isn't
   *  (lib/academy/coach-tools.ts checkKind). Only a coach's approval changes a plan. Club scope: only the club row counts. */
  pace_slower_when_hr_rose: { label: 'הצעת קצב למאמנים: מציעים להאט גם כשהדופק עלה (כל המועדון)', defaultEnabled: false },
  /** A day with two workouts told apart (lib/plans/second-workout-from.ts) keeps a report for each run (api/academy/self-report,
   *  `perRun`). ONLY after the table takes two reports a day: before that a second one is always refused and the app would keep
   *  asking for it. Off = one report a day, another run's is refused. Club scope: only the club row counts. */
  academy_report_per_run: { label: 'אקדמיה: דיווח נפרד לכל ריצה ביום עם שני אימונים (כל המועדון)', defaultEnabled: false },
  /** Row 104: "how many in the pack" is one number on the manager home, the club page, the packs overview, my packs and the
   *  pace-band list: active and approved members (lib/packs/counted.ts). Counts only, never who a send goes to. Club scope. */
  pack_count_one_rule: { label: 'מספר הרצים בדבוקה: אותו כלל בכל המסכים, חברי מועדון פעילים בלבד (כל המועדון)', defaultEnabled: false },
  /** Row 152: a club week that went up without the watches, and the watches are added later: it goes to every pack's watches,
   *  not only to the packs that changed (lib/plan-builder/server.ts firstWatchSend). Messages stay as they are. Club scope. */
  week_watches_all_packs: { label: 'שבוע שפורסם בלי שעונים: כשמוסיפים את השעונים הוא נשלח לכל הדבוקות (כל המועדון)', defaultEnabled: false },
  /** A week a person began to publish and that was cut: the clock makes it a draft again (lib/plan-builder/server.ts giveBackUnfinished).
   *  Off = it stays as it is until somebody publishes it again. Club scope. */
  publish_cut_giveback: { label: 'פרסום שבוע שנקטע באמצע: חוזר להיות טיוטה מעצמו, גם בלי לחיצה נוספת (כל המועדון)', defaultEnabled: false },
  /** The line of a run as other members get it leaves out the areas where the runner's runs start and end (lib/privacy/hidden-areas.ts):
   *  feed, feed item, run page, birthday story. A shared picture has it whoever makes it, by the runner's own areas
   *  (lib/share/picture-route.ts): run card, week, year and birthday stories, pack stories. Needs the server setting ROUTE_AREA_KEY; without it, off for the maps whatever this says, and no line
   *  at all on a shared picture.
   *  Pages that browsers saved follow it by themselves (lib/feed/feed-cache.ts): nothing to change there when it goes on or off.
   *  Club scope: only the club row counts. */
  route_area_cut: { label: 'מפת הריצה: בלי אזורי ההתחלה והסיום אצל שאר המועדון', defaultEnabled: false },
  /** Row 90: Saturday's workout done on Sunday counts for Saturday: one day late, and only a run that carries the watch's own workout
   *  (lib/plan-execution/day-late.ts). Works only from the day in plan-execution/grade-dates.ts; with no day there it is off. Club scope. */
  athlete_saturday_run_on_sunday: { label: 'תוכנית מול ביצוע: אימון של שבת שבוצע ביום ראשון מהשעון נספר לשבת (כל המועדון)', defaultEnabled: false },
  /** Row 115: the pace of every main part of a workout counts in the score, each by its length, not only the longest one's
   *  (lib/plan-execution/main-parts.ts). New runs only, from the day in plan-execution/grade-dates.ts; with no day there it is off.
   *  Goes on together with athlete_score_no_warmup. Club scope. */
  athlete_score_all_main_parts: { label: 'תוכנית מול ביצוע: הציון לפי כל החלקים המרכזיים באימון, בריצות חדשות (כל המועדון)', defaultEnabled: false },
  /** Row 180: the warm-up and the cool-down are not repetitions, so they are not in the score of the repetitions
   *  (lib/plan-execution/score-rules.ts). New runs only, from the day in plan-execution/grade-dates.ts. Goes on together with
   *  athlete_score_all_main_parts, before that day, so that a score changes once. Club scope. */
  athlete_score_no_warmup: { label: 'תוכנית מול ביצוע: החימום והשחרור לא נספרים כחזרות בציון, בריצות חדשות (כל המועדון)', defaultEnabled: false },
  /** One run has one score: the opened run, the website's lists and the academy's week take the feed's (lib/plan-execution/one-truth.ts), and
   *  repeats run as asked are not marked down for laps that are not the plan's steps (session-laps.ts). New runs only: from the first
   *  Sunday after it is turned on, and not before the day in plan-execution/grade-dates.ts. Goes on together with the two above. Club
   *  scope: only the club row counts; admin-only. Off = as before. */
  score_one_truth: { label: 'תוכנית מול ביצוע: ציון אחד לריצה בכל המסכים, גם בהקפות אוטומטיות ובלי חימום מוקלט, בריצות חדשות (כל המועדון)', defaultEnabled: false },
  /** A one-line workout is read by lib/academy/reader-new (one-line-reader.ts): "מנוחה 1:30 דק׳" is a minute and a half. Stays off until
   *  the app version that has the same reading is on phones, so that a sentence is read in one way everywhere. Club scope. */
  one_line_reader_new: { label: 'אימון במשפט אחד: הקריאה החדשה, רק אחרי שהגרסה של האפליקציה שקוראת אותו דבר אצל כולם (כל המועדון)', defaultEnabled: false },
  /** A plan read for one trainee comes out the same from a photo, a PDF and a text (lib/ai/as-written.ts): nothing nobody wrote is added,
   *  and the answer says what is missing. Only a reading that asks for it (`for_trainee`); the club's plan is read as before. Club scope. */
  entry_same_result: { label: 'תוכנית למתאמן אחד: אותה קריאה מתמונה, מקובץ ומטקסט, בלי חימום ושחרור שלא נכתבו (כל המועדון)', defaultEnabled: false },
  /** X3: after a sync, the new run is matched to the plan first and "איך היה" is asked after it (lib/plans/match-then-ask), so the
   *  question and its grade go by the workout the run was matched to. Nobody more is asked, and never twice. Off = asked first, as before. */
  question_after_match: { label: 'שאלת "איך היה" אחרי ריצה: קודם ההתאמה לתוכנית, ואז השאלה', defaultEnabled: false },
  /** G-92: a week published or sent after its runs came in: the runs already stored in it are matched to it right after
   *  (lib/plans/match-at-publish), and not only at the runner's next sync. Sends nothing. Club scope. Off = matched at a sync, as before. */
  match_at_publish: { label: 'פרסום תוכנית: ריצות שכבר נשמרו באותו שבוע מותאמות אליה מיד (כל המועדון)', defaultEnabled: false },
  /** A run tied by itself to the club's workout goes to the trainee's own week when one is published for that week, or is outside the
   *  plan when that week has no workout for it (lib/plans/match-athlete-activities, OWN_WEEK_TAKES_RUN_FROM: weeks from 27.12.2026).
   *  Never a tie a person made. It changes grades of that week people may have seen. Club scope. Off = the run stays with the club's. */
  own_week_takes_run: { label: 'תוכנית אישית שפורסמה אחרי הריצה: הריצה עוברת אליה מהתוכנית של המועדון (כל המועדון)', defaultEnabled: false },
  /** Item 143: on a day of a morning and an evening workout, which of the two a run was goes by its hour too, and not by length and order alone
   *  (lib/plans/activity-matcher.ts). Only where the watch did not say and nobody matched by hand. One rule for the whole club, as every
   *  sync matches the runner's weeks again, and only for weeks that begin after it was turned on; admin-only. Off = as before. */
  match_by_hour: { label: 'התאמת ריצה לתוכנית: ביום עם אימון בוקר ואימון ערב, גם לפי שעת הריצה (כל המועדון)', defaultEnabled: false },
  academy_coach_match: { label: 'אקדמיה: שיוך ריצה לאימון ביד, על ידי מי שמאמן את המתאמן (כל המועדון)', defaultEnabled: false },
  /** The academy month of a trainee with no pack and no week of their own: no club workout is drawn as done or missed, as on the week
   *  board (lib/academy/own-week). Their runs are sent as `ran`. Goes on only when the app that draws `ran` is on phones: an older
   *  one shows nothing on those days, and today it shows the run by the club's workout. Club scope. Off = as before. */
  month_no_club_week: { label: 'החודש באקדמיה: בלי אימוני המועדון למי שאין לו דבוקה ולא תוכנית אישית. רק אחרי גרסת אפליקציה שמציירת ריצה בלי אימון (כל המועדון)', defaultEnabled: false },
  /** Item 149: one more check before the club's week is copied to a trainee, in the week board (`clubWeekCopy`) and in the copy that
   *  names its version (api/academy/copy-week `clubVersion`). Club scope: only the club row counts. Off = the version alone is checked. */
  club_week_copy_checked: { label: 'אקדמיה: בדיקה נוספת לפני העתקת השבוע של המועדון (כל המועדון)', defaultEnabled: false },
  /** Why a member left, cancelling it within 7 days, and the list of who left (lib/lifecycle; docs/contracts/member-lifecycle.md). Staff
   *  only, and the reason only for admins and, about academy members, the academy manager. Needs the table member_lifecycle_events first:
   *  without it nothing is recorded (503). Off = 404, and every other route answers and writes as before. */
  member_lifecycle: { label: 'עזיבות: סיבה, ביטול עד 7 ימים ורשימת העוזבים (לצוות)', defaultEnabled: false },
  /** A member who deletes their own account takes everything along: the places of the runs, health and free text, the copies of the
   *  name, the pictures (lib/account/self-erase). The numbers of the runs stay with no name. Never for a deletion by staff. Club scope:
   *  a row for one person goes with the person. Off = as before. */
  self_delete_everything: { label: 'מחיקת חשבון מהאפליקציה: נמחק גם כל השאר (כל המועדון)', defaultEnabled: false },
  /** The website tells PostHog who is signed in by id only, with no name and no email (lib/analytics/identity.ts, PostHogIdentity.tsx).
   *  Nothing of ours reads them there: the admin tile counts by `athlete_id`, which stays. One rule for the whole club. Off = name
   *  and email are sent as before, but only after the answer said "off": while it is not known (loading, not read, no session, the sign-in
   *  pages, a staff login with no member row) the id alone is sent, and somebody known only by an address is not identified. */
  analytics_id_only: { label: 'סטטיסטיקת שימוש באתר: מזהה בלבד, בלי שם ומייל (לכל המועדון)', defaultEnabled: false },
  /** R119: the club's health declaration at /health-declaration (lib/health-declaration, migration 466 + drafts v2). Its text is only in
   *  src/content/health-declaration.json; while that is a placeholder everything answers 404, whatever this says. Blocks nobody. */
  health_declaration: { label: 'הצהרת בריאות לחברי המועדון (אתר)', defaultEnabled: false },
  /** The second switch: SENDING the one reminder in the last 30 days before a declaration ends (lib/health-declaration/reminders). Nothing goes out
   *  with this one off, and nothing with `health_declaration` off. */
  health_declaration_reminders: { label: 'הצהרת בריאות: שליחת תזכורת לפני סוף התוקף', defaultEnabled: false },
  /** R135: a report of a pack chat message, a run-together message or a shared workout goes to the staff's list of reports, like every
   *  other (api/moderation/report). Needs migration 462. What was written is kept with it, read by the
   *  server (lib/moderation/said). Off = refused as an unknown type, and the app sends it to the feedback queue. The same while
   *  `native_chat_reports_list` is off for the club: no version of the app shows the list without it. */
  chat_reports_in_list: { label: 'דיווח על הודעה בצ׳אט דבוקה, בריצה משותפת או באימון ששותף נכנס לרשימת הדיווחים (לכל המועדון)', defaultEnabled: false },
  /** The app shows that list over the work order in ניהול › כל הדיווחים, to the staff who have that screen, and the staff's push opens its
   *  report. The owner opens it for the club once all staff have the version with the screen, and after the old open reports of the
   *  list were closed (they are in it from the first moment): from then on chat reports go to the list. */
  native_chat_reports_list: { label: 'דיווחים על תוכן במסך כל הדיווחים של הצוות (אפליקציה)', defaultEnabled: false },
  /** With the two above on, a chat report still also reaches the technical mailbox, as it did through the feedback queue: staff on an older app have
   *  no screen for the list. On = every staff phone has the screen, and the mail stops. Off, or not read = the mail goes. */
  chat_reports_mail_ends: { label: 'דיווח מהצ׳אט ברשימת הדיווחים: בלי מייל נוסף לתיבה הטכנית (לכל המועדון)', defaultEnabled: false },
  /** R167: leaving the club ends the chat session too (lib/stream/end-chat): Stream refuses the phone's token and the person leaves every
   *  channel. No message is deleted. For removals from then on; for the ones before, scripts/close-removed-chats.mts, which starts only while this is on.
   *  Whoever returns is put back in their chats, also with this off. Off = Stream is not told of a removal. */
  removed_member_chat_closes: { label: 'הסרה מהמועדון סוגרת גם את הצ׳אטים של מי שהוסר (לכל המועדון)', defaultEnabled: false },
  /** Once an hour the rooms of the pack chat that are in use get the people of the pack as they are then, with nobody opening them
   *  (lib/group-chat/keep-right, cron/tick). One rule for the whole club, only the club row counts. Off, or not read = the step does nothing:
   *  a room changes when somebody opens it, writes in it or moves pack, as before. Needs nothing else on, and starts only where `native_pack_chat` is on. */
  pack_chat_hourly_right: { label: 'צ׳אט דבוקה: פעם בשעה החדרים מתעדכנים לבד לפי מי שבדבוקה (לכל המועדון)', defaultEnabled: false },
} as const;

export type FeatureKey = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

/**
 * Closed for good (owner, question 29, 28.12): cards of the older run page whose content the page of today already has. The key and its
 * code stay; it is answered `false` whatever a row says, and the lists of switches do not offer it. Taking a key out gives it back.
 */
export const CLOSED_FEATURES: readonly FeatureKey[] = ['native_run_plan_match', 'native_run_reps_target', 'native_run_intervals', 'native_run_linked', 'native_run_records'];
export const OFFERED_FEATURE_KEYS = FEATURE_KEYS.filter((k) => !CLOSED_FEATURES.includes(k));

/**
 * S33: the switches the iOS app turns on BY ITSELF when this server does not name them. For these only a real row in
 * `feature_enablements` may say off: when nothing could be read (no table, the athlete row did not load) the usual
 * fail-closed `false` would take screens away that the person had a moment ago, and the app remembers it. It opens
 * nothing: every screen and route keeps its own check.
 */
export const APP_DEFAULT_ON: readonly FeatureKey[] = [
  'native_mgmt_trends',
  'native_mgmt_money_v5',
  'native_weather_next',
  'native_tester_screen',
  'native_academy_rows',
  'native_person_rows',
  'native_academy_watch_flow',
  'native_club_plan_guard',
  'native_trainee_week_editor',
  'native_chat_people',
  'native_chat_photo_gallery',
  'native_trainee_charts',
  'native_trainee_reminder_time',
  'native_photo_albums',
  'native_mgmt_design_rest',
  'native_hebrew_default',
  'native_content_desk',
  'native_plan_fold',
  'native_clear_answers',
  'native_connect_v2',
  'native_garmin_page_style',
  'native_academy_manager_report',
  'native_academy_plan_note',
  'native_pain_scope_words',
  'native_unhandled_on_home',
  'native_waiting_to_send',
  'native_quiet_chat',
  'native_queue_last_week',
  'native_plan_remove_workout',
  'native_bold_text',
  'native_own_runs_no_plan',
  'native_plan_step_edit',
  'native_run_map_point',
  'native_undo_decline',
  'native_ask_unsent_week',
  'native_review_newer',
  'native_academy_same_day',
  'native_new_day_reread',
  'native_tabs_remembered',
  'native_pack_request_waiting',
  'native_academy_trainee_week_row',
  'native_coach_draft_delete',
  'native_trainee_limitation',
  'native_who_is_coming_names',
  'native_test_invite_times',
  'native_event_fields',
  'native_watch_earlier_plan',
  'native_academy_pack_move',
  'native_academy_packs_numbers',
  'native_plan_academy_levels',
  'native_feed_academy_levels',
  'native_plan_range',
  'native_send_waiting',
  'native_back_online_reads',
  'native_academy_connect_card',
  'native_help_no_strava_line',
  'native_shoes_hidden',
  'native_own_track',
  'native_pack_one_door',
  'native_gordon_start',
  'native_strength_library',
  'native_decline_reasons',
  'native_plan_no_second_reading',
  'native_plan_file_dates',
  'native_plan_reading',
  'native_library_add_to_week',
  'native_run_calendar',
  'native_daily_summary_row',
  'native_plan_step_card',
  'native_plan_from_book',
  'native_draft_version',
  'native_trainee_records',
  'native_easy_week',
  'native_trainee_plan_import',
];

/**
 * T-13 (approved management and academy screens): who a default-ON staff switch reaches in GET /api/features/me.
 * `defaultEnabled` alone answers `true` to every signed-in account, a runner included, and an app build from before the
 * 22.12 role sweep takes that as a door (הרשמות in search and the inbox, for anybody). So for these keys the DEFAULT
 * counts only for the people the screen's own route answers. A row in `feature_enablements` is not touched by this:
 * on or off, it wins as always. The routes keep their own checks; this only decides who is told "on".
 */
export type DefaultAudience = 'staff' | 'academy' | 'approver' | 'admin';
export const DEFAULT_AUDIENCE: Partial<Record<FeatureKey, DefaultAudience>> = {
  coach_compliance_grid: 'staff',
  coach_workouts_table: 'staff',
  coach_alerts: 'staff',
  coach_week_km: 'staff',
  academy_monitoring_v1: 'academy',
  academy_manages_club_packs: 'academy',
  native_mgmt_v4_parity: 'staff',
  native_mgmt_registrations: 'approver',
  native_mgmt_onboarding_funnel: 'approver',
  native_mgmt_numbers: 'admin',
  native_mgmt_control_room: 'admin',
};

export interface AudienceCaller {
  isStaff: boolean;
  isSuperUser: boolean;
  canApprove?: boolean;
  role?: string | null;
  roles?: string[] | null;
}

/** Does this key's default reach the caller? A key with no audience reaches everyone, as before. */
export function defaultReaches(feature: FeatureKey, c: AudienceCaller): boolean {
  const audience = DEFAULT_AUDIENCE[feature];
  if (!audience || c.isSuperUser) return true;
  if (audience === 'staff') return c.isStaff;
  if (audience === 'approver') return !!c.canApprove;
  const holds = (role: string) => c.role === role || !!c.roles?.includes(role);
  if (audience === 'academy') return holds('academy_coach') || holds('academy_manager') || holds('admin');
  return holds('admin');
}

export function isFeatureKey(v: unknown): v is FeatureKey {
  return typeof v === 'string' && (FEATURE_KEYS as string[]).includes(v);
}

/**
 * Keys a SIGNED-OUT device may read, club scope only (GET /api/features/public): the academy form lives
 * on the signed-out gateway, where there is no caller to resolve. Only a club-wide switch is ever
 * disclosed — never a per-athlete/squad/role row.
 */
export const PUBLIC_FEATURE_KEYS: readonly FeatureKey[] = ['academy_register', 'birth_date_first_jan_check', 'u21_entry', 'u21_contact_only', 'native_onboarding_setup', 'gateway_v4', 'apple_signin', 'native_apple_signin', 'native_update_gate', 'native_pending_email_step', 'signin_magic', 'native_strava_signin', 'native_keyboard_forms', 'open_in_app_link', 'native_garmin_accepts_new', 'native_u21_soon_hidden', 'signup_rejection_mail', 'native_join_flow', 'native_academy_form_track', 'native_join_mail_check', 'native_join_sent_before', 'signup_pending_words'];

/** A switch that counts as off while another is off. The rows of both must be read, or it is off. */
export const FEATURE_NEEDS: Partial<Record<FeatureKey, FeatureKey>> = { native_join_flow: 'signup_rejection_mail', join_account_first: 'native_join_flow' };

/** The club-wide answer alone: only a `club` row counts; no row = the default (off). */
export function resolveClubScope(feature: FeatureKey, rows: EnablementRow[]): boolean {
  if (isPersonalFeature(feature)) return false;
  const needs = FEATURE_NEEDS[feature];
  if (needs && !resolveClubScope(needs, rows)) return false;
  const club = rows.find((r) => r.feature === feature && r.scope_type === 'club' && r.scope_id === CLUB_SCOPE_ID);
  return club ? !!club.enabled : FEATURES[feature].defaultEnabled;
}

export const SCOPE_TYPES = ['athlete', 'squad', 'academy', 'role', 'club'] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

/** Lower = more specific = wins. */
export const SCOPE_RANK: Record<ScopeType, number> = { athlete: 0, squad: 1, academy: 2, role: 3, club: 4 };

/** The fixed `scope_id` of the two scopes that name no row. */
export const ACADEMY_SCOPE_ID = 'academy';
export const CLUB_SCOPE_ID = '*';

export function isScopeType(v: unknown): v is ScopeType {
  return typeof v === 'string' && (SCOPE_TYPES as readonly string[]).includes(v);
}

export interface EnablementRow {
  feature: string;
  scope_type: ScopeType;
  scope_id: string;
  enabled: boolean;
  set_by?: string | null;
  set_at?: string | null;
}

/**
 * Keys that are a list of PEOPLE: only an `athlete` row counts. A squad, academy, role or club row is ignored on read
 * (resolveFeature, resolveClubScope) and refused on write (mayToggle), so nobody is let in by belonging to something.
 */
export const PERSONAL_FEATURES: readonly FeatureKey[] = ['inquiries_access', 'watch_club_after_academy', 'watch_cancelled_off', 'plan_kept_outside_person', 'easy_week_club_person'];
export function isPersonalFeature(feature: string | undefined): boolean {
  return typeof feature === 'string' && (PERSONAL_FEATURES as readonly string[]).includes(feature);
}

/** What the resolver needs to know about the athlete. */
export interface AthleteFacts {
  id: string;
  groupId?: string | null;
  role?: string | null;
  extraRoles?: string[] | null;
  isAcademy?: boolean;
}

export interface Resolution {
  enabled: boolean;
  /** The row that decided it, or null for the default. */
  source: { scopeType: ScopeType; scopeId: string; setBy: string | null; setAt: string | null } | null;
}

/** Does this row apply to this athlete at all? */
export function rowApplies(row: EnablementRow, a: AthleteFacts): boolean {
  switch (row.scope_type) {
    case 'athlete': return row.scope_id === a.id;
    case 'squad': return !!a.groupId && row.scope_id === String(a.groupId);
    case 'academy': return !!a.isAcademy && row.scope_id === ACADEMY_SCOPE_ID;
    case 'role': return row.scope_id === a.role || !!a.extraRoles?.includes(row.scope_id);
    case 'club': return row.scope_id === CLUB_SCOPE_ID;
    default: return false;
  }
}

/**
 * Most-specific-wins. Two rows at the same rank can only both apply for `role`
 * (an athlete holding two roles): there an explicit OFF beats ON, the cautious
 * reading of a contradiction.
 */
export function resolveFeature(feature: FeatureKey, rows: EnablementRow[], a: AthleteFacts): Resolution {
  let best: EnablementRow | null = null;
  for (const r of rows) {
    if (r.feature !== feature || !isScopeType(r.scope_type) || !rowApplies(r, a)) continue;
    if (r.scope_type !== 'athlete' && isPersonalFeature(feature)) continue;
    if (!best) { best = r; continue; }
    const d = SCOPE_RANK[r.scope_type] - SCOPE_RANK[best.scope_type];
    if (d < 0 || (d === 0 && best.enabled && !r.enabled)) best = r;
  }
  if (!best) return { enabled: FEATURES[feature].defaultEnabled, source: null };
  return {
    enabled: !!best.enabled,
    source: { scopeType: best.scope_type, scopeId: best.scope_id, setBy: best.set_by ?? null, setAt: best.set_at ?? null },
  };
}

// ── Who may toggle what ──────────────────────────────────────────────────────

export interface ToggleCaller {
  athleteId: string | null;
  role: string | null;
  roles?: string[] | null;
  isSuperUser: boolean;
}

export interface ToggleTarget {
  scopeType: ScopeType;
  scopeId: string;
  /** For an athlete scope: the target's facts plus whether the caller coaches them. */
  athlete?: { isAcademy: boolean; coachedByCaller: boolean } | null;
  /** The feature being written. Some are admin-only (`native_mgmt_*` and a few by name): see isAdminOnlyFeature. */
  feature?: string;
}

/**
 * The ניהול screens' visibility keys. Turning one on never grants the power behind it (every route still checks
 * the caller's role), but it decides who sees management surfaces, so only an admin may write it: a coach must not
 * be able to switch a management screen on for a runner, or for another coach, from the graded-rollout editor.
 *
 * And ADMIN_ONLY_FEATURES by name: `native_week_sun_sat` moves which day a week of km begins on, so one runner switched
 * by their coach would read other numbers than everybody else.
 * `pain_answers_to_leaders` opens health data to its reader: no coach may open it for themselves.
 * `inquiries_access` opens strangers' names.
 * `watch_new_before_old` changes the order in which workouts are put on and taken off a runner's watch: tried on one watch first.
 * `watch_changed_days_only` leaves days of a sent week out of the next send: tried on one watch first.
 * `academy_resend_apple` puts workouts on watches that did not get them before.
 * `resend_published_only` decides which weeks can be sent again.
 * `native_photo_link` and `native_look_six`: the same for a new screen and a new look.
 * `watch_club_after_academy` and `watch_cancelled_off` take workouts off a runner's watch: one named account.
 * `watch_ran_by_content` changes what a send puts on a runner's watch: tried on one watch first.
 * `watch_second_workout` puts a second workout on a watch and takes one off, and `native_second_workout_app` opens its screens.
 * `native_club_second_workout` lets a coach put a second workout on a day of the club's week, and a watch then gets both.
 * `day_session_second` changes which workout whole packs see on a day, and `native_day_session_second` opens its screens: the owner opens both.
 * `watch_send_after_approval` puts workouts on a watch with nobody holding the phone: the owner opens it.
 * `native_club_tabs` and `native_pro_four_tabs`: the owner opens the new tabs, not a coach for their runners.
 * `native_white_papers` and `pro_white_papers_pdf` open files to members: the owner opens them.
 * `native_event_delete` deletes for good, `native_photos_auto_publish` sends to the whole club.
 * `academy_missed_streak` opens the way to a message to coaches: the owner opens it.
 * `missed_streak_leaders` sends messages to pack leaders: the owner opens it, by his own yes.
 * `academy_report_sunday_week` changes the numbers in a mail to the coaches: the owner opens it.
 * `coach_garmin_link_broken`, `academy_report_no_plan`, `cancelled_run_tell_rest` and `told_by_last_message` send messages: the owner opens them.
 * `coach_runs_without_plan` and `native_runs_without_plan` show what a trainee said of a run on one more screen: the owner opens them.
 * `native_week_tab_homes` moves rows between the homes, like `native_club_tabs` and `native_pro_four_tabs`: the owner opens it.
 * `native_academy_planning_look` is where a coach plans and sends: the owner opens it, for the whole club or for one person at a time.
 * `coach_cover` opens one coach's trainees, their pain and their conversations, to another: the owner opens it.
 * `native_inquiries_card` shows a phone number to people on the list who did not get it before.
 * `member_change_messages`, `native_event_cancel`, `routed_alerts_all_roles` and `pack_request_declined_push` send messages to people: the owner opens them.
 * `event_update_true_words` changes the words of a message to the whole club: the owner opens it.
 * `volume_by_run_day` moves every member's past months: the owner opens it.
 * `native_watch_try_own` puts a workout on a watch: the owner opens it.
 * `signin_ledger`, `staff_old_browser_refused`, `staff_new_device_step`, `signin_any_case`, `removed_reason_line`, `member_set_email`, `merge_moves_apple`, `signin_neutral_answer`, `signin_password`, `staff_shared_password_closed`, `staff_password_reset` and `join_account_first` are about how people sign in.
 * `self_delete_everything`, `self_delete_proven_address` and `self_delete_form_note` are about what is erased for good: the owner opens them.
 * `deletion_left_open_notice` sends a message to the staff: the owner opens it.
 * `deletion_finish` deletes, with no way back: the owner opens it.
 * `native_deletion_ask_again` is about a deletion that stopped: the owner opens it.
 * `delete_sent_refused`, `injury_staff_only`, `important_workout_mark`, `feedback_quality_hour`, `club_records_serve_old`, `only_me_everywhere`, `club_result_approval`, `file_library` and `member_lifecycle` are one rule for the whole club, not a coach's per runner.
 * `native_easy_week` is on by default and shows only while `injury_staff_only` is on, so the same people switch both.
 * `pack_chat_joined_line` writes in people's chat by itself, and `pack_chat_hourly_right` puts people in a room by itself: the owner opens each.
 * `pack_leader_welcome`, `saturday_plan_push`, `coach_plan_deadline`, `send_approval_gate`, `quality_morning_summary`, `pain_alert_management`, `signup_rejection_mail`, `signup_received_mail_app` and `signup_approved_mail_app` change what people are sent: the owner opens them.
 * `approved_app_link` adds a button to the approval mail: the owner opens it.
 * `signup_pending_words` changes what a new person reads while waiting: the owner opens it.
 * `web_signup_v3` changes the public sign-up: the owner opens it.
 * `shelter_button` sends people somewhere during an attack, and `shelter_alert_read` reads an outside file for it: the owner opens both.
 * `shared_address_room` loosens a limit on a public form: the owner opens it.
 * `plan_ready_one_message` changes what people are sent: the owner opens it.
 * `wellness_west_nights` adds Garmin reads: the owner opens it.
 * `club_week_club_staff_only` says who may write the club's week: the owner opens it.
 * `signup_mail_follows_routing` changes who is mailed an applicant's name and address: the owner opens it.
 * `birth_date_first_jan_check` adds a question to the form a new person fills in: the owner opens it.
 * `native_join_sent_before` adds a page to the form a new person fills in: the owner opens it.
 * `native_join_mail_check` adds a question to the form a new person fills in: the owner opens it.
 * `native_next_race` adds a screen to every runner's app: the owner opens it.
 * `native_opening_film` replaces the first thing everybody sees in the app: the owner opens it.
 * `native_prep_week_dates` changes the words of the runners' plan messages: the owner opens it.
 * `native_today_screen` replaces the top of the screen a runner opens every day: the owner opens it.
 * `native_share_simple` replaces the share of a run: the owner opens it, first for one person.
 * `native_club_numbers` replaces a page members see: the owner opens it, first for one person.
 * The new screens of 31.12, from `native_new_look` to `native_coach_shell_r14`, replace what members see: the owner opens each, first for one person.
 * `native_feed_new` replaces the whole feed: the owner opens it, first for one person. `native_chat_look` redraws the whole chat: the same.
 * `native_outside_switches` lets the app ask Google what is open, and `native_release_tester` says who a version's testers are: the owner opens both.
 * `no_run_alert_handled` hides an alert from the other staff: the owner opens it.
 * `apple_signin`, `native_apple_signin` and `garmin_account_change` are about accounts, `run_chat_ai` about what an outside service reads.
 * `photo_folder_closes` changes permissions in the club's Drive: the owner opens it.
 * `publish_cut_giveback` lets the clock change a week a person began to publish: the owner opens it.
 * `club_week_copy_checked` is one rule for the whole club: the owner opens it.
 * `month_no_club_week` waits for an app version: the owner opens it.
 * `analytics_id_only` is one rule for the whole club: the owner opens it.
 * `match_at_publish`, `own_week_takes_run`, `match_by_hour` and `academy_coach_match` work on stored matches for the whole club: the owner opens them.
 * `score_one_truth` changes scores for the whole club: the owner opens it.
 * `health_declaration` asks members about their health, and `health_declaration_reminders` writes to them: the owner opens both.
 * `chat_reports_in_list` waits for migration 462 and for `native_chat_reports_list`, the app's screen for it, and `removed_member_chat_closes` takes people out of their chats: the owner opens both.
 * `plan_kept_outside` stops sends to watches, and `plan_kept_outside_person` is set on the trainee's page (api/academy/monitor-only), which asks whose trainee it is.
 * `easy_week_club` stops the pack's workouts for a runner, and `easy_week_club_person` is set on the runner's page (api/staff/easy-week), which asks who may.
 * `injured_pack` and `native_injured_pack` show who in the club is marked injured and stop the packs' workouts for several runners together: the owner opens both.
 * `native_trainee_contact_more` shows a trainee's phone and changes their coach, and `native_trainee_health_rows` shows a pain report: the owner opens both.
 * `native_trainee_menu_page` moves the menu that holds them to a trainee's main page: the owner opens it.
 * `native_watch_fix_send` and `native_watch_send_ready` send to people's watches: the owner opens them.
 * `book_club_to_trainee` puts a club workout in a trainee's week in paces worked out for them: the owner opens it.
 * `workout_book_no_duplicates` changes what a coach may save to the shared book, and `workout_book_tidy` how it looks: the owner opens both.
 * `u21_contact_only` opens a form that takes the details of minors: the owner opens it.
 * `usage_view` opens a page about who uses the app, which only the super user can read.
 * `super_user_roles` changes who may make somebody an admin, and `super_user_all_roles` lets the super user give the other roles with a record: the owner opens both.
 * `academy_one_programme` publishes a week to many trainees at once, and `native_academy_one_programme` opens its screens: the owner opens both.
 * `native_feed_pack_card` shows members how their packmates ran, by name: the owner opens it.
 * `pack_manage_right` and `academy_manages_club_packs` say who may manage the club's packs: the owner opens both.
 * `manager_share_run` lets a manager share other people's runs: the owner opens it.
 * `pack_pace_view` shows members how their packmates ran, by name: the owner opens it.
 * `packs_both` and `native_packs_both` put names, a goal and moves on one page, and `academy_sees_club_injured` shows who is injured: the owner opens each.
 * `academy_open_packs` lets every coach open a pack of the academy: the owner opens it.
 */
export const ADMIN_ONLY_FEATURES: readonly FeatureKey[] = ['academy_coach_match', 'wellness_west_nights', 'birth_date_first_jan_check', 'score_one_truth', 'plan_ready_one_message', 'club_week_club_staff_only', 'shared_address_room', 'native_academy_one_programme', 'native_feed_pack_card', 'pack_pace_view', 'manager_share_run', 'u21_contact_only', 'signup_mail_follows_routing', 'signup_pending_words', 'packs_both', 'native_packs_both', 'academy_open_packs', 'academy_sees_club_injured', 'academy_one_programme', 'injured_pack', 'native_injured_pack', 'usage_view', 'super_user_roles', 'super_user_all_roles', 'pack_manage_right', 'academy_manages_club_packs', 'native_watch_fix_send', 'native_watch_send_ready', 'watch_changed_days_only', 'academy_resend_apple', 'resend_published_only', 'workout_book_no_duplicates', 'workout_book_tidy', 'book_club_to_trainee', 'missed_streak_leaders', 'no_run_alert_handled', 'club_week_copy_checked', 'native_trainee_contact_more', 'native_trainee_menu_page', 'native_trainee_health_rows', 'easy_week_club', 'easy_week_club_person', 'chat_reports_in_list', 'removed_member_chat_closes', 'club_sponsors', 'coach_garmin_link_broken', 'academy_report_no_plan', 'academy_report_sunday_week', 'cancelled_run_tell_rest', 'told_by_last_message', 'club_sponsor_benefits', 'match_at_publish', 'own_week_takes_run', 'match_by_hour', 'month_no_club_week', 'file_library', 'watch_new_before_old', 'native_week_sun_sat', 'pain_answers_to_leaders', 'inquiries_access', 'waiting_names_guarded', 'native_club_tabs', 'native_pro_four_tabs', 'native_white_papers', 'pro_white_papers_pdf', 'member_change_messages', 'native_event_delete', 'native_photos_auto_publish', 'academy_missed_streak', 'coach_runs_without_plan', 'native_runs_without_plan', 'native_academy_planning_look', 'native_week_tab_homes', 'coach_cover', 'native_inquiries_card', 'routed_alerts_all_roles', 'pack_request_declined_push', 'pack_move_true_words', 'event_update_true_words', 'volume_by_run_day', 'native_event_cancel', 'native_watch_try_own', 'signin_ledger', 'staff_old_browser_refused', 'delete_sent_refused', 'native_photo_link', 'native_look_six', 'photo_folder_closes', 'watch_club_after_academy', 'watch_cancelled_off', 'watch_send_after_approval', 'watch_ran_by_content', 'watch_second_workout', 'day_session_second', 'native_day_session_second', 'native_second_workout_app', 'native_club_second_workout', 'staff_new_device_step', 'signin_any_case', 'removed_reason_line', 'member_set_email', 'merge_moves_apple', 'self_delete_proven_address', 'self_delete_form_note', 'signin_neutral_answer', 'signin_password', 'join_account_first', 'staff_password_reset', 'staff_shared_password_closed', 'self_delete_everything', 'member_lifecycle', 'garmin_account_change', 'injury_staff_only', 'native_easy_week', 'pain_alert_management', 'pack_leader_welcome', 'pack_chat_joined_line', 'publish_cut_giveback', 'saturday_plan_push', 'quality_morning_summary', 'feedback_quality_hour', 'important_workout_mark', 'signup_rejection_mail', 'run_chat_ai', 'apple_signin', 'native_apple_signin', 'deletion_left_open_notice', 'deletion_finish', 'native_deletion_ask_again', 'club_records_serve_old', 'only_me_everywhere', 'health_declaration', 'health_declaration_reminders', 'club_result_approval', 'plan_kept_outside', 'plan_kept_outside_person', 'analytics_id_only', 'coach_plan_deadline', 'send_approval_gate', 'native_chat_reports_list', 'chat_reports_mail_ends', 'native_prep_week_dates', 'native_next_race', 'native_today_screen', 'signup_received_mail_app', 'signup_approved_mail_app', 'approved_app_link', 'native_join_mail_check', 'native_join_sent_before', 'pack_chat_hourly_right', 'native_coach_pro', 'native_pack_vs_plan', 'native_opening_film', 'native_trainee_pro', 'native_share_simple', 'native_club_numbers', 'native_new_look', 'native_outside_switches', 'native_release_tester', 'native_feed_new', 'native_chat_look', 'native_library_r3', 'group_weeks', 'native_one_planner', 'native_run_lane', 'native_entry_tour', 'native_profile_setup', 'native_member_card_more', 'native_today_v28g', 'native_day_detail_r17', 'native_pro_subtabs_r4', 'native_postrun_sheet', 'native_postrun_v5', 'native_report_sheet_v28b', 'native_pain_followup_r8', 'native_comments_r8', 'native_feed_v13', 'native_share_run_r15', 'native_profile_u21', 'native_my_data', 'native_sleep_nights', 'native_teammate_r15', 'native_club_flagship', 'native_event_flagship', 'native_event_editor_r19', 'native_sponsors_r5', 'native_notifications_v4', 'native_connections_flagship', 'native_strava_connected_r2', 'native_connect_staff_hint', 'native_settings_r5', 'native_settings_hub_r20', 'native_settings_personal_read', 'native_settings_signout_sheet', 'native_help_about_r3', 'native_edge_states_r10', 'native_academy_home_order', 'native_coach_shell_r14', 'web_signup_v3', 'shelter_button', 'shelter_alert_read'];
/** Read by the server alone: /api/features/me names them only to whoever may manage switches. */
export const SERVER_READ_FEATURES: readonly FeatureKey[] = ['wellness_west_nights', 'score_one_truth', 'plan_ready_one_message', 'club_week_club_staff_only', 'shared_address_room', 'pack_pace_view', 'signup_mail_follows_routing', 'academy_sees_club_injured', 'injured_pack', 'usage_view', 'super_user_roles', 'super_user_all_roles', 'club_week_copy_checked', 'easy_week_club_person', 'chat_reports_in_list', 'removed_member_chat_closes', 'signin_ledger', 'staff_old_browser_refused', 'staff_new_device_step', 'signin_any_case', 'removed_reason_line', 'merge_moves_apple', 'self_delete_proven_address', 'signin_neutral_answer', 'signin_password', 'join_account_first', 'staff_password_reset', 'staff_shared_password_closed', 'plan_kept_outside', 'plan_kept_outside_person', 'chat_reports_mail_ends', 'signup_received_mail_app', 'signup_approved_mail_app', 'approved_app_link', 'pack_chat_hourly_right', 'web_signup_v3'];
export function isAdminOnlyFeature(feature: string | undefined): boolean {
  return typeof feature === 'string' && (feature.startsWith('native_mgmt_') || (ADMIN_ONLY_FEATURES as readonly string[]).includes(feature));
}

const has = (c: ToggleCaller, role: string) => c.role === role || !!c.roles?.includes(role);

export function isAdminCaller(c: ToggleCaller): boolean {
  return c.isSuperUser || has(c, 'admin');
}

export function isAcademyManagerCaller(c: ToggleCaller): boolean {
  return has(c, 'academy_manager');
}

/** Which scope types this caller may write at all — what the management screen offers. */
export function allowedScopeTypes(c: ToggleCaller): ScopeType[] {
  if (c.isSuperUser) return [...SCOPE_TYPES];
  if (isAdminCaller(c)) return SCOPE_TYPES.filter((t) => t !== 'club');
  const out: ScopeType[] = [];
  if (isAcademyManagerCaller(c) || has(c, 'coach') || has(c, 'academy_coach')) out.push('athlete');
  if (isAcademyManagerCaller(c)) out.push('academy');
  return out;
}

/**
 * The one decision every write route asks. A body field never widens it: the
 * route derives `coachedByCaller` and `isAcademy` from the DB, not the request.
 */
export function mayToggle(c: ToggleCaller, t: ToggleTarget): boolean {
  if (t.scopeType !== 'athlete' && isPersonalFeature(t.feature)) return false; // nobody, the owner included
  // Owner 12.12: the whole club, and the owner's own row, are his alone — not every admin's.
  if (t.scopeType === 'club') return c.isSuperUser;
  if (t.scopeType === 'athlete' && c.athleteId && t.scopeId === c.athleteId) return c.isSuperUser;
  if (isAdminCaller(c)) return true;
  if (isAdminOnlyFeature(t.feature)) return false;
  if (t.scopeType === 'academy') return isAcademyManagerCaller(c) && t.scopeId === ACADEMY_SCOPE_ID;
  if (t.scopeType !== 'athlete' || !t.athlete) return false;
  if (c.athleteId && t.scopeId === c.athleteId) return false; // nobody gates themselves in
  if (isAcademyManagerCaller(c) && t.athlete.isAcademy) return true;
  if (t.athlete.coachedByCaller && (has(c, 'coach') || has(c, 'academy_coach'))) return true;
  return false;
}

/**
 * Does this coach coach this athlete? Club coach (`coach`): every club runner who is
 * not an academy trainee, plus academy trainees they are linked to. Academy coach:
 * only linked trainees.
 */
export function coachesAthlete(c: ToggleCaller, a: { isAcademy: boolean; academyCoachIds: string[] }): boolean {
  if (!c.athleteId) return false;
  if (a.academyCoachIds.includes(c.athleteId)) return true;
  return !a.isAcademy && has(c, 'coach');
}

/** Which athletes the caller's management screen lists. */
export function visibleToManager(c: ToggleCaller, a: { isAcademy: boolean; academyCoachIds: string[] }): boolean {
  if (isAdminCaller(c)) return true;
  if (isAcademyManagerCaller(c) && a.isAcademy) return true;
  return coachesAthlete(c, a);
}
