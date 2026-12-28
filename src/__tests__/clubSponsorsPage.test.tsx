// @vitest-environment happy-dom
/** /dashboard/sponsors (item 138) with the real SWR and a fake network. Invented names. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { isStaffOnlyPath } from '@/lib/auth/staff-pages';
import { neverPersisted } from '@/lib/swr-persist';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ Authorization: 'Bearer t' }), invalidateBearerToken: () => {} }));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/sentry/report-client-fetch', () => ({ reportClientFetchError: () => {} }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { signOut: async () => {} } }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, children, className, onOpenChange }: { open: boolean; children: React.ReactNode; className?: string; onOpenChange: (v: boolean) => void }) => (open ? <div role="dialog" className={className}><button onClick={() => onOpenChange(false)}>swipe</button>{children}</div> : null) }));

const { default: Page } = await import('@/app/(app)/dashboard/sponsors/page');
const { SponsorsRow } = await import('@/components/sponsors/SponsorsRow');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const S = '/api/admin/sponsors'; const w = he.clubSponsors;
/** As the server writes them, with microseconds: they go back letter for letter. */
const V1 = '2026-12-27T07:30:00.123456+00:00'; const V2 = '2026-12-27T07:36:00.654321+00:00'; const V3 = '2026-12-27T07:40:00.000001+00:00';
const newer = (over: object) => ({ status: 409, body: { error: 'changed', code: 'changed', sponsor: one({ updatedAt: V2, ...over }) } });
const texts = (over: object) => ({ core: 'core text', packs: '', academy: '', new: '', ...over });
const one = (over: object = {}) => ({ id: 's1', name: 'Blue Shoes', kind: 'gear', open: true, signed: false, sortOrder: 1, logoUrl: null, benefits: { core: 'core text', packs: '', academy: '', new: '' }, updatedAt: V1, updatedBy: 'Boss', inPerks: false, ...over });
type Answer = { status?: number; body?: unknown } | 'lost';
let net: Record<string, Answer | Answer[]>; let calls: Array<{ at: string; body?: any }>; let puts: string[];
beforeEach(() => {
  calls = []; puts = []; resetFeatureCache();
  net = { 'GET /api/auth/me': { body: { role: 'admin' } }, [`GET ${S}`]: { body: { sponsors: [one()] } } };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const at = `${init?.method ?? 'GET'} ${url}`; calls.push({ at, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const n = net[at]; const a = Array.isArray(n) ? (n.length > 1 ? n.shift()! : n[0]) : n;
    if (a === 'lost') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(a?.body ?? {}), { status: a ? a.status ?? 200 : 500 });
  });
  vi.stubGlobal('XMLHttpRequest', class { upload = {}; status = 200; onload = () => {}; url = ''; open(_m: string, u: string) { this.url = u; } setRequestHeader() {} send() { puts.push(this.url); setTimeout(() => this.onload(), 0); } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const wrap = (what: React.ReactNode) => render(<SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false, dedupingInterval: 0 }}><NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{what}</NextIntlClientProvider></SWRConfig>);
const show = async () => { wrap(<Page />); await screen.findByText('Blue Shoes'); };
const sent = (at: string) => calls.filter((c) => c.at === at).map((c) => c.body);
const row = () => document.querySelector('[data-sponsor="s1"]') as HTMLElement;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('a coach is told it is for admins, and nothing is asked for', async () => {
  net['GET /api/auth/me'] = { body: { role: 'coach' } }; wrap(<Page />);
  await screen.findByText(he.staffOnly.adminTitle); expect(calls.some((c) => c.at.includes(S))).toBe(false);
  expect(isStaffOnlyPath('/dashboard/sponsors')).toBe(true); expect(neverPersisted(S)).toBe(true); expect(neverPersisted('/api/sponsors/benefits')).toBe(true);
});
it.each([['off', { status: 404, body: { code: 'not_found' } }, w.notOpen], ['not set up', { status: 503, body: { code: 'not_set_up' } }, w.notSetUp], ['not read', { status: 503, body: { code: 'unavailable' } }, w.loadFailed]])('%s: said, and never as an empty list', async (_n, a, words) => {
  net[`GET ${S}`] = a; wrap(<Page />); await screen.findByText(words); expect(screen.queryByText(w.empty)).toBeNull();
});
it('the row in the management page: only with the switch', async () => {
  net['GET /api/features/me'] = { body: { features: {} } }; const { container, unmount } = wrap(<SponsorsRow />);
  await waitFor(() => expect(calls.length).toBe(1)); expect(container.textContent).toBe(''); unmount(); resetFeatureCache();
  net['GET /api/features/me'] = { body: { features: { club_sponsors: true } } }; wrap(<SponsorsRow />);
  expect((await screen.findByText(w.title)).closest('a')!.getAttribute('href')).toBe('/dashboard/sponsors');
});

describe('open and closed', () => {
  it('one tap closes, one tap takes it back', async () => {
    net[`PATCH ${S}/s1`] = [{ body: { sponsor: one({ open: false, updatedAt: V2 }) } }, { body: { sponsor: one() } }];
    await show(); fireEvent.click(within(row()).getByRole('switch'));
    fireEvent.click(await screen.findByText(w.undo)); await screen.findByText(w.opened.replace('{name}', 'Blue Shoes'));
    expect(sent(`PATCH ${S}/s1`)).toEqual([{ open: false, ifUpdatedAt: V1 }, { open: true, ifUpdatedAt: V2 }]); expect(within(row()).getByRole('switch').getAttribute('aria-checked')).toBe('true');
  });
  it('refused: said, and the switch is where it was', async () => {
    net[`PATCH ${S}/s1`] = { status: 503, body: { code: 'unavailable' } };
    await show(); fireEvent.click(within(row()).getByRole('switch')); await screen.findByText(w.problem_failed);
    expect(within(row()).getByRole('switch').getAttribute('aria-checked')).toBe('true'); expect(screen.queryByText(w.undo)).toBeNull();
  });
});

describe('the form', () => {
  it('a new one: a name is enough, and a second try after no answer has the same id', async () => {
    net[`POST ${S}`] = ['lost', { body: { sponsor: one({ id: 's2', name: 'Green Bar', open: false }) } }];
    await show(); fireEvent.click(screen.getByText(w.add)); expect((screen.getByText(w.save) as HTMLButtonElement).disabled).toBe(true);
    type(w.name, ' Green Bar '); fireEvent.click(screen.getByText(w.save)); await screen.findByText(w.problem_unsure);
    fireEvent.click(screen.getByText(w.save)); await screen.findByText(w.saved.replace('{name}', 'Green Bar'));
    const [a, b] = sent(`POST ${S}`); expect(a).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: 'Green Bar' }); expect(b).toEqual(a); expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.getByText('Green Bar')).toBeTruthy();
  });
  it('an edit sends only what was changed', async () => {
    net[`PATCH ${S}/s1`] = { body: { sponsor: one({ kind: null }) } };
    await show(); fireEvent.click(within(row()).getAllByRole('button')[0]); type(w.who_packs, 'packs text'); fireEvent.click(screen.getByRole('button', { name: w.kind_gear })); fireEvent.click(screen.getByText(w.save));
    await waitFor(() => expect(sent(`PATCH ${S}/s1`)).toEqual([{ kind: null, benefits: { packs: 'packs text' }, ifUpdatedAt: V1 }]));
  });
  it('closed by a swipe: what was typed is still there, and only until it is saved', async () => {
    net[`PATCH ${S}/s1`] = { body: { sponsor: one({ name: 'Other' }) } };
    await show(); const open = () => fireEvent.click(within(row()).getAllByRole('button')[0]);
    open(); type(w.name, 'Other'); fireEvent.click(screen.getByText('swipe')); expect(screen.queryByRole('dialog')).toBeNull();
    open(); expect(screen.getByText(w.kept)).toBeTruthy(); expect((screen.getByLabelText(w.name) as HTMLInputElement).value).toBe('Other');
    fireEvent.click(screen.getByText(w.save)); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); open(); expect(screen.queryByText(w.kept)).toBeNull();
  });
  it('kept while somebody else changed the sponsor: only what was typed here goes out', async () => {
    net[`GET ${S}`] = { body: { sponsors: [one()] } };
    net[`PATCH ${S}/s1`] = [{ body: { sponsor: one({ open: false, kind: 'benefit', signed: true, sortOrder: 9, benefits: { core: 'their text', packs: 'theirs too', academy: '', new: '' } }) } }, { body: { sponsor: one() } }];
    await show(); const open = () => fireEvent.click(within(row()).getAllByRole('button')[0]);
    open(); type(w.who_academy, 'mine'); fireEvent.click(screen.getByText('swipe'));
    fireEvent.click(within(row()).getByRole('switch')); await screen.findByText('their text'); // the answer brings the other admin's changes
    open(); expect(screen.getByText(w.kept)).toBeTruthy(); fireEvent.click(screen.getByText(w.save));
    await waitFor(() => expect(sent(`PATCH ${S}/s1`)[1]).toEqual({ benefits: { academy: 'mine' }, ifUpdatedAt: V1 }));
  });
  it('nothing can be typed while a save runs, and it opens again when the save failed', async () => {
    let answer = (_: Response) => {}; const before = fetch;
    await show(); fireEvent.click(within(row()).getAllByRole('button')[0]); type(w.name, 'Other');
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method === 'PATCH' ? new Promise<Response>((r) => { answer = r; }) : before(url, init)));
    const closed = () => (screen.getByLabelText(w.name) as HTMLInputElement).matches('fieldset[disabled] input') && (screen.getByLabelText(w.who_core) as HTMLElement).closest('fieldset')!.disabled;
    expect(closed()).toBe(false); fireEvent.click(screen.getByText(w.save)); await screen.findByText(w.saving); expect(closed()).toBe(true);
    await waitFor(() => expect(answer.length).toBe(1)); await act(async () => { answer(new Response('{}', { status: 503 })); });
    await screen.findByText(w.problem_failed); expect(closed()).toBe(false); expect((screen.getByLabelText(w.name) as HTMLInputElement).value).toBe('Other');
  });
  it('a logo goes straight to storage and is saved with the form; another type is not sent', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x' }));
    net[`POST ${S}/logo`] = { body: { logo: 'L.png', url: 'https://store/put/L', contentType: 'image/png' } }; net[`PATCH ${S}/s1`] = { body: { sponsor: one() } };
    await show(); fireEvent.click(within(row()).getAllByRole('button')[0]);
    const pick = (n: string) => act(async () => { fireEvent.change(screen.getByTestId('logo'), { target: { files: [new File(['abc'], n)] } }); });
    await pick('a.svg'); expect(screen.getByText(w.problem_bad_type)).toBeTruthy(); expect(sent(`POST ${S}/logo`)).toEqual([]);
    await pick('a.png'); await waitFor(() => expect((screen.getByText(w.save) as HTMLButtonElement).disabled).toBe(false)); expect(puts).toEqual(['https://store/put/L']);
    fireEvent.click(screen.getByText(w.save)); await waitFor(() => expect(sent(`PATCH ${S}/s1`)).toEqual([{ logo: 'L.png', ifUpdatedAt: V1 }]));
  });
  it('nothing of it in the analytics: the page and its sheet', async () => {
    await show(); expect(row().closest('.ph-no-capture')).toBeTruthy(); fireEvent.click(screen.getByText(w.add)); expect(screen.getByRole('dialog').classList.contains('ph-no-capture')).toBe(true);
  });
});

