import { createServerClient } from '@/lib/supabase/server';
import { readAllRows } from '@/lib/supabase/paginate';
import { notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { academyMomentTitle } from '@/lib/notifications/catalog';
import { traineeIdsOfCoach } from './trainee-coaches';
import { ASK_AHEAD_MS, askTimed, asksAhead } from '@/lib/notifications/send-approval';
import { extractWorkouts, plannedForWeek } from './report';
import { buildPlannedWorkout, plannedMidpointMetres } from './adherence';
import { secondWorkouts } from './same-day';
import { nameOf } from '@/lib/plans/plan-names';
import { bothNames } from '@/lib/plans/day-names';
import { COACH_ID } from '@/lib/constants';
import { MOMENT_KINDS, type MomentKind, draftFor, momentState, onTime, windowOf } from './week-moments';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorCode, swallowAs } from '@/lib/errors/swallowed';
import { addDaysToDateStr } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;

export interface MomentRow {
  id: string; week_start: string; kind: MomentKind; author_id: string; body: string;
  goals: Array<{ text: string }>; notes: Record<string, string>; scheduled_at: string | null; sent_at: string | null;
}

/** Israel's UTC offset on a date ("+02:00" / "+03:00"), from the platform's tz data. */
export function israelOffsetOn(date: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'shortOffset' })
    .formatToParts(new Date(`${date}T12:00:00Z`));
  const m = /GMT([+-])(\d{1,2})/.exec(parts.find((p) => p.type === 'timeZoneName')?.value ?? '');
  return m ? `${m[1]}${m[2].padStart(2, '0')}:00` : '+02:00';
}

/** Missing table (migration 212 not pasted) → callers answer 503 with this code, never a silent empty. */
export class MomentsNotMigrated extends Error { code = 'migration_pending'; }
function missing(e: { code?: string; message?: string } | null): boolean {
  return !!e && (e.code === '42P01' || /does not exist|schema cache/i.test(e.message || ''));
}

export async function readMoments(db: Db, authorIds: string[], weekStart: string): Promise<MomentRow[]> {
  if (!authorIds.length) return [];
  const { data, error } = await db.from('academy_week_moments')
    .select('id, week_start, kind, author_id, body, goals, notes, scheduled_at, sent_at')
    .eq('week_start', weekStart).in('author_id', authorIds);
  if (missing(error)) throw new MomentsNotMigrated('migration 212 not applied');
  if (error) throw error;
  return (data || []) as MomentRow[];
}

export async function receiptCounts(db: Db, momentIds: string[]): Promise<Map<string, { delivered: number; read: number }>> {
  const out = new Map<string, { delivered: number; read: number }>();
  if (!momentIds.length) return out;
  const { data, error } = await readAllRows<{ moment_id: string; read_at: string | null }>((from, to) => db.from('academy_week_moment_receipts').select('moment_id, read_at')
    .in('moment_id', momentIds).order('moment_id').order('athlete_id').range(from, to));
  // Not read is not "reached nobody".
  if (error && !missing(error)) throw error;
  for (const r of (data || []) as Array<{ moment_id: string; read_at: string | null }>) {
    const c = out.get(r.moment_id) || { delivered: 0, read: 0 };
    c.delivered++; if (r.read_at) c.read++;
    out.set(r.moment_id, c);
  }
  return out;
}

/** The coach's four moments for a week: state, counts, and a draft where nothing is written yet. */
export async function coachWeek(db: Db, coachId: string, weekStart: string, nowIso: string) {
  const offset = israelOffsetOn(weekStart);
  const trainees = await traineeIdsOfCoach(db, coachId, { orThrow: true });
  const rows = await readMoments(db, [coachId], weekStart);
  const counts = await receiptCounts(db, rows.filter((r) => r.sent_at).map((r) => r.id));
  const ctx = await draftContext(db, trainees, weekStart);
  return {
    weekStart,
    recipients: trainees.length,
    /** This server can take back a send time (DELETE week-moments/send). The app shows the button only then. */
    canCancel: true,
    moments: MOMENT_KINDS.map((kind) => {
      const row = rows.find((r) => r.kind === kind) ?? null;
      const win = windowOf(weekStart, kind, offset);
      const c = row ? counts.get(row.id) : undefined;
      const draft = row ? null : draftFor(kind, kind === 'prep_tue' ? { session: ctx.tue } : kind === 'prep_fri' ? { session: ctx.fri } : ctx);
      return {
        kind, id: row?.id ?? null, sendAt: win.at, dueBy: win.by,
        state: momentState(row, win, nowIso, offset),
        body: row?.body ?? draft?.body ?? '', goals: row?.goals ?? draft?.goals ?? [], notes: row?.notes ?? {},
        drafted: !row, scheduledAt: row?.scheduled_at ?? null, sentAt: row?.sent_at ?? null,
        delivered: c?.delivered ?? 0, read: c?.read ?? 0,
      };
    }),
  };
}

