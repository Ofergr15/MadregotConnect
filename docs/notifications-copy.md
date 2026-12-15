# Push copy: what is still hard-coded (SC-5 to-do)

SC-5 moved the most-sent Hebrew-only pushes into `src/lib/notifications/catalog.ts`
(a he/en table with `{slot}` placeholders, checked by `src/__tests__/notificationsCatalog.test.ts`).
`src/lib/notifications/copy.ts` already held ~70 bilingual builders from v2.36. This file lists
what is left, so the next pass can pick it up. Line numbers are as of this PR.

How the language is chosen: `athletes.notification_prefs.language` (`'he' | 'en'`, set in
Settings → Notifications), read by `localeFromPrefs`. `notifyAthlete`, `notifyStaff` and
`sendNotification` resolve it per recipient when a sender passes `copy: (locale) => ...`.
No value, or anything that isn't `he`/`en`, gives Hebrew. No migration is involved.

To convert a row: add the he/en pair to `PUSH_CATALOG` (Hebrew copied exactly), add a small
builder next to the others, change the send site to `copy: (locale) => builder(locale, ...)`,
and add a "Hebrew unchanged + English picked" case to the catalog test.

## 1. Hebrew-only pushes (an English reader gets Hebrew today)

| file:line | kind | current he text |
|---|---|---|
| src/app/api/admin/finance/remind/route.ts:79 | payment_reminder | title: `'תזכורת תשלום · אקדמיה'` |
| src/app/api/admin/move/route.ts:71 | move_check | title: `'בדיקת מעבר'` / body: ``התראה מהשרת ב-${baseInfo().functionRegion}, מסד ${baseInfo().ref}`` |
| src/app/api/cron/tick/route.ts:949 | push_health (SELF_KIND) | title: `'⚠️ התראה לא הוצגה'` |
| src/app/api/cron/tick/route.ts:950 | push_health (SELF_KIND) | body: ``"${g.title}" הוצגה אצל ${g.tally.shown} מתוך ${g.tally.shown + g.tally.notShown}. לא אישרו: ${missed.map((id) => names.get(id)).join(', ')}.`` |
| src/app/api/cron/tick/route.ts:961 | push_health (SELF_KIND) | title: ``⚠️ ${silent.length === 1 ? 'טלפון אחד לא מציג' : `${silent.length} טלפונים לא מציגים`} התראות`` |
| src/app/api/cron/tick/route.ts:962 | push_health (SELF_KIND) | body: ``${silent.map((x) => `${names.get(x.athleteId)} (${x.unshown})`).join(', ')} — אפל מקבלת, הטלפון לא מראה. פתיחה אחת של האפליקציה בדרך כלל מתקנת.`` |
| src/app/api/cron/tick/route.ts:976 | push_health (SELF_KIND) | title: `'⚠️ התראות לא מוצגות'` / body: ``0 מתוך ${t.accepted} הוצגו בחצי השעה האחרונה. נשלח גם מייל.`` |
| src/lib/plan-builder/server.ts:274 | plan_lock_release | title: `'בקשה לסיים עריכה'` / body: ``בקשה מ־${myName} לערוך את תוכנית השבוע`` |
| src/lib/plan-builder/diff.ts:72-76 (changeMessage) | plan_changed body | `עדכון לתוכנית השבוע:` + lines `יום {day} — {name}: נוסף/בוטל/עודכן…`. Since SC-5 the titles are bilingual and the body is still this Hebrew list |
| src/lib/academy/payments.ts:419 (paymentReminderText) | payment_reminder body | `היי {name}, נראה שהוראת הקבע הפסיקה לעבוד…` (3 variants; one ends `תגיד לי ואשלח שוב`, which is masculine) |
| src/app/api/cron/tick/route.ts:422-423 | weekly PDF nag (body parts) | `אימונים ✅/❌`, `תזונה ✅/❌` |
| src/lib/prs/new-record-alert.ts:130 (personalRecordBody) | personal_record fallback body | `🏆 שיא אישי חדש ב־{distance}` / `🏆 {n} שיאים אישיים חדשים: …` |

