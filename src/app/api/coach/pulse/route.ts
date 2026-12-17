import { NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { resolveGroup } from '@/lib/utils';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { seesPain } from '@/lib/auth/role-scope';
import { fetchAllRows, fetchAllRowsParallel } from '@/lib/supabase/paginate';
import { internalErrorBody } from '@/lib/api-error';

/** The columns the PR + standout-week comparison needs. */
interface PulseActivityRow {
  athlete_id: string;
  activity_type: string | null;
  distance: number | null;
  duration: number | null;
  start_time: string;
}

interface PulseFeedbackRow {
  athlete_id: string;
  difficulty: number | null;
  pain: boolean | null;
  pain_detail: string | null;
  wants_feedback: boolean | null;
  created_at: string;
}

export const dynamic = 'force-dynamic';

// GET /api/coach/pulse?days=14
// Coach-facing radar: two prioritized lists built from existing data —
//  attention: pain flags (repeat pain ranked highest), wants-feedback, very hard
//             (difficulty ≥9) from post-workout feedback in the window.
//  celebrate: athletes who set a PR (5K/10K/HM/FM) or ran a standout week in the
//             window.
// Staff-only (coach/admin/academy_coach, from the verified session).
const RUN_TYPES = ['running', 'trail_running', 'treadmill_running', 'track_running', 'virtual_run'];
const BUCKETS = [
  { key: '5k', label: '5K', meters: 5000, tol: 0.06 },
  { key: '10k', label: '10K', meters: 10000, tol: 0.05 },
  { key: 'hm', label: 'HM', meters: 21097, tol: 0.04 },
  { key: 'fm', label: 'Marathon', meters: 42195, tol: 0.03 },
];

/**
 * The pulse itself — the whole club, the same for every staff member — so once per two
 * minutes per window, not per open (2026-10-20: the run history alone was 43 pages, 29 s
 * one by one, 6 s eight at a time; the coach's home asks on every open).
 */
async function computePulse(days: number) {
  const supabase = createServerClient();
  const since = new Date(Date.now() - days * 86400_000);
  const sinceISO = since.toISOString();
  // Active athletes (name/squad).
  // The roster and the recent feedback together (they do not depend on each other).
  const [{ data: athletes }, fb] = await Promise.all([
    supabase
      .from('athletes')
      .select('id, name, avatar_url, group_id, groups!group_id(name)')
      .eq('coach_id', COACH_ID)
      .eq('status', 'active'),
    // Paged: up to 60 days of the club's reports, and newest-first the cap dropped the
    // OLDEST — so a pain that keeps coming back counted as a first one.
    fetchAllRows<PulseFeedbackRow>((from, to) => supabase
      .from('workout_feedback')
      .select('athlete_id, difficulty, pain, pain_detail, wants_feedback, created_at')
      .gte('created_at', sinceISO)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to))
      .catch((err: unknown) => { console.error('[coach/pulse] feedback read failed:', err); return []; }),
  ]);
  const meta = new Map<string, { name: string; avatar: string | null; squad: string | null }>();
  (athletes || []).forEach((a: any) =>
    meta.set(a.id, { name: a.name || '', avatar: a.avatar_url || null, squad: a.groups?.name || null }));
  const athleteIds = [...meta.keys()];

  // ── ATTENTION: recent feedback ──────────────────────────────────────────

  const painCount = new Map<string, number>();
  const attentionByAthlete = new Map<string, { reasons: Set<string>; detail: string | null; when: string; painTimes: number }>();
  for (const r of fb) {
    if (!meta.has(r.athlete_id)) continue;
    const cur = attentionByAthlete.get(r.athlete_id) || { reasons: new Set<string>(), detail: null, when: r.created_at, painTimes: 0 };
    if (r.pain) { cur.reasons.add('pain'); cur.painTimes += 1; if (r.pain_detail && !cur.detail) cur.detail = r.pain_detail; painCount.set(r.athlete_id, (painCount.get(r.athlete_id) || 0) + 1); }
    if (r.wants_feedback) cur.reasons.add('wants');
    if (r.difficulty != null && r.difficulty >= 9) cur.reasons.add('hard');
    attentionByAthlete.set(r.athlete_id, cur);
  }
  const attention = [...attentionByAthlete.entries()]
    .map(([id, v]) => {
      const m = meta.get(id)!;
      const rg = m.squad ? resolveGroup(m.squad) : null;
      // Priority: repeat pain > pain > wants-feedback > very hard.
      const priority = v.painTimes >= 2 ? 4 : v.reasons.has('pain') ? 3 : v.reasons.has('wants') ? 2 : 1;
      return {
        athleteId: id, name: m.name, avatarUrl: m.avatar, squad: m.squad, squadColor: rg?.hex || null,
        reasons: [...v.reasons], painTimes: v.painTimes, painDetail: v.detail, when: v.when, priority,
      };
    })
    .sort((a, b) => b.priority - a.priority || (b.when || '').localeCompare(a.when || ''));

  // ── CELEBRATE: PRs + big weeks (from full-vs-recent activity comparison) ──
  // Fetch full run history for active athletes; a PR "just set" = the all-time
  // best effort for a bucket falls within the window.
  const celebrate: any[] = [];
  if (athleteIds.length > 0) {
    // Paged. "Full run history" was 1000 rows of it: PostgREST truncates at
    // 1000 silently, the club's table holds 30,278 rows, and with no `.order()`
    // the surviving slice was arbitrary and unstable between calls. So every
    // "PR just set" on this screen was decided against 3% of history — the coach
    // was congratulated about efforts that were not bests, and real bests went
    // unmentioned. Exactly the failure lib/supabase/paginate.ts was written for
    // after the same defect made an athlete's own records page wrong.
    // Eight pages at a time: 43 trips end to end was 29 s on the coach's home (2026-10-20).
    const acts = await fetchAllRowsParallel<PulseActivityRow>((from, to) =>
      supabase
        .from('athlete_activities')
        .select('athlete_id, activity_type, distance, duration, start_time')
        .in('athlete_id', athleteIds)
        .order('start_time', { ascending: true })
        .order('id')
        .range(from, to)
        .returns<PulseActivityRow[]>(),
    );
    const byAthlete = new Map<string, any[]>();
    for (const r of acts as any[]) {
      if (!(r.distance > 0) || !(r.duration > 0) || (r.activity_type && !RUN_TYPES.includes(r.activity_type))) continue;
      const arr = byAthlete.get(r.athlete_id) || [];
      arr.push(r);
      byAthlete.set(r.athlete_id, arr);
    }
    for (const [id, runs] of byAthlete.entries()) {
      const m = meta.get(id); if (!m) continue;
      const rg = m.squad ? resolveGroup(m.squad) : null;
      // PR per bucket: best normalized time all-time; celebrate if its date is in-window.
      for (const b of BUCKETS) {
        const lo = b.meters * (1 - b.tol), hi = b.meters * (1 + b.tol);
        let best: any = null;
        for (const r of runs) {
          if (r.distance < lo || r.distance > hi) continue;
          const norm = r.duration * (b.meters / r.distance);
          if (!best || norm < best.norm) best = { norm, date: r.start_time };
        }
        if (best && new Date(best.date) >= since) {
          celebrate.push({
            athleteId: id, name: m.name, avatarUrl: m.avatar, squad: m.squad, squadColor: rg?.hex || null,
            kind: 'pr', label: b.label, seconds: Math.round(best.norm), when: best.date,
          });
        }
      }
    }
  }
  celebrate.sort((a, b) => (b.when || '').localeCompare(a.when || ''));

  return {
    attention,
    celebrate,
    counts: { attention: attention.length, celebrate: celebrate.length, pain: [...painCount.keys()].length },
  };
}

