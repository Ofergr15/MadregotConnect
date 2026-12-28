// @vitest-environment happy-dom
// The website names the roles an admin chose from, and says so when another admin changed them meanwhile. Synthetic people only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import type { RolePerson } from '@/lib/auth/roles';

const h = vi.hoisted(() => ({ people: [] as unknown[], reads: 0, sent: [] as Array<Record<string, unknown>>, answers: [] as Array<{ status: number; body: unknown }> }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({
    data: key === '/api/admin/roles' ? { people: h.people, migrated: true, storyMigrated: true, canGrantAdmin: true } : key === '/api/admin/access' ? { grants: {}, log: [] } : undefined,
    error: undefined, isLoading: false, mutate: async () => { h.reads += 1; },
  }),
}));
vi.mock('next/navigation', async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ push: () => {}, back: () => {} }) }));
// The real one loads its drawer on demand; what is in it is what counts here.
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
import AccessPage from '@/app/(app)/dashboard/access/page';
import RolesPage from '@/app/(app)/dashboard/roles/page';
import ClaimExistingAccount from '@/components/ClaimExistingAccount';
import { PeopleTab, PersonPage, type G } from '@/components/access/PeopleTab';
import { rolesChangedTo } from '@/lib/auth/roles';

const noa: RolePerson = { id: 'n', name: 'Noa Synthetic', email: 'n@x.test', avatarUrl: null, roles: ['coach'] };
const CHANGED = { status: 409, body: { error: 'roles_changed', code: 'roles_changed', roles: ['coach', 'academy_coach'] } };
const w = he.accessPeople;
const SAID = w.errRolesChanged.replace('{roles}', `${w.role_coach}, ${w.role_academy_coach}`);
const text = () => document.body.textContent ?? '';
const show = async (node: React.ReactElement) => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
};
const tap = async (find: (b: HTMLButtonElement) => boolean) => {
  const b = Array.from(document.querySelectorAll('button')).find(find);
  expect(b).toBeDefined();
  await act(async () => { fireEvent.click(b!); });
};