## 2. Hebrew pieces inside pushes that are otherwise bilingual

A bilingual builder still gets a Hebrew argument from the call site, so an English push ends up
with a Hebrew word in it.

| file:line | kind | Hebrew passed in |
|---|---|---|
| src/app/api/cron/tick/route.ts:491 | event_tomorrow | `timeLabel` = ` בשעה HH:MM`, built once and passed to both languages |
| src/app/api/workout-feedback/route.ts:521,525 | feedback_alert | name fallback `מישהו מהמועדון`; `reason` = `דיווח על כאב` / `קושי גבוה מאוד` / `בקשת משוב` |
| src/lib/feedback/pain-server.ts:83 | pain_report | name fallback `מישהו מהמועדון` |
| src/lib/feedback/followups-server.ts:71 | pain_no_checkin | name fallback `מישהו מהמועדון` |
| src/app/api/pain-reports/[id]/reply/route.ts:30 | pain_reply | coach fallback `המאמן` |
| src/app/api/coach/message/route.ts:38, src/app/api/admin/not-run/message/route.ts:72 | coach_message | coach fallback `המאמן` |
| src/app/api/athletes/follow/route.ts:74 | follow | fallback `מישהו` |
| src/app/api/onboarding/group-change/route.ts:55 | group_change_request | fallback `רץ` (masculine) inside the he branch only, so fine for en |

## 3. Already bilingual, but written inline rather than in a catalog

These already send English to an English reader. Moving them into the catalog is tidying,
not a fix, so they come last.

