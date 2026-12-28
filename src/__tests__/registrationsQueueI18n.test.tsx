// @vitest-environment happy-dom
/**
 * RegistrationsQueue moved from hardcoded Hebrew to `registrationsQueue.*`. The Hebrew
 * sentences below are the pre-migration ones, spelled out, so the screen still reads the
 * same; the English pass opens every kind of card and checks no Hebrew is left.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({ registrations: {} as unknown, reads: 0 }));
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => ({
    data: key === '/api/auth/me' ? { canApprove: true }
      : key === '/api/groups' ? { groups: [{ id: 'g1', name: 'Group 1' }] }
      : key?.startsWith('/api/admin/registrations') ? h.registrations
      : undefined,
    isLoading: false,
    mutate: async () => { h.reads += 1; },
  }),
  apiHeaders: async () => ({}),
}));

const { default: RegistrationsQueue } = await import('@/components/RegistrationsQueue');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const row = (id: string, over: Record<string, unknown>) => ({
  id, email: `${id}@example.com`, groupId: null, groupName: null, status: 'approved', createdAt: ago(3),
  approvedAt: null, approvedBy: null, rejectedAt: null, rejectedBy: null, athleteId: null, stage: 'emailed',
  athleteName: null, fullName: null, hasStrava: false, hasGarmin: false, inviteToken: null, unplaced: false,
  matchCandidates: [], ...over,
});
const ROWS = [
  row('pending', { status: 'pending', stage: 'pending', createdAt: ago(0.5), fullName: 'Dana P' }),
  row('match', {
    status: 'pending', stage: 'pending', createdAt: ago(24), unplaced: true, athleteName: 'Roy Roth', fullName: 'Roy Roth',
    matchCandidates: [{ id: 'a', name: 'Roy R', confidence: 'weak' }, { id: 'b', name: 'Roi Rot', confidence: 'near' }],
  }),
  row('nomatch', { status: 'pending', stage: 'pending', createdAt: ago(72), unplaced: true }),
  row('emailed', { inviteToken: 'tok', approvedAt: ago(2), approvedBy: 'coach' }),
  row('connected', { stage: 'connected', athleteName: 'Con Nected', inviteToken: 'tok2' }),
  row('done', { stage: 'done', athleteName: 'Done Runner', athleteId: 'x', hasStrava: true }),
  row('rejected', { status: 'rejected', stage: 'rejected', rejectedAt: ago(1) }),
  row('member', { status: 'member', stage: 'member' }),
];
const OPENED = ['Dana P', 'Roy Roth', 'nomatch@example.com', 'emailed@example.com', 'Con Nected', 'Done Runner', 'rejected@example.com', 'member@example.com'];

function mount(locale: 'he' | 'en') {
  return rtlRender(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <RegistrationsQueue />
    </NextIntlClientProvider>,
  );
}

/** Everything the screen puts in the DOM, per card opened, the sheets included. */
async function walk(locale: 'he' | 'en'): Promise<string> {
  h.registrations = { requests: ROWS, migrated: false };
  const m = (locale === 'he' ? he : en).registrationsQueue;
  let out = '';
  for (const name of OPENED) {
    const view = mount(locale);
    fireEvent.click(view.getByRole('button', { name: new RegExp(`^${m.filter_all}`) }));
    out += document.body.innerHTML;
    fireEvent.click(view.getByText(name));
    await view.findByText(m.details); // the drawer is loaded on demand
    out += document.body.innerHTML;
    cleanup();
  }
  return out;
}

