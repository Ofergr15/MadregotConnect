import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

// Focused unit tests for every export of src/lib/view-as-person.ts (the client
// half of "view as this person"). viewAsClientOverlay.test.ts covers the main
// flow; this file adds the edge cases: malformed storage, the recents cap, the
// write classifier's boundaries, Request inputs, beacons, idempotent install, and
// keys that only look like overlay keys because they live on Object.prototype.
//
// Node has no DOM, so the browser globals the module touches are stood up by hand
// before it is imported (it installs its overlay at import time). Synthetic data only.

class FakeStorage {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
}
const local = new FakeStorage();
const session = new FakeStorage();
const sent: Array<{ url: string; method: string; headers: Headers }> = [];
const events: Array<{ type: string; detail?: unknown }> = [];
const beacons: string[] = [];
const assigned: string[] = [];

const nativeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method || (input instanceof Request ? input.method : 'GET');
  sent.push({ url, method, headers: new Headers(init?.headers) });
  return new Response('{}', { status: 200 });
});

vi.stubGlobal('Storage', FakeStorage);
vi.stubGlobal('window', {
  localStorage: local,
  sessionStorage: session,
  location: {
    href: 'https://club.example/dashboard/people?tab=all',
    origin: 'https://club.example',
    pathname: '/dashboard/people',
    search: '?tab=all',
    assign: (u: string) => assigned.push(u),
  },
  fetch: nativeFetch,
  dispatchEvent: (e: Event) => {
    events.push({ type: e.type, detail: (e as CustomEvent).detail });
    return true;
  },
});
vi.stubGlobal('navigator', {
  sendBeacon: (url: string | URL) => { beacons.push(String(url)); return true; },
});
// CustomEvent exists on Node 22; keep the stub explicit so the test does not depend on it.
if (typeof CustomEvent === 'undefined') {
  vi.stubGlobal('CustomEvent', class extends Event {
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) { super(type); this.detail = init?.detail; }
  });
}

const mod = await import('@/lib/view-as-person');
const {
  RECENT_KEY,
  VIEW_AS_BLOCKED_EVENT,
  getViewedPerson,
  isViewingPerson,
  readRecentPeople,
  startViewingAs,
  clearViewedPerson,
  stopViewingAs,
  openViewAsChooser,
  useViewAsReadOnly,
  announceReadOnly,
  viewAsWriteDisposition,
  installViewAsOverlay,
} = mod;
const w = globalThis.window as unknown as { fetch: typeof fetch };
const nav = globalThis.navigator as unknown as { sendBeacon: (u: string | URL, d?: BodyInit | null) => boolean };

const PERSON = { id: '00000000-0000-4000-8000-000000000001', name: 'Runner One', tag: 'runner' as const, email: 'one@example.test', groupId: 'grp-1' };
const person = (n: number) => ({ ...PERSON, id: `00000000-0000-4000-8000-00000000000${n}`, name: `Runner ${n}` });

beforeEach(() => {
  sent.length = 0; events.length = 0; assigned.length = 0; beacons.length = 0;
  clearViewedPerson();
  local.removeItem(RECENT_KEY);
  local.setItem('athlete_id', 'ADMIN-ID');
  local.setItem('athlete_email', 'admin@example.test');
});

describe('getViewedPerson / isViewingPerson', () => {
  it('is null when nothing is stored', () => {
    expect(getViewedPerson()).toBeNull();
    expect(isViewingPerson()).toBe(false);
  });

  it('reads the stored person and caches by raw value', () => {
    session.setItem('mc_view_as_person', JSON.stringify(PERSON));
    const a = getViewedPerson();
    expect(a).toEqual(PERSON);
    expect(getViewedPerson()).toBe(a);
    expect(isViewingPerson()).toBe(true);
  });

  it('ignores malformed JSON and wrong shapes', () => {
    session.setItem('mc_view_as_person', '{not json');
    expect(getViewedPerson()).toBeNull();
    session.setItem('mc_view_as_person', JSON.stringify({ id: 42, name: 'x' }));
    expect(getViewedPerson()).toBeNull();
    session.setItem('mc_view_as_person', JSON.stringify({ id: 'a' }));
    expect(getViewedPerson()).toBeNull();
    session.setItem('mc_view_as_person', 'null');
    expect(getViewedPerson()).toBeNull();
  });
});

