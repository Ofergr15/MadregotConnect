import { StreamChat } from 'stream-chat';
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

/**
 * A chat token for one user. No expiry (the shipped apps and the web fetch one per screen and never
 * refresh it), but always with the time it was issued: Stream refuses a token WITHOUT it once that
 * user's tokens were ever revoked, so somebody removed and restored would never have chat again
 * (lib/stream/removal). A few seconds back, so a fast clock here is not "issued in the future" there.
 */
export function createChatToken(client: StreamChat, userId: string, issuedAt = Date.now()): string {
  return client.createToken(userId, undefined, Math.floor(issuedAt / 1000) - 5);
}

/** Users asked for at once. 30 is the only page size Stream's docs name for a user query. */
const USERS_PAGE = 30;

type StreamUserWrite = { id: string; name: string; image?: string };
const changes = (u: StreamUserWrite) => (u.image
  ? { id: u.id, set: { name: u.name, role: 'user', image: u.image } }
  : { id: u.id, set: { name: u.name, role: 'user' }, unset: ['image' as const] });

/**
 * When Stream will not say who it knows: ask with the write itself. A partial update that is refused as
 * a bad request (400 / 404) means there is no such user, so creating them revives no token. Any other
 * failure leaves that person as they are: a name can wait, and somebody known needs no write to chat.
 * Never a blind upsert: we keep no record of who was ever cut, so it could be somebody restored.
 */
async function saveWithoutAsking(client: StreamChat, users: StreamUserWrite[]): Promise<void> {
  await Promise.all(users.map(async (u) => {
    try {
      try {
        await client.partialUpdateUsers([changes(u)]);
      } catch (err) {
        const e = err as { code?: number; status?: number; response?: { status?: number } } | null;
        const status = e?.response?.status ?? e?.status;
        if (status !== 400 && status !== 404) throw err;
        await client.upsertUsers([{ ...u, role: 'user' }]);
      }
    } catch (err) {
      console.warn('stream user not refreshed', u.id, String((err as Error | null)?.message ?? err));
    }
  }));
}

/**
 * Name and photo onto people's Stream users. Somebody Stream already knows is updated FIELD BY FIELD:
 * its upsert replaces the user's data, and its docs do not say whether that includes the time their
 * tokens were revoked. If it does, the next chat open after a restore would bring a removed member's
 * old token back to life. Only somebody new to Stream, who has no token to revive, is upserted.
 */
export async function saveStreamUsers(client: StreamChat, users: StreamUserWrite[]): Promise<void> {
  for (let i = 0; i < users.length; i += USERS_PAGE) {
    const page = users.slice(i, i + USERS_PAGE);
    let known: Set<string>;
    try {
      const { users: found } = await client.queryUsers({ id: { $in: page.map((u) => u.id) } }, [], { limit: USERS_PAGE, presence: false });
      known = new Set(found.map((u) => u.id));
    } catch (err) {
      console.error('stream users not read; writing one by one', String((err as Error | null)?.message ?? err));
      await saveWithoutAsking(client, page);
      continue;
    }
    const old = page.filter((u) => known.has(u.id));
    const fresh = page.filter((u) => !known.has(u.id));
    if (old.length) await client.partialUpdateUsers(old.map(changes));
    if (fresh.length) await client.upsertUsers(fresh.map((u) => ({ ...u, role: 'user' })));
  }
}

export { CHANNEL_TYPE, AI_USER_ID, channelId } from './constants';
import { AI_USER_ID, AI_USER_NAME } from './constants';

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
 * A removed member is never written. Returns who they are, so a caller filling a room leaves them out
 * (and one unknown to Stream would fail the whole addMembers).
 */
export async function upsertStreamUsersFromAthletes(
  client: StreamChat,
  supabase: SupabaseClient,
  athleteIds: string[],
): Promise<Set<string>> {
  const ids = [...new Set(athleteIds.filter(Boolean))];
  const removed = new Set<string>();
  if (ids.length === 0) return removed;

  const { data: rows } = await supabase
    .from('athletes')
    .select('id, name, email, role, avatar_url, status')
    .in('id', ids);

  for (const row of rows ?? []) if (row.status === 'removed') removed.add(row.id);
  const here = (rows ?? []).filter((row) => row.status !== 'removed');
  if (!here.length) return removed;

  await saveStreamUsers(
    client,
    here.map((row) => {
      const roleLabel = roleToHebrew(row.role);
      const baseName = row.name || row.email || row.id;
      return {
        id: row.id,
        name: roleLabel ? `${baseName} · ${roleLabel}` : baseName,
        ...(row.avatar_url ? { image: row.avatar_url } : {}),
      };
    }),
  );
  return removed;
}

/**
 * athletes.coach_id references coaches.id, while Stream normally uses athletes.id.
 * Resolve across the two identity spaces by email and eagerly provision the coach.
 * A coach who was removed is no coach: null.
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

  const { data: coachAthlete } = await supabase
    .from('athletes')
    .select('id, name, email, status')
    .ilike('email', coach.email)
    .maybeSingle();

  if (coachAthlete?.status === 'removed') return null;

  const streamId = coachAthlete?.id || coach.email.toLowerCase();
  const name = coachAthlete?.name || coach.name || coach.email;
  const image = humanCoachAvatarUrl();
  await saveStreamUsers(client, [{ id: streamId, name: `${name} · מאמן`, image }]);

  return {
    athleteId: coachAthlete?.id || null,
    streamId,
    name,
    email: coach.email,
    image,
  };
}
