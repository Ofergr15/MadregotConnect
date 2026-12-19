// @vitest-environment happy-dom
/**
 * TP #7 (F-11) web screen — כלי צוות ← דיווחי כאב, over GET /api/coach/pain-triage. Pins:
 * nothing is fetched while `web_pain_triage` is off (a 404 reads as "not open"); the state
 * chips and their counts (over the whole list); the reports waiting on staff drawn first,
 * in the route's order; each row opens the existing detail (/coach/pain/<id>); the row
 * shows no note; a refused caller sees no names; the key is never persisted to the device.
 */
import { cleanup, fireEvent, render as rtlRender } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { neverPersisted } from '@/lib/swr-persist';
import {
  TRIAGE_CHIPS, areaKey, chipCount, detailHref, splitTriage, triageBadges, triageErrorKey, triageKey,
  type TriageItem, type TriagePayload,
} from '@/lib/feedback/pain-triage-view';

const h = vi.hoisted(() => ({
  byKey: {} as Record<string, { data?: unknown; error?: unknown; isLoading?: boolean }>,
  keys: [] as Array<string | null>,
  flag: true as boolean | null,
}));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => { h.keys.push(k); return (k && (h.byKey[k] ?? h.byKey['*'])) || {}; },
  apiHeaders: async () => ({ Authorization: 'Bearer t' }),
}));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => h.flag === true, useFeatureState: () => h.flag }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { default: PainTriagePage } = await import('@/app/(app)/dashboard/staff/pain-triage/page');
afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; h.flag = true; });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

const triage = (over: Partial<TriageItem['triage']> = {}): TriageItem['triage'] => ({
  state: 'seen', needsReply: false, escalated: false, severe: false, worsening: false, lastCheckin: null,
  lastStaffReplyAt: null, lastRunnerAt: null, lastActivityAt: '2026-12-15T08:00:00Z', ageDays: 3, ...over,
});
const item = (id: string, name: string, over: Partial<TriageItem> = {}, t: Partial<TriageItem['triage']> = {}): TriageItem => ({
  id, athleteId: `a-${id}`, area: 'knee', areaLabel: 'ברך', side: 'left', severity: 4, since: 'days', effect: 'altered',
  note: 'PRIVATE NOTE TEXT', activityId: null, status: 'open', resolvedBy: null, createdAt: '2026-12-15T08:00:00Z',
  editedAt: null, withdrawnAt: null, resolvedAt: null, seenAt: null, severe: false,
  athleteName: name, avatarUrl: null, triage: triage(t), ...over,
} as TriageItem);

const payload: TriagePayload = {
  items: [
    item('r1', 'Avi Test', { severity: 8, severe: true, effect: 'cannot_run' }, { state: 'new', needsReply: true, severe: true, escalated: true, ageDays: 0 }),
    item('r2', 'Bat Test', {}, { state: 'runner_waiting', needsReply: true, worsening: true }),
    item('r3', 'Chen Test', { area: 'achilles', side: null }, { state: 'answered' }),
  ],
  counts: { new: 1, runner_waiting: 1, seen: 0, answered: 1, withdrawn: 0, needsReply: 2 },
};

