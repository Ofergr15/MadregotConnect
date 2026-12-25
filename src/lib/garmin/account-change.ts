import { WATCH_TEXT } from '@/lib/garmin/watch-text';
import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/encryption';
import { firstOpenDay, lastStartedDay } from '@/lib/watch/local-day';
import { ranDeliveries } from '@/lib/watch/ran';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { EARLIER_ACCOUNT, onEarlierAccount } from './earlier-account';

// Which Garmin account a delivery is on.
//
// 'success' in workout_deliveries means "on the Garmin account". A runner who connects another
// account has an empty one, while the rows of the earlier account said that everything was sent:
// the send after a connect (lib/watch/reconnect.ts) found nothing missing, and the site said "sent".
//
// The access token Garmin gives us is a JWT that names its account (`garmin_guid`). It is read here
// from what is already stored, with no request, and only a short hash of it leaves this file.
//
//   · connecting another account: the earlier account's coming rows are marked failed. No row is
//     deleted, and later sends leave them alone: they are not on this account;
//   · disconnecting drops the credential, so the coming rows are told whose they are first;
//   · connecting the same account changes nothing, and a runner who goes back to an earlier account
//     has its rows back: those workouts are still there.
//
// All of that is behind `garmin_account_change`, off by default: it holds only if Garmin's id is the same at
// every login of one account. With the switch off no row changes its status and every send is as it always
// was; whose the rows are is still noted, and the log says at each connect whether the account is the same.
//
// A token that names no account, or rows that can't be read: nothing changes.
//
// Whose a row is (the hash) is kept inside workout_data, the workout as sent, which no screen, answer
// or report carries. error_message is shown to coaches, so it holds plain words only.

type Db = Pick<SupabaseClient, 'from'>;

/** The key in workout_data. lib/watch/changes.ts leaves it out when it compares workouts. */
const REF = 'garminAccountRef';
/** The same, on the newest row alone: the account they disconnected. What the next connect is compared with. */
const LEFT = 'garminAccountLeft';

interface Row { id: string; status: string; error_message: string | null; device_confirmed_at: string | null; workout_data: Record<string, unknown> | null }

