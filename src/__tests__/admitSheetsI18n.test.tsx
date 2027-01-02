// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
// Plain stand-ins so the copy each one is handed is visible in the DOM.
vi.mock('@/components/ui', () => ({
  LoadingBlock: () => <div>loading</div>,
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));
vi.mock('@/components/academy/CoachesPicker', () => ({
  CoachesPicker: ({ coaches }: { coaches: { coachId: string; coachName: string }[] }) => (
    <ul>{coaches.map((c) => <li key={c.coachId}>{c.coachName}</li>)}</ul>
  ),
}));

import { AcceptSheet, EmailHistory, InviteSheet } from '@/components/academy/AdmitSheets';

type Locale = 'he' | 'en';
const html = () => document.body.innerHTML;
const HEBREW = /[א-ת]/;
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!;

function stubFetch(reply: (body: Record<string, unknown>) => object) {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
    new Response(JSON.stringify(reply(JSON.parse(String(init.body))))),
  ));
}

async function mount(locale: Locale, node: React.ReactNode) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        {node}
      </NextIntlClientProvider>,
    );
  });
}

const emails = [
  { id: '1', template: 'academy_invite', status: 'delivered', createdAt: '2026-12-01T10:00:00Z', error: null },
  { id: '2', template: 'academy_accepted', status: 'bounced', createdAt: '2026-12-02T10:00:00Z', error: null },
  { id: '3', template: 'academy_form_received', status: 'skipped', createdAt: '2026-12-03T10:00:00Z', error: null },
];

const invite = () => <InviteSheet open onOpenChange={() => {}} candidateId="c1" candidateName="Noa" onDone={() => {}} />;
const accept = (over: Partial<React.ComponentProps<typeof AcceptSheet>> = {}) => (
  <AcceptSheet
    open onOpenChange={() => {}} candidateId="c1" candidateName="Noa"
    coaches={[{ id: 'k1', name: 'Dana' }, { id: 'k2', name: 'Yoni' }]}
    isManager={false} myId="k1" linked onDone={() => {}} {...over}
  />
);