/**
 * What the drafts are pre-written from: the group's quality sessions on Tue/Fri, and the week's size.
 * The club week as an ungrouped runner has it (pack 2), sized as every other screen sizes it; an
 * optional session is not promised to anybody, so it is in neither the km nor the count.
 */
async function draftContext(db: Db, trainees: string[], weekStart: string) {
  const out: { tue: string | null; fri: string | null; plannedKm: number | null; sessions: number | null } = { tue: null, fri: null, plannedKm: null, sessions: null };
  try {
    const { data } = await db.from('weekly_plans').select('parsed_workouts').eq('coach_id', COACH_ID).eq('week_start_date', weekStart)
      .is('athlete_id', null).in('status', ['pushed', 'partial']).order('created_at', { ascending: false }).limit(1).maybeSingle();
    const ws = extractWorkouts((data as { parsed_workouts?: unknown } | null)?.parsed_workouts, 2).filter((w) => !w.optional);
    const on = (day: number) => {
      const parts = ws.filter((w) => w.dayOfWeek === day && w.steps?.length);
      const main = parts.find((w) => w.partKind === 'main') ?? parts[0];
      // Two workouts that day: both, as a share and the pack's page name them.
      return bothNames(parts, addDaysToDateStr(weekStart, day)) ?? (main ? nameOf(main) || null : null);
    };
    out.tue = on(2);
    out.fri = on(5);
    // A row with nothing to run is a rest day.
    // From the club's start date on a morning and an evening workout are two, in the count and in the km.
    const second = secondWorkouts(ws, weekStart, { own: false, runs: [] });
    const planned = [...plannedForWeek(ws, weekStart).planned, ...(second?.others ?? []).map((o) => buildPlannedWorkout(o.raw, o.date))].filter((p) => !p.restRow || p.distanceMax > 0);
    out.sessions = planned.length || null;
    const km = plannedMidpointMetres(planned) / 1000;
    out.plannedKm = km > 0 ? km : null;
  } catch { /* a draft without context is still a draft */ }
  void trainees;
  return out;
}

type SendRow = { id: string; kind: MomentKind; author_id: string; body: string; notes: Record<string, string>; sent_at: string | null };
const SEND_COLS = 'id, kind, author_id, body, notes, sent_at';
const WAVE = 10;
const momentBody = (row: Pick<SendRow, 'body' | 'notes'>, a: string) => (row.notes?.[a] ? `${row.notes[a]} · ` : '') + row.body.slice(0, 140);

/**
 * Give a stamped moment to these trainees, ten at a time: first the receipt, then the push. The receipt is how a
 * trainee sees the message in the app, and the claim on them: only a receipt THIS call wrote is pushed, so nobody
 * gets it twice, whoever else is sending. A wave that failed is counted in `waiting`; the tick goes on with it.
 * A save whose answer was lost may have landed (R58-01): receipts with this call's own time are looked up then.
 */
