// @vitest-environment happy-dom
/**
 * /dashboard/workout-feedback?feedback=<id> — the page a push about one feedback opens.
 * A new report that no coach answered opens "מחכים לך" with that runner first, because
 * "טופל" is there. One that was dealt with, or a runner's reply in a thread, opens "הכל".
 */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { tabForFeedback } from '@/lib/feedback/waiting';

const h = vi.hoisted(() => ({ id: null as string | null, data: undefined as unknown }));
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/workout-feedback', useSearchParams: () => new URLSearchParams(h.id ? { feedback: h.id } : {}) }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: h.data, mutate: vi.fn() }), apiHeaders: async () => ({}) }));
vi.mock('@/components/FeedbackThread', () => ({ FeedbackThread: () => <p>thread</p> }));
vi.mock('@/components/AthleteLink', () => ({ AthleteLink: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }));

const { default: Page } = await import('@/app/(app)/dashboard/workout-feedback/page');
afterEach(() => { cleanup(); h.id = null; h.data = undefined; });

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const item = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, athleteId: `a-${id}`, name, avatarUrl: null, squad: null, activityId: null, activityName: null, activityType: null,
  distance: null, startTime: null, difficulty: 5, feel: 3, pain: null, painDetail: null, wantsFeedback: true, comment: null,
  coachReply: null, coachReplyAt: null as string | null, createdAt: daysAgo(1), messages: [], ...over,
});
// Older, with pain: without a named feedback this runner is first.
const older = item('f1', 'Runner One', { pain: true, createdAt: daysAgo(5) });
const fresh = item('f2', 'Runner Two');
const handled = item('f3', 'Runner Three', { coachReplyAt: daysAgo(0.5) });
const replied = item('f4', 'Runner Four', {
  coachReplyAt: daysAgo(0.8),
  messages: [{ id: 'm1', body: 'x', createdAt: daysAgo(0.2), fromStaff: false, isMine: false, authorName: null }],
});
const all = [older, fresh, handled, replied];

const wrapped = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>;
const open = (id: string | null) => { h.id = id; h.data = { items: all }; return render(wrapped()); };
const onWaiting = (c: HTMLElement) => c.textContent!.includes('מי מחכה שתענה לו');
const isFirst = (c: HTMLElement, name: string, other: string) => {
  const t = c.textContent!;
  return t.includes(name) && t.includes(other) && t.indexOf(name) < t.indexOf(other);
};

describe('the tab a named feedback opens on', () => {
  it('still waiting for a first answer: "waiting"; everything else: "all"', () => {
    expect(tabForFeedback(all, 'f2')).toBe('waiting');
    expect(tabForFeedback(all, 'f3')).toBe('all');
    expect(tabForFeedback(all, 'f4')).toBe('all');
    expect(tabForFeedback(all, 'gone')).toBe('all');
  });

  it('an alert that still waits: "מחכים לך", that runner first', () => {
    const { container } = open('f2');
    expect(onWaiting(container)).toBe(true);
    expect(isFirst(container, 'Runner Two', 'Runner One')).toBe(true);
  });

  it('one that was handled: "הכל", that runner first', () => {
    const { container } = open('f3');
    expect(onWaiting(container)).toBe(false);
    expect(isFirst(container, 'Runner Three', 'Runner One')).toBe(true);
  });

  it('a reply in a thread keeps opening "הכל", where the thread is', () => {
    const { container } = open('f4');
    expect(onWaiting(container)).toBe(false);
    expect(isFirst(container, 'Runner Four', 'Runner One')).toBe(true);
  });

  it('no id: "מחכים לך" in its own order', () => {
    const { container } = open(null);
    expect(onWaiting(container)).toBe(true);
    expect(isFirst(container, 'Runner One', 'Runner Two')).toBe(true);
  });

  it('the tab is picked once: handled meanwhile, the coach stays where they are', () => {
    const { container, rerender } = open('f2');
    h.data = { items: [older, { ...fresh, coachReplyAt: new Date().toISOString() }, handled, replied] };
    rerender(wrapped());
    expect(onWaiting(container)).toBe(true);
  });

  it('picks after the list arrives, and a tab the coach tapped first wins', () => {
    h.id = 'f3';
    const { container, rerender, getByText } = render(wrapped());
    fireEvent.click(getByText(/^ענית/));
    h.data = { items: all };
    rerender(wrapped());
    expect(container.textContent).toContain('ענית');
    expect(onWaiting(container)).toBe(true);
    expect(container.textContent).not.toContain('Runner One');
  });
});
