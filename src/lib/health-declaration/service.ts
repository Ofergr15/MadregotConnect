import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { apiError } from '@/lib/api-error';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isYouthNow, youthAthleteIds } from '@/lib/youth/world';
import { readyDeclaration, shownIn, signedText, textHash, type Declaration, type DeclarationLocale } from './content';

/**
 * The club's health declaration, server side (switch `health_declaration`, default off; migration 466).
 *  - A member reads and signs their OWN. Nothing is blocked for whoever did not sign.
 *  - The answers are not kept: a "yes" to anything is kept only as `needs_note`, without which question it was.
 *  - Admins see who signed. Nobody else sees anything, and nothing is sent to anybody.
 *  - Under-21 members and anybody under 18 are never asked here: a parent's signature is a separate, closed matter.
 */
type Db = ReturnType<typeof createServerClient>;

export const HEALTH_DECLARATIONS_TABLE = 'health_declarations';
export const NAME_MAX = 120;

export type SignedOutcome = 'signed' | 'needs_note';
export interface SignedRow { version: number; outcome: SignedOutcome; full_name: string; signed_at: string; text: string }

export const NO_STORE = { 'Cache-Control': 'private, no-store' };
/** Only the code. A row the database refused comes back whole inside the error: the name, the outcome and the text. */
export const errorCode = (error: unknown): string => String((error as { code?: unknown } | null)?.code ?? 'unknown');
const off = () => apiError(404, 'not found', 'not_found');
export const notSetUp = () => apiError(503, 'The health declaration is not set up yet', 'unavailable');

/** Pure: whole years on `today` (YYYY-MM-DD), or null when the date is not known. */
export function ageOn(birthDate: string | null | undefined, today: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate ?? '');
  if (!m) return null;
  const years = Number(today.slice(0, 4)) - Number(m[1]);
  return today.slice(5, 10) < `${m[2]}-${m[3]}` ? years - 1 : years;
}

/** The day in Israel, YYYY-MM-DD. */
const israelDay = (now: Date): string => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

export type MemberGate = { denied: Response } | { denied: null; db: Db; athleteId: string; declaration: Declaration };

/** Their own session, never while somebody views as them, the switch, a finished text, and an adult. */
export async function memberGate(request: Request): Promise<MemberGate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId || caller.viewingAsBy) return { denied: apiError(403, 'Only for the member themselves', 'forbidden') };
  const declaration = readyDeclaration();
  if (!declaration) return { denied: off() };
  const db = createServerClient();
  if (!(await isFeatureEnabled('health_declaration', caller.athleteId, db))) return { denied: off() };
  if (await isYouthNow(db, caller.athleteId)) return { denied: off() };
  const { data, error } = await db.from('athletes').select('birth_date').eq('id', caller.athleteId).maybeSingle();
  if (error) throw error;
  const age = ageOn((data as { birth_date?: string | null } | null)?.birth_date, israelDay(new Date()));
  if (age !== null && age < 18) return { denied: off() };
  return { denied: null, db, athleteId: caller.athleteId, declaration };
}

/** Their newest signature, whatever its version. */
export async function newestSignature(db: Db, athleteId: string): Promise<SignedRow | null> {
  const { data, error } = await db.from(HEALTH_DECLARATIONS_TABLE)
    .select('version, outcome, full_name, signed_at, text')
    .eq('athlete_id', athleteId).order('version', { ascending: false }).limit(1);
  if (error) throw error;
  return ((data ?? []) as SignedRow[])[0] ?? null;
}

/** Pure: an older version than today's text counts as not signed, so the person is asked again. */
export function statusOf(row: Pick<SignedRow, 'version' | 'outcome'> | null | undefined, version: number): SignedOutcome | 'not_signed' {
  return row && row.version >= version ? row.outcome : 'not_signed';
}