async function deliver(db: Db, row: SendRow, trainees: string[], nowIso: string): Promise<{ sent: number; waiting: number; error?: unknown }> {
  const { data: coach } = await db.from('athletes').select('name').eq('id', row.author_id).maybeSingle();
  const coachName = (coach as { name?: string } | null)?.name;
  // The title follows each trainee's language; the body is the coach's own words.
  const body = (a: string) => momentBody(row, a);
  const swallow = swallowAs('academy.week-moments.notify', null);
  const out: { sent: number; waiting: number; error?: unknown } = { sent: 0, waiting: 0 };
  for (let i = 0; i < trainees.length; i += WAVE) {
    const wave = trainees.slice(i, i + WAVE);
    const { data, error } = await db.from('academy_week_moment_receipts')
      .upsert(wave.map((a) => ({ moment_id: row.id, athlete_id: a, delivered_at: nowIso })), { onConflict: 'moment_id,athlete_id', ignoreDuplicates: true })
      .select('athlete_id');
    let written = data as Array<{ athlete_id: string }> | null;
    if (error) {
      const landed = await db.from('academy_week_moment_receipts').select('athlete_id')
        .eq('moment_id', row.id).eq('delivered_at', nowIso).in('athlete_id', wave);
      if (landed.error || !landed.data?.length) { out.waiting += wave.length; out.error = error; continue; }
      written = landed.data as Array<{ athlete_id: string }>;
    }
    const mine = (written || []).map((r) => r.athlete_id);
    if (!mine.length) continue;
    out.sent += mine.length;
    try {
      const results = await notifyAthletes(mine.map((a): NotifyAthleteOptions => ({
        athleteId: a, kind: 'academy_week_moment', actorAthleteId: row.author_id,
        copy: (locale) => ({ title: academyMomentTitle(locale, { kind: row.kind, coachName }), body: body(a) }),
        // By coach too: a phone replaces a notification with the next one of the same tag.
        url: `/dashboard/academy?moment=${row.id}`, tag: `academy-moment-${row.kind}-${row.author_id}`,
      })));
      for (const r of results) if (r.status === 'rejected') swallow(r.reason);
    } catch (e) { swallow(e); } // they have the message in the app; the others still get theirs
  }
  return out;
}

/** Send a moment now: read who gets it, stamp it, then a receipt and a push for each. Called by the coach's press,
 *  or by the tick for a time the coach chose. Idempotent: an already-sent moment is not sent again.
 *  THROWS when nobody could be reached, and then it is not marked as sent (R3-20, R54-02). `waiting`: some could
 *  not be reached; the tick goes on with them. `nobody`: the coach has no trainees now, so it was not sent and
 *  not stamped either. `onlyDue` (the tick): the send time must still stand at the claim, so one the coach took
 *  back meanwhile stays. */
export async function sendMoment(db: Db, momentId: string, nowIso: string, onlyDue = false): Promise<{ sent: number; waiting?: number; already?: boolean; nobody?: boolean }> {
  const { data: m, error } = await db.from('academy_week_moments')
    .select(SEND_COLS).eq('id', momentId).maybeSingle();
  if (missing(error)) throw new MomentsNotMigrated('migration 212 not applied');
  if (error) throw error;
  if (!m) return { sent: 0 };
  const row = m as SendRow;
  if (row.sent_at) return { sent: 0, already: true };
  const trainees = await traineeIdsOfCoach(db, row.author_id, { orThrow: true });
  if (!trainees.length) return { sent: 0, nobody: true };
  // Only this call's own stamp: a write whose answer was lost may have landed.
  const release = async () => {
    const { error: kept } = await db.from('academy_week_moments').update({ sent_at: null }).eq('id', row.id).eq('sent_at', nowIso);
    if (kept) console.error('academy moment: it reached nobody, and it still reads as sent:', row.id, errorCode(kept));
  };
  // Claim first (WHERE sent_at IS NULL): two presses or a press plus the tick send once.
  const claim = db.from('academy_week_moments')
    .update({ sent_at: nowIso, updated_at: nowIso }).eq('id', row.id).is('sent_at', null);
  const { data: claimed, error: claimError } = await (onlyDue ? claim.lte('scheduled_at', nowIso) : claim).select('id');
  if (claimError) { await release(); throw claimError; }
  if (!claimed || !claimed.length) return { sent: 0, already: true };
  // A message that is not marked as sent has notified nobody: receipts it holds were left by a send that failed, and
  // would keep their people from being notified now. Only here, by the call that holds the claim, before any push.
  const clear = () => db.from('academy_week_moment_receipts').delete().eq('moment_id', row.id);
  const { error: notCleared } = await clear();
  if (notCleared) { await release(); throw notCleared; }
  const { sent, waiting, error: notReached } = await deliver(db, row, trainees, nowIso);
  if (!sent && waiting) { await release(); throw notReached; }
  return { sent, ...(waiting ? { waiting } : {}) };
}

/** Take back a send time: the moment is a saved one again. One that went out stays as it was (`sentAt`). */
export async function cancelScheduled(db: Db, m: { weekStart: string; kind: MomentKind; authorId: string }, nowIso: string): Promise<'cancelled' | 'not_saved' | { sentAt: string }> {
  // One write that holds only while it is unsent: against the tick, one of the two wins.
  const { data, error } = await db.from('academy_week_moments').update({ scheduled_at: null, updated_at: nowIso })
    .eq('week_start', m.weekStart).eq('kind', m.kind).eq('author_id', m.authorId).is('sent_at', null).select('id');
  if (missing(error)) throw new MomentsNotMigrated('migration 212 not applied');
  if (error) throw error;
  if (data?.length) return 'cancelled';
  const row = (await readMoments(db, [m.authorId], m.weekStart)).find((r) => r.kind === m.kind);
  return row?.sent_at ? { sentAt: row.sent_at } : 'not_saved';
}

