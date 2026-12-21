// Q-192: the PWA feed's "reconnect Garmin" banner — behind garmin_reauth_banner (default on since R22 G1),
// shown only while /api/athletes/me says the Garmin credential needs reauth.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FEATURES } from '@/lib/features/flags';

const state = vi.hoisted(() => ({ data: undefined as unknown, on: false, url: null as string | null }));
vi.mock('@/lib/api', () => ({ useApi: (url: string | null) => { state.url = url; return { data: url ? state.data : undefined }; } }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => k === 'garmin_reauth_banner' && state.on }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'ath-1' }));

import { GarminReauthBanner } from '@/components/GarminReauthBanner';

function html(locale: 'he' | 'en') {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <GarminReauthBanner />
    </NextIntlClientProvider>,
  );
}
const needed = { athlete: { garminReconnect: { needed: true, since: '2026-12-11T00:00:00Z', nextRetryAt: null } } };

describe('GarminReauthBanner', () => {
  beforeEach(() => { state.data = undefined; state.on = false; state.url = null; });

  it('the flag ships on (R22 G1: members were never told their Garmin stopped)', () => {
    expect(FEATURES.garmin_reauth_banner.defaultEnabled).toBe(true);
  });

  it('flag off: renders nothing and makes no request', () => {
    state.data = needed;
    expect(html('he')).toBe('');
    expect(state.url).toBeNull();
  });

  it('flag on but the credential works (or still loading): nothing', () => {
    state.on = true;
    expect(html('he')).toBe('');
    state.data = { athlete: { garminReconnect: { needed: false, since: null, nextRetryAt: null } } };
    expect(html('he')).toBe('');
  });

  it('needs reauth: he + en copy and a link to the data-source tab', () => {
    state.on = true;
    state.data = needed;
    const h = html('he');
    expect(h).toContain('צריך לחבר מחדש את גרמין');
    expect(h).toContain('לחיבור מחדש');
    expect(h).toContain('href="/dashboard/profile?tab=datasource"');
    expect(state.url).toBe('/api/athletes/me?id=ath-1');
    const e = html('en');
    expect(e).toContain('Reconnect Garmin');
    expect(e).toContain('your runs aren');
  });

  it('R22 G1: a sync that stopped without a refusal shows its own line', () => {
    state.on = true;
    state.data = { athlete: { garminReconnect: { needed: true, since: '2026-12-11T00:00:00Z', nextRetryAt: null, reason: 'stopped' } } };
    expect(html('he')).toContain('הריצות מגרמין לא הגיעו כבר כמה ימים');
    expect(html('en')).toContain('haven');
    expect(html('en')).not.toContain('stopped accepting');
  });

  it('he and en carry the same keys; the Hebrew is gender-neutral', () => {
    const heBlock = (he as unknown as Record<string, Record<string, string>>).garminReauth;
    const enBlock = (en as unknown as Record<string, Record<string, string>>).garminReauth;
    expect(Object.keys(heBlock).sort()).toEqual(Object.keys(enBlock).sort());
    for (const v of Object.values(heBlock)) expect(v).not.toMatch(/\/ת|\/ה\b|\/י\b/);
  });
});
