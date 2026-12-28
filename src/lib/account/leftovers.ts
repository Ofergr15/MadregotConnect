import { withCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DELETED_PROOF_COLUMNS, hasDeletedAddress, isProvenDeleted, type DeletedProofRow } from '@/lib/account/deleted-proof';
import { stravaLoginEmail } from '@/lib/admin/purge-athlete';
import { eraseStoredIds } from '@/lib/account/stored-ids';
import { eraseSignInsAt } from '@/lib/auth/sign-in-erase';
import { rowsAtAddress } from '@/lib/db/exact-address';

// ═════════════════════════════════════════════════════════════════════════════
// The other places a deleted member's name, email and phone are written.
//
// `anonymise_athlete` (193) blanks the athletes row. These tables hold their own COPY of
// who the person is, and kept it: the join request, the academy card, the feedback form,
// a test result (shown on the public site by name) and so on. The rows stay, because the
// club counts them; the person comes out of them.
//
// Everything is found by `athlete_id`, never by a phone or a name, so nobody else's row can
// match. A join request may have no athlete_id, so `claimOwnRequests` first puts it on the
// rows with the member's own address, while that address is still known. From then on the
// work can be repeated at any time, also from the nightly job (`sweepDeletedLeftovers`).
// docs/data-retention.md lists what remains after each kind of deletion.
// ═════════════════════════════════════════════════════════════════════════════

/** "Deleted account": gender-neutral, unlike the name 193 writes on the athletes row. */
export const FORMER_MEMBER = 'חשבון שנמחק';
/** The address `anonymise_athlete` leaves, as a LIKE pattern. */
const DELETED_EMAIL_LIKE = 'deleted+%@invalid';

type Row = Record<string, unknown> & { id: string };
interface Copy {
  table: string;
  /** The column that IS the person. */
  key: string;
  /** Columns to blank, and with what. */
  blank: Record<string, null | string | ((row: Row) => unknown)>;
  /** Written along, when the row is changed anyway. */
  also?: (row: Row) => Record<string, unknown>;
}

export const COPIES: readonly Copy[] = [
  {
    table: 'signup_requests', key: 'athlete_id',
    // NOT NULL, and unique among waiting requests: a placeholder per row.
    // `intake` (158): what they answered when they asked to join.
    blank: { email: (r) => `deleted+${r.id}@invalid`, full_name: null, phone: null, notify_email: null, intake: null, status: (r) => (r.status === 'pending' ? 'rejected' : r.status) },
    // A request still waiting for a deleted account must not sit in the approval queue.
    also: (r) => (r.status === 'pending' ? { rejected_at: new Date().toISOString(), rejected_by: 'account-deleted' } : {}),
  },
  // The form's answers hold the first and last name, and health answers.
  // The Strava id: it is unique, so keeping it locks its owner out of Strava if they join again.
  { table: 'athletes', key: 'id', blank: { academy_intake: null, strava_athlete_id: null } },
  { table: 'academy_candidates', key: 'athlete_id', blank: { name: FORMER_MEMBER, email: null, phone: null, intake: null } },
  { table: 'feedback', key: 'athlete_id', blank: { athlete_name: FORMER_MEMBER, athlete_email: null } },
  { table: 'benchmark_results', key: 'athlete_id', blank: { athlete_name: FORMER_MEMBER } },
  { table: 'store_orders', key: 'athlete_id', blank: { contact_phone: null } },
  // What staff wrote about why they left. The reason and the dates stay, for the counts.
  { table: 'member_lifecycle_events', key: 'athlete_id', blank: { note: null } },
  { table: 'athlete_merge_log', key: 'real_id', blank: { duplicate_name: null } },
];

const missingTable = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
const missingColumn = (e: { code?: string } | null) => !!e && (e.code === '42703' || e.code === 'PGRST204');
type Answer = { data?: unknown; error: { code?: string; message?: string } | null };

/** One call, asked again once if it fails for anything but a migration not applied. Never throws. */
async function twice(what: () => PromiseLike<unknown>): Promise<Answer> {
  const once = async (): Promise<Answer> => {
    try { return (await what()) as Answer; } catch (err) { return { error: { message: (err as Error)?.message || 'failed' } }; }
  };
  const first = await once();
  return first.error && !missingTable(first.error) && !missingColumn(first.error) ? once() : first;
}

