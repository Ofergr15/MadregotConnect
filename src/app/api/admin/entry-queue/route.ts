import { NextResponse } from 'next/server';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { intakeLines } from '@/lib/join/intake';
import { joinFlowOn } from '@/lib/join-flow/http';
import { leftAddresses, staffJoiner, webJoinerLines } from '@/lib/join-flow/joiner';
import { accountsSetAsTwin } from '@/lib/admin/signup-twins-server';
import { accountsMovedToU21 } from '@/lib/u21/move-server';
import { createServerClient } from '@/lib/supabase/server';
import { pushReach } from '@/lib/push';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { decidesOnPeople, waitingNames } from '@/lib/admin/inquiries-access';
import { OPEN, waitingView } from '@/lib/admin/not-let-in';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { readMaintenance } from '@/lib/maintenance';
import { connectionOf, garminStanding, type SetupProgress } from '@/lib/onboarding/native-setup';
import { phoneKinds } from '@/lib/onboarding/phone-kind';
import { computeSetupState } from '@/lib/onboarding/setup-tasks';
import {
  entryStage,
  isBlockedByMaintenance,
  isRemoved,
  realEmail,
  sortByFlow,
  type EntryQueueMember,
  type PendingSignupRequest,
} from '@/lib/admin/entry-queue';
import {
  isSyntheticAuthEmail,
  rankAthleteCandidates,
  type IdentityRow,
} from '@/lib/auth/athlete-identity';
import { KIT_SIZE_COLUMNS_100, kitSizeSetupInput } from '@/lib/kit-sizes';
import { hasRole } from '@/lib/auth/roles';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/admin/entry-queue — "who is waiting to get in, and what's their state"
//
// Staff only, and it has to be: this is every member's approval state, when they
// last opened the app, whether their watch is connected and how far into setup
// they got — a profile of the whole club in one response. The open GET
// /api/athletes must never grow any of it (see CLAUDE.md).
//
// Assembled here rather than on the client because the two things that decide the
// stage live in different places — `athletes.approved` and the maintenance
// allowlist — and the allowlist is not something to ship to a browser that only
// needs the verdict. `blocked` is the verdict.
//
// Tolerant of unapplied migrations, like every other route here: approved/
// approved_at (registrations), last_seen_at (010) and active_shoe_id all fall
// back rather than failing the request.
// ═════════════════════════════════════════════════════════════════════════════

const SETUP_COLUMNS =
  'garmin_auth:has_garmin, strava_auth:has_strava, data_source, avatar_url, phone, birth_date, gender, shirt_size, shoe_size, group_id';
// `role` and `strava_athlete_id` are here for rankAthleteCandidates' tie-breaks
// (see the duplicate-warning block below), not for the flow itself. Both predate
// every migration this route degrades past, so they are safe in the BASE row.
const BASE_COLUMNS = `id, name, email, status, role, strava_athlete_id, created_at, ${SETUP_COLUMNS}`;
const PRE_100_COLUMNS = `${BASE_COLUMNS}, approved, approved_at, last_seen_at, active_shoe_id, is_academy`;
// Stepped separately from PRE_100 for the same reason as /api/onboarding: falling
// straight to BASE would also drop `approved`, and this route reads a missing
// `approved` as "everyone is approved" — a wrong answer on the approval screen.
const FULL_COLUMNS = `${PRE_100_COLUMNS}, ${KIT_SIZE_COLUMNS_100}`;
// Asked for first, and dropped alone where 189 is not applied: `garmin` then reads as connected or missing.
const SAID_COLUMNS = `${FULL_COLUMNS}, setup_progress`;

/** '42703' = Postgres undefined_column; 'PGRST204' = PostgREST's schema cache. */
function isMissingColumn(code?: string) {
  return code === '42703' || code === 'PGRST204';
}

/**
 * Pending signup requests that carry no athlete: `orphans` have no row at all, `onRows` have one at their address (it was
 * opened for them and never approved). `onRows` only while the new form is on; `joinFlow` says whether it is.
 *
 * Tolerant twice over, like everything that touches this table: no `signup_requests`
 * at all ('42P01', migration 083 unapplied) and no `source` column (089) both mean
 * "nothing to add here", never a failed queue. The queue is the screen an admin
 * opens when somebody can't get in; it does not get to be the thing that's down.
 */
