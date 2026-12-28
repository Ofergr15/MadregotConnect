import { randomUUID } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { notPausedToday } from '@/lib/athletes/away-server';
import { testAccountIds, testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { normalizeAvailability } from '@/lib/coach/attention';
import { resolveFeature } from '@/lib/features/flags';
import { athleteFacts, readEnablementRows } from '@/lib/features/server';
import { msg } from '@/lib/notifications/catalog';
import { DEFERRED_SOURCE_PREFIX } from '@/lib/notifications/quiet-deferred';
import { pushDecision, sendNotification } from '@/lib/notifications/send';
import { notifyAthlete, subscriptionsForAthletes, suppressedForActor } from '@/lib/push';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { youthGroupIds } from '@/lib/youth/coach-role';
import { isYouthNow, youthAthleteIds } from '@/lib/youth/world';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';
import { loadPack } from './server';
import {
  JOIN_NEWS_MS, PACK_JOIN_KIND, PACK_JOIN_PREF, PACK_WELCOME_FEATURE, PACK_WELCOME_KIND, SENDING_MS, firstNameOf, newSince, type JoinFacts, type MoveFacts,
} from './welcome';

/**
 * "New in my pack", and the welcome its leader sends with one tap (Q11). Behind `pack_leader_welcome`, OFF by default.
 *
 * For the current leader of pack 1, 2 or 3 only, who is a runner and not staff: a first name and a photo, nothing else.
 * Every read here throws when it fails: "nobody new" is said only when it was read.
 *
 * Once per person and pack is a row in `app_settings` (`key` is the primary key), INSERTED before anything is sent: of two
 * taps, or two leaders, one insert wins. It says "sending", and "sent" once something is known to have arrived. One that
 * stays "sending" is never given back on a guess: after SENDING_MS the inbox, the held pushes and the delivery log are
 * read, and only a person none of them knows can be welcomed again. No migration.
 */
type Db = ReturnType<typeof createServerClient>;

export interface WelcomePack { id: string; name: string; groupIndex: number }
export interface Newcomer { athleteId: string; firstName: string; avatarUrl: string | null; since: string }

export const welcomeKey = (packId: string, athleteId: string) => `packwelcome:${packId}:${athleteId}`;
export const joinToldKey = (leaderId: string, packId: string, athleteId: string) => `packjoin:${leaderId}:${packId}:${athleteId}`;

/** Is it on for this person? Not read = an error, never "off" (isFeatureEnabled says "off"). Off for all is one read. */
export async function welcomeOn(db: Db, athleteId: string): Promise<boolean> {
  const { rows, failed } = await readEnablementRows([PACK_WELCOME_FEATURE], db);
  if (failed) throw new Error('the switch was not read');
  if (!rows?.some((r) => r.enabled)) return false;
  const facts = await athleteFacts(athleteId, db);
  if (!facts) throw new Error('the switch was not read');
  return resolveFeature(PACK_WELCOME_FEATURE, rows, facts).enabled;
}

/** Does this person lead this pack now? A failed read throws. No table (migration 215): nobody leads. */
export async function leadsPack(db: Db, packId: string, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from('pack_leaders').select('pack_id').eq('pack_id', packId).eq('athlete_id', athleteId).maybeSingle();
  if (error && !isSchemaMissing(error)) throw error;
  return !!data;
}

/** Pack 1, 2 or 3 of the club; null for any other group: one of under-21s only, the review group, one with no number. */
export async function welcomePack(db: Db, packId: string): Promise<WelcomePack | null> {
  const pack = await loadPack(db, packId);
  if (!pack || pack.groupIndex < 1 || pack.groupIndex > 3) return null;
  const [youth, testOnly] = await Promise.all([youthGroupIds(db), testOnlyGroupIds(db, { orThrow: true })]);
  if (!youth) throw new Error('the under-21 groups were not read');
  if (testOnly.has(packId)) return null;
  return youth.has(packId) && (await allYouth(db, packId)) ? null : pack;
}

/** One under-21 member does not close the pack to the rest: `newcomers` never lists that one. */
async function allYouth(db: Db, packId: string): Promise<boolean> {
  const [people, youth] = await Promise.all([db.from('athletes').select('id, status').eq('group_id', packId), youthAthleteIds(db)]);
  if (people.error) throw people.error;
  if (youth.failed) throw new Error('the youth list was not read');
  return ((people.data || []) as Array<{ id: string; status: string | null }>).every((a) => a.status === 'removed' || youth.ids.has(a.id));
}

type MemberRow = JoinFacts & {
  id: string; name: string | null; avatar_url: string | null; status: string | null; approved: boolean | null;
  availability: string | null; availability_set_by: string | null;
};

/**
 * Who is new in the pack and not welcomed yet, newest first. Never somebody removed, not approved, under 21, a test
 * account, or whom staff marked as paused or injured (that one is simply not on the list: why is not the leader's).
 */
export async function newcomers(db: Db, packId: string, leaderId: string, nowMs: number): Promise<Newcomer[]> {
  const [people, tests, youth] = await Promise.all([
    db.from('athletes').select('id, name, avatar_url, status, approved, approved_at, created_at, availability, availability_set_by').eq('group_id', packId),
    testAccountIds(db, { orThrow: true }),
    youthAthleteIds(db),
  ]);
  if (people.error) throw people.error;
  if (youth.failed) throw new Error('the youth list was not read');
  if (tests.has(leaderId) || youth.ids.has(leaderId)) return [];
  const all = (people.data || []) as MemberRow[];
  // A break with days ends by itself (lib/athletes/away): staff put them on one, and they are back.
  const back = await notPausedToday(db, all.filter((a) => a.availability === 'paused' && a.availability_set_by === 'coach').map((a) => a.id), israelToday(new Date(nowMs)));
  if (!back) throw new Error('who is on a break was not read');
  const rows = all.filter((a) => a.id !== leaderId && a.approved === true && (a.status ?? 'active') === 'active'
    && !tests.has(a.id) && !youth.ids.has(a.id)
    && !(a.availability_set_by === 'coach' && normalizeAvailability(a.availability) !== 'active' && !back.has(a.id)));
  if (!rows.length) return [];

  const ids = rows.map((a) => a.id);
  const [moves, blocks] = await Promise.all([
    db.from('athlete_pack_history').select('athlete_id, group_id, from_date, created_at, changed_by').in('athlete_id', ids).eq('group_id', packId),
    db.from('athlete_blocks').select('blocker_athlete_id').eq('blocked_athlete_id', leaderId).in('blocker_athlete_id', ids),
  ]);
  for (const { error } of [moves, blocks]) if (error && !isSchemaMissing(error)) throw error;
  const blocked = new Set(((blocks.data || []) as Array<{ blocker_athlete_id: string }>).map((b) => b.blocker_athlete_id));
  const movesOf = (id: string) => ((moves.data || []) as Array<MoveFacts & { athlete_id: string }>).filter((m) => m.athlete_id === id);
  const fresh = rows.flatMap((a) => {
    const since = blocked.has(a.id) ? null : newSince(a, movesOf(a.id), packId, nowMs);
    return since ? [{ athleteId: a.id, firstName: firstNameOf(a.name), avatarUrl: a.avatar_url, since }] : [];
  });
  const had = await claims(db, packId, fresh.map((n) => n.athleteId), nowMs);
  return fresh.filter((n) => (had.get(n.athleteId)?.state ?? 'lost') === 'lost').sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
}

async function claimed(db: Db, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const { data, error } = await db.from('app_settings').select('key').in('key', keys);
  if (error) throw error;
  return new Set(((data || []) as Array<{ key: string }>).map((r) => r.key));
}

interface ClaimValue { state: 'sending' | 'sent'; by: string; at: string; id: string }
/** `lost`: it stopped halfway and nothing arrived, so another may take it over. */
interface Claim { raw: string; state: 'sending' | 'sent' | 'lost' }

/** The claims on these people in this pack. A failed read throws: not known is neither "sent" nor "not sent". */
async function claims(db: Db, packId: string, athleteIds: string[], nowMs: number): Promise<Map<string, Claim>> {
  const out = new Map<string, Claim>();
  if (!athleteIds.length) return out;
  const { data, error } = await db.from('app_settings').select('key, value').in('key', athleteIds.map((id) => welcomeKey(packId, id)));
  if (error) throw error;
  const raws = new Map(((data || []) as Array<{ key: string; value: string }>).map((r) => [r.key, r.value]));
  for (const id of athleteIds) {
    const raw = raws.get(welcomeKey(packId, id));
    if (raw === undefined) continue;
    const v = readClaim(raw);
    if (v?.state !== 'sending') out.set(id, { raw, state: 'sent' });
    else if (nowMs - Date.parse(v.at) < SENDING_MS) out.set(id, { raw, state: 'sending' });
    else out.set(id, { raw, state: (await arrived(db, id, v)) ? 'sent' : 'lost' });
  }
  return out;
}

function readClaim(raw: string): ClaimValue | null {
  try { return JSON.parse(raw) as ClaimValue; } catch { return null; }
}

/** Did anything of this welcome arrive: the inbox row, a push held for the morning, or a phone that took it? */
async function arrived(db: Db, athleteId: string, claim: ClaimValue): Promise<boolean> {
  const from = new Date(Date.parse(claim.at) - 60_000).toISOString(); // the database's clock is not ours
  const rows = () => db.from('scheduled_notifications').select('id').eq('audience_id', athleteId).eq('actor_athlete_id', claim.by).gte('created_at', from);
  const [inbox, held, phone] = await Promise.all([
    rows().eq('kind', PACK_WELCOME_KIND).limit(1),
    rows().eq('created_by', `${DEFERRED_SOURCE_PREFIX}${PACK_WELCOME_KIND}`).limit(1),
    db.from('push_deliveries').select('id').eq('athlete_id', athleteId).eq('kind', PACK_WELCOME_KIND).eq('accepted', true).gte('sent_at', from).limit(1),
  ]);
  if (inbox.error) throw inbox.error;
  if (held.error) throw held.error;
  if (phone.error && !isSchemaMissing(phone.error)) throw phone.error;
  return [inbox, held, phone].some((r) => !!r.data?.length);
}

/** The welcome as the new runner reads it. The leader's screen shows the Hebrew one before the tap. */
export function welcomeCopy(locale: unknown, p: { pack: number; leader: string; line: string }) {
  return {
    title: msg(locale, 'packWelcome.title', { pack: p.pack }),
    body: p.line ? msg(locale, 'packWelcome.line', { leader: p.leader, line: p.line }) : msg(locale, 'packWelcome.body', { leader: p.leader }),
  };
}

/** `in_progress`: another tap is sending it. `not_known`: it stopped halfway; if nothing arrived, the person is back on the list after SENDING_MS. */
export type WelcomeResult = 'sent' | 'already_welcomed' | 'not_new' | 'in_progress' | 'not_known';

/**
 * Send it: one inbox row, and one push (in the receiver's quiet hours the push waits for the morning, lib/notifications/
 * quiet-hours.ts; whoever turned "teammates" off gets no push). The caller has checked that `leader` leads the pack.
 */
export async function sendWelcome(db: Db, p: { pack: WelcomePack; leader: { id: string; name: string }; athleteId: string; line: string; nowMs: number }): Promise<WelcomeResult> {
  const key = welcomeKey(p.pack.id, p.athleteId);
  const had = (await claims(db, p.pack.id, [p.athleteId], p.nowMs)).get(p.athleteId);
  if (had && had.state !== 'lost') return had.state === 'sent' ? 'already_welcomed' : 'in_progress';
  if (!(await newcomers(db, p.pack.id, p.leader.id, p.nowMs)).some((n) => n.athleteId === p.athleteId)) return 'not_new';
  // notifyAthlete would drop it without a word, and the claim would stand.
  if (await suppressedForActor(p.leader.id, p.athleteId)) return 'not_new';
  // The lists above may be a minute old, or older while reads fail; this is asked now.
  if ((await isYouthNow(db, p.athleteId)) || (await isYouthNow(db, p.leader.id))) return 'not_new';

  const at = new Date(p.nowMs).toISOString();
  const claim: ClaimValue = { state: 'sending', by: p.leader.id, at, id: randomUUID() };
  const value = JSON.stringify(claim);
  const row = { value, updated_at: at };
  if (had) {
    const taken = await db.from('app_settings').update(row).eq('key', key).eq('value', had.raw).select('key');
    if (taken.error) throw taken.error;
    if (!taken.data?.length) return 'in_progress'; // another tap took it over first
  } else {
    const { error } = await db.from('app_settings').insert({ key, ...row });
    if (error?.code === '23505') return 'in_progress';
    if (error) throw error; // written all the same? then it is looked up like any that stopped halfway
  }

  try {
    const out = await notifyAthlete({
      athleteId: p.athleteId,
      kind: PACK_WELCOME_KIND,
      category: 'teammates',
      actorAthleteId: p.leader.id,
      objectId: p.pack.id,
      copy: (locale) => welcomeCopy(locale, { pack: p.pack.groupIndex, leader: p.leader.name, line: p.line }),
      url: '/dashboard/profile?tab=group',
      tag: PACK_WELCOME_KIND,
    });
    if (!out.delivered && !(await arrived(db, p.athleteId, claim))) return 'not_known';
  } catch (err) {
    console.error('pack welcome, stopped halfway:', errorCode(err));
    return 'not_known';
  }
  // Not written? It is looked up later, and found.
  await db.from('app_settings').update({ value: JSON.stringify({ ...claim, state: 'sent' }), updated_at: at }).eq('key', key).eq('value', value);
  return 'sent';
}

/**
 * A welcome held over the night, asked in the morning: is it still right to push? Both are approved, active members and
 * neither is under 21; the receiver is still in the pack they were welcomed to and has not blocked the sender, who still
 * leads it with the feature on. Not read = no push; the inbox has it.
 */
export async function welcomeStillRight(db: Db, leaderId: string, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('id, group_id, status, approved').in('id', [leaderId, athleteId]);
  if (error) return false;
  const people = (data || []) as Array<{ id: string; group_id: string | null; status: string | null; approved: boolean | null }>;
  if (people.length !== 2 || people.some((a) => a.approved !== true || (a.status ?? 'active') !== 'active')) return false;
  const pack = people.find((a) => a.id === athleteId)?.group_id;
  if (!pack) return false;
  const [claim, block, leads, on, youth, youthLeader] = await Promise.all([
    db.from('app_settings').select('value').eq('key', welcomeKey(pack, athleteId)).maybeSingle(),
    db.from('athlete_blocks').select('blocker_athlete_id').eq('blocker_athlete_id', athleteId).eq('blocked_athlete_id', leaderId).limit(1),
    leadsPack(db, pack, leaderId),
    welcomeOn(db, leaderId),
    isYouthNow(db, athleteId),
    isYouthNow(db, leaderId),
  ]);
  if (claim.error || (block.error && !isSchemaMissing(block.error)) || block.data?.length) return false;
  const by = readClaim((claim.data as { value: string } | null)?.value ?? '')?.by; // the welcome to the pack they are in now
  return by === leaderId && leads && on && !youth && !youthLeader;
}

/** Israel hours the tick looks for new people in. */
export const JOIN_PUSH_HOURS = { from: 9, to: 20 } as const;

/**
 * "Somebody joined your pack", to a leader who switched it on (`notification_prefs.packJoins`, off by default). One push
 * for all who joined since the last one; each person is told of once per leader and pack, claimed before the push. Out of
 * the leader's quiet hours only, and never without a device: such a person is left for a later tick, for two days.
 * Returns how many pushes went out.
 */
export async function runPackJoinPushes(db: Db, now: Date): Promise<number> {
  // The switch first: while nobody has it, nothing else is read and nothing can fail. Not read: the next tick asks again.
  const { rows: switches } = await readEnablementRows([PACK_WELCOME_FEATURE], db);
  if (!switches?.some((r) => r.enabled)) return 0;
  const led = await db.from('pack_leaders').select('pack_id, athlete_id');
  if (led.error && !isSchemaMissing(led.error)) throw led.error;
  const pairs = (led.data || []) as Array<{ pack_id: string; athlete_id: string }>;
  if (!pairs.length) return 0;
  const { data, error } = await db.from('athletes').select('id, role, status, approved, notification_prefs').in('id', [...new Set(pairs.map((r) => r.athlete_id))]);
  if (error) throw error;
  type Leader = { id: string; role: string | null; status: string | null; approved: boolean | null; notification_prefs: Record<string, unknown> | null };
  const asked = new Map(((data || []) as Leader[]).filter((a) => a.notification_prefs?.[PACK_JOIN_PREF] === true && a.approved === true
    && (a.status ?? 'active') === 'active' && pushDecision(PACK_JOIN_KIND, a, now.getTime()) === 'send').map((a) => [a.id, a]));

  let sent = 0;
  for (const { pack_id: packId, athlete_id: leaderId } of pairs) {
    if (!asked.has(leaderId) || !(await welcomeOn(db, leaderId))) continue;
    const pack = await welcomePack(db, packId);
    if (!pack) continue;
    const news = (await newcomers(db, packId, leaderId, now.getTime())).filter((n) => now.getTime() - Date.parse(n.since) <= JOIN_NEWS_MS);
    const told = await claimed(db, news.map((n) => joinToldKey(leaderId, packId, n.athleteId)));
    const left = news.filter((n) => !told.has(joinToldKey(leaderId, packId, n.athleteId)));
    if (!left.length || !(await subscriptionsForAthletes([leaderId])).length) continue;
    const mine: Newcomer[] = [];
    for (const n of left) {
      const at = now.toISOString();
      const claim = await db.from('app_settings').insert({ key: joinToldKey(leaderId, packId, n.athleteId), value: at, updated_at: at });
      if (!claim.error) mine.push(n); // else another tick has them, or we could not remember that we told
    }
    if (!mine.length) continue;
    await sendNotification(PACK_JOIN_KIND, [leaderId], {
      copy: (locale) => ({
        title: msg(locale, 'packJoin.title', { pack: pack.groupIndex }),
        body: mine.length === 1 ? msg(locale, 'packJoin.one', { name: mine[0].firstName }) : msg(locale, 'packJoin.many', { count: mine.length }),
      }),
      url: '/dashboard/profile?tab=group',
      tag: `${PACK_JOIN_KIND}-${packId}`,
    });
    sent++;
  }
  return sent;
}
