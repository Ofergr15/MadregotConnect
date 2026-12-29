// @vitest-environment happy-dom
// The permissions page when its reads fail: it says so, offers a retry, and has nothing to press. It used to look as if nobody had
// access. Also the other staff screens that loaded for ever. Synthetic people only.
import { cloneElement, useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const ROLES = '/api/admin/roles'; const ACCESS = '/api/admin/access'; const TABS = '/api/admin/tab-permissions'; const ALERTS = '/api/admin/notifications';
const noa = { id: 'n', name: 'Noa Synthetic', email: 'n@x.test', avatarUrl: null, roles: ['coach'] };
const DATA: Record<string, unknown> = {
  [ROLES]: { people: [noa] }, [ACCESS]: { grants: {}, log: [] }, [TABS]: { permissions: [] },
  [ALERTS]: { migrated: true, roles: [{ role: 'coach', people: 1 }], kinds: [{ kind: 'k', label: 'Kind', hint: '', roles: {} }] },
};
const h = vi.hoisted(() => ({ failing: [] as string[], kept: false, asked: [] as string[] }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => {
    const failed = !!key && h.failing.some((f) => key.startsWith(f));
    return { data: key && (!failed || h.kept) ? DATA[key] : undefined, error: failed ? new Error('500') : undefined, isLoading: false, mutate: async () => { if (key) h.asked.push(key); } };
  },
}));
import { onTabKeys } from '@/components/ui/tab-keys';
import AccessPage from '@/app/(app)/dashboard/access/page';
import PushHealthPage from '@/app/(app)/dashboard/push-health/page';
import { CoachesBoard } from '@/components/academy/CoachesBoard';
import { CoachesSheet } from '@/components/academy/AcademyAdmin';

let again = () => {};
const show = async (node: React.ReactElement) => {
  const wrapped = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{cloneElement(node)}</NextIntlClientProvider>;
  await act(async () => { const r = render(wrapped()); again = () => r.rerender(wrapped()); });
};
const buttons = () => Array.from(document.querySelectorAll('button'));
const text = () => document.body.textContent ?? '';
const tab = async (name: string) => { await act(async () => { fireEvent.click(buttons().find((b) => b.getAttribute('role') === 'tab' && b.textContent === name)!); }); };
/** What can be pressed besides the tabs themselves. */
const controls = () => buttons().filter((b) => b.getAttribute('role') !== 'tab').map((b) => b.textContent);

beforeEach(() => { h.failing = []; h.kept = false; h.asked = []; });
afterEach(cleanup);

describe('the permission tabs by keyboard', () => {
  const tabs = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'));
  const press = async (key: string, init = {}) => { await act(async () => { fireEvent.keyDown(document.activeElement!, { key, ...init }); }); };
  /** One tab is chosen, it has the focus, it alone is in the tab order, and the panel is named after it. */
  const at = (i: number) => {
    const list = tabs(); const n = list.length; const want = (i + n) % n;
    expect(list.map((x) => x.getAttribute('aria-selected'))).toEqual(list.map((_, k) => String(k === want)));
    expect(list.map((x) => x.tabIndex)).toEqual(list.map((_, k) => (k === want ? 0 : -1)));
    expect(document.activeElement).toBe(list[want]);
    const panel = document.querySelector('[role="tabpanel"]')!;
    expect(panel.getAttribute('aria-labelledby')).toBe(list[want].id);
    expect(list[want].getAttribute('aria-controls')).toBe(panel.id);
  };

  it('in Hebrew the left arrow is the next tab; it goes round both ends; Home and End', async () => {
    await show(<AccessPage />);
    tabs()[0].focus(); at(0);
    await press('ArrowLeft'); at(1);
    await press('ArrowRight'); at(0);
    await press('ArrowRight'); at(-1);
    await press('ArrowLeft'); at(0);
    await press('End'); at(-1);
    await press('Home'); at(0);
    expect(document.querySelector('[role="tablist"]')!.getAttribute('aria-label')).toBe('הרשאות');
  });

  it('a row drawn left to right: the right arrow is the next tab, and a browser shortcut is left alone', async () => {
    const Row = () => {
      const [on, setOn] = useState(0);
      return <div dir="ltr"><div role="tablist" onKeyDown={onTabKeys}>{['a', 'b', 'c'].map((k, i) => (
        <button key={k} role="tab" id={k} aria-selected={on === i} aria-controls="p" tabIndex={on === i ? 0 : -1} onClick={() => setOn(i)}>{k}</button>
      ))}</div><div role="tabpanel" id="p" aria-labelledby={'abc'[on]} /></div>;
    };
    await show(<Row />);
    tabs()[0].focus();
    await press('ArrowRight'); at(1);
    await press('ArrowLeft', { altKey: true }); at(1);
    await press('ArrowLeft'); at(0);
  });
});