describe('RegistrationsQueue copy', () => {
  it('Hebrew reads exactly as it did when it was hardcoded', async () => {
    const html = await walk('he');
    for (const s of [
      'יומן ההרשמות', 'לאישור ולמעקב — מחכים להיכנס', 'חיפוש לפי שם או אימייל', 'אושרו ולא נכנסו',
      'צריך להריץ את <code dir="ltr">supabase/migrations/083_signup_requests.sql</code> ב-Supabase SQL editor.',
      'ללא דבוקה · לפני 30 דק׳', 'ללא דבוקה · לפני יום', 'ללא דבוקה · לפני 3 ימים', 'לפני 3 שע׳', 'יש לו כבר חשבון',
      'אישור שולח מייל עם קישור להשלמת ההרשמה.', 'אחד מאלה כבר בקבוצה?', 'התחברות דרך Strava בלי שם דומה בקבוצה',
      'שם דומה', 'אושר ועוד לא נגע בקישור', 'התחיל ולא סיים', 'העתקת הקישור האישי', 'דחיית ההרשמה', 'פרופיל',
      'צריך לבחור דבוקה לפני אישור', 'דבוקה 1', 'אין עדיין', 'כבר חבר',
    ]) expect(html).toContain(s);
  });

  it('English leaves no Hebrew in the list or on any card', async () => {
    const html = await walk('en');
    expect(html).toContain('Registration log');
    expect(html).toContain('No pack · 1 day ago');
    expect(html).toContain('Is one of these already in the club?');
    expect(html).not.toMatch(/[֐-׿]/);
  });

  it.each([
    ['he', 'Roy Roth יחובר לחשבון של Roy R — האימונים, הדבוקה והתפקיד שלו יחזרו אליו, והרשומה הכפולה תימחק. רק חלק מהשם דומה — חובה לוודא שזה אותו אדם לפני החיבור.'],
    ['en', "Roy Roth will be linked to Roy R's account — their runs, pack and role come back to them, and the duplicate record is deleted. Only part of the name is similar — you must check that this is the same person before linking."],
  ] as const)('the merge sheet names both people and warns on a weak match (%s)', async (locale, text) => {
    h.registrations = { requests: ROWS };
    const view = mount(locale);
    fireEvent.click(view.getByText('Roy Roth'));
    fireEvent.click(await view.findByText('Roy R'));
    await waitFor(() => expect(document.body.textContent).toContain(text));
  });

  it.each([['he', he], ['en', en]] as const)('the merge sheet says that every way in moves along, only when the server says so (%s)', async (locale, words) => {
    const line = words.registrationsQueue.linkMovesAll;
    for (const movesAll of [undefined, true] as const) {
      h.registrations = { requests: [row('match', { status: 'pending', stage: 'pending', unplaced: true, athleteName: 'Roy Roth', fullName: 'Roy Roth', matchCandidates: [{ id: 'a', name: 'Roy R', confidence: 'exact', movesAll }] })] };
      const view = mount(locale);
      fireEvent.click(view.getByText('Roy Roth'));
      fireEvent.click(await view.findByText('Roy R'));
      await view.findByText(words.registrationsQueue.linkTitle);
      expect(document.body.textContent?.includes(line)).toBe(!!movesAll);
      cleanup();
    }
  });

  it('a failed re-send gives the reason, and the WhatsApp text is unchanged', async () => {
    h.registrations = { requests: ROWS };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ emailed: false, emailReason: 'boom' }))));
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const view = mount('he');
    fireEvent.click(view.getByRole('button', { name: /^אושרו ולא נכנסו/ }));
    fireEvent.click(view.getByText('emailed@example.com'));
    fireEvent.click(await view.findByText('שליחת הקישור בוואטסאפ'));
    expect(decodeURIComponent(String(opened.mock.calls[0][0]))).toBe(
      `https://wa.me/?text=היי! אושרת למדרגות 🏃 נשאר רק להשלים את ההרשמה ולהתחבר עם Strava:\n${window.location.origin}/join/tok\nהקישור אישי — לא להעביר.`,
    );
    fireEvent.click(view.getByText('שליחת המייל מחדש'));
    await waitFor(() => expect(document.body.textContent).toContain(
      'שליחת המייל נכשלה (boom). הקישור עצמו תקין — אפשר להעתיק אותו ולשלוח בוואטסאפ.',
    ));
    opened.mockRestore();
  });

  it.each([['he', he], ['en', en]] as const)('an approve sends the address on the screen; a changed request is said and the list is read again (%s)', async (locale, words) => {
    const m = words.registrationsQueue;
    h.registrations = { requests: [row('pending', { status: 'pending', stage: 'pending', fullName: 'Dana P', groupId: 'g1', groupName: 'Group 1' })] };
    h.reads = 0;
    const calls: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: 'request-changed', message: 'x' }), { status: 409 });
    }));
    const view = mount(locale);
    fireEvent.click(view.getByText('Dana P'));
    fireEvent.click(await view.findByText(m.approve));
    await waitFor(() => expect(document.body.textContent).toContain(m.errorRequestChanged));
    expect(calls).toEqual([{ id: 'pending', action: 'approve', groupId: 'g1', shownEmail: 'pending@example.com' }]);
    expect(h.reads).toBe(1);
  });
});