/** A short hash of the account a stored (or new) credential belongs to; null when it doesn't say. */
export function garminAccountRef(auth: unknown): string | null {
  try {
    const a = (typeof auth === 'string' ? decrypt(auth) : auth) as { tokens?: { oauth2?: { access_token?: unknown } } } | null;
    const token = a?.tokens?.oauth2?.access_token;
    if (typeof token !== 'string') return null;
    const id = (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { garmin_guid?: unknown } | null)?.garmin_guid;
    if (typeof id !== 'string' || !id.trim()) return null;
    return createHash('sha256').update(id.trim().toLowerCase()).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

const refOf = (row: Pick<Row, 'workout_data'>, key: string = REF): string | null => {
  const ref = row.workout_data?.[key];
  return typeof ref === 'string' ? ref : null;
};

/** The switch. Not read = off. */
export async function changeOn(db: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readClubEnablementRows(['garmin_account_change'], db as SupabaseClient);
    return !failed && resolveClubScope('garmin_account_change', rows ?? []);
  } catch {
    return false;
  }
}

/**
 * The rows a send or a removal may replace or delete at Garmin: not those on an earlier account. All of them
 * while the switch is off, which is asked only when there is such a row.
 */
export async function onThisAccount<T extends { status?: string | null; error_message?: string | null }>(db: Db, rows: T[]): Promise<T[]> {
  return rows.some(onEarlierAccount) && (await changeOn(db)) ? rows.filter((r) => !onEarlierAccount(r)) : rows;
}

/**
 * The runner's rows that hold a Garmin workout, from the first day a send still goes to (`today`: theirs, when their
 * phone said its zone). A workout that was run stays as it is, by the same rule as the send's (lib/watch/ran.ts).
 */
async function comingRows(db: Db, athleteId: string, today?: string): Promise<Row[]> {
  const { data, error } = await db.from('workout_deliveries')
    .select('id, status, error_message, device_confirmed_at, workout_data')
    .eq('athlete_id', athleteId).in('status', ['success', 'failed'])
    .not('garmin_workout_id', 'is', null).gte('workout_date', firstOpenDay(today));
  if (error) throw error;
  const rows = ((data || []) as Row[]).filter((r) => !r.device_confirmed_at);
  if (!rows.length) return rows;
  const ran = new Set((await ranDeliveries(db as Parameters<typeof ranDeliveries>[0], athleteId, firstOpenDay(today), lastStartedDay(today))).map((r) => r.id));
  return rows.filter((r) => !ran.has(r.id));
}

async function mark(db: Db, rows: Row[], patch: { status: string; error_message: string | null }) {
  if (!rows.length) return;
  const { error } = await db.from('workout_deliveries').update(patch).in('id', rows.map((r) => r.id));
  if (error) throw error;
}

/** Writes whose the rows are (null takes it off), each beside its own workout. */
async function stamp(db: Db, rows: Array<Pick<Row, 'id' | 'workout_data'>>, ref: string | null, key: string = REF) {
  const done = await Promise.all(rows.map((r) => {
    const data = { ...r.workout_data };
    delete data[key];
    return db.from('workout_deliveries').update({ workout_data: ref ? { ...data, [key]: ref } : data }).eq('id', r.id);
  }));
  const failed = done.find((x) => x.error);
  if (failed) throw failed.error;
}

/** Their newest row with a Garmin workout, of any date: nothing is sent between a disconnect and a connect. */
async function newestRow(db: Db, athleteId: string): Promise<Pick<Row, 'id' | 'workout_data'> | null> {
  const { data, error } = await db.from('workout_deliveries').select('id, workout_data')
    .eq('athlete_id', athleteId).not('garmin_workout_id', 'is', null)
    .order('created_at', { ascending: false }).order('id').limit(1);
  if (error) throw error;
  return ((data || []) as Array<Pick<Row, 'id' | 'workout_data'>>)[0] ?? null;
}

/** Yes or no only: does Garmin's token name its account, and is it the one before. Nothing of the account or the runner. */
const told = (stage: 'connect' | 'disconnect', ref: string | null, more = '') =>
  console.info(`[garmin-account] ${stage}: account told apart: ${ref ? 'yes' : 'no'}${more}`);

const warn = (athleteId: string, stage: string, err: unknown) =>
  console.warn('[garmin-account] rows not marked', { athleteId, stage, code: (err as { code?: string } | null)?.code ?? null });

/** The account that is connected now. Read before a new credential replaces it. */
export async function connectedAccountRef(db: Db, athleteId: string): Promise<string | null> {
  try {
    const { data } = await db.from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle();
    return garminAccountRef((data as { garmin_auth?: unknown } | null)?.garmin_auth ?? null);
  } catch {
    return null;
  }
}

/** After a new credential was stored, and before what waits for the watch is sent. Never throws. */
export async function accountConnected(db: Db, athleteId: string, before: string | null, tokens: unknown, today?: string): Promise<void> {
  const now = garminAccountRef({ tokens });
  let newest: Pick<Row, 'id' | 'workout_data'> | null = null;
  if (!before) {
    try { newest = await newestRow(db, athleteId); } catch (err) { warn(athleteId, 'last-account', err); }
  }
  // The credential that was replaced, or the one a disconnect dropped.
  const last = before ?? (newest && refOf(newest, LEFT));
  told('connect', now, `, same account: ${!now || !last ? 'not known' : now === last ? 'yes' : 'no'}`);
  if (!now) return;
  try {
    if (newest && refOf(newest, LEFT)) await stamp(db, [newest], null, LEFT);
    const rows = await comingRows(db, athleteId, today);
    const sent = rows.filter((r) => r.status === 'success');
    const others = sent.filter((r) => (refOf(r) ?? last ?? now) !== now);
    // Whose they are first: if that can't be written, no row changes its status.
    if (last) await stamp(db, others.filter((r) => !refOf(r)), last);
    let back: Row[] = [];
    if (await changeOn(db)) {
      await mark(db, others, { status: 'failed', error_message: EARLIER_ACCOUNT });
      back = rows.filter((r) => onEarlierAccount(r) && refOf(r) === now);
      await mark(db, back, { status: 'success', error_message: null });
    }
    await stamp(db, [...back, ...sent.filter((r) => refOf(r) === now)], null);
  } catch (err) {
    warn(athleteId, 'connect', err);
  }
}

/** A stored workout without the marks above and without its words' mark (./watch-text), for a comparison of its own (lib/academy/coach-tools-server). */
export function withoutAccountMark(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  const rest = { ...(data as Record<string, unknown>) };
  delete rest[REF];
  delete rest[LEFT];
  delete rest[WATCH_TEXT];
  return rest;
}

/** After a disconnect: `auth` is the credential that was just dropped. Never throws. */
export async function accountDisconnected(db: Db, athleteId: string, auth: unknown): Promise<void> {
  const ref = garminAccountRef(auth);
  told('disconnect', ref);
  if (!ref) return;
  try {
    await stamp(db, (await comingRows(db, athleteId)).filter((r) => r.status === 'success' && !refOf(r)), ref);
    const newest = await newestRow(db, athleteId);
    if (newest) await stamp(db, [newest], ref, LEFT);
  } catch (err) {
    warn(athleteId, 'disconnect', err);
  }
}
