import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { planPushedUrl } from '@/lib/academy/member-links';
import { ChangedMeanwhile, changeSetting } from '@/lib/app-setting';
import { settled } from '@/lib/athletes/away';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveFeature } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, featureKnown, isFeatureEnabled, readEnablementRows } from '@/lib/features/server';
import { toOnePerson } from '@/lib/notifications/send-approval';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr, addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { EASY_MARK, EASY_SWITCH, easyMarks, type EasyMark } from '@/lib/watch/easy-hold';
import { loadAppleAthleteIds } from '@/lib/watch/providers/apple';
import { hasWorkout, infoOf, isReturned, plannedRuns, type EasyDays } from './easy-week';
import { EasyWeekRefused, easyWeekState, putEasyWeek, returnToPack, sendEasyWeeks, staffWrote, type EasyWeekState, type WatchSaid } from './easy-week-server';
import { canBeHere, daysFor, DRAFT_KEY, draftOf, FOUND_AT_MOST, mayOpenInjuredPack, rowKey, ROW_PREFIX, WEEK_UPDATED, type PackDraft, type PackPerson } from './injured-pack';

/**
 * The staff page of several easy weeks (item 158). It keeps two things of its own, both in app_settings: who waits for the next publish, and the
 * draft. Everything else is the easy week as it is (easy-week-server.ts): who is on one, the weeks, the watch, the return.
 *
 * EVERY LIST IS OF CLUB RUNNERS WHO ARE KNOWN TO BE 21 OR OLDER, by one function (`people`). Not read = it throws, and never "nobody".
 */
type Db = ReturnType<typeof createServerClient>;

export const PACK_SWITCH = 'injured_pack' as const;
const AT_ONCE = 3;
/** Nobody new is begun after this: the route has 300 seconds, and one watch can take a minute. The same press goes on from there. */
const BEGIN_FOR_MS = 200_000;
/** As long as the runner's page says what did not get to the watch after a return. */
const BACK_TOLD_DAYS = 14;

/** Refused with nothing changed. `changed`: somebody else saved, or the people are not the ones who were shown. */
export class InjuredPackRefused extends Error {
  constructor(readonly code: 'changed' | 'not_offered' | 'no_draft' | 'week_closed' | 'nobody') { super(code); this.name = 'InjuredPackRefused'; }
}

const orThrow = <T>(res: { data: T | null; error: unknown }): T => { if (res.error || res.data === null) throw res.error ?? new Error('no answer'); return res.data; };

async function inTurn<T, R>(list: T[], many: number, job: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(many, list.length) }, async () => { while (next < list.length) { const i = next++; out[i] = await job(list[i]); } }));
  return out;
}

const COLUMNS = 'id, name, status, is_academy, group_id, birth_date, is_youth, role, extra_roles, availability, availability_since, academy_pause_reason';

/** Everybody who can be on the page at all. `only`: these. */
async function people(db: Db, caller: Pick<VerifiedCaller, 'athleteId' | 'viewingAsBy'>, only?: string[]): Promise<Map<string, PackPerson>> {
  const rows = only && !only.length ? [] : await fetchAllRows<PackPerson>((from, to) => {
    const q = db.from('athletes').select(COLUMNS).eq('status', 'active').not('birth_date', 'is', null);
    return (only ? q.in('id', only) : q).order('id').range(from, to) as never;
  });
  const today = israelToday();
  // Looking as somebody else, one does not read about that person's own injury.
  return new Map(rows.filter((p) => canBeHere(p, today) && !viewingOwnOf(caller, p.id)).map((p) => [p.id, p]));
}

/** Everybody who has, or had, an easy week. */
async function marksOfAll(db: Db): Promise<Map<string, EasyMark>> {
  const { data, error } = await db.from(ENABLEMENTS_TABLE).select('scope_id').in('feature', [EASY_MARK]).eq('scope_type', 'athlete').limit(1000);
  if (error && isMissingTable(error)) return new Map();
  return easyMarks(db, (orThrow({ data, error }) as Array<{ scope_id: string }>).map((r) => r.scope_id), { sure: true });
}

