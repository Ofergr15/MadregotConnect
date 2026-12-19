// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * The story testers' bar (components/stories/StoryTesterBar) moved to next-intl under
 * `storyTesterBar`. Hebrew renders, and is sent to the feedback queue, exactly as the
 * hardcoded copy was; English carries no Hebrew.
 */

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
// The real Sheet loads its drawer on demand, so its content is not there right after the tap.
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title?: React.ReactNode; children: React.ReactNode }) =>
    open ? <div role="dialog"><h2>{title}</h2>{children}</div> : null,
}));

import { StoryTesterBar } from '@/components/stories/StoryTesterBar';

const HEBREW = /[֐-׿]/;
const text = () => document.body.textContent ?? '';
const field = () => document.body.querySelector('textarea')!;

async function click(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!btn) throw new Error(`no button ${label}`);
  await act(async () => { fireEvent.click(btn); });
}

async function openSheet(locale: 'he' | 'en', ok: boolean) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: ok ? 200 : 500 }));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <StoryTesterBar feature="weekly" />
      </NextIntlClientProvider>,
    );
  });
  await click(locale === 'he' ? '💬 משוב' : '💬 Feedback');
  return fetchMock;
}

async function type(value: string) {
  await act(async () => { fireEvent.change(field(), { target: { value } }); });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('StoryTesterBar i18n', () => {
  it('renders the original Hebrew and sends the original message', async () => {
    const fetchMock = await openSheet('he', true);
    expect(document.body.querySelector('[data-testid="story-testing-badge"]')?.textContent).toBe('בבדיקה');
    expect(text()).toContain('משוב על סיכום השבוע');
    expect(field().placeholder).toBe('מה עבד? מה לא? מה חסר?');
    expect(field().getAttribute('aria-label')).toBe('מה עבד? מה לא? מה חסר?');
    await type(' {ok} ');
    await click('שליחה');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({
      message: '[סיפור weekly · בבדיקה] {ok}',
      context: { kind: 'story-feedback', feature: 'weekly' },
    });
    expect(text()).toContain('תודה! המשוב הגיע.');
  });

  it('shows the Hebrew error', async () => {
    await openSheet('he', false);
    await type('x');
    await click('שליחה');
    expect(text()).toContain('השליחה נכשלה, נסו שוב');
  });

  it.each([
    [true, 'Thanks! We got your feedback.'],
    [false, "Couldn't send, try again"],
  ])('renders English with no Hebrew (sent: %s)', async (ok, result) => {
    await openSheet('en', ok);
    expect(text()).toContain('In testing');
    expect(text()).toContain('Feedback on the weekly summary');
    expect(field().placeholder).toBe("What worked? What didn't? What's missing?");
    expect(field().getAttribute('aria-label')).not.toMatch(HEBREW);
    await type('x');
    await click('Send');
    expect(text()).toContain(result);
    expect(text()).not.toMatch(HEBREW);
  });
});
