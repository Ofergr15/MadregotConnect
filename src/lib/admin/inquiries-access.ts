import { createHash } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import type { SessionUser } from '@/lib/auth-session';
import { hasRole } from '@/lib/auth/roles';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { ENABLEMENTS_TABLE } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { youthAthleteIds } from '@/lib/youth/world';
import { norm, type Lead, type TimelineItem } from './leads';

/**
 * 'פניות' (owner, 25.12, Q9): who may read the list of people on the way in, and what each of them gets.
 *
 * The door is a list of PEOPLE, not a role: one `inquiries_access` row in feature_enablements per person, scope
 * `athlete`, enabled. A squad, academy, role or club row for this key is never asked for here, and is refused on write
 * (PERSONAL_FEATURES). Anything that was not read = closed. Being on the list gives nobody a role: what is inside
 * still follows the rights the person already holds.
 *
 *   approver on the list            the whole row, and may log a touch
 *   other staff on the list         no phone, mail or free notes; look only
 *   anyone else on the list         name, track, stage, waiting since (and a key for the row, which opens nothing)
 *   under-21 rows and `redFlag`     an admin on the list, and nobody else
 *
 * While an admin views as somebody, BOTH must be on the list (viewing as someone opens nothing that is closed to the
 * admin), the answer is the viewed person's, and it is never 'act'.
 */

type Db = ReturnType<typeof createServerClient>;

export const INQUIRIES_FEATURE = 'inquiries_access';

export type InquiriesLevel = 'none' | 'read' | 'act';
export type InquiriesView = 'full' | 'staff' | 'names';

export interface InquiriesAccess {
  level: InquiriesLevel;
  view: InquiriesView;
  /** Under-21 rows, and the health mark on them. */
  youth: boolean;
}

export type InquiriesCaller = Pick<SessionUser,
  'athleteId' | 'role' | 'roles' | 'isStaff' | 'isSuperUser' | 'canApprove' | 'viewingAsBy' | 'viewingAsById'>;

const CLOSED: InquiriesAccess = { level: 'none', view: 'names', youth: false };

async function onList(db: Db, athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  try {
    const { data, error } = await db.from(ENABLEMENTS_TABLE).select('enabled')
      .eq('feature', INQUIRIES_FEATURE).eq('scope_type', 'athlete').eq('scope_id', athleteId).maybeSingle();
    if (error) { noteSwallowed('inquiries.access', error); return false; }
    return (data as { enabled?: unknown } | null)?.enabled === true;
  } catch (err) {
    noteSwallowed('inquiries.access', err);
    return false;
  }
}

/** The one gate of the inquiries: both routes and /api/me/capabilities ask it. */
export async function mayReadInquiries(db: Db, c: InquiriesCaller): Promise<InquiriesAccess> {
  const viewing = !!c.viewingAsBy;
  const [own, viewer] = await Promise.all([onList(db, c.athleteId), viewing ? onList(db, c.viewingAsById) : true]);
  if (!own || !viewer) return CLOSED;
  const approver = !viewing && c.canApprove === true;
  return {
    level: approver ? 'act' : 'read',
    view: approver ? 'full' : c.isStaff || c.isSuperUser ? 'staff' : 'names',
    youth: c.isSuperUser || hasRole(c, 'admin'),
  };
}

type Built = Lead & { timeline: TimelineItem[] };

/** Each answer is built field by field: a field added to Lead tomorrow reaches nobody until it is named here. */
export function inquiryFor(lead: Built, a: Pick<InquiriesAccess, 'view' | 'youth'>) {
  if (a.view === 'names') {
    // The phone drops a row with no `ref`. Not the real one: that is the id of the request.
    const ref = `row:${createHash('sha256').update(lead.ref).digest('hex').slice(0, 16)}`;
    return { ref, name: lead.name, track: lead.track, stage: lead.stage, since: lead.since };
  }
  const full = a.view === 'full';
  return {
    ref: lead.ref,
    refs: lead.refs,
    track: lead.track,
    tracks: lead.tracks,
    channel: lead.channel,
    stage: lead.stage,
    name: lead.name,
    email: full ? lead.email : null,
    phone: full ? lead.phone : null,
    athleteId: lead.athleteId,
    since: lead.since,
    lastEmail: lead.lastEmail,
    decisionNote: full ? lead.decisionNote : null,
    ...(a.youth ? { redFlag: lead.redFlag } : {}),
    ...(a.youth && lead.joinedAt ? { joinedAt: lead.joinedAt } : {}),
    timeline: lead.timeline.map((t) => ({
      kind: t.kind, at: t.at, key: t.key,
      ...(t.kind === 'email' ? { subject: t.subject ?? null, status: t.status } : {}),
      ...(t.kind === 'touch' ? { note: full ? t.note ?? null : null, byId: t.byId ?? null } : {}),
    })),
  };
}

/** The athlete rows marked under 21, and the mail addresses on them. */
export const youthKeys = (ids: Set<string>, athletes: Array<{ id: string; email: string | null }>) =>
  ({ ids, emails: new Set(athletes.flatMap((a) => (ids.has(a.id) && norm(a.email)) || [])) });

/** Under-21 by the form they filled, by any door of a merged person, or by an athlete row marked so: its id, or its mail alone. */
export const isYouthInquiry = (lead: Pick<Lead, 'tracks' | 'athleteIds' | 'emails'>, youth: { ids: Set<string>; emails: Set<string> }) =>
  lead.tracks.includes('u21') || lead.athleteIds.some((id) => youth.ids.has(id)) || lead.emails.some((e) => youth.emails.has(e));

/** Whoever lets people in: they decide on each request, so they see who it is, wherever it is shown. */
export const decidesOnPeople = (c: Pick<SessionUser, 'role' | 'roles' | 'isSuperUser' | 'canApprove'>) =>
  c.canApprove === true || c.isSuperUser === true || hasRole(c, 'admin');

/**
 * May this caller read the name of somebody who waits to be let in, on a screen that is not 'פניות' itself (the entry
 * queue, the manager's home)? Whoever decides: always. On the list: yes, but never of somebody under 21. Anybody else:
 * no. Who is under 21 could not be read = no name at all.
 */
export async function waitingNames(db: Db, c: InquiriesCaller): Promise<(who: { athleteId?: string | null; email?: string | null }) => boolean> {
  if (decidesOnPeople(c)) return () => true;
  if ((await mayReadInquiries(db, c)).level === 'none') return () => false;
  try {
    const [youth, forms] = await Promise.all([
      youthAthleteIds(db as never),
      fetchAllRows<{ email: string | null }>((from, to) => db.from('u21_registrations').select('email').order('id').range(from, to))
        .catch((error: unknown) => { if (isMissingTable(error)) return []; throw error; }),
    ]);
    if (youth.failed) return () => false;
    const young = new Set(forms.map((f) => norm(f.email)).filter(Boolean));
    return (who) => !(who.athleteId && youth.ids.has(who.athleteId)) && !young.has(norm(who.email));
  } catch (err) {
    noteSwallowed('inquiries.waiting-names', err);
    return () => false;
  }
}
