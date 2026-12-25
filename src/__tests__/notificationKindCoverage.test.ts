import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TEAMMATE_RUNS,
  KIND_CATEGORY,
  UNMUTED_KINDS,
  isKindMuted,
  readTeammateRuns,
  teammateRunAllowed,
} from '@/lib/notifications/prefs';
import { commentNotice } from '@/lib/feed/notify';
import { KIND_PREVIEW_HE, defaultCatalog } from '@/lib/notifications/default-catalog';

const SRC = path.resolve(__dirname, '..');
const CALL = /\b(notifyAthlete|notifyStaff|sendNotification|sendPushDetailed|sendPushLocalized|persistNotifications)\s*\(/g;

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') files(p, out); }
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

/** The argument list of the call opening at `open` (paren-balanced). */
function args(s: string, open: number): string {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return s.slice(open, i + 1);
  }
  return s.slice(open);
}

/** Every kind literal handed to a sender: `kind: 'x'`, `kind: a ? 'x' : 'y'`, or sendNotification('x', …). */
function sentKinds(): Map<string, string> {
  const found = new Map<string, string>();
  for (const f of files(SRC)) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(CALL)) {
      const a = args(s, (m.index ?? 0) + m[0].length - 1);
      const ks: string[] = [];
      for (const k of a.matchAll(/\bkind:\s*([^,\n}]+)/g)) for (const lit of k[1].matchAll(/['"]([a-z_]+)['"](?!\s*\?)/g)) ks.push(lit[1]);
      const first = a.match(/^\(\s*['"]([a-z_]+)['"]/);
      if (first) ks.push(first[1]);
      for (const k of ks) if (!found.has(k)) found.set(k, path.relative(SRC, f));
    }
  }
  return found;
}

describe('every sent notification kind has a category (or is unmuted on purpose)', () => {
  const sent = sentKinds();

  it('finds the senders', () => {
    expect(sent.size).toBeGreaterThan(60);
    expect(sent.has('meetup_posted')).toBe(true);
    expect(sent.has('academy_message')).toBe(true);
  });

  it('maps every one', () => {
    const unmapped = [...sent].filter(([k]) => !(k in KIND_CATEGORY) && !UNMUTED_KINDS.includes(k)).map(([k, f]) => `${k} (${f})`);
    expect(unmapped).toEqual([]);
  });

  it('never both maps and exempts a kind', () => {
    expect(UNMUTED_KINDS.filter((k) => k in KIND_CATEGORY)).toEqual([]);
  });

  it('a muted teammates switch now keeps meetups out of the badge', () => {
    expect(isKindMuted('meetup_posted', { teammates: false })).toBe(true);
    expect(isKindMuted('academy_message', { coach: false })).toBe(true);
    expect(isKindMuted('payment_reminder', { coach: false, management: false })).toBe(false);
  });
});

describe('a staff comment is the coach, not a teammate', () => {
  it.each(['coach', 'academy_coach', 'admin'])('%s → coach_comment / coach', (role) => {
    expect(commentNotice(role)).toEqual({ kind: 'coach_comment', category: 'coach' });
  });
  it.each(['runner', 'core_runner', null])('%s → comment / teammates', (role) => {
    expect(commentNotice(role)).toEqual({ kind: 'comment', category: 'teammates' });
  });
  it('muting teammates leaves the coach comment on', () => {
    expect(isKindMuted('comment', { teammates: false })).toBe(true);
    expect(isKindMuted('coach_comment', { teammates: false })).toBe(false);
    expect(isKindMuted('coach_comment', { coach: false })).toBe(true);
  });
});

describe('teammate runs: only picked runners by default (owner 15.12)', () => {
  it('a member who never chose gets nobody', () => {
    expect(DEFAULT_TEAMMATE_RUNS).toEqual({ scope: 'picked', picked: [] });
    expect(readTeammateRuns({})).toEqual({ scope: 'picked', picked: [] });
    expect(teammateRunAllowed('r1', {})).toBe(false);
    expect(teammateRunAllowed('r1', null)).toBe(false);
  });
  it('explicit choices are untouched', () => {
    expect(teammateRunAllowed('r1', { teammateRuns: { scope: 'all', picked: [] } })).toBe(true);
    expect(teammateRunAllowed('r1', { teammateRuns: { scope: 'picked', picked: ['r1'] } })).toBe(true);
    expect(teammateRunAllowed('r2', { teammateRuns: { scope: 'picked', picked: ['r1'] } })).toBe(false);
    expect(teammateRunAllowed('r1', { teammateRuns: { scope: 'off', picked: [] } })).toBe(false);
  });
  it('teammates muted still reads as off', () => {
    expect(readTeammateRuns({ teammates: false })).toEqual({ scope: 'off', picked: [] });
  });
});

describe('admin defaults catalog', () => {
  it('has a Hebrew preview for every mapped kind', () => {
    const missing = Object.keys(KIND_CATEGORY).filter((k) => !KIND_PREVIEW_HE[k]?.title);
    expect(missing).toEqual([]);
  });
  it('previews nothing that is not mapped', () => {
    expect(Object.keys(KIND_PREVIEW_HE).filter((k) => !(k in KIND_CATEGORY))).toEqual([]);
  });
  it('lists every mapped kind with its default', () => {
    const rows = defaultCatalog();
    expect(rows.map((r) => r.kind)).toEqual(Object.keys(KIND_CATEGORY));
    const run = rows.find((r) => r.kind === 'kudos_activity')!;
    expect(run.runner).toBe('picked');
    expect(run.staff).toBe('off');
    expect(rows.find((r) => r.kind === 'plan_ready')!.runner).toBe('off');
    expect(rows.find((r) => r.kind === 'coach_message')!.runner).toBe('on');
  });
});
