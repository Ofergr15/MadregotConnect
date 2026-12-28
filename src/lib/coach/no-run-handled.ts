import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { AttentionReason } from '@/lib/academy/members';
import type { AwayFields } from '@/lib/athletes/away';
import { awayById, readAway } from '@/lib/athletes/away-server';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { errorCode } from '@/lib/errors/swallowed';
import { featureKnown } from '@/lib/features/server';
import { painEyes } from '@/lib/feedback/pain-server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import type { AlertsPayload } from './alerts';
import type { QuietPayload, QuietRunner } from './quiet';

/**
 * "Being handled", on the alert of days without a run (item 150, switch `no_run_alert_handled`, asked for the caller).
 *
 * One row for each person: app_settings `norunhandled:<person>` = { v, run, by, at }, as `askclosed:` does it. `run` is the last run
 * the alert was about. It holds while there is no newer run, and for HANDLED_DAYS: a run ends it, so the next gap is a new alert.
 * Nothing has to delete it. The key is the table's primary key, so of two coaches at once one row is written.
 *
 * A failed read never takes an alert away. Contract: docs/native-contracts/no-run-handled.md.
 */
export const NO_RUN_HANDLED = 'no_run_alert_handled' as const;
export const HANDLED_DAYS = 14;
const DAY_MS = 86_400_000;
/** Keys per request: they travel in the address. */
const AT_ONCE = 40;

type Db = ReturnType<typeof createServerClient>;

export const handledKey = (athleteId: string) => `norunhandled:${athleteId}`;

export interface HandledMark { run: string | null; by: string | null; at: string }
/** What a screen gets. `by` null: whose name it is, is not known. */
export interface Handled { at: string; until: string; by: { id: string; name: string } | null; mine: boolean }

export const markText = (m: HandledMark): string => JSON.stringify({ v: 1, run: m.run, by: m.by, at: m.at });
export function markOf(value: string | null | undefined): HandledMark | null {
  try {
    const m = JSON.parse(value ?? '') as Record<string, unknown> | null;
    if (!m || typeof m.at !== 'string' || !Number.isFinite(Date.parse(m.at))) return null;
    return { run: typeof m.run === 'string' ? m.run : null, by: typeof m.by === 'string' ? m.by : null, at: m.at };
  } catch {
    return null;
  }
}

const untilOf = (m: HandledMark) => Date.parse(m.at) + HANDLED_DAYS * DAY_MS;
/** Does it still hold, for somebody whose last run was on this day? */
export const holds = (m: HandledMark | null | undefined, lastRun: string | null, now: Date): m is HandledMark =>
  !!m && now.getTime() < untilOf(m) && (lastRun ?? '') <= (m.run ?? '');

/** null = not read. */
export const handledSwitch = async (db: Db, athleteId: string | null): Promise<boolean | null> =>
  (athleteId ? featureKnown(NO_RUN_HANDLED, athleteId, db) : false);

/** The marks as stored, by person. null = not read. */
export async function readMarks(db: Db, athleteIds: string[]): Promise<Map<string, { mark: HandledMark | null; value: string | null }> | null> {
  const out = new Map<string, { mark: HandledMark | null; value: string | null }>();
  const ids = [...new Set(athleteIds)];
  try {
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const { data, error } = await db.from('app_settings').select('key, value').in('key', ids.slice(i, i + AT_ONCE).map(handledKey));
      if (error) throw error;
      for (const r of (data ?? []) as Array<{ key: string; value: string | null }>) out.set(r.key.slice(handledKey('').length), { mark: markOf(r.value), value: r.value });
    }
    return out;
  } catch (err) {
    console.error('[no-run-handled] not read:', errorCode(err));
    return null;
  }
}

/** With the names of who did it. A name that was not read is `by: null`, never a reason to show the alert again. */
export async function shown(db: Db, marks: Map<string, HandledMark>, callerId: string | null): Promise<Map<string, Handled>> {
  const by = [...new Set([...marks.values()].flatMap((m) => (m.by ? [m.by] : [])))];
  const names = new Map<string, string>();
  if (by.length) {
    const { data, error } = await db.from('athletes').select('id, name').in('id', by);
    if (error) console.error('[no-run-handled] names not read:', errorCode(error));
    for (const r of (data ?? []) as Array<{ id: string; name: string | null }>) if (r.name?.trim()) names.set(r.id, r.name.trim());
  }
  return new Map([...marks].map(([id, m]) => [id, {
    at: m.at, until: new Date(untilOf(m)).toISOString(),
    by: m.by && names.has(m.by) ? { id: m.by, name: names.get(m.by)! } : null,
    mine: !!m.by && m.by === callerId,
  }]));
}

