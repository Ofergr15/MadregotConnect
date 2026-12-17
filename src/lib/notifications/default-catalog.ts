import { DEFAULT_TEAMMATE_RUNS, KIND_CATEGORY, defaultsFor, kindCategory, type PushCategory } from '@/lib/notifications/prefs';

/**
 * What every member gets BY DEFAULT — the admin's read-only view (Settings → התראות ניהול,
 * GET /api/admin/notifications `defaults`). Owner request 15.12.
 *
 * Built from KIND_CATEGORY and defaultsFor(), the same two things the senders and the badge read,
 * so it cannot list a kind the app doesn't map or show a default the send path doesn't apply. The
 * only thing written here is the PREVIEW: a sample of the push as it shows on a phone, in Hebrew,
 * with sample names. notificationDefaultsCatalog.test.ts fails if a mapped kind has no preview.
 */
export interface KindPreview { title: string; body: string }

export const KIND_PREVIEW_HE: Record<string, KindPreview> = {
  kudos_activity: { title: 'ריצה בקבוצה', body: 'דנה כהן סיימה ריצה · 12.4 ק"מ' },
  kudos: { title: 'דנה כהן נתנה לך כל הכבוד 👏', body: 'על הריצה של הבוקר' },
  like: { title: 'דנה כהן אהבה את הפוסט שלך', body: '' },
  comment: { title: 'דנה כהן הגיבה', body: 'איזה קצב! כל הכבוד' },
  coach_comment: { title: 'יוסי (מאמן) הגיב על הריצה שלך', body: 'יפה מאוד, תשמור על זה ביום חמישי' },
  coach_kudos: { title: 'יוסי (מאמן) אהב את הריצה שלך', body: '' },
  mention: { title: 'תיוג בתגובה מ־דנה כהן 🏷️', body: '@אבי נרוץ יחד מחר?' },
  follow: { title: 'דנה כהן עוקבת אחריך', body: '' },
  training_before: { title: 'האימון של מחר', body: '10 ק"מ קל · 5:30 בפארק' },
  activity_sync_editor: { title: 'הריצה נקלטה', body: '12.4 ק"מ · 5:02 לק"מ' },
  workout_detected: { title: 'זיהינו את האימון שלך', body: 'הריצה של הבוקר שויכה לאימון האיכות' },
  post_workout_prompt: { title: 'איך היה האימון?', body: 'משוב למאמן בשתי לחיצות' },
  shoe_limit: { title: 'הנעליים מתקרבות לסוף', body: 'Pegasus 40 · 720 ק"מ' },
  watch_disconnected: { title: 'השעון לא מחובר', body: 'האימון של מחר לא הגיע לשעון' },
  watch_evening: { title: 'האימון של מחר בשעון?', body: 'לבדוק שהשעון מסונכרן' },
  day_session_watch: { title: 'איך הלך האימון ששלחת', body: '14 מתוך 18 רצו את האימון' },
  academy_test_before: { title: 'מבחן מחר', body: '3 ק"מ · 07:00 במסלול' },
  academy_test_after: { title: 'איך הלך המבחן?', body: 'להזין את התוצאה' },
  academy_morning: { title: 'היום באימון', body: '8 ק"מ קל + 6 האצות' },
  badge: { title: 'תג חדש 🏅', body: '100 ק"מ בחודש' },
  race_live: { title: 'דנה כהן סיימה! 🏁', body: 'מרתון תל אביב · 3:12:40' },
  race_official_result: { title: 'תוצאה רשמית', body: 'דנה כהן · מרתון תל אביב · 3:12:40' },
  race_official_result_self: { title: 'התוצאה הרשמית שלך', body: 'מרתון תל אביב · 3:12:40' },
  plan_pushed: { title: 'האימונים בשעון', body: 'השבוע נשלח לשעון שלך' },
  plan_ready: { title: 'התוכנית לשבוע עלתה', body: 'לראות את האימונים' },
  plan_published: { title: 'התוכנית לשבוע עלתה', body: 'לראות את האימונים' },
  program_week_missing: { title: 'אין עדיין תוכנית לשבוע הבא', body: 'המאמן עובד עליה' },
  day_session: { title: 'אימון חדש מיוסי', body: 'שבת · 07:00 · 16 ק"מ' },
  day_session_late: { title: 'המאמן מאחר', body: 'מתחילים ב-07:15' },
  feedback_reply: { title: 'יוסי (מאמן) ענה לך', body: 'מעולה, נמשיך ככה' },
  coach_message: { title: 'הודעה מיוסי (מאמן)', body: 'דבר איתי אחרי האימון' },
  pain_followup: { title: 'איך הכאב היום?', body: 'לעדכן את המאמן' },
  pain_reply: { title: 'יוסי (מאמן) ענה על הדיווח', body: 'תנוח יומיים ונבדוק' },
  academy_test_request: { title: 'המאמן מבקש מבחן', body: 'מה תוצאת המבחן האחרון שלך?' },
  academy_test_invite: { title: 'הוזמנת למבחן', body: 'לבחור מועד' },
  academy_test_approved: { title: 'המבחן אושר', body: 'נתראה במסלול' },
  academy_test_analysis: { title: 'ניתוח המבחן מוכן', body: 'לראות מה יצא' },
  academy_band_set: { title: 'נקבעה לך דבוקה', body: 'דבוקה 2' },
  academy_pace_update: { title: 'הקצבים עודכנו', body: 'הקצבים שלך מהירים יותר' },
  academy_removed: { title: 'יצאת מהאקדמיה', body: '' },
  academy_trainee_joined: { title: 'דנה כהן הצטרפה', body: 'אפשר להתחיל תוכנית' },
  academy_band_missing: { title: 'דנה כהן הצטרפה', body: 'עוד אין לה דבוקה' },
  academy_plan_saved: { title: 'התוכנית שלך נשמרה', body: 'מתחילה ביום ראשון' },
  academy_missed_week: { title: 'שבוע בלי אימונים', body: 'הכל בסדר?' },
  academy_test_confirmed: { title: 'דנה כהן אישרה מבחן', body: 'שני · 07:00' },
  academy_test_other_time: { title: 'דנה כהן מבקשת מועד אחר', body: 'אפשר ברביעי?' },
  academy_test_submitted: { title: 'דנה כהן הזינה תוצאה', body: '3 ק"מ · 11:40' },
  academy_message: { title: 'הודעה מדנה כהן', body: 'אפשר להזיז את האימון?' },
  academy_feedback: { title: 'משוב מהמאמן', body: 'אימון טוב, הקצב היה מדויק' },
  academy_goal_set: { title: 'דנה כהן קבעה מטרה', body: 'מרתון תל אביב · 3:15' },
  academy_questions_answered: { title: 'דנה כהן ענתה על השאלון', body: '4 ימים · 50 ק"מ בשבוע' },
  academy_read_nudge: { title: 'יוסי (מאמן) מבקש לקרוא', body: 'התוכנית לשבוע' },
  academy_week_moment: { title: 'יוסי: התוכנית לשבוע', body: 'שבוע עומס, שומרים על הקל קל' },
  academy_trainee_assigned: { title: 'מתאמנת חדשה', body: 'דנה כהן' },
  academy_trainee_removed: { title: 'מתאמנת הועברה', body: 'דנה כהן' },
  academy_coach_role_removed: { title: 'מאמן יצא מהאקדמיה', body: 'יוסי · 3 מתאמנים שוחררו' },
  pack_moved: { title: 'עברת דבוקה', body: 'מעכשיו בדבוקה 2' },
  custom: { title: 'הודעה מהמועדון', body: 'אין אימון ביום שישי' },
  survey: { title: 'סקר חדש', body: 'איזה יום נוח לאימון ארוך?' },
  survey_reminder: { title: 'עוד לא ענית על הסקר', body: 'איזה יום נוח לאימון ארוך?' },
  club_story: { title: 'סיפור חדש מהמועדון', body: 'השבוע של הקבוצה' },
  perk_new: { title: 'הטבה חדשה', body: '15% בחנות הריצה' },
  photos_import: { title: 'תמונות חדשות', body: 'מאימון הבוקר' },
  photos_tagged: { title: 'מצאנו אותך בתמונות', body: '3 תמונות מאימון הבוקר' },
  quality_session: { title: '📸 אימון האיכות של הבוקר', body: '14 כבר סיימו. לבחור רץ מכל דבוקה ולשתף.' },
  session_photos: { title: 'תמונות מאימון האיכות', body: 'אינטרוולים 6×1000' },
  podium_round: { title: 'הזמנת פודיום נפתחה', body: 'עד יום חמישי' },
  podium_reminder: { title: 'תזכורת: הזמנת פודיום', body: 'נסגרת מחר' },
  podium_update: { title: '✏️ ההזמנה שלך מפודיום עודכנה', body: 'סה״כ עכשיו ₪420' },
  event_new: { title: 'אירוע חדש', body: 'מרוץ הלילה · 12.3' },
  event_tomorrow: { title: 'מחר: מרוץ הלילה', body: 'בשעה 19:00 · נמל תל אביב' },
  event_registration_closing: { title: 'ההרשמה נסגרת', body: 'מרוץ הלילה · עד מחר' },
  cheer: { title: 'עידוד מהמועדון 📣', body: 'בהצלחה במרתון!' },
  week_summary: { title: 'השבוע שלך', body: '48 ק"מ · 5 ריצות' },
  weekly_report: { title: 'השבוע שלך', body: '48 ק"מ · 5 ריצות · 5:10 לק"מ' },
  core_welcome: { title: 'ברוך הבא לגרעין', body: 'מעכשיו ברשימת רצי הגרעין' },
  watch_sync: { title: 'האימון הגיע מהשעון', body: 'לראות בפיד' },
  workout_share: { title: 'דנה כהן שיתפה איתך אימון', body: '6×1000 בקצב 4:10' },
  workout_share_response: { title: 'דנה כהן ענתה על השיתוף', body: 'אני בפנים!' },
  meetup_posted: { title: 'ריצה משותפת חדשה', body: 'דנה כהן · שבת 06:30 · 15 ק"מ' },
  meetup_accepted: { title: 'אושרת לריצה', body: 'שבת 06:30 עם דנה כהן' },
  meetup_promoted: { title: 'התפנה מקום', body: 'נכנסת לריצה של שבת' },
  meetup_message: { title: 'הודעה בריצה המשותפת', body: 'דנה כהן: נפגשים בכניסה' },
  meetup_time_changed: { title: 'השעה השתנתה', body: 'הריצה: 06:30 ← 07:00' },
  meetup_reminder: { title: 'תזכורת לריצה', body: 'מחר 06:30 עם דנה כהן' },
  meetup_soon: { title: 'הריצה בעוד שעה', body: 'דנה כהן · 06:30' },
  meetup_request: { title: 'בקשה להצטרף לריצה', body: 'דנה כהן · שבת 06:30' },
  meetup_joined: { title: 'דנה כהן הצטרפה לריצה', body: 'שבת 06:30' },
  club_update: { title: 'עדכון מהמועדון', body: 'שינוי במסלול של שבת' },
  club_update_mention: { title: 'תויגת בעדכון', body: 'יוסי: @דנה תובילי את דבוקה 2' },
  academy_move_in_nudge: { title: 'עוד צעד אחד לאקדמיה', body: 'לחבר את השעון' },
  meetup_cancelled: { title: 'הריצה בוטלה', body: 'שבת 06:30 עם דנה כהן' },
  group_chat_message: { title: 'דבוקה 2', body: 'דנה כהן: מי מגיע מחר?' },
  group_chat_mention: { title: 'תיוג מ־דנה כהן', body: '@אבי אתה מגיע?' },
  feed_post: { title: 'דנה כהן פרסמה', body: 'בוקר מטורף בפארק' },
  // Staff only (management): to coaches and admins.
  signup_request: { title: 'בקשת הצטרפות חדשה', body: 'דנה כהן מחכה לאישור' },
  account_delete_request: { title: 'בקשת מחיקת חשבון', body: 'דנה כהן' },
  content_report: { title: 'דיווח על תוכן', body: 'תגובה בפיד' },
  group_change_request: { title: 'בקשת מעבר קבוצה', body: 'דנה כהן · לדבוקה 1' },
  academy_applicant: { title: 'מועמדת לאקדמיה', body: 'דנה כהן' },
  academy_band_missing_no_coach: { title: 'מתאמנת בלי מאמן ובלי דבוקה', body: 'דנה כהן' },
  problem_report: { title: 'דיווח על תקלה', body: 'דנה כהן: האימון לא הגיע לשעון' },
  workout_delivery_failed: { title: 'אימון לא הגיע לשעון', body: 'דנה כהן · יום שלישי' },
  sync_stalled: { title: 'הסנכרון נתקע', body: 'דנה כהן · 3 ימים' },
  session_folder_failed: { title: 'תיקיית תמונות לא נוצרה', body: 'אימון האיכות של רביעי' },
  session_folder: { title: 'תיקיית התמונות מוכנה', body: 'אימון האיכות של רביעי' },
  video_budget: { title: 'תקציב וידאו', body: 'נוצלו 80%' },
  store_order: { title: 'הזמנה חדשה בחנות', body: 'דנה כהן · חולצת מועדון' },
  podium_approval: { title: '💳 דנה כהן מעל התקציב בפודיום', body: '₪520 מתוך ₪400. צריך לאשר.' },
  podium_locked: { title: 'הזמנת פודיום ננעלה', body: '22 הזמנות' },
  feedback_alert: { title: 'משוב חדש', body: 'דנה כהן · כאב בברך' },
  availability_change: { title: 'דנה כהן בפציעה', body: 'עד 20.12' },
  pain_report: { title: 'דיווח כאב', body: 'דנה כהן · ברך שמאל' },
  pain_no_checkin: { title: '14 יום בלי עדכון', body: 'דנה כהן · ברך שמאל' },
  push_approval: { title: 'התראות מחר מחכות לאישור', body: '18 התראות לפני אימון' },
  champions_pending: { title: 'שיאים מחכים לאישור', body: '3 שיאים חדשים' },
  content_draft: { title: '📝 דנה כהן מבקשת לפרסם', body: 'בתוכן — מחכה לאישורך' },
  plan_lock_release: { title: 'בקשה לסיים עריכה', body: 'בקשה מ־יוסי לערוך את תוכנית השבוע' },
  plan_parse_done: { title: 'התוכנית נקראה', body: 'לבדוק ולפרסם' },
  week_setup_done: { title: 'השבוע הוגדר', body: 'כל הדבוקות מוכנות' },
  quiet_deferred: { title: 'דיווח כאב', body: 'דנה כהן · נשלח אחרי השעות השקטות' },
};

