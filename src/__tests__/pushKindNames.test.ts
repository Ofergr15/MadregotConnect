import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { lintHebrewCopy } from '@/lib/i18n/he-copy-lint';
import { PUSH_KIND_NAMES, pushKindName } from '@/lib/notifications/kind-names';
import { PUSH_KIND_NAMES_EN } from '@/lib/notifications/kind-names-en';
import { ALWAYS_SENT_KINDS, CATEGORIES, GROUP_CHAT_CATEGORY, KIND_CATEGORY, OWN_SWITCH_KINDS, SPLIT_CATEGORIES, TEAMMATE_RUNS_CATEGORY } from '@/lib/notifications/prefs';

/** Every kind of push has a Hebrew name in the push-health list; before, a kind without one showed the title of one push. */
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me', isSuperUser: true, role: 'admin', roles: ['admin'] } }) }));
const { GET } = await import('@/app/api/admin/push-health/route');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === '__tests__') return [];
    return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(n) ? [p] : [];
  });
}

/** The kinds written inside a sender's call, and the ones kept in a `…_KIND` constant that is handed to one. */
const sent = (() => {
  const out = new Set<string>();
  const sources = files(join(process.cwd(), 'src')).map((f) => readFileSync(f, 'utf8'));
  const constants = new Map(sources.flatMap((s) => [...s.matchAll(/const (\w*KIND) = '([a-z_-]+)'/g)].map((m) => [m[1], m[2]] as const)));
  for (const s of sources) {
    for (const m of s.matchAll(/\b(?:notifyAthletes?|notifyOnce|notifyStaff|sendNotification)\(/g)) {
      const from = m.index! + m[0].length;
      let i = from;
      for (let d = 1; i < s.length && d > 0; i++) { if (s[i] === '(') d++; else if (s[i] === ')') d--; }
      const call = s.slice(from, i);
      const first = /^\s*'([a-z_-]+)'/.exec(call);
      if (first) out.add(first[1]);
      for (const k of call.matchAll(/\bkind: (?:[^,\n']*\? )?'([a-z_-]+)'(?: : '([a-z_-]+)')?/g)) for (const x of [k[1], k[2]]) if (x) out.add(x);
      for (const k of call.matchAll(/\bkind: (\w*KIND)\b/g)) { const v = constants.get(k[1]); if (v) out.add(v); }
    }
  }
  // Not kinds of a push: the wording a sender picks inside its call (neutralPodiumCopy).
  for (const x of ['locked', 'delivered']) out.delete(x);
  return out;
})();

describe('the names', () => {
  it('every kind the code sends, and every category a push can be recorded by, has one', () => {
    expect(sent.size).toBeGreaterThan(80);
    for (const k of ['ask_coach_leader', 'record', 'event_new']) expect([...sent]).toContain(k);
    const all = [...sent, ...Object.keys(KIND_CATEGORY), ...Object.keys(ALWAYS_SENT_KINDS), ...Object.keys(OWN_SWITCH_KINDS),
      ...CATEGORIES, ...SPLIT_CATEGORIES, GROUP_CHAT_CATEGORY, TEAMMATE_RUNS_CATEGORY, 'other'];
    expect([...new Set(all)].filter((k) => !Object.hasOwn(PUSH_KIND_NAMES, k))).toEqual([]);
  });

  it('Hebrew, neutral in gender', () => {
    for (const [k, v] of Object.entries(PUSH_KIND_NAMES)) {
      expect(v, k).toMatch(/[א-ת]/);
      expect(lintHebrewCopy(v), k).toEqual([]);
    }
  });

  it('the academy says level, the club says pack', () => {
    for (const [k, v] of Object.entries(PUSH_KIND_NAMES)) if (k.startsWith('academy_')) expect(v, k).not.toContain('דבוק');
    expect(PUSH_KIND_NAMES.academy_band_set).toContain('רמה');
    expect(PUSH_KIND_NAMES.pack_moved).toContain('דבוקה');
  });

  it('the English list has the same kinds, with the same icon and no Hebrew', () => {
    expect(Object.keys(PUSH_KIND_NAMES_EN)).toEqual(Object.keys(PUSH_KIND_NAMES));
    for (const [k, v] of Object.entries(PUSH_KIND_NAMES_EN)) {
      expect(v, k).not.toMatch(/[\u0590-\u05ff]/);
      expect(v.split(' ')[0], k).toBe(PUSH_KIND_NAMES[k].split(' ')[0]);
      if (k.startsWith('academy_')) expect(v, k).not.toMatch(/pack/i);
    }
    expect(pushKindName('record', 'כותרת', PUSH_KIND_NAMES_EN)).toBe('🏆 New record');
    expect(pushKindName('brand_new', 'כותרת', PUSH_KIND_NAMES_EN)).toBe('כותרת');
  });

  it('a kind nobody named keeps the title, then the key', () => {
    expect(pushKindName('brand_new', 'כותרת')).toBe('כותרת');
    expect(pushKindName('brand_new', null)).toBe('brand_new');
    expect(pushKindName('constructor', 'כותרת')).toBe('כותרת');
    expect(pushKindName(null, null)).toBeNull();
  });
});

describe('GET /api/admin/push-health', () => {
  beforeEach(() => {
    db = createMemoryDb({ schema: {
      push_deliveries: ['id', 'nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'sent_at', 'accepted', 'error', 'shown_at'],
      athlete_devices: ['id', 'platform', 'revoked_at'], athletes: ['id', 'name'],
    } });
  });

  it('the kind is called by its name, and each push keeps its own title', async () => {
    const at = new Date(Date.now() - 3600_000).toISOString();
    for (const [kind, title] of [['academy_band_set', '🎓 נקבעה לך רמה'], ['brand_new', 'כותרת']]) {
      db.tables.push_deliveries.push({ id: uid(), nid: uid(), athlete_id: 'a', subscription_id: null, kind, title, sent_at: at, accepted: true, error: null, shown_at: at });
    }
    const j = await (await GET(new Request('http://x/api/admin/push-health'))).json();
    expect(Object.fromEntries(j.byKind.map((k: { kind: string; title: string }) => [k.kind, k.title]))).toEqual({ academy_band_set: '🎓 נקבעה רמה', brand_new: 'כותרת' });
    expect(j.recent.map((g: { title: string }) => g.title).sort()).toEqual(['כותרת', '🎓 נקבעה לך רמה'].sort());
  });
});