/** Of these people, who is being handled now. null = not read. */
export async function handledOf(db: Db, callerId: string | null, people: Array<{ id: string; lastRun: string | null }>, now = new Date()): Promise<Map<string, Handled> | null> {
  if (!people.length) return new Map();
  const marks = await readMarks(db, people.map((p) => p.id));
  if (!marks) return null;
  const held = new Map<string, HandledMark>();
  for (const p of people) { const m = marks.get(p.id)?.mark; if (holds(m, p.lastRun, now)) held.set(p.id, m); }
  return shown(db, held, callerId);
}

// ── GET /api/coach/alerts ───────────────────────────────────────────────────

type Away = { id: string; name: string; lastRun: string | null; daysSince: number | null; availability: 'injured' | 'paused'; availabilityFrom?: string; availabilityUntil?: string | null };
export type AlertsWithHandled = AlertsPayload & {
  mayHandleNoRun: true;
  noRunHandled: Array<{ id: string; name: string; lastRun: string | null; daysSince: number | null; handled: Handled }>;
  noRunAway: Away[];
  noRunHandledUnread?: true;
  noRunAwayUnread?: true;
};

export async function withHandled(db: Db, caller: VerifiedCaller, body: AlertsPayload, quietAway: QuietRunner[], now = new Date()): Promise<AlertsWithHandled> {
  const rows = body.runners.flatMap((r) => r.alerts.flatMap((a) => (a.kind === 'noRun' ? [{ id: r.id, name: r.name, lastRun: a.lastRun, daysSince: a.daysSince }] : [])));
  const [handled, away] = await Promise.all([handledOf(db, caller.athleteId, rows, now), awayShown(db, caller, quietAway, now)]);
  const is = (id: string) => !!handled?.has(id);
  const list = rows.filter((r) => is(r.id)).map((r) => ({ ...r, handled: handled!.get(r.id)! }));
  return {
    ...body,
    counts: { ...body.counts, noRun: (body.counts.noRun ?? 0) - list.length },
    runners: body.runners.map((r) => (is(r.id) ? { ...r, alerts: r.alerts.filter((a) => a.kind !== 'noRun') } : r)).filter((r) => r.alerts.length),
    mayHandleNoRun: true,
    noRunHandled: list,
    noRunAway: away ?? [],
    ...(handled ? {} : { noRunHandledUnread: true as const }),
    ...(away ? {} : { noRunAwayUnread: true as const }),
  };
}

/**
 * Who is out, for the staff who may know: whoever may see this person's pain, by the switch of injuries (awayById), and never of somebody
 * under 21. Whoever else is out is left out without a word: they never had an alert. null = not read.
 */
async function awayShown(db: Db, caller: VerifiedCaller, quiet: QuietRunner[], now: Date): Promise<Away[] | null> {
  if (!quiet.length) return [];
  const eyes = await painEyes(db, caller, quiet.map((q) => q.id), { cover: true });
  const seen = quiet.filter((q) => eyes(q.id, now.toISOString()));
  const ids = seen.map((q) => q.id);
  if (!ids.length) return [];
  const [rows, young] = await Promise.all([readAway(db, ids), under21Of(db, ids)]);
  if (!rows || !young) return null;
  const fields = await awayById(db, rows, israelToday(now), caller.athleteId, () => false);
  return seen.flatMap((q): Away[] => {
    const f = fields.get(q.id);
    if (!f || young.has(q.id) || (f.availability !== 'injured' && f.availability !== 'paused')) return [];
    return [{ id: q.id, name: q.name, lastRun: q.lastRun, daysSince: q.daysSince, availability: f.availability,
      ...(f.availabilityFrom ? { availabilityFrom: f.availabilityFrom, availabilityUntil: f.availabilityUntil ?? null } : {}) }];
  });
}

async function under21Of(db: Db, ids: string[]): Promise<Set<string> | null> {
  const read = (cols: string) => db.from('athletes').select(cols).in('id', ids);
  let r = await read('id, birth_date, is_youth');
  if (r.error && isMissingColumn(r.error, 'is_youth')) r = await read('id, birth_date'); // before 414: no youth
  if (r.error) { console.error('[no-run-handled] ages not read:', errorCode(r.error)); return null; }
  return new Set(((r.data ?? []) as unknown as Array<{ id: string; birth_date?: string | null; is_youth?: boolean | null }>).filter((p) => isUnder21(p)).map((p) => p.id));
}

// ── GET /api/coach/quiet ────────────────────────────────────────────────────

/** `mayHandleNoRun`: this person is in the caller's scope, so the mark can be made and undone. */
export type QuietWithHandled = Omit<QuietPayload, 'quiet' | 'away'> & {
  quiet: Array<QuietRunner & { mayHandleNoRun?: true; noRunHandled?: Handled }>;
  noRunAway: Away[];
  noRunHandledUnread?: true;
  noRunAwayUnread?: true;
};

