import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));

import { timeFromName, trustedNameTime, exifToIso, mvhdTime, textDateTime, headerTime } from '@/lib/photos/video-time';

const QT_EPOCH = 2_082_844_800;
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const tag = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** moov box holding one mvhd (version 0) with the given QuickTime seconds. */
function moovWithMvhd(qtSecs: number, version = 0): Uint8Array {
  const body = version === 1
    ? [1, 0, 0, 0, ...be32(0), ...be32(qtSecs)]
    : [0, 0, 0, 0, ...be32(qtSecs)];
  const mvhd = [...be32(8 + body.length), ...tag('mvhd'), ...body];
  return new Uint8Array([...be32(8 + mvhd.length), ...tag('moov'), ...mvhd]);
}

describe('timeFromName', () => {
  it('reads an Israel wall-clock time (winter, UTC+2) from a camera name', () => {
    expect(timeFromName('PXL_20261216_083517123.mp4')).toBe('2026-12-16T06:35:17.000Z');
  });
  it('uses summer time (UTC+3) in July', () => {
    expect(timeFromName('VID_20260715_120000.mp4')).toBe('2026-07-15T09:00:00.000Z');
  });
  it('returns null with no date, or an impossible one', () => {
    expect(timeFromName('holiday.mp4')).toBeNull();
    expect(timeFromName(null)).toBeNull();
    expect(timeFromName(undefined)).toBeNull();
    expect(timeFromName('IMG_20261340_080000.jpg')).toBeNull();
    expect(timeFromName('IMG_20261216_250000.jpg')).toBeNull();
  });
});

describe('trustedNameTime', () => {
  it('distrusts an Insta360 export name', () => {
    expect(trustedNameTime('VID_20261023_091420_00_125.mp4')).toBeNull();
  });
  it('trusts other names', () => {
    expect(trustedNameTime('PXL_20261016_083517123.mp4')).not.toBeNull();
  });
});

describe('exifToIso', () => {
  it('converts the EXIF wall clock', () => {
    expect(exifToIso('2026:12:16 08:35:17')).toBe('2026-12-16T06:35:17.000Z');
  });
  it('falls back to Date.parse for ISO strings', () => {
    expect(exifToIso('2026-12-16T06:35:17Z')).toBe('2026-12-16T06:35:17.000Z');
  });
  it('returns null for empty or garbage', () => {
    expect(exifToIso('')).toBeNull();
    expect(exifToIso(null)).toBeNull();
    expect(exifToIso('not a date')).toBeNull();
  });
});

describe('mvhdTime', () => {
  const unix = Date.UTC(2026, 9, 23, 5, 3, 27) / 1000;
  it('reads a version-0 creation time', () => {
    expect(mvhdTime(moovWithMvhd(unix + QT_EPOCH))).toBe('2026-10-23T05:03:27.000Z');
  });
  it('reads a version-1 (64-bit) creation time', () => {
    expect(mvhdTime(moovWithMvhd(unix + QT_EPOCH, 1))).toBe('2026-10-23T05:03:27.000Z');
  });
  it('treats a camera with no clock (0) as no time', () => {
    expect(mvhdTime(moovWithMvhd(0))).toBeNull();
  });
  it('returns null when there is no mvhd, and does not loop on a zero-size box', () => {
    expect(mvhdTime(new Uint8Array([...be32(8), ...tag('moov')]))).toBeNull();
    expect(mvhdTime(new Uint8Array([...be32(16), ...tag('moov'), ...be32(0), ...tag('free')]))).toBeNull();
  });
});

describe('textDateTime', () => {
  const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
  it('reads the camera text date as Israel wall clock', () => {
    expect(textDateTime(bytes('xx2026-10-23 05:03:27 +0000yy'))).toBe('2026-10-23T02:03:27.000Z');
  });
  it('returns null for none or an invalid one', () => {
    expect(textDateTime(bytes('nothing here'))).toBeNull();
    expect(textDateTime(bytes('2026-13-23 05:03:27'))).toBeNull();
  });
});

describe('headerTime', () => {
  const unix = Date.UTC(2026, 9, 23, 5, 3, 27) / 1000;
  const file = (() => {
    const ftyp = [...be32(16), ...tag('ftyp'), ...tag('qt  '), ...be32(0)];
    const mdat = [...be32(40), ...tag('mdat'), ...new Array(32).fill(0)];
    return new Uint8Array([...ftyp, ...mdat, ...moovWithMvhd(unix + QT_EPOCH)]);
  })();
  const reader = (f: Uint8Array) => async (s: number, l: number) => (s >= f.length ? null : f.slice(s, s + l));

  it('walks past the media to a trailing moov', async () => {
    expect(await headerTime(reader(file))).toBe('2026-10-23T05:03:27.000Z');
  });
  it('returns null when the reader has nothing', async () => {
    expect(await headerTime(async () => null)).toBeNull();
  });
  it('returns null on a to-end-of-file box with no moov', async () => {
    const f = new Uint8Array([...be32(0), ...tag('mdat'), ...new Array(16).fill(0)]);
    expect(await headerTime(reader(f))).toBeNull();
  });
});
