import { DEFAULT_NOTIFICATION_LOCALE, isSupportedNotificationLocale, type NotificationLocale } from './locale';
import type { PushCopy } from './copy';
import type { MomentKind } from '@/lib/academy/week-moments';

/**
 * SC-5: push wording as data — one he/en pair per message, `{name}` placeholders.
 *
 * copy.ts holds the notifications that need logic per language (gendered
 * Hebrew verbs, list joining, day names). Everything here is a fixed sentence
 * with slots, which is the shape most of the still-hardcoded Hebrew pushes
 * have; keeping it as a table means a parity test can check that every key has
 * both languages with the same slots, so an English recipient never gets a
 * lock-screen line with a missing name or a raw `{count}` in it.
 *
 * Why not messages/he.json with next-intl: same reason as copy.ts — these are
 * sent from cron jobs and sync routes with no request and no React, and the web
 * bundle has no use for staff-only push copy.
 *
 * The Hebrew is pinned by notificationsCatalog.test.ts. It addresses nobody in the
 * masculine (B30, pushHebrewNeutral.test.ts); only `core.welcome.female*` is gendered,
 * and only for somebody whose gender is known.
 *
 * Choosing the language: callers pass the recipient's NotificationLocale
 * (athletes.notification_prefs.language, resolved by notifyAthlete /
 * notifyStaff / sendNotification's `copy: (locale) => …`). Anything that is not
 * 'he' or 'en' falls back to Hebrew.
 */

type Entry = Readonly<Record<NotificationLocale, string>>;

