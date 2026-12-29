import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { computeChallengeProgress, type ChallengeRow } from '@/lib/challenges/engine';
import { israelToday } from '@/lib/utils';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** How far back ?window=all reaches for ended challenges. */
const PAST_DAYS = 90;

function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// GET /api/challenges?athleteId=…
// Roadmap #13, Phase 4 — currently-active challenges (today within their
// start/end window) with this athlete's live progress against each. The
// award-evaluation engine (checkAndAwardChallenges) is the only writer of
// completions; this route is purely a read surface for the Profile >
// Challenges screen. `missing: ['ended']` (window=all): an ended challenge could not be counted and is left out. Auth mirrors GET /api/athletes/badges: a caller may
// fetch their own progress; staff may fetch anyone's.
interface ChallengeCatalogRow extends ChallengeRow {
  description_he: string | null;
  description_en: string | null;
}

export async function GET(request: Request) {
  try {
    const supabase = createServerClient();
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    if (!athleteId) {
      return NextResponse.json({ error: 'athleteId required' }, { status: 400 });
    }

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayActFor(caller, athleteId)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // The club's day, not UTC's: between 00:00 and 02:00/03:00 Israel the UTC date is
    // still yesterday, which hid a challenge starting today and showed one that ended.
    const today = israelToday();
    // ?window=all (native challenges hub): also upcoming challenges and those that ended in the
    // last PAST_DAYS days, for its פעילים / בקרוב / הסתיימו lists. Default = running today only,
    // which the PWA grid and native_runner_challenges rely on.
    const all = searchParams.get('window') === 'all';
    let q = supabase
      .from('challenges')
      .select('id, badge_id, name_he, name_en, description_he, description_en, metric, target_value, scope, start_date, end_date')
      .eq('active', true);
    q = all
      ? q.gte('end_date', addDaysIso(today, -PAST_DAYS))
      : q.lte('start_date', today).gte('end_date', today);
    const { data: rows, error } = await q.order('end_date', { ascending: true });
    if (error) {
      // migration 062 may not be applied yet in this environment — degrade to
      // "no challenges" instead of 500ing the whole route. PostgREST reports
      // a genuinely missing table via its own PGRST205 (not a Postgres-level
      // 42P01 — that's what you'd get querying a missing table over raw SQL).
      if ((error as { code?: string }).code === 'PGRST205') return NextResponse.json({ challenges: [] });
      throw error;
    }

    const catalog = (rows || []) as ChallengeCatalogRow[];
    const badgeIds = catalog.map((c) => c.badge_id);

    // Separate queries + a manual JS join (not an embedded-relation select
    // string) — same reason GET /api/athletes/badges joins in JS: the
    // untyped Supabase client can't infer a proper row type across relations.
    const { data: badgeRows } = await supabase
      .from('badges')
      .select('id, icon, icon_url')
      .in('id', badgeIds.length > 0 ? badgeIds : ['00000000-0000-0000-0000-000000000000']);
    const badgeById = new Map(
      ((badgeRows || []) as Array<{ id: string; icon: string; icon_url: string | null }>).map((b) => [b.id, b]),
    );

    const { data: awards } = await supabase
      .from('athlete_badges')
      .select('badge_id, awarded_at')
      .eq('athlete_id', athleteId)
      .in('badge_id', badgeIds.length > 0 ? badgeIds : ['00000000-0000-0000-0000-000000000000']);
    const awardByBadgeId = new Map(
      (awards || []).map((a: { badge_id: string; awarded_at: string }) => [a.badge_id, a.awarded_at]),
    );

    // An ended one is counted with the pack as it was then. That read failing takes the ended one off, never the running ones, and says so.
    let endedUnread = false;
    const challenges = (await Promise.all(
      catalog.map(async (c) => {
        const badge = badgeById.get(c.badge_id);
        const completedAt = awardByBadgeId.get(c.badge_id) || null;
        // Not started yet: no progress to compute.
        const current = completedAt ? c.target_value : c.start_date > today ? 0
          : await computeChallengeProgress(supabase, athleteId, c).catch((err: unknown) => {
            if (c.end_date >= today) throw err;
            noteSwallowed('challenges.ended', err);
            endedUnread = true;
            return null;
          });
        if (current === null) return null;
        return {
          id: c.id,
          nameHe: c.name_he,
          nameEn: c.name_en,
          descriptionHe: c.description_he,
          descriptionEn: c.description_en,
          icon: badge?.icon || '🏆',
          iconUrl: badge?.icon_url || null,
          metric: c.metric,
          targetValue: c.target_value,
          scope: c.scope,
          startDate: c.start_date,
          endDate: c.end_date,
          current,
          completed: !!completedAt,
          completedAt,
        };
      }),
    )).filter((c) => c !== null);

    return NextResponse.json({ challenges, ...(endedUnread ? { missing: ['ended'] } : {}) });
  } catch (err) {
    console.error('Challenges error:', errorCode(err));
    const message = err instanceof Error ? err.message : 'Failed to fetch challenges';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
