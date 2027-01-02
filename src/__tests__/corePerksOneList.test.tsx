// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

/** Ofer, 2.1: no "club's" and "mine" apart. A core runner's page holds everything they get. */
let answers: Record<string, unknown> = {};
vi.mock('@/lib/api', () => ({ useApi: (key: string | null) => (key && answers[key]) || {} }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/podium/PodiumCard', () => ({ PodiumCard: () => null }));
const { default: CorePage } = await import('@/app/(app)/dashboard/core/page');

const core = (preview = false) => ({ data: { preview, name: 'Runner One', clubCount: 1, perks: [
  { id: '1', sponsorName: 'HOKA', title: 'נעל בחינם', tone: 'now', status: 'זמין', locations: [], description: null, imageUrl: null, discountCode: null, redeemUrl: null, where: null, whatsapp: null, website: null },
] } });
const perk = (id: string, titleHe: string, tier: string) => ({ id, sponsorName: 'HOKA', titleHe, titleEn: titleHe, descriptionHe: null, descriptionEn: null, discountCode: null, redeemUrl: null, imageUrl: null, tier });
const club = { data: { perks: [perk('1', 'נעל בחינם', 'core_runner'), perk('2', '40% הנחה', 'all')] } };
const draw = () => render(<NextIntlClientProvider locale="he" messages={he}><CorePage /></NextIntlClientProvider>).container;
afterEach(cleanup);

describe('the core page is one list', () => {
  it('holds the free item and the club discount, each once, with no way out to a second list', () => {
    answers = { '/api/perks/core': core(), '/api/perks': club };
    const c = draw();
    expect(c.textContent!.split('נעל בחינם').length - 1).toBe(1);
    expect(c.textContent).toContain('40% הנחה');
    expect(c.querySelector('a[href="/dashboard/benefits"]')).toBeNull();
  });
  it('keeps the way to the club perks when their read failed, and for staff looking in', () => {
    answers = { '/api/perks/core': core(), '/api/perks': { error: new Error('x') } };
    expect(draw().querySelector('a[href="/dashboard/benefits"]')).not.toBeNull();
    cleanup();
    answers = { '/api/perks/core': core(true), '/api/perks': club };
    const c = draw();
    expect(c.textContent).not.toContain('40% הנחה');
    expect(c.querySelector('a[href="/dashboard/benefits"]')).not.toBeNull();
  });
});