async function saved(db: Db): Promise<{ draft: PackDraft | null; waiting: string[] }> {
  const rows = orThrow(await db.from('app_settings').select('key, value').like('key', 'injured_pack%').limit(1000)) as Array<{ key: string; value: string | null }>;
  const value = rows.find((r) => r.key === DRAFT_KEY)?.value;
  return { draft: value ? draftOf(JSON.parse(value)) : null, waiting: rows.filter((r) => r.key.startsWith(ROW_PREFIX)).map((r) => r.key.slice(ROW_PREFIX.length)) };
}

type WeekRow = { athlete_id: string; week_start_date: string; parsed_workouts: unknown };
async function weekRows(db: Db, ids: string[], weeks: string[]): Promise<WeekRow[]> {
  if (!ids.length) return [];
  return fetchAllRows<WeekRow>((from, to) => db.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts').eq('coach_id', COACH_ID)
    .in('athlete_id', ids).in('week_start_date', weeks).order('created_at', { ascending: false }).order('id').range(from, to) as never);
}
const easyRow = (rows: WeekRow[], id: string, week: string): WeekRow | undefined =>
  rows.find((r) => r.athlete_id === id && String(r.week_start_date).slice(0, 10) === week && !!infoOf(r.parsed_workouts) && !isReturned(r.parsed_workouts));

const endOf = (week: string) => addDaysToDateStr(week, 6);
/** Is that week one of their easy ones, written or not? */
const holdsIn = (m: EasyMark | undefined, week: string): boolean => !!m?.on && (!m.heldFrom || m.heldFrom <= endOf(week));
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'he');

export interface PackWho { id: string; name: string; pack: string | null; /** What their workouts go to. */ watch: 'garmin' | 'apple' | 'none' }
export interface PackMember extends PackWho {
  /** The first day of it. */
  since: string | null;
  /** Their runs in this week and in the next. null = not written, or not an easy week of theirs yet. */
  weeks: [EasyDays | null, EasyDays | null];
  runs: { done: number; planned: number };
  notSent: boolean;
  note: string | null;
}
export interface PackWeek {
  from: string; to: string;
  /** How many are on an easy week in it. */
  people: number;
  /** The same people, by id. A publish for this week is for them and for `entering`. */
  who: string[];
  /** `open`: nobody has runs for it. `published`: at least one has; whoever does not says so in their own row. */
  state: 'open' | 'published';
  /** What most of them have. */
  days: EasyDays | null;
}
export interface InjuredPackPage {
  today: string;
  weeks: [PackWeek, PackWeek];
  members: PackMember[];
  entering: PackWho[];
  /** Back with their pack, and something is still open at the watch. */
  back: Array<PackWho & { note: string; canSend: boolean }>;
  draft: { id: string; week: string; days: EasyDays; own: Record<string, EasyDays> } | null;
}

async function whos(db: Db, list: PackPerson[]): Promise<Map<string, PackWho>> {
  if (!list.length) return new Map();
  const ids = list.map((p) => p.id);
  const [groups, garmin, apple] = await Promise.all([
    db.from('groups').select('id, name'),
    db.from('athletes').select('id').in('id', ids).not('garmin_auth', 'is', null),
    loadAppleAthleteIds(db, ids, { orThrow: true }),
  ]);
  const names = new Map((orThrow(groups) as Array<{ id: string; name: string | null }>).map((g) => [g.id, g.name]));
  const has = new Set((orThrow(garmin) as Array<{ id: string }>).map((r) => r.id));
  return new Map(list.map((p) => [p.id, { id: p.id, name: p.name?.trim() || '—', pack: names.get(p.group_id!) ?? null, watch: has.has(p.id) ? 'garmin' : apple.has(p.id) ? 'apple' : 'none' }]));
}

