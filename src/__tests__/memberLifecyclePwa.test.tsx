// @vitest-environment happy-dom
/**
 * Member lifecycle slice 1, the PWA (LIFECYCLE-SPEC §7, docs/native-contracts/member-lifecycle.md):
 *   - lib/lifecycle/ui.ts: who is offered which action (left = admin only), when the section hides;
 *   - the "סטטוס חברות" section: hidden on 404 (flag off) / 503 (migration_pending), tenure, history
 *     newest first, reason picker → in-app confirm → POST, the reconnect line;
 *   - the funnel SLA / source chips: a word with every colour;
 *   - the copy: he.json reason labels are the server's REASON_LABELS_HE, both locales cover every code.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { LIFECYCLE_ACTIONS, REASON_CODES, REASON_LABELS_HE } from '@/lib/lifecycle/reasons';
import {
  actionsFor, dayLabel, errorKeyOf, hidesSection, isAdminCaller, newestFirst, reasonsFor, sourceKeys, standOf,
  type LifecycleAnswer, type LifecycleEvent, type LifecycleState,
} from '@/lib/lifecycle/ui';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, keys: [] as Array<string | null> }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => { h.keys.push(k); return { mutate: async () => undefined, ...((k && h.byKey[k]) || {}) }; },
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

const { MembershipStatusSection } = await import('@/components/lifecycle/MembershipStatusSection');
const { SlaChip, SourceChip } = await import('@/components/admin/OnboardingFunnel');

afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; vi.unstubAllGlobals(); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = `/api/admin/members/${ID}/lifecycle`;
const ACTIVE: LifecycleState = { status: 'active', availability: 'active', availabilityReason: null, removedAt: null, leftReason: null };
const ev = (id: string, kind: LifecycleEvent['kind'], effectiveOn: string, over: Partial<LifecycleEvent> = {}): LifecycleEvent =>
  ({ id, kind, reason: null, note: null, effectiveOn, actorName: 'מאמן א', backfilled: false, createdAt: `${effectiveOn}T08:00:00Z`, ...over });
const answer = (over: Partial<LifecycleAnswer> = {}): LifecycleAnswer => ({
  tenure: { since: '2026-01-06', months: 11, basis: 'approved_at', endedAt: null },
  state: ACTIVE,
  events: [ev('e1', 'paused', '2026-05-01', { reason: 'time' }), ev('e2', 'returned', '2026-06-10', { note: 'חזרה מלאה' })],
  historyAvailable: true,
  ...over,
});
const httpError = (status: number) => Object.assign(new Error('x'), { status });

describe('lib/lifecycle/ui', () => {
  it('stand: removed wins, then paused / injured, else active', () => {
    expect(standOf(ACTIVE)).toBe('active');
    expect(standOf({ ...ACTIVE, availability: 'injured' })).toBe('injured');
    expect(standOf({ ...ACTIVE, status: 'removed', availability: 'paused' })).toBe('left');
  });
  it('left and returned-from-left are admin only; pause / injury / return-from-pause any staff', () => {
    expect(actionsFor(ACTIVE, false)).toEqual(['paused', 'injured']);
    expect(actionsFor(ACTIVE, true)).toEqual(['paused', 'injured', 'left']);
    expect(actionsFor({ ...ACTIVE, availability: 'paused' }, false)).toEqual(['returned', 'injured']);
    expect(actionsFor({ ...ACTIVE, availability: 'injured' }, true)).toEqual(['returned', 'paused', 'left']);
    expect(actionsFor({ ...ACTIVE, status: 'removed' }, false)).toEqual([]);
    expect(actionsFor({ ...ACTIVE, status: 'removed' }, true)).toEqual(['returned']);
  });
  it('admin = super user or the admin role (primary or held)', () => {
    expect(isAdminCaller(undefined)).toBe(false);
    expect(isAdminCaller({ role: 'coach', roles: ['coach'] })).toBe(false);
    expect(isAdminCaller({ role: 'coach', roles: ['coach', 'admin'] })).toBe(true);
    expect(isAdminCaller({ role: 'runner', isSuper: true })).toBe(true);
  });
  it('the section hides on 404 (flag off), 503 (migration pending) and 401/403; not on a 500', () => {
    for (const s of [404, 503, 401, 403]) expect(hidesSection(s)).toBe(true);
    expect(hidesSection(500)).toBe(false);
    expect(hidesSection(undefined)).toBe(false);
  });
  it('error codes map to a known key, anything else to failed', () => {
    expect(errorKeyOf('admin_required')).toBe('admin_required');
    expect(errorKeyOf('migration_pending')).toBe('migration_pending');
    expect(errorKeyOf('weird')).toBe('failed');
    expect(errorKeyOf(undefined)).toBe('failed');
  });
  it('history newest first; dates read in Israel time', () => {
    expect(newestFirst([ev('a', 'paused', '2026-01-01'), ev('b', 'left', '2026-03-01'), ev('c', 'returned', '2026-02-01')]).map((e) => e.id)).toEqual(['b', 'c', 'a']);
    expect(dayLabel('2026-01-06')).toBe('6.1.2026');
    expect(dayLabel('2026-03-31T22:30:00Z', false)).toBe('1.4');
  });
  it('reasons: injury first for an injury; left offers every code; sources only known values', () => {
    expect(reasonsFor('injured')[0]).toBe('injury');
    expect(reasonsFor('left')).toEqual(REASON_CODES);
    for (const a of LIFECYCLE_ACTIONS) for (const r of reasonsFor(a)) expect(REASON_CODES).toContain(r);
    expect(sourceKeys('strava-login', 'app_ios')).toEqual({ channel: 'app_ios', source: 'strava-login' });
    expect(sourceKeys('club-backfill', 'fax')).toEqual({ channel: null, source: null });
  });
});

describe('copy', () => {
  it('he.json reason labels are the server\'s gender-neutral REASON_LABELS_HE', () => {
    expect(he.lifecycle.reason).toEqual(REASON_LABELS_HE);
  });
  it('both locales label every reason code and every action', () => {
    for (const m of [he, en]) {
      for (const r of REASON_CODES) expect((m.lifecycle.reason as Record<string, string>)[r]).toBeTruthy();
      for (const a of LIFECYCLE_ACTIONS) expect((m.lifecycle.act as Record<string, string>)[a]).toBeTruthy();
    }
  });
});

describe('סטטוס חברות section', () => {
  it.each([[404], [503]])('GET %s: renders nothing', (status) => {
    h.byKey[KEY] = { error: httpError(status) };
    const { container } = render(<MembershipStatusSection athleteId={ID} name="נועה" />);
    expect(container.innerHTML).toBe('');
  });

  it('tenure, stand and history newest first', () => {
    h.byKey[KEY] = { data: answer() };
    h.byKey['/api/auth/me'] = { data: { role: 'coach', roles: ['coach'] } };
    const { getByTestId } = render(<MembershipStatusSection athleteId={ID} name="נועה" />);
    expect(getByTestId('lifecycle-tenure').textContent).toBe('איתנו 11 חודשים');
    expect(getByTestId('lifecycle-stand').textContent).toContain('חברות פעילה');
    const items = getByTestId('lifecycle-history').querySelectorAll('li');
    expect(items[0].textContent).toContain('חזרה');
    expect(items[0].textContent).toContain('חזרה מלאה');
    expect(items[1].textContent).toContain('הפסקה · חוסר זמן');
  });

  it('a coach is offered pause / injury, never "left"', () => {
    h.byKey[KEY] = { data: answer() };
    h.byKey['/api/auth/me'] = { data: { role: 'coach', roles: ['coach'] } };
    const { queryByText, getByText } = render(<MembershipStatusSection athleteId={ID} name="נועה" />);
    expect(getByText('סימון הפסקה')).toBeTruthy();
    expect(getByText('סימון פציעה')).toBeTruthy();
    expect(queryByText('סימון עזיבה')).toBeNull();
  });

  it('admin marks "left" with a reason and a note; nothing is sent before the confirm', async () => {
    h.byKey[KEY] = { data: answer() };
    h.byKey['/api/auth/me'] = { data: { role: 'admin', roles: ['admin'] } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, state: { ...ACTIVE, status: 'removed' }, event: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const onChanged = vi.fn();
    const { getByText, getByRole, getByPlaceholderText } = render(<MembershipStatusSection athleteId={ID} name="נועה" onChanged={onChanged} />);
    fireEvent.click(getByText('סימון עזיבה'));
    fireEvent.click(getByRole('radio', { name: 'מעבר דירה' }));
    fireEvent.change(getByPlaceholderText('כמה מילים לצוות…'), { target: { value: 'עברו לחיפה' } });
    fireEvent.click(getByText('המשך'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getByRole('alertdialog').textContent).toContain('לסמן עזיבה של נועה?');
    fireEvent.click(getByText('כן, לסמן'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(KEY);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ action: 'left', reason: 'moved', note: 'עברו לחיפה' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('back from leaving: the reconnect line', async () => {
    h.byKey[KEY] = { data: answer({ state: { ...ACTIVE, status: 'removed', removedAt: '2026-11-01T10:00:00Z', leftReason: 'moved' }, tenure: { since: '2026-01-06', months: 9, basis: 'approved_at', endedAt: '2026-11-01' } }) };
    h.byKey['/api/auth/me'] = { data: { isSuper: true } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, state: ACTIVE, event: null, needsWatchReconnect: true }), { status: 200 })));
    const { getByText, getByTestId, queryByRole } = render(<MembershipStatusSection athleteId={ID} name="נועה" />);
    expect(getByTestId('lifecycle-tenure').textContent).toBe('היו איתנו 9 חודשים');
    expect(getByTestId('lifecycle-stand').textContent).toContain('עזיבה · מעבר דירה');
    fireEvent.click(getByText('סימון חזרה'));
    expect(queryByRole('radiogroup')).toBeNull(); // no reason for a return
    fireEvent.click(getByText('המשך'));
    expect(getByText('להחזיר את נועה למועדון? יהיה צריך לחבר מחדש את השעון.')).toBeTruthy();
    fireEvent.click(getByText('כן, לסמן'));
    await waitFor(() => expect(getByTestId('lifecycle-reconnect')).toBeTruthy());
  });

  it('a refused POST shows the server\'s reason in words', async () => {
    h.byKey[KEY] = { data: answer() };
    h.byKey['/api/auth/me'] = { data: { role: 'coach' } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'self', code: 'self' }), { status: 403 })));
    const { getByText, getByTestId } = render(<MembershipStatusSection athleteId={ID} name="נועה" />);
    fireEvent.click(getByText('סימון הפסקה'));
    fireEvent.click(getByText('המשך'));
    fireEvent.click(getByText('כן, לסמן'));
    await waitFor(() => expect(getByTestId('lifecycle-error').textContent).toBe('אי אפשר לסמן את עצמך.'));
  });
});

describe('funnel chips', () => {
  it.each([['ok', 'בזמן'], ['warn', 'עיכוב'], ['late', 'באיחור']] as const)('SLA %s carries the word "%s"', (sla, word) => {
    const { getByTestId } = render(<SlaChip sla={sla} wait="3 ימים" hours={{ warn: 24, late: 72 }} />);
    const chip = getByTestId('funnel-sla');
    expect(chip.dataset.sla).toBe(sla);
    expect(chip.textContent).toContain(`${word} · 3 ימים`);
    expect(chip.getAttribute('title')).toContain('24');
  });
  it('source chip: channel and kind; nothing when both unknown', () => {
    const { getByTestId, container } = render(<SourceChip source="strava-login" channel="app_ios" />);
    expect(getByTestId('funnel-source').textContent).toBe('דרך אפליקציה · Strava');
    cleanup();
    const r = render(<SourceChip source={null} channel={null} />);
    expect(r.container.innerHTML).toBe('');
    void container;
  });
});