describe('readRecentPeople', () => {
  it('is empty for missing, malformed or non-array data', () => {
    expect(readRecentPeople()).toEqual([]);
    local.setItem(RECENT_KEY, '{oops');
    expect(readRecentPeople()).toEqual([]);
    local.setItem(RECENT_KEY, JSON.stringify({ id: 'x' }));
    expect(readRecentPeople()).toEqual([]);
  });

  it('drops entries without a string id and caps at five', () => {
    const list = [null, 7, { id: 9 }, ...[1, 2, 3, 4, 5, 6].map((n) => ({ ...person(n), at: n }))];
    local.setItem(RECENT_KEY, JSON.stringify(list));
    expect(readRecentPeople().map((p) => p.name)).toEqual(['Runner 1', 'Runner 2', 'Runner 3', 'Runner 4', 'Runner 5']);
  });
});

describe('startViewingAs / stopViewingAs / clearViewedPerson', () => {
  it('lands on the feed by default, or on the given screen', () => {
    startViewingAs(PERSON);
    startViewingAs(person(2), '/plan');
    expect(assigned).toEqual(['/feed', '/plan']);
    expect(getViewedPerson()?.id).toBe(person(2).id);
  });

  it('keeps at most five recents, newest first, stamped with a time', () => {
    for (const n of [1, 2, 3, 4, 5, 6, 3]) startViewingAs(person(n));
    const recent = readRecentPeople();
    expect(recent.map((p) => p.name)).toEqual(['Runner 3', 'Runner 6', 'Runner 5', 'Runner 4', 'Runner 2']);
    expect(typeof recent[0].at).toBe('number');
  });

  it('stopViewingAs returns to the same screen with its query, or to the given one', () => {
    startViewingAs(PERSON);
    stopViewingAs();
    expect(assigned.at(-1)).toBe('/dashboard/people?tab=all');
    expect(isViewingPerson()).toBe(false);
    startViewingAs(PERSON);
    stopViewingAs('/home');
    expect(assigned.at(-1)).toBe('/home');
  });

  it('clearViewedPerson ends the view without navigating', () => {
    startViewingAs(PERSON);
    const before = assigned.length;
    clearViewedPerson();
    expect(isViewingPerson()).toBe(false);
    expect(assigned).toHaveLength(before);
    expect(local.getItem('athlete_id')).toBe('ADMIN-ID');
  });
});

describe('the storage overlay', () => {
  it('reads absent optional fields as null, and never overlays sessionStorage', () => {
    startViewingAs({ id: 'p-min', name: '', tag: 'runner' });
    expect(local.getItem('athlete_id')).toBe('p-min');
    expect(local.getItem('athlete_name')).toBeNull();
    expect(local.getItem('athlete_email')).toBeNull();
    expect(local.getItem('athlete_group_id')).toBeNull();
    expect(local.getItem('admin_session')).toBeNull();
    session.setItem('athlete_id', 'session-value');
    expect(session.getItem('athlete_id')).toBe('session-value');
    session.removeItem('athlete_id');
  });

  it('leaves keys named like Object.prototype members alone while viewing', () => {
    startViewingAs(PERSON);
    expect(local.getItem('toString')).toBeNull();
    expect(() => local.getItem('__proto__')).not.toThrow();
    local.setItem('constructor', 'kept');
    expect(local.getItem('constructor')).toBe('kept');
    local.removeItem('constructor');
    expect(local.getItem('constructor')).toBeNull();
  });

  it('installViewAsOverlay is idempotent', () => {
    const getItem = Storage.prototype.getItem;
    const fetchFn = w.fetch;
    installViewAsOverlay();
    expect(Storage.prototype.getItem).toBe(getItem);
    expect(w.fetch).toBe(fetchFn);
  });
});