/** The page. Throws when any of it was not read. */
export async function injuredPackPage(db: Db, caller: VerifiedCaller): Promise<InjuredPackPage> {
  const today = israelToday();
  const now = planWeekStartOf(today);
  const next = addDaysToDateStr(now, 7);
  const [marks, kept] = await Promise.all([marksOfAll(db), saved(db)]);
  const all = await people(db, caller, [...new Set([...marks.keys(), ...kept.waiting])]);
  const on = [...all.values()].filter((p) => marks.get(p.id)?.on);
  const waiting = kept.waiting.flatMap((id) => (all.has(id) && !marks.get(id)?.on ? [all.get(id)!] : []));
  const since = addDaysToDateStr(today, -BACK_TOLD_DAYS);
  const gone = [...all.values()].filter((p) => { const m = marks.get(p.id); return !!m && !m.on && !!m.clubFrom && m.clubFrom >= since; });
  const ids = on.map((p) => p.id);
  const [who, rows, acts, states, after] = await Promise.all([
    whos(db, [...on, ...waiting, ...gone]),
    weekRows(db, ids, [now, next]),
    ids.length ? fetchAllRows<{ athlete_id: string; activity_type: string | null; start_time: string; distance: number | null }>((from, to) => db.from('athlete_activities')
      .select('id, athlete_id, activity_type, start_time, distance').in('athlete_id', ids).gte('start_time', `${addDaysToDateStr(now, -1)}T00:00:00Z`).order('id').range(from, to) as never) : [],
    inTurn(ids, AT_ONCE, (id) => easyWeekState(db, id)),
    inTurn(gone, AT_ONCE, (p) => easyWeekState(db, p.id)),
  ]);
  const ran = new Set(acts.filter((a) => Number(a.distance) > 0 && isRunActivityType(a.activity_type)).map((a) => `${a.athlete_id} ${activityLocalDateStr(a.start_time)}`));
  const members = on.map((p, i): PackMember => {
    const state: EasyWeekState = states[i];
    const [mine, later] = [now, next].map((w) => (holdsIn(marks.get(p.id), w) ? easyRow(rows, p.id, w) : undefined));
    const planned = mine ? plannedRuns([mine], endOf(now)) : [];
    return {
      ...who.get(p.id)!, since: state.from ?? marks.get(p.id)?.heldFrom ?? null,
      weeks: [mine ? infoOf(mine.parsed_workouts)!.days : null, later ? infoOf(later.parsed_workouts)!.days : null],
      runs: { done: planned.filter((d) => ran.has(`${p.id} ${d}`)).length, planned: planned.length },
      notSent: state.notSent, note: state.note,
    };
  }).sort(byName);
  const week = (from: string, i: 0 | 1): PackWeek => {
    const have = members.flatMap((m): EasyDays[] => { const days = m.weeks[i]; return days ? [days] : []; });
    const who = members.filter((m) => holdsIn(marks.get(m.id), from)).map((m) => m.id);
    return { from, to: endOf(from), people: who.length, who, state: have.length ? 'published' : 'open', days: mostOf(have) };
  };
  const d = kept.draft && !kept.draft.published && weekOpen(kept.draft.week) ? kept.draft : null; // the same as `saveDraft` counts as standing
  const here = new Set([...ids, ...waiting.map((p) => p.id)]);
  return {
    today, weeks: [week(now, 0), week(next, 1)], members,
    entering: waiting.map((p) => who.get(p.id)!).sort(byName),
    back: gone.flatMap((p, i) => (after[i].note && !after[i].on ? [{ ...who.get(p.id)!, note: after[i].note!, canSend: after[i].backNotSent }] : [])).sort(byName),
    draft: d ? { id: d.id, week: d.week, days: d.days, own: Object.fromEntries(Object.entries(d.own).filter(([id]) => here.has(id))) } : null,
  };
}

function mostOf(list: EasyDays[]): EasyDays | null {
  const count = new Map<string, { n: number; days: EasyDays }>();
  for (const days of list) { const k = JSON.stringify(days); count.set(k, { n: (count.get(k)?.n ?? 0) + 1, days }); }
  return [...count.values()].sort((a, b) => b.n - a.n)[0]?.days ?? null;
}

export interface Candidate { id: string; name: string; pack: string | null; /** The day the injury was marked. Only in `injured`. */ markedOn?: string; /** They cannot be put on one now: staff wrote them a workout of their own for next week. */ blocked?: 'has_personal' }
export interface InjuredPackAdd {
  /** null = not told: the switch of the injury mark is off for this caller (`injuredOff`), or it was not read (`injuredUnread`). Never "nobody". */
  injured: Candidate[] | null; injuredOff?: true; injuredUnread?: true;
  found: Candidate[];
}

