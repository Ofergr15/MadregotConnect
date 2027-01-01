import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { readJoiner } from '@/lib/join-flow/joiner';
import { contactPhone } from './contact';
import { CONTACT_NO_STORE, CONTACT_TABLE, contactErr, contactErrorCode, contactRulesOld } from './contact-server';

/**
 * Staff move one waiting applicant, of the club or of the academy, to the U21 track (owner, 1.1.2027: "only whom we say", never by age alone),
 * and back while nothing was done there. Nothing is sent to the person, and nobody gets an account. Contract: docs/native-contracts/u21-contact.md.
 */
type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

/** Staff read it on the archived academy card as it is. */
export const U21_MOVED_REASON = 'עבר ל־UNDER 21';

/** The academy manager and admins, as the owner asked for a change of track (1.1.2027). Never while viewing as somebody. */
export const mayMoveToU21 = (c: Pick<VerifiedCaller, 'viewingAsBy' | 'isSuperUser' | 'role' | 'roles'>): boolean => !c.viewingAsBy && isAcademyManager(c);

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** The table takes 2 to 80 characters. */
const nameFor = (v: unknown): string => {
  const name = [...(text(v) ?? '')].slice(0, 80).join('');
  return [...name].length < 2 ? 'בלי שם' : name;
};
const day = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);

/** Somebody who is in, was in, or has signed in waits for something else. The unapproved row that the academy's own form opens is not one. */
async function hasAccount(db: Db, athleteId: string | null, email: string | null): Promise<boolean> {
  const cols = 'id, email, approved, status, onboarding_status';
  const own = athleteId ? await db.from('athletes').select(cols).eq('id', athleteId).maybeSingle() : { data: null, error: null };
  if (own.error) throw own.error;
  const at = email && !isSyntheticAuthEmail(email)
    ? await rowsAtAddress<{ id: string; email: string }>(db.from('athletes').select(cols), 'email', email) : { data: [], error: null };
  if (at.error) throw at.error;
  return ([own.data, ...at.data] as Array<Row | null>).some((a) => !!a && (a.approved === true || a.status === 'removed' || a.onboarding_status !== 'academy_pending'));
}

interface Form { name: string; phone: string | null; parentPhone: string | null; birthDate: string | null; createdAt: string }

/** One kind of form: how it is read, closed for the move, and opened again. `false` = it changed meanwhile. */
interface Door {
  read(db: Db, id: string): Promise<Form | Response>;
  close(db: Db, id: string): Promise<boolean>;
  reopen(db: Db, id: string): Promise<boolean>;
}

const signup: Door = {
  async read(db, id) {
    const { data, error } = await db.from('signup_requests').select('id, email, full_name, phone, status, intake, athlete_id, created_at').eq('id', id).maybeSingle();
    if (error) throw error;
    const r = data as Row | null;
    if (!r) return contactErr(404, 'not_found');
    if (r.status !== 'pending') return contactErr(409, r.status === 'approved' ? 'accepted' : 'decided');
    if (await hasAccount(db, text(r.athlete_id), text(r.email))) return contactErr(409, 'has_account');
    const joiner = readJoiner(r.intake);
    return { name: nameFor(r.full_name), phone: contactPhone(r.phone), parentPhone: contactPhone(joiner?.guardianPhone), birthDate: day(joiner?.birthDate), createdAt: String(r.created_at) };
  },
  async close(db, id) {
    const { data, error } = await db.from('signup_requests').update({ status: 'moved' }).eq('id', id).eq('status', 'pending').select('id');
    if (error) throw error;
    return !!data?.length;
  },
  async reopen(db, id) {
    const { data, error } = await db.from('signup_requests').update({ status: 'pending' }).eq('id', id).eq('status', 'moved').select('id');
    if (error && error.code !== '23505') throw error;   // 23505: another request of this address waits by now
    return !error && !!data?.length;
  },
};

