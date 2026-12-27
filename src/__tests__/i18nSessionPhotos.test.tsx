// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * The quality-session photos box (components/quality-session/SessionPhotos) moved to next-intl
 * under `sessionPhotos`. Hebrew renders exactly as the hardcoded copy did; English carries no
 * Hebrew of its own.
 */

type Card = { id: string; link: string; media: { path: string; url: string; w: number; h: number }[] };
const api: { data?: { card: Card | null; folder?: string | null }; error?: Error } = { data: { card: null } };
const mutate = vi.fn(async () => undefined);

vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: () => ({ data: api.data, error: api.error, mutate }),
}));
vi.mock('@/lib/feed-client', () => ({ uploadMedia: vi.fn() }));
vi.mock('@/components/SizedImg', () => ({ SizedImg: () => <img alt="" /> }));

import { SessionPhotos } from '@/components/quality-session/SessionPhotos';

const HEBREW = /[֐-׿]/;
type Locale = 'he' | 'en';

async function mount(locale: Locale) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <SessionPhotos date="2026-12-18" />
      </NextIntlClientProvider>,
    );
  });
  return () => document.body.textContent ?? '';
}

function button(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`no button ${label}`);
  return btn;
}

const CARD: Card = {
  id: 'c1',
  link: 'https://example.com/album',
  media: [{ path: 'p1', url: 'https://example.com/1.jpg', w: 10, h: 10 }],
};

beforeEach(() => { api.data = { card: null }; api.error = undefined; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('SessionPhotos i18n', () => {
  it('renders the original Hebrew for a new card with a morning folder', async () => {
    api.data = { card: null, folder: 'https://drive.google.com/drive/folders/abc' };
    const body = (await mount('he'))();
    for (const s of [
      '📸 תמונות מהאימון',
      '📂 התיקייה של הבוקר בדרייב — להעלות לשם',
      'תמונות שעולות לתיקייה מגיעות לפיד לבד, בדיקה כל חצי שעה עד 15:00.',
      'קישור לכל התמונות',
      'כמה תמונות לפיד (לא חובה, עד 6)',
      'להודיע למי שסימן "מגיע" לאימון',
      'לפרסם בפיד',
    ]) expect(body).toContain(s);
  });

  it('renders the Hebrew any-link hint with no folder', async () => {
    const body = (await mount('he'))();
    expect(body).toContain('דרייב, Google Photos, אלבום וואטסאפ — כל קישור.');
  });

  it('renders the Hebrew edit state of a published card', async () => {
    api.data = { card: CARD };
    const body = (await mount('he'))();
    for (const s of ['כבר בפיד — אפשר לעדכן', 'לעדכן בפיד', 'להסיר מהפיד']) expect(body).toContain(s);
    expect(body).not.toContain('להודיע למי שסימן');
    expect(document.body.querySelector('[aria-label="להסיר תמונה"]')).not.toBeNull();
  });

  it('shows the Hebrew publish result with the notified count', async () => {
    api.data = { card: null, folder: 'https://example.com/x' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ told: 12 }), { status: 200 })));
    await mount('he');
    await act(async () => { fireEvent.click(button('לפרסם בפיד')); });
    expect(document.body.textContent).toContain('✓ בפיד · נשלחה הודעה ל־12');
  });

  it('shows the Hebrew bad-link error', async () => {
    api.data = { card: null, folder: 'https://example.com/x' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'bad-link' }), { status: 400 })));
    await mount('he');
    await act(async () => { fireEvent.click(button('לפרסם בפיד')); });
    expect(document.body.textContent).toContain('הקישור לא תקין — צריך להתחיל ב־https://');
  });

  it('shows the Hebrew removed message', async () => {
    api.data = { card: CARD };
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    await mount('he');
    await act(async () => { fireEvent.click(button('להסיר מהפיד')); });
    // The question first; its "yes" has the same words.
    // The sheet's code is fetched the first time it opens.
    const yes = await waitFor(() => {
      const b = Array.from(document.querySelectorAll('[role="dialog"] button')).find((x) => x.textContent === 'להסיר מהפיד');
      if (!b) throw new Error('the question is not open yet');
      return b;
    });
    await act(async () => { fireEvent.click(yes); });
    expect(document.body.textContent).toContain('הכרטיס הוסר מהפיד');
  });

  it('not loaded: says so and offers to try again, with no empty form to publish over the card', async () => {
    api.data = undefined; api.error = new Error('500');
    const body = (await mount('he'))();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(he.loadError.title);
    expect(body).not.toContain('לפרסם בפיד');
    await act(async () => { fireEvent.click(button(he.loadError.retry)); });
    expect(mutate).toHaveBeenCalled();
  });

  it('renders English with no Hebrew', async () => {
    api.data = { card: null, folder: 'https://drive.google.com/drive/folders/abc' };
    let body = (await mount('en'))();
    expect(body).toContain('📸 Photos from the session');
    expect(body).toContain('A few photos for the feed (optional, up to 6)');
    expect(body).toContain('Publish to the feed');
    expect(body).not.toMatch(HEBREW);
    cleanup();
    api.data = { card: CARD };
    body = (await mount('en'))();
    expect(body).toContain('Update in the feed');
    expect(body).toContain('Remove from the feed');
    expect(body).not.toMatch(HEBREW);
  });
});