/** Whom staff may add: only runners for whom `easy_week_club` is on, as on their own page. Marked injured, and by name. No part of the body, no pain, no reason. */
export async function injuredPackAdd(db: Db, caller: VerifiedCaller, q: string): Promise<InjuredPackAdd> {
  const today = israelToday();
  const [listed, may] = await Promise.all([featureKnown('injury_staff_only', caller.athleteId ?? '', db), addable(db, caller)]);
  const hurt = listed ? may.filter((p) => settled(p, today).availability === 'injured') : [];
  const words = q.trim().toLowerCase();
  const found = words.length < 2 ? [] : may.filter((p) => (p.name ?? '').toLowerCase().includes(words)).slice(0, FOUND_AT_MOST);
  const both = [...new Map([...hurt, ...found].map((p) => [p.id, p])).values()];
  const next = addDaysToDateStr(planWeekStartOf(today), 7);
  const [who, rows] = await Promise.all([whos(db, both), weekRows(db, both.map((p) => p.id), [next])]);
  const taken = new Set(rows.filter((r) => staffWrote(r, next)).map((r) => r.athlete_id));
  const one = (p: PackPerson): Candidate => ({ id: p.id, name: who.get(p.id)!.name, pack: who.get(p.id)!.pack, ...(taken.has(p.id) ? { blocked: 'has_personal' as const } : {}) });
  const marked = (p: PackPerson): string | null => { const at = new Date(p.availability_since ?? ''); return Number.isNaN(at.getTime()) ? null : israelToday(at); };
  return {
    injured: listed ? hurt.map((p) => { const day = marked(p); return { ...one(p), ...(day ? { markedOn: day } : {}) }; }).sort((a, b) => (b.markedOn ?? '').localeCompare(a.markedOn ?? '') || byName(a, b)) : null,
    ...(listed === false ? { injuredOff: true as const } : {}), ...(listed === null ? { injuredUnread: true as const } : {}),
    found: found.map(one).sort(byName),
  };
}

/** Whoever can be here, has the easy week's own switch on, and is not here yet. */
async function addable(db: Db, caller: VerifiedCaller): Promise<PackPerson[]> {
  const [all, marks, kept, sw] = await Promise.all([people(db, caller), marksOfAll(db), saved(db), readEnablementRows([EASY_SWITCH], db)]);
  if (sw.failed) throw new Error('the switch was not read');
  const waits = new Set(kept.waiting);
  return [...all.values()].filter((p) => !marks.get(p.id)?.on && !waits.has(p.id) && resolveFeature(EASY_SWITCH, sw.rows ?? [], {
    id: p.id, groupId: p.group_id, role: p.role ?? 'runner', extraRoles: Array.isArray(p.extra_roles) ? p.extra_roles as string[] : [], isAcademy: false,
  }).enabled);
}

/** They wait for the next publish. Nothing else changes: not their week, not their watch, and no injury is marked. All of them or none. */
export async function addToPack(db: Db, caller: VerifiedCaller, ids: string[], by: string | null): Promise<void> {
  const may = new Set((await addable(db, caller)).map((p) => p.id));
  if (!ids.length || ids.some((id) => !may.has(id))) throw new InjuredPackRefused('not_offered');
  const at = new Date().toISOString();
  const { error } = await db.from('app_settings').upsert(ids.map((id) => ({ key: rowKey(id), value: JSON.stringify({ v: 1, at, by }), updated_at: at })), { onConflict: 'key' });
  if (error) throw error;
}

/** Whoever only waits is out again, and nothing of theirs had changed. */
export async function leaveBefore(db: Db, athleteId: string): Promise<void> {
  const { error } = await db.from('app_settings').delete().eq('key', rowKey(athleteId));
  if (error) throw error;
}

const weekOpen = (week: string): boolean => {
  const today = israelToday();
  const now = planWeekStartOf(today);
  return week === addDaysToDateStr(now, 7) || (week === now && today < endOf(now));
};