export const PUSH_CATALOG = {
  // ── No data source yet (lib/data-sources/no-source-nudge.ts) ─────────────
  // Names no provider: Garmin refuses new connections from us, and whether to steer members to Strava is the owner's call.
  'connectSource.title': { he: 'הריצות שלך עוד לא מגיעות לאפליקציה', en: "Your runs aren't reaching the app yet" },
  'connectSource.body': {
    he: 'אפשר להיכנס לאפליקציה ולראות מה המצב.',
    en: 'Open the app to see where things stand.',
  },
  // ── The pack leader's welcome, and "somebody joined" to the leader (lib/packs/welcome-server.ts) ──
  'packWelcome.title': { he: 'ברוכים הבאים לדבוקה {pack}', en: 'Welcome to pack {pack}' },
  'packWelcome.body': { he: 'מאת {leader}', en: 'From {leader}' },
  'packWelcome.line': { he: '{leader}: {line}', en: '{leader}: {line}' },
  'packChat.joined': { he: 'הצטרפות חדשה לדבוקה: {name}', en: '{name} joined the pack' },
  'packJoin.title': { he: 'חדש בדבוקה {pack}', en: 'New in pack {pack}' },
  'packJoin.one': { he: 'הצטרפות חדשה: {name}. אפשר לשלוח ברכה מעמוד הדבוקה.', en: '{name} joined. You can send a welcome from the pack page.' },
  'packJoin.many': { he: '{count} הצטרפויות חדשות. אפשר לשלוח ברכה מעמוד הדבוקה.', en: '{count} people joined. You can send a welcome from the pack page.' },
  // ── An address the member added (lib/account/email-added.ts) ─────────────
  'emailAdded.title': { he: 'נוספה כתובת מייל לחשבון שלך', en: 'An email address was added to your account' },
  'emailAdded.body': {
    he: 'הכתובת {email} נוספה לחשבון, ואפשר להיכנס איתה. אם זה לא נעשה על ידך, כדאי לכתוב לצוות.',
    en: '{email} was added and can be used to sign in. If this wasn\'t you, please write to the team.',
  },
  // ── The way into the account changed (lib/account/sign-in-changed.ts) ───
  'signInChanged.password.title': { he: 'נבחרה סיסמה לחשבון שלך', en: 'A password was set for your account' },
  'signInChanged.password.body': {
    he: 'מעכשיו אפשר להיכנס איתה, ואחריה קוד במייל. אם זה לא נעשה על ידך, כדאי לכתוב לצוות.',
    en: 'It can now be used to sign in, followed by a code by email. If this wasn\'t you, please write to the team.',
  },
  'signInChanged.link.title': { he: 'הצוות שלח לך קישור לבחירת סיסמה', en: 'The team sent you a link to set a password' },
  'signInChanged.link.body': {
    he: 'הקישור מחכה במייל שלך ובתוקף לשעה. אם לא ביקשת אותו, כדאי לכתוב לצוות.',
    en: 'It is in your email and works for one hour. If you didn\'t ask for it, please write to the team.',
  },
  'signInChanged.apple.title': { he: 'חשבון Apple חובר לחשבון שלך', en: 'An Apple account was connected to your account' },
  'signInChanged.apple.body': {
    he: 'מעכשיו אפשר להיכנס איתו. אם זה לא נעשה על ידך, כדאי לכתוב לצוות.',
    en: 'It can now be used to sign in. If this wasn\'t you, please write to the team.',
  },
  // ── Podium store order (lib/podium/notify.ts) ────────────────────────────
  'podium.open.title': { he: '🛒 {round} פתוחה', en: '🛒 {round} is open' },
  'podium.open.body': {
    he: 'ג׳לים, וופלים ומשקאות מפודיום, עד {budget} לכל אחד. אפשר להזמין עד {until}.',
    en: 'Gels, waffles and drinks from Podium, up to {budget} each. Orders are open until {until}.',
  },
  'podium.remind.draft.title': { he: '⏰ ההזמנה שלך מפודיום עוד לא נשלחה', en: "⏰ Your Podium order hasn't been sent yet" },
  'podium.remind.draft.body': {
    he: 'יש לך סל שמחכה. צריך ללחוץ "שליחה" עד {until}.',
    en: 'Your basket is waiting. Tap "Send" by {until}.',
  },
  'podium.remind.title': { he: '⏰ {round} נסגרת מחר', en: '⏰ {round} closes tomorrow' },
  'podium.remind.body': {
    he: 'מי שרוצה ג׳לים ותזונה מפודיום, אפשר להזמין עד {until}.',
    en: 'Want gels or nutrition from Podium? You can order until {until}.',
  },
  'podium.locked.title': { he: '🔒 {round} נסגרה', en: '🔒 {round} is closed' },
  'podium.locked.body': {
    he: '{orders} הזמנות · {items} פריטים · ≈{total}.{over} הקובץ לפודיום מוכן.',
    en: '{orders} orders · {items} items · ≈{total}.{over} The Podium file is ready.',
  },
  'podium.locked.over': { he: ' {count} מעל התקציב.', en: ' {count} over budget.' },
  'podium.approval.title': { he: '💳 {name} מעל התקציב בפודיום', en: '💳 {name} is over the Podium budget' },
  'podium.approval.body': {
    he: '{total} מתוך {budget}. ההפרש {diff} על {name}. צריך לאשר.',
    en: '{total} of {budget}. {name} covers the {diff} difference. Needs your approval.',
  },
  'podium.approved.title': { he: '✅ ההזמנה שלך מפודיום אושרה', en: '✅ Your Podium order is approved' },
  'podium.approved.body': { he: 'סה״כ {total}.', en: 'Total {total}.' },
  'podium.approved.bodyOver': {
    he: 'סה״כ {total}. נשאר להעביר את ההפרש: {over}.',
    en: 'Total {total}. The difference still to transfer: {over}.',
  },
  'podium.rejected.title': { he: 'ההזמנה שלך מפודיום מעל התקציב', en: 'Your Podium order is over the budget' },
  'podium.rejected.body': { he: 'צריך להוריד ל-{budget} או לדבר עם המועדון.', en: 'Bring it down to {budget}, or talk to the club.' },
  'podium.edited.title': { he: '✏️ ההזמנה שלך מפודיום עודכנה', en: '✏️ Your Podium order was updated' },
  'podium.edited.body': { he: 'המועדון עדכן את ההזמנה. סה״כ עכשיו {total}.', en: 'The club updated your order. New total: {total}.' },
  'podium.orderedFor.title': { he: '🛒 הזמנה עבורך מפודיום · {actor}', en: '🛒 A Podium order for you · {actor}' },
  'podium.orderedFor.body': {
    he: 'סה״כ {total} מתוך {budget}. אפשר לראות ולשנות עד הסגירה.',
    en: 'Total {total} of {budget}. You can see it and change it until it closes.',
  },
  'podium.club': { he: 'המועדון', en: 'The club' },
  'podium.delivered.title': { he: '📦 ההזמנה שלך מפודיום אצלך', en: '📦 Your Podium order is in your hands' },
  'podium.delivered.partial': {
    he: 'קיבלת {got} מתוך {ordered} פריטים. {missing} לא הגיעו מהחנות ({missingValue}).',
    en: "You got {got} of {ordered} items. {missing} didn't arrive from the store ({missingValue}).",
  },
  'podium.delivered.all': { he: 'קיבלת את כל {got} הפריטים.', en: 'You got all {got} items.' },
  'podium.delivered.owes': { he: 'להעביר למועדון: {owes}.', en: 'To transfer to the club: {owes}.' },

  // ── Weekly plan (lib/plan-builder/server.ts) ─────────────────────────────
  'plan.published.title': { he: 'תוכנית חדשה', en: 'New plan' },
  'plan.published.body': { he: 'התוכנית לשבוע של {date} עלתה', en: 'The plan for the week of {date} is up' },
  // Item 153 (switch saturday_plan_push): once per runner and week. Packs quiet, academy with the week, online with the workouts.
  'plan.week.pack.title': { he: 'יש תוכנית חדשה לשבוע', en: "There's a new plan for the week" },
  'plan.week.academy.title': { he: 'התוכנית לשבוע מוכנה', en: 'The plan for the week is ready' },
  'plan.week.online.title': { he: 'התוכנית האישית לשבוע מוכנה', en: 'Your personal plan for the week is ready' },
  'plan.week.body': { he: 'השבוע שמתחיל ב-{date}', en: 'The week that starts on {date}' },
  'plan.week.days': { he: '(הימים והאימונים מהתוכנית האישית)', en: '(the days and workouts of the personal plan)' },
  'plan.week.prep': { he: 'שבוע {n} של ההכנה', en: 'Week {n} of the preparation' },
  'plan.changed.title': { he: 'עדכון בתוכנית', en: 'Plan update' },
  'plan.changed.staffTitle': { he: 'התוכנית עודכנה', en: 'The plan was updated' },
  'plan.ready.title': { he: 'התוכנית לשבוע עלתה', en: "This week's plan is up" },
  'plan.ready.body': { he: 'התוכנית לשבוע של {date} מחכה לך', en: 'The plan for the week of {date} is waiting for you' },
  'plan.parsed.title': { he: 'התוכנית נקראה', en: 'The plan has been read' },
  'plan.parsed.flags': { he: '{count} פריטים לבדיקה', en: '{count} items to check' },
  'plan.parsed.ready': { he: 'מוכנה לבדיקה', en: 'Ready for review' },
  'plan.parseFailed.title': { he: 'התוכנית לא נקראה', en: "The plan wasn't read" },
  'plan.parseFailed.body': { he: 'הקריאה לא הצליחה. אפשר להעלות שוב.', en: 'The reading failed. You can upload it again.' },
  // Names no trainee: it is read on a locked phone.
  // Item 142: to the owner alone, before a group send.
  'sendApproval.title': { he: 'לאשר שליחה? {what}', en: 'Approve this send? {what}' },
  'sendApproval.bodyGrows': { he: 'לכל מי שיש תוכנית לשבוע ועוד לא הגיעה הודעה על כך, כרגע {people}. בשעה {time}. בלי אישור זה לא יישלח.\nלאישור גם באתר: madregot.app/approve\n{text}', en: 'To everybody with a plan for the week who was not told of it, {people} for now. At {time}. Without approval it is not sent.\nAlso on the website: madregot.app/approve\n{text}' },
  'sendApproval.bodyNow': { he: 'אל {people} אנשים נכון לעכשיו, בשעה {time}. בלי אישור זה לא יישלח.\nלאישור גם באתר: madregot.app/approve\n{text}', en: 'To {people} people for now, at {time}. Without approval it is not sent.\nAlso on the website: madregot.app/approve\n{text}' },
  'sendApproval.body': { he: 'אל {people} אנשים, בשעה {time}. בלי אישור זה לא יישלח.\nלאישור גם באתר: madregot.app/approve\n{text}', en: 'To {people} people, at {time}. Without approval it is not sent.\nAlso on the website: madregot.app/approve\n{text}' },
  'plan.timedStopped.title': { he: 'שבוע שתוזמן לא פורסם', en: 'A scheduled week was not published' },
  'plan.timedStopped.body': {
    he: 'השבוע של {date} נשאר טיוטה, כי נשמר בו בינתיים שינוי אחר. כדאי לפתוח אותו, לבדוק את הימים ולפרסם שוב.',
    en: 'The week of {date} stays a draft, because another change to it was saved meanwhile. Open it, check the days and publish again.',
  },
  // plan_deadline (lib/plan-builder/deadline-server.ts): no names, and no hour at which it goes out to the runners.
  'plan.deadline.title': { he: 'להזין את התוכנית לשבוע של {date}', en: 'Enter the plan for the week of {date}' },
  'plan.deadline.body': { he: 'עד מחר, שבת, ב־14:00. חסר: {missing}.', en: 'By tomorrow, Saturday, 14:00. Missing: {missing}.' },
  'plan.deadline.covers': { he: ' כולל מי שאצלך בהחלפה: את התוכנית שלהם מזינים דרך ניהול האקדמיה.', en: ' This includes trainees you cover: their plan is entered by the academy manager.' },
  'plan.deadline.club': { he: 'השבוע של הדבוקות', en: "the packs' week" },
  'plan.deadline.one': { he: 'השבוע של מתאמן אחד', en: "one trainee's week" },
  'plan.deadline.many': { he: '{count} מתאמנים', en: '{count} trainees' },

  // ── Academy coach → trainees (week-moments-server.ts, read-nudge.ts) ─────
  'academy.coach': { he: 'המאמן', en: 'Your coach' },
  'academy.moment.plan': { he: '{coach}: התוכנית לשבוע', en: "{coach}: this week's plan" },
  'academy.moment.prep': { he: '{coach}: ההכנה למחר', en: '{coach}: getting ready for tomorrow' },
  'academy.moment.summary': { he: '{coach}: סיכום השבוע', en: '{coach}: the week in review' },
  'academy.readNudge.moment.title': { he: '{coach}: עוד לא קראת', en: "{coach}: you haven't read this yet" },
  'academy.readNudge.moment.body': {
    he: 'יש הודעה לשבוע הזה. לוקח דקה.',
    en: "There's a message from your coach for this week. It takes a minute.",
  },
  'academy.readNudge.pack.title': { he: '{coach}: התוכנית לשבוע כבר כאן', en: "{coach}: this week's plan is here" },
  'academy.readNudge.pack.body': { he: 'כדאי להציץ לפני האימון הבא.', en: 'Worth a look before your next session.' },

  // ── Staff crons (cron/tick, quality-session/server.ts) ───────────────────
  'result.approval.title': { he: '🏅 תוצאה ממתינה לאישור', en: '🏅 A result is waiting for approval' },
  'result.approval.one': { he: 'תוצאה של {name} ממתינה לאישור', en: 'A result of {name} is waiting for approval' },
  'result.approval.noName': { he: 'תוצאה חדשה ממתינה לאישור', en: 'A new result is waiting for approval' },
  'result.approval.many': { he: '{count} תוצאות ממתינות לאישור', en: '{count} results are waiting for approval' },
  'champions.pending.title': { he: '🏆 אלופי המדרגות', en: '🏆 Stair champions' },
  'champions.pending.one': { he: 'תוצאה אחת מחכה לאישור שלך', en: 'One result is waiting for your approval' },
  'champions.pending.many': { he: '{count} תוצאות מחכות לאישור שלך', en: '{count} results are waiting for your approval' },
  'quality.title': { he: '📸 {workout} של הבוקר', en: "📸 This morning's {workout}" },
  'quality.workout': { he: 'אימון האיכות', en: 'quality session' },
  'quality.body': { he: 'לבחור ריצה מכל דבוקה ולשתף.', en: 'Pick a runner from each pack and share.' },
  'qualitySummary.title': { he: 'סיכום האימון של {day}', en: 'Workout summary: {day}' },
  'qualitySummary.ran': { he: 'רצו {ran} מתוך {planned}.', en: '{ran} of {planned} ran.' },
  'qualitySummary.answered': { he: 'עד עכשיו ענו {n}.', en: '{n} answered so far.' },
  'quality.bodyDone': { he: '{count} כבר סיימו. לבחור ריצה מכל דבוקה ולשתף.', en: '{count} have finished. Pick a runner from each pack and share.' },

  // ── Photos ───────────────────────────────────────────────────────────────
  'photos.import.title': { he: '📸 תמונות חדשות עלו!', en: '📸 New photos are up!' },
  'photos.import.body': { he: 'תמונות מהריצה בתאריך {date} זמינות לצפייה', en: 'Photos from the {date} run are ready to view' },
  'photos.tagged.title': { he: '📸 מצאנו תמונות שלך!', en: '📸 We found photos of you!' },
  'photos.tagged.body': { he: '{count} תמונות מריצות קודמות מתויגות עליך', en: "You're tagged in {count} photos from past runs" },

  // ── Garmin delivery of a day session (lib/day-session/watch.ts) ──────────
  'watch.sync.title': { he: 'האימון של מחר נשלח ל־Garmin', en: "Tomorrow's session was sent to Garmin" },
  'watch.sync.body': {
    he: 'פתחו את Garmin Connect לרגע כדי שיסונכרן לשעון',
    en: 'Open Garmin Connect for a moment so it syncs to your watch',
  },
  'watch.coach.title': { he: 'נשלח ל־Garmin אצל {ok} מתוך {total}', en: 'Sent to Garmin for {ok} of {total}' },
  'watch.coach.all': {
    he: 'האימון נשלח ל־Garmin של כולם. הוא יופיע בשעון אחרי סנכרון',
    en: "The session reached everyone's Garmin. It shows on the watch after a sync",
  },
  'watch.coach.some': {
    he: '{missed} לא קיבלו. נגיעה כדי לראות מי ולשלוח שוב',
    en: "{missed} didn't get it. Tap to see who and send again",
  },
  'watch.coach.nobody': { he: 'האימון לא נשלח ל־Garmin', en: 'The session was not sent to Garmin' },
  'watch.coach.own': { he: 'תוכנית אישית ליום הזה נשארה אצל {own}', en: 'Kept their own plan for that day: {own}' },

  // ── Week setup, to the admins (lib/week-setup/server.ts tellWeekAdmins) ──
  'week.planUploaded.title': { he: '📋 התכנית לשבוע {date} עלתה', en: '📋 The plan for the week of {date} is up' },
  'week.planUploaded.body': {
    he: 'הועלתה על ידי {name} · אפשר להמשיך בסידור השבוע — תזונה, ימי איכות, התראות וסקרים',
    en: 'Uploaded by {name} · You can carry on with the week setup: nutrition, quality days, notifications and polls',
  },
  'week.done.title': { he: '{name}: {what} לשבוע מוכנים ✅', en: '{name}: {what} ready for the week ✅' },
  'week.done.body': {
    he: 'פותחים את "סידור השבוע" וממשיכים: התראות, סקרים וההודעה',
    en: 'Open "Week setup" and carry on: notifications, polls and the message',
  },
  'week.coach': { he: 'המאמן', en: 'The coach' },
  'week.section.workouts': { he: 'האימונים', en: 'workouts' },
  'week.section.nutrition': { he: 'התזונה', en: 'nutrition' },
  'week.section.quality': { he: 'ימי האיכות', en: 'quality days' },
  'week.section.notifications': { he: 'ההתראות', en: 'notifications' },
  'week.section.polls': { he: 'הסקרים', en: 'polls' },
  'week.section.message': { he: 'ההודעה', en: 'the message' },

  // ── Content drafts (access/publish-gate.ts, admin/content/drafts) ────────
  'draft.request.title': { he: '📝 בקשה לפרסום: {name}', en: '📝 {name} wants to publish' },
  'draft.request.body': { he: 'בתוכן — מחכה לאישורך', en: 'In Content, waiting for your approval' },
  'draft.someone': { he: 'מישהו', en: 'Someone' },
  'draft.approved.title': { he: '✅ אושר ופורסם', en: '✅ Approved and published' },
  'draft.approved.body': { he: 'מה ששלחת לאישור פורסם', en: 'What you sent for approval is now published' },
  'draft.rejected.title': { he: 'לא אושר הפעם', en: 'Not approved this time' },
  'draft.rejected.body': { he: 'מה ששלחת לאישור לא יצא', en: "What you sent for approval wasn't published" },
  'draft.unclear.title': { he: 'לא יפורסם שוב, וייתכן שכבר יצא', en: "Won't be sent again, and may already be out" },
  'draft.unclear.body': { he: 'לא ברור אם מה ששלחת לאישור יצא. אפשר לבדוק בפיד', en: "It isn't clear whether what you sent for approval went out. You can check the feed" },

  // ── Club cheer broadcast (admin/cheers) — the body is the admin's own text ─
  'cheer.title': { he: '🏅 מגיע ל־{first} ברכה', en: '🏅 {first} deserves a cheer' },

  // ── Core runners (lib/core-runner-add.ts) ────────────────────────────────
  'core.welcome.female': { he: '🌟 ברוכה הבאה לגרעין!', en: '🌟 Welcome to the core runners!' },
  'core.welcome.femaleNamed': { he: '🌟 ברוכה הבאה לגרעין, {first}!', en: '🌟 Welcome to the core runners, {first}!' },
  'core.welcome.other': { he: '🌟 כיף שהצטרפת לגרעין!', en: '🌟 Welcome to the core runners!' },
  'core.welcome.otherNamed': { he: '🌟 כיף שהצטרפת לגרעין, {first}!', en: '🌟 Welcome to the core runners, {first}!' },
  'core.welcome.body': { he: '{count} הטבות מחכות לך: נעליים, פיזיו, LIFT ועוד', en: '{count} perks are waiting for you: shoes, physio, LIFT and more' },

  // ── Q-016: Hebrew pieces a bilingual push still got from its call site ───
  'fallback.clubMember': { he: 'מישהו מהמועדון', en: 'Someone from the club' },
  'fallback.coach': { he: 'המאמן', en: 'Your coach' },
  'fallback.someone': { he: 'מישהו', en: 'Someone' },
  'feedback.reason.pain': { he: 'דיווח על כאב', en: 'Pain report' },
  // The same pain, for a push that opens the runner's answer itself: a locked phone does not say what it is about.
  'feedback.reason.report': { he: 'דיווח חדש, לחיצה פותחת אותו', en: 'New report, tap to open' },
  'feedback.reason.hard': { he: 'קושי גבוה מאוד', en: 'Very hard effort' },
  'feedback.reason.ask': { he: 'בקשת משוב', en: 'Asked for feedback' },
  // What a locked phone shows instead, while push_neutral_text is on (lib/notifications/neutral-push.ts).
  'neutral.inInbox': { he: 'הפרטים במסך ההתראות', en: 'The details are in Notifications' },
  'neutral.about': { he: '{name} · הפרטים במסך ההתראות', en: '{name} · details in Notifications' },
  'neutral.feedback.title': { he: '⚠️ משוב אימון', en: '⚠️ Session feedback' },
  'neutral.feedback.body': { he: '{name}: דיווח חדש, הפרטים במסך ההתראות', en: '{name}: new report, details in Notifications' },
  'neutral.availability.title': { he: 'עדכון זמינות', en: 'Availability' },
  'neutral.store.title': { he: '🛒 הזמנה חדשה בחנות', en: '🛒 New store order' },
  'neutral.store.someone': { he: 'מישהו מהמועדון', en: 'An athlete' },
  'neutral.store.body': { he: '{name} · פריטים: {items} · הפרטים במסך ההתראות', en: '{name} · items: {items} · details in Notifications' },
  'neutral.payment.title': { he: 'הודעה מהאקדמיה', en: 'A message from the academy' },
  'neutral.report.title': { he: '📋 דיווח חדש', en: '📋 New report' },
  'neutral.report.body': { he: '{name} · לחיצה פותחת את הדיווח', en: '{name} · tap to open the report' },
  'neutral.noCheckin.title': { he: '📋 דיווח בלי עדכון', en: '📋 Report with no update' },
  'neutral.noCheckin.body': { he: '{name} · אין עדכון כבר שבועיים, כדאי לבדוק', en: '{name} · no update in two weeks, worth a look' },
  'neutral.podium.round': { he: 'אפשר להזמין עד {until}. הפרטים במסך ההתראות', en: 'Orders are open until {until}. The details are in Notifications' },
  'neutral.podium.locked': { he: 'הזמנות: {orders} · פריטים: {items} · הפרטים במסך ההתראות', en: 'Orders: {orders} · items: {items} · details in Notifications' },
  'neutral.podium.approval': { he: '🛒 הזמנת פודיום מחכה לאישור', en: '🛒 A Podium order needs approval' },
  'neutral.podium.answer': { he: '🛒 יש תשובה על ההזמנה שלך מפודיום', en: '🛒 There is an answer about your Podium order' },
  'event.atTime': { he: ' בשעה {time}', en: ' at {time}' },

  // ── Weekly plan edit lock (lib/plan-builder/server.ts requestRelease) ─────
  'planLock.release.title': { he: 'בקשה לסיים עריכה', en: 'Request to finish editing' },
  'planLock.release.body': { he: 'בקשה מ־{name} לערוך את תוכנית השבוע', en: '{name} asks to edit the week plan' },
} as const satisfies Record<string, Entry>;