describe('somebody saved it meanwhile', () => {
  const at = `PATCH ${S}/s1`; const open = () => fireEvent.click(within(row()).getAllByRole('button')[0]);
  const save = () => fireEvent.click(screen.getByText(w.save)); const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const savedLine = w.saved.replace('{name}', 'Blue Shoes');

  it('the switch: again over the new version, and at most twice', async () => {
    net[at] = [newer({ name: 'Red Shoes' }), { body: { sponsor: one({ name: 'Red Shoes', open: false, updatedAt: V3 }) } }];
    await show(); fireEvent.click(within(row()).getByRole('switch')); await screen.findByText(w.closed.replace('{name}', 'Red Shoes'));
    expect(sent(at)).toEqual([{ open: false, ifUpdatedAt: V1 }, { open: false, ifUpdatedAt: V2 }]);
    calls = []; net[at] = newer({ open: false }); fireEvent.click(within(row()).getByRole('switch')); await screen.findByText(w.problem_changed);
    expect(sent(at)).toHaveLength(3); expect(screen.queryByText(w.undo)).toBeNull();
  });
  it('the switch: closed by somebody else already is closed, with nothing more sent', async () => {
    net[at] = newer({ open: false }); await show(); fireEvent.click(within(row()).getByRole('switch'));
    await screen.findByText(w.closed.replace('{name}', 'Blue Shoes')); expect(sent(at)).toHaveLength(1);
  });
  it('another field: taken, and saved again by itself without it', async () => {
    net[at] = [newer({ name: 'Red Shoes', benefits: texts({ packs: 'theirs' }) }), { body: { sponsor: one({ benefits: texts({ core: 'mine', packs: 'theirs' }), updatedAt: V3 }) } }];
    await show(); open(); type(w.who_core, 'mine'); save(); await screen.findByText(savedLine); await closed();
    expect(sent(at)).toEqual([{ benefits: { core: 'mine' }, ifUpdatedAt: V1 }, { benefits: { core: 'mine' }, ifUpdatedAt: V2 }]);
  });
  it('another field, every time: two more tries, then said, and what was typed is there', async () => {
    net[at] = newer({ sortOrder: 7 }); await show(); open(); type(w.who_core, 'mine'); save(); await screen.findByText(w.problem_changed);
    expect(sent(at)).toHaveLength(3); expect((screen.getByLabelText(w.who_core) as HTMLTextAreaElement).value).toBe('mine'); expect(screen.queryByText(savedLine)).toBeNull();
  });
  it('the same field: both are shown and nothing more is sent, until "what I wrote"', async () => {
    net[at] = [newer({ benefits: texts({ core: 'theirs' }) }), { body: { sponsor: one({ benefits: texts({ core: 'mine' }), updatedAt: V3 }) } }];
    await show(); open(); type(w.who_core, 'mine'); type(w.who_packs, 'packs mine'); save(); await screen.findByText(w.clash_core);
    const box = document.querySelector('[data-clash="core"]')!; expect(box.textContent).toContain('mine'); expect(box.textContent).toContain('theirs'); expect(box.textContent).toContain('9:36'); expect(box.textContent).toContain('Boss');
    expect(sent(at)).toHaveLength(1); expect(screen.queryByText(savedLine)).toBeNull(); expect((screen.getByLabelText(w.who_packs) as HTMLTextAreaElement).value).toBe('packs mine');
    fireEvent.submit(document.querySelector('form')!); expect(sent(at)).toHaveLength(1); // Enter chooses nothing
    fireEvent.click(screen.getByText(w.saveMine)); await closed(); expect(sent(at)[1]).toEqual({ benefits: { core: 'mine', packs: 'packs mine' }, ifUpdatedAt: V2 });
  });
  it('the same field, "what was saved": only that one is theirs, the rest of the typing stays', async () => {
    net[at] = [newer({ benefits: texts({ core: 'theirs' }) }), { body: { sponsor: one({ updatedAt: V3 }) } }];
    await show(); open(); type(w.who_core, 'mine'); type(w.who_packs, 'packs mine'); save(); fireEvent.click(await screen.findByText(w.keepTheirs));
    expect((screen.getByLabelText(w.who_core) as HTMLTextAreaElement).value).toBe('theirs'); expect(sent(at)).toHaveLength(1);
    save(); await closed(); expect(sent(at)[1]).toEqual({ benefits: { packs: 'packs mine' }, ifUpdatedAt: V2 });
  });
  it('closed by a swipe before a choice: the same question is there again', async () => {
    net[at] = newer({ name: 'Theirs' }); await show(); open(); type(w.name, 'Mine'); save(); await screen.findByText(w.clash_name);
    fireEvent.click(screen.getByText('swipe')); open(); expect(screen.getByText(w.clash_name)).toBeTruthy(); expect(document.querySelector('[data-clash="name"]')!.textContent).toContain('Mine');
  });
  it('the very same change is saved already: said, and not sent twice', async () => {
    net[at] = newer({ benefits: texts({ core: 'mine' }) }); await show(); open(); type(w.who_core, 'mine'); save(); await screen.findByText(savedLine); expect(sent(at)).toHaveLength(1);
  });
  it('our own save that got no answer is not somebody else', async () => {
    net[at] = ['lost', newer({ benefits: texts({ core: 'first' }) }), { body: { sponsor: one({ updatedAt: V3 }) } }];
    await show(); open(); type(w.who_core, 'first'); save(); await screen.findByText(w.problem_unsure); type(w.who_core, 'second'); save(); await closed();
    expect(sent(at)[2]).toEqual({ benefits: { core: 'second' }, ifUpdatedAt: V2 });
  });
  it('typed back after no answer: the old text goes out, it may have been written over', async () => {
    net[at] = ['lost', { body: { sponsor: one({ updatedAt: V3 }) } }];
    await show(); open(); type(w.who_core, 'first'); save(); await screen.findByText(w.problem_unsure); type(w.who_core, 'core text'); save(); await closed();
    expect(sent(at)[1]).toEqual({ benefits: { core: 'core text' }, ifUpdatedAt: V1 });
  });
  it('a new one, with no answer, and then a text is taken out: the second try clears it', async () => {
    net[`POST ${S}`] = ['lost', { body: { sponsor: one({ id: 's2', name: 'Green Bar' }) } }];
    await show(); fireEvent.click(screen.getByText(w.add)); type(w.name, 'Green Bar'); type(w.who_core, 'gift'); save(); await screen.findByText(w.problem_unsure);
    type(w.who_core, ''); save(); await closed(); expect(sent(`POST ${S}`)[1]).toEqual({ id: expect.any(String), name: 'Green Bar', benefits: { core: '' } });
  });
  it('a logo under a new link is the same logo, and one that is taken off goes out also when the link is missing', async () => {
    const link = (key: string, n: number) => `https://store/sign/${key}.png?token=${n}`;
    net[`GET ${S}`] = { body: { sponsors: [one({ logoUrl: link('a', 1) })] } };
    net[at] = [newer({ logoUrl: link('a', 2), kind: null }), newer({ logoUrl: null }), { body: { sponsor: one({ updatedAt: V3 }) } }];
    await show(); open(); fireEvent.click(screen.getByText(w.dropLogo)); save(); await closed();
    expect(sent(at)).toEqual([{ logo: null, ifUpdatedAt: V1 }, { logo: null, ifUpdatedAt: V2 }, { logo: null, ifUpdatedAt: V2 }]);
  });
  it('a 409 about the logo, or one with no sponsor in it, is not taken for a newer version', async () => {
    net[at] = [{ status: 409, body: { code: 'not_uploaded' } }, { status: 409, body: { code: 'changed' } }];
    await show(); open(); type(w.name, 'Other'); save(); await screen.findByText(w.problem_not_uploaded); save(); await screen.findByText(w.problem_changed); expect(sent(at)).toHaveLength(2);
  });
  it('English has every line of it', async () => {
    const en = (await import('../../messages/en.json')).default.clubSponsors as Record<string, string>; expect(Object.keys(en).sort()).toEqual(Object.keys(w).sort());
  });
});
