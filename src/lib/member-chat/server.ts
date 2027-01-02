import { after, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { resolveFeature, type EnablementRow } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { errorCode } from '@/lib/errors/swallowed';
import { MEMBER_CHAT_TABLE, pairKey, standingOf, type PersonRow } from './rules';

/**
 * Who may write to whom (owner, 31.12: every member to every member). Contract: docs/native-contracts/member-chat.md.
 * Both people: active, approved, surely not under 21, and with the switch on, so nobody is written to who has no screen for it.
 * Test accounts and real members never meet (callerVisibility). Every read here THROWS when it fails: not known is not a yes.
 */
export type Db = ReturnType<typeof createServerClient>;
export const MEMBER_CHAT_SWITCH = 'native_member_chat' as const;
const HEADERS = { 'Cache-Control': 'private, no-store' };
const PERSON = 'id, name, avatar_url, group_id, status, approved, role, extra_roles, is_academy, is_youth, birth_date';

export const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: HEADERS });
export const refuse = (status: number, code: string, extra: object = {}) => answer({ error: code, code, ...extra }, status);

/** What a failed read or write answers. A function that is not there yet (PGRST202, 42883) is the same as the table. */
export function failed(where: string, err: unknown) {
  const code = (err as { code?: string } | null)?.code;
  if (isMissingTable(err) || code === 'PGRST202' || code === '42883') return refuse(503, 'unavailable');
  console.error(`[member-chat] ${where}:`, errorCode(err));
  return refuse(500, 'internal');
}

const has = (rows: EnablementRow[], p: PersonRow) => resolveFeature(MEMBER_CHAT_SWITCH, rows, {
  id: p.id, groupId: p.group_id ? String(p.group_id) : null, role: p.role, extraRoles: p.extra_roles ?? [], isAcademy: !!p.is_academy,
}).enabled;

export interface Me { db: Db; caller: VerifiedCaller; id: string; row: PersonRow; rows: EnablementRow[] }

/** 401, 403 while viewing as somebody (nobody reads another person's private messages), 404 switch off, 403 with why. */
export async function memberChatGate(request: Request): Promise<{ denied: Response } | ({ denied: null } & Me)> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (caller.viewingAsBy) return { denied: refuse(403, 'view_as') };
  if (!caller.athleteId) return { denied: refuse(403, 'not_member') };
  const db = createServerClient();
  const [switches, person] = await Promise.all([
    readEnablementRows([MEMBER_CHAT_SWITCH], db),
    db.from('athletes').select(PERSON).eq('id', caller.athleteId).maybeSingle(),
  ]);
  if (switches.failed) throw new Error('switch not read');
  if (person.error) throw person.error;
  const row = person.data as unknown as PersonRow | null;
  if (!row || !has(switches.rows ?? [], row)) return { denied: refuse(404, 'feature_off') };
  const standing = standingOf(row);
  if (standing !== 'ok') return { denied: refuse(403, standing) };
  return { denied: null, db, caller, id: row.id, row, rows: switches.rows ?? [] };
}

async function sees(me: Me): Promise<(id: string) => boolean> {
  const vis = await callerVisibility(me.db, { athleteId: me.id, isStaff: me.caller.isStaff || me.caller.isSuperUser });
  if (vis.unread) throw new Error('visibility not read');
  return (id) => vis.sees(id);
}

const mayMeet = (me: Me, p: PersonRow, seen: (id: string) => boolean) => p.id !== me.id && standingOf(p) === 'ok' && has(me.rows, p) && seen(p.id);

/** Of these ids, or of the whole club, whoever the caller may write to. */
export async function peopleFor(me: Me, ids?: string[]): Promise<Map<string, PersonRow>> {
  if (ids && !ids.length) return new Map();
  const [rows, seen] = await Promise.all([
    fetchAllRows<PersonRow>((from, to) => {
      const q = me.db.from('athletes').select(PERSON).eq('status', 'active');
      return (ids ? q.in('id', ids) : q).order('id').range(from, to) as never;
    }),
    sees(me),
  ]);
  return new Map(rows.filter((p) => mayMeet(me, p, seen)).map((p) => [p.id, p]));
}

/** Who the caller blocked, and who blocked them. Throws when it was not read: a message past a block is worse than none. */
export async function blocksOf(db: Db, id: string): Promise<{ mine: Set<string>; ofMe: Set<string> }> {
  const [a, b] = await Promise.all([
    db.from('athlete_blocks').select('blocked_athlete_id').eq('blocker_athlete_id', id),
    db.from('athlete_blocks').select('blocker_athlete_id').eq('blocked_athlete_id', id),
  ]);
  if (a.error || b.error) throw a.error ?? b.error;
  return {
    mine: new Set((a.data as { blocked_athlete_id: string }[]).map((r) => r.blocked_athlete_id)),
    ofMe: new Set((b.data as { blocker_athlete_id: string }[]).map((r) => r.blocker_athlete_id)),
  };
}

export async function packNames(db: Db): Promise<Map<string, string>> {
  const { data, error } = await db.from('groups').select('id, name');
  if (error) throw error;
  return new Map((data as { id: string; name: string }[]).map((g) => [String(g.id), g.name]));
}

export const personOut = (p: PersonRow, packs: Map<string, string>) =>
  ({ athleteId: p.id, name: p.name ?? '', avatarUrl: p.avatar_url ?? null, pack: p.group_id ? packs.get(String(p.group_id)) ?? null : null });

/** The caller's own view of a conversation: never what was held back from them. */
export const conversation = (me: Me, other: string, columns: string) =>
  me.db.from('member_messages').select(columns).eq('pair_key', pairKey(me.id, other)).or(`sender_id.eq.${me.id},held.eq.false`);

/** After the answer; outside a request there is no "after". */
export async function later(work: () => Promise<void>) {
  try { after(work); } catch { await work(); }
}

/**
 * The caller's app has just fetched what these people wrote: their messages are delivered (473). Never a held one, which the
 * caller does not get. It only makes a tick, so a failure never costs the answer; without the column nothing is written.
 */
export async function markDelivered(me: Me, senders: string[]): Promise<void> {
  if (!senders.length) return;
  const { error } = await me.db.from(MEMBER_CHAT_TABLE).update({ delivered_at: new Date().toISOString() })
    .eq('recipient_id', me.id).in('sender_id', senders).eq('held', false).is('delivered_at', null);
  if (error && !isMissingColumn(error)) console.error('[member-chat] delivered:', errorCode(error));
}
