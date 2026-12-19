import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_NOTES } from '@/lib/release-notes-bundled';
import { shownNotes, unreleased, type ReleaseNote } from '@/lib/release-notes';

// BUNDLED_NOTES is `notesJson as ReleaseNote[]`: the cast means typecheck never looks at what
// the file really holds, so the shape is checked here. Unique ids, title length, pages and
// clip files are covered by releaseNotes.test.ts and whatsNewClips.test.ts.

const JSON_PATH = '@/content/release-notes.json';

/** What is wrong with one note, checked at run time. */
function problems(n: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ['id', 'date', 'kind', 'icon', 'title', 'body']) {
    if (typeof n[k] !== 'string' || !(n[k] as string).trim()) out.push(`${k} missing`);
  }
  for (const k of ['href', 'media', 'poster']) {
    if (k in n && (typeof n[k] !== 'string' || !n[k])) out.push(`${k} not a string`);
  }
  // Readers only ask `=== 'staff'`, so a mistyped audience ('Staff', 'admin') would show a
  // staff note to every member. 'all' is not in the type but some notes say it, and it
  // behaves the same as leaving audience out.
  if ('audience' in n && n.audience !== 'staff' && n.audience !== 'all') out.push('audience');
  if (n.kind !== 'feature' && n.kind !== 'fix') out.push('kind');
  const d = new Date(`${n.date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== n.date) out.push('date');
  if (n.poster && !n.media) out.push('poster without media');
  const known = ['id', 'date', 'kind', 'icon', 'title', 'body', 'audience', 'href', 'media', 'poster'];
  for (const k of Object.keys(n)) if (!known.includes(k)) out.push(`unknown key ${k}`);
  return out;
}

const synthetic = (id: string, extra: Partial<ReleaseNote> = {}): ReleaseNote => ({
  id, date: '2026-01-02', kind: 'feature', icon: '⚡', title: `t-${id}`, body: `b-${id}`, ...extra,
});

describe('BUNDLED_NOTES: the real file', () => {
  it('is a non-empty list', () => {
    expect(Array.isArray(BUNDLED_NOTES)).toBe(true);
    expect(BUNDLED_NOTES.length).toBeGreaterThan(0);
  });

  it('every note has the fields its readers rely on', () => {
    const bad = BUNDLED_NOTES
      .map(n => ({ id: n.id, problems: problems(n as unknown as Record<string, unknown>) }))
      .filter(x => x.problems.length);
    expect(bad).toEqual([]);
  });
});

describe('the shape check itself', () => {
  it('accepts a minimal and a full note', () => {
    expect(problems({ ...synthetic('a') })).toEqual([]);
    expect(problems({ ...synthetic('a', { audience: 'staff', href: '/feed', media: 'a.mp4', poster: 'a.jpg' }) })).toEqual([]);
  });

  it.each([
    [{ title: ' ' }, 'title missing'],
    [{ audience: 'Staff' }, 'audience'],
    [{ kind: 'chore' }, 'kind'],
    [{ date: '2026-02-30' }, 'date'],
    [{ date: '2.1.2026' }, 'date'],
    [{ poster: 'a.jpg' }, 'poster without media'],
    [{ link: '/feed' }, 'unknown key link'],
  ])('rejects %j', (extra, problem) => {
    expect(problems({ ...synthetic('a'), ...extra })).toEqual([problem]);
  });
});

describe('BUNDLED_NOTES: synthetic files', () => {
  afterEach(() => {
    vi.doUnmock(JSON_PATH);
    vi.resetModules();
  });

  async function load(notes: ReleaseNote[]) {
    vi.resetModules();
    vi.doMock(JSON_PATH, () => ({ default: notes }));
    return (await import('@/lib/release-notes-bundled')).BUNDLED_NOTES;
  }

  it('hands the file over as it is: same order, optional fields kept', async () => {
    const notes = [synthetic('b', { audience: 'staff', href: '/feed' }), synthetic('a', { media: 'a.mp4' })];
    expect(await load(notes)).toEqual(notes);
  });

  it('an empty file is an empty list, and nothing is waiting for release', async () => {
    const got = await load([]);
    expect(got).toEqual([]);
    expect(unreleased(got, [])).toEqual([]);
  });

  it('feeds the release helpers: only new notes wait, staff notes stay with staff', async () => {
    const got = await load([synthetic('new'), synthetic('tool', { audience: 'staff' }), synthetic('old')]);
    const ids = unreleased(got, [{ note_ids: ['old'] }]).map(n => n.id);
    expect(ids).toEqual(['new', 'tool']);
    expect(shownNotes(ids, got, [], { staff: false }).map(n => n.id)).toEqual(['new']);
    expect(shownNotes(ids, got, [], { staff: true }).map(n => n.id)).toEqual(['new', 'tool']);
  });
});
