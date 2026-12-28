// @vitest-environment happy-dom
// What the member sees while typing the code of a Strava login. The server is a stub.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { HandoffCodeEntry } from '@/components/auth/HandoffCodeEntry';

const words = he.handoffFinish;

async function send(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
  render(
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
      <HandoffCodeEntry verifier="v" onSession={async () => true} onClose={() => {}} />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '123456' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  return { said: (await screen.findByRole('alert')).textContent, field: screen.getByRole('textbox') as HTMLInputElement };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('HandoffCodeEntry', () => {
  it.each([502, 503, 504])('keeps the code and lets it be sent again when the server did not answer (%s)', async (status) => {
    const { said, field } = await send(status, {});
    expect(said).toBe(words.enterFailed);
    expect(field.disabled).toBe(false);
    expect(field.value).toBe('123456');
  });

  it.each([[404, {}], [500, {}], [403, { attemptsLeft: 0 }]])('says to sign in again when the login is gone (%s)', async (status, body) => {
    const { said, field } = await send(status, body);
    expect(said).toBe(words.enterExpired);
    expect(field.disabled).toBe(true);
  });

  it('empties the field and says how many tries are left after a wrong code', async () => {
    const { said, field } = await send(403, { attemptsLeft: 3 });
    expect(said).toContain('3');
    expect(field.disabled).toBe(false);
    expect(field.value).toBe('');
  });
});
