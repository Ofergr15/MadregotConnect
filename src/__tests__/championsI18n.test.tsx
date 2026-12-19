// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url ? api.data[url] : undefined, mutate: async () => undefined }),
}));
// The real one loads its drawer on demand; only the copy inside it matters here.
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: React.ReactNode; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));

import { Champions } from '@/components/records/Champions';

const ranked = (rank: number, over: object = {}) => ({
  id: `r${rank}`, athleteId: `a${rank}`, name: `Runner ${rank}`, avatarUrl: null, gender: 'male', pack: 2,
  distance: 'half', seconds: 4500 + rank, raceName: 'Tel Aviv', raceDate: '2026-11-20', rank, isNew: rank === 4, ...over,
});
const suggestion = (n: number, over: object = {}) => ({
  activityId: `w${n}`, athleteId: `s${n}`, name: `Waiting ${n}`, avatarUrl: null, gender: 'female', location: null,
  distance: 'half', watchSeconds: 5000 + n, raceName: null, raceDate: '2026-11-20', ...over,
});

function screen(locale: 'he' | 'en', over: object = {}) {
  api.data = {
    '/api/club/champions': { ready: true, canManage: true, pending: 2, boards: { 'half:men:all': { top: [1, 2, 3, 4].map((n) => ranked(n)), me: null } }, ...over },
    '/api/admin/champions': { ready: false, results: [ranked(1)], suggestions: Array.from({ length: 11 }, (_, i) => suggestion(i + 1)) },
    '/api/athletes': { athletes: [] },
  };
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <Champions />
    </NextIntlClientProvider>,
  );
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!;
const html = () => document.body.innerHTML;

describe('Champions copy', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reads the board in Hebrew exactly as before the strings moved', () => {
    screen('he');
    for (const s of ['🏆 אלופי המדרגות', 'aria-label="2 מחכים לאישור"', '>דבוקה 2<', '>חדש<', '>חצי<', '>5 ק״מ<', '>גברים<', '>כל הזמנים<']) expect(html()).toContain(s);
  });

  it('reads the management sheet in Hebrew exactly as before', () => {
    screen('he');
    fireEvent.click(button('ניהול'));
    for (const s of [
      'אלופי המדרגות · ניהול', '>חצי מרתון<', '10 נכנסים לטבלה', 'לאשר את כל 10 · חצי', 'מחוץ לטופ 10 — לא ייכנסו',
      'לריצה ‹', 'מרוץ · 20.11', 'aria-label="לאשר · Waiting 1"', 'placeholder="זמן רשמי 1:15:22"', '✏️ עריכה',
    ]) expect(html()).toContain(s);
    const time = document.querySelector<HTMLInputElement>('input[aria-label="זמן רשמי · Waiting 1"]')!;
    fireEvent.change(time, { target: { value: '1:23:00' } });
    fireEvent.blur(time);
    expect(html()).toContain('בשעון <bdi dir="ltr">1:23:21</bdi>');
  });

  it.each([
    ['he', { place: 4, posted: true }, 'נכנס למקום 4 · עלה לפיד'],
    ['he', { place: 4 }, 'נכנס למקום 4'],
    ['he', {}, 'נשמר'],
    ['en', { place: 4, posted: true }, 'Entered at place 4 · Posted to the feed'],
  ] as const)('reports one approval (%s, %o)', async (locale, body, text) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));
    screen(locale);
    fireEvent.click(button(locale === 'he' ? 'ניהול' : 'Manage'));
    await act(async () => { fireEvent.click(button('✓')); });
    await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe(text));
  });

  it('has no Hebrew left in English: board, sheet, edit row, empty and pre-migration', () => {
    screen('en');
    fireEvent.click(button('Manage'));
    fireEvent.click(button('✏️ Edit'));
    expect(html()).toContain('Approve all 10 · Half');
    expect(html()).toContain('Remove the result');
    expect(html()).not.toMatch(/[א-ת]/);
    cleanup();
    screen('en', { boards: {} });
    expect(html()).toContain('No official results here yet');
    cleanup();
    screen('en', { ready: false });
    expect(html()).toContain('Waiting for migration 163');
    expect(html()).not.toMatch(/[א-ת]/);
  });
});
