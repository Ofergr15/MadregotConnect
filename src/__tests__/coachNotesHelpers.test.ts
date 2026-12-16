import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/feedback/pain-server', () => ({ callerMaySeePain: vi.fn() }));

import { cleanNoteBody, mayEditNote, shapeNote, NOTE_MAX, mayUseNotes } from '@/lib/coach/notes';
import { callerMaySeePain } from '@/lib/feedback/pain-server';

const caller = (over: Record<string, unknown> = {}) =>
  ({ email: 'c@example.test', isSuperUser: false, canApprove: false, isStaff: true, athleteId: 'coach-1', role: 'coach', roles: ['coach'], ...over }) as never;

describe('cleanNoteBody', () => {
  it('trims and caps', () => {
    expect(cleanNoteBody('  hello  ')).toBe('hello');
    expect(cleanNoteBody('x'.repeat(NOTE_MAX + 50))).toHaveLength(NOTE_MAX);
  });
  it('is null for blank or non-string', () => {
    expect(cleanNoteBody('   ')).toBeNull();
    expect(cleanNoteBody(12)).toBeNull();
    expect(cleanNoteBody(undefined)).toBeNull();
  });
});

describe('mayEditNote', () => {
  it('lets the author edit', () => {
    expect(mayEditNote(caller(), { author_id: 'coach-1' })).toBe(true);
  });
  it('refuses another coach', () => {
    expect(mayEditNote(caller(), { author_id: 'coach-2' })).toBe(false);
  });
  it('lets an admin (role or extra role) or the super user edit anything', () => {
    expect(mayEditNote(caller({ role: 'admin', roles: ['admin'] }), { author_id: 'x' })).toBe(true);
    expect(mayEditNote(caller({ role: 'coach', roles: ['coach', 'admin'] }), { author_id: 'x' })).toBe(true);
    expect(mayEditNote(caller({ isSuperUser: true }), { author_id: 'x' })).toBe(true);
  });
  it('never matches a null author or a caller with no athlete row', () => {
    expect(mayEditNote(caller({ athleteId: null }), { author_id: null })).toBe(false);
    expect(mayEditNote(caller(), { author_id: null })).toBe(false);
  });
  it('falls back to the single role when roles is absent', () => {
    expect(mayEditNote(caller({ role: 'admin', roles: undefined }), { author_id: 'x' })).toBe(true);
  });
});

describe('shapeNote', () => {
  const row = { id: 'n1', athlete_id: 'a1', author_id: 'coach-1', body: 'b', created_at: '2026-12-01T00:00:00Z', edited_at: null };
  it('names the author and flags editability', () => {
    expect(shapeNote(row, new Map([['coach-1', 'Dana']]), caller())).toEqual({
      id: 'n1', athleteId: 'a1', body: 'b', createdAt: row.created_at, editedAt: null,
      authorId: 'coach-1', authorName: 'Dana', canEdit: true,
    });
  });
  it('gives a null name for an unknown or missing author', () => {
    expect(shapeNote(row, new Map(), caller()).authorName).toBeNull();
    expect(shapeNote({ ...row, author_id: null }, new Map(), caller()).authorName).toBeNull();
  });
});

describe('mayUseNotes', () => {
  it('never lets staff read notes about themselves, without asking the pain scope', async () => {
    vi.mocked(callerMaySeePain).mockClear();
    expect(await mayUseNotes({} as never, caller({ athleteId: 'a1' }), 'a1')).toBe(false);
    expect(callerMaySeePain).not.toHaveBeenCalled();
  });
  it('follows the pain-report scope for anyone else', async () => {
    vi.mocked(callerMaySeePain).mockResolvedValueOnce('staff' as never);
    expect(await mayUseNotes({} as never, caller(), 'a2')).toBe(true);
    vi.mocked(callerMaySeePain).mockResolvedValueOnce('self' as never);
    expect(await mayUseNotes({} as never, caller(), 'a2')).toBe(false);
    vi.mocked(callerMaySeePain).mockResolvedValueOnce(null as never);
    expect(await mayUseNotes({} as never, caller(), 'a2')).toBe(false);
  });
});
