// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';
import AcademyJoinPage from '@/app/join/academy/[token]/page';

// Q-191, the PWA side: after a rate-limited exchange the MFA form keeps the resume id, and the
// second tap posts { resumeSessionId } WITHOUT the spent code. A dead resume sends the member
// back to the credentials step with the server's "new code" message.

vi.mock('next/navigation', () => ({ useParams: () => ({ token: 'tok' }), useRouter: () => ({ push: () => {} }) }));

type Answer = { status: number; body: Record<string, unknown> };
let answers: Answer[] = [];
const authBodies: Array<Record<string, unknown>> = [];

beforeEach(() => {
  answers = []; authBodies.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/garmin/authenticate')) authBodies.push(JSON.parse(String(init?.body)));
    const a = String(url).includes('/api/athletes/connect')
      ? { status: 200, body: { athlete: { id: 'a1' } } }
      : answers.shift() ?? { status: 500, body: { error: 'unexpected' } };
    return { ok: a.status < 400, status: a.status, json: async () => a.body } as Response;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function mount() {
  await act(async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem">
        <AcademyJoinPage />
      </NextIntlClientProvider>,
    );
  });
}
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const submit = async () => { await act(async () => { fireEvent.submit(document.querySelector('form')!); }); };
const text = () => document.body.textContent ?? '';

async function toMfaStep() {
  answers.push({ status: 200, body: { mfaRequired: true, sessionId: 'S0' } });
  await mount();
  await change(document.querySelector('#ja-garmin-email')!, 'g@x.com');
  await change(document.querySelector('#ja-garmin-password')!, 'pw');
  await submit();
  expect(text()).toContain(en.joinAcademy.mfaPrompt);
}

describe('academy join MFA form: resume after a rate-limited exchange', () => {
  it('second tap sends resumeSessionId and not the used code, then connects', async () => {
    await toMfaStep();
    await change(document.querySelector('input[autocomplete="one-time-code"]')!, '123456');
    answers.push({ status: 429, body: { error: 'Garmin is limiting', resumeSessionId: 'R1' } });
    await submit();
    expect(authBodies[1]).toMatchObject({ mfaCode: '123456', sessionId: 'S0' });
    expect(text()).toContain('Garmin is limiting');
    // The code field isn't required any more: the resume carries no code.
    expect((document.querySelector('input[autocomplete="one-time-code"]') as HTMLInputElement).required).toBe(false);

    answers.push({ status: 200, body: { connected: true } });
    await submit();
    expect(authBodies[2]).toEqual({ inviteToken: 'tok', email: 'g@x.com', resumeSessionId: 'R1' });
    expect(authBodies[2]).not.toHaveProperty('mfaCode');
    expect(authBodies[2]).not.toHaveProperty('sessionId');
    expect(text()).toContain(en.joinAcademy.connectedTitle);
  });

  it('a dead resume id goes back to the credentials step with the server message', async () => {
    await toMfaStep();
    await change(document.querySelector('input[autocomplete="one-time-code"]')!, '123456');
    answers.push({ status: 429, body: { error: 'Garmin is limiting', resumeSessionId: 'R1' } });
    await submit();
    answers.push({ status: 401, body: { error: 'Sign in again for a new code' } });
    await submit();
    expect(authBodies[2]).toEqual({ inviteToken: 'tok', email: 'g@x.com', resumeSessionId: 'R1' });
    expect(document.querySelector('#ja-garmin-email')).not.toBeNull();
    expect(text()).toContain('Sign in again for a new code');
    expect(text()).not.toMatch(/no ticket/i);
  });

  it.each([[true, 'notNow'], [false, 'soon']] as const)('a limit is said in the words of the page (Garmin asked: %s)', async (askedGarmin, key) => {
    await mount();
    await change(document.querySelector('#ja-garmin-email')!, 'g@x.com');
    await change(document.querySelector('#ja-garmin-password')!, 'pw');
    answers.push({ status: 429, body: { error: 'server words', code: 'garmin_busy', askedGarmin } });
    await submit();
    expect(text()).toContain(en.garminBusy[key]);
    expect(text()).not.toMatch(/server words|few minutes/);
  });

  it('a limit after the code was accepted: until when it can be finished, with the button that is there', async () => {
    await toMfaStep();
    await change(document.querySelector('input[autocomplete="one-time-code"]')!, '123456');
    const until = new Date(2026, 11, 28, 12, 15);
    answers.push({ status: 429, body: { error: 'server words', code: 'garmin_busy', askedGarmin: true, resumeSessionId: 'R1', resumeUntil: until.toISOString() } });
    await submit();
    expect(text()).toContain(en.garminBusy.finishUntil.replace('{time}', '12:15'));
    expect(text()).not.toContain('No need to try again today');
    expect((document.querySelector('form button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('without a resume id a wrong code keeps the code path', async () => {
    await toMfaStep();
    await change(document.querySelector('input[autocomplete="one-time-code"]')!, '111111');
    answers.push({ status: 401, body: { error: 'Wrong code' } });
    await submit();
    await change(document.querySelector('input[autocomplete="one-time-code"]')!, '222222');
    answers.push({ status: 200, body: { connected: true } });
    await submit();
    expect(authBodies[2]).toMatchObject({ mfaCode: '222222', sessionId: 'S0' });
    expect(authBodies[2]).not.toHaveProperty('resumeSessionId');
  });
});