/** What the member's screen gets. */
export async function readOwn(db: Db, athleteId: string, d: Declaration, locale: DeclarationLocale) {
  const row = await newestSignature(db, athleteId);
  const shown = shownIn(d, locale);
  return {
    status: statusOf(row, d.version),
    askedAgain: !!row && row.version < d.version,
    version: d.version,
    hash: textHash(signedText(shown)),
    locale,
    declaration: shown,
    signed: row ? { version: row.version, name: row.full_name, at: row.signed_at, text: row.text } : null,
  };
}

export type SignInput = { locale: DeclarationLocale; name: string; outcome: SignedOutcome; text: string; hash: string };

/** Pure: what may be signed, or why not. `text_changed`: the words on their screen are not today's. */
export function signInput(body: unknown, d: Declaration): SignInput | 'bad_request' | 'text_changed' {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.locale !== 'he' && b.locale !== 'en') return 'bad_request';
  const shown = shownIn(d, b.locale);
  const text = signedText(shown);
  const hash = textHash(text);
  if (b.version !== d.version || b.hash !== hash) return 'text_changed';
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  // Counted as the table counts (one emoji is one), and Postgres keeps no NUL.
  const letters = [...name].length;
  if (b.agreed !== true || letters < 2 || letters > NAME_MAX || name.includes('\0')) return 'bad_request';
  const answers = (b.answers ?? {}) as Record<string, unknown>;
  if (shown.questions.some((q) => typeof answers[q.id] !== 'boolean')) return 'bad_request';
  const outcome: SignedOutcome = shown.questions.some((q) => answers[q.id] === true) ? 'needs_note' : 'signed';
  return { locale: b.locale, name, outcome, text, hash };
}

/** One signature for each version. A second tap keeps the first one. */
export async function sign(db: Db, athleteId: string, version: number, s: SignInput): Promise<void> {
  const { error } = await db.from(HEALTH_DECLARATIONS_TABLE).insert({
    athlete_id: athleteId, version, locale: s.locale, full_name: s.name, outcome: s.outcome,
    text: s.text, text_sha256: s.hash, signed_at: new Date().toISOString(),
  });
  if (error && (error as { code?: string }).code !== '23505') throw error;
}

export interface StaffRow { athleteId: string; name: string; status: SignedOutcome | 'not_signed'; version: number | null; signedAt: string | null }

/** Who signed today's version, for an admin (the route asks who that is). Never an answer and never the text. */
export async function staffList(caller: Pick<VerifiedCaller, 'athleteId' | 'viewingAsBy'>): Promise<Response> {
  if (caller.viewingAsBy) return apiError(403, 'Not while viewing as somebody else', 'forbidden');
  const d = readyDeclaration();
  const db = createServerClient();
  if (!d || !(await isFeatureEnabled('health_declaration', caller.athleteId, db))) return off();
  const youth = await youthAthleteIds(db as never);
  if (youth.failed) return notSetUp();
  const today = israelDay(new Date());
  type Member = { id: string; name: string | null; birth_date: string | null; approved: boolean | null };
  type Signed = Pick<SignedRow, 'version' | 'outcome' | 'signed_at'> & { athlete_id: string };
  const members = await fetchAllRows<Member>((from, to) =>
    db.from('athletes').select('id, name, birth_date, approved').eq('status', 'active').order('id').range(from, to));
  const rows = await fetchAllRows<Signed>((from, to) =>
    db.from(HEALTH_DECLARATIONS_TABLE).select('athlete_id, version, outcome, signed_at').eq('version', d.version).order('athlete_id').range(from, to));
  const byId = new Map(rows.map((r) => [r.athlete_id, r]));
  const list: StaffRow[] = [];
  for (const m of members) {
    const age = ageOn(m.birth_date, today);
    if (m.approved === false || youth.ids.has(m.id) || (age !== null && age < 18)) continue;
    const r = byId.get(m.id);
    list.push({ athleteId: m.id, name: m.name ?? '', status: statusOf(r, d.version), version: r?.version ?? null, signedAt: r?.signed_at ?? null });
  }
  list.sort((a, b) => a.name.localeCompare(b.name, 'he'));
  return Response.json({ version: d.version, members: list }, { headers: NO_STORE });
}