/** `was`: the draft that was on the page, null = there was none. Another one there by now, or that one published = refused, and nothing is written over. */
export async function saveDraft(db: Db, caller: VerifiedCaller, o: { was: string | null; week: string; days: EasyDays; own: Record<string, EasyDays>; by: string | null }): Promise<string> {
  if (!weekOpen(o.week)) throw new InjuredPackRefused('week_closed');
  const ids = Object.keys(o.own);
  if (ids.length) {
    const [marks, kept, all] = await Promise.all([marksOfAll(db), saved(db), people(db, caller, ids)]);
    if (ids.some((id) => !all.has(id) || !(marks.get(id)?.on || kept.waiting.includes(id)))) throw new InjuredPackRefused('changed');
  }
  const id = randomUUID();
  try {
    await changeSetting<unknown>(db, DRAFT_KEY, null, (value) => {
      const there = draftOf(value);
      const stands = there && !there.published && weekOpen(there.week) ? there.id : null;
      if (stands !== o.was) throw new ChangedMeanwhile();
      return { v: 1, id, week: o.week, days: o.days, own: o.own, by: o.by, at: new Date().toISOString(), put: [], told: [] } satisfies PackDraft;
    });
  } catch (err) { throw err instanceof ChangedMeanwhile ? new InjuredPackRefused('changed') : err; }
  return id;
}

/** One change to the draft that is being published. Another draft there by now = ChangedMeanwhile. */
async function ofDraft(db: Db, id: string, change: (d: PackDraft) => PackDraft): Promise<void> {
  await changeSetting<unknown>(db, DRAFT_KEY, null, (value) => {
    const there = draftOf(value);
    if (!there || there.id !== id) throw new ChangedMeanwhile();
    return change(there);
  });
}

export type NotDone = EasyWeekRefused['code'] | 'not_reached' | 'failed';
export interface Told { asked: boolean; sent: number; /** It waits for the approval of messages. */ waits: number; notTold: string[] }
export interface Published {
  already: boolean;
  people: Array<{ id: string; done: boolean; /** null = nothing of theirs changed, so nothing was sent. */ watch: WatchSaid | null; why?: NotDone }>;
  told: Told;
}
const NOBODY_TOLD: Told = { asked: false, sent: 0, waits: 0, notTold: [] };

/**
 * PUBLISH: the draft becomes everybody's week, one after another, each with the easy week's own write (`putEasyWeek`), and only then a message to
 * whoever got theirs. `shown`: who was on the page that asked; anybody else there by now = refused. The same press again, after a cut or a failure,
 * goes on: whoever has the week already is not written, sent or told again.
 */
