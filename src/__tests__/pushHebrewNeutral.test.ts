import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lintHebrewCopy } from '@/lib/i18n/he-copy-lint';
import {
  academyApplicantCopy, academyCoachAssignedCopy, academyCoachRoleRemovedCopy, academyJoinedCopy, birthdayYearCopy, feedInteractionCopy, followCopy,
  pendingReminderCopy, roleGrantedCopy, trainingEveningBeforeCopy,
} from '@/lib/notifications/copy';
import { PUSH_CATALOG } from '@/lib/notifications/catalog';
import { paceUpdateCopy, testInviteCopy } from '@/lib/academy/loop-notify';
import { aggregate } from '@/lib/notifications/inbox';

/** B30: no notification speaks to a person, or of a person it names, in the masculine. */

const FILES = ['notifications/copy.ts', 'notifications/catalog.ts', 'notifications/watch-push-copy.ts', 'notifications/neutral-push.ts',
  'notifications/broadcast-templates.ts', 'academy/loop-notify.ts', 'academy/testReminders.ts', 'academy/test-request.ts', 'academy/payments.ts',
  'day-session/model.ts', 'watch/evening-reminder.ts', 'week-story/model.ts', 'weekly-summary/summary-push.ts', 'workout-shares/model.ts'];

/** Second person, and verbs about whoever `${name}` is. */
const MASCULINE = /(?<![א-ת])(?:ש|כש|ו)?(?:אתה|תוכל|תרצה|תצטרך|תראה|תתעלם|תגיד|תבחר|ברוך הבא)(?![א-ת])|\} (?:אהב|הגיב|הוסיף|מבקש|מזמין|שינה|העלה|ביקש|שלח|סיים|הצטרף|פרסם) /g;

/** The strings only: comments quote old wording. */
const code = (f: string) => readFileSync(join(process.cwd(), 'src/lib', f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/ .*$/, '')).join('\n');

describe('the wording files', () => {
  it.each(FILES)('%s', (f) => {
    const s = code(f);
    expect(s).toMatch(/[א-ת]/);
    expect(s.match(MASCULINE) ?? []).toEqual([]);
  });

  it('the catalog passes the copy lint', () => {
    for (const [k, v] of Object.entries(PUSH_CATALOG)) expect(lintHebrewCopy(v.he), k).toEqual([]);
  });
});

describe('the lines that were masculine', () => {
  it('about somebody by name', () => {
    expect(feedInteractionCopy('he', { name: 'דנה', kind: 'like' }).title).toBe('לייק על הפוסט שלך מ־דנה ❤️');
    expect(feedInteractionCopy('he', { name: 'דנה', kind: 'comment' }).title).toBe('תגובה חדשה מ־דנה 💬');
    expect(followCopy('he', { name: 'דנה' }).title).toBe('התחילו לעקוב אחריך: דנה 👋');
    expect(testInviteCopy('he', { coach: 'דנה' }).body).toBe('ההזמנה מ־דנה. לחיצה פותחת את ההזמנה לבחירת מועד.');
    expect(academyJoinedCopy('he', { by: 'דנה' }).body).toMatch(/^נוספת על ידי דנה\. /);
    expect(academyCoachAssignedCopy('he', { coach: 'דנה' }).title).toBe('🎓 הליווי שלך באקדמיה: דנה');
    expect(academyApplicantCopy('he', { name: 'דנה' }).title).toBe('🎓 מועמדות חדשה לאקדמיה');
    expect(roleGrantedCopy('he', { role: 'academy_manager' }).title).toBe('🎓 קיבלת תפקיד חדש: ניהול האקדמיה');
  });

  it('to the reader, and counts of one', () => {
    expect(birthdayYearCopy('he', { name: 'דנה', km: 1200 }).body).toBe('הכנו לך את השנה שלך בריצה — 1,200 ק״מ. לחיצה לצפייה.');
    expect(paceUpdateCopy('he', { faster: true }).body).toBe('הקצב שלך עלה. האימונים הבאים כבר בקצבים החדשים.');
    expect(trainingEveningBeforeCopy('he', { day: 2, goingCount: 1 }).body).toBe('כבר יש אישור הגעה אחד לאימון יום שלישי. ומה אתכם?');
    expect(pendingReminderCopy('he', { names: ['דנה'], count: 1, oldestDays: 3 }).body).toBe('דנה · ההמתנה הארוכה ביותר: 3 ימים. אחרי ימים של המתנה אנשים לא חוזרים.');
    expect(academyCoachRoleRemovedCopy('he', { coach: 'דנה', count: 1, orphaned: 1 }).body).toBe('שיבוץ אחד בוטל. יש שיבוץ אחד להשלים.');
    expect(academyCoachRoleRemovedCopy('he', { coach: 'דנה', count: 4, orphaned: 2 }).body).toBe('4 מתאמנים הועברו. 2 נשארו בלי מאמן — צריך לשבץ.');
  });

  it('a merged inbox row', () => {
    const row = (id: string, actorName: string) => ({ id, kind: 'like', url: '/feed?item=1', title: 't', body: '', actorName, unread: true, at: '2026-12-01T00:00:00Z' });
    const [one] = aggregate([row('1', 'דנה'), row('2', 'נועה')] as never, 'he');
    expect(one.title).toBe('דנה ועוד 1 אהבו את הפוסט שלך ❤️');
  });
});
