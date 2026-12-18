import { describe, expect, it } from 'vitest';
import {
  applyPick, HISTORY_HREF, isSha, MAIN_SHA_URL, notesUrlAt, releasedIds, releaseEntries,
  shownNotes, splitByApproval, unreleased, unstarredForMembers,
  type NotePick, type ReleaseNote, type ShownNote, type WhatsNewRelease,
} from '@/lib/release-notes';

// Edge cases on synthetic data. The bundled file, the ledger and the release
// workflow are covered in releaseNotes.test.ts.

const note = (id: string, extra: Partial<ReleaseNote> = {}): ReleaseNote => ({
  id, date: '2026-10-01', kind: 'feature', icon: '⚡', title: `t-${id}`, body: `b-${id}`, ...extra,
});
const shown = (id: string, extra: Partial<ShownNote> = {}): ShownNote => ({
  ...note(id), featured: false, edited: false, ...extra,
});
const pick = (id: string, extra: Partial<NotePick> = {}): NotePick => ({
  note_id: id, featured: false, title: null, body: null, ...extra,
});
const release = (released_at: string, notes: ShownNote[], app_version = '2.41.0'): WhatsNewRelease => ({
  id: 1, released_at, app_version, notes,
});
const ids = (list: { id: string }[]) => list.map(n => n.id);

describe('GitHub addresses', () => {
  it('reads the notes file at the given ref, and the head of main', () => {
    const sha = 'a'.repeat(40);
    expect(notesUrlAt(sha)).toBe(
      `https://raw.githubusercontent.com/Ofergr15/MadregotConnect/${sha}/src/content/release-notes.json`);
    expect(MAIN_SHA_URL).toBe('https://api.github.com/repos/Ofergr15/MadregotConnect/commits/main');
  });
});

describe('isSha', () => {
  it('accepts exactly 40 lowercase hex characters', () => {
    expect(isSha('0123456789abcdef0123456789abcdef01234567')).toBe(true);
  });

  it.each([
    ['39 characters', 'a'.repeat(39)],
    ['41 characters', 'a'.repeat(41)],
    ['uppercase', 'A'.repeat(40)],
    ['a non-hex letter', 'g'.repeat(40)],
    ['a trailing newline', `${'a'.repeat(40)}\n`],
    ['an empty string', ''],
    ['null', null],
    ['undefined', undefined],
    ['a number', 1234],
    ['an array holding a sha', ['a'.repeat(40)]],
  ])('refuses %s', (_label, value) => {
    expect(isSha(value)).toBe(false);
  });
});

describe('splitByApproval', () => {
  it('ignores approved ids that are no longer pending', () => {
    const s = splitByApproval([note('a')], { note_ids: ['a', 'gone'] });
    expect(ids(s.approved)).toEqual(['a']);
    expect(s.waiting).toEqual([]);
  });

  it('an approval that carries no notes leaves everything waiting', () => {
    const s = splitByApproval([note('a')], { note_ids: [] });
    expect(s.approved).toEqual([]);
    expect(ids(s.waiting)).toEqual(['a']);
  });

  it('nothing pending splits into nothing', () => {
    expect(splitByApproval([], { note_ids: ['a'] })).toEqual({ approved: [], waiting: [] });
  });
});

describe('releasedIds / unreleased', () => {
  it('merges the releases and counts a repeated id once', () => {
    expect(releasedIds([{ note_ids: ['a', 'b'] }, { note_ids: [] }, { note_ids: ['b', 'c'] }]))
      .toEqual(new Set(['a', 'b', 'c']));
    expect(releasedIds([]).size).toBe(0);
  });

  it('before the first release every note is unreleased, in file order', () => {
    expect(ids(unreleased([note('b'), note('a')], []))).toEqual(['b', 'a']);
  });

  it('is empty once everything went out', () => {
    expect(unreleased([note('a')], [{ note_ids: ['a'] }])).toEqual([]);
  });
});

describe('applyPick', () => {
  it('a note with a clip stars itself, unless the owner says otherwise', () => {
    const clip = note('a', { media: 'a.mp4' });
    expect(applyPick(clip, undefined).featured).toBe(true);
    expect(applyPick(clip, pick('a', { featured: false })).featured).toBe(false);
  });

  it('trims the owner\'s wording, and a body alone counts as an edit', () => {
    expect(applyPick(note('a'), pick('a', { body: '  Mine \n' })))
      .toMatchObject({ title: 't-a', body: 'Mine', edited: true });
  });

  it('a star with no wording is not an edit', () => {
    expect(applyPick(note('a'), pick('a', { featured: true, title: ' ', body: '' })))
      .toMatchObject({ title: 't-a', body: 'b-a', featured: true, edited: false });
  });

  it('does not change the note it was given', () => {
    const original = note('a');
    applyPick(original, pick('a', { title: 'Mine', featured: true }));
    expect(original).toEqual(note('a'));
  });
});

