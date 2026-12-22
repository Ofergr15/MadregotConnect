// Staff bug 8: GET /api/coach/roster is cached for two minutes and nothing dropped it on a write, so a saved pack,
// availability or list came back as it was before. Every write in src/ to what the roster shows must drop the tag.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const revalidateTag = vi.fn();
const cacheOpts: Array<{ keys: string[]; opts: { tags?: string[] } }> = [];
vi.mock('next/cache', () => ({
  revalidateTag: (...a: unknown[]) => revalidateTag(...a),
  unstable_cache: (fn: unknown, keys: string[], opts: { tags?: string[] }) => { cacheOpts.push({ keys, opts }); return fn; },
}));

/** The athletes columns lib/coach/roster-server.ts reads. */
const ROSTER_COLUMNS = ['name', 'avatar_url', 'group_id', 'is_academy', 'status', 'approved', 'availability', 'availability_set_by', 'coach_id'];

/** Writes whose payload is a variable or a spread, read by hand: none of them holds a roster column. */
const NOT_ROSTER: Record<string, string> = {
  'src/app/api/academy/bands/route.ts': 'academy_band_id, academy_pace_offset_sec',
  'src/app/api/academy/coaches/route.ts': 'role, extra_roles, is_core_runner',
  'src/app/api/academy/trainee-setup/route.ts': 'academy profile fields',
  'src/app/api/admin/athlete-source/route.ts': 'data_source, provider switches',
  'src/app/api/me/data-source/route.ts': 'data_source',
  'src/app/api/me/data-sources/disconnect/route.ts': 'provider credentials',
  'src/app/api/onboarding/route.ts': 'onboarding stamps',
  'src/app/api/records/privacy/route.ts': 'records privacy',
  'src/app/api/strava/disconnect/route.ts': 'provider credentials',
  'src/lib/data-sources/server.ts': 'provider credentials',
  'src/lib/providers/health.ts': 'sync stamps',
  'src/lib/providers/profile.ts': 'gender, birth_date',
};
/** Roster columns, left to the two-minute limit on purpose. */
const LEFT_TO_TTL: Record<string, string> = {
  'src/app/api/auth/resolve-role/route.ts': '.update({ avatar_url: avatarUrl })', // fills an EMPTY picture, on every sign-in
  'src/app/api/dev/test-signin/route.ts': '', // dev only
  'src/lib/supabase/server.ts': '', // a comment
  'src/lib/academy/admit-server.ts': '.update(empty)', // birth date and sizes from the form
  'src/app/api/athletes/me/route.ts': '.update(bodyUpdate)', // height, weight
};

const files = (readdirSync(join(process.cwd(), 'src'), { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__')).map((f) => `src/${f}`);

function balanced(s: string, open: number): string {
  let d = 0;
  for (let i = open; i < s.length; i++) {
    if ('([{'.includes(s[i])) d++;
    if (')]}'.includes(s[i]) && --d === 0) return s.slice(open + 1, i);
  }
  return s.slice(open + 1);
}

function sites() {
  const out: Array<{ at: string; file: string; stmt: string; after: string }> = [];
  const re = /\.from\(\s*['"](athletes|athlete_lists|athlete_list_members|notification_routing)['"]\s*\)\s*(\.(insert|update|upsert|delete)\()|\.rpc\(\s*['"](move_athlete_group|merge_athlete_rows|anonymise_athlete)['"]/g;
  for (const file of files) {
    const s = readFileSync(join(process.cwd(), file), 'utf8');
    for (const m of s.matchAll(re)) {
      const end = m.index! + m[0].length;
      const at = `${file}:${s.slice(0, m.index).split('\n').length}`;
      const verb = m[3];
      const payload = verb && verb !== 'delete' ? balanced(s, end - 1).trim() : '';
      // Another column merged in place (`notification_prefs: { ...prefs }`) is a literal too.
      const literal = payload.startsWith('{') && (!payload.includes('...') || /^\{\s*(notification_prefs|academy_intake|garmin_auth):/.test(payload));
      if (m[1] === 'athletes' && literal && !ROSTER_COLUMNS.some((c) => new RegExp(`\\b${c}\\s*[:,}]`).test(payload))) continue;
      out.push({ at, file, stmt: `.${verb}(${payload})`, after: s.slice(end).split('\n').slice(0, 45).join('\n') });
    }
  }
  return out;
}

const found = sites().filter((s) => !(s.file in NOT_ROSTER) && !(s.file in LEFT_TO_TTL && s.stmt.startsWith(LEFT_TO_TTL[s.file] || '.')));

describe('every writer of what the coach roster shows drops its cache', () => {
  it('finds the writers a coach uses (the scan itself works)', () => {
    const seen = new Set(found.map((s) => s.file));
    for (const f of [
      'src/app/api/athletes/route.ts', 'src/app/api/athletes/[id]/availability/route.ts', 'src/app/api/admin/pack-move/route.ts',
      'src/app/api/admin/approve/route.ts', 'src/app/api/admin/registrations/approve/route.ts', 'src/app/api/admin/entry-queue/remove/route.ts',
      'src/app/api/coach/lists/route.ts', 'src/app/api/coach/lists/[id]/route.ts', 'src/lib/admin/purge-athlete.ts', 'src/app/api/pain-reports/route.ts',
      'src/lib/academy/manage-server.ts', 'src/app/api/cron/tick/route.ts',
    ]) expect(seen, f).toContain(f);
    // The pack move on the roster builds its query first and writes later.
    expect(readFileSync('src/lib/groups/write-pack-move.ts', 'utf8')).toMatch(/await write\.select[^\n]*\n\s*invalidateRoster\(\);/);
  });
  it.each(found.map((s) => [s.at, s] as const))('%s', (_n, s) => {
    expect(s.after, `${s.at} ${s.stmt.slice(0, 80)}: call invalidateRoster() after it, or list it above with the reason`).toContain('invalidateRoster()');
  });
});

describe('the cache itself', () => {
  beforeEach(() => { revalidateTag.mockReset(); });

  it('the roster is cached under the tag, by week only', async () => {
    const { ROSTER_TAG } = await import('@/lib/coach/roster-cache');
    await import('@/app/api/coach/roster/route');
    expect(cacheOpts).toContainEqual({ keys: ['coach-roster-v1'], opts: { revalidate: 120, tags: [ROSTER_TAG] } });
  });
  it('drops it at once, and a failure to drop never fails the save', async () => {
    const { invalidateRoster, ROSTER_TAG } = await import('@/lib/coach/roster-cache');
    invalidateRoster();
    expect(revalidateTag).toHaveBeenCalledWith(ROSTER_TAG, { expire: 0 });
    revalidateTag.mockImplementationOnce(() => { throw new Error('outside a request'); });
    expect(() => invalidateRoster()).not.toThrow();
  });
});
