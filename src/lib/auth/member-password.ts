import type { SupabaseClient } from '@supabase/supabase-js';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isSignInEligible } from '@/lib/auth/apple-signin';
import { CODE_TTL_MS, MAX_ATTEMPTS, MAX_SENDS, SEND_WINDOW_MS, codeMatches, hashCode, newCode, normaliseCode } from '@/lib/auth/email-code';
import { isKnownPassword } from '@/lib/auth/known-password';
import { PasswordBusy, isPassword, scramble } from '@/lib/auth/password-hash';
import { memberAt } from '@/lib/auth/sign-in-record';
import { escapeLike } from '@/lib/db/like';
import type { AthleteFacts } from '@/lib/features/flags';
import { notifyLoginCode } from '@/lib/email';
import { adultWaiting } from '@/lib/join-flow/account';
import { checkCode, matchCode, putCodeBack, spendCodes, takeCode } from '@/lib/join-flow/codes';
import { addressProven, readJoiner } from '@/lib/join-flow/joiner';
import { keyed, networkOf } from '@/lib/join-flow/limits';
import { plainAddress } from '@/lib/join-flow/person';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * A password a member chose (`signin_password`, off by default; migration 467). A right password opens NOTHING by itself: it only
 * mails the sign-in code, and the session is made by /api/auth/email-code as before.
 *
 * Choosing or changing one asks for a fresh code from the member's own mailbox, not only for an open session: whoever holds
 * somebody's open phone must not be able to set it. That code has a key of its own, so it opens no sign-in, and a sign-in code
 * chooses no password. Neither the password nor an address is ever logged.
 */
export const PASSWORD_TABLE = 'member_passwords';
export const TRIES_TABLE = 'member_password_tries';
const QUARTER_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const KEEP_TRIES_MS = 48 * HOUR_MS;
/** Password sign-in alone rests; the mailed code and Apple stay open. */
export const PASSWORD_LIMITS = { samePlaceQuarter: 5, anywhereHour: 20, placeHour: 60, savesHour: 10, elsewhereHour: 10 } as const;

const since = (ms: number) => new Date(Date.now() - ms).toISOString();
/** The address is part of the key, as a keyed hash: once it changes, a code mailed to the old one fits nothing. */
export const addressMark = (email: string) => keyed('code-address-v1', email);
const codeKey = (athleteId: string, email: string) => `set-password:${athleteId}:${addressMark(email)}`;
/**
 * "Forgot" has a key of its own too: a code from there chooses nothing from inside, and the other way round. It also names the
 * network that asked for it: only tries from there are charged to it, so nobody elsewhere can use it up. An id and a keyed hash, so
 * as the start of a `like` pattern (a hash may hold `_`) it finds nobody else's.
 */
const forgotKeys = (athleteId: string, email: string) => `forgot-password:${athleteId}:${addressMark(email)}:`;
const networkMark = (ip: string) => keyed('password-place-v1', networkOf(ip));

/** On the public list of leaked passwords (lib/auth/known-password). Another one, please. */
export class PasswordKnown extends Error {
  constructor() { super('a known password'); this.name = 'PasswordKnown'; }
}
async function newPassword(password: string): Promise<string> {
  if (await isKnownPassword(password)) throw new PasswordKnown();
  return scramble(password);
}

async function counted(query: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await query;
  if (error || typeof count !== 'number') throw error ?? new Error('not counted');
  return count;
}

export interface PasswordStanding { state: 'can_set' | 'no_address' | 'not_available'; email: string; name: string | null; isSet: boolean }

/** Nobody's id: with it every read below is made as for a member, and finds nothing. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

const born = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/**
 * The birth dates the club holds for this member on their requests: the one that opened the account, and any with their address
 * proven. The new form's date stays there and is not copied to the account.
 */
async function askedBirthDates(db: SupabaseClient, athleteId: string, email: string): Promise<string[]> {
  const read = () => db.from('signup_requests').select('email, intake');
  const [own, sameAddress] = await Promise.all([
    read().eq('athlete_id', athleteId).limit(50), read().ilike('email', escapeLike(email || 'nobody@invalid')).limit(50),
  ]);
  if (own.error) throw own.error;
  if (sameAddress.error) throw sameAddress.error;
  type Asked = { email: string | null; intake: unknown };
  const proven = ((sameAddress.data ?? []) as Asked[]).filter((r) => (r.email ?? '').trim().toLowerCase() === email && addressProven(r.intake, r.email));
  return [...((own.data ?? []) as Asked[]), ...proven].flatMap((r) => born(readJoiner(r.intake)?.birthDate) ?? []);
}

