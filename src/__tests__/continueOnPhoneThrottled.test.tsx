// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { ContinueOnPhone } from '@/components/install/ContinueOnPhone';

vi.mock('@/components/install/InstallGuide', () => ({ Qr: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const copy = he.install.continueOnPhone as Record<string, string>;

const press = async (status: number, body: unknown) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
  const box = document.createElement('div');
  const root = createRoot(box);
  await act(async () => { root.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ContinueOnPhone token="t" onContinueHere={() => {}} /></NextIntlClientProvider>); });
  const button = [...box.querySelectorAll('button')].find((b) => b.textContent === copy.sendLink)!;
  await act(async () => { button.click(); });
  const out = { text: box.textContent!, button };
  await act(async () => { root.unmount(); });
  return out;
};
afterEach(() => vi.unstubAllGlobals());

describe('asking for the link by mail', () => {
  it('asked a moment ago: says so and that it can be asked again, never "sent"', async () => {
    const r = await press(200, { ok: true, throttled: true });
    expect(r.text).toContain(copy.justAsked);
    expect(r.text).not.toMatch(/נשלח למייל|שלחנו/);
    expect(r.button.disabled).toBe(false);
  });
  it('sent and not sent read as before', async () => {
    expect((await press(200, { ok: true, to: 'n•••@example.com' })).text).toContain(copy.sent);
    expect((await press(502, { error: 'send-failed' })).text).toContain(copy.error);
  });
});