export type CatalogKey = keyof typeof PUSH_CATALOG;
/** Extra fields are allowed (callers pass their whole params object); only `{slots}` are read. */
export type CatalogParams = Readonly<Record<string, string | number | boolean | null | undefined>>;

/** 'he' or 'en'; anything else (null, 'fr', 'en-US' unnormalised) is Hebrew. */
export function catalogLocale(locale: unknown): NotificationLocale {
  return isSupportedNotificationLocale(locale) ? locale : DEFAULT_NOTIFICATION_LOCALE;
}

/** The `{name}` slots of a template, sorted — the unit the parity test compares. */
export function placeholdersOf(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();
}

/**
 * One catalog line in the recipient's language. A slot with no value renders
 * empty rather than as "{name}" or "undefined" — the per-kind tests are what
 * guarantee every slot is filled.
 */
export function msg(locale: unknown, key: CatalogKey, params: CatalogParams = {}): string {
  const template = PUSH_CATALOG[key][catalogLocale(locale)];
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params[name];
    return v === undefined || v === null ? '' : String(v);
  });
}

/** The date/number locale that goes with a notification language. */
export const INTL_LOCALE: Record<NotificationLocale, string> = { he: 'he-IL', en: 'en-GB' };

// ── Per-kind builders: the call sites use these, the tests pin them. ───────

