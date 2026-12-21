// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * WEB-GAPS #6: mark a runner injured or paused (or clear it) from the coach-space runner card
 * (components/coach-space/RunnerAvailability), behind web_runner_availability, over
 * PUT /api/athletes/[id]/availability. Native: Coach/RunnerView's two toggles. Drawn only for
 * staff / the super user and not while viewing as; hidden before migration 186.
 */

let flags: Record<string, boolean> = {};
let me: Record<string, unknown> | undefined;
let roster: Record<string, unknown> | undefined;
let viewingAs = false;
const asked: string[] = [];

vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => flags[k] === true }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  useApi: (key: string | null) => {
    if (key) asked.push(key);
    return { data: key === '/api/auth/me' ? me : key === '/api/coach/roster' ? roster : undefined };
  },
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ 'Content-Type': 'application/json' }) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => viewingAs }));

import { RunnerAvailability } from '@/components/coach-space/RunnerAvailability';
import { FEATURES } from '@/lib/features/flags';
import { nextAvailability, readAvailability, setByAfterCoachSave } from '@/lib/coach-space/runner-availability';

const HEBREW = /[֐-׿]/;
const fetchMock = vi.fn();

const rosterWith = (availability: string, availabilitySetBy: string | null = null, availabilityAvailable = true) => ({
  meta: { availabilityAvailable },
  runners: [{ id: 'a1', availability, availabilitySetBy }, { id: 'a2', availability: 'active', availabilitySetBy: null }],
});

function mount(locale: 'he' | 'en' = 'he', id = 'a1') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <RunnerAvailability athleteId={id} />
    </NextIntlClientProvider>,
  );
}
const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === label);
async function click(label: string) {
  const b = button(label);
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => { fireEvent.click(b); });
}
const status = () => document.body.querySelector('[data-testid="availability-status"]')?.textContent;

beforeEach(() => {
  flags = { web_runner_availability: true };
  me = { role: 'coach', roles: ['coach'] };
  roster = rosterWith('active');
  viewingAs = false;
  asked.length = 0;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('web_runner_availability', () => {
  it('is declared and off by default', () => {
    expect(FEATURES.web_runner_availability.defaultEnabled).toBe(false);
  });

  it('off: nothing drawn and nothing asked', () => {
    flags = {};
    mount();
    expect(document.body.textContent).toBe('');
    expect(asked).toEqual([]);
  });
});

describe('who sees it', () => {
  it('a runner gets nothing and never asks for the roster', () => {
    me = { role: 'runner', roles: ['runner'] };
    mount();
    expect(document.body.textContent).toBe('');
    expect(asked).not.toContain('/api/coach/roster');
  });

  it('nothing while viewing as somebody', () => {
    viewingAs = true;
    mount();
    expect(document.body.textContent).toBe('');
  });

  it('nothing before migration 186, or for a runner the roster does not hold', () => {
    roster = rosterWith('active', null, false);
    mount();
    expect(document.body.textContent).toBe('');
    cleanup();
    roster = rosterWith('active');
    mount('he', 'nobody');
    expect(document.body.textContent).toBe('');
  });

  it('a coach sees the state and both toggles', () => {
    mount();
    expect(status()).toBe('פעילות רגילה');
    expect(button('סימון פציעה')).toBeDefined();
    expect(button('סימון הפסקה')).toBeDefined();
  });
});

describe('the toggles (native RunnerView setAvailability)', () => {
  it('nextAvailability marks, or clears what is already set', () => {
    expect(nextAvailability('active', 'injured')).toBe('injured');
    expect(nextAvailability('injured', 'injured')).toBe('active');
    expect(nextAvailability('paused', 'injured')).toBe('injured');
    expect(nextAvailability('paused', 'paused')).toBe('active');
    expect(setByAfterCoachSave('active')).toBeNull();
    expect(setByAfterCoachSave('paused')).toBe('coach');
    expect(readAvailability('injured')).toBe('injured');
    expect(readAvailability('gone')).toBeNull();
    expect(readAvailability(undefined)).toBeNull();
  });

  it('marks injured with a PUT and shows the new state', async () => {
    mount();
    await click('סימון פציעה');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/athletes/a1/availability');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ availability: 'injured' });
    expect(status()).toBe('פציעה · סימון של הצוות');
    expect(button('ביטול סימון פציעה')).toBeDefined();
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('נשמר');
  });

  it('clears a self-reported pause back to active', async () => {
    roster = rosterWith('paused', 'self');
    mount();
    expect(status()).toBe('בהפסקה · דיווח עצמי');
    await click('ביטול סימון הפסקה');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ availability: 'active' });
    expect(status()).toBe('פעילות רגילה');
  });

  it('keeps the old state and says so when the save fails', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 503 }));
    mount();
    await click('סימון הפסקה');
    expect(status()).toBe('פעילות רגילה');
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('השמירה לא הצליחה. אפשר לנסות שוב.');
  });
});

describe('copy', () => {
  const heNs = (he as any).coachSpaceRunnerAvailability as Record<string, string>;
  const enNs = (en as any).coachSpaceRunnerAvailability as Record<string, string>;

  it('he and en carry the same keys; English has no Hebrew; no slash forms', () => {
    expect(Object.keys(enNs).sort()).toEqual(Object.keys(heNs).sort());
    for (const k of Object.keys(heNs)) {
      expect(enNs[k]).not.toMatch(HEBREW);
      expect(heNs[k]).not.toMatch(/\/ת|\/ה\b|\/י\b/);
    }
  });

  it('renders English with no Hebrew left', async () => {
    roster = rosterWith('injured', 'coach');
    mount('en');
    expect(status()).toBe('Injured · set by staff');
    expect(document.body.textContent).not.toMatch(HEBREW);
  });
});
