import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the mails say has to be so: the circles in the order of the steps under them, one
 * length for the same way in, a pack only when there is one, a mail only when one went.
 * Synthetic people only.
 */
const h = vi.hoisted(() => ({ sent: [] as Array<{ template: string; subject: string; html: string }> }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: { template: string; subject: string; html: string }) => { h.sent.push(m); return { ok: true }; } }));

import {
  academyAcceptedEmail, academyMoveInEmail,
  notifyAdminNewSignupRequest, notifyAdminNewUser, notifyEntryNudge, notifyJoinReminder,
  notifyAccountClosed, notifyAthleteClaim, notifyFormAccountClosed, notifyRegistrationApproved, notifyRegistrationReceived, notifyUserApproved,
} from '@/lib/email';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { newApplicantSubject, renderAcademyNewApplicant } from '@/lib/email/academy-new-applicant';

const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const last = () => { const m = h.sent[h.sent.length - 1]; return { subject: m.subject, html: m.html, text: text(m.html) }; };
/** The circles, in the order they are drawn. */
const circles = (html: string) => [...html.matchAll(/margin-top: 8px; line-height: 1\.35;">([^<]+)<\/div>/g)].map((m) => m[1]);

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
    // No app link: one card, the same in every mail, that says it is for both kinds of phone (Ofer, 2027-01-01).
    expect(circles(html)).toEqual([]);
    expect(text(html)).toMatch(/באייפון ובאנדרואיד.*לכניסה.*נכנסים לאתר עם Strava או עם קוד למייל הזה.*Safari.*מוסיפים אותו למסך הבית/);
    expect(html).toContain('/join/t"');
    expect(text(html)).not.toMatch(/דקה אחת|לוקח(ת)? דקה|להתקין את האפליקציה ולהיכנס/);
  });
  it('one mail for one thing: the reminder and the staff nudge, a new and an existing trainee', async () => {
    await notifyEntryNudge({ email: 'a@example.com', token: 't', name: 'Dana' });
    const nudge = last();
    await notifyJoinReminder({ email: 'a@example.com', token: 't', name: 'Dana' });
    expect(last()).toEqual(nudge);
    expect(academyMoveInEmail({ name: 'Dana', token: 't' })).toEqual(academyAcceptedEmail({ name: 'Dana', token: 't' }));
  });
  it('somebody already signed in only installs, then comes in, and no personal link is promised', async () => {
    await notifyUserApproved({ name: 'Dana', email: 'a@example.com', via: 'strava' });
    expect(last().text).toMatch(/נכנסים לאתר עם Strava.*מוסיפים אותו למסך הבית/);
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

describe('rare cases go to the owner alone', () => {
  it('a closed account and a Strava claim: never to the person', async () => {
    await notifyAccountClosed({ email: 'a@example.com', name: 'Dana' });
    await notifyFormAccountClosed({ email: 'a@example.com', name: 'Dana' });
    await notifyAthleteClaim({ email: 'a@example.com', token: 'tok', stravaName: 'D', targetName: 'Dana', athleteId: 'x' });
    expect(h.sent).toHaveLength(3);
    for (const m of h.sent) expect(m).toMatchObject({ to: [SUPER_USER_EMAIL] });
    for (const m of h.sent) expect(m).not.toHaveProperty('athleteId');
    expect(last().html).toContain('/claim/tok');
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
  it('a nameless joiner is neutral', async () => {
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

it('every mail that brings somebody in has both ways, each under the phone it is for', async () => {
  const appLink = 'https://testflight.apple.com/join/x';
  const p = { email: 'a@example.com', name: 'Dana', appLink };
  const mails = [
    async () => { await notifyRegistrationApproved({ ...p, token: 't' }); return last().html; },
    async () => { await notifyUserApproved(p); return last().html; },
    async () => { await notifyEntryNudge(p); return last().html; },
    async () => { await notifyEntryNudge({ ...p, token: 't' }); return last().html; },
    async () => { await notifyJoinReminder({ ...p, token: 't' }); return last().html; },
    async () => academyAcceptedEmail({ name: 'Dana', token: 't', appLink }).html,
    async () => academyMoveInEmail({ name: 'Dana', token: 't', appLink }).html,
  ];
  for (const build of mails) {
    const html = await build();
    expect(text(html)).toMatch(/יש לך אייפון\?.*להתקנה באייפון.*יש לך אנדרואיד\?.*דרך האתר\. אין אפליקציה להורדה מהחנות\..*לכניסה לאתר באנדרואיד.*למסך הבית/);
    expect(text(html)).not.toContain('Garmin');
    expect(html.split(`href="${appLink}"`)).toHaveLength(2);
  }
});
