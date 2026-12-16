// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({
  board: undefined as unknown,
  boardError: undefined as unknown,
  parse: (() => ({ rows: [] })) as () => unknown,
  send: (async () => ({})) as (method: string, url: string, body: { action?: string }) => Promise<unknown>,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<object>()),
  useApi: () => ({ data: h.board, error: h.boardError, mutate: async () => {} }),
}));
vi.mock('@/lib/xlsx/read', () => ({ readWorkbook: () => ({}) }));
vi.mock('@/lib/academy/sheet-import', async (original) => ({ ...(await original<object>()), parseAcademyWorkbook: () => h.parse() }));
vi.mock('@/components/academy/completion/shared', async (original) => ({
  ...(await original<object>()),
  sendJson: (method: string, url: string, body: { action?: string }) => h.send(method, url, body),
}));

import { AcademyImportFlow, ImportEntry } from '@/components/academy/AcademyImportFlow';

type Locale = 'he' | 'en';
const noop = () => {};
const COACHES = [{ id: 'cy', name: 'Yair Gabbay' }, { id: 'cs', name: 'Sahar Azar' }];
const card = (cardId: string, name: string, stage: string, over: object = {}) => ({
  cardId, athleteId: null, name, email: `${cardId}@example.com`, hasPhone: true, coachIds: ['cy'], coachNames: ['Yair Gabbay'],
  requestedBand: 5, marked: true, linked: false, stage, stuck: false, invitedAt: null, hasResults: false, staffNote: null, mail: null, ...over,
});
const BOARD = {
  coaches: COACHES, bands: [],
  rows: [
    card('k1', 'Noa Barak', 'invited', { stuck: true }),
    card('k2', 'Yoav Cohen', 'not_invited'),
    card('k3', 'Raz Kedem', 'not_invited', { linked: true, coachIds: [], coachNames: [], requestedBand: null }),
    card('k4', 'Tal Oren', 'not_invited', { email: null }),
    card('k5', 'Dana Mor', 'invited'),
    card('k6', 'Uri Tal', 'confirmed'),
    card('k7', 'Liat Chen', 'in_app'),
    card('k8', 'Shai Gal', 'invited', { mail: { failed: true, kind: 'form', error: null } }),
  ],
};
const PARSED = {
  rows: ['A', 'B', 'C', 'D', 'E', 'F'].map((k, i) => ({ key: k, name: `Runner ${k}`, coachNick: i < 4 ? 'yair' : 'zz' })),
  merged: [{ kept: 'A', dropped: ['Z'], name: 'Runner A' }], withResults: 2, problems: [],
};
const PREVIEW = {
  ready: ['A'], coaches: COACHES, bands: [],
  needs: [
    { key: 'B', kind: 'no_email' },
    { key: 'C', kind: 'in_app', athleteId: 'x', athleteName: 'Runner Cee', member: false, why: 'same email' },
    { key: 'D', kind: 'club_member', athleteId: 'y', athleteName: 'Runner Dee', member: true },
    { key: 'E', kind: 'has_card' },
  ],
};

const mount = (locale: Locale, ui: ReactNode) =>
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const html = () => document.body.innerHTML;
const all = (selector: string) => Array.from(document.body.querySelectorAll<HTMLElement>(selector));
const choose = () => fireEvent.change(document.body.querySelector('input[type="file"]')!, { target: { files: [{ name: 'academy.xlsx', arrayBuffer: async () => new ArrayBuffer(1) }] } });

