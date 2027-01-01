import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the mails say has to be so: the circles in the order of the steps under them, one
 * length for the same way in, a pack only when there is one, a mail only when one went.
 * Synthetic people only.
 */
const h = vi.hoisted(() => ({ sent: [] as Array<{ template: string; subject: string; html: string }> }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: { template: string; subject: string; html: string }) => { h.sent.push(m); return { ok: true }; } }));

import {
  academyAcceptedEmail, academyExistingFormEmail, academyExistingFormReceivedEmail, academyMoveInEmail,
  notifyAdminNewSignupRequest, notifyAdminNewUser, notifyAdminPendingDigest, notifyAdminUserApproved, notifyEntryNudge, notifyJoinReminder,
  notifyRegistrationApproved, notifyRegistrationReceived, notifyUserApproved,
} from '@/lib/email';
import { newApplicantSubject, renderAcademyNewApplicant } from '@/lib/email/academy-new-applicant';

const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const last = () => { const m = h.sent[h.sent.length - 1]; return { subject: m.subject, html: m.html, text: text(m.html) }; };
/** The circles, in the order they are drawn. */
const circles = (html: string) => [...html.matchAll(/margin-top: 8px; line-height: 1\.35;">([^<]+)<\/div>/g)].map((m) => m[1]);
const SIGN_IN_FIRST = ['הרשמה', 'אישור', 'כניסה', 'התקנה'];

beforeEach(() => { h.sent = []; });

describe('sign in first, install last: the circles agree with the text', () => {
  const wayIn: Array<[string, () => Promise<string>]> = [
    ['approval', async () => { await notifyRegistrationApproved({ email: 'a@example.com', token: 't', groupName: 'Group 2' }); return last().html; }],
    ['academy acceptance', async () => academyAcceptedEmail({ name: 'Dana', token: 't' }).html],
    ['academy "all ready"', async () => academyMoveInEmail({ name: 'Dana', token: 't' }).html],
    ['never came in', async () => { await notifyEntryNudge({ email: 'a@example.com', token: 't' }); return last().html; }],
    ['48-hour reminder', async () => { await notifyJoinReminder({ email: 'a@example.com', token: 't' }); return last().html; }],
  ];
  it.each(wayIn)('%s', async (_n, build) => {
    const html = await build();
    // Three short steps say it all, and the reminder is one line and one button (Ofer, 2027-01-01).
    expect(circles(html)).toEqual([]);
    if (_n !== '48-hour reminder') expect(text(html)).toMatch(/לוחצים על הכפתור בטלפון.*מאשרים את הפרטים ונכנסים.*מוסיפים למסך הבית/);
    // One length for the same three steps, wherever it is said.
    expect(text(html)).toContain('שלוש דקות');
    expect(text(html)).not.toMatch(/דקה אחת|לוקח(ת)? דקה|להתקין את האפליקציה ולהיכנס/);
  });
  it('the mails before it draw the same order', async () => {
    expect(circles(academyExistingFormReceivedEmail({ name: 'Dana' }).html)).toEqual(SIGN_IN_FIRST);
  });
  it('somebody already signed in only installs, then comes in, and no personal link is promised', async () => {
    await notifyUserApproved({ name: 'Dana', email: 'a@example.com', via: 'strava' });
    expect(last().text).toMatch(/מוסיפים למסך הבית.*נכנסים עם Strava/);
    expect(last().text).not.toContain('הקישור אישי');
  });
  it('"we got it" says what was sent and promises nothing', async () => {
    for (const via of [undefined, 'strava', 'app'] as const) {
      await notifyRegistrationReceived({ email: 'a@example.com', name: 'Dana Levi', groupName: 'Group 2', phone: '050-000-0000', via });
      expect(last().subject).toBe('קיבלנו את הבקשה שלך להצטרף למדרגות');
      for (const s of ['Dana Levi', 'דבוקה 2', '050-000-0000', 'a@example.com']) expect(last().text).toContain(s);
      expect(last().text).not.toMatch(/תוך יום|קישור אישי|נתקשר/);
    }
  });
  it('an academy member with an account has nothing left to do, in the preview line too', () => {
    const t = text(academyAcceptedEmail({ name: 'Dana', token: null }).html);
    expect(t).toContain('אין שום דבר להגדיר');
    expect(t).not.toMatch(/שלב אחרון|וזה נגמר/);
  });
});

describe('a pack is "דבוקה", and only for somebody who has one', () => {
  it('both approval mails and the reminder', async () => {
    await notifyRegistrationApproved({ email: 'a@example.com', token: 't', groupName: 'Group 2' });
    expect(last().text).toContain('שובצת לדבוקה 2.');
    await notifyUserApproved({ name: 'Dana', email: 'a@example.com', groupName: 'Group 2' });
    expect(last().text).toContain('שובצת לדבוקה 2.');
    await notifyJoinReminder({ email: 'a@example.com', token: 't', name: 'Dana Levi' });
    expect(last().text).toContain('היי Dana');
    expect(last().text).not.toContain('דבוקה');
    for (const m of h.sent) expect(text(m.html)).not.toContain('קבוצה');
  });
  it("a name the app doesn't number is kept", async () => {
    await notifyRegistrationApproved({ email: 'a@example.com', token: 't', groupName: 'Sprinters' });
    expect(last().text).toContain('שובצת לדבוקה: Sprinters.');
  });
  it('no pack, no such sentence', async () => {
    await notifyRegistrationApproved({ email: 'a@example.com', token: 't' });
    expect(last().text).not.toContain('שובצת');
    await notifyEntryNudge({ email: 'a@example.com', token: 't' });
    expect(last().text).not.toContain('דבוקה');
  });
  it('one person is welcomed in their own gender, and it is never guessed', async () => {
    for (const [gender, words] of [['male', 'ברוך הבא למדרגות!'], ['female', 'ברוכה הבאה למדרגות!'], [null, 'איזה כיף שהצטרפת למדרגות!']] as const) {
      await notifyRegistrationApproved({ email: 'a@example.com', token: 't', name: 'Dana Levi', gender });
      expect(last().text).toContain('היי Dana');
      expect(last().text).toContain(words);
      expect(last().text).not.toContain('ברוכים');
    }
  });
});

describe('staff mails', () => {
  it('a new joiner: no Google, no made-up address, neutral', async () => {
    await notifyAdminNewUser({ name: 'Dana', email: 'strava_1@strava.madregot.local', onboardingStatus: 'google_authed' });
    expect(last().subject).toBe('בקשת הרשמה חדשה: Dana');
    expect(last().html).not.toMatch(/Google|madregot\.local|משתמש/);
    expect(last().text).toContain('עוד לא חובר');
    await notifyAdminNewUser({ name: 'Dana', email: 'a@example.com', onboardingStatus: 'garmin_authed' });
    expect(last().text).toContain('Garmin מחובר');
  });
  it('"approved" says a mail went only when it did', async () => {
    const user = { name: 'Dana', email: 'strava_1@strava.madregot.local' };
    await notifyAdminUserApproved({ email: 'c@example.com' }, user, true);
    expect(last().text).toContain('נשלח מייל עם הצעד הבא');
    await notifyAdminUserApproved({ email: 'c@example.com' }, user, false);
    expect(last().text).toContain('לא נשלח מייל');
    expect(last().text).not.toContain('נשלח מייל עם הצעד הבא');
    for (const m of h.sent) expect(m.html).not.toContain('madregot.local');
  });
  it('the waiting digest and a nameless joiner are neutral', async () => {
    await notifyAdminPendingDigest({ names: [null], count: 1, oldestDays: 3, day: '2026-10-19' });
    await notifyAdminPendingDigest({ names: ['Dana', 'Tal'], count: 2, oldestDays: 3, day: '2026-10-19' });
    await notifyAdminNewSignupRequest({ email: 'strava_1@strava.madregot.local', name: null });
    for (const m of h.sent) expect(`${m.subject} ${text(m.html)}`).not.toMatch(/מישהו|הוותיק |מחכה ימים|חיכה|הלך/);
  });
  it('the academy applicant mail is neutral', () => {
    const p = { name: 'Dana Levi', email: 'a@example.com', href: 'https://x', intake: { focus: 'רק און ליין', runningHistory: 'שנה', hearAbout: 'חברים' } };
    expect(newApplicantSubject(p)).toBe('בקשת הרשמה חדשה לאקדמיה: Dana Levi · רק און ליין');
    for (const extra of [{}, { existingMember: true }, { existingTrainee: true }, { removedBefore: true }, { likelyMember: 'Tal' }]) {
      expect(text(renderAcademyNewApplicant({ ...p, ...extra }))).not.toMatch(/מועמד חדש|אותו|שלו|מתאמן קיים|מילא את|הגיע דרך|לרץ|שכבר רץ/);
    }
  });
});
