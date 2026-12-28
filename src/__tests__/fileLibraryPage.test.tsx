// @vitest-environment happy-dom
/** /dashboard/files (item 136) with the real SWR and a fake network: what is said when the library is closed, not set up or not read, and what is sent when. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { isStaffOnlyPath } from '@/lib/auth/staff-pages';
import { neverPersisted } from '@/lib/swr-persist';
import { PROBLEMS } from '@/components/file-library/client';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ Authorization: 'Bearer t' }), invalidateBearerToken: () => {} }));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/sentry/report-client-fetch', () => ({ reportClientFetchError: () => {} }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { signOut: async () => {} } }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, children, className }: { open: boolean; children: React.ReactNode; className?: string }) => (open ? <div role="dialog" className={className}>{children}</div> : null) }));

const { default: Page } = await import('@/app/(app)/dashboard/files/page');
const { FilesRow } = await import('@/components/file-library/FilesRow');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const F = '/api/admin/files';
const w = he.fileLibrary;
const item = (id: string, over: object = {}) => ({ id, kind: 'file', name: `${id}.png`, ext: 'png', size: 2048, preview: 'image', pinned: false, createdAt: '2026-12-27T08:00:00Z', by: 'Boss', trashedAt: null, ...over });
const folder = (id: string, over: object = {}) => item(id, { kind: 'folder', name: id, ext: null, size: null, preview: null, ...over });
type Answer = { status?: number; body?: unknown } | 'lost';
let net: Record<string, Answer | Answer[]>; let calls: Array<{ at: string; body?: any }>; let puts: Array<{ url: string; type: string; file: File }>; let putStatus: number;

beforeEach(() => {
  calls = []; puts = []; putStatus = 200; resetFeatureCache();
  net = { 'GET /api/auth/me': { body: { role: 'admin' } }, [`GET ${F}`]: { body: { path: [], items: [folder('brand', { pinned: true, name: 'מותג' }), item('logo'), item('mark', { name: 'mark.svg', ext: 'svg', preview: null })] } } };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const at = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ at, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const n = net[at]; const a = Array.isArray(n) ? (n.length > 1 ? n.shift()! : n[0]) : n;
    if (a === 'lost') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(a?.body ?? {}), { status: a ? a.status ?? 200 : 500 });
  });
  vi.stubGlobal('XMLHttpRequest', class {
    upload: Record<string, unknown> = {}; status = 0; onload = () => {}; onerror = () => {}; url = ''; type = '';
    open(_m: string, url: string) { this.url = url; }
    setRequestHeader(_n: string, v: string) { this.type = v; }
    send(file: File) { puts.push({ url: this.url, type: this.type, file }); this.status = putStatus; setTimeout(() => (putStatus ? this.onload() : this.onerror()), 0); }
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (what: React.ReactNode, locale: 'he' | 'en' = 'he') => render(
  <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false, dedupingInterval: 0 }}>
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{what}</NextIntlClientProvider>
  </SWRConfig>,
);
const show = async () => { wrap(<Page />); await screen.findByText('logo.png'); };
const row = (id: string) => document.querySelector(`[data-item="${id}"]`) as HTMLElement;
const menu = (id: string) => fireEvent.click(within(row(id)).getAllByRole('button')[1]);
const made = (at: string) => calls.filter((c) => c.at === at);
const pick = (...files: File[]) => act(async () => { fireEvent.change(screen.getByTestId('picker'), { target: { files } }); });
const png = (name = 'new.png') => new File(['abc'], name);

describe('who and when', () => {
  it('a coach is told it is for admins, and nothing is asked for', async () => {
    net['GET /api/auth/me'] = { body: { role: 'coach' } };
    wrap(<Page />);
    await screen.findByText(he.staffOnly.adminTitle);
    expect(calls.some((c) => c.at.includes(F))).toBe(false);
    expect(isStaffOnlyPath('/dashboard/files')).toBe(true); expect(neverPersisted(`${F}?folder=x`)).toBe(true);
  });
  it.each([
    ['off', { status: 404, body: { error: 'Not found', code: 'not_found' } }, w.notOpen], ['its folder is gone', { status: 404, body: { code: 'folder_gone' } }, w.folderGone], ['not set up', { status: 503, body: { code: 'not_set_up' } }, w.notSetUp],
    ['not read', { status: 503, body: { error: 'x', code: 'unavailable' } }, w.loadFailed], ['refused', { status: 403, body: {} }, he.staffOnly.adminTitle],
  ])('%s: said, and never as an empty library', async (_n, a, words) => {
    net[`GET ${F}`] = a; wrap(<Page />);
    await screen.findByText(words); expect(screen.queryByText(w.empty)).toBeNull();
  });
  it('the row in the management page: only with the switch', async () => {
    net['GET /api/features/me'] = { body: { features: {} } };
    const { container, unmount } = wrap(<FilesRow />);
    await waitFor(() => expect(calls.length).toBe(1)); expect(container.textContent).toBe('');
    unmount(); resetFeatureCache(); net['GET /api/features/me'] = { body: { features: { file_library: true } } };
    wrap(<FilesRow />); expect((await screen.findByText(w.title)).closest('a')!.getAttribute('href')).toBe('/dashboard/files');
  });
});

describe('sending', () => {
  it('straight to storage with the type the server named, then the check, then the list again', async () => {
    await show();
    net[`POST ${F}/upload`] = { body: { id: 'n1', url: 'https://store/put/1', contentType: 'image/png' } }; net[`POST ${F}/n1/confirm`] = { body: { item: item('n1') } };
    const before = made(`GET ${F}`).length;
    await pick(png());
    await waitFor(() => expect(made(`POST ${F}/n1/confirm`)).toHaveLength(1));
    expect(made(`POST ${F}/upload`)[0].body).toEqual({ name: 'new.png', size: 3, parentId: null });
    expect(puts).toMatchObject([{ url: 'https://store/put/1', type: 'image/png' }]);
    await waitFor(() => expect(made(`GET ${F}`).length).toBeGreaterThan(before)); expect(screen.queryByText('new.png')).toBeNull();
  });
  it('a type that is not on the list: said here, nothing sent, no second try offered', async () => {
    await show(); await pick(png('run.exe'));
    await screen.findByText(w.problem_bad_type); expect(made(`POST ${F}/upload`)).toEqual([]); expect(screen.queryByText(w.retry)).toBeNull();
  });
  it('no answer to the check: a second try only checks, it does not send again', async () => {
    await show();
    net[`POST ${F}/upload`] = { body: { id: 'n1', url: 'https://store/put/1', contentType: 'image/png' } }; net[`POST ${F}/n1/confirm`] = ['lost', { body: { item: item('n1') } }];
    await pick(png()); await screen.findByText(w.problem_unsure);
    fireEvent.click(screen.getByText(w.retry));
    await waitFor(() => expect(screen.queryByText('new.png')).toBeNull()); expect(puts).toHaveLength(1); expect(made(`POST ${F}/upload`)).toHaveLength(1);
  });
  it('the line broke on the way: said, and a second try sends again', async () => {
    await show(); putStatus = 0;
    net[`POST ${F}/upload`] = { body: { id: 'n1', url: 'https://store/put/1', contentType: 'image/png' } }; net[`POST ${F}/n1/confirm`] = { body: { item: item('n1') } };
    await pick(png()); await screen.findByText(w.problem_failed); expect(made(`POST ${F}/n1/confirm`)).toEqual([]);
    putStatus = 200; fireEvent.click(screen.getByText(w.retry));
    await waitFor(() => expect(screen.queryByText('new.png')).toBeNull()); expect(puts).toHaveLength(2);
  });
  it('dropped on the page', async () => {
    await show(); net[`POST ${F}/upload`] = { status: 409, body: { code: 'folder_gone' } };
    await act(async () => { fireEvent.drop(screen.getByTestId('drop'), { dataTransfer: { types: ['Files'], files: [png('drop.png')] } }); });
    await screen.findByText(w.problem_folder_gone);
  });
});

describe('the list', () => {
  it('an image is drawn from its link; an SVG is only downloaded', async () => {
    await show(); net[`GET ${F}/logo/link?view=1`] = { body: { url: 'https://store/get/1' } };
    fireEvent.click(within(row('logo')).getAllByRole('button')[0]);
    await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toBe('https://store/get/1'));
    fireEvent.click(within(row('mark')).getAllByRole('button')[0]);
    await screen.findByText(w.noView); expect(document.querySelector('img')).toBeNull(); expect(calls.some((c) => c.at.includes('/mark/link'))).toBe(false);
  });
  it('to the trash, and back with one press', async () => {
    await show(); net[`PATCH ${F}/logo`] = { body: { item: item('logo') } };
    menu('logo'); fireEvent.click(screen.getByText(w.toTrash));
    fireEvent.click(await screen.findByText(w.undo));
    await screen.findByText(w.restored.replace('{name}', 'logo.png'));
    expect(made(`PATCH ${F}/logo`).map((c) => c.body)).toEqual([{ action: 'trash' }, { action: 'restore' }]);
  });
  it('the brand folder: no move, no trash', async () => {
    await show(); menu('brand');
    expect(screen.getByText(w.rename)).toBeTruthy(); expect(screen.queryByText(w.toTrash)).toBeNull(); expect(screen.queryByText(w.move)).toBeNull();
  });
  it('a move: not offered into itself or what is in it', async () => {
    net[`GET ${F}`] = { body: { path: [], items: [folder('a'), item('logo')] } };
    net[`GET ${F}/folders`] = { body: { folders: [{ id: 'a', path: [{ id: 'a', name: 'a' }] }, { id: 'b', path: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }] }, { id: 'c', path: [{ id: 'c', name: 'c' }] }] } };
    net[`PATCH ${F}/a`] = { status: 409, body: { code: 'changed' } };
    await show(); menu('a'); fireEvent.click(screen.getByText(w.move));
    const c = await screen.findByText('c'); expect(within(screen.getByRole('dialog')).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(c); await screen.findByText(w.problem_changed);
    expect(made(`PATCH ${F}/a`)[0].body).toEqual({ action: 'move', to: 'c' });
  });
  it('a folder, its way back, a search and the trash each ask for their own', async () => {
    net[`GET ${F}?folder=brand`] = { body: { path: [{ id: 'brand', name: 'מותג' }], items: [] } }; net[`GET ${F}?q=lo`] = { body: { items: [item('hit', { where: ['מותג'] })], more: false } }; net[`GET ${F}?trash=1`] = { body: { items: [item('old', { trashedAt: '2026-12-27T09:00:00Z', where: [] })] } };
    await show(); fireEvent.click(within(row('brand')).getAllByRole('button')[0]);
    await screen.findByText(w.empty); fireEvent.click(screen.getByText(w.all)); await screen.findByText('logo.png');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lo' } }); await screen.findByText('hit.png');
    fireEvent.click(screen.getByText(w.clear)); fireEvent.click(await screen.findByText(w.trash)); await screen.findByText('old.png'); expect(screen.getByText(w.restore)).toBeTruthy();
  });
});

describe('nothing of it in the analytics', () => {
  it('the page, and each of its sheets on its own', async () => {
    net[`GET ${F}/folders`] = { body: { folders: [] } }; net[`GET ${F}/logo/link?view=1`] = { body: { url: 'https://store/get/1' } };
    await show(); const kept = () => screen.getByRole('dialog').classList.contains('ph-no-capture');
    expect(row('logo').closest('.ph-no-capture')).toBeTruthy(); expect(screen.getByText(w.title).closest('.ph-no-capture')).toBeTruthy();
    menu('logo'); expect(kept()).toBe(true);
    fireEvent.click(screen.getByText(w.rename)); expect(kept()).toBe(true);
    menu('logo'); fireEvent.click(screen.getByText(w.move)); expect(kept()).toBe(true);
    fireEvent.click(within(row('logo')).getAllByRole('button')[0]); expect(kept()).toBe(true);
    fireEvent.click(screen.getByText(w.newFolder)); expect(kept()).toBe(true);
  });
  it('the real sheet puts the class around its title and its content', async () => {
    const { SheetDrawer } = await vi.importActual<typeof import('@/components/ui/SheetDrawer')>('@/components/ui/SheetDrawer');
    wrap(<SheetDrawer open onOpenChange={() => {}} title="the name" className="ph-no-capture"><a href="https://store/get/1">the link</a></SheetDrawer>);
    for (const x of ['the name', 'the link']) expect((await screen.findByText(x)).closest('.ph-no-capture'), x).toBeTruthy();
  });
  it('the analytics in the lock file leaves out what is inside the class: clicks', async () => {
    const { autocapturePropertiesForElement } = await import('posthog-js/lib/src/autocapture.js' as string);
    document.body.innerHTML = '<div class="ph-no-capture"><p><a id="in" href="https://store/get/1">x</a></p></div><a id="out" href="https://store/get/1">x</a>';
    // The fake document's own attribute list can't be walked the way the analytics does it.
    for (const el of document.querySelectorAll('*')) Object.defineProperty(el, 'attributes', { value: el.getAttributeNames().map((name) => ({ name, value: el.getAttribute(name) })), configurable: true });
    const ask = (id: string) => autocapturePropertiesForElement(document.getElementById(id), { e: new Event('click'), maskAllElementAttributes: false, maskAllText: false, elementAttributeIgnoreList: [], elementsChainAsString: true });
    expect(ask('in')).toEqual({ props: {}, explicitNoCapture: true }); expect(JSON.stringify(ask('out').props)).toContain('store/get/1');
    for (const el of document.querySelectorAll('*')) delete (el as unknown as { attributes?: unknown }).attributes;
    document.body.innerHTML = '';
  });
});

it('every problem has words in both languages', () => {
  for (const m of [he.fileLibrary, en.fileLibrary] as Array<Record<string, string>>) for (const p of PROBLEMS) expect(m[`problem_${p}`], p).toBeTruthy();
});