export type DefaultState = 'on' | 'off' | 'picked';

export interface DefaultCatalogRow {
  kind: string;
  category: PushCategory;
  /** A runner who never opened Settings. `picked` = only runners they chose (none by default). */
  runner: DefaultState;
  /** A coach/admin who never opened Settings (the social-quiet staff baseline). */
  staff: DefaultState;
  preview: KindPreview | null;
}

function stateFor(kind: string, isStaff: boolean): DefaultState {
  const category = kindCategory(kind);
  if (!category) return 'on';
  if (kind === 'kudos_activity') {
    // Muted outright when the member's teammates switch is (staff baseline); else the default scope.
    return defaultsFor(isStaff).teammates === false ? 'off' : DEFAULT_TEAMMATE_RUNS.scope === 'all' ? 'on' : DEFAULT_TEAMMATE_RUNS.scope;
  }
  return (defaultsFor(isStaff) as Record<string, boolean>)[category] === false ? 'off' : 'on';
}

/** One row per mapped kind, in KIND_CATEGORY order. */
export function defaultCatalog(): DefaultCatalogRow[] {
  return Object.keys(KIND_CATEGORY).map((kind) => ({
    kind,
    category: kindCategory(kind) as PushCategory,
    runner: stateFor(kind, false),
    staff: stateFor(kind, true),
    preview: KIND_PREVIEW_HE[kind] ?? null,
  }));
}
