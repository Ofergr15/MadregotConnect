import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const state = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: state.data }) }));

import EmailHealthBanner from '@/components/EmailHealthBanner';

function html(locale: 'he' | 'en') {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <EmailHealthBanner />
    </NextIntlClientProvider>,
  );
}
const ok = { level: 'ok', code: 'ok', from: 'a@b.c', title: '', detail: '', fix: '' };

describe('EmailHealthBanner', () => {
  beforeEach(() => { state.data = undefined; });

  it('renders nothing while loading or while mail is healthy', () => {
    expect(html('he')).toBe('');
    state.data = { health: ok, failed: 0 };
    expect(html('he')).toBe('');
  });

  it('says how many mails bounced when the setup is fine', () => {
    state.data = { health: ok, failed: 3, recent: [] };
    expect(html('he')).toContain('3 מיילים לא הגיעו ליעד');
    expect(html('en')).toContain('3 emails did not arrive');
  });

  it('shows the server diagnosis and the copyable fix when mail is blocked', () => {
    state.data = { health: { ...ok, level: 'blocked', title: 'TITLE', detail: 'DETAIL', fix: 'SET_FROM=x' }, failed: 0 };
    const out = html('en');
    expect(out).toContain('TITLE');
    expect(out).toContain('DETAIL');
    expect(out).toContain('Fix:');
    expect(out).toContain('SET_FROM=x');
  });

  it('offers the details toggle with the failure count', () => {
    state.data = { health: ok, failed: 1, recent: [{ id: '1', at: '', template: 't', to: ['x@example.com'], status: 'failed', code: null, message: 'boom' }] };
    expect(html('he')).toContain('פירוט (1)');
    expect(html('en')).toContain('Details (1)');
  });
});