export const firstNameOr = (locale: unknown, name: string | null | undefined, fallback: CatalogKey) =>
  String(name || '').trim().split(/\s+/)[0] || msg(locale, fallback);

/** podium_round — the round is open (cron fan-out, admin resend, a new core runner). */
export function podiumOpenCopy(locale: unknown, p: { round: string; budget: string; until: string }): PushCopy {
  return { title: msg(locale, 'podium.open.title', p), body: msg(locale, 'podium.open.body', p) };
}

/** podium_reminder — REMIND_HOURS before the lock, to whoever hasn't sent. */
export function podiumReminderCopy(locale: unknown, p: { round: string; until: string; hasDraft: boolean }): PushCopy {
  return p.hasDraft
    ? { title: msg(locale, 'podium.remind.draft.title'), body: msg(locale, 'podium.remind.draft.body', p) }
    : { title: msg(locale, 'podium.remind.title', p), body: msg(locale, 'podium.remind.body', p) };
}

/** podium_locked — to staff at the lock. */
export function podiumLockedCopy(locale: unknown, p: { round: string; orders: number; items: number; total: string; over: number }): PushCopy {
  return {
    title: msg(locale, 'podium.locked.title', p),
    body: msg(locale, 'podium.locked.body', { ...p, over: p.over ? msg(locale, 'podium.locked.over', { count: p.over }) : '' }),
  };
}

