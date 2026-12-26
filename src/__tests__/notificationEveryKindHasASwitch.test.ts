import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ALWAYS_SENT_KINDS, isKindMuted, KIND_CATEGORY, OWN_SWITCH_KINDS } from '@/lib/notifications/prefs';

/**
 * B27: whatever a person can be sent, a switch of theirs can stop, except ALWAYS_SENT_KINDS, each with its reason.
 * A new kind with neither fails here.
 */

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { filterByCategory } = await import('@/lib/push');

function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (n === '__tests__' || n === 'node_modules') continue;
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.ts$/.test(n)) out.push(p);
  }
  return out;
}

/** The text of every sender call in a file: from its opening bracket to the one that closes it. */
function calls(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/\b(?:notifyAthletes?|notifyStaff|sendNotification)\(/g)) {
    const from = m.index! + m[0].length;
    let i = from;
    for (let d = 1; i < s.length && d > 0; i++) { if (s[i] === '(') d++; else if (s[i] === ')') d--; }
    out.push(s.slice(from, i));
  }
  return out;
}

const sent = (() => {
  const found = new Map<string, boolean>();
  for (const f of files(join(process.cwd(), 'src'))) {
    const s = readFileSync(f, 'utf8');
    const add = (kind: string, withCategory: boolean) => found.set(kind, (found.get(kind) ?? true) && withCategory);
    for (const c of calls(s)) {
      const withCategory = /\bcategory\b/.test(c);
      const first = /^\s*'([a-z_-]+)'/.exec(c);
      if (first) add(first[1], withCategory);
      for (const m of c.matchAll(/\bkind: (?:[^,\n']*\? )?'([a-z_-]+)'(?: : '([a-z_-]+)')?/g)) for (const k of [m[1], m[2]]) if (k) add(k, withCategory);
    }
    // A kind chosen before the call: `{ kind: 'x', copy: … }`.
    for (const m of s.matchAll(/\{[^{}]*\bkind: '([a-z_-]+)', copy:/g)) add(m[1], false);
  }
  return found;
})();

describe('every kind has a switch, or a reason', () => {
  it('the scan finds the senders', () => {
    expect(sent.size).toBeGreaterThan(50);
    for (const k of ['academy_week_moment', 'academy_coach_added', 'pack_moved', 'push_test', 'event_new']) expect([...sent.keys()]).toContain(k);
  });

  it('nothing is sent past every switch without being on the list', () => {
    // The exact senders hand over a push with its category, built above the call.
    const pushBuiltAbove = ['event_new', 'event_tomorrow', 'event_registration_closing', 'weekly_report', 'feed_post', 'survey_reminder'];
    const loose = [...sent].filter(([k, withCategory]) => !withCategory && !KIND_CATEGORY[k] && !(k in ALWAYS_SENT_KINDS) && !(k in OWN_SWITCH_KINDS) && !pushBuiltAbove.includes(k)).map(([k]) => k);
    expect(loose).toEqual([]);
  });

  it('a kind is in one place only', () => {
    for (const k of [...Object.keys(ALWAYS_SENT_KINDS), ...Object.keys(OWN_SWITCH_KINDS)]) expect(KIND_CATEGORY[k], k).toBeUndefined();
  });
});

const TRAINEE = ['academy_week_moment', 'academy_read_nudge', 'academy_move_in_nudge', 'academy_coach_assigned', 'academy_coach_added'];
const STAFF = ['academy_trainee_assigned', 'academy_trainee_removed', 'academy_coach_role_removed', 'academy_questions_answered', 'academy_goal_set',
  'quality_session', 'session_folder', 'content_draft'];

describe('the kinds that got a switch', () => {
  it('nobody who never touched a switch loses one', () => {
    for (const k of TRAINEE) expect(isKindMuted(k, null), k).toBe(false);
    for (const k of STAFF) {
      expect(isKindMuted(k, null), k).toBe(false);
      expect(isKindMuted(k, null, true, 'coach'), k).toBe(false);
      expect(isKindMuted(k, null, true, 'admin'), k).toBe(false);   // the club's own account
    }
  });

  it('each is stopped by its own switch only', () => {
    for (const k of TRAINEE) { expect(isKindMuted(k, { coach: false }), k).toBe(true); expect(isKindMuted(k, { management: false }), k).toBe(false); }
    for (const k of STAFF) { expect(isKindMuted(k, { management: false }), k).toBe(true); expect(isKindMuted(k, { coach: false }), k).toBe(false); }
  });
});

describe('the send', () => {
  const ME = uid();
  beforeEach(() => {
    db = createMemoryDb({ schema: { athletes: ['id', 'role', 'notification_prefs'] } });
    db.tables.athletes.push({ id: ME, role: 'runner', notification_prefs: { coach: false } });
  });

  it('a muted kind reaches no phone', async () => {
    expect(await filterByCategory([{ athlete_id: ME }], KIND_CATEGORY.academy_week_moment)).toEqual([]);
    expect(await filterByCategory([{ athlete_id: ME }], KIND_CATEGORY.quality_session)).toEqual([{ athlete_id: ME }]);
  });

  it('notifyAthlete takes the category of the kind when its caller names none', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/push.ts'), 'utf8');
    expect(src).toContain('category: opts.category ?? KIND_CATEGORY[opts.kind],');
  });
});