describe('AdmitSheets copy', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reads the email history in Hebrew exactly as before the strings moved', async () => {
    await mount('he', <EmailHistory emails={emails} />);
    for (const s of ['>מיילים<', 'הזמנה לטופס', 'התקבלת', 'אישור טופס', '>נמסר<', '>חזר<', '>לא נשלח<']) expect(html()).toContain(s);
  });

  it('reads the invite sheet in Hebrew, and the copy fallback', async () => {
    stubFetch(() => ({ url: 'https://x.test/f' }));
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('no'); } } });
    await mount('he', invite());
    for (const s of [
      '<h2>הזמנה לטופס · Noa</h2>',
      'קישור אישי לטופס, עם השם, המייל והטלפון כבר ממולאים. מעתיקים ושולחים בוואטסאפ. ההעתקה מסמנת את הכרטיס, והטופס כשימולא יסמן ״טופס ✓״ לבד.',
      'העתקת קישור',
    ]) expect(html()).toContain(s);
    await act(async () => { fireEvent.click(button('העתקת קישור')); });
    expect(html()).toContain('העתיקו את הקישור מכאן:');
  });

  it('reads the invite error for an unpasted migration in Hebrew', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'needs-126' }), { status: 409 })));
    await mount('he', invite());
    await act(async () => { fireEvent.click(button('העתקת קישור')); });
    expect(html()).toContain('צריך קודם להריץ את מיגרציה 126.');
  });

  it('reads the accept sheet in Hebrew, then the accept', async () => {
    stubFetch((b) => (b.preview ? { html: '<p>mail</p>', to: null } : { coachName: 'Dana', email: { ok: true } }));
    await mount('he', accept());
    for (const s of [
      '<h2>קבלה לאקדמיה · Noa</h2>', '>שיבוץ מאמנים<', '>Dana<', 'אין מייל בכרטיס', 'קבלה ושליחה',
      'הקבלה מאשרת את החשבון, משייכת למאמנים שסימנתם, ושולחת מייל ״התקבלת״ עם קישור כניסה — עם Strava או עם קוד במייל. Garmin — אחר כך, לא חובה.',
    ]) expect(html()).toContain(s);
    await act(async () => { fireEvent.click(button('קבלה ושליחה')); });
    expect(html()).toContain('הקבלה לאקדמיה נרשמה · בליווי Dana');
  });

  it('marks the manager themself and counts the coaches in Hebrew', async () => {
    stubFetch(() => ({ html: '<p>mail</p>', to: null }));
    await mount('he', accept({ isManager: true, presetCoachIds: ['k1', 'k2'] }));
    expect(html()).toContain('Dana (אני)');
    expect(html()).toContain('קבלה ושליחה · 2 מאמנים');
  });

  it.each(['from the preview', 'from a refused accept'])('two addresses, known %s: one is chosen before the accept, and is sent with it', async (from) => {
    const pair = { cardEmail: 'own@example.test', accountEmail: 'other@example.test' };
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body)); sent.push(b);
      if (b.preview) return new Response(JSON.stringify({ html: '<p>mail</p>', to: b.confirmedEmail ?? pair.cardEmail, ...(from === 'from the preview' ? { emailChoice: pair } : {}) }));
      return b.confirmedEmail ? new Response(JSON.stringify({ coachName: 'Dana', email: { ok: true } }))
        : new Response(JSON.stringify({ code: 'email_mismatch', error: 'x', ...pair }), { status: 409 });
    }));
    await mount('he', accept());
    if (from === 'from a refused accept') await act(async () => { fireEvent.click(button('קבלה ושליחה')); });
    for (const s of ['המייל בכרטיס שונה מהמייל בחשבון. מה הכתובת הנכונה?', pair.cardEmail, pair.accountEmail]) expect(html()).toContain(s);
    expect((button('קבלה ושליחה') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(document.querySelectorAll('input[type=radio]')[1]); });
    await act(async () => { fireEvent.click(button('קבלה ושליחה')); });
    expect(sent.at(-1)).toMatchObject({ action: 'accept', confirmedEmail: pair.accountEmail });
    expect(html()).toContain('הקבלה לאקדמיה נרשמה · בליווי Dana');
  });

  it.each([['he', 'קבלה ושליחה', he, true], ['en', 'Accept and send', en, true], ['he', 'קבלה ושליחה', he, false]] as const)('the sign-in address changed: it says to sign in again, only then (%s, %s)', async (locale, press, words, changed) => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => new Response(JSON.stringify(JSON.parse(String(init.body)).preview
      ? { html: '<p>mail</p>', to: 'a@example.test' }
      : { coachName: 'Dana', email: { ok: true }, ...(changed ? { signInEmailChanged: true } : {}) }))));
    await mount(locale, accept());
    await act(async () => { fireEvent.click(button(press)); });
    expect(html().includes(words.admitSheets.signInAgain)).toBe(changed);
  });

  it.each([['he', 'קבלה ושליחה', he], ['en', 'Accept and send', en]] as const)('an address that cannot be used is said in words (%s)', async (locale, press, words) => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => (JSON.parse(String(init.body)).preview
      ? new Response(JSON.stringify({ html: '<p>mail</p>', to: 'a@example.test' }))
      : new Response(JSON.stringify({ error: 'email-not-allowed', message: 'x' }), { status: 409 }))));
    await mount(locale, accept());
    await act(async () => { fireEvent.click(button(press)); });
    expect(html()).toContain(words.admitSheets.emailNotAllowed);
    expect(html()).not.toContain('email-not-allowed');
  });

  const packs = [{ id: 'p5', n: 5, name: 'דבוקה 5', purpose: 'מרתון' }, { id: 'p10', n: 10, name: 'SUB 3:20', coachId: 'k2' }];
  it('a pack is chosen and its coach follows; the one they asked for is marked and not chosen', async () => {
    const sent: Record<string, unknown>[] = [];
    stubFetch((b) => { sent.push(b); return b.preview ? { html: '<p>mail</p>', to: 'a@example.test' } : { coachName: 'Yoni', packName: 'SUB 3:20', email: { ok: true } }; });
    await mount('he', accept({ isManager: true, packs, level: { asked: 5, staff: null }, bandId: null }));
    const radio = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[name=accept-pack]'));
    expect(radio().some((r) => r.checked)).toBe(false);
    expect(radio()[0].closest('label')!.textContent).toContain('ביקשו');
    expect((button('בחרו דבוקה') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(radio()[0]); });
    expect((button('בחרו מאמן') as HTMLButtonElement).disabled).toBe(true);   // pack 5 has none
    await act(async () => { fireEvent.click(radio()[1]); });
    expect(html()).not.toContain('להחליף');   // one coach for the whole pack
    await act(async () => { fireEvent.click(button('קבלה ושליחה')); });
    expect(sent.at(-1)).toEqual({ id: 'c1', action: 'accept', coachIds: ['k2'], bandId: 'p10' });
    expect(html()).toContain('הקבלה לאקדמיה נרשמה · SUB 3:20 · בליווי Yoni');
  });

  it('the track first: TEAMS opens the packs, ONLINE asks for a coach alone and lets go of the one that came with the pack', async () => {
    const sent: Record<string, unknown>[] = [];
    stubFetch((b) => { sent.push(b); return b.preview ? { html: '<p>mail</p>', to: null } : { coachName: 'Yoni', email: { ok: true } }; });
    await mount('he', accept({ isManager: true, packs, track: { asked: 'online', staff: null }, level: { asked: null, staff: null }, bandId: null }));
    const radios = (name: string) => Array.from(document.querySelectorAll<HTMLInputElement>(`input[name=${name}]`));
    expect(radios('accept-track').map((r) => [r.checked, r.closest('label')!.textContent!.includes('ביקשו')])).toEqual([[false, false], [false, true]]);
    expect(radios('accept-pack')).toHaveLength(0);
    expect((button('בחרו מסלול') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(radios('accept-track')[0]); });
    await act(async () => { fireEvent.click(radios('accept-pack')[1]); });
    await act(async () => { fireEvent.click(radios('accept-track')[1]); });
    expect(radios('accept-pack')).toHaveLength(0);
    expect((button('בחרו מאמן') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(radios('accept-track')[0]); });   // and back: the pack and its coach
    await act(async () => { fireEvent.click(button('קבלה ושליחה')); });
    expect(sent.at(-1)).toEqual({ id: 'c1', action: 'accept', coachIds: ['k2'], bandId: 'p10', track: 'teams' });
  });

  it('no pack list: the sheet is as it was, and sends no pack', async () => {
    const sent: Record<string, unknown>[] = [];
    stubFetch((b) => { sent.push(b); return b.preview ? { html: 'x', to: null } : { coachName: 'Dana', email: { ok: true } }; });
    await mount('he', accept({ isManager: true }));
    await act(async () => { fireEvent.click(button('קבלה ושליחה')); });
    expect(sent.at(-1)).toEqual({ id: 'c1', action: 'accept', coachIds: ['k1'] });
  });

  it('reads the unlinked card in Hebrew', async () => {
    await mount('he', accept({ linked: false }));
    expect(html()).toContain('לכרטיס עוד אין חשבון באפליקציה. מי שממלא את הטופס מקבל חשבון לבד; אחרת — חברו אותו בשורה ״חשבון באפליקציה״ בכרטיס.');
  });

  it('has no Hebrew left in English', async () => {
    await mount('en', <EmailHistory emails={emails} />);
    expect(html()).toContain('>Emails<');
    expect(html()).toContain('>Delivered<');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    stubFetch(() => ({ url: 'https://x.test/f' }));
    await mount('en', invite());
    expect(html()).toContain('<h2>Form invitation · Noa</h2>');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    stubFetch((b) => (b.preview ? { html: '<p>mail</p>', to: null } : { coachName: 'Dana', email: { ok: false, reason: 'bounced' } }));
    await mount('en', accept({ isManager: true, presetCoachIds: ['k1', 'k2'] }));
    expect(html()).toContain('Dana (me)');
    expect(html()).toContain('Accept and send · 2 coaches');
    await act(async () => { fireEvent.click(button('Accept and send')); });
    expect(html()).toContain('The acceptance was recorded, but the email did not go out: bounced');
    expect(html()).not.toMatch(HEBREW);
    cleanup();

    await mount('en', accept({ coaches: [{ id: 'k1', name: 'Dana' }, { id: 'k2', name: 'Yoni' }], presetCoachIds: ['k1', 'k2'] }));
    expect(html()).toContain('Dana and Yoni');
    expect(html()).not.toMatch(HEBREW);
  });
});