type Pulse = Awaited<ReturnType<typeof computePulse>>;
/**
 * The pulse for a staff caller who never sees pain (the club manager, Q-107a): the cached
 * answer is club-wide and computed once for everyone, so pain comes off it here — the flag,
 * the count, the detail and the priority it set. A runner flagged only for pain drops out.
 */
function withoutPain(p: Pulse): Pulse {
  const attention = p.attention
    .map((a) => {
      const reasons = a.reasons.filter((r) => r !== 'pain');
      return { ...a, reasons, painTimes: 0, painDetail: null, priority: reasons.includes('wants') ? 2 : 1 };
    })
    .filter((a) => a.reasons.length > 0)
    .sort((x, y) => y.priority - x.priority || (y.when || '').localeCompare(x.when || ''));
  return { ...p, attention, counts: { ...p.counts, attention: attention.length, pain: 0 } };
}

const cachedCompute = unstable_cache(computePulse, ['coach-pulse-v1'], { revalidate: 120 });
/** The cached answer; computed directly where there is no Next cache (tests, scripts). */
async function cachedPulse(days: number) {
  try {
    return await cachedCompute(days);
  } catch (err) {
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) return computePulse(days);
    throw err;
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const days = Math.min(Math.max(Number(searchParams.get('days')) || 14, 1), 60);
    // Staff auth, from the verified session. Resolving staff from `x-user-email`
    // meant one forged header returned the whole club's pain flags, difficulty
    // scores and PRs — verified against production.
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;

    const pulse = await cachedPulse(days);
    return NextResponse.json(seesPain(caller) ? pulse : withoutPain(pulse));
  } catch (err: any) {
    console.error('pulse error:', err);
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