/** podium_approval — a runner went over the budget; staff decide. */
export function podiumApprovalCopy(locale: unknown, p: { name: string; total: string; budget: string; diff: string }): PushCopy {
  return { title: msg(locale, 'podium.approval.title', p), body: msg(locale, 'podium.approval.body', p) };
}

/** podium_update — the answer to the runner, or an admin's edit / order on their behalf. */
export function podiumUpdateCopy(
  locale: unknown,
  p: { kind: 'approved' | 'rejected' | 'edited' | 'orderedFor'; total: string; budget: string; over: string | null; actor?: string | null },
): PushCopy {
  switch (p.kind) {
    case 'approved':
      return { title: msg(locale, 'podium.approved.title'), body: p.over ? msg(locale, 'podium.approved.bodyOver', { total: p.total, over: p.over }) : msg(locale, 'podium.approved.body', p) };
    case 'rejected':
      return { title: msg(locale, 'podium.rejected.title'), body: msg(locale, 'podium.rejected.body', p) };
    case 'edited':
      return { title: msg(locale, 'podium.edited.title'), body: msg(locale, 'podium.edited.body', p) };
    case 'orderedFor':
      return {
        title: msg(locale, 'podium.orderedFor.title', { actor: (p.actor || '').trim() || msg(locale, 'podium.club') }),
        body: msg(locale, 'podium.orderedFor.body', p),
      };
  }
}

