import { bothNames } from '@/lib/plans/day-names';
import { givenPlansOfMany } from '@/lib/plans/given-plan';
import { NextResponse } from 'next/server';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { sameWorldRecipients } from '@/lib/youth/world';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { COACH_ID } from '@/lib/constants';
import { blockedAuthorIds, recipientsWhoBlocked } from '@/lib/moderation/blocks';
import { categoryForKind, sendNotification } from '@/lib/notifications/send';
import { holdMany, waitsOf } from '@/lib/notifications/group-ask';
import { watchMessageHeld } from '@/lib/notifications/send-approval';
import { keyed } from '@/lib/notifications/told';
import type { NotifyAthleteOptions } from '@/lib/push';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { loadPackLanes } from '@/lib/groups/pack-history';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { workoutDistanceMeters } from '@/lib/workout-distance';
import {
  SHARE_ERRORS,
  nextStatus,
  notifiesSender,
  parseBefore,
  parseLimit,
  parseRespond,
  parseShareRequest,
  respondRateLimited,
  responseCopy,
  activitySummary,
  planDaySummary,
  shapeShare,
  shareCopy,
  shareRateLimited,
  shareUrl,
  type ShareErrorCode,
  type ShareOut,
  type ShareRow,
  type ShareStatus,
  type WorkoutSummary,
} from '@/lib/workout-shares/model';

/**
 * Workout sharing (d0112) — the route handlers. Every route:
 *  - takes identity from the verified session ONLY (resolveVerifiedCaller); a body's athlete id is ignored;
 *  - answers 404 feature_off unless `native_workout_share` is on for the caller;
 *  - is for active club members only (403 not_member), and never while viewing as someone else;
 *  - never returns a track (model.ts shapeShare builds every share from named fields).
 * Notifications go through lib/notifications/send.ts, only while `notif_workout_share` is on.
 */

type Db = ReturnType<typeof createServerClient>;

const SHARE_COLS = 'id, from_athlete, to_athlete, group_id, plan_week_start, plan_day, activity_id, message, status, created_at';

export function shareError(code: ShareErrorCode, message?: string): NextResponse {
  return NextResponse.json({ error: message ?? code, code }, { status: SHARE_ERRORS[code] });
}

const tableMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01');

interface Member { id: string; name: string | null; group_id: string | null; isStaff: boolean }

export type ShareGate = { denied: Response } | { denied: null; me: Member; caller: VerifiedCaller; db: Db };

/**
 * The caller, if they may use sharing: verified session (the ONLY identity source), flag on, a real athlete
 * row, active in this club, not viewing-as. Each route file calls this first (route-auth inventory reads it).
 */
export async function shareGate(request: Request): Promise<ShareGate> {
  const db = createServerClient();
  return gate(request, db);
}

async function gate(request: Request, db: Db): Promise<ShareGate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId) return { denied: shareError('not_member') };
  if (!(await isFeatureEnabled('native_workout_share', caller.athleteId, db))) return { denied: shareError('feature_off', 'not found') };
  if (caller.viewingAsBy) return { denied: shareError('not_member', 'not while viewing as someone else') };
  const { data: row } = await db.from('athletes').select('id, name, group_id, status, coach_id').eq('id', caller.athleteId).maybeSingle<{
    id: string; name: string | null; group_id: string | null; status: string | null; coach_id: string | null;
  }>();
  if (!row || row.status !== 'active' || row.coach_id !== COACH_ID) return { denied: shareError('not_member') };
  return { denied: null, me: { id: row.id, name: row.name, group_id: row.group_id, isStaff: caller.isStaff }, caller, db };
}

/** The caller as the visibility gate reads it. */
function viewerOf(g: Extract<ShareGate, { denied: null }>) {
  return { athleteId: g.me.id, isStaff: g.caller.isStaff || g.caller.isSuperUser };
}

async function people(db: Db, ids: string[]): Promise<Map<string, { name: string | null; avatar_url: string | null }>> {
  const out = new Map<string, { name: string | null; avatar_url: string | null }>();
  const list = [...new Set(ids.filter(Boolean))];
  if (list.length === 0) return out;
  const { data } = await db.from('athletes').select('id, name, avatar_url').in('id', list);
  for (const r of (data || []) as Array<{ id: string; name: string | null; avatar_url: string | null }>) out.set(r.id, { name: r.name, avatar_url: r.avatar_url });
  return out;
}

