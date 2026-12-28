import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { notifyAthlete } from '@/lib/push';
import { youthMessageCopy } from '@/lib/notifications/copy';
import { isStaffRow, sameWorldRecipients, youthAthleteIds } from './world';
import {
  YOUTH_MESSAGES_FEATURE, YOUTH_MESSAGES_TAB, YOUTH_MESSAGES_TABLE, YOUTH_MESSAGE_COLS, YOUTH_PAGE, YOUTH_PER_HOUR,
  toYouthMessage, type YouthMessage, type YouthMessageRow,
} from './messages';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * The server side of the U21 youth ↔ staff thread (set 13.12 C10): the gate, the reads, the
 * notifications. Route: /api/youth/messages. Contract: docs/native-contracts/youth-messages.md.
 *
 * Who is who, decided from the DB and never from the request:
 *   youth  the caller's own athlete row has `is_youth = true` (migration 414), status `active`, and their role's
 *          `messages` key is on in role_mobile_tab_permissions (migration 415 seeds it for `u21`). A youth row
 *          is the youth seat even if it also carries a staff extra role.
 *   staff  anyone else who is staff or the super user (`isStaff || isSuperUser`).
 *   anyone else — an adult runner, a viewer, an academy trainee — is refused (403), whatever they send.
 */

type Db = ReturnType<typeof createServerClient>;

export const youthErr = (status: number, code: string, error?: string, extra?: Record<string, unknown>, headers?: HeadersInit) =>
  NextResponse.json({ error: error ?? code, code, ...extra }, { status, ...(headers ? { headers } : {}) });

export type YouthGate =
  | { denied: Response }
  | { denied: null; caller: VerifiedCaller; db: Db; seat: 'youth'; youthId: string; youthName: string | null }
  | { denied: null; caller: VerifiedCaller; db: Db; seat: 'staff'; staffId: string | null };

/** The club-wide `youth_u21` switch. Club scope only; no table / any error = off. */
export async function youthU21On(db: Db): Promise<boolean> {
  try {
    const rows = await enablementRows(YOUTH_MESSAGES_FEATURE, db as never);
    return rows ? resolveClubScope(YOUTH_MESSAGES_FEATURE, rows) : false;
  } catch {
    return false;
  }
}

type CallerRow = { id: string; name?: string | null; role?: string | null; extra_roles?: string[] | null; status?: string | null; is_youth?: boolean | null };

/** Whether `role`'s `messages` key is on (role_mobile_tab_permissions). A missing row, or any error, is off. */
async function messagesKeyOn(db: Db, role: string | null | undefined): Promise<boolean> {
  if (!role) return false;
  try {
    const { data, error } = await db.from('role_mobile_tab_permissions').select('role, tab, enabled')
      .eq('role', role).eq('tab', YOUTH_MESSAGES_TAB).maybeSingle();
    if (error || !data) return false;
    return (data as { enabled?: boolean }).enabled === true;
  } catch {
    return false;
  }
}

/** Read an athlete row with `is_youth`. Before 414 the column is missing: nobody is youth. Error → throws. */
async function readYouthRow(db: Db, id: string): Promise<CallerRow | null> {
  const { data, error } = await db.from('athletes').select('id, name, role, extra_roles, status, is_youth').eq('id', id).maybeSingle();
  if (error) {
    if (isMissingColumn(error, 'is_youth')) {
      const r = await db.from('athletes').select('id, name, role, extra_roles, status').eq('id', id).maybeSingle();
      if (r.error) throw r.error;
      return r.data ? { ...(r.data as CallerRow), is_youth: false } : null;
    }
    throw error;
  }
  return (data as CallerRow) ?? null;
}

/**
 * 401 no session → 404 `feature_off` (flag off) → 403 `view_as` (a write while viewing as someone) →
 * the seat, or 403 `forbidden` for anyone who is neither the youth themself nor staff.
 */
export async function youthMessagesGate(request: Request, write: boolean): Promise<YouthGate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  if (!(await youthU21On(db))) return { denied: youthErr(404, 'feature_off', 'not found') };
  if (write && caller.viewingAsBy) return { denied: youthErr(403, 'view_as', 'Read-only while viewing as someone else') };

  const row = caller.athleteId ? await readYouthRow(db, caller.athleteId) : null;
  if (row && row.is_youth === true) {
    if (row.status !== 'active' || !(await messagesKeyOn(db, row.role))) return { denied: youthErr(403, 'forbidden') };
    return { denied: null, caller, db, seat: 'youth', youthId: row.id, youthName: row.name ?? null };
  }
  if (caller.isStaff || caller.isSuperUser) return { denied: null, caller, db, seat: 'staff', staffId: caller.athleteId ?? null };
  return { denied: youthErr(403, 'forbidden') };
}

/** A target for staff: an athlete who is youth now. Null = not a youth (or no such athlete). */
export async function youthTarget(db: Db, athleteId: string): Promise<CallerRow | null> {
  const row = await readYouthRow(db, athleteId);
  return row && row.is_youth === true && row.status !== 'removed' ? row : null;
}

async function namesOf(db: Db, ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const uniq = [...new Set(ids)].filter(Boolean);
  if (!uniq.length) return out;
  const { data, error } = await db.from('athletes').select('id, name').in('id', uniq);
  if (error) throw error;
  for (const r of (data || []) as { id: string; name: string | null }[]) out.set(r.id, r.name ?? null);
  return out;
}