/** A send that was cut is taken up from two minutes after its stamp (its own run is over by then: maxDuration is 60 s) for two hours. */
const CUT_AFTER_MS = 2 * 60_000;
const CUT_UNTIL_MS = 2 * 3_600_000;

/** Go on with sends that were cut: the coach's trainees who hold no receipt for a moment stamped a short while ago. */
async function finishCutSends(db: Db, nowIso: string, allowed: (author: string) => Promise<boolean>): Promise<number> {
  const at = (ms: number) => new Date(Date.parse(nowIso) - ms).toISOString();
  const { data, error } = await db.from('academy_week_moments').select(SEND_COLS)
    .gte('sent_at', at(CUT_UNTIL_MS)).lte('sent_at', at(CUT_AFTER_MS)).limit(50);
  if (error) return 0;
  let sent = 0;
  for (const row of (data || []) as SendRow[]) {
    if (!(await allowed(row.author_id))) continue;
    try {
      const trainees = await traineeIdsOfCoach(db, row.author_id, { orThrow: true });
      const { data: have, error: unread } = await db.from('academy_week_moment_receipts').select('athlete_id').eq('moment_id', row.id);
      if (unread) throw unread;
      const got = new Set(((have || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id));
      const left = trainees.filter((a) => !got.has(a));
      if (left.length) sent += (await deliver(db, row, left, nowIso)).sent;
    } catch (e) {
      console.error('[week-moments] cut send not finished', row.id, errorCode(e));
    }
  }
  return sent;
}

/** The owner's answer about a timed moment, with every trainee's own words in the question. */
async function askMoment(db: Db, r: SendRow & { scheduled_at: string }, gated: boolean, now: number) {
  // Not on: only its id and its coach were read, and no text is needed. What the owner stopped while it was on stays stopped.
  if (!gated) return askTimed(db, { group: `moment:${r.id}`, kind: 'academy_week_moment', dueAt: now, rule: r.author_id, texts: [] }, now);
  const ids = await traineeIdsOfCoach(db, r.author_id, { orThrow: true });
  // Nobody to send to: as without the switch.
  if (!ids.length) return Date.parse(r.scheduled_at) <= now ? null : 'wait' as const;
  const { data: coach } = await db.from('athletes').select('name').eq('id', r.author_id).maybeSingle();
  const [title, titleEn] = (['he', 'en'] as const).map((l) => academyMomentTitle(l, { kind: r.kind, coachName: (coach as { name?: string } | null)?.name }));
  return askTimed(db, {
    group: `moment:${r.id}`, kind: 'academy_week_moment', dueAt: Date.parse(r.scheduled_at) || now, rule: r.author_id,
    texts: ids.map((a) => ({ title, titleEn, body: momentBody(r, a), bodyEn: momentBody(r, a), ids: [a] })),
  }, now);
}

/** The tick: send what a coach SCHEDULED and whose time has come, and finish a send that was cut. Never sends
 *  anything a coach did not press. */
export async function dispatchScheduledMoments(db: Db, nowIso: string): Promise<{ sent: number }> {
  try {
    // Gated rollout: a moment scheduled while the author had the flag stays unsent if it was turned off since.
    const flags = new Map<string, boolean>();
    const allowed = async (author: string): Promise<boolean> => {
      if (!flags.has(author)) flags.set(author, await isFeatureEnabled('academy_week_moments', author, db).catch(() => false));
      return !!flags.get(author);
    };
    let sent = await finishCutSends(db, nowIso, allowed);
    // Item 142: with the owner's approval on, asked an hour ahead.
    const gated = await asksAhead();
    const { data, error } = await db.from('academy_week_moments').select(gated ? `${SEND_COLS}, scheduled_at` : 'id, author_id')
      .is('sent_at', null).not('scheduled_at', 'is', null).lte('scheduled_at', gated ? new Date(Date.parse(nowIso) + ASK_AHEAD_MS).toISOString() : nowIso).limit(50);
    if (error) return { sent };
    for (const r of (data || []) as unknown as Array<SendRow & { scheduled_at: string }>) {
      if (!(await allowed(r.author_id))) continue;
      try {
        const say = await askMoment(db, r, gated, Date.parse(nowIso));
        if (say === 'wait') continue;
        // Not approved: a saved message again.
        if (say === 'drop') { await db.from('academy_week_moments').update({ scheduled_at: null, updated_at: nowIso }).eq('id', r.id).is('sent_at', null); continue; }
        const send = () => sendMoment(db, r.id, nowIso, true);
        const out = say ? await say(send, () => null) : await send();
        if (!out) continue;
        sent += out.sent;
        // Nobody to send to: a saved message again, or it would come up on every tick.
        if (out.nobody) await db.from('academy_week_moments').update({ scheduled_at: null, updated_at: nowIso }).eq('id', r.id).is('sent_at', null);
      } catch (e) {
        // This one stays scheduled for the next tick; the others are not held by it.
        console.error('[week-moments] scheduled moment not sent', r.id, errorCode(e));
      }
    }
    return { sent };
  } catch (e) {
    console.error('[week-moments] dispatch failed', errorCode(e));
    return { sent: 0 };
  }
}

/** The trainee's moments this week (only what was SENT to them), with their own note. Marks nothing read. */
export async function traineeWeek(db: Db, athleteId: string, weekStart: string) {
  const { data: rec, error } = await db.from('academy_week_moment_receipts')
    .select('moment_id, read_at, academy_week_moments!inner(id, week_start, kind, author_id, body, goals, notes, sent_at)')
    .eq('athlete_id', athleteId).eq('academy_week_moments.week_start', weekStart);
  if (missing(error)) throw new MomentsNotMigrated('migration 212 not applied');
  if (error) throw error;
  // Only what is marked as sent: a receipt can stay behind from a send that failed and was taken back.
  const rows = ((rec || []) as unknown as Array<{ moment_id: string; read_at: string | null; academy_week_moments: MomentRow }>)
    .filter((r) => r.academy_week_moments?.sent_at);
  const authors = [...new Set(rows.map((r) => r.academy_week_moments.author_id))];
  const { data: names } = authors.length ? await db.from('athletes').select('id, name').in('id', authors) : { data: [] };
  const nameOf = new Map(((names || []) as Array<{ id: string; name: string }>).map((n) => [n.id, n.name]));
  return rows.map((r) => {
    const m = r.academy_week_moments;
    return { id: m.id, kind: m.kind, sentAt: m.sent_at, body: m.body, goals: m.goals ?? [], note: m.notes?.[athleteId] ?? null,
      coachName: nameOf.get(m.author_id) ?? null, readAt: r.read_at };
  }).sort((a, b) => MOMENT_KINDS.indexOf(a.kind) - MOMENT_KINDS.indexOf(b.kind));
}

/** Manager: on time per coach × kind. Names of coaches only; no message text, no trainee names. */
export async function managerBoard(db: Db, weekStart: string, nowIso: string) {
  const offset = israelOffsetOn(weekStart);
  // The academy's coaches with at least one trainee (the same seat list as hub?view=manager).
  const { data: seat, error: seatError } = await db.from('athletes').select('id').in('role', ['academy_coach', 'coach', 'admin']);
  if (seatError) throw seatError;
  const coachIds: string[] = [];
  for (const c of (seat || []) as Array<{ id: string }>) if ((await traineeIdsOfCoach(db, c.id, { orThrow: true })).length) coachIds.push(c.id);
  const rows = await readMoments(db, coachIds, weekStart);
  const counts = await receiptCounts(db, rows.filter((r) => r.sent_at).map((r) => r.id));
  const { data: names, error: namesError } = coachIds.length ? await db.from('athletes').select('id, name').in('id', coachIds) : { data: [], error: null };
  if (namesError) throw namesError;
  const coaches = ((names || []) as Array<{ id: string; name: string }>).map((c) => ({
    id: c.id, name: c.name,
    cells: MOMENT_KINDS.map((kind) => {
      const row = rows.find((r) => r.author_id === c.id && r.kind === kind) ?? null;
      const win = windowOf(weekStart, kind, offset);
      const k = row ? counts.get(row.id) : undefined;
      return { kind, onTime: onTime(row, win, nowIso), state: momentState(row, win, nowIso, offset), delivered: k?.delivered ?? 0, read: k?.read ?? 0 };
    }),
  }));
  const decided = coaches.flatMap((c) => c.cells).filter((x) => x.onTime !== null);
  return { weekStart, coaches, onTime: decided.filter((x) => x.onTime).length, total: decided.length };
}