const realAddresses = (emails: Array<string | null | undefined>) =>
  [...new Set(emails.filter((e): e is string => !!e && !/@invalid$/i.test(e)).map((e) => e.trim().toLowerCase()))];

/**
 * Put `athlete_id` on the member's own join requests that lack it, by their own address. Harmless on a
 * living account, and the only step that needs the address, so it runs before anything is deleted: when
 * it fails the deletion stops with nothing changed. Returns an error string, or null.
 */
export async function claimOwnRequests(db: SupabaseClient, athleteId: string, emails: Array<string | null | undefined>): Promise<string | null> {
  for (const email of realAddresses(emails)) {
    const found = await twice(() => rowsAtAddress(db.from('signup_requests').select('id, email').is('athlete_id', null), 'email', email));
    const ids = ((found.data ?? []) as Row[]).map((r) => r.id);
    const { error } = found.error || !ids.length ? found
      : await twice(() => db.from('signup_requests').update({ athlete_id: athleteId }).in('id', ids).is('athlete_id', null));
    if (error && !missingTable(error) && !missingColumn(error)) return `signup_requests: ${withCode(error)}`;
  }
  return null;
}

/** The rows of one table that still name the person, with only the columns this database has. */
async function readCopy(db: SupabaseClient, copy: Copy, athleteId: string): Promise<{ rows: Row[]; columns: string[]; error?: string }> {
  const read = (cols: string[]) => twice(() => db.from(copy.table).select(['id', ...cols].join(', ')).eq(copy.key, athleteId));
  let columns = Object.keys(copy.blank);
  let r = await read(columns);
  if (missingColumn(r.error)) {
    const known = await Promise.all(columns.map(async (c) => !missingColumn((await read([c])).error)));
    columns = columns.filter((_, i) => known[i]);
    if (columns.length === 0) return { rows: [], columns };
    r = await read(columns);
  }
  if (missingTable(r.error)) return { rows: [], columns };
  if (r.error) return { rows: [], columns, error: `${copy.table}: ${withCode(r.error)}` };
  return { rows: (r.data ?? []) as Row[], columns };
}

export interface LeftoverReport { found: number; failed: string[] }

/**
 * Take the person out of every copy. Idempotent (a clean row is not written), repeatable, never throws.
 * `write: false` only counts.
 */
export async function eraseIdentityCopies(db: SupabaseClient, athleteId: string, opts: { write?: boolean } = {}): Promise<LeftoverReport> {
  const write = opts.write ?? true;
  const report: LeftoverReport = { found: 0, failed: [] };
  for (const copy of COPIES) {
    const { rows, columns, error } = await readCopy(db, copy, athleteId);
    if (error) { report.failed.push(error); continue; }
    for (const row of rows) {
      const patch: Record<string, unknown> = {};
      for (const c of columns) {
        const to = copy.blank[c];
        const value = typeof to === 'function' ? to(row) : to;
        if ((row[c] ?? null) !== value) patch[c] = value;
      }
      if (Object.keys(patch).length === 0) continue;
      report.found++;
      if (!write) continue;
      const { error: e } = await twice(() => db.from(copy.table).update({ ...patch, ...(copy.also?.(row) ?? {}) }).eq('id', row.id).eq(copy.key, athleteId));
      if (e) report.failed.push(`${copy.table}: ${withCode(e)}`);
    }
  }
  // Account-claim mails: the row is nothing but an address and a token.
  for (const key of ['target_athlete_id', 'shell_athlete_id']) {
    const { data, error } = await twice(() => (write
      ? db.from('athlete_claims').delete().eq(key, athleteId).select('id')
      : db.from('athlete_claims').select('id').eq(key, athleteId)));
    if (error && !missingTable(error)) report.failed.push(`athlete_claims: ${withCode(error)}`);
    else report.found += ((data ?? []) as unknown[]).length;
  }
  // The record of sign-ins (lib/auth/sign-in-record): times and a kind of device, nothing the club counts.
  {
    const { data, error } = await twice(() => (write
      ? db.from('sign_in_sessions').delete().eq('athlete_id', athleteId).select('session_id')
      : db.from('sign_in_sessions').select('session_id').eq('athlete_id', athleteId)));
    if (error && !missingTable(error)) report.failed.push(`sign_in_sessions: ${withCode(error)}`);
    else report.found += ((data ?? []) as unknown[]).length;
  }
  // The password they chose, and the links the staff sent for one (lib/auth/member-password, lib/auth/password-link).
  for (const table of ['member_passwords', 'member_password_links']) {
    const { data, error } = await twice(() => (write
      ? db.from(table).delete().eq('athlete_id', athleteId).select('athlete_id')
      : db.from(table).select('athlete_id').eq('athlete_id', athleteId)));
    if (error && !missingTable(error)) report.failed.push(`${table}: ${withCode(error)}`);
    else report.found += ((data ?? []) as unknown[]).length;
  }
  const stored = await eraseStoredIds(db, athleteId, { write });
  report.found += stored.found;
  report.failed.push(...stored.failed);
  return report;
}