/** Every screen of the flow, in order, as the HTML it draws. */
async function walk(locale: Locale): Promise<Record<string, string>> {
  const out: Record<string, string> = {};

  h.board = undefined; h.boardError = new Error('x');
  mount(locale, <AcademyImportFlow onClose={noop} />);
  out.loadFailed = html();
  cleanup();

  h.boardError = undefined; h.board = { coaches: COACHES, bands: [], rows: [] };
  mount(locale, <ImportEntry onOpen={noop} />);
  out.entryEmpty = html();
  cleanup();

  mount(locale, <AcademyImportFlow onClose={noop} />);
  out.upload = html();
  h.parse = () => ({ ...PARSED, rows: [] });
  choose();
  await waitFor(() => expect(all('[role="alert"]')).toHaveLength(1));
  out.noTrainees = html();
  h.parse = () => { throw new Error('not a workbook'); };
  choose();
  await waitFor(() => expect(html()).toContain('Microsoft Excel'));
  out.unreadable = html();

  h.parse = () => PARSED;
  h.send = async (_m, _u, body) => { if (body.action === 'preview') return PREVIEW; throw new Error('down'); };
  choose();
  await waitFor(() => expect(all('select')).toHaveLength(2));
  out.preview = html();
  for (const b of all('button[aria-pressed]')) fireEvent.click(b);
  fireEvent.click(all('button.h-14').pop()!);
  await waitFor(() => expect(all('[role="alert"]')).toHaveLength(1));
  out.importFailed = html();
  cleanup();

  mount(locale, <AcademyImportFlow onClose={noop} />);
  h.send = async () => { throw new Error('down'); };
  choose();
  await waitFor(() => expect(all('[role="alert"]')).toHaveLength(1));
  out.previewFailed = html();
  cleanup();

  h.board = BOARD;
  mount(locale, <ImportEntry onOpen={noop} />);
  out.entry = html();
  cleanup();

  mount(locale, <AcademyImportFlow onClose={noop} />);
  out.board = html();
  const status = async (key: string) => { await waitFor(() => expect(all('[role="status"]')).toHaveLength(1)); out[key] = html(); };
  const remindAll = () => fireEvent.click(all('button').find((b) => b.className.includes('text-[13.5px]') && b.className.includes('disabled:opacity-50'))!);
  remindAll();
  await status('remindFailed');
  h.send = async (_m, _u, body) => (body.action === 'remind' ? { reminded: 3 } : {
    results: [{ ok: true, emailed: true }, { ok: true, emailed: false }, { ok: false }],
  });
  remindAll();
  await waitFor(() => expect(all('[role="status"]')[0].textContent).toContain('3'));
  out.reminded = html();
  for (const name of ['Yoav Cohen', 'Raz Kedem']) fireEvent.click(all('button').find((b) => b.textContent?.includes(name))!);
  fireEvent.click(all('button.h-14').pop()!);
  out.confirm = html();
  fireEvent.click(all('[role="dialog"] [role="dialog"] button')[0]);
  await waitFor(() => expect(all('[role="dialog"]')).toHaveLength(1));
  out.sent = html();
  h.send = async () => { throw new Error('down'); };
  const email = document.body.querySelector<HTMLInputElement>('input[type="email"]')!;
  fireEvent.change(email, { target: { value: 'tal@example.com' } });
  const before = all('[role="status"]')[0].textContent;
  fireEvent.click(email.nextElementSibling!);
  await waitFor(() => expect(all('[role="status"]')[0].textContent).not.toBe(before));
  out.emailNotSaved = html();
  return out;
}

describe('AcademyImportFlow copy', () => {
  afterEach(cleanup);

  it('reads in Hebrew exactly as it did before the strings moved', async () => {
    const out = await walk('he');
    expect(out.entry).toContain('<bdi dir="ltr">3</bdi> לא הוזמנו · <bdi dir="ltr">1</bdi> באפליקציה · <bdi dir="ltr">1</bdi> תקועים</small>');
    expect(out.unreadable).toContain('הקובץ לא נקרא. צריך קובץ ‎.xlsx‎ (ב־Google Sheets: קובץ ← הורדה ← Microsoft Excel).');
    expect(out.preview).toContain('ייבוא <bdi dir="ltr">4</bdi> — בלי לשלוח כלום');
    expect(out.preview).toContain('<bdi dir="ltr">6</bdi> מתאמנים בקובץ</h2>');
    expect(out.preview).toContain('>ל־<bdi dir="ltr">2</bdi> יש תוצאות מ״מדדים וקצבים״ — הן יחכו למאמן בבסיס הקצב.</p>');
    expect(out.preview).toContain('מצרפים לאקדמיה את החשבון הקיים (<bdi dir="auto">Runner Dee</bdi>), בלי הזמנה חדשה');
    expect(out.preview).toContain('<bdi dir="ltr">2</bdi> מתאמנים · לבחור מאמן, או להשאיר בלי');
    expect(out.board).toContain('של <span dir="auto">Yair</span> <bdi dir="ltr">(1)</bdi>');
    expect(out.confirm).toContain('לשלוח הזמנה ל־<bdi dir="ltr">2</bdi>?');
    expect(out.sent).toContain('2 הוזמנו · 1 לא (כבר באפליקציה או בלי מייל) · ל־1 המייל לא נשלח — מסומנים באדום למעלה');
  });

  it('reads in English with no Hebrew left on any screen', async () => {
    const out = await walk('en');
    for (const [screen, markup] of Object.entries(out)) expect(markup, screen).not.toMatch(/[א-ת]/);
    expect(out.entry).toContain('<bdi dir="ltr">3</bdi> not invited · <bdi dir="ltr">1</bdi> in the app · <bdi dir="ltr">1</bdi> stuck</small>');
    expect(out.board).toContain('<span dir="auto">Yair</span>\'s <bdi dir="ltr">(1)</bdi>');
    expect(out.sent).toContain("2 invited · 1 not invited (already in the app or without an email) · The email to 1 wasn't sent — marked in red above");
  });
});
