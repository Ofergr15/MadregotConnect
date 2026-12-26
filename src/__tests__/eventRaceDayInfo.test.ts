import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Events v2 block `race_day_info` (migration 403) — the native Valencia v4 · מידע cards that had no source: start
 * corrals / waves, bag drop, trip contacts. Contacts leave the server with FIRST NAMES ONLY, whatever was stored.
 * GET /api/events/{id} is held to the iOS contract `events.detail`.
 */

let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () =>
    caller ? { denied: null, caller } : { denied: NextResponse.json({ error: 'no' }, { status: 401 }), caller: {} },
}));
let tables: Record<string, unknown[]> = {};
function chain(table: string): any {
  const p: any = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res: any, rej: any) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(res, rej);
      if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: (tables[table] ?? [])[0] ?? null, error: null });
      return () => p;
    },
  });
  return p;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => chain(t) }) }));

const { BLOCK_KINDS, normaliseBlocks, sanitiseRaceDayInfo, visibleBlocks, firstNameOnly, cleanPhone, RACE_DAY_INFO_LIMITS } =
  await import('@/lib/events/lifecycle');
const one = await import('@/app/api/events/[id]/route');

const member = { athleteId: 'a1', isStaff: false, isSuperUser: false };
const params = { params: Promise.resolve({ id: 'vlc' }) };
const authed = (url: string) => new Request(url, { headers: { authorization: 'Bearer x' } });

const stored = {
  corrals: '  Waves 08:15–09:35 by target time; corral on the bib  ',
  bagDrop: 'Bag drop at the Ciudad de las Artes, closes 07:45',
  contacts: [
    { name: 'דנה כהן', role: 'Head coach', phone: '+34 600 123 456' },
    { firstName: 'Itai Levi', role: null, phone: 'call me' },
    { role: 'no name' },
    'junk',
  ],
  secret: 'not a field',
};

beforeEach(() => {
  caller = null;
  tables = {
    events: [{ id: 'vlc', kind: 'race', name: 'Valencia', date: '2026-12-06', start_time: '08:15:00', location: 'Plaça',
               lat: 39.46, lng: -0.35, agenda: null, status: 'published', pending: null }],
    event_blocks: [
      { id: 'b1', kind: 'race_day_info', position: 0, enabled: true, config: stored },
      { id: 'b2', kind: 'travel_lodging', position: 1, enabled: true, config: { text: 'Hotel' } },
    ],
  };
});

describe('sanitiseRaceDayInfo', () => {
  it('first names only, trimmed text, a dialable phone or null, unknown keys dropped', () => {
    const s = sanitiseRaceDayInfo(stored);
    expect(s).toEqual({
      corrals: 'Waves 08:15–09:35 by target time; corral on the bib',
      bagDrop: 'Bag drop at the Ciudad de las Artes, closes 07:45',
      contacts: [
        { firstName: 'דנה', role: 'Head coach', phone: '+34 600 123 456' },
        { firstName: 'Itai', role: null, phone: null },
      ],
    });
    expect(JSON.stringify(s)).not.toMatch(/כהן|Levi|secret/);
  });

  it('anything not an object → all empty', () => {
    for (const c of [null, undefined, 'x', 3, []]) expect(sanitiseRaceDayInfo(c)).toEqual({ corrals: null, bagDrop: null, contacts: [] });
  });

  it('caps: text, name, phone length, at most 10 contacts', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ name: `N${i} Surname` }));
    const s = sanitiseRaceDayInfo({ corrals: 'x'.repeat(5000), contacts: many });
    expect(s.corrals).toHaveLength(RACE_DAY_INFO_LIMITS.text);
    expect(s.contacts).toHaveLength(RACE_DAY_INFO_LIMITS.contacts);
    expect(firstNameOnly('A'.repeat(80))).toHaveLength(RACE_DAY_INFO_LIMITS.firstName);
    expect(cleanPhone('+972 50-123-4567')).toBe('+972 50-123-4567');
    expect(cleanPhone('1'.repeat(30))).toBeNull();
    expect(cleanPhone('tel:123')).toBeNull();
    expect(firstNameOnly('   ')).toBeNull();
  });
});

describe('the block on write and on read', () => {
  it('normaliseBlocks keeps the kind and stores the sanitised config', () => {
    const [b] = normaliseBlocks([{ kind: 'race_day_info', config: stored }])!;
    expect(b.kind).toBe('race_day_info');
    expect(b.config).toEqual(sanitiseRaceDayInfo(stored));
  });

  it('visibleBlocks re-sanitises a row stored before this code', () => {
    const out = visibleBlocks([{ kind: 'race_day_info', position: 0, enabled: true, config: stored }], false);
    expect(JSON.stringify(out)).not.toMatch(/כהן|Levi/);
  });

  it('other kinds pass through untouched', () => {
    const cfg = { text: 'דנה כהן' };
    expect(visibleBlocks([{ kind: 'free_text', position: 0, enabled: true, config: cfg }], false)[0].config).toBe(cfg);
  });

  it('the kind list matches migration 403', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/403_event_block_race_day_info.sql'), 'utf8');
    const check = sql.slice(sql.indexOf('CHECK (kind IN'), sql.indexOf('));'));
    const listed = [...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(new Set(listed)).toEqual(new Set(BLOCK_KINDS));
  });
});

describe('GET /api/events/[id] fits events.detail', () => {
  it('member: the race event + blocks, contacts first names only', async () => {
    caller = member;
    const res = await one.GET(authed('http://x/api/events/vlc'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('events.detail', body);
    const info = body.blocks.find((b: any) => b.kind === 'race_day_info');
    expect(info.config.contacts.map((c: any) => c.firstName)).toEqual(['דנה', 'Itai']);
    expect(JSON.stringify(body)).not.toMatch(/כהן|Levi/);
    expect(body.event.schedule.time_zone).toBe('Europe/Madrid');
  });

  it('anonymous: blocks null, still within the contract', async () => {
    const body = await (await one.GET(new Request('http://x/api/events/vlc'), params)).json();
    expect(body.blocks).toBeNull();
    expectIosContract('events.detail', body);
  });
});
