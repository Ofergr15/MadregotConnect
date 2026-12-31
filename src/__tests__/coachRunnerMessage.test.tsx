// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * WEB-GAPS #1: "הודעה" on the coach-space runner card (components/coach-space/RunnerMessage),
 * behind web_coach_message, over POST /api/coach/message. Drawn only for the callers that route
 * takes (staff or the super user, not while viewing as), prefilled like native
 * CoachSheetText.messagePrefill, and it says when the note went.
 */

let flags: Record<string, boolean> = {};
let me: Record<string, unknown> | undefined;
let viewingAs = false;

vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => flags[k] === true }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  useApi: (key: string | null) => ({ data: key === '/api/auth/me' ? me : undefined }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ 'Content-Type': 'application/json' }) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => viewingAs }));

import { RunnerMessage } from '@/components/coach-space/RunnerMessage';
import { FEATURES } from '@/lib/features/flags';
import { staffMayWrite } from '@/lib/coach-space/staff-write';
import { MESSAGE_MAX, firstName, messageBody, messagePrefill } from '@/lib/coach-space/runner-message';

const HEBREW = /[֐-׿]/;
const fetchMock = vi.fn();

function mount(locale: 'he' | 'en' = 'he', props: Partial<{ recentPain: boolean; daysSinceRun: number | null }> = {}) {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <RunnerMessage athleteId="a1" name="Dana Levi" recentPain={props.recentPain ?? false} daysSinceRun={props.daysSinceRun === undefined ? 2 : props.daysSinceRun} />
    </NextIntlClientProvider>,
  );
}

const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === label);
async function click(label: string) {
  const b = button(label);
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => { fireEvent.click(b); });
}
const box = () => document.body.querySelector('textarea') as HTMLTextAreaElement | null;

beforeEach(() => {
  flags = { web_coach_message: true };
  me = { role: 'coach', roles: ['coach'], isSuper: false };
  viewingAs = false;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ sent: true }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('web_coach_message flag', () => {
  it('is declared and off by default', () => {
    expect(FEATURES.web_coach_message.defaultEnabled).toBe(false);
  });

  it('draws nothing while the flag is off', () => {
    flags = {};
    mount();
    expect(document.body.textContent).toBe('');
  });
});

describe('who sees it (the route is requireStaffCaller, 403 while viewing as)', () => {
  it('staffMayWrite follows the route gate', () => {
    expect(staffMayWrite({ role: 'coach' }, false)).toBe(true);
    expect(staffMayWrite({ role: 'academy_coach' }, false)).toBe(true);
    expect(staffMayWrite({ role: 'admin' }, false)).toBe(true);
    expect(staffMayWrite({ role: 'runner', roles: ['runner', 'coach'] }, false)).toBe(true);
    expect(staffMayWrite({ role: 'runner', isSuper: true }, false)).toBe(true);
    expect(staffMayWrite({ role: 'runner', roles: ['runner'] }, false)).toBe(false);
    expect(staffMayWrite({ role: 'core_runner' }, false)).toBe(false);
    expect(staffMayWrite({ role: 'viewer' }, false)).toBe(false);
    expect(staffMayWrite(undefined, false)).toBe(false);
    expect(staffMayWrite({ role: 'coach', isSuper: true }, true)).toBe(false);
  });

  it('hides the button from a runner', () => {
    me = { role: 'runner', roles: ['runner'] };
    mount();
    expect(button('הודעה')).toBeUndefined();
  });

  it('hides the button while viewing as somebody', () => {
    viewingAs = true;
    mount();
    expect(button('הודעה')).toBeUndefined();
  });

  it('hides it until /api/auth/me has answered', () => {
    me = undefined;
    mount();
    expect(button('הודעה')).toBeUndefined();
  });

  it('shows it to a coach', () => {
    mount();
    expect(button('הודעה')).toBeDefined();
  });
});

describe('the prefill (native CoachSheetText.messagePrefill)', () => {
  it('pain first, then a quiet week, else empty', () => {
    expect(messagePrefill({ recentPain: true, daysSinceRun: 20 })).toBe('pain');
    expect(messagePrefill({ recentPain: false, daysSinceRun: 8 })).toBe('quiet');
    expect(messagePrefill({ recentPain: false, daysSinceRun: null })).toBe('quiet');
    expect(messagePrefill({ recentPain: false, daysSinceRun: 7 })).toBeNull();
    expect(firstName('  Dana  Levi ')).toBe('Dana');
  });

  it('fills the box with the reason', async () => {
    mount('he', { recentPain: true });
    await click('הודעה');
    expect(box()?.value).toBe('היי Dana, ראיתי את הדיווח על הכאב. ');
    await click('ביטול');
    cleanup();
    mount('he', { daysSinceRun: null });
    await click('הודעה');
    expect(box()?.value).toBe('היי Dana, לא ראיתי ריצות שלך כבר כמה ימים. ');
    cleanup();
    mount('he', { daysSinceRun: 1 });
    await click('הודעה');
    expect(box()?.value).toBe('');
  });
});

describe('send', () => {
  it('posts { athleteId, text } to /api/coach/message and confirms', async () => {
    mount();
    await click('הודעה');
    await act(async () => { fireEvent.change(box()!, { target: { value: '  see you Tuesday  ' } }); });
    await click('שליחה');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/coach/message');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ athleteId: 'a1', text: 'see you Tuesday' });
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('ההודעה נשלחה');
    expect(box()).toBeNull();
  });

  it('never sends an empty note', async () => {
    mount();
    await click('הודעה');
    await click('שליחה');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('ההודעה ריקה.');
  });

  it('keeps the text and says so when the server refuses', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 403 }));
    mount();
    await click('הודעה');
    await act(async () => { fireEvent.change(box()!, { target: { value: 'hello' } }); });
    await click('שליחה');
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('השליחה לא הצליחה. אפשר לנסות שוב.');
    expect(box()?.value).toBe('hello');
  });

  it('messageBody trims and enforces the route limit', () => {
    expect(messageBody('a', '   ')).toBe('empty');
    expect(messageBody('a', 'x'.repeat(MESSAGE_MAX + 1))).toBe('tooLong');
    expect(messageBody('a', ' hi ')).toEqual({ athleteId: 'a', text: 'hi' });
  });
});

describe('copy', () => {
  const keys = Object.keys((he as any).coachSpaceRunnerCard).filter((k) => k.startsWith('message'));

  it('he and en carry the same message keys', () => {
    expect(keys.length).toBeGreaterThan(10);
    expect(Object.keys((en as any).coachSpaceRunnerCard).filter((k) => k.startsWith('message')).sort()).toEqual([...keys].sort());
  });

  it('English has no Hebrew, and Hebrew has no gendered slash forms', () => {
    for (const k of keys) {
      expect((en as any).coachSpaceRunnerCard[k]).not.toMatch(HEBREW);
      expect((he as any).coachSpaceRunnerCard[k]).not.toMatch(/\/ת|\/ה\b|\/י\b/);
    }
  });

  it('renders in English with no Hebrew left', async () => {
    mount('en', { recentPain: true });
    await click('Message');
    expect(box()?.value).toBe('Hi Dana, I saw your pain report. ');
    expect(document.body.textContent).not.toMatch(HEBREW);
  });
});