/** The same reads whoever it is; null = no such member. Throws when anything could not be read. */
async function readMember(db: SupabaseClient, athleteId: string): Promise<{ at: PasswordStanding; scrambled: string | null; facts: AthleteFacts; waits: boolean } | null> {
  const read = (more: string) => db.from('athletes').select(`id, name, email, approved, status, birth_date, group_id, role, extra_roles, is_academy${more}`).eq('id', athleteId).maybeSingle();
  let { data, error } = await read(', is_youth');
  if (error && isMissingColumn(error, 'is_youth')) ({ data, error } = await read(''));
  if (error) throw error;
  const kept = await db.from(PASSWORD_TABLE).select('scrambled').eq('athlete_id', athleteId).maybeSingle();
  if (kept.error) throw kept.error;
  const asked = await askedBirthDates(db, athleteId, ((data as { email?: string | null } | null)?.email ?? '').trim().toLowerCase());
  if (!data) return null;
  const row = data as unknown as { name: string | null; email: string | null; approved: boolean | null; status: string; birth_date: string | null; is_youth?: boolean | null; group_id: string | null; role: string | null; extra_roles: string[] | null; is_academy: boolean | null };
  const scrambled = (kept.data as { scrambled: string } | null)?.scrambled ?? null;
  const email = (row.email ?? '').trim().toLowerCase();
  const facts: AthleteFacts = { id: athleteId, groupId: row.group_id, role: row.role, extraRoles: row.extra_roles ?? [], isAcademy: !!row.is_academy };
  // Under 21 on the account or on a request = no. Written on neither = no as well: they keep the mailed code and Apple.
  const under21 = isUnder21(row) || asked.some((birth_date) => isUnder21({ birth_date }));
  const closed = under21 || (!born(row.birth_date) && !asked.length) || !isSignInEligible(row as never);
  const state = closed ? 'not_available' : plainAddress(email) ? 'can_set' : 'no_address';
  // An account that waits for the approval (lib/join-flow/account).
  const waits = row.approved === false && row.status === 'invited' && !row.is_academy && !under21 && plainAddress(email);
  return { at: { state, email, name: row.name, isSet: !!scrambled }, scrambled, facts, waits };
}

/** Throws when anything could not be read: "could not check" is never "may". */
export async function passwordStanding(db: SupabaseClient, athleteId: string): Promise<PasswordStanding> {
  const member = await readMember(db, athleteId);
  if (!member) throw new Error('member not read');
  return member.at;
}

export type MayUse = (member: AthleteFacts) => boolean;
type TryRule = { by: 'who' | 'place' | 'both'; ms: number; max: number };

/**
 * One more try? Written first and counted with itself, so many at once cannot all pass. A refused one is taken out again: only
 * tries that were really compared count, so knocking on a closed door does not keep it closed.
 */
async function takeTry(db: SupabaseClient, who: string, place: string, rules: readonly TryRule[]): Promise<boolean> {
  await db.from(TRIES_TABLE).delete().lt('created_at', since(KEEP_TRIES_MS));
  const { data, error } = await db.from(TRIES_TABLE).insert({ who, place, created_at: new Date().toISOString() }).select('id').single();
  if (error) throw error;
  const counts = await Promise.all(rules.map((r) => {
    let q = db.from(TRIES_TABLE).select('id', { count: 'exact', head: true });
    if (r.by !== 'place') q = q.eq('who', who);
    if (r.by !== 'who') q = q.eq('place', place);
    return counted(q.gte('created_at', since(r.ms)));
  }));
  if (counts.every((n, i) => n <= rules[i].max)) return true;
  const gone = await db.from(TRIES_TABLE).delete().eq('id', (data as { id: string }).id);
  if (gone.error) throw gone.error;
  return false;
}

/** Written first and counted with itself, so many at once cannot all pass. */
export const makePasswordCode = (db: SupabaseClient, athleteId: string, email: string) => makeCodeFor(db, codeKey(athleteId, email));

export async function makeCodeFor(db: SupabaseClient, key: string): Promise<string | 'too-many'> {
  const sent = () => counted(db.from('login_codes').select('id', { count: 'exact', head: true }).eq('email', key).gte('created_at', since(SEND_WINDOW_MS)));
  if (await sent() >= MAX_SENDS) return 'too-many';
  const code = newCode();
  const hash = hashCode(key, code);
  if (!hash) throw new Error('no key');
  const { data, error } = await db.from('login_codes').insert({ email: key, code_hash: hash, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() }).select('id').single();
  if (error) throw error;
  if (await sent() <= MAX_SENDS) return code;
  await db.from('login_codes').delete().eq('id', (data as { id: string }).id);
  return 'too-many';
}