async function readOrphanRequests(
  supabase: ReturnType<typeof createServerClient>,
  // A promise, so this read runs alongside the roster instead of after it.
  athleteEmailsP: Promise<Set<string>>,
  /** For whoever may approve, and only while the new form is on: the birth date and the parent's phone. */
  withJoiners: boolean,
): Promise<{ orphans: PendingSignupRequest[]; onRows: PendingSignupRequest[]; joinFlow: boolean }> {
  const joinFlowP = withJoiners ? joinFlowOn(supabase as never) : Promise.resolve(false);
  joinFlowP.catch(() => undefined);
  const WITH_SOURCE = 'id, email, source, created_at, group_id, athlete_id';
  const read = async () => {
    const first = await supabase.from('signup_requests').select(WITH_SOURCE).eq('status', 'pending');
    return isMissingColumn(first.error?.code)
      ? supabase
          .from('signup_requests')
          .select('id, email, created_at, group_id, athlete_id')
          .eq('status', 'pending')
      : first;
  };
  // Asked once more when it failed, then an error: the screen shows an empty list as "nobody is
  // waiting", and an applicant with no account is seen nowhere else.
  let res = await read();
  if (res.error && !isSchemaMissing(res.error)) res = await read();
  const athleteEmails = await athleteEmailsP;
  if (res.error && !isSchemaMissing(res.error)) throw res.error;
  const { data } = res;
  const joinFlow = await joinFlowP;
  if (!data) return { orphans: [], onRows: [], joinFlow };

  const orphans = (data as unknown as Array<Record<string, unknown>>)
    .filter((r) => !r.athlete_id && (joinFlow || !athleteEmails.has(String(r.email || '').toLowerCase().trim())));
  // The form's name (131), read on its own so a missing column costs only the names.
  // The sign-up's answers (158) with it: who the person is, before the approver decides.
  const fullNames = new Map<string, string>();
  const intakes = new Map<string, string[]>();
  const joiners = new Map<string, ReturnType<typeof staffJoiner>>();
  if (orphans.length) {
    const ids = orphans.map((r) => r.id as string);
    const withIntake = await supabase.from('signup_requests').select('id, full_name, intake').in('id', ids);
    const named: unknown[] | null = withIntake.error
      ? (await supabase.from('signup_requests').select('id, full_name').in('id', ids)).data
      : withIntake.data;
    for (const n of (named || []) as Array<{ id: string; full_name: string | null; intake?: unknown }>) {
      if (n.full_name?.trim()) fullNames.set(n.id, n.full_name.trim());
      const lines = [...webJoinerLines(n.intake), ...intakeLines(n.intake)];
      if (lines.length) intakes.set(n.id, lines);
      if (joinFlow) joiners.set(n.id, staffJoiner(n.intake, orphans.find((r) => r.id === n.id)?.email as string | undefined));
    }
  }
  const all = orphans
    .map((r) => ({
      id: r.id as string,
      email: (r.email as string) || '',
      source: (r.source as string) ?? null,
      createdAt: (r.created_at as string) || null,
      groupId: (r.group_id as string) || null,
      fullName: fullNames.get(r.id as string) || null,
      intake: intakes.get(r.id as string) || [],
      ...(joinFlow ? { joiner: joiners.get(r.id as string) ?? null } : {}),
    }));
  const onRow = (r: PendingSignupRequest) => athleteEmails.has(r.email.toLowerCase().trim());
  return { orphans: all.filter((r) => !onRow(r)), onRows: all.filter(onRow), joinFlow };
}

const DECLINED_PART = 100;

/**
 * When a form of theirs was turned down, by row: the row itself stays on the list, with an ordinary approve button. By the
 * request's athlete, or by the address exactly as it is on the row.
 */
