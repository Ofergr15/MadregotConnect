import type { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { areTwins } from '@/lib/academy/twins';
import { displaySplits } from '@/lib/activities/km-splits';
import { postApprovedChampions } from '@/lib/champions/approval';
import { postCardOnApproval } from '@/lib/prs/new-record-alert';
import { markClubRecordsStale, readClubRecords, writeClubRecords } from '@/lib/prs/club-records-store';
import { readRoster } from '@/lib/records/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelToday, resolveGroup } from '@/lib/utils';
import { withoutResults } from './apply';
import { rowLists } from './lists';
import { groupKeyOf, leftOutIds } from './notify';
import { placesOf, sexOf, type ApprovalStatus, type ApprovalTable, type Decision } from './rule';
import { APPROVAL_EVENTS, APPROVALS, DECISION_COLS, toDecision } from './store';
import { errorCode } from '@/lib/errors/swallowed';

/** What an admin reads and decides (GET / POST /api/admin/result-approvals). The JSON contract: RESULT-APPROVAL-27-12.md, section 4. */

type Db = ReturnType<typeof createServerClient>;
type Sex = 'm' | 'f' | null;
export type Flag = 'stated' | 'segment' | 'no_gps' | 'no_hr' | 'second_recording' | 'big_jump' | 'own_result' | 'edited';
export type Action = 'approve' | 'reject' | 'reopen';
export const PAGE_GROUPS = 30;
export const MAX_ITEMS = 20;
/** Faster than their last public result by more than this share. */
export const BIG_JUMP = 0.08;

export interface ApprovalItem {
  id: string; version: number; table: ApprovalTable; bucket: string; seconds: number;
  /** Null: this table's public list was not read. */
  places: { all: number | null; sex: number | null };
  /** Which list `places.sex` is a place in. Null exactly when that place is. */
  sexList: 'women' | 'men' | null;
  previousSeconds: number | null; fromSegment: boolean; status: ApprovalStatus; decidedAt: string | null; decidedBy: { id: string; name: string } | null;
}
/** `activityId` null: a result with no run (stated, official or a test); `source` still says which. */
export interface ApprovalRun { activityId: string | null; name: string | null; startAt: string | null; distanceM: number | null; durationSec: number | null; source: string | null; deleted: boolean }
export interface ApprovalGroup {
  key: string; athlete: { id: string | null; name: string; avatarUrl: string | null; packIndex: number | null };
  run: ApprovalRun; items: ApprovalItem[]; flags: Flag[]; mayDecide: boolean; since: string;
}

interface ActivityRow { id: string; athlete_id: string; activity_name: string | null; start_time: string; distance: number | null; duration: number | null; source: string | null; average_hr: number | null; max_hr?: number | null; has_polyline: boolean | null }
interface PersonRow { id: string; name: string | null; avatar_url: string | null; gender: string | null; groups?: { name: string | null } | null }

/** Table + distance → what stands there now, for "would be 4th". A table that was not read is absent. */
export type PublicLists = Map<string, Array<{ athleteId: string; seconds: number; sex: Sex }>>;
export const listKey = (table: ApprovalTable, bucket: string) => `${table}:${bucket}`;

export async function publicLists(db: Db): Promise<PublicLists> {
  const [snapshot, roster, rows] = await Promise.all([
    readClubRecords(db), readRoster(db, israelToday()),
    rowLists(db).catch((err): PublicLists => { console.error('[result-approval] champions and test lists not read:', errorCode(err)); return new Map(); }),
  ]);
  const hidden = new Set(roster.filter((p) => p.optOut || p.hidesPace).map((p) => p.id));
  return new Map([...rows, ...(snapshot?.approvals ? snapshot.buckets : []).map((b) => [listKey('records', b.key),
    b.entries.filter((e) => !hidden.has(e.athleteId)).map((e) => ({ athleteId: e.athleteId, seconds: e.seconds, sex: sexOf(e.gender) }))] as const)]);
}

/** Is there an admin besides this one? Not read: yes, so nobody approves their own result by a fault. */
export async function anotherAdmin(db: Db, me: string | null): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('*').or(`role.eq.admin,extra_roles.cs.{admin},email.eq.${SUPER_USER_EMAIL}`).eq('status', 'active');
  if (error) return true;
  return ((data ?? []) as Array<{ id: string }>).some((r) => r.id !== me);
}

async function namesOf(db: Db, ids: Array<string | null>): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  const { data, error } = await db.from('athletes').select('id, name').in('id', list);
  if (error) throw error;
  return new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name ?? '']));
}

