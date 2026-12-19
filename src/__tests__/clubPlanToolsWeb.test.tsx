// @vitest-environment happy-dom
/**
 * TP #8 (F-12) web — the club plan builder's "copy last week" and "from library", over the
 * preview-only routes /api/coach/club-week/{copy,insert}. Pins: nothing is drawn (or read)
 * while `club_plan_tools` is off; the copy sheet warns before replacing when `targetExists`;
 * the week handed back to the builder is the route's (the builder saves it through /api/plans,
 * the tools never write); the insert body (academy thresholds, add / replace only when the
 * day is taken); and the pure helpers.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';
import {
  academyEntries, asGrouped, clubEntries, copyKey, dayHasWorkouts, insertBody, parsePace, thresholdsBody, toolErrorKey,
} from '@/lib/coach/club-week-view';

const h = vi.hoisted(() => ({
  byKey: {} as Record<string, { data?: unknown; error?: unknown }>,
  keys: [] as Array<string | null>,
  flag: true,
}));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => { h.keys.push(k); return (k && h.byKey[k]) || {}; },
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => h.flag, useFeatureState: () => h.flag }));
// The sheet renders inline here (the real one is a lazy vaul drawer).
vi.mock('@/components/ui', async () => {
  const React = await import('react');
  return {
    Button: ({ children, variant: _v, size: _s, ...p }: { children: React.ReactNode; variant?: string; size?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) =>
      React.createElement('button', { type: 'button', ...p }, children),
    SegmentedControl: ({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }> }) =>
      React.createElement('div', null, options.map((o) => React.createElement('button', { key: o.value, type: 'button', 'data-seg': o.value, 'aria-pressed': value === o.value, onClick: () => onChange(o.value) }, o.label))),
    Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
      open ? React.createElement('section', { 'data-sheet': title }, children) : null,
  };
});

const { ClubPlanTools } = await import('@/app/(app)/dashboard/plan/new/ClubPlanTools');
afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; h.flag = true; vi.unstubAllGlobals(); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}>{el}</NextIntlClientProvider>);

const w = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, steps: [] } as unknown as ParsedWorkout);
const grouped: GroupedWeeklyPlans = { group1: { workouts: [w(0, 'Long')] }, group2: { workouts: [w(0, 'Long')] }, group3: { workouts: [] } };
const WEEK = '2026-12-20';

describe('club-week-view', () => {
  it('asGrouped: grouped kept (missing pack empty), flat split, junk null', () => {
    expect(asGrouped({ group1: { workouts: [w(1, 'A')] } })).toEqual({ group1: { workouts: [w(1, 'A')] }, group2: { workouts: [] }, group3: { workouts: [] } });
    const flat = asGrouped({ workouts: [w(2, 'B')] });
    expect(flat && Object.keys(flat)).toEqual(['group1', 'group2', 'group3']);
    expect(asGrouped(null)).toBeNull();
    expect(asGrouped({ foo: 1 })).toBeNull();
  });
  it('dayHasWorkouts looks at every pack', () => {
    expect(dayHasWorkouts(grouped, 0)).toBe(true);
    expect(dayHasWorkouts(grouped, 3)).toBe(false);
    expect(dayHasWorkouts(null, 0)).toBe(false);
  });
  it('paces: m:ss inside 2:00–15:00 only; an empty field is left out, a bad one refuses', () => {
    expect([parsePace('4:30'), parsePace(' 5:05 '), parsePace('1:59'), parsePace('15:01'), parsePace('430'), parsePace('4:7')]).toEqual([270, 305, null, null, null, null]);
    expect(thresholdsBody({ 1: '4:30', 2: '', 3: '5:10' })).toEqual({ ok: true, thresholds: { 1: 270, 3: 310 } });
    expect(thresholdsBody({ 2: 'fast' })).toEqual({ ok: false, pack: 2 });
  });
  it('the insert body: thresholds only for the academy book', () => {
    expect(insertBody({ grouped, dayOfWeek: 3, source: 'club', entryId: 'e1', mode: 'add' })).toEqual({ parsed: grouped, dayOfWeek: 3, source: 'club', entryId: 'e1', mode: 'add' });
    expect(insertBody({ grouped: null, dayOfWeek: 3, source: 'academy', entryId: 'e1', thresholds: { 1: 270 }, mode: 'replace' }))
      .toEqual({ parsed: {}, dayOfWeek: 3, source: 'academy', entryId: 'e1', thresholds: { 1: 270 }, mode: 'replace' });
  });
  it('entries from both libraries; refusals in words', () => {
    expect(clubEntries({ items: [{ id: 'c1', name: 'Tempo 8', distanceKm: 8, group: 2 }, { name: 'no id' }] })).toEqual([{ id: 'c1', name: 'Tempo 8', sub: '8', pack: 2 }]);
    expect(academyEntries({ entries: [{ id: 'a1', name: 'Hills', kind: 'hills' }] })).toEqual([{ id: 'a1', name: 'Hills', sub: 'hills', pack: null }]);
    expect(clubEntries(null)).toEqual([]);
    expect(copyKey(WEEK)).toBe('/api/coach/club-week/copy?toWeek=2026-12-20');
    expect([
      toolErrorKey(409, 'no-source-week'), toolErrorKey(404, 'library-off'), toolErrorKey(404, 'not-found'), toolErrorKey(404, 'Not found'),
      toolErrorKey(422, 'no-threshold'), toolErrorKey(403), toolErrorKey(400), toolErrorKey(500),
    ]).toEqual(['noSourceWeek', 'libraryOff', 'notFound', 'off', 'noThreshold', 'staffOnly', 'invalid', 'failed']);
  });
});

describe('the tools', () => {
  it('flag off: nothing drawn, nothing read', () => {
    h.flag = false;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<ClubPlanTools weekStartDate={WEEK} grouped={grouped} hasPlan onApply={() => undefined} />);
    expect(container.innerHTML).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.keys.every((k) => k === null)).toBe(true);
  });

  it('no plan yet: copy only, no library button', () => {
    const { queryByText, getByText } = render(<ClubPlanTools weekStartDate={WEEK} grouped={null} hasPlan={false} onApply={() => undefined} />);
    expect(getByText('להעתיק את השבוע הקודם')).toBeTruthy();
    expect(queryByText('מהספרייה')).toBeNull();
  });

  it('copy: targetExists warns before replacing; the route\'s week goes to the builder, which saves it', async () => {
    const copied = { group1: { workouts: [w(2, 'Copied')] }, group2: { workouts: [] }, group3: { workouts: [] } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      fromWeek: '2026-12-13', toWeek: WEEK, parsed: copied, workouts: 1, sourceStatus: 'pushed', targetExists: true, targetPlanId: 'p1',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const onApply = vi.fn();
    const { getByText, findByTestId } = render(<ClubPlanTools weekStartDate={WEEK} grouped={grouped} hasPlan onApply={onApply} />);
    fireEvent.click(getByText('להעתיק את השבוע הקודם'));
    expect(await findByTestId('copy-replace-warning')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit | undefined];
    expect(url).toBe(copyKey(WEEK));
    expect(init?.method ?? 'GET').toBe('GET');
    fireEvent.click(getByText('להחליף את התוכנית של השבוע'));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(copied));
    expect(fetchMock).toHaveBeenCalledTimes(1);   // the tools wrote nothing; saving is the builder's
  });

  it('copy with no plan on this week: no warning, "load as a draft"; no source week is said', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      fromWeek: '2026-12-13', toWeek: WEEK, parsed: { workouts: [w(1, 'Easy')] }, workouts: 1, sourceStatus: 'draft', targetExists: false, targetPlanId: null,
    }), { status: 200 })));
    const a = render(<ClubPlanTools weekStartDate={WEEK} grouped={null} hasPlan={false} onApply={() => undefined} />);
    fireEvent.click(a.getByText('להעתיק את השבוע הקודם'));
    expect(await a.findByText('לטעון כטיוטה')).toBeTruthy();
    expect(a.queryByTestId('copy-replace-warning')).toBeNull();
    cleanup();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no-source-week' }), { status: 409 })));
    const b = render(<ClubPlanTools weekStartDate={WEEK} grouped={null} hasPlan={false} onApply={() => undefined} />);
    fireEvent.click(b.getByText('להעתיק את השבוע הקודם'));
    expect(await b.findByText('לשבוע הקודם אין תוכנית מועדון להעתיק.')).toBeTruthy();
  });

  it('library: picks an entry and a taken day, asks add / replace, previews, then hands the week back', async () => {
    h.byKey['/api/workouts/library?limit=100'] = { data: { available: true, items: [{ id: 'c1', name: 'Tempo 8', distanceKm: 8, group: null }] } };
    const after = { group1: { workouts: [w(0, 'Long'), w(0, 'Tempo 8')] }, group2: { workouts: [w(0, 'Long'), w(0, 'Tempo 8')] }, group3: { workouts: [w(0, 'Tempo 8')] } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ parsed: after, inserted: [1, 2, 3], skipped: [], name: 'Tempo 8' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const onApply = vi.fn();
    const { getByText, container, findByTestId, getByTestId } = render(<ClubPlanTools weekStartDate={WEEK} grouped={grouped} hasPlan onApply={onApply} />);
    fireEvent.click(getByText('מהספרייה'));
    fireEvent.click(container.querySelector('[data-entry="c1"]')!);
    fireEvent.click(container.querySelector('[data-day="0"]')!);
    expect(getByTestId('mode-choice')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-seg="replace"]')!);
    fireEvent.click(getByText('תצוגה מקדימה'));
    expect(await findByTestId('insert-preview')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/coach/club-week/insert');
    expect(JSON.parse(String(init.body))).toEqual({ parsed: grouped, dayOfWeek: 0, source: 'club', entryId: 'c1', mode: 'replace' });
    expect(getByText('האימונים שכבר ביום הזה יוסרו.')).toBeTruthy();
    fireEvent.click(getByText('להוסיף לתוכנית'));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(after));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('library, academy book: no threshold is refused before any request; a free day sends "add"', async () => {
    h.byKey['/api/academy/library'] = { data: { entries: [{ id: 'a1', name: 'Hills', kind: 'hills' }] } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ parsed: grouped, inserted: [1], skipped: [{ pack: 2, reason: 'no-threshold' }], name: 'Hills' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { getByText, container, findByTestId, queryByTestId } = render(<ClubPlanTools weekStartDate={WEEK} grouped={grouped} hasPlan onApply={() => undefined} />);
    fireEvent.click(getByText('מהספרייה'));
    fireEvent.click(container.querySelector('[data-seg="academy"]')!);
    fireEvent.click(container.querySelector('[data-entry="a1"]')!);
    fireEvent.click(container.querySelector('[data-day="3"]')!);
    expect(queryByTestId('mode-choice')).toBeNull();
    fireEvent.click(getByText('תצוגה מקדימה'));
    expect(getByText('צריך קצב סף לפחות לדבוקה אחת.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(container.querySelector('[data-pace="1"]')!, { target: { value: '4:30' } });
    fireEvent.click(getByText('תצוגה מקדימה'));
    expect(await findByTestId('insert-skipped')).toBeTruthy();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ source: 'academy', entryId: 'a1', dayOfWeek: 3, thresholds: { 1: 270 }, mode: 'add' });
  });
});