describe('pain-triage-view', () => {
  it('keys: all is the bare route, a chip is its state', () => {
    expect(triageKey('all')).toBe('/api/coach/pain-triage');
    expect(triageKey('needsReply')).toBe('/api/coach/pain-triage?state=needsReply');
    expect(TRIAGE_CHIPS[0]).toBe('all');
    expect(TRIAGE_CHIPS[1]).toBe('needsReply');
  });
  it('counts: all is the sum of the states, not counting needsReply twice', () => {
    expect(chipCount(payload.counts, 'all')).toBe(3);
    expect(chipCount(payload.counts, 'needsReply')).toBe(2);
    expect(chipCount(undefined, 'new')).toBe(0);
  });
  it('split keeps the route\'s order; badges most urgent first', () => {
    const s = splitTriage(payload.items);
    expect(s.waiting.map((i) => i.id)).toEqual(['r1', 'r2']);
    expect(s.rest.map((i) => i.id)).toEqual(['r3']);
    expect(triageBadges(payload.items[0].triage)).toEqual(['escalated', 'severe']);
  });
  it('area keys, the detail link and the statuses', () => {
    expect(areaKey('knee')).toBe('knee');
    expect(areaKey('elbow')).toBeNull();
    expect(detailHref('a/b')).toBe('/coach/pain/a%2Fb');
    expect([404, 403, 401, 500].map(triageErrorKey)).toEqual(['off', 'staffOnly', 'staffOnly', 'failed']);
  });
  it('the triage key is never persisted to the device', () => {
    expect(neverPersisted(triageKey('all'))).toBe(true);
    expect(neverPersisted(triageKey('new'))).toBe(true);
  });
});

describe('the page', () => {
  it('flag off: fetches nothing and shows no names', () => {
    h.flag = false;
    h.byKey['*'] = { data: payload };
    const { container } = render(<PainTriagePage />);
    expect(h.keys.every((k) => k === null)).toBe(true);
    expect(container.textContent).toContain('המסך הזה עוד לא פתוח');
    expect(container.textContent).not.toContain('Avi Test');
  });

  it('a 404 reads as not open; a 403 is the staff-only notice, without names', () => {
    h.byKey['*'] = { error: Object.assign(new Error('404'), { status: 404 }) };
    expect(render(<PainTriagePage />).container.textContent).toContain('המסך הזה עוד לא פתוח');
    cleanup();
    h.byKey['*'] = { error: Object.assign(new Error('403'), { status: 403 }) };
    const { container } = render(<PainTriagePage />);
    expect(container.textContent).toContain('לצוות המועדון בלבד');
    expect(container.querySelector('li[data-report]')).toBeNull();
  });

  it('waiting on staff first, each row to the existing detail, no note on the list', () => {
    h.byKey['*'] = { data: payload };
    const { container } = render(<PainTriagePage />);
    expect(container.querySelector('[dir="rtl"]')).toBeTruthy();
    const rows = [...container.querySelectorAll('li[data-report]')];
    expect(rows.map((r) => r.getAttribute('data-report'))).toEqual(['r1', 'r2', 'r3']);
    expect(rows[0].querySelector('a')!.getAttribute('href')).toBe('/coach/pain/r1');
    expect(rows[0].textContent).toContain('חדש');
    expect(rows[0].textContent).toContain('אין אפשרות לרוץ');
    expect([...rows[0].querySelectorAll('[data-badge]')].map((b) => b.getAttribute('data-badge'))).toEqual(['escalated', 'severe']);
    expect(rows[1].textContent).toContain('מחמיר');
    expect(rows[2].textContent).toContain('אכילס');
    expect(container.textContent).toContain('2 דיווחים מחכים לצוות');
    expect(container.textContent).not.toContain('PRIVATE NOTE TEXT');
  });

  it('chips carry the counts and filter through the route', () => {
    h.byKey['*'] = { data: payload };
    const { container } = render(<PainTriagePage />);
    const chips = [...container.querySelectorAll('[data-chip]')];
    expect(chips.map((c) => c.getAttribute('data-chip'))).toEqual([...TRIAGE_CHIPS]);
    expect(chips[0].textContent).toContain('3');
    fireEvent.click(container.querySelector('[data-chip="needsReply"]')!);
    expect(h.keys).toContain('/api/coach/pain-triage?state=needsReply');
  });

  it('English', () => {
    h.byKey['*'] = { data: payload };
    const { container } = render(<PainTriagePage />, 'en');
    expect(container.textContent).toContain('2 reports waiting on staff');
    expect(container.textContent).toContain('Waiting on staff');
  });
});