/** podium_update (delivered) — what they got and what is left to transfer. */
export function podiumDeliveredCopy(
  locale: unknown,
  p: { got: number; ordered: number; missingValue: string; owes: string | null },
): PushCopy {
  const missing = p.ordered - p.got;
  const body = [
    missing > 0 ? msg(locale, 'podium.delivered.partial', { ...p, missing }) : msg(locale, 'podium.delivered.all', p),
    p.owes ? msg(locale, 'podium.delivered.owes', { owes: p.owes }) : '',
  ].filter(Boolean).join(' ');
  return { title: msg(locale, 'podium.delivered.title'), body };
}

/**
 * plan_published / plan_changed — the runners' push on publish. `body` is the coach's own text or the change list when
 * there is one; else the line names the week: "next week" is wrong once that week has begun.
 */
export function planPublishedCopy(locale: unknown, p: { changed: boolean; body: string | null; week: string }): PushCopy {
  return {
    title: msg(locale, p.changed ? 'plan.changed.title' : 'plan.published.title'),
    body: (p.body ?? msg(locale, 'plan.published.body', { date: weekDate(p.week) })).slice(0, 400),
  };
}

export type PlanAudience = 'pack' | 'frontal' | 'online';
const weekDate = (week: string) => week.slice(5, 10).split('-').reverse().map(Number).join('.');
const WEEKDAYS: Record<string, string[]> = {
  he: ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

/**
 * plan_published — "there is a plan for the week" (lib/plan-builder/week-told.ts). `message`: the coach's own words, as
 * written. `prepWeek`: the number the coach typed, else by the club's dates (lib/plan-builder/prep); without it nothing is said of the preparation.
 */
export function planWeekCopy(locale: unknown, p: { audience: PlanAudience; week: string; message: string | null; prepWeek: number | null; workouts: { day: number; text: string }[] }): PushCopy {
  const names = WEEKDAYS[locale === 'en' ? 'en' : 'he'];
  const prep = p.audience !== 'pack' && p.prepWeek ? msg(locale, 'plan.week.prep', { n: p.prepWeek }) : '';
  const list = p.workouts.map((w) => `${names[w.day]}: ${w.text}`).join(' · ');
  const body = [prep, p.message || list || msg(locale, 'plan.week.body', { date: weekDate(p.week) })].filter(Boolean).join(' · ');
  return { title: msg(locale, p.audience === 'pack' ? 'plan.week.pack.title' : p.audience === 'online' ? 'plan.week.online.title' : 'plan.week.academy.title'), body: body.slice(0, 400) };
}

/** What the owner is shown of that message before the weeks are up (item 142): the club's own words, one for each kind of plan. */
export type PlanKind = 'pack' | 'academy' | 'online';
export const planKindSample = (locale: unknown, kind: PlanKind, p: { week: string; prepWeek: number | null }): PushCopy =>
  planWeekCopy(locale, { ...p, audience: kind === 'academy' ? 'frontal' : kind, message: kind === 'online' ? msg(locale, 'plan.week.days') : null, workouts: [] });

/** plan_changed — a week some were told of, taken back since and published again. */
export function planChangedCopyFor(locale: unknown, p: { week: string; body: string | null }): PushCopy {
  return { title: msg(locale, 'plan.changed.title'), body: (p.body || msg(locale, 'plan.week.body', { date: weekDate(p.week) })).slice(0, 400) };
}

/** plan_changed — the staff copy of a republish. */
export function planChangedStaffCopy(locale: unknown, p: { body: string | null; week: string }): PushCopy {
  return { title: msg(locale, 'plan.changed.staffTitle'), body: (p.body ?? msg(locale, 'plan.published.body', { date: weekDate(p.week) })).slice(0, 400) };
}

/** plan_ready — opt-in "tell me when the plan is up". `week` is the YYYY-MM-DD Sunday. */
export function planReadyCopy(locale: unknown, p: { week: string }): PushCopy {
  return { title: msg(locale, 'plan.ready.title'), body: msg(locale, 'plan.ready.body', { date: p.week.split('-').reverse().slice(0, 2).join('.') }) };
}

/** plan_parse_done — the uploaded plan has been read. */
export function planParsedCopy(locale: unknown, p: { flagCount: number }): PushCopy {
  return { title: msg(locale, 'plan.parsed.title'), body: p.flagCount ? msg(locale, 'plan.parsed.flags', { count: p.flagCount }) : msg(locale, 'plan.parsed.ready') };
}

/** plan_parse_failed — the uploaded plan could not be read. */
export function planParseFailedCopy(locale: unknown): PushCopy {
  return { title: msg(locale, 'plan.parseFailed.title'), body: msg(locale, 'plan.parseFailed.body') };
}

/** plan_timed_stopped — to the coach who timed it. `week` is the YYYY-MM-DD Sunday. */
export function planTimedStoppedCopy(locale: unknown, p: { week: string }): PushCopy {
  return { title: msg(locale, 'plan.timedStopped.title'), body: msg(locale, 'plan.timedStopped.body', { date: p.week.split('-').reverse().slice(0, 2).join('.') }) };
}

/** plan_deadline — to a coach who still owes the coming week. `week` is the YYYY-MM-DD Sunday. */
export function planDeadlineCopy(locale: unknown, p: { week: string; club: boolean; trainees: number; covers?: number }): PushCopy {
  const [, month, day] = p.week.split('-').map(Number);
  const missing = [
    p.club ? msg(locale, 'plan.deadline.club') : '',
    p.trainees === 1 ? msg(locale, 'plan.deadline.one') : p.trainees > 1 ? msg(locale, 'plan.deadline.many', { count: String(p.trainees) }) : '',
  ].filter(Boolean).join(', ');
  return { title: msg(locale, 'plan.deadline.title', { date: `${day}.${month}` }), body: msg(locale, 'plan.deadline.body', { missing }) + (p.covers ? msg(locale, 'plan.deadline.covers') : '') };
}

const MOMENT_KEY: Record<MomentKind, CatalogKey> = {
  plan: 'academy.moment.plan', prep_tue: 'academy.moment.prep', prep_fri: 'academy.moment.prep', summary: 'academy.moment.summary',
};

/** academy_week_moment — the title; the body is the coach's own text. */
export function academyMomentTitle(locale: unknown, p: { kind: MomentKind; coachName: string | null | undefined }): string {
  return msg(locale, MOMENT_KEY[p.kind], { coach: firstNameOr(locale, p.coachName, 'academy.coach') });
}

/** academy_read_nudge — a coach pokes the trainees who haven't opened it. */
export function academyReadNudgeCopy(locale: unknown, p: { coachName: string | null | undefined; context: 'moment' | 'pack' }): PushCopy {
  const coach = firstNameOr(locale, p.coachName, 'academy.coach');
  return p.context === 'moment'
    ? { title: msg(locale, 'academy.readNudge.moment.title', { coach }), body: msg(locale, 'academy.readNudge.moment.body') }
    : { title: msg(locale, 'academy.readNudge.pack.title', { coach }), body: msg(locale, 'academy.readNudge.pack.body') };
}

/** result_approval — to the admins, when a new result would enter a top 10. No time and no place in it. */
export function resultApprovalCopy(locale: unknown, p: { name: string | null | undefined }): PushCopy {
  return { title: msg(locale, 'result.approval.title'), body: p.name ? msg(locale, 'result.approval.one', { name: p.name }) : msg(locale, 'result.approval.noName') };
}
/** result_approval — several at once. */
export function resultApprovalManyCopy(locale: unknown, p: { count: number }): PushCopy {
  return { title: msg(locale, 'result.approval.title'), body: msg(locale, 'result.approval.many', p) };
}
/** result_approval — once, three days after a result began to wait. */
export function resultApprovalReminderCopy(locale: unknown, p: { count: number }): PushCopy {
  return p.count === 1 ? resultApprovalCopy(locale, { name: null }) : resultApprovalManyCopy(locale, p);
}

/** champions_pending — 20:00 cron, to staff. */
export function championsPendingCopy(locale: unknown, p: { count: number }): PushCopy {
  return {
    title: msg(locale, 'champions.pending.title'),
    body: p.count === 1 ? msg(locale, 'champions.pending.one') : msg(locale, 'champions.pending.many', p),
  };
}

/** quality_session — the morning push to staff. */
export function qualitySessionCopy(locale: unknown, p: { workout: string | null | undefined; finished: number }): PushCopy {
  return {
    title: msg(locale, 'quality.title', { workout: p.workout || msg(locale, 'quality.workout') }),
    body: p.finished ? msg(locale, 'quality.bodyDone', { count: p.finished }) : msg(locale, 'quality.body'),
  };
}

/** quality_summary — 08:00 to the coaches and managers. How many ran and answered, by group, only what may be shown: no names, effort or pain. */
export function qualitySummaryCopy(locale: NotificationLocale, d: {
  date: string;
  total: { ran: number; planned: number; answers: { answered: number } | { withheld: string } } | null;
  groups: Array<{ name: string } & ({ withheld: string } | { ran: number; planned: number })>;
}): PushCopy {
  const day = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'he-IL', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${d.date}T12:00:00Z`));
  const t = d.total;
  return {
    title: msg(locale, 'qualitySummary.title', { day }),
    body: [
      ...(t ? [msg(locale, 'qualitySummary.ran', { ran: t.ran, planned: t.planned })] : []),
      ...(t && 'answered' in t.answers ? [msg(locale, 'qualitySummary.answered', { n: t.answers.answered })] : []),
      d.groups.flatMap((g) => ('ran' in g ? [`${g.name}: ${g.ran}/${g.planned}`] : [])).join(' · '),
    ].join(' '),
  };
}

/** photos_import — club broadcast when an import run finishes a date. */
export function photosImportCopy(locale: unknown, p: { date: string }): PushCopy {
  return { title: msg(locale, 'photos.import.title'), body: msg(locale, 'photos.import.body', p) };
}

/** photos_tagged — a selfie enrolment found you in past photos. */
export function photosTaggedCopy(locale: unknown, p: { count: number }): PushCopy {
  return { title: msg(locale, 'photos.tagged.title'), body: msg(locale, 'photos.tagged.body', p) };
}

/** watch_sync — after 20:00, tomorrow's session reached Garmin; open Connect to sync. */
export function watchSyncCopy(locale: unknown): PushCopy {
  return { title: msg(locale, 'watch.sync.title'), body: msg(locale, 'watch.sync.body') };
}

/** day_session_watch — the coach's summary of a Garmin send. `own` = who kept their own plan that day; not in `total`. */
export function daySessionWatchCopy(locale: unknown, p: { ok: number; total: number; own?: number }): PushCopy {
  const own = p.own ? msg(locale, 'watch.coach.own', { own: p.own }) : '';
  if (own && !p.total) return { title: msg(locale, 'watch.coach.nobody'), body: own };
  // "Everyone's Garmin" is not true next to somebody who kept their own plan.
  const how = p.ok < p.total ? msg(locale, 'watch.coach.some', { missed: p.total - p.ok }) : own ? '' : msg(locale, 'watch.coach.all');
  return { title: msg(locale, 'watch.coach.title', { ok: p.ok, total: p.total }), body: [how, own].filter(Boolean).join('. ') };
}

/** week_setup_done (plan uploaded) — a coach uploaded the club's week. `week` is YYYY-MM-DD. */
export function weekPlanUploadedCopy(locale: unknown, p: { week: string; name: string }): PushCopy {
  const date = `${Number(p.week.slice(8, 10))}.${Number(p.week.slice(5, 7))}`;
  return { title: msg(locale, 'week.planUploaded.title', { date }), body: msg(locale, 'week.planUploaded.body', p) };
}

export type WeekSection = 'workouts' | 'nutrition' | 'quality' | 'notifications' | 'polls' | 'message';

/** week_setup_done ("סיימתי") — a coach's sections of the week are ready. */
export function weekSectionsDoneCopy(locale: unknown, p: { name: string | null | undefined; sections: WeekSection[] }): PushCopy {
  const loc = catalogLocale(locale);
  const labels = p.sections.map((s) => msg(loc, `week.section.${s}` as CatalogKey));
  const what = loc === 'he'
    ? labels.join(' ו')
    : labels.length <= 1 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  const name = p.name || msg(loc, 'week.coach');
  return {
    title: msg(loc, 'week.done.title', { name, what: loc === 'en' ? what.charAt(0).toUpperCase() + what.slice(1) : what }),
    body: msg(loc, 'week.done.body'),
  };
}

/** content_draft — someone without publish rights asks the owner. `title` is the draft's own title. */
export function draftRequestCopy(locale: unknown, p: { name: string | null | undefined; title: string | null | undefined }): PushCopy {
  return { title: msg(locale, 'draft.request.title', { name: p.name ?? msg(locale, 'draft.someone') }), body: p.title || msg(locale, 'draft.request.body') };
}

/** content_draft — the owner's answer to whoever asked. */
export function draftDecisionCopy(locale: unknown, p: { approved: boolean; title: string | null | undefined; /** Turned down after a try that may have gone out: "not published" is not claimed. */ unclear?: boolean }): PushCopy {
  if (p.unclear) return { title: msg(locale, 'draft.unclear.title'), body: p.title || msg(locale, 'draft.unclear.body') };
  return p.approved
    ? { title: msg(locale, 'draft.approved.title'), body: p.title || msg(locale, 'draft.approved.body') }
    : { title: msg(locale, 'draft.rejected.title'), body: p.title || msg(locale, 'draft.rejected.body') };
}

/** cheer — the title of a club-wide cheer; `name` is the honoree's full name. */
export function cheerTitle(locale: unknown, p: { name: string }): string {
  return msg(locale, 'cheer.title', { first: p.name.split(' ')[0] });
}

/** core_welcome — added to the core runners. Hebrew agrees with `gender` when it is known. */
export function coreWelcomeCopy(locale: unknown, p: { name: string | null | undefined; gender: string | null | undefined; perks: number }): PushCopy {
  const first = (p.name || '').trim().split(/\s+/)[0];
  const she = p.gender === 'female';
  const key: CatalogKey = she ? (first ? 'core.welcome.femaleNamed' : 'core.welcome.female') : (first ? 'core.welcome.otherNamed' : 'core.welcome.other');
  return { title: msg(locale, key, { first }), body: msg(locale, 'core.welcome.body', { count: p.perks }) };
}

/** Q-016: a name the row did not have, in the recipient's language (was a Hebrew literal at each call site). */
export const nameOr = (locale: unknown, name: string | null | undefined, fallback: 'fallback.clubMember' | 'fallback.coach' | 'fallback.someone') =>
  String(name || '').trim() || msg(locale, fallback);

export type FeedbackAlertReason = 'pain' | 'report' | 'hard' | 'ask';
/** feedback_alert — the trigger that fired it, in the recipient's language. */
export function feedbackReason(locale: unknown, reason: FeedbackAlertReason): string {
  return msg(locale, `feedback.reason.${reason}`);
}

/** event_tomorrow — " בשעה 07:00" / " at 07:00"; empty when the event has no start time. */
export function eventTimeLabel(locale: unknown, startTime: string | null | undefined): string {
  return startTime ? msg(locale, 'event.atTime', { time: String(startTime).slice(0, 5) }) : '';
}

/** plan_lock_release — another editor asks the one holding the week plan to let go. */
export function planLockReleaseCopy(locale: unknown, p: { name: string }): PushCopy {
  return { title: msg(locale, 'planLock.release.title'), body: msg(locale, 'planLock.release.body', p) };
}

/** send_approval: to the owner alone, a group send that waits for a yes. */
export function sendApprovalAskCopy(
  locale: unknown, p: { what: string; people: number; time: string; text: string; /** `now`: the people are picked when it is sent. */ count?: 'exact' | 'now' | 'grows' },
): PushCopy & { /** Not all of it is in the body. */ cut: boolean } {
  const key = p.count === 'grows' ? 'sendApproval.bodyGrows' : p.count === 'now' ? 'sendApproval.bodyNow' : 'sendApproval.body';
  const body = msg(locale, key, { people: p.people, time: p.time, text: p.text });
  return { title: msg(locale, 'sendApproval.title', { what: p.what }), body: body.slice(0, 600), cut: body.length > 600 };
}