const addDays = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * The `workout: { title, sub }` of each share, in three reads at most whatever the page size: the club week
 * plans of the weeks named (the sender's pack that day picks the lane), and the shared activities. Club week
 * rows only — a trainee's personal week is not named to a teammate. Best effort: a failed read leaves the
 * summaries null and the app falls back to the plan day.
 */
export async function loadSummaries(db: Db, rows: ShareRow[]): Promise<Map<string, WorkoutSummary | null>> {
  const out = new Map<string, WorkoutSummary | null>();
  try {
    const planRows = rows.filter((r) => r.plan_week_start != null && r.plan_day != null);
    const actRows = rows.filter((r) => r.activity_id);
    const weeks = [...new Set(planRows.map((r) => String(r.plan_week_start).slice(0, 10)))];
    const actIds = [...new Set(actRows.map((r) => r.activity_id as string))];
    const [plansRes, actsRes, laneOf] = await Promise.all([
      weeks.length
        ? db.from('weekly_plans').select('id, status, week_start_date, parsed_workouts').eq('coach_id', COACH_ID).is('athlete_id', null).in('week_start_date', weeks)
        : Promise.resolve({ data: [] as unknown[] }),
      actIds.length
        ? db.from('athlete_activities').select('id, athlete_id, name, distance').in('id', actIds)
        : Promise.resolve({ data: [] as unknown[] }),
      // The packs not read: no summary of a plan day (never another pack's), and the shared runs keep theirs.
      planRows.length
        ? loadPackLanes(db, planRows.map((r) => r.from_athlete)).catch((err) => { noteSwallowed('workout-shares.packs', err); return null; })
        : Promise.resolve(null),
    ]);
    const plans = new Map<string, unknown>();
    // A club week that was taken back or never sent is not named, nor one that could not be read (lib/plans/given-plan.ts).
    const club = ((plansRes.data || []) as Array<{ id: string; status: string | null; week_start_date: string; parsed_workouts: unknown }>).map((p) => ({ ...p, athlete_id: null }));
    const { given } = await givenPlansOfMany(db, club).catch((err) => { noteSwallowed('workout-shares.plans', err); return { given: [] as typeof club }; });
    for (const p of given) {
      plans.set(String(p.week_start_date).slice(0, 10), p.parsed_workouts);
    }
    const acts = new Map(((actsRes.data || []) as Array<{ id: string; athlete_id: string; name: string | null; distance: number | null }>).map((a) => [a.id, a]));
    for (const r of planRows) {
      if (!laneOf) { out.set(r.id, null); continue; }
      const week = String(r.plan_week_start).slice(0, 10);
      const day = Number(r.plan_day);
      const lane = laneOf(r.from_athlete, addDays(week, day));
      const ofDay = (workoutPlanForGroup(plans.get(week), lane)?.workouts ?? []).filter((x) => Number(x?.dayOfWeek) === day && Array.isArray(x?.steps) && x.steps.length > 0);
      const w = ofDay[0] ?? null;
      // Two workouts that day: the share is of the day, so both are named, and one's km is not the day's.
      const both = bothNames(ofDay, addDays(week, day));
      let meters: number | null = null;
      if (w && !both) { try { meters = workoutDistanceMeters(w); } catch { meters = null; } }
      out.set(r.id, planDaySummary(both ? { name: both } : w, meters));
    }
    for (const r of actRows) {
      const a = acts.get(r.activity_id as string);
      // Only the sender's own run is ever named (the create route already insists on it).
      out.set(r.id, a && a.athlete_id === r.from_athlete ? activitySummary(a) : null);
    }
  } catch (err) {
    noteSwallowed('workout-shares.summaries', err);
  }
  return out;
}

/**
 * Item 142: the staff shared with a pack, and group messages need an approval. The share is in the pack's list at once; the message about it
 * waits, and is not sent once the share is gone or to whoever left the pack. The owner is asked with the pack's name and none of the words written.
 */
async function holdPackShare(db: Db, me: Member, row: ShareRow, groupId: string, recipients: string[], message: string | null): ReturnType<typeof holdMany> {
  const name = await db.from('groups').select('name').eq('id', groupId).maybeSingle<{ name: string | null }>().then((r) => r.data?.name?.trim() || null, () => null);
  return holdMany(recipients.map((athleteId): NotifyAthleteOptions => ({
    athleteId, kind: 'workout_share', actorAthleteId: me.id, url: shareUrl(row.id), tag: `workout-share-${row.id}`, category: categoryForKind('workout_share'),
    ...keyed('workout_share', row.id, athleteId), copy: (locale) => shareCopy(locale, me.name, message),
    still: { of: 'share', id: row.id, groupId },
  })), {
    askAs: {
      kind: 'workout_share',
      copy: (l) => (l === 'he'
        ? { title: `🤝 שיתוף אימון עם ${name ?? 'דבוקה'}`, body: `האימון כבר מופיע ברשימת השיתופים. ההודעה אומרת מי מהצוות שיתף${message ? ', עם כמה מילים שנכתבו לדבוקה' : ''}.` }
        : { title: `🤝 A workout shared with ${name ?? 'a pack'}`, body: `It is in the list of shares already. The message says who of the staff shared it${message ? ', with a few words written to the pack' : ''}.` }),
    },
  });
}

async function notifyOn(db: Db, athleteId: string): Promise<boolean> {
  try { return await isFeatureEnabled('notif_workout_share', athleteId, db); } catch { return false; }
}

// ── POST /api/workout-shares ────────────────────────────────────────────────────────────────────────────────

export async function createShare(request: Request, g: Extract<ShareGate, { denied: null }>): Promise<Response> {
  try {
    const { me, db } = g;

    let body: unknown;
    try { body = await request.json(); } catch { return shareError('invalid_body'); }
    const parsed = parseShareRequest(body);
    if (!parsed.ok) return shareError(parsed.code);
    const { target, workout, message } = parsed.value;

    // Target: an active member of this club who hasn't blocked you (and you them) — or your own pack.
    if (target.kind === 'athlete') {
      if (target.id === me.id) return shareError('self_share');
      const { data: to } = await db.from('athletes').select('id, status, coach_id').eq('id', target.id).maybeSingle<{ id: string; status: string | null; coach_id: string | null }>();
      if (!to || to.status !== 'active' || to.coach_id !== COACH_ID) return shareError('invalid_target');
      const [iBlocked, theyBlocked] = await Promise.all([blockedAuthorIds(db, me.id), recipientsWhoBlocked(db, me.id, [target.id])]);
      if (iBlocked.has(target.id) || theyBlocked.has(target.id)) return shareError('invalid_target');
      // Y6: no share across the U21 closed world (adult ↔ youth, youth ↔ youth); staff pass.
      if (await hiddenFromCaller(db, viewerOf(g), target.id)) return shareError('invalid_target');
    } else {
      if (target.id !== me.group_id && !me.isStaff) return shareError('invalid_target');
      const { data: grp } = await db.from('groups').select('id').eq('id', target.id).maybeSingle();
      if (!grp) return shareError('invalid_target');
    }

    // Workout: an activity must be the sender's own (the share never exposes someone else's run).
    if (workout.kind === 'activity') {
      const { data: act } = await db.from('athlete_activities').select('id').eq('id', workout.id).eq('athlete_id', me.id).maybeSingle();
      if (!act) return shareError('invalid_workout');
    }

    // Rate limit: the sender's last day of shares.
    const now = Date.now();
    const { data: recent, error: recentErr } = await db.from('workout_shares').select('created_at')
      .eq('from_athlete', me.id).gte('created_at', new Date(now - 24 * 60 * 60 * 1000).toISOString()).limit(100);
    if (tableMissing(recentErr)) return shareError('not_ready');
    if (shareRateLimited(((recent || []) as Array<{ created_at: string }>).map((r) => r.created_at), now)) return shareError('rate_limited');

    const insert = {
      from_athlete: me.id,
      to_athlete: target.kind === 'athlete' ? target.id : null,
      group_id: target.kind === 'group' ? target.id : null,
      plan_week_start: workout.kind === 'plan_day' ? workout.weekStart : null,
      plan_day: workout.kind === 'plan_day' ? workout.day : null,
      activity_id: workout.kind === 'activity' ? workout.id : null,
      message,
      status: 'sent',
    };
    const { data: row, error } = await db.from('workout_shares').insert(insert).select(SHARE_COLS).single<ShareRow>();
    if (tableMissing(error)) return shareError('not_ready');
    if (error || !row) throw error ?? new Error('insert returned nothing');

    let notified = 0, held: Awaited<ReturnType<typeof holdMany>> | null = null;
    if (await notifyOn(db, me.id)) {
      try {
        let recipients: string[] = [];
        if (target.kind === 'athlete') recipients = [target.id];
        else {
          const { data: pack } = await db.from('athletes').select('id').eq('group_id', target.id).eq('status', 'active').eq('coach_id', COACH_ID);
          const ids = ((pack || []) as Array<{ id: string }>).map((r) => r.id).filter((id) => id !== me.id);
          const blockedMe = await recipientsWhoBlocked(db, me.id, ids);
          recipients = ids.filter((id) => !blockedMe.has(id));
        }
        // Y6: never across the U21 closed world (a youth's pack share reaches staff only). Fails closed.
        recipients = await sameWorldRecipients(db, me.id, recipients);
        if (target.kind === 'group' && me.isStaff && recipients.length > 1 && (await watchMessageHeld())) held = await holdPackShare(db, me, row, target.id, recipients, message);
        else {
          const r = await sendNotification('workout_share', recipients, {
            copy: (locale) => shareCopy(locale, me.name, message),
            url: shareUrl(row.id),
            tag: `workout-share-${row.id}`,
            actorAthleteId: me.id,
            objectId: row.id,
          });
          notified = r.recipients;
        }
      } catch (err) { noteSwallowed('workout-shares.notify', err); }
    }

    const share = shapeShare(row, await people(db, [me.id]), { workout: (await loadSummaries(db, [row])).get(row.id) ?? null });
    return NextResponse.json({ share, notified, ...waitsOf(held) }, { status: 201 });
  } catch (err) {
    noteSwallowed('workout-shares.create', err);
    return shareError('internal', 'Failed to share');
  }
}

// ── GET /api/workout-shares?box=incoming|outgoing&limit=&before= ───────────────────────────────────────────

export async function listShares(request: Request, g: Extract<ShareGate, { denied: null }>): Promise<Response> {
  try {
    const { me, db } = g;
    const url = new URL(request.url);
    const box = url.searchParams.get('box') ?? 'incoming';
    if (box !== 'incoming' && box !== 'outgoing') return shareError('invalid_body', 'box must be incoming or outgoing');
    const limit = parseLimit(url.searchParams.get('limit'));
    const before = parseBefore(url.searchParams.get('before'));

    let q = db.from('workout_shares').select(SHARE_COLS);
    if (box === 'outgoing') q = q.eq('from_athlete', me.id);
    else {
      q = me.group_id ? q.or(`to_athlete.eq.${me.id},group_id.eq.${me.group_id}`) : q.eq('to_athlete', me.id);
      q = q.neq('from_athlete', me.id);
    }
    if (before) q = q.lt('created_at', before);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
    if (tableMissing(error)) return shareError('not_ready');
    if (error) throw error;
    let rows = (data || []) as ShareRow[];

    if (box === 'incoming') {
      const blocked = await blockedAuthorIds(db, me.id);
      rows = rows.filter((r) => !blocked.has(r.from_athlete));
      // Y6: a share from someone the caller may not see (a U21 youth for an adult) is not there.
      const vis = await callerVisibility(db, viewerOf(g));
      rows = rows.filter((r) => vis.sees(r.from_athlete));
    }
    const ids = rows.map((r) => r.id);
    const answers = ids.length
      ? ((await db.from('workout_share_responses').select('share_id, athlete_id, status').in('share_id', ids)).data || []) as Array<{ share_id: string; athlete_id: string; status: ShareStatus }>
      : [];
    const [pp, summaries] = await Promise.all([people(db, rows.map((r) => r.from_athlete)), loadSummaries(db, rows)]);
    const workout = (r: ShareRow) => summaries.get(r.id) ?? null;

    const shares: ShareOut[] = rows.map((r) => {
      if (box === 'incoming') {
        const mine = answers.find((a) => a.share_id === r.id && a.athlete_id === me.id);
        return shapeShare(r, pp, { myStatus: mine?.status ?? null, workout: workout(r) });
      }
      const of = answers.filter((a) => a.share_id === r.id);
      const count = (s: ShareStatus) => of.filter((a) => a.status === s).length;
      return shapeShare(r, pp, { counts: { seen: count('seen'), joined: count('joined'), declined: count('declined') }, workout: workout(r) });
    });
    const nextBefore = (data || []).length === limit && rows.length > 0 ? (data as ShareRow[])[(data as ShareRow[]).length - 1].created_at : null;
    // Only what the staff share with a pack waits; a member's own share goes at once.
    return NextResponse.json({ box, shares, nextBefore, ...(me.isStaff ? await messageApproval(false) : {}) });
  } catch (err) {
    noteSwallowed('workout-shares.list', err);
    return shareError('internal', 'Failed to load shares');
  }
}

// ── POST /api/workout-shares/:id/respond { action: 'seen' | 'join' | 'decline' } ───────────────────────────

export async function respondToShare(request: Request, g: Extract<ShareGate, { denied: null }>, shareId: string): Promise<Response> {
  try {
    const { me, db } = g;
    if (!/^[0-9a-f-]{36}$/i.test(shareId)) return shareError('not_found');

    let body: unknown;
    try { body = await request.json(); } catch { return shareError('invalid_body'); }
    const action = parseRespond(body);
    if (!action) return shareError('invalid_body', 'action must be seen, join or decline');

    const { data: row, error } = await db.from('workout_shares').select(SHARE_COLS).eq('id', shareId).maybeSingle<ShareRow>();
    if (tableMissing(error)) return shareError('not_ready');
    if (error) throw error;
    // Only a recipient may answer; anyone else gets the same 404 as a share that doesn't exist.
    const isRecipient = !!row && row.from_athlete !== me.id
      && (row.to_athlete === me.id || (!!row.group_id && row.group_id === me.group_id));
    if (!row || !isRecipient) return shareError('not_found');
    const blocked = await blockedAuthorIds(db, me.id);
    if (blocked.has(row.from_athlete)) return shareError('not_found');
    if (await hiddenFromCaller(db, viewerOf(g), row.from_athlete)) return shareError('not_found');

    const now = Date.now();
    const { data: recent } = await db.from('workout_share_responses').select('updated_at')
      .eq('athlete_id', me.id).gte('updated_at', new Date(now - 60 * 60 * 1000).toISOString()).limit(200);
    if (respondRateLimited(((recent || []) as Array<{ updated_at: string }>).map((r) => r.updated_at), now)) return shareError('rate_limited');

    const { data: prev } = await db.from('workout_share_responses').select('status').eq('share_id', row.id).eq('athlete_id', me.id).maybeSingle<{ status: ShareStatus }>();
    const before: ShareStatus | null = prev?.status ?? (row.to_athlete === me.id ? (row.status as ShareStatus) : null);
    const next = nextStatus(before, action);
    const stamp = new Date(now).toISOString();
    const { error: upErr } = await db.from('workout_share_responses')
      .upsert({ share_id: row.id, athlete_id: me.id, status: next, updated_at: stamp }, { onConflict: 'share_id,athlete_id' });
    if (tableMissing(upErr)) return shareError('not_ready');
    if (upErr) throw upErr;
    if (row.to_athlete === me.id && row.status !== next) {
      await db.from('workout_shares').update({ status: next, updated_at: stamp }).eq('id', row.id);
      row.status = next;
    }

    if (notifiesSender(before, next) && (await notifyOn(db, me.id))) {
      try {
        const answer = next as 'joined' | 'declined';
        await sendNotification('workout_share_response', [row.from_athlete], {
          copy: (locale) => responseCopy(locale, me.name, answer),
          url: shareUrl(row.id),
          tag: `workout-share-${row.id}-${me.id}`,
          actorAthleteId: me.id,
          // Each responder's each answer once per window (a join after a decline still notifies).
          objectId: `${row.id}:${me.id}:${answer}`,
        });
      } catch (err) { noteSwallowed('workout-shares.respond.notify', err); }
    }

    const share = shapeShare(row, await people(db, [row.from_athlete]), { myStatus: next, workout: (await loadSummaries(db, [row])).get(row.id) ?? null });
    return NextResponse.json({ share });
  } catch (err) {
    noteSwallowed('workout-shares.respond', err);
    return shareError('internal', 'Failed to answer');
  }
}
