import { beforeEach, describe, expect, it, vi } from 'vitest';

// "Upload a selfie and find all my old photos": backfillAthlete tags still-unidentified faces
// that match a new reference face. It must never touch an already-tagged face, and the number
// it returns (shown to the member as "found N photos") must be what was actually saved.

const h = vi.hoisted(() => ({
  matches: [] as Array<{ faceId: string; similarity: number }>,
  faces: { data: [] as unknown[] | null, error: null as { message: string } | null },
  upsert: { error: null as { message: string } | null },
  calls: { in: [] as unknown[][], isNull: [] as unknown[][], upsert: [] as unknown[][] },
}));

vi.mock('@/lib/rekognition/client', () => ({ searchByFaceId: vi.fn(async () => h.matches) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: () => ({
        in: (...a: unknown[]) => { h.calls.in.push(a); return { is: async (...b: unknown[]) => { h.calls.isNull.push(b); return h.faces; } }; },
      }),
      upsert: async (...a: unknown[]) => { h.calls.upsert.push(a); return h.upsert; },
    }),
  }),
}));

import { backfillAthlete } from '@/lib/photos/backfill';

beforeEach(() => {
  h.matches = [];
  h.faces = { data: [], error: null };
  h.upsert = { error: null };
  h.calls = { in: [], isNull: [], upsert: [] };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('backfillAthlete', () => {
  it('does nothing when the collection has no match', async () => {
    expect(await backfillAthlete('a1', 'ref')).toBe(0);
    expect(h.calls.upsert).toHaveLength(0);
  });

  it('only looks at faces with no athlete yet, and tags them with the match similarity', async () => {
    h.matches = [{ faceId: 'f1', similarity: 97.5 }, { faceId: 'f2', similarity: 91 }];
    h.faces = { data: [{ id: 'r1', athlete_id: null, rekognition_face_id: 'f1' }, { id: 'r2', athlete_id: null, rekognition_face_id: 'f2' }], error: null };
    expect(await backfillAthlete('a1', 'ref')).toBe(2);
    expect(h.calls.isNull[0]).toEqual(['athlete_id', null]);
    expect(h.calls.in[0]).toEqual(['rekognition_face_id', ['f1', 'f2']]);
    expect(h.calls.upsert[0][0]).toEqual([
      { id: 'r1', athlete_id: 'a1', confidence: 97.5, source: 'auto' },
      { id: 'r2', athlete_id: 'a1', confidence: 91, source: 'auto' },
    ]);
  });

  it('returns 0 when the faces read fails or finds nothing', async () => {
    h.matches = [{ faceId: 'f1', similarity: 90 }];
    h.faces = { data: null, error: { message: 'boom' } };
    expect(await backfillAthlete('a1', 'ref')).toBe(0);
    h.faces = { data: [], error: null };
    expect(await backfillAthlete('a1', 'ref')).toBe(0);
    expect(h.calls.upsert).toHaveLength(0);
  });

  it('returns 0, not the row count, when the write fails', async () => {
    h.matches = [{ faceId: 'f1', similarity: 90 }];
    h.faces = { data: [{ id: 'r1', athlete_id: null, rekognition_face_id: 'f1' }], error: null };
    h.upsert = { error: { message: 'write failed' } };
    expect(await backfillAthlete('a1', 'ref')).toBe(0);
  });
});