const academy: Door = {
  async read(db, id) {
    const { data, error } = await db.from('academy_candidates').select('id, name, email, phone, athlete_id, accepted_at, archived_at, intake, created_at').eq('id', id).maybeSingle();
    if (error) throw error;
    const c = data as Row | null;
    if (!c) return contactErr(404, 'not_found');
    if (c.accepted_at) return contactErr(409, 'accepted');
    if (c.archived_at) return contactErr(409, 'archived');
    if (await hasAccount(db, text(c.athlete_id), text(c.email))) return contactErr(409, 'has_account');
    const intake = (c.intake && typeof c.intake === 'object' ? c.intake : {}) as Row;
    return { name: nameFor(c.name), phone: contactPhone(c.phone), parentPhone: null, birthDate: day(intake.birthDate), createdAt: String(c.created_at) };
  },
  async close(db, id) {
    const now = new Date().toISOString();
    const { data, error } = await db.from('academy_candidates').update({ archived_at: now, archived_reason: U21_MOVED_REASON, updated_at: now })
      .eq('id', id).is('accepted_at', null).is('archived_at', null).select('id');
    if (error) throw error;
    return !!data?.length;
  },
  async reopen(db, id) {
    const { data, error } = await db.from('academy_candidates').update({ archived_at: null, archived_reason: null, updated_at: new Date().toISOString() })
      .eq('id', id).eq('archived_reason', U21_MOVED_REASON).select('id');
    if (error) throw error;
    return !!data?.length;
  },
};

const DOORS: Record<string, Door> = { signup, academy };
const failed = (what: string, e: unknown): Response => {
  console.error(`[u21/move] ${what}:`, contactErrorCode(e));
  return contactRulesOld(e as { code?: string }) ? contactErr(503, 'unavailable') : contactErr(500, 'not_saved');
};

export async function moveToU21(db: Db, source: string, id: string): Promise<Response> {
  const door = DOORS[source];
  let rowId: string | null = null;
  try {
    const form = await door.read(db, id);
    if (form instanceof Response) return form;
    // The row first: a form that was closed with nothing in its place would be a person nobody sees.
    const { data, error } = await db.from(CONTACT_TABLE).insert({
      full_name: form.name, phone: form.phone, birth_date: form.birthDate, parent_phone: form.parentPhone,
      status: 'open', created_at: form.createdAt, moved_from: `${source}:${id}`,
    }).select('id').single();
    if (error?.code === '23505') return contactErr(409, 'changed');   // moved a moment ago, or the same details wait there already
    if (error) throw error;
    rowId = (data as { id: string }).id;
    if (await door.close(db, id)) return NextResponse.json({ ok: true, ref: `u21:${rowId}` }, { headers: CONTACT_NO_STORE });
    await takeOut(db, rowId);
    return contactErr(409, 'changed');
  } catch (e) {
    if (rowId) await takeOut(db, rowId);
    return failed('not moved', e);
  }
}

async function takeOut(db: Db, rowId: string): Promise<void> {
  const { error } = await db.from(CONTACT_TABLE).delete().eq('id', rowId);
  if (error) console.error('[u21/move] the U21 row stayed:', contactErrorCode(error));
}

/** The way back, while nobody marked anything on the request. */
export async function moveBackFromU21(db: Db, rowId: string): Promise<Response> {
  try {
    const { data, error } = await db.from(CONTACT_TABLE).select('id, status, moved_from').eq('id', rowId).maybeSingle();
    if (error) throw error;
    const row = data as { status: string; moved_from: string | null } | null;
    const [source, id] = (row?.moved_from ?? '').split(':');
    if (!row || !DOORS[source]) return contactErr(404, 'not_found');
    if (row.status !== 'open') return contactErr(409, 'decided');
    // The form first: between the two steps the person is in both lists, never in neither.
    if (!(await DOORS[source].reopen(db, id))) return contactErr(409, 'changed');
    const gone = await db.from(CONTACT_TABLE).delete().eq('id', rowId).eq('status', 'open').select('id');
    if (gone.error || !gone.data?.length) {
      await DOORS[source].close(db, id);
      if (gone.error) throw gone.error;
      return contactErr(409, 'decided');
    }
    return NextResponse.json({ ok: true, ref: `${source}:${id}` }, { headers: CONTACT_NO_STORE });
  } catch (e) {
    return failed('not moved back', e);
  }
}

/** The unapproved accounts of academy applicants who were moved to U21: on no waiting list, and not approved into the app. Not read = nobody. */
export async function accountsMovedToU21(db: Db, athleteId?: string): Promise<Set<string>> {
  try {
    const q = db.from('academy_candidates').select('athlete_id').eq('archived_reason', U21_MOVED_REASON);
    const { data, error } = await (athleteId ? q.eq('athlete_id', athleteId) : q);
    if (error) throw error;
    return new Set(((data ?? []) as Array<{ athlete_id: string | null }>).flatMap((c) => c.athlete_id ?? []));
  } catch (err) {
    noteSwallowed('u21.moved-accounts', err);
    return new Set();
  }
}