/** One-time sign-in codes and handoffs sent to the member's own address (they also expire on their own), and the sign-ins
 *  recorded at it, or at `logins`, with no member. */
export async function eraseSignInTraces(db: SupabaseClient, emails: Array<string | null | undefined>, logins: Array<string | null> = []): Promise<string[]> {
  const failed: string[] = await eraseSignInsAt(db, [...realAddresses(emails), ...logins]);
  for (const email of realAddresses(emails)) {
    for (const [table, column, key] of [['login_codes', 'email', 'id'], ['login_handoffs', 'auth_email', 'challenge']] as const) {
      const found = await twice(() => rowsAtAddress(db.from(table).select(`${key}, ${column}`), column, email));
      const keys = ((found.data ?? []) as Row[]).map((r) => r[key] as string);
      const { error } = found.error || !keys.length ? found : await twice(() => db.from(table).delete().in(key, keys));
      if (error && !missingTable(error)) failed.push(`${table}: ${withCode(error)}`);
    }
  }
  return failed;
}

/** Every sign-in address there is, lowercased. null when the list could not be read to its end. */
async function allLogins(db: SupabaseClient): Promise<Set<string> | null> {
  const out = new Set<string>();
  try {
    for (let page = 1; page <= 20; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) return null;
      const users = data?.users ?? [];
      for (const u of users) if (u.email) out.add(u.email.toLowerCase());
      if (users.length < 1000) return out;
    }
  } catch { /* not known */ }
  return null;
}

/**
 * Nightly: accounts already deleted (by the member, or by an admin who ran `anonymise_athlete` by hand,
 * which knows nothing about these tables, and then removed them from the club) whose copies still name
 * them. Counts only, unless `write`.
 *
 * It acts only on PROOF that the row is a deleted person (lib/account/deleted-proof), and that no login
 * is left for it. A row with the deleted address that fails any of it is counted in `skipped`: it may be
 * somebody who came back through Strava.
 */
export async function sweepDeletedLeftovers(db: SupabaseClient, opts: { write: boolean }): Promise<LeftoverReport & { accounts: number; skipped: number; mode: 'dry-run' | 'purge' }> {
  const out = { accounts: 0, skipped: 0, found: 0, failed: [] as string[], mode: opts.write ? 'purge' as const : 'dry-run' as const };
  const { data, error } = await twice(() => db.from('athletes').select(`${DELETED_PROOF_COLUMNS}, strava_athlete_id`).like('email', DELETED_EMAIL_LIKE).order('id').limit(1000));
  if (error) return { ...out, failed: [`athletes: ${withCode(error)}`] };
  const rows = ((data ?? []) as Array<DeletedProofRow & { strava_athlete_id?: number | null }>).filter(hasDeletedAddress);
  if (rows.length === 0) return out;
  const logins = await allLogins(db);
  if (!logins) return { ...out, failed: ['logins: could not be listed'] };
  for (const a of rows) {
    const login = stravaLoginEmail(a.strava_athlete_id);
    if (!isProvenDeleted(a) || logins.has(String(a.email).toLowerCase()) || (login && logins.has(login))) { out.skipped++; continue; }
    out.accounts++;
    const r = await eraseIdentityCopies(db, a.id, opts);
    out.found += r.found;
    out.failed.push(...r.failed);
  }
  return out;
}
