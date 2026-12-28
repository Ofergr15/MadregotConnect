// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/** Item 142: with `send_approval_gate` on, the four screens that send to several do not say "sent" of what waits. Off: today's words. */
const h = vi.hoisted(() => ({ api: {} as Record<string, unknown>, breaking: true }));
vi.mock('@/lib/api', () => ({ REQUEST_TIMEOUT_MS: 1000, apiHeaders: async () => ({}), useApi: () => h.api }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }), usePathname: () => '/updates' }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  Switch: ({ ariaLabel }: { ariaLabel: string }) => <input type="checkbox" aria-label={ariaLabel} readOnly />,
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));
vi.mock('@/components/academy/CoachesPicker', () => ({
  CoachesPicker: ({ coaches, onChange }: { coaches: { coachId: string }[]; onChange: (ids: string[]) => void }) => (
    <>{coaches.map((c) => <button key={c.coachId} type="button" onClick={() => onChange([c.coachId])}>{`pick ${c.coachId}`}</button>)}</>
  ),
}));
vi.mock('@/components/academy/OfferTimesPicker', () => ({
  Chip: () => null, Field: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, toggleDay: (_p: string[], d: string) => [d],
  OfferTimesPicker: ({ options, onToggleDay }: { options: Array<{ day: string }>; onToggleDay: (d: string) => void }) => (
    <button type="button" onClick={() => onToggleDay(options[3].day)}>a day</button>
  ),
}));
vi.mock('@/components/club-updates/UpdateComposer', () => ({
  UpdateComposer: ({ onSubmit }: { onSubmit: (v: object) => Promise<void> }) => (
    <button type="button" onClick={() => void onSubmit({ body: 'Track moved', imageUrl: null, breaking: h.breaking, pinned: false }).catch(() => {})}>send it</button>
  ),
}));
vi.mock('@/components/club-updates/UpdatePost', () => ({ UpdatePost: () => null }));

import { TestRoundSheet } from '@/components/academy/TestRoundSheet';
import { MoveInPanel } from '@/components/academy/MoveInPanel';
import { ChangeCoachSheet } from '@/components/academy/ManageMembersSheets';
import UpdatesPage from '@/app/(app)/updates/page';

type Locale = 'he' | 'en';
const WAITS = { he: 'ההודעה תצא רק אחרי אישור.', en: 'The message goes out only after approval.' };
const UNREAD = 'לא הצלחנו לבדוק אם ההודעה תצא מיד או אחרי אישור.';
const HEBREW = /[א-ת]/;
const text = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');
const settle = () => new Promise((r) => setTimeout(r, 10));
const press = (label: string) => act(async () => {
  fireEvent.click([...document.querySelectorAll('button')].filter((b) => b.textContent?.includes(label)).at(-1)!); await settle();
});
const show = (node: React.ReactNode, locale: Locale = 'he') => act(async () => {
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); await settle();
});
const server = (answer: (url: string, method: string, body: Record<string, unknown>) => object) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
  new Response(JSON.stringify(answer(url, init?.method ?? 'GET', JSON.parse(String(init?.body ?? '{}')))))));

