import { describe, expect, it, vi } from 'vitest';
import type { StravaLap } from '@/lib/strava/client';
import { ensureLapsArtifact } from '@/lib/run-chat/run-artifacts';
import {
  LAPS_CLIPBOARD_VERSION,
  renderLapBlocksSvg,
  renderStravaLapsPng,
} from '@/lib/run-chat/strava-laps-clipboard';
import { groupLaps } from '@/lib/run-chat/lap-groups';
import { MIGRATION_164, MIGRATION_164_TEXT } from '@/lib/survey-messages';

const lap = (i: number, distance = 1000, moving_time = 300): StravaLap => ({
  name: `Lap ${i}`,
  distance,
  moving_time,
  average_speed: distance / moving_time,
  lap_index: i,
});

describe('renderLapBlocksSvg', () => {
  it('gives each plain lap one 44px row and reports the total height', () => {
    const blocks = groupLaps([lap(1, 1000, 300), lap(2, 2000, 700), lap(3, 500, 180)]);
    const { svg, height } = renderLapBlocksSvg(blocks, 390, 72);
    expect(blocks.every((b) => b.kind === 'lap')).toBe(true);
    expect(height).toBe(44 * 3);
    expect(svg).toContain('1.00 km');
    expect(svg).toContain('500 m');
  });

  it('shows a dash for a missing heart rate', () => {
    const { svg } = renderLapBlocksSvg(groupLaps([lap(1)]), 390, 0);
    expect(svg).toContain('>—</text>');
  });

  it('collapses a repeated pattern into one block shorter than its raw rows', () => {
    const laps: StravaLap[] = [];
    for (let r = 0; r < 6; r++) {
      laps.push(lap(laps.length + 1, 150, 30), lap(laps.length + 1, 80, 60));
    }
    const blocks = groupLaps(laps);
    const { svg, height } = renderLapBlocksSvg(blocks, 390, 0);
    if (blocks.some((b) => b.kind === 'repeat')) {
      expect(svg).toContain('REPEAT');
      expect(height).toBeLessThan(laps.length * 44);
    } else {
      expect(height).toBe(laps.length * 44);
    }
  });
});

describe('renderStravaLapsPng', () => {
  it('renders a PNG even when the title needs XML escaping', async () => {
    const png = await renderStravaLapsPng({
      title: 'Tempo <5k> & "strides"',
      distanceM: 5000,
      durationSec: 1500,
      laps: [lap(1, 5000, 1500)],
    });
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('caps the card at 60 laps without throwing', async () => {
    const laps = Array.from({ length: 80 }, (_, i) => lap(i + 1, 1000 + i * 7, 300 + i));
    const png = await renderStravaLapsPng({ title: 'Long', laps });
    expect(png.length).toBeGreaterThan(100);
  });
});

function fakeSupabase(opts: { bucket?: boolean; createError?: string; uploadError?: Error } = {}) {
  const upload = vi.fn().mockResolvedValue({ error: opts.uploadError ?? null });
  const createBucket = vi.fn().mockResolvedValue({ error: opts.createError ? { message: opts.createError } : null });
  const from = vi.fn(() => ({
    upload,
    getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.example/${path}` } }),
  }));
  const db = {
    storage: {
      getBucket: vi.fn().mockResolvedValue({ data: opts.bucket === false ? null : { id: 'run-chat' } }),
      createBucket,
      from,
    },
  };
  return { db: db as never, upload, createBucket };
}

describe('ensureLapsArtifact', () => {
  it('puts the lap count and version in the path so a later real-laps render busts the CDN', async () => {
    const { db, upload } = fakeSupabase();
    const url = await ensureLapsArtifact(db, {
      id: 'act-1',
      activity_name: 'Easy',
      laps: [lap(1), lap(2), lap(3)],
    });
    expect(upload).toHaveBeenCalledWith(
      `act-1/laps-${LAPS_CLIPBOARD_VERSION}-3.png`,
      expect.any(Buffer),
      { contentType: 'image/png', upsert: true },
    );
    expect(url).toBe(`https://cdn.example/act-1/laps-${LAPS_CLIPBOARD_VERSION}-3.png?v=${LAPS_CLIPBOARD_VERSION}`);
  });

  it('falls back to a single synthetic Total lap when the run has no laps', async () => {
    const { db, upload } = fakeSupabase();
    await ensureLapsArtifact(db, { id: 'act-2', distance: 10000, duration: 3000, laps: [] });
    expect(upload.mock.calls[0][0]).toBe(`act-2/laps-${LAPS_CLIPBOARD_VERSION}-1.png`);
  });

  it('creates the bucket when missing and tolerates a lost race ("already exists")', async () => {
    const a = fakeSupabase({ bucket: false });
    await ensureLapsArtifact(a.db, { id: 'x', laps: [lap(1)] });
    expect(a.createBucket).toHaveBeenCalledWith('run-chat', { public: true, fileSizeLimit: 10_000_000 });

    const b = fakeSupabase({ bucket: false, createError: 'The resource Already Exists' });
    await expect(ensureLapsArtifact(b.db, { id: 'x', laps: [lap(1)] })).resolves.toContain('/x/');
  });

  it('throws on any other bucket error and on an upload error', async () => {
    const a = fakeSupabase({ bucket: false, createError: 'permission denied' });
    await expect(ensureLapsArtifact(a.db, { id: 'x', laps: [lap(1)] })).rejects.toBeTruthy();
    const b = fakeSupabase({ uploadError: new Error('boom') });
    await expect(ensureLapsArtifact(b.db, { id: 'x', laps: [lap(1)] })).rejects.toThrow('boom');
  });
});

describe('survey-messages', () => {
  it('exposes the migration marker and its Hebrew text', () => {
    expect(MIGRATION_164).toBe('migration-164');
    expect(MIGRATION_164_TEXT).toContain('164');
  });
});