describe('shownNotes', () => {
  it('applies each pick to its own note only', () => {
    const out = shownNotes(['a', 'b'], [note('a'), note('b')],
      [pick('b', { featured: true, title: 'Mine' }), pick('gone', { featured: true })], { staff: false });
    expect(out.map(n => [n.id, n.title, n.featured])).toEqual([['a', 't-a', false], ['b', 'Mine', true]]);
  });

  it('starring a staff note does not show it to members', () => {
    const notes = [note('s', { audience: 'staff' })];
    const picks = [pick('s', { featured: true })];
    expect(shownNotes(['s'], notes, picks, { staff: false })).toEqual([]);
    expect(ids(shownNotes(['s'], notes, picks, { staff: true }))).toEqual(['s']);
  });
});

describe('releaseEntries', () => {
  const starred = (extra: Partial<ShownNote> = {}) => shown('a', { featured: true, ...extra });

  it('carries the shown wording in both languages, and links to the history by default', () => {
    const [entry] = releaseEntries([release('2026-10-01T10:00:00Z', [starred({ title: 'Mine' })])], '2.41.0');
    expect(entry).toEqual({
      slug: 'release:a', publishedAt: '2026-10-01', icon: '⚡', href: HISTORY_HREF,
      he: { title: 'Mine', body: 'b-a' }, en: { title: 'Mine', body: 'b-a' },
    });
  });

  it('dates the entry by the Israel day, not the UTC one', () => {
    const day = (at: string) => releaseEntries([release(at, [starred()])], '2.41.0')[0].publishedAt;
    expect(day('2026-10-01T20:59:00Z')).toBe('2026-10-01'); // 23:59, summer time
    expect(day('2026-10-01T21:00:00Z')).toBe('2026-10-02'); // 00:00
    expect(day('2026-12-01T21:59:00Z')).toBe('2026-12-01'); // 23:59, winter time
    expect(day('2026-12-01T22:00:00Z')).toBe('2026-12-02'); // 00:00
  });

  it('compares versions as numbers: 2.41.10 is newer than 2.41.9', () => {
    const r = [release('2026-10-01T10:00:00Z', [starred()], '2.41.10')];
    expect(releaseEntries(r, '2.41.9')).toEqual([]);
    expect(releaseEntries(r, '2.41.10')).toHaveLength(1);
    expect(releaseEntries(r, '2.42.0')).toHaveLength(1);
  });

  it('points at the clip and its still, and copes with a clip that has no still', () => {
    const media = (extra: Partial<ShownNote>) =>
      releaseEntries([release('2026-10-01T10:00:00Z', [starred(extra)])], '2.41.0')[0].media;
    expect(media({ media: 'a.mp4', poster: 'a.jpg' })).toEqual({ src: '/whats-new/a.mp4', poster: '/whats-new/a.jpg' });
    expect(media({ media: 'a.mp4' })).toEqual({ src: '/whats-new/a.mp4', poster: undefined });
    expect(media({ poster: 'a.jpg' })).toBeUndefined();
  });

  it('a day with nothing starred adds no entry', () => {
    expect(releaseEntries([release('2026-10-01T10:00:00Z', [shown('a')])], '2.41.0')).toEqual([]);
    expect(releaseEntries([], '2.41.0')).toEqual([]);
  });
});

describe('unstarredForMembers', () => {
  it('never starred: every member note waits, and since is null', () => {
    const r = unstarredForMembers([
      release('2026-10-02T10:00:00Z', [shown('b'), shown('s', { audience: 'staff' })]),
      release('2026-10-01T10:00:00Z', [shown('a')]),
    ]);
    expect(ids(r.notes)).toEqual(['b', 'a']);
    expect(r.since).toBeNull();
  });

  it('takes the newest star whatever order the releases come in', () => {
    const r = unstarredForMembers([
      release('2026-10-01T10:00:00Z', [shown('a', { featured: true })]),
      release('2026-10-03T10:00:00Z', [shown('c')]),
      release('2026-10-02T10:00:00Z', [shown('b', { featured: true })]),
    ]);
    expect(ids(r.notes)).toEqual(['c']);
    expect(r.since).toBe('2026-10-02T10:00:00Z');
  });

  it('a starred staff-only note does not count as members being told', () => {
    const r = unstarredForMembers([
      release('2026-10-03T10:00:00Z', [shown('s', { featured: true, audience: 'staff' })]),
      release('2026-10-02T10:00:00Z', [shown('b')]),
      release('2026-10-01T10:00:00Z', [shown('a', { featured: true })]),
    ]);
    expect(ids(r.notes)).toEqual(['b']);
    expect(r.since).toBe('2026-10-01T10:00:00Z');
  });

  it('no releases: nothing waits', () => {
    expect(unstarredForMembers([])).toEqual({ notes: [], since: null });
  });
});