beforeEach(() => {
  h.people = [noa]; h.reads = 0; h.sent = []; h.answers = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
    h.sent.push(JSON.parse(init?.body ?? '{}'));
    const a = h.answers.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the person page (permissions)', () => {
  it('sends the roles it showed, says what they are now, and reads again', async () => {
    h.answers = [CHANGED];
    const changed = vi.fn();
    await show(<PersonPage p={noa} grants={{} as G} log={[]} busy={false} onBack={() => {}} onChanged={changed} onSetLevel={() => {}} />);
    await tap((b) => b.textContent?.trim() === w.role_academy_manager);
    await vi.waitFor(() => expect(text()).toContain(SAID));
    expect(h.sent[0]).toMatchObject({ roles: ['coach', 'academy_manager'], seenRoles: ['coach'] });
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it('sends only the switch that was moved, so another admin\'s change to the others stays', async () => {
    await show(<PersonPage p={noa} grants={{} as G} log={[]} busy={false} onBack={() => {}} onChanged={() => {}} onSetLevel={() => {}} />);
    await tap((b) => b.getAttribute('aria-label') === w.sw_share_label);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({ athleteId: 'n', roles: ['coach'], seenRoles: ['coach'], coreRunner: false, storyEditor: true });
  });
});

describe('a Strava that was on the account before the role', () => {
  const page = () => show(<PersonPage p={noa} grants={{} as G} log={[]} busy={false} onBack={() => {}} onChanged={() => {}} onSetLevel={() => {}} />);
  const give = () => tap((b) => b.textContent?.trim() === w.role_academy_manager);
  it('is said on the page after the save, and only when the server says so', async () => {
    h.answers = [{ status: 200, body: { success: true, stravaToCheck: true } }, { status: 200, body: { success: true } }];
    await page(); await give();
    await vi.waitFor(() => expect(text()).toContain(w.stravaToCheck));
    await give();
    await vi.waitFor(() => expect(text()).not.toContain(w.stravaToCheck));
  });
  it('is said when somebody is added to a group too', async () => {
    h.answers = [{ status: 200, body: { success: true, stravaToCheck: true } }];
    await show(<PeopleTab people={[noa]} grants={{} as G} onOpen={() => {}} onChanged={() => {}} />);
    await tap((b) => b.textContent?.trim() === w.viewGroup);
    await tap((b) => b.getAttribute('aria-label') === w.addTo.replace('{group}', w.group_academy_manager_title));
    await tap((b) => !!b.textContent?.includes('Noa Synthetic') && b.className.includes('min-h-[48px]'));
    await vi.waitFor(() => expect(text()).toContain(w.stravaToCheck));
  });
});

describe('the same line for what is given beside a role', () => {
  const checked = { status: 200, body: { grants: {}, stravaToCheck: true } };
  const runner = { ...noa, roles: [] };
  const line = () => vi.waitFor(() => expect(text()).toContain(w.stravaToCheck));
  it('ordering for others, on the person page', async () => {
    h.answers = [checked];
    await show(<PersonPage p={runner} grants={{} as G} log={[]} busy={false} onBack={() => {}} onChanged={() => {}} onSetLevel={() => {}} />);
    await tap((b) => b.getAttribute('aria-label') === w.sw_podium_label);
    await line();
  });
  it('a content level: on the person page, gone with the next change', async () => {
    h.people = [{ ...runner, coreRunner: true }]; h.answers = [checked, { status: 200, body: { grants: {} } }];
    await show(<AccessPage />);
    await tap((b) => !!b.textContent?.includes('Noa Synthetic'));
    const publish = (b: HTMLButtonElement) => b.textContent?.trim() === w.level3;
    await tap(publish);
    await line();
    await tap(publish);
    await vi.waitFor(() => expect(text()).not.toContain(w.stravaToCheck));
  });
  it('a content level: from the content tab', async () => {
    h.people = [runner]; h.answers = [checked];
    await show(<AccessPage />);
    await tap((b) => b.getAttribute('role') === 'tab' && b.textContent === 'תוכן');
    await tap((b) => b.getAttribute('aria-label') === 'הוספה');
    await tap((b) => !!b.textContent?.includes('Noa Synthetic'));
    await line();
  });
});

it('the claim screen says the code way to everybody, before and after it was sent', async () => {
  await show(<ClaimExistingAccount />);
  await tap((b) => !!b.textContent?.includes(he.claimAccount.prompt));
  expect(text()).toContain('אפשר גם להיכנס עם קוד למייל.');
  await act(async () => { fireEvent.change(document.querySelector('#claim-email')!, { target: { value: 'dana@example.test' } }); });
  h.answers = [{ status: 200, body: { ok: true } }];
  await act(async () => { fireEvent.submit(document.querySelector('form')!); });
  await vi.waitFor(() => expect(text()).toContain(he.claimAccount.sentTitle));
  expect(text()).toContain('אפשר גם להיכנס עם קוד למייל.');
});

describe('the roles screen', () => {
  it('a refused save shows the roles as they are now, and the next one is chosen from them', async () => {
    h.answers = [CHANGED];
    await show(<RolesPage />);
    await tap((b) => !!b.textContent?.includes('Noa Synthetic'));
    const manager = (b: HTMLButtonElement) => b.getAttribute('aria-label') === 'מנהל מדרגות';
    const save = (b: HTMLButtonElement) => b.textContent?.trim() === 'שמירה';
    await tap(manager);
    await tap(save);
    await vi.waitFor(() => expect(text()).toContain(SAID));
    expect(h.sent[0]).toMatchObject({ roles: ['coach'], seenRoles: ['coach'], clubManager: true });
    expect(h.reads).toBe(1);
    await tap(save);
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    // Only what this admin moved: the other admin's academy or sharing switch is not put back.
    for (const sent of h.sent) for (const key of ['academy', 'storyEditor']) expect(sent).not.toHaveProperty(key);
    expect(h.sent[1]).toHaveProperty('coreRunner', false);
    // The other admin's role stays, and so does the switch this admin turned on.
    expect(h.sent[1]).toMatchObject({ roles: ['coach', 'academy_coach'], seenRoles: ['coach', 'academy_coach'], clubManager: true });
  });
});

it('the same person opened again after a save starts from what is saved now', async () => {
  await show(<RolesPage />);
  const row = (b: HTMLButtonElement) => !!b.textContent?.includes('Noa Synthetic');
  const save = (b: HTMLButtonElement) => b.textContent?.trim() === 'שמירה';
  const saveOff = () => Array.from(document.querySelectorAll('button')).find(save)?.disabled;
  const role = (title: string) => (b: HTMLButtonElement) => b.getAttribute('aria-label') === title;
  await tap(row);
  await tap(role('מאמן אקדמיה'));
  h.people = [{ ...noa, roles: ['coach', 'academy_coach'] }];
  await tap(save);
  await vi.waitFor(() => expect(saveOff()).toBeUndefined());
  await tap(row);
  expect(saveOff()).toBe(true);
  await tap(role('מנהל אקדמיה'));
  await tap(save);
  await vi.waitFor(() => expect(h.sent).toHaveLength(2));
  expect(h.sent[1]).toMatchObject({ roles: ['coach', 'academy_coach', 'academy_manager'], seenRoles: ['coach', 'academy_coach'] });
});

it('only `roles_changed` is that answer; an empty list is "no role now"', () => {
  expect(rolesChangedTo(409, { code: 'roles_changed', roles: [] })).toEqual([]);
  expect(rolesChangedTo(409, { error: 'migration_127_required' })).toBeNull();
  expect(rolesChangedTo(200, { code: 'roles_changed', roles: ['coach'] })).toBeNull();
});
