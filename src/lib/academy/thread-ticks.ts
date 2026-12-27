import type { SupabaseClient } from '@supabase/supabase-js';
import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { SMALL_CHAT, chatReceipts, readReceiptsOn, surelyAdult } from '@/lib/chat-receipts';
import { featureKnown, isFeatureEnabled } from '@/lib/features/server';
import { coachIdsOf } from './trainee-coaches';

/**
 * "Read" in the conversation of a trainee and their coaches. The two sides are the trainee and the coaches; admins and
 * academy managers can read it too, but they are no side: their reading counts for nothing and they are told nothing.
 * The people and their setting go by lib/chat-receipts.ts (up to 8, everybody surely 21, whoever turned it off neither
 * shows nor sees). Switch: `native_chat_bubbles`, the one the app draws the ticks by, asked for the viewer.
 * Nothing is stored here: the times are the chat service's own.
 */
export const THREAD_TICKS_SWITCH = 'native_chat_bubbles';

type Db = ReturnType<typeof createServerClient>;
type Viewer = Pick<VerifiedCaller, 'athleteId' | 'viewingAsBy'>;

/** The part of a Stream channel's state that this reads. */
export interface ThreadReads {
  read?: Record<string, { last_read?: Date | string | null } | undefined>;
  members?: Record<string, { created_at?: string | null } | undefined>;
}

/** Somebody added to a conversation gets a read time of that moment, before they read anything. */
const JOIN_MS = 2_000;

/** When this person last read, or null: never, not in the conversation, or only just added to it. */
export function readAtOf(state: ThreadReads, id: string): number | null {
  const joined = Date.parse(state.members?.[id]?.created_at ?? '');
  const last = state.read?.[id]?.last_read;
  const at = last ? new Date(last).getTime() : NaN;
  if (!Number.isFinite(joined) || !Number.isFinite(at)) return null;
  return at - joined > JOIN_MS ? at : null;
}

async function ticksOn(db: Db, viewer: Viewer): Promise<boolean> {
  if (!viewer.athleteId || viewer.viewingAsBy) return false;
  return isFeatureEnabled(THREAD_TICKS_SWITCH, viewer.athleteId, db).catch(() => false);
}

/**
 * Up to when the other side has read: every message until then is read. null = not yet. undefined = nothing to say, and
 * the answer never says why (the switch, not a side, too many, an age, somebody's setting, a read that failed).
 * With several coaches the trainee gets the earliest of their times, so "read" is always true of all of them.
 */
export async function otherSideReadUpTo(db: Db, viewer: Viewer, traineeId: string, state: ThreadReads | null): Promise<string | null | undefined> {
  const me = viewer.athleteId;
  if (!state || !me || !(await ticksOn(db, viewer))) return undefined;
  try {
    // Read again, strictly: a coach who is missing from the list would be counted as one who read.
    const coaches = (await coachIdsOf(db, traineeId, undefined, { orThrow: true })).filter((id) => id !== traineeId);
    if (!coaches.length || (me !== traineeId && !coaches.includes(me))) return undefined;
    const facts = await chatReceipts(db as unknown as SupabaseClient, [traineeId, ...coaches]);
    const others = me === traineeId ? coaches : [traineeId];
    if (!facts || facts.off.includes(me) || others.some((id) => facts.off.includes(id))) return undefined;
    const times = others.map((id) => readAtOf(state, id));
    return times.every((t): t is number => t !== null) ? new Date(Math.min(...times)).toISOString() : null;
  } catch {
    return undefined;
  }
}

/** A trainee of the viewer's own, with all their coaches. */
export interface OwnRow { id: string; coaches: readonly string[] }
interface PersonRow { id: string; role?: string | null; birth_date?: string | null; is_youth?: boolean | null; notification_prefs?: unknown }

/**
 * The staff list's "the trainee read the newest message", by the same rule as otherSideReadUpTo. Switch known to be off =
 * every row as it was (null). On = only the rows of the viewer's own trainees, where everybody is surely 21, up to 8, and
 * neither of the two turned it off. The switch or the people could not be read = no row shows it.
 */
export async function rowsThatShowRead(db: Db, viewer: Viewer, own: readonly OwnRow[]): Promise<ReadonlySet<string> | null> {
  const me = viewer.athleteId;
  if (!me) return null;
  const on = await featureKnown(THREAD_TICKS_SWITCH, me, db).catch(() => null);
  if (on === false) return null;
  if (on === null || viewer.viewingAsBy || !own.length) return new Set();
  try {
    const ids = [...new Set([me, ...own.flatMap((o) => [o.id, ...o.coaches])])];
    const { data, error } = await db.from('athletes').select('id, role, birth_date, is_youth, notification_prefs').in('id', ids);
    if (error || !data) return new Set();
    const people = new Map((data as unknown as PersonRow[]).map((r) => [r.id, r]));
    const shows = (id: string) => { const r = people.get(id); return !!r && readReceiptsOn(r.notification_prefs); };
    const adult = (id: string) => { const r = people.get(id); return !!r && surelyAdult(r); };
    if (!shows(me)) return new Set();
    return new Set(own.filter((o) => {
      const all = [...new Set([o.id, ...o.coaches])];
      return o.id !== me && all.length <= SMALL_CHAT && all.every(adult) && shows(o.id);
    }).map((o) => o.id));
  } catch {
    return new Set();
  }
}
