// @vitest-environment happy-dom
import { useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { whenIL } from '@/components/podium/parts';
import { reasonText } from '@/lib/day-session/watch-status';
import { DEFAULT_SUMMARY } from '@/lib/stories/instances';

/**
 * The i18n sweep's third five screens (after #926 and #930): the academy's MoveInPanel
 * (moving existing trainees in, or inviting new ones), the store's admin section and row,
 * the watch send (RecipientPicker, WatchChoose, WatchTrack), the admin's ניהול and the
 * stories admin parts. Their copy lives in messages/{he,en}.json under `academyMoveIn`,
 * `storeAdmin`, `watchSend`, `adminManage` and `storyAdmin`. Hebrew renders as before;
 * English has no Hebrew left except what still comes from lib (the Podium
 * dates in parts.tsx, the Garmin failure reasons).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

let api: Record<string, unknown> = {};
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: key ? api[key.split('?')[0]] : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/link', () => ({ default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => <a href={href} className={className}>{children}</a> }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  Spinner: () => <span>…</span>,
  Switch: ({ ariaLabel }: { ariaLabel: string }) => <input type="checkbox" aria-label={ariaLabel} readOnly />,
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));
vi.mock('@/components/academy/CoachesPicker', () => ({ CoachesPicker: () => <div /> }));
vi.mock('@/components/academy/InviteMailFailed', () => ({ InviteMailFailed: () => <div /> }));
vi.mock('@/components/week-setup/WeekSetupGlance', () => ({ WeekSetupGlance: () => <div /> }));
vi.mock('@/components/podium/CsvDownload', () => ({ CsvDownload: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button> }));
vi.mock('@/components/FeedAvatar', () => ({ FeedAvatar: () => <span /> }));

type Locale = 'he' | 'en';
async function mount(locale: Locale, node: React.ReactNode) {
  await act(async () => {
    render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
  });
}
const text = () => document.body.textContent ?? '';
const attrs = () => Array.from(document.querySelectorAll('[aria-label],[placeholder],[title]'))
  .map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('placeholder') ?? ''}`).join(' ');
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;
const strip = (s: string, words: string[]) => [...words].sort((a, b) => b.length - a.length).reduce((acc, w) => (w ? acc.split(w).join('') : acc), s);

beforeEach(() => { api = {}; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each([
  ['academyMoveIn', 'components/academy/MoveInPanel.tsx', 50],
  ['storeAdmin', 'components/podium/StoreAdminSection.tsx', 35],
  ['watchSend', 'components/day-session/WatchSend.tsx', 35],
  ['adminManage', 'components/admin/AdminManage.tsx', 20],
  ['storyAdmin', 'components/stories/StoryAdmin.tsx', 30],
])('%s copy', (ns, file, min) => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN[ns]).sort()).toEqual(Object.keys(HE[ns]).sort());
  });
  it('keeps the keys sorted', () => {
    expect(Object.keys(HE[ns])).toEqual(Object.keys(HE[ns]).sort());
    expect(Object.keys(EN[ns])).toEqual(Object.keys(EN[ns]).sort());
  });
  it('every literal key the screen asks for is in he.json', () => {
    const src = readFileSync(`src/${file}`, 'utf8');
    const keys = [...src.matchAll(/\bt(?:\.rich)?\('([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(min);
    expect(keys.filter((k) => !(k in HE[ns]))).toEqual([]);
  });
  it('English has no Hebrew', () => {
    expect(Object.entries(EN[ns]).filter(([, v]) => HEBREW.test(v))).toEqual([]);
  });
});

describe('the keys built at run time exist', () => {
  it('MoveInPanel: a line per row error code', () => {
    for (const c of ['not_club_member', 'pairing_failed', 'write_failed', 'not_found', 'notMoved']) expect(HE.academyMoveIn[`err_${c}`]).toBeTruthy();
  });
  it('StoreAdminSection: a label per round state', () => {
    for (const s of ['upcoming', 'open', 'locked', 'sent']) expect(HE.storeAdmin[`state_${s}`]).toBeTruthy();
  });
  it('WatchSend: a tag per watch state', () => {
    for (const s of ['ok', 'waiting', 'failed', 'sending', 'queued']) expect(HE.watchSend[`tag_${s}`]).toBeTruthy();
  });
  it('AdminManage: a name per place, and synonyms where it has them', () => {
    const src = readFileSync('src/components/admin/AdminManage.tsx', 'utf8');
    const places = [...src.matchAll(/\{ key: '([A-Za-z]+)', href: '[^']+'(, also: true)? \}/g)];
    expect(places).toHaveLength(18);
    for (const [, k, also] of places) {
      expect(HE.adminManage[`place_${k}`]).toBeTruthy();
      expect(Boolean(HE.adminManage[`place_${k}_also`])).toBe(Boolean(also));
    }
  });
  it('StoryAdmin: a state with its line, a status word, a duration and a when', () => {
    for (const s of ['off', 'self', 'testers', 'all']) { expect(HE.storyAdmin[`state_${s}`]).toBeTruthy(); expect(HE.storyAdmin[`state_${s}_sub`]).toBeTruthy(); }
    for (const s of ['preview_only', 'gate_off', 'paused', 'not_tester', 'opted_out', 'inactive', 'skipped', 'disabled']) expect(HE.storyAdmin[`status_${s}`]).toBeTruthy();
    for (const d of [1, 2, 3, 7]) expect(HE.storyAdmin[`days_${d}`]).toBeTruthy();
    for (const f of ['weekly', 'birthday', 'annual']) expect(HE.storyAdmin[`when_${f}`]).toBeTruthy();
    expect(DEFAULT_SUMMARY).toBe('ברירת מחדל');
  });
});

// ── MoveInPanel ───────────────────────────────────────────────────────────────────

const ADDABLE = [
  { athleteId: 'a1', name: 'דנה כהן', groupName: 'דבוקה 2', hasWatch: false, openCard: true, wasAcademy: true, isStaff: true },
  { athleteId: 'a2', name: 'Noa Levi', groupName: null, hasWatch: true },
];

async function moveIn(locale: Locale) {
  const { MoveInPanel } = await import('@/components/academy/MoveInPanel');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await mount(locale, <MoveInPanel addable={ADDABLE as any} coaches={[]} bands={[]} onDone={() => {}} />);
}

describe('MoveInPanel', () => {
  it('renders the club tab in Hebrew as before, and moves one in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ results: [{ athleteId: 'a2', ok: true }] }), { status: 200 })));
    await moveIn('he');
    expect(text()).toContain('מהמועדון');
    expect(text()).toContain('עוד לא באפליקציה');
    expect(text()).toContain('מי שכבר מתאמן איתנו ועובר לאפליקציה: בלי טופס, בלי שיחות, ישר כמתאמן.');
    expect(text()).toContain('יש לו כרטיס במשפך · ייסגר כמתאמן קיים');
    expect(text()).toContain('היה באקדמיה · יחזור למאמן הקודם');
    expect(text()).toContain('צוות · יראה את מרכז האקדמיה, לא את מסך המתאמן');
    expect(text()).toContain('בלי דבוקה');
    expect(text()).toContain('המאמן הקודם / בלי');
    expect(text()).toContain('לבחור מהרשימה');
    expect(attrs()).toContain('חיפוש במועדון');
    await act(async () => { fireEvent.click(button('Noa Levi')); });
    expect(text()).toContain('להעביר את Noa לאקדמיה');
    await act(async () => { fireEvent.click(button('להעביר את Noa')); });
    expect(text()).toContain('אחד עבר לאקדמיה');
    expect(text()).toContain('הבא: טסט, רמה ומאמן — ב״השלמת פרטים״');
    expect(text()).toContain('ביטול ההעברה');
  });
  it('renders the club tab in English with no Hebrew but the names', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ results: [{ athleteId: 'a1', ok: false, error: 'pairing_failed' }, { athleteId: 'a2', ok: true }] }), { status: 200 })));
    await moveIn('en');
    expect(text()).toContain('From the club');
    expect(text()).toContain('Pick from the list');
    expect(strip(text() + attrs(), ['דנה כהן', 'דבוקה 2'])).not.toMatch(HEBREW);
    await act(async () => { fireEvent.click(button('Noa Levi')); });
    await act(async () => { fireEvent.click(button('דנה כהן')); });
    expect(text()).toContain('For all 2 · each one can be changed later');
    await act(async () => { fireEvent.click(button('Move 2 to the academy')); });
    expect(text()).toContain('One moved to the academy');
    expect(text()).toContain('In, but the coaches weren\'t saved');
    expect(strip(text(), ['דנה כהן'])).not.toMatch(HEBREW);
  });
  it('a partly refused undo: names, not ids, and a second press asks only about who is still in', async () => {
    const asked: string[][] = [];
    const answers = [
      [{ athleteId: 'a1', ok: true }, { athleteId: 'a2', ok: true }],
      [{ athleteId: 'a1', ok: true }, { athleteId: 'a2', ok: false, error: 'not_undoable' }],
      [{ athleteId: 'a2', ok: true }],
    ];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).athleteIds);
      return new Response(JSON.stringify({ results: answers[asked.length - 1] }), { status: 200 });
    }));
    const { MoveInPanel } = await import('@/components/academy/MoveInPanel');
    // As in the app: after a move the list is read again, without whoever moved in.
    const Host = () => {
      const [list, setList] = useState(ADDABLE);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return <MoveInPanel addable={list as any} coaches={[]} bands={[]} onDone={() => setList([])} />;
    };
    await mount('en', <Host />);
    await act(async () => { fireEvent.click(button('Noa Levi')); });
    await act(async () => { fireEvent.click(button('דנה כהן')); });
    await act(async () => { fireEvent.click(button('Move 2 to the academy')); });
    expect(text()).toContain('Noa Levi');
    expect(text()).toContain('דנה כהן');
    await act(async () => { fireEvent.click(button('Undo the move')); });
    expect(text()).toContain('Not undone for Noa Levi: still in the academy.');
    expect(text()).toContain('One moved to the academy');
    await act(async () => { fireEvent.click(button('Undo the move')); });
    expect(text()).not.toContain('Not undone');
    expect(text()).toContain('Everything is back as it was');
    expect(button('Undo the move')).toBeUndefined();
    expect(asked.map((a) => [...a].sort())).toEqual([['a1', 'a2'], ['a1', 'a2'], ['a2']]);
  });
  it('an undo that stopped halfway can be pressed again; who was out already is not called "still in"', async () => {
    let n = 0;
    const answers = [
      [{ athleteId: 'a1', ok: true }, { athleteId: 'a2', ok: true }],
      [{ athleteId: 'a1', ok: false, error: 'already_out' }, { athleteId: 'a2', ok: false, error: 'undo_partial' }],
      [{ athleteId: 'a2', ok: true }],
    ];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ results: answers[n++] }), { status: 200 })));
    await moveIn('en');
    await act(async () => { fireEvent.click(button('Noa Levi')); });
    await act(async () => { fireEvent.click(button('דנה כהן')); });
    await act(async () => { fireEvent.click(button('Move 2 to the academy')); });
    await act(async () => { fireEvent.click(button('Undo the move')); });
    expect(text()).not.toContain('still in the academy');
    expect(text()).toContain('the undo did not finish');
    expect(text()).toContain('No longer in the academy');
    await act(async () => { fireEvent.click(button('Undo the move')); });
    expect(text()).not.toContain('did not finish');
    expect(text()).toContain('No longer in the academy');
    expect(text()).not.toContain('Everything is back as it was');
    expect(button('Undo the move')).toBeUndefined();
  });
  it('the invite tab, the twin warning and the sent screen, in both languages', async () => {
    for (const locale of ['he', 'en'] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ url: 'https://x.y/f/1', emailed: true }), { status: 200 })));
      await moveIn(locale);
      await act(async () => { fireEvent.click(button(locale === 'he' ? 'עוד לא באפליקציה' : 'Not in the app yet')); });
      const [name, email] = Array.from(document.querySelectorAll('input'));
      await act(async () => { fireEvent.change(name, { target: { value: 'Noa Levi' } }); fireEvent.change(email, { target: { value: 'noa@x.y' } }); });
      if (locale === 'he') {
        expect(text()).toContain('ההתחברות לאפליקציה היא עם המייל — בלי מייל אי אפשר להזמין.');
        expect(text()).toContain('כבר יש במועדון Noa Levi');
        expect(text()).toContain('אם זה אותו אדם, מעבירים אותו מהמועדון — הזמנה תפתח לו חשבון שני.');
        expect(text()).toContain('לשלוח לNoa טופס פרטים');
      } else {
        expect(text()).toContain('The club already has Noa Levi');
        expect(text()).toContain('Send Noa a details form');
        expect(text() + attrs()).not.toMatch(HEBREW);
      }
      await act(async () => { fireEvent.click(button(locale === 'he' ? 'לשלוח לNoa' : 'Send Noa')); });
      if (locale === 'he') {
        expect(text()).toContain('טופס הפרטים של Noa נשלח');
        expect(text()).toContain('📧 נשלח מייל ל־noa@x.y עם הקישור לטופס.');
        expect(text()).toContain('מופיע במשפך, בשלב ״טופס נשלח״, עד שימלא.');
      } else {
        expect(text()).toContain("Noa's details form was sent");
        expect(text()).not.toMatch(HEBREW);
      }
      cleanup();
    }
  });
  it('the WhatsApp message keeps its lines and the link', () => {
    expect(HE.academyMoveIn.invite_message).toBe('היי {name} 👋 האקדמיה של מדרגות עוברת לאפליקציה. לפני זה — כמה פרטים עליך, 3 דקות:\n{url}\nאחרי שנעבור עליהם יגיע אליך מייל עם הקישור לאפליקציה.');
    expect(EN.academyMoveIn.invite_message.split('\n')[1]).toBe('{url}');
  });
});

// ── StoreAdminSection / StoreRow ─────────────────────────────────────────────────────────

const ROUND = {
  id: 'r1', title: 'Podium Dec', state: 'locked', audience: 'some', audienceIds: ['p1', 'p2'],
  opensAt: '2026-12-01T08:00:00Z', locksAt: '2026-12-05T08:00:00Z', autoNotify: false, notifiedCount: 1,
};
const podium = () => {
  api['/api/admin/podium'] = {
    round: ROUND, products: [{ id: 'x', price: 100, hidden: false }, { id: 'y', price: null, hidden: false }],
    core: ['p1', 'p2', 'p3'], people: { p1: { name: 'Dana Cohen' }, p2: { name: 'Noa Levi' } },
    orders: [{ athleteId: 'p1', items: { x: 5 }, submittedAt: '2026-12-02T08:00:00Z', approval: 'none' }],
  };
};

describe('StoreAdminSection', () => {
  it('renders the Hebrew copy as before', async () => {
    podium();
    const { StoreAdminSection, StoreRow } = await import('@/components/podium/StoreAdminSection');
    await mount('he', <><StoreAdminSection /><StoreRow /></>);
    for (const s of ['חנות', 'פודיום', 'נסגר · לשלוח לפודיום', 'פתוח ל', '✉️ חלקית · 2 אנשים', 'רק ל-2: Dana, Noa', 'נפתח', 'נסגר · אי אפשר לשנות',
      'ידנית', 'נשלחה ל-1 מתוך 3', 'שלחו', 'פריטים', 'משוער', 'מעל התקציב', 'מה מחכה לך', 'ההזמנה נסגרה: להוריד קובץ ולסמן "נשלח לפודיום"',
      '1 מוצרים לא נמצאו באתר: רצים לא רואים אותם', 'ניהול הסבב', 'קובץ לפודיום', 'חנות המועדון', 'סגורה לחברים', 'חולצות וציוד · מוצרים והזמנות',
      'פודיום נסגר · לשלוח לפודיום']) expect(text()).toContain(s);
  });
  it('renders in English with no Hebrew but the Podium dates', async () => {
    podium();
    const { StoreAdminSection, StoreRow } = await import('@/components/podium/StoreAdminSection');
    await mount('en', <><StoreAdminSection /><StoreRow /></>);
    for (const s of ['Store', 'closed · send to Podium', '✉️ Partly · 2 people', 'only to 2: Dana, Noa', 'Sent to 1 of 3', '1 product wasn\'t found on the site: runners don\'t see it',
      'Club store', 'Podium closed · send to Podium']) expect(text()).toContain(s);
    expect(strip(text(), [whenIL(ROUND.opensAt), whenIL(ROUND.locksAt)])).not.toMatch(HEBREW);
  });
  it('a header of null drops the section title; none given is "חנות"', async () => {
    api['/api/admin/podium'] = { round: null, products: [], core: [], people: {}, orders: [] };
    const { StoreAdminSection } = await import('@/components/podium/StoreAdminSection');
    await mount('he', <StoreAdminSection header={null} />);
    expect(text()).toContain('אין הזמנה פתוחה');
    expect(text()).toContain('סבב חדש');
    expect(text().startsWith('חנות')).toBe(false);
  });
});

// ── WatchSend ──────────────────────────────────────────────────────────────────────

const ROSTER = [
  { id: 'r1', name: 'Dana Cohen', pack: 0 as const, hasWatch: true },
  { id: 'r2', name: 'Noa Levi', pack: 1 as const, hasWatch: false },
  { id: 'r3', name: 'Tal Bar', pack: 2 as const, hasWatch: true, outOfPack: true },
];
const TRACK = {
  sentAt: '2026-12-16T18:00:00Z',
  runners: [
    { athleteId: 'r1', name: 'Dana Cohen', pack: 0 as const, state: 'ok' as const, error: null, at: '2026-12-16T18:01:00Z' },
    { athleteId: 'r4', name: 'Gil Or', pack: 1 as const, state: 'failed' as const, error: 'boom', at: null, reminder: 'tonight' },
  ],
  noWatch: [{ athleteId: 'r2', name: 'Noa Levi', pack: 1 as const }],
};

async function watch(locale: Locale) {
  const { WatchChoose, WatchTrack } = await import('@/components/day-session/WatchSend');
  await mount(locale, <><WatchChoose roster={ROSTER} paces={['3:15', null, null]} session={null} busy={false} onSend={() => {}} /><WatchTrack data={TRACK} busy={false} onResend={() => {}} /></>);
}

/** The three ways to choose, by their word: the icon beside it is a picture and not text. */
const modeTab = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
describe('WatchSend', () => {
  it('renders the Hebrew copy as before, on every tab', async () => {
    await watch('he');
    // The send opens by name with nobody picked (24.12), so everyone's copy is behind its tab.
    expect(text()).toContain('לשלוח ל־0');
    await act(async () => { fireEvent.click(modeTab(he.watchSend.mode_all)); });
    for (const s of ['כולם', 'דבוקה', 'יחידים', 'יגיע לשעון אצל', 'רצים, כל אחד בקצב של הדבוקה שלו', 'דבוקה 1 · 3:15', '1 בלי שעון מחובר', '1 לא בדבוקה 1–3',
      'לא יקבלו', 'לשלוח לכולם · 1', 'נשלח ל־Garmin אצל 1 מתוך 2', 'נשלח 20:00', 'נשלח', 'ממתין', 'נכשל', 'בלי שעון', 'צריך טיפול', 'Gil Or · דבוקה 2',
      '🌙 תזכורת ב־20:00, ואחרי שיתחבר יישלח לבד', 'שוב', 'הכל', '✓ הצליחו', '✕ נכשלו', 'בדרך', '✓ נשלח', '✕ לא הגיע', 'בלי שעון מחובר: Noa Levi',
      'לשלוח שוב רק למי שלא קיבל · 1']) expect(text()).toContain(s);
    await act(async () => { fireEvent.click(modeTab(he.watchSend.mode_pack)); });
    expect(text()).toContain('לבחור דבוקה אחת או יותר');
    expect(text()).toContain('חזרות ב־3:15 · 1 מתוך 1 עם שעון');
    await act(async () => { fireEvent.click(modeTab(he.watchSend.mode_one)); });
    expect(attrs()).toContain('חיפוש לפי שם');
    for (const s of ['● דבוקה 1', 'גרמין', 'אין שעון מחובר', '● לא בדבוקה 1–3', 'לא בדבוקה 1–3 — לא יקבל', 'לשלוח ל־0']) expect(text()).toContain(s);
    await act(async () => { fireEvent.click(button('Dana Cohen')); });
    expect(text()).toContain('נבחרו:');
  });
  it('"send again" goes only to whoever failed: not to who has it, and not to who waits for the phone', async () => {
    const { WatchTrack } = await import('@/components/day-session/WatchSend');
    const onResend = vi.fn();
    const more = [['r5', 'waiting'], ['r6', 'failed']].map(([athleteId, state]) => ({ athleteId, name: athleteId, pack: 0 as const, state: state as 'waiting' | 'failed', error: null, at: null, reminder: null }));
    await mount('en', <WatchTrack data={{ ...TRACK, runners: [...TRACK.runners, ...more] }} busy={false} onResend={onResend} />);
    await act(async () => { fireEvent.click(button("Resend only to those who didn't get it · 2")); });
    expect(onResend.mock.calls).toEqual([[['r4', 'r6']]]);
  });
  it('renders in English with no Hebrew but the Garmin reason', async () => {
    await watch('en');
    await act(async () => { fireEvent.click(modeTab(en.watchSend.mode_all)); });
    for (const s of ['Everyone', 'Pack 1 · 3:15', 'Send to everyone · 1', 'Sent to Garmin for 1 of 2', 'Needs attention', 'Gil Or · Pack 2', 'Resend only to those who didn\'t get it · 1']) expect(text()).toContain(s);
    expect(strip(text(), [reasonText('boom')])).not.toMatch(HEBREW);
    await act(async () => { fireEvent.click(modeTab(en.watchSend.mode_pack)); });
    expect(text()).toContain('Reps at 3:15 · 1 of 1 with a watch');
    expect(strip(text(), [reasonText('boom')])).not.toMatch(HEBREW);
    await act(async () => { fireEvent.click(modeTab(en.watchSend.mode_one)); });
    expect(strip(text() + attrs(), [reasonText('boom')])).not.toMatch(HEBREW);
  });
});

// ── AdminManage ─────────────────────────────────────────────────────────────────────

describe('AdminManage', () => {
  beforeEach(() => { api['/api/admin/needs-you'] = { join: 0, joinOldestDays: 0, reports: 3 }; api['/api/coach-space/switch'] = { on: false }; api['/api/admin/podium'] = { round: null, products: [], core: [], people: {}, orders: [] }; });
  it('renders the Hebrew copy as before, and the search finds a place by a synonym', async () => {
    const { AdminManage } = await import('@/components/admin/AdminManage');
    await mount('he', <AdminManage />);
    for (const s of ['ניהול', 'אזור המאמן', 'כבוי למאמנים · תצוגה מקדימה', 'אקדמיה', 'מתאמנים, מועמדים ולוח', 'דיווחים', '3 חדשים', 'גרסאות', 'חנות', 'אין הזמנה פתוחה',
      'חדר בקרה', 'בדיקות הרשמה', 'גם באפליקציה', 'תמונות', 'לרוץ ביחד', 'שיאי המועדון', 'הטבות', 'חיפוש', 'דיווח על תקלה']) expect(text()).toContain(s);
    expect(attrs()).toContain('חיפוש כלי, הגדרה או רץ');
    await act(async () => { fireEvent.change(document.querySelector('input')!, { target: { value: 'ג׳לים' } }); });
    expect(text()).toContain('הזמנת פודיום');
    expect(text()).toContain('לחפש "ג׳לים" באנשים');
  });
  it('renders in English with no Hebrew, the shared groups included, and searches in English', async () => {
    const { AdminManage } = await import('@/components/admin/AdminManage');
    await mount('en', <AdminManage />);
    for (const s of ['Management', 'Coach space', 'Off for coaches · preview', '3 new', 'Also in the app', 'Report a problem', 'Staff tools', 'Waiting for you, ']) expect(text()).toContain(s);
    expect(text() + attrs()).not.toMatch(HEBREW);
    await act(async () => { fireEvent.change(document.querySelector('input')!, { target: { value: 'gels' } }); });
    expect(text()).toContain('Podium order');
    expect(text()).toContain('Search "gels" in people');
    await act(async () => { fireEvent.change(document.querySelector('input')!, { target: { value: 'Clothing' } }); });
    expect(text()).toContain('Clothing and shoe sizes');
    expect(text()).not.toMatch(HEBREW);
  });
});

// ── StoryAdmin ──────────────────────────────────────────────────────────────────────

const HOME = {
  ready: true, paused: true,
  settings: [{ feature: 'birthday' as const, state: 'testers' as const, send_push: true, feed_post: false, generate_at: '08:00:00', display_days: 2, min_runs: 3 },
    { feature: 'weekly' as const, state: 'off' as const, send_push: false, feed_post: false, generate_at: '12:00:00', display_days: 1, min_runs: 0 }],
  testers: [{ athleteId: 't1', name: 'Dana Cohen', status: 'active', viewed: false }, { athleteId: 't2', name: 'Noa Levi', status: 'gone', viewed: false }],
  reach: { birthday: { off: 0, self: 1, testers: 2, all: 40 } },
};
const ROWS = [
  { athleteId: 'u1', name: 'Dana Cohen', period: 'p', bucket: 'b', status: 'ready', summary: DEFAULT_SUMMARY, publishAt: '' },
  { athleteId: 'u2', name: 'Gil Or', period: 'p', bucket: 'b', status: 'opted_out', summary: '', publishAt: '' },
];

async function stories(locale: Locale) {
  api['/api/athletes'] = { athletes: [] };
  const { StateCard, FeatureSettings, TestersCard, ReceiversList } = await import('@/components/stories/StoryAdmin');
  await mount(locale, <>
    <StateCard feature="birthday" home={HOME} onChanged={() => {}} />
    <FeatureSettings feature="birthday" home={HOME} onChanged={() => {}} />
    <FeatureSettings feature="weekly" home={HOME} onChanged={() => {}} />
    <TestersCard home={HOME} onChanged={() => {}} onWatch={() => {}} />
    <ReceiversList rows={ROWS} href={() => '/x'} onWatch={() => {}} />
  </>);
}

describe('StoryAdmin', () => {
  it('renders the Hebrew copy as before', async () => {
    await stories('he');
    for (const s of ['בדיקה · הכל מושהה', 'רק לבודקים', 'לשנות', 'לכולם', 'שעה', 'ביום ההולדת', 'כמה זמן מוצג', 'יום', 'יומיים', '3 ימים', 'שבוע',
      'רק למי שרץ לפחות', 'ריצות בשנה', 'התראה', 'כל מי שמקבל, מקבל התראה', 'פוסט ועיגול בפיד', 'כבוי: רק החוגג מקבל, אף אחד לא רואה',
      'שבת 12:00 עד ראשון 20:00', 'קבוע, אחרי הארוכה. רק מי שרץ השבוע מקבל.', 'עולה בשקט, בלי התראה', 'בודקים · משותף לכל הסיפורים',
      'עוד לא נצפה', 'לא פעיל', 'להסיר', 'מי מקבל', 'כמו כולם', 'בחירה לא לקבל']) expect(text()).toContain(s);
    for (const s of ['להוסיף בודק', 'להסיר את Dana Cohen', 'לצפות בסטורי של Dana Cohen', 'פחות', 'יותר']) expect(attrs()).toContain(s);
    await act(async () => { fireEvent.click(button('לשנות')); });
    for (const s of ['כבוי', 'שום דבר לא יוצא', 'רק אני', 'רק לך, לתצוגה. בלי התראות', 'רק לבודקים · 2 אנשים', 'כולם', 'כל מי שבמועדון · 40 אנשים']) expect(text()).toContain(s);
  });
  it('renders in English with no Hebrew', async () => {
    await stories('en');
    for (const s of ['Testing · everything paused', 'On the birthday', 'Two days', 'Saturday 12:00 to Sunday 20:00', 'Same as everyone', 'Chose not to get it']) expect(text()).toContain(s);
    expect(text() + attrs()).not.toMatch(HEBREW);
    await act(async () => { fireEvent.click(button('Change')); });
    expect(text()).toContain('Everyone in the club · 40 people');
    expect(text()).not.toMatch(HEBREW);
  });
});

