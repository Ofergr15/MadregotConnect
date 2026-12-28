// @vitest-environment happy-dom
// The manager's list of tracks and packs that don't match (`academy_track_from_form`). Synthetic people only.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ on: true, caller: {} as object, rows: [] as unknown[], fail: false, data: undefined as unknown, asked: [] as unknown[] }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => h.on }));
vi.mock('@/lib/features/use-feature', async (o) => ({ ...(await o<object>()), useFeature: () => h.on }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/supabase/paginate', async (o) => ({ ...(await o<object>()), fetchAllRows: async () => { if (h.fail) throw new Error('timeout'); return h.rows; } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/api', () => ({ useApi: (url: unknown) => { h.asked.push(url); return { data: url ? h.data : undefined, mutate: async () => undefined }; } }));
vi.mock('@/components/ui', () => ({ PartialNote: () => null }));
const { GET } = await import('@/app/api/academy/track-packs/route');
const { TrackPacks } = await import('@/components/academy/TrackPacks');

const [MEET, ONLINE] = [{ focus: 'שילוב של תכנית און ליין עם מפגשים פיזיים' }, { focus: 'רק תכנית אימון און ליין ומעקב' }];
const p = (id: string, over: object) => ({ id, name: `Name ${id}`, group_id: null, status: 'active', approved: true, is_academy: true, academy_track: null, academy_intake: null, is_youth: false, role: 'runner', extra_roles: [], ...over });
const get = async () => { const r = await GET(new Request('http://x/api/academy/track-packs')); return { status: r.status, body: await r.json() }; };
beforeEach(() => { Object.assign(h, { on: true, fail: false, asked: [], caller: { athleteId: 'boss', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: false } }); });
afterEach(cleanup);

describe('GET /api/academy/track-packs', () => {
  it('both lists, by the staff\'s choice and else by the form', async () => {
    h.rows = [
      p('a', { academy_track: 'frontal' }), p('b', { academy_intake: MEET }), p('c', { academy_track: 'frontal', group_id: 'g' }),
      p('d', { academy_track: 'online', group_id: 'g' }), p('e', { academy_intake: ONLINE, group_id: 'g' }), p('f', { academy_track: 'online' }),
      p('unknown', {}), p('unknown2', { group_id: 'g' }), p('youth', { academy_track: 'online', group_id: 'g', is_youth: true }), p('u21', { academy_track: 'frontal', role: 'u21' }),
      p('waiting', { academy_track: 'frontal', approved: false }), p('left', { academy_track: 'frontal', status: 'removed' }), p('g', { academy_track: 'frontal', academy_intake: ONLINE, group_id: 'g' }),
    ];
    expect(await get()).toEqual({ status: 200, body: {
      teamsWithoutPack: [{ athleteId: 'a', name: 'Name a', byForm: false }, { athleteId: 'b', name: 'Name b', byForm: true }],
      onlineWithPack: [{ athleteId: 'd', name: 'Name d', byForm: false }, { athleteId: 'e', name: 'Name e', byForm: true }],
    } });
  });
  it('the manager only, the switch, and a failed read is no empty list', async () => {
    h.caller = { athleteId: 'c', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false };
    expect((await get()).status).toBe(403);
    h.caller = { athleteId: 'boss', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: false };
    h.on = false; expect((await get()).status).toBe(404);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.on = true; h.fail = true; expect((await get()).status).toBe(503);
    vi.restoreAllMocks();
  });
});

describe('the list', () => {
  const show = (onSelect = vi.fn()) => { render(<NextIntlClientProvider locale="he" messages={he}><TrackPacks onSelect={onSelect} /></NextIntlClientProvider>); return onSelect; };
  it('counts and names; a name opens the person', () => {
    h.data = { teamsWithoutPack: [{ athleteId: 'a', name: 'Name a', byForm: false }, { athleteId: 'b', name: 'Name b', byForm: true }], onlineWithPack: [] };
    const onSelect = show();
    expect([...document.querySelectorAll('summary')].map((s) => s.textContent)).toEqual(['אקדמיה בדבוקות, בלי דבוקה (2)']);
    fireEvent.click(document.querySelectorAll('li button')[1]);
    expect(onSelect).toHaveBeenCalledWith('b');
    expect(document.querySelectorAll('li')[1].textContent).toContain(he.academyShell.trackByForm);
  });
  it('off, or nothing to say: nothing is drawn, and off asks for nothing', () => {
    h.data = { teamsWithoutPack: [], onlineWithPack: [] }; show();
    expect(document.body.textContent).toBe('');
    cleanup(); h.asked = []; h.on = false; show();
    expect(h.asked).toEqual([null]);
  });
});