async function keep(db: SupabaseClient, athleteId: string, scrambled: string): Promise<void> {
  const { error } = await db.from(PASSWORD_TABLE).upsert({ athlete_id: athleteId, scrambled, changed_at: new Date().toISOString() }, { onConflict: 'athlete_id' });
  if (error) throw error;
}

/** One save at a time for each member on a server, so nobody holds more than one of the places of the scrambling. */
const saving = new Set<string>();

export async function savePassword(db: SupabaseClient, athleteId: string, email: string, password: string, typedCode: unknown): Promise<'saved' | 'wrong' | 'used-up'> {
  if (normaliseCode(typedCode).length !== 6) return 'wrong';
  if (saving.has(athleteId)) throw new PasswordBusy();
  saving.add(athleteId);
  try {
    const key = codeKey(athleteId, email);
    // The heavy work only for whoever has a mailed code that still lives, and only so many times an hour.
    const live = await db.from('login_codes').select('id').eq('email', key).gt('expires_at', new Date().toISOString()).lt('attempts', MAX_ATTEMPTS).limit(1);
    if (live.error) throw live.error;
    if (!live.data?.length) return 'wrong';
    if (!await takeTry(db, keyed('password-save-v1', athleteId), 'save', [{ by: 'who', ms: HOUR_MS, max: PASSWORD_LIMITS.savesHour }])) return 'used-up';
    // Before the code is tried: no place for the work now must not cost the person a try.
    const scrambled = await newPassword(password);
    const checked = await checkCode(db, key, typedCode);
    if (checked !== 'right') return checked;
    // The code goes first: used once, whatever happens to the save.
    await spendCodes(db, key);
    await keep(db, athleteId, scrambled);
    return 'saved';
  } finally { saving.delete(athleteId); }
}

/**
 * The password typed at sign-in. `wrong` also for an address the club does not know, a member with no password, and one the
 * switch is not on for (`mayUse`): the same reads, the same work and the same answer.
 *
 * `browser` = the signed mark of a browser that signed in as this very member before (lib/auth/device-token; the caller checks it).
 * It has its own five tries, and other people's tries never stop it. The app sends no such mark yet.
 */
export async function checkPassword(
  db: SupabaseClient, email: string, password: string, from: { ip: string; browser: string | null; waitingToo?: boolean }, mayUse: MayUse,
): Promise<'right' | 'wrong' | 'too-many'> {
  const who = keyed('password-who-v1', email);
  const place = from.browser ? keyed('password-browser-v1', from.browser) : keyed('password-place-v1', networkOf(from.ip));
  const own: TryRule = { by: 'both', ms: QUARTER_MS, max: PASSWORD_LIMITS.samePlaceQuarter };
  const rules: TryRule[] = from.browser ? [own]
    : [own, { by: 'who', ms: HOUR_MS, max: PASSWORD_LIMITS.anywhereHour }, { by: 'place', ms: HOUR_MS, max: PASSWORD_LIMITS.placeHour }];
  if (!await takeTry(db, who, place, rules)) return 'too-many';

  const member = await readMember(db, await memberAt(db, email) ?? NOBODY);
  // Asked for every address alike, only while people who wait may have a password.
  const adult = from.waitingToo ? await adultWaiting(db, email) : false;
  const open = member?.at.state === 'can_set' || (!!member?.waits && adult);
  return await isPassword(password, member && open && mayUse(member.facts) ? member.scrambled : null) ? 'right' : 'wrong';
}

/** For whoever is not signed in: by the place alone, so a stranger's tries never close "forgot" for the member. Tries at a code: codeOfForgot. */
const strangerRules: readonly TryRule[] = [
  { by: 'both', ms: QUARTER_MS, max: PASSWORD_LIMITS.samePlaceQuarter }, { by: 'place', ms: HOUR_MS, max: PASSWORD_LIMITS.placeHour },
];

/** "Forgot": the code, to the member's own address. Runs AFTER the answer, which is one for every address. Logs no address. */
export async function mailForgotCode(db: SupabaseClient, email: string, ip: string, mayUse: MayUse): Promise<void> {
  const athleteId = await memberAt(db, email);
  const member = athleteId ? await readMember(db, athleteId) : null;
  if (!athleteId || member?.at.state !== 'can_set' || !mayUse(member.facts)) return;
  const code = await makeCodeFor(db, forgotKeys(athleteId, member.at.email) + networkMark(ip));
  if (code === 'too-many') return void console.warn('[password/forgot] this member had their codes, not mailed');
  const mail = await notifyLoginCode({ email: member.at.email, code, name: member.at.name, athleteId, toConfirm: 'password' });
  if (!mail.ok && mail.status !== 'skipped') console.error('[password/forgot] mail not accepted', mail.code);
}

