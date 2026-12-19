import { describe, it, expect } from 'vitest';
import type { ShownNote, WhatsNewRelease } from '@/lib/release-notes';
import {
  ASK_COOLDOWN_MS, STAGE, STARRED_MAX, UPDATE_BOOT_SCRIPT, UPDATING_KEY, UPDATING_TTL_MS, cooldownLeft,
  isMidTyping, landedOnNewBuild, onlyTheWorkerIsOld, readUpdatingNote, seenSlugs, updateContent, writeUpdatingNote,
} from '@/lib/update-flow';

// The edges of lib/update-flow.ts. The main paths, and the checks on the components that
// use it, are in updateFlow.test.ts.

const NOW = Date.parse('2026-01-15T10:00:00Z');

const note = (id: string, featured = false): ShownNote => ({
  id, date: '2026-01-15', kind: 'feature', icon: '⭐', title: id, body: `${id} body`, featured, edited: false,
});
const release = (app_version: string, notes: ShownNote[] = [], id = 1): WhatsNewRelease => ({
  id, released_at: '2026-01-15T02:00:00Z', app_version, notes,
});
const ids = (notes: ShownNote[]) => notes.map(n => n.id);

describe('cooldownLeft', () => {
  it('counts down from the full wait to zero, and stays there', () => {
    expect(cooldownLeft(NOW, NOW)).toBe(ASK_COOLDOWN_MS);
    expect(cooldownLeft(NOW, NOW + ASK_COOLDOWN_MS - 1)).toBe(1);
    expect(cooldownLeft(NOW, NOW + ASK_COOLDOWN_MS)).toBe(0);
    expect(cooldownLeft(NOW, NOW + 10 * ASK_COOLDOWN_MS)).toBe(0);
  });

  it('does not wait when no usable time was stored', () => {
    expect(cooldownLeft(null, NOW)).toBe(0);
    expect(cooldownLeft(0, NOW)).toBe(0);
    expect(cooldownLeft(Number.NaN, NOW)).toBe(0);
    expect(cooldownLeft(Number.POSITIVE_INFINITY, NOW)).toBe(0);
  });

  it('does not wait on a time from a clock that was ahead and got corrected', () => {
    const day = 24 * 60 * 60_000;
    expect(cooldownLeft(NOW + day, NOW)).toBe(0);
    expect(cooldownLeft(NOW + 365 * day, NOW)).toBe(0);
  });

  it('still waits through a few seconds of clock jitter', () => {
    expect(cooldownLeft(NOW + 5_000, NOW)).toBe(ASK_COOLDOWN_MS + 5_000);
    expect(cooldownLeft(NOW + 5_001, NOW)).toBe(0);
  });
});

describe('readUpdatingNote', () => {
  const raw = writeUpdatingNote('1.2.3', STAGE.asked, NOW);

  it('is good up to and including the TTL', () => {
    expect(readUpdatingNote(raw, NOW + UPDATING_TTL_MS)).toEqual({ from: '1.2.3', progress: STAGE.asked, at: NOW });
    expect(readUpdatingNote(raw, NOW + UPDATING_TTL_MS + 1)).toBeNull();
  });

  it('allows five seconds of clock jitter, not more', () => {
    expect(readUpdatingNote(raw, NOW - 5_000)).not.toBeNull();
    expect(readUpdatingNote(raw, NOW - 5_001)).toBeNull();
  });

  it('never starts below zero', () => {
    expect(readUpdatingNote(writeUpdatingNote('1.2.3', -1, NOW), NOW)?.progress).toBe(0);
  });

  it.each([
    ['undefined', undefined],
    ['an empty string', ''],
    ['JSON null', 'null'],
    ['a bare number', '1'],
    ['an array', '[]'],
    ['no time', JSON.stringify({ from: '1.2.3', progress: 0.5 })],
    ['no progress', JSON.stringify({ from: '1.2.3', at: NOW })],
    ['progress as text', JSON.stringify({ from: '1.2.3', at: NOW, progress: '0.5' })],
    ['a NaN progress, which JSON writes as null', writeUpdatingNote('1.2.3', Number.NaN, NOW)],
  ])('ignores %s', (_label, value) => {
    expect(readUpdatingNote(value, NOW)).toBeNull();
  });

  it('keeps only its own fields', () => {
    const extra = JSON.stringify({ from: '1.2.3', progress: 0.5, at: NOW, other: 'x' });
    expect(readUpdatingNote(extra, NOW)).toEqual({ from: '1.2.3', progress: 0.5, at: NOW });
  });
});