beforeEach(() => { h.api = { data: undefined, mutate: async () => {} }; h.breaking = true; window.scrollTo = vi.fn() as unknown as typeof window.scrollTo; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// ── A test round ──
const round = async (n: number, board: object, after: object, locale: Locale = 'he') => {
  const ids = ['a1', 'a2'].slice(0, n);
  server((_url, method) => (method === 'POST' ? { invited: ids, failed: [], ...after } : { rows: [], ...board }));
  await show(<TestRoundSheet open onOpenChange={() => {}} candidates={ids.map((id) => ({ athleteId: id, name: `Runner ${id}`, ageDays: null, overdue: true }))} />, locale);
  await press('a day');
  const ahead = text();
  await press(locale === 'he' ? 'שליחת' : 'Send');
  return [ahead, text()];
};
describe('a test round', () => {
  it('off: as today, for several and for one', async () => {
    const [ahead, after] = await round(2, {}, {});
    expect(ahead).not.toContain('אישור'); expect(after).toBe('שיבוץ סבב טסטיםנשלחו 2 הזמנות.סגור');
    cleanup();
    expect((await round(1, {}, {}))[1]).toBe('שיבוץ סבב טסטיםנשלחה הזמנה אחת.סגור');
  });
  it('on, one person: as today', async () => {
    const [ahead, after] = await round(1, { messageApproval: 'needed' }, {});
    expect(ahead).not.toContain('אישור'); expect(after).toBe('שיבוץ סבב טסטיםנשלחה הזמנה אחת.סגור');
  });
  it('on, several: open, and the message waits', async () => {
    const [ahead, after] = await round(2, { messageApproval: 'needed' }, { messageWaits: true });
    expect(ahead).toContain(WAITS.he); expect(after).toBe(`שיבוץ סבב טסטיםנפתחו 2 הזמנות. ${WAITS.he}סגור`);
    cleanup();
    const english = await round(2, { messageApproval: 'needed' }, { messageWaits: true }, 'en');
    expect(english[1]).toContain(`2 invitations opened. ${WAITS.en}`); expect(english[1]).not.toMatch(HEBREW);
  });
  it('on, not put up for an approval, or not read', async () => {
    const [ahead, after] = await round(2, { messageApproval: 'unread' }, { messageLost: true });
    expect(ahead).toContain(UNREAD); expect(after).toContain('נפתחו 2 הזמנות. ההודעה לא נשלחה.');
  });
});

// ── Moving trainees in ──
const DONE = he.academyMoveIn.done_body, UNDONE = he.academyMoveIn.done_undoneBody;
const moveIn = async (n: number, row: (i: number) => object, locale: Locale = 'he') => {
  const people = ['a1', 'a2', 'a3'].slice(0, n).map((id) => ({ athleteId: id, name: `Runner ${id}`, groupName: null, hasWatch: true }));
  server((_u, _m, b) => ({ results: (b.athleteIds as string[]).map((athleteId, i) => ({ athleteId, ok: true, ...(b.action === 'add' ? row(i) : {}) })) }));
  await show(<MoveInPanel addable={people as never} coaches={[]} bands={[]} onDone={() => {}} />, locale);
  for (const p of people) await press(p.name);
  await act(async () => { fireEvent.click([...document.querySelectorAll('button')].at(-1)!); await settle(); });
  const after = text();
  await press((locale === 'he' ? he : en).academyMoveIn.undo);
  return [after, text()];
};
describe('moving trainees in', () => {
  it.each([[2], [1]])('nothing waits, %i moved: as today, after an undo too', async (n) => {
    const [after, undone] = await moveIn(n, () => ({}));
    expect(after).toContain(DONE); expect(after).not.toContain('אישור'); expect(undone).toContain(UNDONE);
  });
  it('waits: not told yet, and an undo takes the message back', async () => {
    const [after, undone] = await moveIn(2, () => ({ messageWaits: true }));
    expect(after).toContain(`ההודעה למתאמנים תצא רק אחרי אישור. כל מאמן שקיבל מתאמנים קיבל הודעה אחת.`); expect(after).not.toContain('כל אחד קיבל');
    expect(undone).toContain('הודעה שחיכתה לאישור לא תצא'); expect(undone).not.toContain(UNDONE);
    cleanup();
    for (const s of await moveIn(2, () => ({ messageWaits: true }), 'en')) { expect(s).toMatch(/approval/); expect(s).not.toMatch(HEBREW); }
  });
  it('some could not be put up for an approval: said, with how many', async () => {
    const [after] = await moveIn(3, (i) => (i ? { messageLost: true } : { messageWaits: true }));
    expect(after).toContain('ההודעה למתאמנים תצא רק אחרי אישור. ההודעה ל־2 מתאמנים לא נשלחה.');
    cleanup();
    const [all] = await moveIn(2, () => ({ messageLost: true }));
    expect(all).not.toContain('תצא רק'); expect(all).toContain('ההודעה ל־2 מתאמנים לא נשלחה.');
  });
});

// ── Coaches for several ──
const assign = async (n: number, approval: string | undefined, row: object = {}, locale: Locale = 'he') => {
  const closed = vi.fn();
  server((_u, _m, b) => ({ failed: 0, results: (b.athleteIds as string[]).map((athleteId) => ({ athleteId, ok: true, ...row })) }));
  const members = ['m1', 'm2'].slice(0, n).map((id) => ({ athleteId: id, name: `Runner ${id}`, approved: true, status: 'active', academyCoachIds: [], academyCoachNames: [] }));
  const more = approval ? { approval } as object : {};
  await show(<ChangeCoachSheet open onOpenChange={closed} members={members as never} coaches={[{ coachId: 'k1', coachName: 'Coach One', trainees: 0 }] as never} onDone={() => {}} {...more} />, locale);
  const ahead = text();
  await press('pick k1');
  await act(async () => { fireEvent.click([...document.querySelectorAll('button')].at(-1)!); await settle(); });
  return { ahead, after: text(), closed: closed.mock.calls.length };
};
const MANY = he.manageMembersSheets.notifyMany, ONE = he.manageMembersSheets.notifySingle;
describe('coaches for several trainees', () => {
  it('off: as today', async () => {
    const r = await assign(2, undefined);
    expect(r.ahead).toContain(`להודיע${MANY}${he.manageMembersSheets.threadHint}`); expect(r.closed).toBe(1);
  });
  it('one trainee: as today, on or off', async () => {
    for (const a of [undefined, 'needed', 'unread']) {
      expect((await assign(1, a)).ahead).toContain(`להודיע${ONE}${he.manageMembersSheets.threadHint}`); cleanup();
    }
  });
  it('on: the trainees after an approval, the coaches at once', async () => {
    const r = await assign(2, 'needed', { messageWaits: true });
    expect(r.ahead).toContain('ההודעה למתאמנים תצא רק אחרי אישור. כל מאמן מקבל הודעה אחת מיד.'); expect(r.ahead).not.toContain(MANY); expect(r.closed).toBe(1);
    cleanup();
    expect((await assign(2, 'unread')).ahead).toContain(`${MANY}. ${UNREAD}`);
    cleanup();
    expect((await assign(2, 'needed', {}, 'en')).ahead).not.toMatch(HEBREW);
  });
  it('saved, and could not be put up for an approval: stays open and says so', async () => {
    const r = await assign(2, 'needed', { messageLost: true });
    expect(r.after).toContain('השיבוץ נשמר, אבל ההודעה ל־2 מתאמנים לא נשלחה.'); expect(r.closed).toBe(0);
    expect([...document.querySelectorAll('button')].at(-1)!.disabled).toBe(true);
  });
  it('every screen that opens it for several hands it the switch', () => {
    for (const [f, n] of [['AcademyMembers', 1], ['AcademyShell', 3], ['AcademyQuickSheets', 2], ['ManageMembersSheets', 1]] as const) {
      expect([f, readFileSync(`src/components/academy/${f}.tsx`, 'utf8').split(' approval={').length - 1]).toEqual([f, n]);
    }
  });
});

// ── A club update ──
const update = { id: 'new', author: { id: 'a', name: 'Writer', avatarUrl: null, role: 'admin' }, body: 'Track moved', imageUrl: null, pinned: false, topicId: null, createdAt: new Date().toISOString(), editedAt: null, reactions: [] };
const publish = async (o: { breaking?: boolean; push?: boolean; answer?: object; stream?: object; noAnswer?: boolean; locale?: Locale }) => {
  h.breaking = o.breaking !== false;
  h.api = { data: { enabled: true, admin: true, canWrite: true, me: 'a', updates: [], ...o.stream }, mutate: async () => {} };
  const u = { ...update, breaking: h.breaking };
  server((_u, method) => {
    if (method === 'POST' && o.noAnswer) throw new TypeError('offline');
    return method === 'POST' ? { update: u, push: o.push !== false, ...o.answer } : method === 'DELETE' ? { ok: true, pushStopped: true } : { updates: [u] };
  });
  await show(<UpdatesPage />, o.locale);
  await press('send it');
  return text();
};
describe('a club update', () => {
  it('off: as today', async () => {
    expect(await publish({})).toContain('פורסם · ההתראה יוצאת עוד רגעביטול'); cleanup();
    expect(await publish({ breaking: false })).toContain('פורסם · מי שתויג יקבל התראהביטול'); cleanup();
    expect(await publish({ breaking: false, push: false })).toContain('פורסםביטול'); cleanup();
    expect(await publish({ noAnswer: true })).toContain('פורסם · ההתראה יוצאת עוד רגע');
  });
  it('on, one tagged person: as today', async () => {
    expect(await publish({ breaking: false, stream: { messageApproval: 'needed' } })).toContain('פורסם · מי שתויג יקבל התראהביטול');
  });
  it.each([[true], [false]])('on, it waits (breaking: %s): published, and the message after an approval', async (breaking) => {
    const on = { breaking, answer: { messageWaits: true }, stream: { messageApproval: 'needed' } };
    expect(await publish(on)).toContain(`פורסם · ${WAITS.he}ביטול`);
    await press('ביטול');
    expect(text()).toContain(he.clubUpdatesPage.undoneNoPush);
    cleanup();
    expect(await publish({ ...on, locale: 'en' })).toContain(`Published · ${WAITS.en}Cancel`);
  });
  it('on, the answer was lost and the update is there', async () => {
    expect(await publish({ noAnswer: true, stream: { messageApproval: 'needed' } })).toContain(`פורסם · ${WAITS.he}`); cleanup();
    expect(await publish({ noAnswer: true, stream: { messageApproval: 'unread' } })).toContain(`פורסם · ${UNREAD}`);
  });
});