async function readDeclined(supabase: ReturnType<typeof createServerClient>, rows: Array<Record<string, unknown>>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!rows.length) return out;
  // In parts: every value travels in the request's own address, which has a length limit.
  const asked = (column: 'email' | 'athlete_id', values: string[]) => Array.from({ length: Math.ceil(values.length / DECLINED_PART) }, (_, i) =>
    supabase.from('signup_requests').select('email, athlete_id, rejected_at, created_at').eq('status', 'rejected')
      .in(column, values.slice(i * DECLINED_PART, (i + 1) * DECLINED_PART)));
  const byEmail = new Map(rows.filter((a) => a.email).map((a) => [a.email as string, a.id as string]));
  const ids = new Set(rows.map((a) => a.id as string));
  const reads = await Promise.all([...asked('email', [...byEmail.keys()]), ...asked('athlete_id', [...ids])]);
  for (const { data, error } of reads) {
    // Not read is not "nobody was turned down": whoever approves must not miss it.
    if (error && !isSchemaMissing(error)) throw error;
    for (const r of (data ?? []) as Array<{ email: string | null; athlete_id: string | null; rejected_at: string | null; created_at: string | null }>) {
      const id = r.athlete_id ? (ids.has(r.athlete_id) ? r.athlete_id : undefined) : byEmail.get(r.email ?? '');
      const at = r.rejected_at ?? r.created_at;
      if (id && at && at > (out.get(id) ?? '')) out.set(id, at);
    }
  }
  return out;
}

/** Not let in yet: a no, or no answer at all on a row that was only invited. Any other row with no answer is in, as it always was. */
const undecided = (a: Record<string, unknown>): boolean => a.approved === false || (a.approved === null && a.status === 'invited');

/** One auth account, keyed by lowercased email: "did they ever try to log in". */
interface AuthFacts {
  createdAt: string | null;
  lastSignInAt: string | null;
}

/**
 * The GoTrue users, by email — the evidence behind the flow's "started logging in".
 *
 * There is no other durable record of a login ATTEMPT. `login_handoffs` (082) is
 * swept within ten minutes by design, and `athletes.last_seen_at` only ever proves
 * the app opened. An `auth.users` row proves an identity was minted, which on this
 * app only happens inside the Strava callback or a claim — so its presence with no
 * `last_seen_at` is exactly the iOS in-app-browser failure, and the member who
 * needs help most.
 *
 * Returns null rather than an empty map when the listing fails, so the panel can
 * say "unknown" on those two steps instead of accusing the whole club of never
 * having tried. Paged to the end: 100 at a time, capped so a runaway user table
 * can't turn this screen into a minute-long request.
 */