describe('fetch while viewing', () => {
  it('reads a write method from a Request object and keeps it in the browser', async () => {
    startViewingAs(PERSON);
    const res = await w.fetch(new Request('https://club.example/api/feed/like', { method: 'POST' }));
    expect(res.status).toBe(403);
    expect(events.map((e) => e.type)).toEqual([VIEW_AS_BLOCKED_EVENT]);
    expect(sent).toEqual([]);
  });

  it('adds the header to a GET Request object and keeps an explicit one', async () => {
    startViewingAs(PERSON);
    await w.fetch(new Request('https://club.example/api/feed', { headers: { Authorization: 'Bearer t' } }));
    expect(sent[0].headers.get('x-view-as')).toBe(PERSON.id);
    expect(sent[0].headers.get('authorization')).toBe('Bearer t');
    await w.fetch('/api/feed', { headers: { 'x-view-as': 'explicit' } });
    expect(sent[1].headers.get('x-view-as')).toBe('explicit');
  });

  it('every request of a view carries the same view id, and the next view another one', async () => {
    startViewingAs(PERSON);
    await w.fetch('/api/feed'); await w.fetch('/api/auth/me');
    startViewingAs(PERSON);
    await w.fetch('/api/feed');
    const ids = sent.map((s) => s.headers.get('x-view-as-id'));
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('passes same-origin non-/api requests and cross-origin writes straight through', async () => {
    startViewingAs(PERSON);
    await w.fetch('/_next/data/page.json', { method: 'POST' });
    await w.fetch(new URL('https://cdn.example/api/upload'), { method: 'PUT' });
    expect(sent.map((s) => s.method)).toEqual(['POST', 'PUT']);
    expect(sent.every((s) => s.headers.get('x-view-as') === null)).toBe(true);
    expect(events).toEqual([]);
  });

  it('lets the admin auth doors through, but not a write to /api/auth/me', async () => {
    startViewingAs(PERSON);
    await w.fetch('/api/auth/sign-out', { method: 'POST' });
    expect(sent).toHaveLength(1);
    expect((await w.fetch('/api/auth/me', { method: 'PATCH' })).status).toBe(403);
    expect(sent).toHaveLength(1);
  });
});

describe('sendBeacon while viewing', () => {
  it('drops same-origin beacons and keeps cross-origin ones', () => {
    startViewingAs(PERSON);
    expect(nav.sendBeacon('/api/client-events')).toBe(true);
    expect(nav.sendBeacon('https://metrics.example/collect')).toBe(true);
    expect(beacons).toEqual(['https://metrics.example/collect']);
  });

  it('sends every beacon when nobody is viewed', () => {
    nav.sendBeacon('/api/client-events');
    expect(beacons).toEqual(['/api/client-events']);
  });
});

describe('viewAsWriteDisposition', () => {
  it('sends safe methods in any case', () => {
    for (const m of ['GET', 'get', 'HEAD', 'options']) expect(viewAsWriteDisposition('/api/anything', m)).toBe('send');
  });

  it('matches background writes exactly, or by prefix only where the entry ends in a slash', () => {
    expect(viewAsWriteDisposition('/api/client-log', 'post')).toBe('silent');
    expect(viewAsWriteDisposition('/api/client-log/extra', 'POST')).toBe('toast');
    expect(viewAsWriteDisposition('/api/onboarding', 'PUT')).toBe('silent');
    expect(viewAsWriteDisposition('/api/onboarding/step', 'PUT')).toBe('toast');
    expect(viewAsWriteDisposition('/api/push/', 'DELETE')).toBe('silent');
    expect(viewAsWriteDisposition('/api/push', 'DELETE')).toBe('toast');
    expect(viewAsWriteDisposition('/api/garmin/sync-activities', 'POST')).toBe('silent');
  });

  it('treats /api/auth/* as the admin session except /api/auth/me', () => {
    expect(viewAsWriteDisposition('/api/auth/silent-session', 'POST')).toBe('send');
    expect(viewAsWriteDisposition('/api/auth/me', 'DELETE')).toBe('toast');
    expect(viewAsWriteDisposition('/api/authx', 'POST')).toBe('toast');
  });
});

describe('chooser, toast and the read-only hook', () => {
  it('openViewAsChooser opens the person tab by default, or the given one', () => {
    openViewAsChooser();
    openViewAsChooser('role');
    expect(events).toEqual([{ type: 'open-view-as', detail: 'person' }, { type: 'open-view-as', detail: 'role' }]);
  });

  it('announceReadOnly fires the blocked event', () => {
    announceReadOnly();
    expect(events.map((e) => e.type)).toEqual([VIEW_AS_BLOCKED_EVENT]);
  });

  it('useViewAsReadOnly reflects whether somebody is being viewed', () => {
    const Probe = () => createElement('span', null, String(useViewAsReadOnly()));
    expect(renderToString(createElement(Probe))).toContain('false');
    session.setItem('mc_view_as_person', JSON.stringify(PERSON));
    expect(renderToString(createElement(Probe))).toContain('true');
  });
});
