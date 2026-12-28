import type { createServerClient } from '@/lib/supabase/server';
import { isRosterTrainee } from '@/lib/academy/roster-trainee';
import { PeopleNotRead } from '@/lib/notifications/people-not-read';

/**
 * Item 142: between "it waits" and the owner's yes an hour can pass, and what a message says may no longer be so: the invitation was
 * cancelled, they were taken out again, the chat line was deleted. Asked right before each group of an approved send. Not true any more =
 * not sent. Not read = PeopleNotRead: nobody of the group is sent to, and the next run asks again.
 */
type Db = ReturnType<typeof createServerClient>;

export type Still =
  /** They have an open invitation to a test that was there by then, with a time that has not passed. */
  | { of: 'test_invite'; by: string }
  /** In the academy, or out of it; with this band; with exactly these coaches. */
  | { of: 'academy'; member: boolean; bandId?: string; coachIds?: string[] }
  /** The share is there, and they are in the pack it went to. */
  | { of: 'share'; id: string; groupId: string }
  /** The line is in the chat, and they are in it and did not mute it. */
  | { of: 'chat'; groupId: string; messageId: string }
  /** The update is there. `tagged`: and it still names them. */
  | { of: 'club_update'; id: string; tagged?: boolean };

interface Row { id: string; is_academy?: boolean | null; approved?: boolean | null; status?: string | null; academy_band_id?: string | null; academy_coach_id?: string | null; group_id?: string | null }
type Asked = { athleteId: string; still?: Still };

/** The invitation is written a moment before `by`, by another clock. And two presses within 2 minutes are one question, where the same words go once: the earlier press counts for the later invitation too. */
const CLOCKS_MS = 3 * 60_000;
const once = <T>(read: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= read()); };
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** For each of these, in order: is it still so. No condition = yes. */
export async function stillSo(db: Db, list: Asked[]): Promise<boolean[]> {
  if (!list.some((x) => x.still)) return list.map(() => true);
  const ids = [...new Set(list.map((x) => x.athleteId))];
  const rows = once(async () => {
    const { data, error } = await db.from('athletes').select('id, is_academy, approved, status, academy_band_id, academy_coach_id, group_id').in('id', ids);
    if (error) throw error;
    return new Map(((data ?? []) as Row[]).map((r) => [r.id, r]));
  });
  const coaches = once(async () => (await import('@/lib/academy/trainee-coaches')).coachIdsByTrainee(db, ids, [...(await rows()).values()].map((r) => ({ id: r.id, academy_coach_id: r.academy_coach_id ?? null })), { orThrow: true }));
  const invited = once(async () => {
    const { data, error } = await db.from('academy_test_invitations').select('athlete_id, proposed_slots, created_at').in('athlete_id', ids).eq('status', 'proposed');
    if (error) throw error;
    return (data ?? []) as Array<{ athlete_id: string; proposed_slots: unknown; created_at?: string | null }>;
  });
  const known = new Map<string, Promise<(athleteId: string) => boolean>>();
  const of = (key: string, read: () => Promise<(athleteId: string) => boolean>) => known.get(key) ?? known.set(key, read()).get(key)!;

  const ask = async ({ athleteId, still: s }: Asked): Promise<boolean> => {
    if (!s) return true;
    if (s.of === 'chat') return (await of(`chat ${s.messageId}`, () => inChat(db, s)))(athleteId);
    if (s.of === 'club_update') return (await of(`update ${s.id} ${!!s.tagged}`, () => ofUpdate(db, s)))(athleteId);
    const row = (await rows()).get(athleteId);
    if (!row) return false;
    if (s.of === 'share') return row.status === 'active' && row.group_id === s.groupId && (await of(`share ${s.id}`, () => hasShare(db, s.id)))(athleteId);
    if (s.of === 'test_invite') {
      const now = Date.now(), by = Date.parse(s.by) + CLOCKS_MS;
      return isRosterTrainee(row) && (await invited()).some((i) => i.athlete_id === athleteId && !(Date.parse(i.created_at ?? '') > by)
        && Array.isArray(i.proposed_slots) && i.proposed_slots.some((t) => Date.parse(String(t)) > now));
    }
    if (!s.member) return !row.is_academy && row.status !== 'removed';
    return isRosterTrainee(row) && (!s.bandId || row.academy_band_id === s.bandId) && (!s.coachIds || sameSet((await coaches()).get(athleteId) ?? [], s.coachIds));
  };
  try { return await Promise.all(list.map(ask)); } catch (err) { throw new PeopleNotRead('whether a message that waited is still so', err); }
}

async function hasShare(db: Db, id: string): Promise<(athleteId: string) => boolean> {
  const { data, error } = await db.from('workout_shares').select('id').eq('id', id).maybeSingle();
  if (error) throw error;
  return () => !!data;
}

async function ofUpdate(db: Db, s: Extract<Still, { of: 'club_update' }>): Promise<(athleteId: string) => boolean> {
  const { data, error } = await db.from('club_updates').select('body, author_athlete_id, deleted_at').eq('id', s.id).maybeSingle();
  if (error) throw error;
  const row = data as { body: string; author_athlete_id: string; deleted_at: string | null } | null;
  if (!row || row.deleted_at) return () => false;
  if (!s.tagged) return () => true;
  const { uniqueMentionedAthleteIds } = await import('@/lib/feed/mentions');
  const tagged = uniqueMentionedAthleteIds(row.body, row.author_athlete_id);
  return (id) => tagged.includes(id);
}

async function inChat(db: Db, s: Extract<Still, { of: 'chat' }>): Promise<(athleteId: string) => boolean> {
  const [{ getStreamServerClient }, { groupChatMembers }, { chatExclusions }] = await Promise.all([import('@/lib/stream/server'), import('@/lib/group-chat/server'), import('@/lib/group-chat/mutes')]);
  const line = await getStreamServerClient().getMessage(s.messageId).then((r) => r.message, (err: { status?: number; code?: number }) => {
    if (err?.status === 404 || err?.code === 16) return null; // Stream: there is no such message
    throw err;
  });
  if (!line || line.type === 'deleted' || line.deleted_at) return () => false;
  const roster = await groupChatMembers(db, s.groupId);
  if (!roster) return () => false;
  const { left, muted, readFailed } = await chatExclusions(db, s.groupId, roster.ids);
  if (readFailed) throw new Error('who left or muted the chat');
  return (id) => {
    const here = roster.ids.includes(id);
    if (!here && !roster.complete) throw new Error('who is in the chat');
    return here && !left.has(id) && !muted.has(id);
  };
}