/** One thread, newest page first from the DB, handed back oldest → newest. `before` = an ISO cursor. */
export async function readThread(db: Db, athleteId: string, before: string | null): Promise<{ messages: YouthMessage[]; hasMore: boolean }> {
  let q = db.from(YOUTH_MESSAGES_TABLE).select(YOUTH_MESSAGE_COLS).eq('athlete_id', athleteId);
  if (before) q = q.lt('created_at', before);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(YOUTH_PAGE);
  if (error) throw error;
  const rows = ((data || []) as YouthMessageRow[]).slice().reverse();
  const names = await namesOf(db, rows.map((r) => r.sender_id));
  return { messages: rows.map((r) => toYouthMessage(r, names)), hasMore: rows.length === YOUTH_PAGE };
}

export interface YouthThreadSummary {
  athleteId: string;
  name: string | null;
  lastMessage: YouthMessage;
  /** The last word is the youth's: nobody on staff has answered yet. */
  awaitingReply: boolean;
}

/** Staff: every youth thread with at least one message, latest first. Only athletes who are youth now. */
export async function listThreads(db: Db): Promise<YouthThreadSummary[]> {
  const youth = await youthAthleteIds(db);
  if (youth.failed) throw new Error('youth read failed');
  if (youth.ids.size === 0) return [];
  // Paged: `.limit(2000)` was cut at 1000, and a thread quiet for longer than that disappeared.
  const rows = await fetchAllRows<YouthMessageRow>((from, to) => db.from(YOUTH_MESSAGES_TABLE).select(YOUTH_MESSAGE_COLS)
    .in('athlete_id', [...youth.ids]).order('created_at', { ascending: false }).order('id').range(from, to));
  const latest = new Map<string, YouthMessageRow>();
  for (const r of rows) if (!latest.has(r.athlete_id)) latest.set(r.athlete_id, r);
  const names = await namesOf(db, [...latest.keys(), ...[...latest.values()].map((r) => r.sender_id)]);
  return [...latest.values()].map((r) => ({
    athleteId: r.athlete_id,
    name: names.get(r.athlete_id) ?? null,
    lastMessage: toYouthMessage(r, names),
    awaitingReply: r.sender_seat === 'youth',
  }));
}

/** Whether the youth has ever written in their thread (staff may only answer, never open one). */
export async function threadOpenedByYouth(db: Db, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from(YOUTH_MESSAGES_TABLE).select('id').eq('athlete_id', athleteId).eq('sender_seat', 'youth').limit(1);
  if (error) throw error;
  return (data || []).length > 0;
}

/** The youth's own sends in the last hour (for the rate limit). */
export async function recentYouthSends(db: Db, senderId: string, now: number): Promise<string[]> {
  const { data, error } = await db.from(YOUTH_MESSAGES_TABLE).select('created_at')
    .eq('sender_id', senderId).gte('created_at', new Date(now - 3_600_000).toISOString())
    .order('created_at', { ascending: false }).limit(YOUTH_PER_HOUR);
  if (error) throw error;
  return ((data || []) as { created_at: string }[]).map((r) => r.created_at);
}

/**
 * Who hears about a new message, inside the closed world (lib/youth/world.ts):
 *   youth wrote → the club's staff (not youth themselves, not removed / inactive);
 *   staff wrote → the youth, and nobody else.
 * Both lists pass `sameWorldRecipients` (staff cross freely; an adult runner never appears), and notifyAthlete
 * asks `suppressedForActor` again per recipient. Fails closed: a failed read notifies nobody.
 */
export async function youthMessageRecipients(db: Db, p: { seat: 'youth' | 'staff'; actorId: string; youthId: string }): Promise<string[]> {
  let ids: string[];
  if (p.seat === 'staff') {
    ids = [p.youthId];
  } else {
    const youth = await youthAthleteIds(db);
    if (youth.failed) return [];
    const { data, error } = await db.from('athletes').select('id, role, extra_roles, status');
    if (error) return [];
    ids = ((data || []) as CallerRow[])
      .filter((r) => isStaffRow(r) && !youth.ids.has(r.id) && r.status !== 'removed' && r.status !== 'inactive')
      .map((r) => r.id);
  }
  ids = ids.filter((id) => id !== p.actorId);
  if (!ids.length) return [];
  return sameWorldRecipients(db, p.actorId, ids);
}

/** Push + inbox row per recipient. Never the text (youthMessageCopy). A failed push never fails the send. */
export async function notifyYouthMessage(db: Db, p: { seat: 'youth' | 'staff'; actorId: string; youthId: string; youthName: string | null; messageId: string }): Promise<number> {
  let recipients: string[] = [];
  try {
    recipients = await youthMessageRecipients(db, p);
  } catch (e) {
    console.error('[youth/messages] recipients failed:', errorCode(e));
    return 0;
  }
  const toStaff = p.seat === 'youth';
  await Promise.all(recipients.map(async (id) => {
    try {
      await notifyAthlete({
        athleteId: id,
        kind: 'youth_message',
        actorAthleteId: p.actorId,
        copy: (locale) => youthMessageCopy(locale, { toStaff, youthName: p.youthName }),
        // Staff get the thread's youth (opaque id; the web home ignores it, the app opens that thread).
        url: toStaff ? `/dashboard?youth=${encodeURIComponent(p.youthId)}` : '/dashboard',
        tag: `youth-thread-${p.youthId}`,
        category: toStaff ? 'management' : 'coach',
        objectId: p.youthId,
      });
    } catch (e) {
      console.error('[youth/messages] notify failed:', errorCode(e));
    }
  }));
  return recipients.length;
}