/**
 * Which code of "forgot" is this? One that this network asked for: five tries, charged to it as to every code. One that another network
 * asked for (the mail was read on another connection): from a pool of tries over all networks, counted by the address as typed, whoever
 * it is. When the pool is used up, only the network that asked can go on; so nobody elsewhere can stop the member, and the guesses at
 * one member's codes have an end.
 */
async function codeOfForgot(db: SupabaseClient, keys: string, email: string, typed: unknown, ip: string): Promise<{ key: string; id: string } | 'wrong' | 'too-many'> {
  const own = keys + networkMark(ip);
  const here = await matchCode(db, own, typed);
  if (here.answer === 'right') return { key: own, id: here.id };
  if (!await takeTry(db, keyed('password-forgot-elsewhere-v1', email), 'elsewhere', [{ by: 'who', ms: HOUR_MS, max: PASSWORD_LIMITS.elsewhereHour }])) return 'too-many';
  const { data, error } = await db.from('login_codes').select('id, email, code_hash').like('email', `${keys}%`)
    .gt('expires_at', new Date().toISOString()).lt('attempts', MAX_ATTEMPTS).order('created_at', { ascending: false }).limit(20);
  if (error) throw error;
  const code = normaliseCode(typed);
  const there = ((data ?? []) as Array<{ id: string; email: string; code_hash: string }>).find((c) => c.email !== own && codeMatches(c.email, code, c.code_hash));
  return there ? { key: there.email, id: there.id } : 'wrong';
}

export interface PasswordSaved { athleteId: string; email: string; name: string | null }

/**
 * The code of "forgot" and a new password. It opens no session: the person signs in with it, and gets the sign-in code. `wrong` is
 * also an address the club does not know, a member it is not on for, and a code that is used up. The heavy work comes before anybody
 * is looked up, so a full server and a known password are said to everybody alike.
 */
export async function saveForgotten(db: SupabaseClient, email: string, password: string, typed: unknown, ip: string, mayUse: MayUse): Promise<PasswordSaved | 'wrong' | 'too-many'> {
  if (normaliseCode(typed).length !== 6) return 'wrong';
  if (!await takeTry(db, keyed('password-forgot-v1', email), networkMark(ip), strangerRules)) return 'too-many';
  const scrambled = await newPassword(password);
  const athleteId = await memberAt(db, email) ?? NOBODY;
  const member = await readMember(db, athleteId);
  const keys = forgotKeys(athleteId, member?.at.email ?? email);
  const code = await codeOfForgot(db, keys, email, typed, ip);
  if (code === 'too-many') return code;
  if (code === 'wrong' || member?.at.state !== 'can_set' || !mayUse(member.facts)) return 'wrong';
  // Of two at once with one code, one goes on. A save that failed gives the code back.
  const spent = await takeCode(db, code.key, code.id);
  if (!spent) return 'wrong';
  try {
    // The codes other networks asked for go too.
    const rest = await db.from('login_codes').delete().like('email', `${keys}%`);
    if (rest.error) throw rest.error;
    await keep(db, athleteId, scrambled);
  } catch (err) {
    await putCodeBack(db, spent);
    throw err;
  }
  return { athleteId, email: member.at.email, name: member.at.name };
}

/** Somebody who waits for the approval, right after they proved the address and sent the form (lib/join-flow/account). */
export async function saveWaiting(db: SupabaseClient, athleteId: string, password: string, mayUse: MayUse): Promise<'saved' | 'not-available' | 'too-many'> {
  const member = await readMember(db, athleteId);
  if (!member?.waits || !mayUse(member.facts) || !await adultWaiting(db, member.at.email)) return 'not-available';
  if (!await takeTry(db, keyed('password-save-v1', athleteId), 'save', [{ by: 'who', ms: HOUR_MS, max: PASSWORD_LIMITS.savesHour }])) return 'too-many';
  await keep(db, athleteId, await newPassword(password));
  return 'saved';
}

/** The staff's link (lib/auth/password-link): a try counts for the link and for the place, before the heavy work. */
export async function scrambleForLink(db: SupabaseClient, linkHash: string, password: string, ip: string): Promise<string | 'too-many'> {
  return await takeTry(db, linkHash, networkMark(ip), strangerRules) ? newPassword(password) : 'too-many';
}
export { keep as keepScrambled, readMember as readPasswordMember };
