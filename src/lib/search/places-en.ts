/**
 * The names in lib/search/places.ts and lib/admin/manage-groups.ts in English, by the Hebrew text: those lists
 * stay as they are, the screens ask `placeText` at the moment of showing. A text with no row here is shown as it is.
 */
export const PLACE_EN: Readonly<Record<string, string>> = {
  // a member's own settings
  'מי רואה את גרף הדופק שלי': 'Who sees my heart rate chart', 'פרופיל ← פרטים אישיים · מתג': 'Profile → Personal details · switch',
  'מידות ביגוד ונעליים': 'Clothing and shoe sizes', 'פרופיל ← פרטים אישיים': 'Profile → Personal details',
  'פרטים אישיים': 'Personal details', 'שם, טלפון, תאריך לידה': 'Name, phone, date of birth',
  'ההתראות שלי': 'My notifications', 'פרופיל ← התראות · מה מגיע אליך': 'Profile → Notifications · what reaches you',
  'השעון ומקור הנתונים': 'Watch and data source', 'פרופיל ← Garmin / Strava': 'Profile → Garmin / Strava',
  'הדבוקה שלי': 'My pack', 'פרופיל ← דבוקה · בקשת מעבר': 'Profile → Pack · ask to move',
  'השיאים שלי': 'My records', '5K · 10K · חצי · מרתון': '5K · 10K · Half · Marathon',
  'תגים': 'Badges', 'פרופיל ← תגים': 'Profile → Badges',
  'אתגרים': 'Challenges', 'פרופיל ← אתגרים': 'Profile → Challenges',
  'טבלאות': 'Leaderboards', 'פרופיל ← טבלאות': 'Profile → Leaderboards',
  'השלמת הפרופיל': 'Complete your profile', 'מה עוד חסר': 'What is still missing',
  // staff
  'תפקידים והרשאות': 'Roles and permissions', 'מאמנים · גרעין · מנהלי מדרגות': 'Coaches · core · Madregot managers',
  'רצי גרעין': 'Core runners', 'תפקידים ← סינון "גרעין"': 'Roles → "Core" filter',
  'מנהלי מדרגות': 'Madregot managers', 'תפקידים ← סינון "מנהלים"': 'Roles → "Managers" filter',
  'תור הכניסה': 'Entry queue', 'מי מחכה לאישור': 'Who is waiting for approval',
  'יומן ההרשמות': 'Sign-up log', 'כל מי שנרשם': 'Everyone who signed up',
  'תחילת שבוע': 'Start of the week', 'התוכנית, ההתראות, האחראים': 'The plan, the notifications, who is in charge',
  'אימונים': 'Workouts', 'השבוע והמעקב': 'The week and follow-up',
  'ימי הולדת': 'Birthdays', 'מי חוגג ומה מתפרסם': 'Who is celebrating and what is posted',
  'סטוריז': 'Stories', 'מה עולה למעגל': 'What goes up in the circle',
  'סטוריז של הדבוקות': 'Pack stories', 'לפי דבוקה': 'By pack',
  'סקרים': 'Surveys', 'פתוחים, תוצאות ותזכורות': 'Open ones, results and reminders',
  'סקר חדש': 'New survey', 'לפרסם ← סקר': 'Publish → Survey',
  'הודעה לחברים': 'Message to members', 'לפרסם ← הודעה': 'Publish → Message',
  'תוכן': 'Content', 'תמונות, הודעות, סקרים, ברכות': 'Photos, messages, surveys, greetings',
  'עדכוני המועדון': 'Club updates', 'עדכונים מהצוות': 'Updates from the staff',
  'אנשים': 'People', 'כל החברים לפי אזור': 'All members by area',
  'מדרגות במספרים': 'Madregot in numbers', 'החשבונות, הק״מ, האקדמיה': 'Accounts, km, the academy',
  'אקדמיה': 'Academy', 'מתאמנים, מועמדים, לוח': 'Trainees, candidates, board',
  'דיווחים': 'Reports', 'באגים ובקשות': 'Bugs and requests',
  'חדר בקרה': 'Control room', 'מה קורה עכשיו': 'What is happening now',
  'בניית התוכנית ופרסום': 'Build and publish the plan', 'תוכנית שבועית לשעון': 'Weekly plan to the watch',
  'אימון מחר': "Tomorrow's session", 'הטקסט של מחר · וואטסאפ': "Tomorrow's text · WhatsApp",
  'דבוקות': 'Packs', 'הדבוקות והקצבים': 'The packs and their paces',
  // the management groups
  'כלי צוות': 'Staff tools',
  'מחכה לך': 'Waiting for you', 'הצטרפות, כאב ותשלומים — עם הפעולה': 'Join requests, pain and payments, with the action',
  'סיכום יומי': 'Daily summary', 'כמה רצו, מאמץ ותוכנית מול ביצוע, לפי דבוקה': 'How many ran, effort, and plan against actual, by pack',
  'מי עוד לא רץ': 'Who has not run yet', 'השבוע, לפי דבוקה, עם הודעה לכולם': 'This week, by pack, with a message to all of them',
  'העברת רץ לדבוקה': 'Move a runner to another pack', 'מה ישתנה בשעון — לפני שמאשרים': 'What will change on the watch, before you approve',
  'הודעות מתוזמנות': 'Scheduled messages', 'הודעות וסקרים לפי שעה וימים': 'Messages and surveys by time and day',
  'נוכחות לפי יום': 'Attendance by day', 'מי עשה צ׳ק־אין, ואישור בלחיצה': 'Who checked in, and approval in one tap',
  'המועדון': 'The club',
  'מה פותח כל תג': 'What unlocks each badge', 'האתגר החודשי': 'The monthly challenge',
  'חנות': 'Store', 'מוצרים, מידות ומלאי': 'Products, sizes and stock',
  'הטבות': 'Benefits', 'השותפים והקודים': 'Partners and codes',
  'התראות ותזכורות': 'Notifications and reminders',
  'בריאות ההתראות': 'Notification health', 'מה באמת הוצג בטלפונים': 'What the phones really showed',
  'התראות': 'Notifications', 'מה נשלח לחברים': 'What is sent to members',
  'תזכורות': 'Reminders', 'לפני אימון ובערב': 'Before a workout and in the evening',
  'הרשאות ותחזוקה': 'Permissions and maintenance',
  'הרשאות': 'Permissions', 'מי רואה ומפרסם מה, עמודים והתראות ניהול': 'Who sees and publishes what, pages and staff alerts',
  'תפקידים': 'Roles', 'מאמנים, מנהלים, גרעין': 'Coaches, managers, core',
  'שגיאות השרת': 'Server errors', 'מה נשבר השבוע ובאיזו תדירות': 'What broke this week and how often',
  'מצב תחזוקה': 'Maintenance mode', 'מי נכנס בזמן תחזוקה': 'Who can enter during maintenance',
  'כל ההגדרות': 'All settings', 'כל השאר': 'Everything else',
};

/** A place's name or line in the reader's language. A line of "group · line" is read in its two parts. */
export function placeText(locale: string, text: string): string {
  if (locale === 'he') return text;
  if (PLACE_EN[text]) return PLACE_EN[text];
  const at = text.indexOf(' · ');
  return at < 0 ? text : `${placeText(locale, text.slice(0, at))} · ${placeText(locale, text.slice(at + 3))}`;
}