describe('the permissions page', () => {
  const FAILS = [[ROLES, 'אנשים'], [ACCESS, 'אנשים'], [ROLES, 'תוכן'], [ACCESS, 'תוכן'], [ROLES, 'יומן'], [ACCESS, 'יומן'], [TABS, 'עמודים'], [ALERTS, 'התראות']] as const;
  // `kept`: an answer from before is still on hand, and the newer read failed.
  it.each(FAILS.flatMap(([path, name]) => [[path, name, false], [path, name, true]] as const))('%s failed, %s (kept: %s): said, only a retry to press', async (path, name, kept) => {
    h.failing = [path]; h.kept = kept;
    await show(<AccessPage />);
    await tab(name);
    expect(text()).toContain(he.loadError.title);
    expect(controls()).toEqual([he.loadError.retry]);
    expect(document.querySelectorAll('input')).toHaveLength(0);
    // By their keys: a line whose words change is still looked for.
    for (const empty of [he.accessPeople.logEmpty, he.accessPeople.recentNone]) expect(text()).not.toContain(empty);
    await act(async () => { fireEvent.click(buttons().find((b) => b.textContent === he.loadError.retry)!); });
    expect(h.asked).toContain(path);
  });

  it('a person\'s page: when the read fails after it opened, only the way back and the retry are left', async () => {
    await show(<AccessPage />);
    await act(async () => { fireEvent.click(buttons().find((b) => b.textContent?.includes('Noa Synthetic'))!); });
    expect(document.querySelectorAll('[role="switch"]').length).toBeGreaterThan(0);
    h.failing = [ROLES]; h.kept = true;
    await act(async () => { again(); });
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(controls()).toEqual(['הרשאות', he.loadError.retry]);
  });

  it('a save that worked, then a read that failed: what the save asked to check is still said', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { h.failing = [ROLES]; h.kept = true; return new Response(JSON.stringify({ ok: true, stravaToCheck: true }), { status: 200 }); }));
    await show(<AccessPage />);
    await act(async () => { fireEvent.click(buttons().find((b) => b.textContent?.includes('Noa Synthetic'))!); });
    await act(async () => { fireEvent.click(document.querySelectorAll('[role="switch"]')[0]); });
    await act(async () => { again(); });
    expect(text()).toContain(he.loadError.title);
    expect(text()).toContain(he.accessPeople.stravaToCheck);
    vi.unstubAllGlobals();
  });

  // A role is a switch, a level of content is one of its buttons.
  it.each(['role', 'level'] as const)('a %s saved on one page and answered after it was left is said with the person\'s name; answered at home, without it', async (what) => {
    const roles = what === 'role' ? ['coach'] : []; // a coach has every level already
    DATA[ROLES] = { people: [{ ...noa, roles }, { ...noa, roles, id: 'd', name: 'Dan Synthetic', email: 'd@x.test' }] };
    DATA[ACCESS] = { grants: { n: { content: { share: 1 } }, d: { content: { share: 1 } } }, log: [] };
    onTestFinished(() => { DATA[ROLES] = { people: [noa] }; DATA[ACCESS] = { grants: {}, log: [] }; vi.unstubAllGlobals(); });
    const open = (name: string) => act(async () => { fireEvent.click(buttons().find((b) => b.textContent?.includes(name))!); });
    const back = () => act(async () => { fireEvent.click(buttons().find((b) => b.textContent === 'הרשאות')!); });
    const press = () => act(async () => { fireEvent.click(what === 'role' ? document.querySelector('[role="switch"]')! : buttons().filter((b) => b.textContent === he.accessPeople.level3).at(-1)!); });
    const says = () => [he.accessPeople.stravaToCheck, what === 'role' ? he.accessPeople.errRetry : he.accessPeople.errTryAgain].map((s) => text().includes(s));
    const named = () => text().includes(`Noa Synthetic: ${he.accessPeople.stravaToCheck}`) || text().includes('Noa Synthetic: לא נשמר');
    for (const [ok, to] of [[true, 'Dan'], [false, 'Dan'], [true, 'the list'], [false, 'the list']] as const) {
      let answer = () => {};
      const ask = vi.fn(() => new Promise<Response>((done) => { answer = () => done(new Response(JSON.stringify(ok ? { ok, stravaToCheck: true } : { error: 'x' }), { status: ok ? 200 : 500 })); }));
      vi.stubGlobal('fetch', ask);
      await show(<AccessPage />);
      await open('Noa Synthetic'); await press();
      expect(ask).toHaveBeenCalledTimes(1);
      await act(async () => { answer(); });
      expect(says()).toEqual([ok, !ok]);
      expect(named()).toBe(false);
      await press();
      expect(ask).toHaveBeenCalledTimes(2);
      await back(); if (to === 'Dan') await open('Dan Synthetic');
      expect(says()).toEqual([false, false]);
      await act(async () => { answer(); });
      expect(says()).toEqual([ok, !ok]);
      expect(named()).toBe(true);
      // Said once: gone with the next page.
      if (to === 'Dan') await back(); else await open('Dan Synthetic');
      expect(says()).toEqual([false, false]);
      cleanup();
    }
  });

  it('read: the people, and no failure', async () => {
    await show(<AccessPage />);
    expect(text()).toContain('Noa Synthetic');
    expect(text()).not.toContain(he.loadError.title);
  });

  it('adding somebody opens a real dialog, with a name, that Escape closes', async () => {
    await show(<AccessPage />);
    await tab('תוכן');
    await act(async () => { fireEvent.click(buttons().find((b) => b.getAttribute('aria-label') === 'הוספה')!); });
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeTruthy());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toContain('·');
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull());
  });
});

describe('screens that loaded for ever', () => {
  const said = async (path: string, node: React.ReactElement) => {
    h.failing = [path];
    await show(node);
    await vi.waitFor(() => expect(text()).toContain(he.loadError.title));
    expect(document.querySelector('.animate-pulse')).toBeNull();
  };
  it('push health', () => said('/api/admin/push-health', <PushHealthPage />));
  it('the coaches board', () => said('/api/academy/coaches', <CoachesBoard members={[]} onSelectMember={() => {}} canManage />));
  it('the coaches sheet', () => said('/api/academy/coaches', <CoachesSheet open onOpenChange={() => {}} members={[]} onSelectMember={() => {}} />));
});
