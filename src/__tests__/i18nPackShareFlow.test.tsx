// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * The pack share flow (components/share/PackShareFlow) moved to next-intl under `packShareFlow`.
 * Hebrew renders exactly as the hardcoded copy did; English carries no Hebrew of its own.
 */

const h = vi.hoisted(() => ({ photo: null as File | null, fits: true, fail: false }));

vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false, useFeatureKnown: () => false }));
vi.mock('@/lib/feed-client', () => ({
  fetchFeedItemByActivity: async (id: string) => {
    if (h.fail) throw new Error('gone');
    return { item: { id, activity: { activityName: 'run' } } };
  },
}));
vi.mock('@/lib/feed/project', () => ({ withoutHeartRate: (i: unknown) => i }));
vi.mock('@/lib/feed/share-image', () => ({
  renderShareCard: async () => new Blob(['x'], { type: 'image/png' }),
  shareCard: async () => 'shared',
}));
vi.mock('@/lib/share/sheet-model', () => ({ shareFilename: () => 'card.png' }));
vi.mock('@/lib/share/workout-look', () => ({
  fitLook: (l: unknown) => l,
  loadLook: () => null,
  lookFits: () => h.fits,
  lookRenderOptions: () => ({}),
  saveLook: () => {},
}));
vi.mock('@/components/share/WorkoutShareEditor', () => ({
  WorkoutShareEditor: ({ applyAll }: { applyAll: { onApply: (l: unknown, p: File | null) => void } }) => (
    <button onClick={() => applyAll.onApply({ cardLang: 'he' }, h.photo)}>apply</button>
  ),
}));

import { PackShareFlow } from '@/components/share/PackShareFlow';

const HEBREW = /[֐-׿]/;
type Locale = 'he' | 'en';

const runner = (id: string, name: string) => ({ id, name, km: 12.34, paceSec: 245 });
const PACKS = [
  { pack: 1, title: 'Pack 1 · Quality', runners: [runner('a', 'Dana Levi'), runner('b', 'Noa Bar')], chosen: 'a' },
  { pack: 2, title: 'Pack 2 · Quality', runners: [runner('c', 'Gal Oz')], chosen: 'c' },
];

const text = () => document.body.textContent ?? '';
function button(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`no button ${label}`);
  return btn;
}
const click = (label: string) => act(async () => { fireEvent.click(button(label)); });

async function mount(locale: Locale) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <PackShareFlow packs={PACKS} onClose={() => {}} />
      </NextIntlClientProvider>,
    );
  });
}

beforeEach(() => { h.photo = null; h.fits = true; h.fail = false; });
afterEach(() => { cleanup(); });

describe('PackShareFlow i18n', () => {
  it('renders the original Hebrew on the cards step', async () => {
    h.fits = false;
    await mount('he');
    await click('apply');
    for (const s of [
      '2 הדבוקות · אותו מראה',
      'למראה',
      'כל כרטיס עם הריצה והמספרים של הרץ מהדבוקה',
      'בלי GPS · מראה אחר',
      'החלפה',
      'המראה נשמר — בפעם הבאה מתחילים ממנו',
      'שיתוף לסטורי · 1 מתוך 2',
      'שמירת 2 התמונות',
    ]) expect(text()).toContain(s);
    expect(document.body.querySelector('[aria-label="סגירה"]')).not.toBeNull();
    expect([...button('שיתוף לסטורי').querySelectorAll('bdi[dir="ltr"]')].map((b) => b.textContent)).toEqual(['1', '2']);
  });

  it('counts the shares in Hebrew, then says all went out', async () => {
    await mount('he');
    await click('apply');
    await click('שיתוף לסטורי');
    expect(text()).toContain('שיתוף לסטורי · 2 מתוך 2');
    await click('שיתוף לסטורי');
    expect(text()).toContain('כל הדבוקות שותפו');
    await click('שמירת 2 התמונות');
    expect(text()).toContain('נשמרו 2 תמונות');
  });

  it('renders the Hebrew photo and swap sheets', async () => {
    h.photo = new File(['p'], 'p.jpg', { type: 'image/jpeg' });
    await mount('he');
    await click('apply');
    for (const s of ['התמונה ברקע', 'לבחור פעם אחת, או תמונה לכל דבוקה', 'אותה תמונה לכולם']) expect(text()).toContain(s);
    await click('תמונה לכל דבוקה');
    expect(document.body.querySelector('label')?.textContent?.trim()).toBe('תמונה');
    await click('החלפה');
    for (const s of ['Pack 1 · מי בכרטיס?', 'המראה נשאר — רק הנתונים מתחלפים', '12.3 ק״מ · 4:05']) expect(text()).toContain(s);
  });

  it('says in Hebrew which run could not be opened', async () => {
    h.fail = true;
    await mount('he');
    expect(text()).toMatch(/לא הצלחתי לפתוח את הריצה של Pack \d · Quality/);
    expect(button('סגירה')).toBeTruthy();
  });

  it('renders every step in English with no Hebrew', async () => {
    h.photo = new File(['p'], 'p.jpg', { type: 'image/jpeg' });
    h.fits = false;
    await mount('en');
    await click('apply');
    expect(text()).toContain('Background photo');
    expect(text()).not.toMatch(HEBREW);
    await click('A photo for each pack');
    await click('Swap');
    for (const s of ['2 packs · same look', 'Share to story · 1 of 2', "Pack 1 · who's on the card?", '12.3 km · 4:05']) expect(text()).toContain(s);
    expect(text()).not.toMatch(HEBREW);
    expect(document.body.querySelector('[aria-label="Close"]')).not.toBeNull();
    await click('Save all 2 photos');
    expect(text()).toContain('2 photos saved');
    expect(text()).not.toMatch(HEBREW);
  });
});