| file:line | kind | current he text |
|---|---|---|
| src/app/api/account/delete/route.ts:81 | account_delete_request | title: `'חשבון נמחק'` / body: `'חשבון במועדון נמחק מהאפליקציה. אין צורך לטפל.'` |
| src/app/api/account/delete-request/route.ts:70 | account_delete_request | title: `'בקשה למחיקת חשבון'` / body: ``${name}: בקשה למחוק את החשבון — לטפל תוך ${SLA_DAYS} ימים.`` |
| src/app/api/moderation/report/route.ts:131 | content_report | title: `'דיווח על תוכן'` / body: ``דווח תוכן (${REASON_HE[input.reason]}) — לבדוק תוך 24 שעות.`` |
| src/app/api/moderation/report/route.ts:147 | content_report | title: `'תוכן הוסתר אוטומטית'` / body: ``${auto.reporters} חברים דיווחו — התוכן מוסתר עד שתבדקו. ביטול הדיווח מחזיר אותו.`` |
| src/app/api/onboarding/group-change/route.ts:55 | group_change_request | title: ``${me.name \|\| 'רץ'}: בקשה לעבור ל${to}`` / body: `note \|\| 'מההגדרה הראשונה באפליקציה. ההחלטה אצלכם.'` |
| src/app/api/runs/meetups/[id]/route.ts:167 | meetup_time_changed | title: `locale === 'he' ? 'הריצה' : 'the run'` |
| src/app/api/runs/meetups/requests/route.ts:138 | meetup_promoted | title: `locale === 'he' ? 'הריצה' : 'The run'` |
| src/lib/academy/loop-notify.ts:51 | academy_test_invite | title: `'🎯 הוזמנת לטסט'` / body: ``${who ? `${who} מזמין אותך לטסט. ` : ''}לחיצה פותחת את ההזמנה לבחירת מועד.`` |
| src/lib/academy/loop-notify.ts:59 | academy_test_confirmed | title: ``🎯 מועד לטסט אושר · ${who}`` / body: `slot ? `${slot}. לחיצה פותחת את הטסטים.` : 'לחיצה פותחת את הטסטים.'` |
| src/lib/academy/loop-notify.ts:67 | academy_test_other_time | title: ``🎯 בקשה לזמן אחר לטסט · ${who}`` / body: `note ? `״${note}״ · לחיצה פותחת את הטסטים.` : 'אף אחד מהזמנים לא מסתדר. לחיצה פותחת את הטסטים.'` |
| src/lib/academy/loop-notify.ts:74 | academy_test_submitted | title: ``🎯 תוצאת טסט חדשה · ${who}`` / body: `'מחכה לאישור שלך. לחיצה פותחת את הטסטים.'` |
| src/lib/academy/loop-notify.ts:80 | academy_test_approved | title: `'🎯 הטסט שלך אושר'` / body: `'הקצבים שלך מעודכנים לפיו. לחיצה פותחת את הטסטים.'` |
| src/lib/academy/loop-notify.ts:87 | academy_test_analysis | title: `'🎯 ניתוח הטסט שלך מחכה'` / body: ``${who ? `הניתוח מ־${who} נשלח` : 'הניתוח נשלח'} לשיחה שלכם. לחיצה פותחת אותה.`` |
| src/lib/academy/loop-notify.ts:94 | academy_band_set | title: `'🎓 נקבעה לך דבוקה'` / body: ``${band ? `${band}. ` : ''}הקצבים והיעד שלך מעודכנים. לחיצה פותחת את האקדמיה.`` |
| src/lib/academy/loop-notify.ts:102 | academy_plan_saved | body: `p.failedWatch ? 'לא הצלחנו לשים אותו בשעון, אבל הוא באפליקציה. לחיצה פותחת אותו.' : 'לחיצה פותחת אותו בלוח.'` |
| src/lib/academy/loop-notify.ts:108 | academy_pace_update | title: `'⚡ הקצבים שלך עודכנו'` / body: ``${p.faster === true ? 'המאמן העלה לך קצב. ' : p.faster === false ? 'המאמן הוריד לך קצב. ' : ''}האימונים הבאים כבר בקצבים החדשים.`` |
| src/lib/academy/loop-notify.ts:114 | academy_missed_week | title: `'📋 התוכנית שלך עודכנה'` / body: `'המאמן סידר מחדש את האימונים הבאים. לחיצה פותחת את הלוח.'` |
| src/lib/academy/loop-notify.ts:120 | academy_removed | title: `'🎓 סיימת את האקדמיה'` / body: `'החשבון שלך במועדון נשאר כמו שהוא. לכל שאלה אפשר לפנות למאמן.'` |
| src/lib/academy/test-request.ts:71 | academy_test_request | title: `'🎯 חסר לנו הטסט האחרון שלך'` |
| src/lib/academy/test-request.ts:72 | academy_test_request | body: ``${lead}אפשר למצוא אותו בשעון או להקליד. ממנו נחשב לך קצבים אישיים לכל אימון.`` |
| src/lib/club-updates/server.ts:238 | isTagged ? 'club_update_mention' : 'club_update | title: `isTagged ? `אזכור מ־${who} בעדכונים מהמועדון` : '🟠 מבזק · מדרגות'` |
| src/lib/day-session/model.ts:83 | day_session_late | title: ``המאמן מאחר ב־${n.minutes} דק׳`` / body: `n.note \|\| `האימון היום מתחיל ${n.minutes} דקות מאוחר יותר${at}.`` |
| src/lib/events/rsvp-reminder.ts:33 | event_rsvp_reminder | title: `'מגיעים?'` / body: ``${p.name} · ${p.date} — סמנו אם אתם באים`` |
| src/lib/garmin/connection-health.ts:55 | garmin_reconnect | title: `'⌚ צריך לחבר מחדש את גרמין'` / body: `'גרמין הפסיק לקבל את החיבור, ולכן הריצות שלך לא מגיעות. חיבור מחדש לוקח דקה.'` |
| src/lib/notifications/watch-push-copy.ts:144 | watch_sent | title: `'⌚ האימונים נשלחו לשעון'` / body: `'לחצו לצפייה בתוכנית'` |
| src/lib/notifications/watch-push-copy.ts:150 | watch_sent | title: `he ? `⌚ אימון יום ${d} נשלח לשעון` : `⌚ ${d}'s workout sent to your watch`` |
| src/lib/notifications/watch-push-copy.ts:158 | watch_sent | title: `he ? `⌚ ${n} אימוני יום ${d} נשלחו לשעון` : `⌚ ${n} ${d} workouts sent to your watch`` |
| src/lib/notifications/watch-push-copy.ts:165 | watch_sent | title: `he ? `⌚ ${n} אימונים נשלחו לשעון` : `⌚ ${n} workouts sent to your watch`` |
| src/lib/notifications/watch-push-copy.ts:188 | watch_sent | title: `he ? (wholeWeek ? `⌚ ${n} אימוני השבוע נשלחו לשעון` : `⌚ ${n} אימונים נשלחו לשעון`) : (wholeWeek ? `⌚ This week's ${n} workouts sent to your watch` : ` |
| src/lib/notifications/watch-push-copy.ts:202 | watch_on_watch | title: ``✅ אימון יום ${d} נכנס לשעון`` / body: `'מחכה לך באפליקציית Workout בשעון'` |
| src/lib/notifications/watch-push-copy.ts:206 | watch_on_watch | title: ``✅ ${days.length} אימונים נכנסו לשעון`` / body: ``${days.map((d) => DAYS.he[d]).join(', ')} · מחכים לך באפליקציית Workout`` |
| src/lib/race-live/core.ts:275 | race_live | title: `'מרתון ולנסיה'` / body: ``${name} · יציאה לדרך 🏁`` |
| src/lib/race-live/core.ts:276 | race_live | title: `'מרתון ולנסיה'` / body: ``${name} · חצי מרתון ב-${t}${p.predictedSec ? ` · צפי ${formatClock(p.predictedSec)}` : ''}`` |
| src/lib/race-live/core.ts:277 | race_live | title: `'מרתון ולנסיה 🎉'` / body: ``${name} · סיום ב-${t} 🎉`` |
| src/lib/stories/runners.ts:158 | annual_story | title: ``🏁 ${s.name}, השנה שלך בריצה`` / body: ``${s.stats.km.toLocaleString('en-US')} ק״מ ב־${year}. לחיצה ותראה.`` |
| src/lib/watch/evening-reminder.ts:30 | watch_evening_reminder | title: `'האימון של מחר עוד לא בשעון שלך'` |
| src/lib/watch/evening-reminder.ts:31 | watch_evening_reminder | body: `reason === 'disconnected' ? 'גרמין לא מחובר. נגיעה כדי להתחבר, והאימון יגיע לשעון לבד.' : 'החיבור לגרמין פג. נגיעה כדי להתחבר, והאימון יגיע לשעון לבד.` |
| src/lib/weekly-summary/summary-push.ts:79 | weekly_summary | title: `'הסיכום השבועי שלך 📊'` |
| src/lib/weekly-summary/your-week.ts:90 | your_week | title: `'השבוע שלך 🏃'` |
| src/lib/weekly-summary/your-week.ts:91 | your_week | body: ``${n.activityKm} ק״מ ב-${n.activityRuns} ריצות השבוע (שני–ראשון, כמו בשעון) · ${n.planWeekKm} ק״מ בשבוע התוכנית שהסתיים (ראשון–שבת)`` |

## 4. Gendered Hebrew noticed, not changed (needs Ofer's call)

The catalog keeps today's Hebrew exactly. The one exception is `podium.approval.body`, which
said `ההפרש ₪X עליו/ה`, a gender slash, and now reads `ההפרש ₪X על {name}`. These are masculine
forms and were left alone:

- `draft.request.title` `📝 {name} מבקש לפרסם`: the verb agrees with an unknown requester.
- `week.planUploaded.body` `העלה: {name}`: the verb agrees with an unknown uploader.
- `core.welcome.other*` `ברוך הבא`: used when `gender` is null, not only for male.
- src/lib/academy/loop-notify.ts:51 `{who} מזמין אותך לטסט`.
- src/lib/stories/runners.ts:158 and src/app/api/admin/stories/person/route.ts:56 `לחיצה ותראה` (masculine "you'll see").
- src/lib/academy/payments.ts `תגיד לי ואשלח שוב`.

