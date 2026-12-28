import { StreamChat } from 'stream-chat';
import { rowsAtAddress } from '@/lib/db/exact-address';
import type { SupabaseClient } from '@supabase/supabase-js';

let _client: StreamChat | null = null;

export function getStreamServerClient(): StreamChat {
  if (!_client) {
    const apiKey = process.env.STREAM_API_KEY;
    const apiSecret = process.env.STREAM_API_SECRET;
    if (!apiKey || !apiSecret) throw new Error('STREAM_API_KEY / STREAM_API_SECRET not configured');
    _client = StreamChat.getInstance(apiKey, apiSecret);
  }
  return _client;
}

export { CHANNEL_TYPE, AI_USER_ID, channelId } from './constants';
import { AI_USER_ID, AI_USER_NAME } from './constants';
import { isClosedRow } from '@/lib/auth/closed-row';
import { chatClosesOn } from './closes-switch';

/** Absolute avatar URL — Stream clients load this cross-origin. */
export function aiCoachAvatarUrl(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/aicoach.png`;
}

export function humanCoachAvatarUrl(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/coach-avatar.png`;
}

export type ResolvedCoachStreamUser = {
  athleteId: string | null;
  streamId: string;
  name: string;
  email: string;
  image: string;
};

function roleToHebrew(role: string | null | undefined): string {
  switch (role) {
    case 'admin':
      return 'מנהל';
    case 'coach':
    case 'academy_coach':
      return 'מאמן';
    case 'core_runner':
      return 'רץ ליבה';
    case 'runner':
      return 'רץ';
    case 'viewer':
      return 'צופה';
    default:
      return '';
  }
}

/** Ensure the aicoach bot user exists in Stream. Call once on channel creation. */
export async function ensureAiUser(client: StreamChat) {
  await client.upsertUser({
    id: AI_USER_ID,
    name: AI_USER_NAME,
    role: 'admin',
    image: aiCoachAvatarUrl(),
  });
}

/**
 * Sync Stream user profiles (name + avatar) for the given athlete ids so
 * message avatars show club photos instead of blank initials.
 *
 * Returns the ids among them who were removed from the club: not to be added to a channel, and their
 * Stream user is left alone (it carries the token revocation, lib/stream/end-chat). A failed read names nobody,
 * and so does `removed_member_chat_closes` while it is off: then everybody is written, as before.
 */
export async function upsertStreamUsersFromAthletes(
  client: StreamChat,
  supabase: SupabaseClient,
  athleteIds: string[],
): Promise<string[]> {
  const ids = [...new Set(athleteIds.filter(Boolean))];
  if (ids.length === 0) return [];

  const { data: rows } = await supabase
    .from('athletes')
    .select('id, name, email, role, avatar_url, status')
    .in('id', ids);

  if (!rows?.length) return [];

  // The switch is read only when somebody here was removed.
  const closed = rows.filter((row) => isClosedRow(row));
  const gone = closed.length && (await chatClosesOn(supabase)) ? closed.map((row) => String(row.id)) : [];
  const here = rows.filter((row) => !gone.includes(String(row.id)));
  if (here.length) await client.upsertUsers(
    here.map((row) => {
      const roleLabel = roleToHebrew(row.role);
      const baseName = row.name || row.email || row.id;
      return {
        id: row.id,
        name: roleLabel ? `${baseName} · ${roleLabel}` : baseName,
        role: 'user' as const,
        ...(row.avatar_url ? { image: row.avatar_url } : {}),
      };
    }),
  );
  return gone;
}

/**
 * athletes.coach_id references coaches.id, while Stream normally uses athletes.id.
 * Resolve across the two identity spaces by email and eagerly provision the coach.
 */
export async function resolveCoachStreamUser(
  client: StreamChat,
  supabase: SupabaseClient,
  runnerAthleteId: string,
): Promise<ResolvedCoachStreamUser | null> {
  const { data: runner } = await supabase
    .from('athletes')
    .select('coach_id')
    .eq('id', runnerAthleteId)
    .maybeSingle();
  if (!runner?.coach_id) return null;

  const { data: coach } = await supabase
    .from('coaches')
    .select('id, email, name')
    .eq('id', runner.coach_id)
    .maybeSingle();
  if (!coach?.email) return null;

  const { data: found, error } = await rowsAtAddress<{ id: string; name: string | null; email: string; status: string | null }>(
    supabase.from('athletes').select('id, name, email, status'), 'email', coach.email);
  // Not read is not "no such member": the chat would get a second user for the same coach.
  if (error) throw new Error(`coach not read: ${error.message}`);
  const coachAthlete = found.length === 1 ? found[0] : null;

  // Removed from the club: not a coach here any more, and an upsert would write over the token
  // revocation on their Stream user (lib/stream/end-chat).
  if (coachAthlete && isClosedRow(coachAthlete) && (await chatClosesOn(supabase))) return null;

  const streamId = coachAthlete?.id || coach.email.toLowerCase();
  const name = coachAthlete?.name || coach.name || coach.email;
  const image = humanCoachAvatarUrl();
  await client.upsertUser({
    id: streamId,
    name: `${name} · מאמן`,
    role: 'user',
    image,
  });

  return {
    athleteId: coachAthlete?.id || null,
    streamId,
    name,
    email: coach.email,
    image,
  };
}
