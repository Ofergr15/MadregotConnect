// The build of the app, kept at the opening: the app alone, one row per build and day, never an error. FIXTURE rows only.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { appBuilds, APP_OPEN_KIND, recordAppOpen, shortBuild } from '@/lib/monitor/app-build';

let broken = false;
const db = createMemoryDb({ fail: (q) => (broken && q.table === 'client_events' ? { message: 'timeout' } : null), schema: {
  client_events: ['id', 'athlete_id', 'kind', 'app_version', 'created_at'], athlete_devices: ['id', 'athlete_id', 'app_version', 'last_seen_at', 'revoked_at'],
} });
const UA = (b: string) => `Madregot/${b} CFNetwork/3826.500.131 Darwin/25.0.0`;
const rows = () => db.tables.client_events as Array<Record<string, unknown>>;
const open = (ua: string | null, now?: Date) => recordAppOpen(db.client as never, 'ana', ua, now);
beforeEach(() => { broken = false; db.tables.client_events = []; db.tables.athlete_devices = []; });

it('keeps the build of the app, with the person and nothing else', async () => {
  await open(UA('64'));
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ kind: APP_OPEN_KIND, athlete_id: 'ana', app_version: '64' });
  expect(JSON.stringify(rows())).not.toMatch(/Darwin|CFNetwork/);
});
it.each(['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'MadregotWidget/63 CFNetwork/1 Darwin/25', 'Madregot/x', '', null])('%s: nothing', async (ua) => {
  await open(ua);
  expect(rows()).toEqual([]);
});
it('the same build again the same day writes nothing; a new build does at once; the same one does after a day', async () => {
  const at = (h: number) => new Date(Date.parse('2027-01-02T08:00:00Z') + h * 3_600_000);
  db.tables.client_events = [{ id: '1', athlete_id: 'ana', kind: APP_OPEN_KIND, app_version: '57', created_at: at(0).toISOString() }];
  await open(UA('57'), at(3)); expect(rows()).toHaveLength(1);
  await open(UA('64'), at(4)); expect(rows()).toHaveLength(2);
  db.tables.client_events = rows().slice(0, 1);
  await open(UA('57'), at(25)); expect(rows()).toHaveLength(2);
});
it('not kept is a line in the log, never an error', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  broken = true;
  await expect(open(UA('64'))).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});
it('an update is seen though the phone registered with the build before, and a revoked phone says nothing', async () => {
  const now = new Date('2027-01-02T12:00:00Z');
  db.tables.client_events = [{ id: '1', athlete_id: 'ana', kind: APP_OPEN_KIND, app_version: '64', created_at: '2027-01-02T09:00:00Z' }];
  db.tables.athlete_devices = [
    { id: 'a', athlete_id: 'ana', app_version: '2.41.506(57)', last_seen_at: '2027-01-02T11:00:00Z', revoked_at: null },
    { id: 'b', athlete_id: 'ben', app_version: '2.41.506(58)', last_seen_at: '2027-01-01T11:00:00Z', revoked_at: null },
    { id: 'c', athlete_id: 'cal', app_version: '2.41.506(58)', last_seen_at: '2027-01-01T11:00:00Z', revoked_at: '2027-01-01T12:00:00Z' },
  ];
  expect(Object.fromEntries(await appBuilds(db.client as never, now))).toEqual({ ana: '64', ben: '58' });
});
it('reads every form a phone registers with, and no other text', () => {
  expect(['2.41.506(55)', '2.41.506 (55)', '2.41.506+55', '2.41.506', '64', "Ben's phone", null].map(shortBuild)).toEqual(['55', '55', '55', '2.41.506', '64', null, null]);
});