async function readAuthFacts(
  supabase: ReturnType<typeof createServerClient>,
): Promise<Map<string, AuthFacts> | null> {
  const byEmail = new Map<string, AuthFacts>();
  try {
    for (let page = 1; page <= 20; page += 1) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 100 });
      if (error) return null;
      const users = data?.users || [];
      for (const u of users) {
        const key = String(u.email || '').toLowerCase().trim();
        if (!key) continue;
        // Keep the earliest account and the latest sign-in across duplicates: a
        // member who has both a real-email row and a Strava shell is one person,
        // and "when did they first try" is the earlier of the two.
        const prev = byEmail.get(key);
        byEmail.set(key, {
          createdAt:
            prev?.createdAt && u.created_at
              ? (prev.createdAt < u.created_at ? prev.createdAt : u.created_at)
              : prev?.createdAt || u.created_at || null,
          lastSignInAt:
            prev?.lastSignInAt && u.last_sign_in_at
              ? (prev.lastSignInAt > u.last_sign_in_at ? prev.lastSignInAt : u.last_sign_in_at)
              : prev?.lastSignInAt || u.last_sign_in_at || null,
        });
      }
      if (users.length < 100) break;
    }
    return byEmail;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;

    const supabase = createServerClient();

    // Every read at once. They were one after another — about ten round trips, the
    // whole roster and every auth user among them — and the screen sat on its grey
    // skeleton for seconds: opened from the "new sign-up" push it read as a white
    // screen (Ofer, 2026-10-20). None of these depends on another.
    const athletesP = (async () => {
      const read = (columns: string) => supabase.from('athletes').select(columns);
      let { data: rows, error } = await read(SAID_COLUMNS);
      for (const columns of [FULL_COLUMNS, PRE_100_COLUMNS, BASE_COLUMNS]) {
        if (!isMissingColumn(error?.code)) break;
        ({ data: rows, error } = await read(columns));
      }
      if (error) throw error;
      return (rows || []) as unknown as Array<Record<string, unknown>>;
    })();
    const emailsP = athletesP.then((list) => new Set(list.map((a) => String(a.email || '').toLowerCase().trim()).filter(Boolean)), () => new Set<string>());
    const [state, everybody, { data: groups, error: groupsError }, reach, { data: left, error: leftError }, authFacts, { orphans: orphanRequests, onRows, joinFlow }, onU21, setAside] = await Promise.all([
      readMaintenance(),
      athletesP,
      // Group names and push counts in one round trip each, not one per member.
      supabase.from('groups').select('id, name'),
      // Browsers and the iPhone app (S93), read in parts so nobody falls past row 1000.
      athletesP.then((list) => pushReach(list.map((a) => a.id as string), { anyStatus: true }), () => null),
      // The address each waiting Strava sign-in left (migration 140): how the approval
      // will reach them, shown on their card. Missing column = nobody has one.
      supabase.from('signup_requests').select('athlete_id, notify_email')
        .eq('status', 'pending').not('athlete_id', 'is', null).not('notify_email', 'is', null),
      // The login evidence. Null = we couldn't look; see readAuthFacts.
      readAuthFacts(supabase),
      // The applicants who have no athlete row yet — see the note at the response.
      readOrphanRequests(supabase, emailsP, caller.canApprove === true),
      accountsMovedToU21(supabase),
      accountsSetAsTwin(supabase),
    ]);
    // Not read is an error: a card would say "no pack", or that the person left no address.
    if (groupsError || (leftError && !isSchemaMissing(leftError))) throw groupsError || leftError;
    // Removed before they were ever let in: only for whoever can put them back (behind a switch). Not known = not shown.
    const early = (a: Record<string, unknown>) => a.approved === false && isRemoved(a as { status?: string | null });
    const view = !everybody.some(early) ? OPEN : await waitingView(supabase, caller)
      .catch((err: unknown) => { console.error('[admin/entry-queue] who waits was not read:', errorCode(err)); return () => 'gone' as const; });
    const athletes = everybody.filter((a) => a.approved === true || !(onU21.has(a.id as string) || setAside.has(a.id as string))).filter((a) => !early(a) || view(a.id as string) !== 'gone');
    const groupName = new Map((groups || []).map((g: { id: string; name: string }) => [g.id, g.name]));
    // The phones read this as yes or no, so an unread answer is still "no" here, as before.
    if (!reach) console.error('[admin/entry-queue] devices read failed');
    const pushed = reach ?? new Map();
    const strava = leftAddresses(left as Array<{ notify_email: string }> | null);
    const notifyEmails = new Map<string, string>();
    for (const r of (left || []) as Array<{ athlete_id: string; notify_email: string }>) notifyEmails.set(r.athlete_id, r.notify_email);

    // ── "ISN'T THIS SOMEBODY WE ALREADY HAVE?" ────────────────────────────────
    //
    // The whole roster, as the identity matcher wants it. Ranked per unplaced row
    // below rather than once, because the answer depends on the name being matched.
    // 25 members against 25 members is nothing; do not let this grow a round trip.
    const roster = athletes as unknown as IdentityRow[];

    // ROLE-AUDIT S7: contact details are for whoever may act on them. Every action on this
    // screen needs approver rights (and removing, admin), so a coach or academy staff member who
    // is neither reads the flow without anybody's address: no member email, no notify address,
    // and an applicant who has no athlete row yet shows a name and a date — not their email or
    // the answers they gave the club.
    //
    // Who somebody WAITING is, with an athlete row or without, is guarded like 'פניות' (25.12, lib/admin/inquiries-access.ts):
    // whoever decides, or is on that list, and under 21 only whoever decides. Everybody else keeps the row, so "nobody is
    // waiting" is never what they read, with no name, mail, answers or look-alikes.
    const decides = decidesOnPeople(caller);
    const seesWaiting = await waitingNames(supabase, caller);
    const seesContacts = caller.canApprove || caller.isSuperUser || hasRole(caller, 'admin') || hasRole(caller, 'academy_manager');

    // The address a Strava sign-in left counts as theirs: its own is synthetic.
    const waitsUnseen = (a: Record<string, unknown>) => undecided(a) && !isRemoved(a as { status?: string | null })
      && !seesWaiting({ athleteId: a.id as string, email: realEmail(a.email as string | null) ?? notifyEmails.get(a.id as string) ?? null });
    const seenRoster = decides ? roster : roster.filter((_, i) => !waitsUnseen(athletes[i]));

    const withStrava = (r: PendingSignupRequest) => (r.joiner ? { ...r, joiner: { ...r.joiner, stravaWaiting: strava.has(r.email.trim().toLowerCase()) } } : r);
    // By the address exactly as it is on the row: that is how the approval of a request finds it.
    const requestOf = new Map(caller.canApprove === true ? onRows.map((r) => [r.email, withStrava(r)] as const) : []);
    // The academy decides on its own applicants, and nobody approves a removed row from here.
    const decidedHere = (a: Record<string, unknown>) => a.approved !== true && a.approved !== undefined && a.is_academy !== true && !isRemoved(a as { status?: string | null });
    const declined = joinFlow ? await readDeclined(supabase, athletes.filter((a) => decidedHere(a) && !requestOf.has((a.email as string) ?? ''))) : new Map<string, string>();

    const members: EntryQueueMember[] = athletes.map((a) => {
      const id = a.id as string;
      const email = (a.email as string) || null;
      const group = a.group_id ? groupName.get(a.group_id as string) || null : null;
      const setup = computeSetupState({
        hasGarminAuth: !!a.garmin_auth,
        hasStravaAuth: !!a.strava_auth,
        dataSource: (a.data_source as string) || null,
        avatarUrl: (a.avatar_url as string) || null,
        phone: (a.phone as string) || null,
        birthDate: (a.birth_date as string) || null,
        gender: (a.gender as string) || null,
        shirtSize: (a.shirt_size as string) || null,
        ...kitSizeSetupInput(a),
        shoeSize: (a.shoe_size as string) || null,
        pushSubscriptions: pushed.has(id) ? 1 : 0,
        groupName: group,
        hasActiveShoe: !!a.active_shoe_id,
      });
      // `approved` defaults TRUE when the column isn't there: the club predates the
      // approval gate, and reading a missing column as "nobody is approved" would
      // paint all 28 members as pending. An empty one on an 'invited' row is nobody's yes: that person waits.
      const approved = !undecided(a);
      const blocked = isBlockedByMaintenance({ id, email }, state);
      const lastSeenAt = (a.last_seen_at as string) || null;
      const hasWatch = !!a.garmin_auth || !!a.strava_auth;
      const hasPush = pushed.has(id);
      const garmin = garminStanding({ garminConnected: !!a.garmin_auth, progress: a.setup_progress as SetupProgress | null });
      const connection = connectionOf({ opened: !!lastSeenAt, garmin, notifications: reach ? hasPush : null, photo: !!a.avatar_url });
      // The auth row is matched on the RAW address, synthetic included: the Strava
      // shell's `strava_<id>@strava.madregot.local` is the email its GoTrue user
      // carries, so stripping it first would lose the login of every Strava member.
      const auth = authFacts?.get(String(a.email || '').toLowerCase().trim()) || null;
      // Only for somebody still waiting on a decision: once they are approved the
      // duplicate either happened or didn't, and a permanent warning on a member who
      // has been in the club for a month is noise that trains you to ignore it.
      const hidden = waitsUnseen(a);
      const request = !approved && decidedHere(a) ? requestOf.get(email ?? '') : undefined;
      const requestDeclinedAt = !approved && !request ? declined.get(id) : undefined;
      // Hidden = not "unplaced" either: the card would say that nobody resembles them.
      const unplaced = !approved && !hidden && isSyntheticAuthEmail(email);
      return {
        id,
        name: (!hidden && ((a.name as string) || (seesContacts ? realEmail(email) : null))) || '—',
        // Stripped, not shown: the synthetic address is not one anybody can be
        // reached at, and printing it invites an admin to type it somewhere.
        email: seesContacts && !hidden ? realEmail(email) : null,
        groupName: group,
        approved,
        approvedAt: (a.approved_at as string) || null,
        lastSeenAt,
        createdAt: (a.created_at as string) || null,
        blocked,
        hasGarmin: !!a.garmin_auth,
        garmin,
        ...(connection ? { connection } : {}),
        hasStrava: !!a.strava_auth,
        hasPush,
        setupDone: setup.doneCount,
        setupTotal: setup.totalCount,
        stage: entryStage({ approved, blocked, lastSeenAt, hasWatch, hasPush }),
        academy: a.is_academy === true,
        authAccountAt: auth?.createdAt || null,
        lastSignInAt: auth?.lastSignInAt || null,
        loginKnown: authFacts !== null,
        // Named, not just counted: "3 מתוך 5" sends the coach to the profile to
        // find out which 3, and the answer was already in this response.
        setupMissing: setup.tasks.filter((t) => !t.done).map((t) => t.key),
        // Sent, not filtered out: the panel keeps them out of the flow but needs the
        // rows to offer "put them back", which is the whole reason the removal is
        // soft. A removal nobody can find again is a delete with extra steps.
        removed: isRemoved(a as { status?: string | null }),
        unplaced,
        ...(!approved && isSyntheticAuthEmail(email) ? { notifyEmail: seesContacts && !hidden ? notifyEmails.get(id) ?? null : null } : {}),
        // Excludes the shell itself, or it suggests the person to themselves.
        matchCandidates: unplaced
          ? rankAthleteCandidates(seenRoster.filter((r) => r.id !== id), (a.name as string) || null).map((c) => ({
              id: c.row.id,
              name: c.row.name ?? null,
              confidence: c.confidence,
            }))
          : [],
        ...(request ? { request } : {}),
        ...(requestDeclinedAt ? { requestDeclinedAt } : {}),
      };
    });

    // Which phone whoever did not finish has: an iPhone gets the app, an Android the site. Left out when it was not read.
    const unfinished = members.filter((m) => m.approved && !m.removed && m.connection?.state === 'partial');
    const phones = await phoneKinds(supabase, unfinished.map((m) => m.id), (id) => reach?.get(id)?.iphone === true);
    if (phones) for (const m of unfinished) m.phoneKind = phones.get(m.id);

    // ── the applicants who have no athlete row yet (read above, in parallel) ──
    // Two things make a pending signup_request invisible above: no athlete_id, and
    // no athlete carrying the same address. Those are the /register applicants, and
    // they are the only rows the retired בקשות הרשמה tab held on its own. Backfilled
    // rows (source='club-backfill', 23 of the 24 pending in production) always have
    // an athlete_id, so they are already members up there and are NOT repeated here.

    return NextResponse.json({
      maintenance: state.on,
      // For the group picker on an orphan's card: approving one writes a דבוקה, and
      // the names have to come from somewhere the browser is allowed to read.
      groups: (groups || []).map((g: { id: string; name: string }) => ({ id: g.id, name: g.name })),
      orphanRequests: decides ? orphanRequests.map(withStrava) : orphanRequests.map((r) => {
        const seen = seesWaiting({ email: r.email });
        return { ...r, ...(seen && seesContacts ? {} : { email: '', intake: [] }), fullName: seen ? r.fullName : null };
      }),
      // The panel's actions all need approver rights. `canApprove` off the verified
      // session, never an email literal — login is Strava-only, so a check against
      // APPROVER_EMAILS can never match anybody.
      canApprove: caller.canApprove,
      managesAcademy: caller.canApprove === true && isAcademyManager(caller),
      // Ending a membership is admin-only, unlike every other action here — see the
      // header of the remove route. The client hides the button on this; the route
      // enforces it, because a hidden button is not a permission.
      canRemove: caller.isSuperUser || hasRole(caller, 'admin'),
      // Furthest-behind first: the flow's own order, so the top of the list is
      // the club's oldest failure rather than its newest signup.
      members: sortByFlow(members),
    });
  } catch (err) {
    console.error('Failed to build the entry queue:', errorCode(err));
    reportRouteError('admin/entry-queue', err);
    return NextResponse.json({ error: 'Failed to build the entry queue' }, { status: 500 });
  }
}