describe('landedOnNewBuild', () => {
  it('a rollback is a different build too', () => {
    const n = { from: '1.2.3', progress: 0.7, at: NOW };
    expect(landedOnNewBuild(n, '1.2.2')).toBe(true);
    expect(landedOnNewBuild(n, '1.2.3')).toBe(false);
  });
});

describe('UPDATE_BOOT_SCRIPT, run as the browser runs it', () => {
  const boot = (getItem: (key: string) => string | null) => {
    const classes: string[] = [];
    const doc = { documentElement: { classList: { add: (c: string) => classes.push(c) } } };
    new Function('sessionStorage', 'document', UPDATE_BOOT_SCRIPT)({ getItem }, doc);
    return classes;
  };

  it('covers the page only when the note is there', () => {
    expect(boot(key => (key === UPDATING_KEY ? '{}' : null))).toEqual(['mc-updating']);
    expect(boot(() => null)).toEqual([]);
  });

  it('a storage that throws leaves the page uncovered', () => {
    expect(boot(() => { throw new Error('denied'); })).toEqual([]);
  });
});

describe('updateContent', () => {
  it('has nothing to say for no releases, or only this build and older', () => {
    const empty = { version: null, starred: [], rest: [] };
    expect(updateContent(undefined, '1.2.3')).toEqual(empty);
    expect(updateContent([], '1.2.3')).toEqual(empty);
    expect(updateContent([release('1.2.3', [note('a', true)]), release('1.2.2', [note('b')])], '1.2.3')).toEqual(empty);
  });

  it('names the version of a release that carries no notes', () => {
    expect(updateContent([release('1.2.4')], '1.2.3')).toEqual({ version: '1.2.4', starred: [], rest: [] });
  });

  it('fills the stars from the newest release first, and loses no note', () => {
    const c = updateContent([
      release('1.2.4', [note('old1', true), note('old2', true)], 1),
      release('1.3.0', [note('new1', true), note('plain'), note('new2', true)], 2),
    ], '1.2.3');
    expect(c.version).toBe('1.3.0');
    expect(c.starred).toHaveLength(STARRED_MAX);
    expect(ids(c.starred)).toEqual(['new1', 'new2', 'old1']);
    expect(ids(c.rest)).toEqual(['plain', 'old2']);
  });

  it('leaves the list it was given in its order', () => {
    const releases = [release('1.2.4', [], 1), release('1.2.5', [], 2)];
    updateContent(releases, '1.2.3');
    expect(releases.map(r => r.app_version)).toEqual(['1.2.4', '1.2.5']);
  });
});

describe('onlyTheWorkerIsOld', () => {
  it('a request that never answered is not proof', () => {
    expect(onlyTheWorkerIsOld(undefined, '1.2.3')).toBe(false);
  });

  it('a page ahead of every release has nothing to ask about', () => {
    expect(onlyTheWorkerIsOld([release('1.2.2', [note('a', true)])], '1.2.3')).toBe(true);
  });
});

describe('seenSlugs', () => {
  it('leaves a featured note that only made the list unseen', () => {
    const c = updateContent([release('1.2.4', ['a', 'b', 'c', 'd'].map(id => note(id, true)))], '1.2.3');
    expect(seenSlugs(c)).toEqual(['release:a', 'release:b', 'release:c']);
  });

  it('is empty when nothing was starred', () => {
    expect(seenSlugs({ version: null, starred: [], rest: [note('a')] })).toEqual([]);
  });
});

describe('isMidTyping', () => {
  it.each(['text', 'search', 'email', 'url', 'tel', 'number', 'password', 'EMAIL', '', undefined])(
    'waits for a started input of type %s', type => {
      expect(isMidTyping({ tagName: 'input', type, value: 'x' })).toBe(true);
      expect(isMidTyping({ tagName: 'input', type, value: '  ' })).toBe(false);
    },
  );

  it.each(['checkbox', 'radio', 'range', 'submit', 'date'])('does not wait for an input of type %s', type => {
    expect(isMidTyping({ tagName: 'INPUT', type, value: 'x' })).toBe(false);
  });

  it('does not wait for an empty editable, plain text, or an element that says nothing', () => {
    expect(isMidTyping({ tagName: 'DIV', isContentEditable: true, textContent: ' \n' })).toBe(false);
    expect(isMidTyping({ tagName: 'DIV', isContentEditable: true, textContent: null })).toBe(false);
    expect(isMidTyping({ tagName: 'DIV', textContent: 'hi' })).toBe(false);
    expect(isMidTyping({ tagName: 'TEXTAREA' })).toBe(false);
    expect(isMidTyping({})).toBe(false);
    expect(isMidTyping(undefined)).toBe(false);
  });
});
