import { randomBytes } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { keepScrambled, readPasswordMember, scrambleForLink, type MayUse, type PasswordSaved } from '@/lib/auth/member-password';
import { rightsNow, rowGivesMore, type RightsOf } from '@/lib/auth/row-powers';
import { signInAddressHash } from '@/lib/auth/sign-in-erase';
import { APP_URL } from '@/lib/constants';
import { keyed } from '@/lib/join-flow/limits';
import { EMAIL_ADDED } from '@/lib/onboarding/phone-link-step';

/**
 * A one-time link an admin sends a member, for choosing a password (`staff_password_reset`). It goes only to the address on the
 * account, lives an hour, works once, and nobody but the person sees the link or the password. A row says who sent it, for whom, when
 * and whether it was used; the link itself is kept only as a keyed hash. The table: supabase/drafts/member_password_links.NOT-RUN.sql.
 */
export const LINKS_TABLE = 'member_password_links';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const LINKS_A_DAY = 3;
/** An address this new waits: whoever just changed it must not get the link too. */
export const ADDRESS_NEW_MS = 7 * DAY_MS;

/** Where the link leads: a path on our site, in the server's settings. Not set = no page yet, and no link is made. */
export function linkPage(setting = process.env.PASSWORD_LINK_PAGE): string | null {
  const path = (setting ?? '').trim();
  return /^\/[a-z0-9/-]+$/i.test(path) && !path.startsWith('//') ? path : null;
}

const hashOf = (token: string) => keyed('password-link-v1', token);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

export type LinkStop = 'no_page' | 'not_found' | 'not_yourself' | 'more_rights' | 'not_available' | 'no_address' | 'address_new' | 'too_many';
export interface MadeLink { id: string; link: string; to: PasswordSaved }

/** Throws when anything could not be read: "could not check" is never "may". */
export async function makePasswordLink(db: SupabaseClient, by: { athleteId: string }, athleteId: string, mayUse: MayUse): Promise<MadeLink | LinkStop> {
  const page = linkPage();
  if (!page) return 'no_page';
  if (by.athleteId === athleteId) return 'not_yourself';
  const member = await readPasswordMember(db, athleteId);
  if (!member || !mayUse(member.facts)) return 'not_found';
  if (member.at.state !== 'can_set') return member.at.state;
  // As they are now, not as the session remembers them.
  const rights: RightsOf | null = await rightsNow(db, by.athleteId);
  if (!rights || await rowGivesMore(db, athleteId, rights)) return 'more_rights';
  const lately = await db.from('onboarding_events').select('id').eq('athlete_id', athleteId).eq('step', EMAIL_ADDED).gte('created_at', ago(ADDRESS_NEW_MS)).limit(1);
  if (lately.error) throw lately.error;
  if (lately.data?.length) return 'address_new';

  const address = signInAddressHash(member.at.email);
  if (!address) throw new Error('no key');
  const token = randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  const row = { athlete_id: athleteId, sent_by: by.athleteId, link_hash: hashOf(token), address_hash: address, created_at: now, expires_at: new Date(Date.now() + HOUR_MS).toISOString() };
  const { data, error } = await db.from(LINKS_TABLE).insert(row).select('id').single();
  if (error) throw error;
  const { id } = data as { id: string };
  // Written first and counted with itself, so many at once cannot all pass.
  const { count, error: countError } = await db.from(LINKS_TABLE).select('id', { count: 'exact', head: true }).eq('athlete_id', athleteId).gte('created_at', ago(DAY_MS));
  if (countError || typeof count !== 'number' || count > LINKS_A_DAY) {
    await db.from(LINKS_TABLE).delete().eq('id', id);
    if (countError || typeof count !== 'number') throw countError ?? new Error('not counted');
    return 'too_many';
  }
  // Only the newest one lives.
  const closed = await db.from(LINKS_TABLE).update({ expires_at: now }).eq('athlete_id', athleteId).neq('id', id).is('used_at', null).gt('expires_at', now);
  if (closed.error) throw closed.error;
  // After the #: it reaches the page, and no server's log.
  return { id, link: `${APP_URL}${page}#t=${token}`, to: { athleteId, email: member.at.email, name: member.at.name } };
}

/**
 * The link and a new password. `bad-link`: no such link, used, over an hour old, or the account or its address is not what it was.
 * It opens no session. The heavy work comes before the link is looked up.
 */
export async function takePasswordLink(db: SupabaseClient, token: unknown, password: string, ip: string, mayUse: MayUse): Promise<PasswordSaved | 'bad-link' | 'too-many'> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return 'bad-link';
  const hash = hashOf(token);
  const scrambled = await scrambleForLink(db, hash, password, ip);
  if (scrambled === 'too-many') return scrambled;
  const now = new Date().toISOString();
  const { data, error } = await db.from(LINKS_TABLE).select('id, athlete_id, address_hash').eq('link_hash', hash).is('used_at', null).gt('expires_at', now).maybeSingle();
  if (error) throw error;
  const row = data as { id: string; athlete_id: string; address_hash: string } | null;
  const member = row && await readPasswordMember(db, row.athlete_id);
  if (!row || member?.at.state !== 'can_set' || !mayUse(member.facts) || signInAddressHash(member.at.email) !== row.address_hash) return 'bad-link';
  // Of two at once with one link, one goes on.
  const taken = await db.from(LINKS_TABLE).update({ used_at: now }).eq('id', row.id).is('used_at', null).gt('expires_at', now).select('id');
  if (taken.error) throw taken.error;
  if (!taken.data?.length) return 'bad-link';
  try { await keepScrambled(db, row.athlete_id, scrambled); } catch (err) {
    await db.from(LINKS_TABLE).update({ used_at: null }).eq('id', row.id);
    throw err;
  }
  return { athleteId: row.athlete_id, email: member.at.email, name: member.at.name };
}