export async function publishPack(db: Db, caller: VerifiedCaller, o: { id: string; shown: string[]; tell: boolean; by: string | null }): Promise<Published> {
  const began = Date.now();
  const [marks, kept] = await Promise.all([marksOfAll(db), saved(db)]);
  const draft = kept.draft;
  if (!draft) throw new InjuredPackRefused('no_draft');
  if (draft.id !== o.id) throw new InjuredPackRefused('changed');
  if (draft.published) return { already: true, people: [], told: NOBODY_TOLD };
  if (!weekOpen(draft.week)) throw new InjuredPackRefused('week_closed');
  const all = await people(db, caller, [...new Set([...marks.keys(), ...kept.waiting])]);
  const ids = [...all.keys()].filter((id) => holdsIn(marks.get(id), draft.week) || (!marks.get(id)?.on && kept.waiting.includes(id)));
  if (!ids.length) throw new InjuredPackRefused('nobody');
  if (!isDeepStrictEqual([...ids].sort(), [...new Set(o.shown)].sort())) throw new InjuredPackRefused('changed');
  // Whoever waits is put on one only while the easy week's own switch is on for them. Whoever is on one goes on whatever the switch says.
  const fresh = ids.filter((id) => !marks.get(id)?.on);
  for (const id of fresh) if (!(await isFeatureEnabled(EASY_SWITCH, id, db))) throw new InjuredPackRefused('not_offered');

  // Whose week it changes, written down first: after a cut nobody could tell.
  const rows = await weekRows(db, ids, [draft.week]);
  const differs = ids.filter((id) => { const r = easyRow(rows, id, draft.week); return !marks.get(id)?.on || !r || !isDeepStrictEqual(infoOf(r.parsed_workouts)!.days, daysFor(draft, id)); });
  try { await ofDraft(db, o.id, (d) => ({ ...d, put: [...new Set([...d.put, ...differs])] })); } catch (err) { throw err instanceof ChangedMeanwhile ? new InjuredPackRefused('changed') : err; }

  const done = await inTurn(ids, AT_ONCE, async (id): Promise<Published['people'][number]> => {
    if (Date.now() - began > BEGIN_FOR_MS) return { id, done: false, watch: null, why: 'not_reached' };
    try {
      const { watch } = await putEasyWeek(db, { athleteId: id, week: draft.week, days: daysFor(draft, id), by: o.by });
      if (kept.waiting.includes(id)) await leaveBefore(db, id).catch((err) => console.error('[injured-pack] on an easy week, and still listed as waiting:', errorCode(err)));
      return { id, done: true, watch };
    } catch (err) {
      if (err instanceof EasyWeekRefused) return { id, done: false, watch: null, why: err.code };
      console.error('[injured-pack] one week was not written:', errorCode(err));
      return { id, done: false, watch: null, why: 'failed' };
    }
  });
  const got = done.filter((p) => p.done).map((p) => p.id);
  const told = o.tell ? await tellOnce(db, o.id, got, draft.week, o.by) : NOBODY_TOLD;
  if (got.length === ids.length) {
    // Not written: the same press again finds that everybody has it.
    await ofDraft(db, o.id, (d) => ({ ...d, own: {}, put: [], told: [], published: new Date().toISOString() })).catch((err) => console.error('[injured-pack] published, and not marked so:', errorCode(err)));
  }
  return { already: false, people: done, told };
}

/** To whoever got another week by this draft and was not told of it. They are marked as told FIRST: a cut leaves somebody not told, and never told twice. */
async function tellOnce(db: Db, draftId: string, got: string[], week: string, by: string | null): Promise<Told> {
  let now: string[] = [];
  try {
    await ofDraft(db, draftId, (d) => {
      now = got.filter((id) => d.put.includes(id) && !d.told.includes(id));
      return { ...d, told: [...d.told, ...now] };
    });
  } catch (err) {
    console.error('[injured-pack] nobody was told:', errorCode(err));
    return { asked: true, sent: 0, waits: 0, notTold: got };
  }
  return tell(now, week, by, `week-updated:${draftId}`);
}

/** "Your week was updated". A message about a plan like the others, so it waits for the owner's approval where they do (send-approval.ts). Never throws. */
async function tell(ids: string[], week: string, by: string | null, sendKey: string): Promise<Told> {
  const out: Told = { asked: true, sent: 0, waits: 0, notTold: [] };
  if (!ids.length) return out;
  const list = ids.map((athleteId): NotifyAthleteOptions => ({
    athleteId, kind: 'plan_changed', category: 'program', actorAthleteId: by, hideActor: true, sendKey, url: planPushedUrl(false, week, []), tag: `plan-week-${week}`,
    copy: (locale) => WEEK_UPDATED[locale === 'en' ? 'en' : 'he'],
  }));
  try {
    const sent = await (ids.length === 1 ? toOnePerson('own_week', () => notifyAthletes(list)) : notifyAthletes(list));
    sent.forEach((r, i) => {
      if (r.status === 'rejected' || r.value.lost || r.value.suppressed) out.notTold.push(ids[i]);
      else if (r.value.held) out.waits += 1;
      else out.sent += 1;
    });
  } catch (err) {
    console.error('[injured-pack] the message did not go:', errorCode(err));
    out.notTold = ids;
  }
  return out;
}

/** On the page, and on an easy week: for the return and "send again". */
async function memberOf(db: Db, caller: VerifiedCaller, athleteId: string): Promise<void> {
  if (!(await people(db, caller, [athleteId])).has(athleteId)) throw new InjuredPackRefused('not_offered');
}

