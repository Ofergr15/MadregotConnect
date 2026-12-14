import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Task 336 — the organizer-feed poller checked against a REAL past race (Valencia 2025) and the
 * label/time shapes Spanish timing pages use. docs/race-poller-check.md has the field mapping.
 */
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async () => [],
  sendPushLocalized: async () => ({ sent: 0, byAthlete: {} }),
  persistNotifications: async () => {},
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('no db in this test'); } }));

import { normalizeFeedBody, parseClock, pointFromLabel } from '@/lib/race-live/core';
import { fetchFeed } from '@/lib/race-live/server';

const json = (body: unknown, type = 'application/json') =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': type } });

describe('split labels the way Spanish timing pages write them', () => {
  it('reads decimal distances (comma or dot) as the half and the finish', () => {
    expect(pointFromLabel('21,097 km')).toBe('half');
    expect(pointFromLabel('21.0975K')).toBe('half');
    expect(pointFromLabel('Km 21,1')).toBe('half');
    expect(pointFromLabel('42,195 km')).toBe('finish');
    expect(pointFromLabel('42.195K')).toBe('finish');
  });

  it('keeps the labels that already worked', () => {
    expect(pointFromLabel('5K')).toBe('5k');
    expect(pointFromLabel('Km 5')).toBe('5k');
    expect(pointFromLabel('10 km')).toBe('10k');
    expect(pointFromLabel('20K')).toBe('20k');
    expect(pointFromLabel('21K')).toBe('half');
    expect(pointFromLabel('42K')).toBe('finish');
    expect(pointFromLabel('Media')).toBe('half');
    expect(pointFromLabel('Medio Maratón')).toBe('half');
    expect(pointFromLabel('HM')).toBe('half');
    expect(pointFromLabel('Meta')).toBe('finish');
    expect(pointFromLabel('Salida')).toBe('start');
  });

  it('does not read an intermediate split or an odd distance as a point', () => {
    expect(pointFromLabel('Intermedio 2')).toBeNull();
    expect(pointFromLabel('Intermedia')).toBeNull();
    expect(pointFromLabel('7 km')).toBeNull();
    expect(pointFromLabel('Tiempo oficial')).toBeNull();
  });
});

describe('the real Valencia 2025 result row', () => {
  const html = readFileSync(join(__dirname, 'fixtures/valencia-2025-buscar-row.html'), 'utf8');
  const cells = [...html.matchAll(/<td[^>]*>(?:<a[^>]*>)?([^<]*)/g)].map((m) => m[1].trim());

  it('has the columns the mapping in docs/race-poller-check.md relies on', () => {
    // Pos. oficial, Dorsal, Pos. Cat., Nombre, Tiempo oficial (gun), Tiempo real (chip), Promedio real (min/km), Categoría
    expect(cells).toEqual(['25', '1', '24', 'RUNNER, SAMPLE', '2:08:58', '2:08:58', '3,03', 'M-SENIOR']);
    expect(parseClock(cells[5])).toBe(2 * 3600 + 8 * 60 + 58);
  });

  it('a JSON body with the same fields takes the chip time ("Tiempo real"), never the gun time', () => {
    const [r] = normalizeFeedBody({ dorsal: cells[1], tiempoOficial: '2:10:30', tiempoReal: cells[5] });
    expect(r.bib).toBe('1');
    expect(r.splits.find((s) => s.point === 'finish')?.elapsedSec).toBe(7738);
    // Gun time alone is not a chip time: no finish is invented from it.
    expect(normalizeFeedBody({ dorsal: '1', tiempoOficial: '2:10:30' })[0].splits).toEqual([]);
  });
});

describe('fetchFeed against what a results site really answers', () => {
  it('stops at once with a clear error when the site answers with a web page (Valencia does)', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response('<!DOCTYPE html><html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }); }) as unknown as typeof fetch;
    await expect(fetchFeed('https://example.test/r?bib={bib}', ['1', '2', '3'], fetcher)).rejects.toThrow('feed not JSON (text/html)');
    expect(calls).toBe(1);
  });

  it('accepts JSON served as text/plain', async () => {
    const fetcher = (async () => json({ bib: '7', times: { '10K': '40:00' } }, 'text/plain')) as unknown as typeof fetch;
    const out = await fetchFeed('https://example.test/r?bib={bib}', ['7'], fetcher);
    expect(out.map((r) => r.bib)).toEqual(['7']);
  });

  it('never gives our runner the splits of a different bib returned alone (partial-number search)', async () => {
    // We asked for 812; the site's search answered with 8123 only. Before: "one row = ours".
    const fetcher = (async () => json({ data: [{ dorsal: '8123', splits: { Meta: '2:59:00' } }] })) as unknown as typeof fetch;
    const out = await fetchFeed('https://example.test/r?bib={bib}', ['812'], fetcher);
    expect(out).toEqual([]);
  });

  it('matches our bib with leading zeros among several rows', async () => {
    // race_entries holds "08123"; the feed writes 8123 next to another runner. Before: dropped (raw compare).
    const fetcher = (async () => json({ data: [{ dorsal: '81230', splits: { '5K': '0:20:00' } }, { dorsal: 8123, splits: { '5K': '0:21:00' } }] })) as unknown as typeof fetch;
    const out = await fetchFeed('https://example.test/r?bib={bib}', ['08123'], fetcher);
    expect(out).toHaveLength(1);
    expect(out[0].bib).toBe('8123');
    expect(out[0].splits.find((s) => s.point === '5k')?.elapsedSec).toBe(1260);
  });
});
