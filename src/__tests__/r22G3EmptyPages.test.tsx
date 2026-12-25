// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/**
 * R22 G3 — pages that "loaded EMPTY" (tickets 160, 159, 142, 141, 140, 129, 128, 123).
 *
 * One cause behind the live ones: the blank probe calls a page broken when <main> has
 * nothing in it, and some screens put nothing there on purpose or by accident:
 *  - a screen drawn on <body> (the release rehearsal's iframe) left <main> empty;
 *  - a role gate answered `null` (the control room for a coach);
 *  - a failed read was drawn as nothing, or as an empty list (the day-session list,
 *    the academy trainee home).
 * And the probe measured phones in the background or offline, which is the phone.
 * Pinned here: the probe's reading, and that each of those screens now says something.
 */

const answers: Record<string, { data?: unknown; error?: unknown }> = {};
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => ({
    ...(key ? answers[key] ?? {} : {}),
    isLoading: false,
    mutate: async () => undefined,
  }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/components/admin/ControlRoomScreen', () => ({ ControlRoomScreen: () => <p>control room</p> }));

import { probeMayReport, screenState } from '@/components/ClientEventReporter';
import ControlRoomPage from '@/app/(app)/dashboard/control-room/page';
import { SessionList } from '@/components/day-session/SessionList';

const wrap = (node: React.ReactNode) =>
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>).container;

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  for (const k of Object.keys(answers)) delete answers[k];
});

describe('R22 G3: the blank probe reads the page, not only <main>', () => {
  const page = (body: string) => {
    document.body.innerHTML = body;
    return screenState(document);
  };

  it('an empty <main> is empty, and one on its spinner is loading', () => {
    expect(page('<div><main></main></div>')).toBe('empty');
    expect(page('<div><main><span role="status"></span></main></div>')).toBe('loading');
    expect(page('<div><main><h1>פיד</h1></main></div>')).toBe(false);
  });

  it('a screen drawn on <body> (data-screen, #128) is the page', () => {
    expect(page('<div><main></main></div><div data-screen="release-rehearsal"><p><bdi>1/7</bdi></p></div>')).toBe(false);
  });

  it('every full-screen dialog is read, not only the first (#123)', () => {
    expect(page('<div><main></main></div><div role="dialog" aria-modal="true"></div><div role="dialog" aria-modal="true">אימון היום</div>')).toBe(false);
    expect(page('<div><main></main></div><div role="dialog" aria-modal="true"></div>')).toBe('empty');
  });

  it('a phone in the background or offline is not measured', () => {
    const doc = (v: DocumentVisibilityState) => ({ visibilityState: v }) as Document;
    expect(probeMayReport(doc('visible'), { onLine: true })).toBe(true);
    expect(probeMayReport(doc('hidden'), { onLine: true })).toBe(false);
    expect(probeMayReport(doc('visible'), { onLine: false })).toBe(false);
  });
});

describe('R22 G3: the screens behind the tickets never draw nothing', () => {
  it('control room: a coach (staff, not admin) is told it is the admins\' screen, not shown an empty page (#159)', () => {
    answers['/api/auth/me'] = { data: { role: 'coach', roles: ['coach', 'runner'] } };
    const c = wrap(<ControlRoomPage />);
    expect(c.textContent).toContain(he.staffOnly.adminTitle);
    expect(c.textContent).not.toContain('control room');
  });

  it('control room: a failed /api/auth/me is an error with a retry (#159)', () => {
    answers['/api/auth/me'] = { error: new Error('500') };
    const c = wrap(<ControlRoomPage />);
    expect(c.querySelector('[role="alert"]')).not.toBeNull();
    expect(c.textContent).toContain(he.loadError.retry);
  });

  it('control room: an admin still gets the control room', () => {
    answers['/api/auth/me'] = { data: { role: 'admin' } };
    expect(wrap(<ControlRoomPage />).textContent).toContain('control room');
  });

  const list = () => wrap(<SessionList today="2026-12-21" tomorrow="2026-12-22" dateLabel={(d) => d} onEdit={() => undefined} onNew={() => undefined} />);

  it('day-session list: a failed read says so with a retry, not "no sessions" (#123)', () => {
    answers['/api/day-session?list=1'] = { error: new Error('500') };
    const c = list();
    expect(c.textContent).toContain(he.loadError.retry);
    expect(c.textContent).not.toContain(he.daySession.listEmpty);
  });

  it('day-session list: a real empty answer keeps its empty message', () => {
    answers['/api/day-session?list=1'] = { data: { setup: true, sessions: [], watches: {} } };
    const c = list();
    expect(c.textContent).toContain(he.daySession.listEmpty);
    expect(c.textContent).not.toContain(he.loadError.retry);
  });

  it('day-session list: a count that was not read is not "not sent to watches"', () => {
    const s = (date: string) => ({ id: date, date, title: 'x', steps: [], nutrition: [], publishedAt: null });
    answers['/api/day-session?list=1'] = { data: { setup: true, sessions: [s('2026-12-21')], watches: {} } };
    expect(list().textContent).toContain(he.daySession.chipWatchesUnread);
    answers['/api/day-session?list=1'] = { data: { setup: true, sessions: [s('2026-12-21')], watches: { '2026-12-21': 0 } } };
    expect(list().textContent).toContain(he.daySession.chipNoWatches);
  });
});