/** Back to their pack from tomorrow: the easy week's own return, and then the message. A second press finds that they are back, and tells nobody. */
export async function returnFromPack(db: Db, caller: VerifiedCaller, o: { athleteId: string; tell: boolean; by: string | null }): Promise<{ watch: WatchSaid; told: Told }> {
  await memberOf(db, caller, o.athleteId);
  const watch = await returnToPack(db, { athleteId: o.athleteId, by: o.by });
  await leaveBefore(db, o.athleteId).catch((err) => console.error('[injured-pack] back, and still listed as waiting:', errorCode(err)));
  const tomorrow = addDaysToDateStr(israelToday(), 1);
  return { watch, told: o.tell ? await tell([o.athleteId], planWeekStartOf(tomorrow), o.by, `week-updated:${o.athleteId}:${tomorrow}`) : NOBODY_TOLD };
}

export async function sendAgain(db: Db, caller: VerifiedCaller, athleteId: string): Promise<WatchSaid> {
  await memberOf(db, caller, athleteId);
  return sendEasyWeeks(db, athleteId);
}

/** Only the easy weeks that hold in this week and have nothing in it. */
async function openNow(db: Db, ids: string[], marks: Map<string, EasyMark>): Promise<string[]> {
  const today = israelToday();
  const now = planWeekStartOf(today);
  const held = ids.filter((id) => { const m = marks.get(id); return !!m?.on && (!m.heldFrom || m.heldFrom <= today); });
  const rows = await weekRows(db, held, [now]);
  return held.filter((id) => !easyRow(rows, id, now) && !rows.some((r) => r.athlete_id === id && hasWorkout(r.parsed_workouts)));
}

export interface PackOpenWeek { from: string; to: string; people: number }

/** For the staff home: this week began, and some of those on an easy week have no runs in it. null = nothing to say. Throws when not read. */
export async function injuredPackOpen(db: Db, caller: VerifiedCaller): Promise<PackOpenWeek | null> {
  if (!mayOpenInjuredPack(caller) || !(await isFeatureEnabled(PACK_SWITCH, caller.athleteId, db))) return null;
  const marks = await marksOfAll(db);
  const all = await people(db, caller, [...marks].filter(([, m]) => m.on).map(([id]) => id));
  const open = await openNow(db, [...all.keys()], marks);
  const from = planWeekStartOf(israelToday());
  return open.length ? { from, to: endOf(from), people: open.length } : null;
}

export interface OwnNotSet { from: string; to: string; /** Who of the staff put them on it, by name. null = not known: "the staff". */ writeTo: string | null }

/** The runner's own line: this week is not set yet. Only for whoever has `injured_pack`; null = nothing to say. Throws when not read. */
export async function ownWeekNotSet(db: Db, athleteId: string): Promise<OwnNotSet | null> {
  if (!(await isFeatureEnabled(PACK_SWITCH, athleteId, db))) return null;
  const marks = await easyMarks(db, [athleteId], { sure: true });
  if (!(await openNow(db, [athleteId], marks)).length) return null;
  const from = planWeekStartOf(israelToday());
  return { from, to: endOf(from), writeTo: await whoPutThem(db, athleteId).catch(() => null) };
}

async function whoPutThem(db: Db, athleteId: string): Promise<string | null> {
  const mark = orThrow(await db.from(ENABLEMENTS_TABLE).select('set_by').in('feature', [EASY_MARK]).eq('scope_type', 'athlete').eq('scope_id', athleteId).limit(1)) as Array<{ set_by: string | null }>;
  const by = mark[0]?.set_by;
  if (!by || by === athleteId || by.includes('@')) return null;
  const { data } = await db.from('athletes').select('name, status, role, extra_roles').eq('id', by).maybeSingle();
  const who = data as { name: string | null; status: string | null; role: string | null; extra_roles: string[] | null } | null;
  const staff = !!who && who.status === 'active' && [who.role, ...(who.extra_roles ?? [])].some((r) => r === 'coach' || r === 'admin');
  return staff ? who.name?.trim() || null : null;
}