/** Where a result with no run came from, by its key: a time stated in the profile, an official race time, a 2000 m test. */
const NO_RUN_SOURCE: Record<string, string> = { stated: 'stated', race: 'official', test: 'test' };
const RUN_COLS = 'id, athlete_id, activity_name, start_time, distance, duration, source, average_hr, has_polyline';
const shift = (iso: string, min: number) => new Date(Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`) + min * 60_000).toISOString();

/** The other recordings of this run (the watch's and its Strava copy). */
async function copiesOf(db: Db, run: ActivityRow): Promise<ActivityRow[]> {
  const { data, error } = await db.from('athlete_activities').select(RUN_COLS).eq('athlete_id', run.athlete_id).neq('id', run.id)
    .gte('start_time', shift(run.start_time, -15)).lte('start_time', shift(run.start_time, 15)).order('id').limit(20);
  if (error) throw error;
  return ((data ?? []) as unknown as ActivityRow[]).filter((r) => areTwins(run, r));
}

/** Rows → groups, with who, which run, the places and the facts worth a look. `rows` keep their order. */
export async function toGroups(db: Db, rows: Decision[], me: string | null): Promise<ApprovalGroup[]> {
  if (!rows.length) return [];
  const people = [...new Set(rows.flatMap((d) => (d.athleteId ? [d.athleteId] : [])))];
  const runs = [...new Set(rows.flatMap((d) => (d.activityId ? [d.activityId] : [])))];
  const [who, acts, deciders, lists, other] = await Promise.all([
    people.length ? db.from('athletes').select('id, name, avatar_url, gender, groups!group_id(name)').in('id', people) : { data: [], error: null },
    runs.length ? db.from('athlete_activities').select(RUN_COLS).in('id', runs) : { data: [], error: null },
    namesOf(db, rows.map((d) => d.decidedBy)), publicLists(db), anotherAdmin(db, me),
  ]);
  if (who.error) throw who.error;
  if (acts.error) throw acts.error;
  const person = new Map(((who.data ?? []) as unknown as PersonRow[]).map((r) => [r.id, r]));
  const activity = new Map(((acts.data ?? []) as unknown as ActivityRow[]).map((r) => [r.id, r]));
  const groups = new Map<string, Decision[]>();
  for (const d of rows) groups.set(groupKeyOf(d), [...(groups.get(groupKeyOf(d)) ?? []), d]);

  return Promise.all([...groups].map(async ([key, list]) => {
    const [d] = list;
    const p = d.athleteId ? person.get(d.athleteId) : undefined;
    const act = d.activityId ? activity.get(d.activityId) : undefined;
    const own = !!me && d.athleteId === me;
    const items = list.map((x): ApprovalItem => {
      const shown = lists.get(listKey(x.table, x.bucket));
      const sex = sexOf(p?.gender);
      const mine = shown?.find((e) => e.athleteId === x.athleteId)?.seconds ?? null;
      return {
        id: x.id, version: x.version, table: x.table, bucket: x.bucket, seconds: x.seconds,
        places: shown ? placesOf(x.seconds, sex, shown.filter((e) => e.athleteId !== x.athleteId)) : { all: null, sex: null },
        sexList: shown && sex ? (sex === 'f' ? 'women' : 'men') : null,
        previousSeconds: x.status === 'approved' ? null : mine, fromSegment: x.fromSegment, status: x.status, decidedAt: x.status === 'waiting' ? null : x.decidedAt,
        decidedBy: x.status !== 'waiting' && x.decidedBy ? { id: x.decidedBy, name: deciders.get(x.decidedBy) ?? '' } : null,
      };
    });
    const flags: Flag[] = [];
    if (d.resultKey.startsWith('stated:')) flags.push('stated');
    if (list.some((x) => x.fromSegment)) flags.push('segment');
    if (act && !act.has_polyline) flags.push('no_gps');
    if (act && !act.average_hr) flags.push('no_hr');
    if (act && list.some((x) => x.status === 'waiting') && (await copiesOf(db, act)).length) flags.push('second_recording');
    if (items.some((i) => i.previousSeconds != null && i.seconds < i.previousSeconds * (1 - BIG_JUMP))) flags.push('big_jump');
    if (own) flags.push('own_result');
    if (list.some((x) => x.status === 'waiting' && x.decidedAt)) flags.push('edited');
    const pack = resolveGroup(p?.groups?.name ?? null).index;
    return {
      key,
      athlete: { id: d.athleteId, name: p?.name ?? d.runnerName ?? '', avatarUrl: p?.avatar_url || null, packIndex: pack >= 0 ? pack + 1 : null },
      run: d.activityId ? {
        activityId: d.activityId, name: act?.activity_name ?? null, startAt: act?.start_time ?? d.startAt, distanceM: act?.distance ?? d.distanceM,
        durationSec: act?.duration ?? d.durationSec, source: act?.source ?? null, deleted: !act,
      } : { activityId: null, name: null, startAt: d.startAt, distanceM: d.distanceM, durationSec: d.durationSec, source: NO_RUN_SOURCE[d.resultKey.split(':')[0]] ?? null, deleted: false },
      items, flags, mayDecide: !own || !other, since: list.map((x) => x.waitingSince).sort()[0],
    };
  }));
}

/** One page of runs. Waiting: the longest wait first. Decided: the newest first, without what was in the tables from the start unless asked. */
export async function listApprovals(db: Db, o: { status: 'waiting' | 'decided'; baseline: boolean; cursor: string | null; me: string | null }): Promise<{ waiting: number; groups: ApprovalGroup[]; nextCursor: string | null }> {
  const read = (statuses: ApprovalStatus[], baseline: boolean) => fetchAllRows<unknown>((from, to) => {
    const q = db.from(APPROVALS).select(DECISION_COLS).in('status', statuses);
    return (baseline ? q : q.eq('origin', 'new')).order('id').range(from, to) as never;
  }).then((rows) => rows.map(toDecision));
  // A row from the start that an admin decided about since is a decision like any other.
  const touched = async () => (await fetchAllRows<unknown>((from, to) => db.from(APPROVALS).select(DECISION_COLS).in('status', ['approved', 'rejected']).eq('origin', 'baseline').not('decided_by', 'is', null).order('id').range(from, to) as never)).map(toDecision);
  const [waitingRows, decidedRows, leftOut] = await Promise.all([
    read(['waiting'], true),
    o.status === 'decided' ? (o.baseline ? read(['approved', 'rejected'], true) : Promise.all([read(['approved', 'rejected'], false), touched()]).then((x) => x.flat())) : [],
    leftOutIds(db),
  ]);
  const mayShow = (d: Decision) => !d.athleteId || !leftOut.has(d.athleteId);
  const count = new Set(waitingRows.filter(mayShow).map(groupKeyOf)).size;
  const byGroup = new Map<string, Decision[]>();
  for (const d of (o.status === 'waiting' ? waitingRows : decidedRows).filter(mayShow)) byGroup.set(groupKeyOf(d), [...(byGroup.get(groupKeyOf(d)) ?? []), d]);
  // A place in the list that survives a decision made meanwhile: the last run's date and key, not a number of rows.
  const dir = o.status === 'waiting' ? 1 : -1;
  const at = (list: Decision[]) => { const t = list.map((d) => new Date((o.status === 'waiting' ? d.waitingSince : d.decidedAt) ?? 0).toISOString()).sort(); return dir === 1 ? t[0] : t[t.length - 1]; };
  const order = [...byGroup].map(([key, list]) => ({ list, sort: `${at(list)}|${key}` })).sort((a, b) => (a.sort < b.sort ? -dir : a.sort > b.sort ? dir : 0));
  const left = o.cursor ? order.filter((g) => (dir === 1 ? g.sort > o.cursor! : g.sort < o.cursor!)) : order;
  const page = left.slice(0, PAGE_GROUPS);
  return { waiting: count, groups: await toGroups(db, page.flatMap((g) => g.list), o.me), nextCursor: left.length > page.length ? page[page.length - 1].sort : null };
}

export async function readItems(db: Db, ids: string[]): Promise<Decision[]> {
  const { data, error } = await db.from(APPROVALS).select(DECISION_COLS).in('id', ids);
  if (error) throw error;
  return (data ?? []).map((r) => toDecision(r));
}

/** One run with its evidence and what happened to it. Null: no such row, one that left the list by itself, or one that is not shown here. */
export async function approvalDetail(db: Db, id: string, me: string | null) {
  const [row] = await readItems(db, [id]);
  if (!row || row.status === 'withdrawn' || (row.athleteId && (await leftOutIds(db)).has(row.athleteId))) return null;
  let rows = [row];
  if (row.activityId) {
    const { data, error } = await db.from(APPROVALS).select(DECISION_COLS).eq('activity_id', row.activityId).order('id').limit(50);
    if (error) throw error;
    rows = [row, ...(data ?? []).map((r) => toDecision(r)).filter((d) => d.id !== row.id && d.status !== 'withdrawn')];
  }
  const race = row.table === 'champions' ? row.resultKey.slice('race:'.length) : null;
  const [[group], act, raceRow, events] = await Promise.all([
    toGroups(db, rows, me),
    row.activityId ? db.from('athlete_activities').select(`${RUN_COLS}, max_hr, splits, laps, gps_points`).eq('id', row.activityId).maybeSingle() : { data: null, error: null },
    race ? db.from('race_results').select('race_name, created_by').eq('id', race).maybeSingle() : { data: null, error: null },
    db.from(APPROVAL_EVENTS).select('id, at, by_athlete, action, seconds, note').in('approval_id', rows.map((d) => d.id)).order('at').order('id').limit(500),
  ]);
  for (const r of [act, raceRow, events]) if (r.error) throw r.error;
  const run = act.data as unknown as (ActivityRow & { splits: unknown; laps: unknown; gps_points: unknown }) | null;
  const raced = raceRow.data as { race_name: string | null; created_by: string | null } | null;
  const log = (events.data ?? []) as Array<{ at: string; by_athlete: string | null; action: string; seconds: number; note: string | null }>;
  const [names, copies] = await Promise.all([namesOf(db, [...log.map((e) => e.by_athlete), raced?.created_by ?? null]), run ? copiesOf(db, run) : []]);
  const name = (who: string | null | undefined) => (who ? { id: who, name: names.get(who) ?? '' } : null);
  return {
    group,
    evidence: {
      splits: run ? displaySplits(run.splits as never, run.laps as never).map((s, i) => ({ km: i + 1, sec: Math.round(s.duration) })) : [],
      avgHr: run?.average_hr ?? null, maxHr: run?.max_hr ?? null, gpsPoints: Array.isArray(run?.gps_points) ? run.gps_points.length : null, hasRoute: !!run?.has_polyline,
      raceName: raced?.race_name ?? null, enteredBy: name(raced?.created_by),
      copies: copies.map((c) => ({ activityId: c.id, source: c.source, seconds: c.duration })),
    },
    log: log.map((e) => ({ at: e.at, by: name(e.by_athlete), action: e.action, seconds: e.seconds, note: e.note })),
  };
}

export type Decided = { ok: true; items: ApprovalItem[] } | { ok: false; code: 'not_found' | 'own_result' } | { ok: false; code: 'changed'; items: ApprovalItem[] };

export async function decide(db: Db, o: { action: Action; items: Array<{ id: string; version: number }>; note: string | null; me: string | null }): Promise<Decided> {
  const ids = o.items.map((i) => i.id);
  const rows = await readItems(db, ids);
  const leftOut = await leftOutIds(db);
  if (rows.length !== ids.length || rows.some((d) => d.athleteId && leftOut.has(d.athleteId))) return { ok: false, code: 'not_found' };
  if (o.me && rows.some((d) => d.athleteId === o.me) && (await anotherAdmin(db, o.me))) return { ok: false, code: 'own_result' };
  const { data, error } = await db.rpc('decide_result_approvals', { p_items: o.items, p_action: o.action, p_by: o.me, p_note: o.note });
  if (error) throw error;
  if (data === 'not_found') return { ok: false, code: 'not_found' };
  if (data === 'ok') await afterDecision(db, o.action, rows);
  // One that left the list by itself meanwhile is not among them: `status` is waiting, approved or rejected in every answer.
  const current = async () => (await toGroups(db, (await readItems(db, ids)).filter((d) => d.status !== 'withdrawn'), o.me)).flatMap((g) => g.items);
  if (data !== 'ok') return { ok: false, code: 'changed', items: await current() };
  // It is saved already: rows that cannot be read now may not turn that into "not saved".
  return { ok: true, items: await current().catch((err) => { console.error('[result-approval] decided, but the rows were not read:', errorCode(err)); return []; }) };
}

/**
 * What a decision changes at once. Never throws: it is written already. The club table is computed again at the next reading; a result
 * that was turned down leaves the stored one now, because that one is what readers get if the computation fails. An approval lets out
 * the feed cards that waited with the result.
 */
async function afterDecision(db: Db, action: Action, rows: Decision[]): Promise<void> {
  const records = rows.filter((d) => d.table === 'records');
  if (records.length) try {
    const stored = action === 'approve' ? null : await readClubRecords(db);
    if (stored) await writeClubRecords(db, withoutResults(stored, records));
    await markClubRecordsStale(db);
  } catch (err) {
    console.error('[result-approval] the club table was not marked:', errorCode(err));
  }
  if (action !== 'approve') return;
  // A run has one card, with every distance of it that was approved here. One run after the other: each looks for its card first.
  const runs = new Map<string, { athleteId: string; activityId: string; bucket: string[] }>();
  for (const { athleteId, activityId, bucket } of records) {
    if (!athleteId || !activityId) continue;
    const key = `${athleteId} ${activityId}`;
    const run = runs.get(key);
    if (run) run.bucket.push(bucket); else runs.set(key, { athleteId, activityId, bucket: [bucket] });
  }
  for (const run of runs.values()) await postCardOnApproval(db, run);
  const champions = rows.filter((d) => d.table === 'champions').map((d) => d.resultKey);
  if (champions.length) await postApprovedChampions(db as never, champions).catch((err) => console.error('[result-approval] champions card not posted:', errorCode(err)));
}
