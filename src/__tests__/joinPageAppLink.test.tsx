// @vitest-environment happy-dom
// Item 170, `approved_app_link`: the one line on the personal /join page that says where the iPhone app is. The server decides who
// (approvedAppLink.test.ts); the page decides on what device, and where it stands beside "open in the app".
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import JoinPage from '@/app/join/[token]/page';
import { OpenInAppLink } from '@/components/install/OpenInAppLink';

vi.mock('next/navigation', () => ({ useParams: () => ({ token: 'tok' }), usePathname: () => '/join/tok', useRouter: () => ({ push: () => {} }) }));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));

const LINK = 'https://testflight.apple.com/join/EXAMPLE';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';
const COMPUTER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';
const PERSON = { name: 'Noa Barak', email: 'noa@example.test', groupId: 'g1', garminConnected: false, isAcademy: false, existingTrainee: false, coachName: null };
let openInApp = false;
let athlete: Record<string, unknown> | undefined;

beforeEach(() => {
  openInApp = false; athlete = PERSON;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const body = url.startsWith('/api/features/public') ? { features: { open_in_app_link: openInApp } }
      : url.startsWith('/api/join/groups') ? { groups: athlete ? [{ id: 'g1', name: 'Group 2', paceOffsetSeconds: 0, level: 'fast', marathonGoal: '' }] : [], ...(athlete ? { athlete } : {}) }
        : { athlete: { id: 'a1' } };
    return { ok: true, status: 200, json: async () => body } as Response;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function open(ua: string) {
  cleanup();
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
  await act(async () => {
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><OpenInAppLink /><JoinPage /></NextIntlClientProvider>);
  });
  return document.body.innerHTML;
}
const line = () => document.querySelectorAll('[data-testid="join-app-link"]');
const click = async (text: string) => { await act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === text)!); }); };

it('on an iPhone: one line with the link, which does not carry this page\'s address along', async () => {
  athlete = { ...PERSON, appLink: LINK };
  await open(IPHONE);
  expect(line()).toHaveLength(1);
  expect(line()[0].textContent).toBe('האפליקציה לאייפון עוד לא מותקנת? להורדת האפליקציה');
  const a = line()[0].querySelector('a')!;
  expect([a.getAttribute('href'), a.getAttribute('rel')]).toEqual([LINK, 'noreferrer']);
});
it('it is on the details form and on the sign-in step too, once', async () => {
  athlete = { ...PERSON, name: '', appLink: LINK };
  await open(IPHONE);
  expect(document.querySelector('form')).not.toBeNull();
  expect(line()).toHaveLength(1);
  athlete = { ...PERSON, appLink: LINK };
  await open(IPHONE);
  await click(he.join.confirmCta);
  expect(document.querySelector('[data-testid="join-email-code"]')).not.toBeNull();
  expect(line()).toHaveLength(1);
});
it('beside "open in the app": open first, then the download', async () => {
  openInApp = true; athlete = { ...PERSON, appLink: LINK };
  await open(IPHONE);
  const card = document.querySelector('[data-testid="open-in-app-link"]')!;
  expect(card.compareDocumentPosition(line()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(card.textContent).not.toContain(he.join.appLinkGet);
});
it('an Android phone and a computer: the page of today, to the letter', async () => {
  for (const ua of [ANDROID, COMPUTER]) {
    athlete = PERSON; const before = await open(ua);
    athlete = { ...PERSON, appLink: LINK };
    expect(await open(ua)).toBe(before);
  }
});
it('no link from the server, or a dead link: no line', async () => {
  await open(IPHONE); expect(line()).toHaveLength(0);
  athlete = undefined;
  await open(IPHONE);
  expect(document.querySelector('[data-testid="join-invalid"]')).not.toBeNull();
  expect(line()).toHaveLength(0);
});