/**
 * The list is club-wide and stays whole: who is handled is said on the row, and only of the people of the caller's own scope.
 * `scope`: undefined = not read, null = everybody. `body` is the cached one: it is not changed, and its `away` never goes out as it is.
 */
export async function quietWithHandled(db: Db, caller: VerifiedCaller, { away: out = [], ...body }: QuietPayload, scope: Set<string> | null | undefined, now = new Date()): Promise<QuietWithHandled> {
  const own = (list: QuietRunner[]) => (scope === undefined ? [] : list.filter((q) => !scope || scope.has(q.id)));
  const mine = own(body.quiet);
  const [handled, away] = scope === undefined ? [null, null] : await Promise.all([handledOf(db, caller.athleteId, mine, now), awayShown(db, caller, own(out), now)]);
  const may = new Set(handled ? mine.map((q) => q.id) : []);
  return {
    ...body,
    quiet: body.quiet.map((q) => (may.has(q.id) ? { ...q, mayHandleNoRun: true as const, ...(handled!.has(q.id) ? { noRunHandled: handled!.get(q.id)! } : {}) } : q)),
    noRunAway: away ?? [],
    ...(handled ? {} : { noRunHandledUnread: true as const }),
    ...(away ? {} : { noRunAwayUnread: true as const }),
  };
}

// ── GET /api/academy/members ────────────────────────────────────────────────

export interface MemberNoRun { noRunHandled?: Handled; noRunAlertOff?: true }

/**
 * What each member gets. `away` is what this answer already tells this caller of who is out (awayById). Whoever is out and is not said to be
 * keeps the alert as before: taking it away without a word would tell it. Empty while it is off or not read.
 */
export async function membersNoRun(db: Db, callerId: string | null, people: Array<{ id: string; lastRun: string | null }>, away: Map<string, AwayFields>, on: boolean | null, now = new Date()): Promise<Map<string, MemberNoRun>> {
  if (!on) return new Map();
  const out = new Map<string, MemberNoRun>();
  for (const [id, f] of away) if (f.availability === 'injured' || f.availability === 'paused') out.set(id, { noRunAlertOff: true });
  for (const [id, h] of await handledOf(db, callerId, people, now) ?? []) out.set(id, { noRunHandled: h, noRunAlertOff: true });
  return out;
}

/** The reasons without what says they did not run. Low adherence is the same news when there was no run this week at all. */
export const withoutNoRun = (attention: AttentionReason[], weekRuns: number): AttentionReason[] =>
  attention.filter((a) => a !== 'inactive' && a !== 'no_runs' && !(a === 'low_adherence' && weekRuns === 0));

// ── Marking and undoing ─────────────────────────────────────────────────────

export type MarkAnswer = { is: 'marked' | 'taken'; mark: HandledMark };

/** The first one wins: a row that holds is never written over. Throws when it could not be read or written. */
export async function mark(db: Db, athleteId: string, by: string, lastRun: string | null, now = new Date()): Promise<MarkAnswer> {
  const mine: HandledMark = { run: lastRun, by, at: now.toISOString() };
  const row = { value: markText(mine), updated_at: mine.at };
  for (let attempt = 0; attempt < 3; attempt++) {
    const read = await readMarks(db, [athleteId]);
    if (!read) throw new Error('marks not read');
    const there = read.get(athleteId);
    if (there && holds(there.mark, lastRun, now)) return { is: there.mark.by === by ? 'marked' : 'taken', mark: there.mark };
    if (!there) {
      const { error } = await db.from('app_settings').insert({ key: handledKey(athleteId), ...row });
      if (!error) return { is: 'marked', mark: mine };
      if (error.code !== '23505') throw error;
      continue; // somebody was faster: theirs is read
    }
    // One that is over: only while it is still the one that was read.
    const q = db.from('app_settings').update(row).eq('key', handledKey(athleteId));
    const { data, error } = await (there.value === null ? q.is('value', null) : q.eq('value', there.value)).select('key');
    if (error) throw error;
    if (data?.length) return { is: 'marked', mark: mine };
  }
  throw new Error('the mark kept changing');
}

/** null = it is off. A mark = another one is there by now, and it stays. Throws when it could not be read or written. */
export async function unmark(db: Db, athleteId: string, at: string): Promise<HandledMark | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await readMarks(db, [athleteId]);
    if (!read) throw new Error('marks not read');
    const there = read.get(athleteId);
    if (!there?.mark) return null;
    if (Date.parse(there.mark.at) !== Date.parse(at)) return there.mark;
    const { data, error } = await db.from('app_settings').delete().eq('key', handledKey(athleteId)).eq('value', there.value as string).select('key');
    if (error) throw error;
    if (data?.length) return null;
  }
  throw new Error('the mark kept changing');
}
