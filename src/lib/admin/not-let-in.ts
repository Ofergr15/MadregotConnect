import type { createServerClient } from '@/lib/supabase/server';
import { hasRole, heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { STAFF_ROLES, isSuperUser } from '@/lib/constants';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { decidesOnPeople, waitingNames, type InquiriesCaller } from './inquiries-access';
import { isRemoved } from './entry-queue';

/**
 * Somebody who was never let in (`approved = false`), on the lists that everybody on the staff reads: /api/athletes,
 * /api/admin/people, /api/admin/users, /api/athletes/[id]/public and whatever goes through `hideWaiting`. The rule of
 * the entry queue (`waitingNames`), and two more: the academy's manager decides on academy applicants, and somebody removed before they were ever let in is
 * there only for whoever can bring them back (an admin).
 *
 * Behind `waiting_names_guarded`, ONE switch for the club: only its club row counts. Off = every list as before.
 */
export const WAITING_SWITCH = 'waiting_names_guarded' satisfies FeatureKey;

/** What stands in for the name. A word and never null: the phones drop a person, or a whole list, with no name. */
export const HIDDEN_NAME = '—';

/** `dash`: the row stays, so nobody reads "nobody waits", with no name, mail or picture. `gone`: no row. */
export type WaitingView = 'open' | 'dash' | 'gone';

type Db = ReturnType<typeof createServerClient>;
interface Waiting {
  id: string; email: string | null; status: string | null; role: string | null;
  extra_roles?: unknown; is_super_user?: boolean | null; is_academy?: boolean | null;
}

export const OPEN: (athleteId: string) => WaitingView = () => 'open';

/**
 * Who of the people not let in yet this caller may see, by athlete id. Anybody else, approved, staff or the caller
 * themselves, is always `open`. Throws when who waits could not be read: the lists cannot tell, so they do not answer.
 */
export async function waitingView(db: Db, c: InquiriesCaller): Promise<(athleteId: string) => WaitingView> {
  // An admin decides on everybody and brings back whoever was removed: nothing to ask.
  if (c.isSuperUser || hasRole(c, 'admin')) return OPEN;
  // Members never get anybody who waits: these routes leave them out before (callerVisibility, seesPending).
  if (!c.isStaff) return OPEN;
  if (!(await waitingGuarded(db))) return OPEN;

  const waiting = (await notLetIn(db)).filter((a) => a.id !== c.athleteId && !isStaffRow(a));
  if (!waiting.length) return OPEN;
  const decides = decidesOnPeople(c);
  const [named, addresses] = await Promise.all([waitingNames(db, c), decides ? new Map<string, string[]>() : requestAddresses(db)]);

  const views = new Map<string, WaitingView>();
  for (const a of waiting) {
    if (isRemoved(a)) { views.set(a.id, 'gone'); continue; }
    if (a.is_academy === true && hasRole(c, 'academy_manager')) continue;
    // A sign-in with Strava has an address of its own that nobody reads: the ones on their request count too.
    const seen = addresses !== null && [a.email, ...(addresses.get(a.id) ?? [])].every((email) => named({ athleteId: a.id, email }));
    if (!seen) views.set(a.id, 'dash');
  }
  return (id) => views.get(id) ?? 'open';
}

/** Is the switch on? Not read is not "off": it may be on. */
export async function waitingGuarded(db: Db): Promise<boolean> {
  const sw = await readClubEnablementRows([WAITING_SWITCH], db);
  return sw.failed || resolveClubScope(WAITING_SWITCH, sw.rows ?? []);
}

/** `rows` as this caller may read them: whoever is `gone` out, whoever is `dash` with no name, mail or picture. */
export async function hideWaiting<T extends object>(
  db: Db, c: InquiriesCaller, rows: T[], idOf: (row: T) => string | null, order?: 'by-name',
): Promise<T[]> {
  const view = rows.length ? await waitingView(db, c) : OPEN;
  const out = applyView(view, rows, idOf);
  return order ? dashLast(view, out, idOf) : out;
}

/** For a list in the order of its names or mails: whoever is a dash goes last, or their place says what the dash hides. */
export function dashLast<T>(view: (athleteId: string) => WaitingView, rows: T[], idOf: (row: T) => string | null): T[] {
  if (view === OPEN) return rows;
  const isDash = (row: T) => view(idOf(row) ?? '') === 'dash';
  return [...rows.filter((r) => !isDash(r)), ...rows.filter(isDash)];
}

export function applyView<T extends object>(view: (athleteId: string) => WaitingView, rows: T[], idOf: (row: T) => string | null): T[] {
  return rows.flatMap((row) => {
    const seen = view(idOf(row) ?? '');
    if (seen === 'open') return [row];
    return seen === 'gone' ? [] : [{ ...row, name: HIDDEN_NAME, ...('email' in row && { email: null }), ...('avatar_url' in row && { avatar_url: null }), ...('avatarUrl' in row && { avatarUrl: null }) }];
  });
}

/**
 * Somebody who waits to be let in. The reading of lib/auth/membership.ts: an explicit false, and not a staff account.
 * Not known (null, no such column) is not "waits".
 */
export const neverLetIn = (a: Parameters<typeof isStaffRow>[0] & { approved?: boolean | null }) => a.approved === false && !isStaffRow(a);

async function notLetIn(db: Db): Promise<Waiting[]> {
  const read = (cols: string) => fetchAllRows<Waiting>((from, to) =>
    db.from('athletes').select(cols).eq('approved', false).order('id').range(from, to) as unknown as PromiseLike<{ data: Waiting[] | null; error: unknown }>);
  try {
    return await read('id, email, status, role, extra_roles, is_super_user, is_academy');
  } catch (error) {
    if (isMissingColumn(error, 'approved')) return [];   // no such gate in this database yet
    if (!isMissingColumn(error)) throw error;
    return read('id, email, status, role');
  }
}

/** Staff are never "waiting", whatever `approved` says (lib/auth/membership.ts). */
export const isStaffRow = (a: Pick<Waiting, 'role' | 'extra_roles' | 'is_super_user' | 'email'>) => STAFF_ROLES.includes(a.role || 'runner') || holdsStaffRole(heldRoles(a.role, a.extra_roles))
  || a.is_super_user === true || isSuperUser(a.email);

/** The addresses on the open requests, by athlete. null = not read, so under 21 cannot be told. */
async function requestAddresses(db: Db): Promise<Map<string, string[]> | null> {
  type Row = { athlete_id: string | null; email?: string | null; notify_email?: string | null };
  try {
    const rows = await fetchAllRows<Row>((from, to) => db.from('signup_requests').select('athlete_id, email, notify_email')
      .eq('status', 'pending').not('athlete_id', 'is', null).order('id').range(from, to));
    return new Map(rows.map((r) => [r.athlete_id as string, [r.email, r.notify_email].filter((e): e is string => !!e)]));
  } catch (error) {
    if (isSchemaMissing(error)) return new Map();
    noteSwallowed('not-let-in.requests', error);
    return null;
  }
}
