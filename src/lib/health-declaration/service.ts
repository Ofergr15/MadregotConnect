import { randomUUID } from 'node:crypto';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { isYouthNow } from '@/lib/youth/world';
import { drawnSignature, dropFiles, putFile, sha256 } from './files';
import { canPrint, signedPdf } from './pdf';
import { questionText, readyDeclaration, shownIn, signedText, textHash, type Declaration, type DeclarationLocale } from './content';
import { ageGate, israelDay, statusOf, validUntil, type SignedOutcome, type StatusRow } from './rules';

/**
 * The club's health declaration, the member's side (switch `health_declaration`, default off; migration 466 and then
 * supabase/drafts/health_declaration_v2.NOT-RUN.sql). Who else sees what: ./staff.
 *  - A member reads and signs their OWN, answers included. Nothing is blocked for whoever did not sign, or answered "yes".
 *  - Each signature keeps the exact text with its version, its hash and who approved it. No approved text, no signing.
 *  - Under-21 members and anybody under 18 get "not available": a parent's signature is a separate, closed matter. No birth date
 *    = `birth_date_missing`: they complete it first, and nobody signs as an adult on a guess.
 *  - No answer, name or text in a log, an error, an audit line or a notification: only codes are written (`errorCode`).
 */
export type Db = ReturnType<typeof createServerClient>;

export const HEALTH_DECLARATIONS_TABLE = 'health_declarations';
export const NAME_MAX = 120;
/** Signatures of one person in a day; each one keeps files. */
export const DAY_MAX = 5;

/** One question as it was read, with its answer. Health data. */
export interface Answer { id: string; text: string; yes: boolean }
export interface SignedRow extends StatusRow { id: string; full_name: string; signed_at: string; text: string; text_sha256: string; answers: Answer[]; signature_path: string | null; pdf_path: string | null }
export const SIGNED_COLUMNS = 'id, version, outcome, valid_until, reviewed_at, approval, full_name, signed_at, text, text_sha256, answers, signature_path, pdf_path';

export const NO_STORE = { 'Cache-Control': 'private, no-store' };
/** Only the code. A row the database refused comes back whole inside the error: the name, the answers and the text. */
export const errorCode = (error: unknown): string => String((error as { code?: unknown } | null)?.code ?? 'unknown');
export const off = () => apiError(404, 'not found', 'not_found');
/** Under 18, or an under-21 member. The reason is a word for the app, not about them. */
const notAvailable = () => apiError(404, 'not available', 'not_found', { reason: 'not_available' });

/**
 * No birth date on their row: not a refusal, but the first step. A read says so as a status; nothing can be signed until the
 * date is there (PUT /api/athletes/me { id, birthDate }).
 */
const birthDateFirst = (method: string) => (method === 'GET'
  ? Response.json({ status: 'birth_date_missing' }, { headers: NO_STORE })
  : apiError(409, 'The birth date comes first', 'conflict', { reason: 'birth_date_missing' }));

/** Every route's catch: before the SQL 503, else 500, and in the log only where and the code. */
export function failed(where: string, error: unknown): Response {
  if (isSchemaMissing(error) || errorCode(error) === 'no_bucket') return apiError(503, 'The health declaration is not set up yet', 'unavailable');
  console.error(`[${where}] failed:`, errorCode(error));
  return Response.json(internalErrorBody('The health declaration could not be read or saved'), { status: 500 });
}

export type MemberGate = { denied: Response } | { denied: null; db: Db; athleteId: string; declaration: Declaration };

/** Their own session, never while somebody views as them, the switch, an approved text, and an adult. */
export async function memberGate(request: Request): Promise<MemberGate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId || caller.viewingAsBy) return { denied: apiError(403, 'Only for the member themselves', 'forbidden') };
  const declaration = readyDeclaration();
  if (!declaration) return { denied: off() };
  const db = createServerClient();
  if (!(await isFeatureEnabled('health_declaration', caller.athleteId, db))) return { denied: off() };
  if (await isYouthNow(db, caller.athleteId)) return { denied: notAvailable() };
  const { data, error } = await db.from('athletes').select('birth_date').eq('id', caller.athleteId).maybeSingle();
  if (error) throw error;
  const age = ageGate((data as { birth_date?: string | null } | null)?.birth_date, israelDay(new Date()));
  if (age === 'minor') return { denied: notAvailable() };
  if (age === 'birth_date_missing') return { denied: birthDateFirst(request.method) };
  return { denied: null, db, athleteId: caller.athleteId, declaration };
}

/** Their newest signature, whatever its version. */
export async function newestSignature(db: Db, athleteId: string): Promise<SignedRow | null> {
  const { data, error } = await db.from(HEALTH_DECLARATIONS_TABLE)
    .select(SIGNED_COLUMNS).eq('athlete_id', athleteId).order('signed_at', { ascending: false }).limit(1);
  if (error) throw error;
  return ((data ?? []) as unknown as SignedRow[])[0] ?? null;
}

/** What the member's screen gets. */
export async function readOwn(db: Db, athleteId: string, d: Declaration, locale: DeclarationLocale) {
  const row = await newestSignature(db, athleteId);
  const shown = shownIn(d, locale);
  return {
    status: statusOf(row, d.version, israelDay(new Date())),
    validUntil: row?.valid_until ?? null,
    askedAgain: !!row && row.version < d.version,
    version: d.version,
    hash: textHash(signedText(shown)),
    // Of the words with `textYes`, for whoever answered "yes" to anything.
    hashYes: shown.textYes ? textHash(signedText(shown, true)) : null,
    locale,
    declaration: shown,
    signed: row ? { version: row.version, name: row.full_name, at: row.signed_at, text: row.text, answers: row.answers, approval: row.approval ?? null, files: { pdf: !!row.pdf_path, signature: !!row.signature_path } } : null,
  };
}

export type SignInput = { requestId: string; locale: DeclarationLocale; name: string; outcome: SignedOutcome; answers: Answer[]; approval: 'bring' | null; text: string; hash: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pure: what may be signed, or why not. `text_changed`: the words on their screen are not today's. */
export function signInput(body: unknown, d: Declaration): SignInput | 'bad_request' | 'text_changed' {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.locale !== 'he' && b.locale !== 'en') return 'bad_request';
  const shown = shownIn(d, b.locale);
  const given = (b.answers ?? {}) as Record<string, unknown>;
  const yes = shown.questions.some((q) => given[q.id] === true);
  const text = signedText(shown, yes);
  const hash = textHash(text);
  if (b.version !== d.version || b.hash !== hash) return 'text_changed';
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  // Counted as the table counts (one emoji is one), and Postgres keeps no NUL.
  const letters = [...name].length;
  if (b.agreed !== true || letters < 2 || letters > NAME_MAX || name.includes('\0')) return 'bad_request';
  if (typeof b.requestId !== 'string' || !UUID.test(b.requestId)) return 'bad_request';
  if (shown.questions.some((q) => typeof given[q.id] !== 'boolean')) return 'bad_request';
  const answers = shown.questions.map((q) => ({ id: q.id, text: questionText(q), yes: given[q.id] === true }));
  return { requestId: b.requestId.toLowerCase(), locale: b.locale, name, outcome: yes ? 'needs_note' : 'signed', answers, approval: yes && b.approval === 'bring' ? 'bring' : null, text, hash };
}

/**
 * One row for each signature, with the drawing and the PDF beside it. A second send of the same tap (`requestId`) keeps the first
 * one. The files go up first and come down again when the row was not kept: a row never points at a file that is not there.
 * No PDF when the bundled font cannot write the name (another alphabet): the row and the drawing are the record then.
 */
export async function sign(db: Db, athleteId: string, d: Declaration, s: SignInput, drawing: unknown, now = new Date()): Promise<'ok' | 'too_many' | 'no_signature'> {
  const { data, error: readError } = await db.from(HEALTH_DECLARATIONS_TABLE).select('request_id')
    .eq('athlete_id', athleteId).gte('signed_at', new Date(now.getTime() - 86_400_000).toISOString());
  if (readError) throw readError;
  const today = (data ?? []) as Array<{ request_id: string }>;
  if (today.some((r) => r.request_id === s.requestId)) return 'ok';
  if (today.length >= DAY_MAX) return 'too_many';
  const signature = await drawnSignature(drawing);
  if (!signature) return 'no_signature';
  const id = randomUUID();
  const until = validUntil(israelDay(now));
  const pdf = canPrint(s.name + s.text)
    ? await signedPdf({ locale: s.locale, text: s.text, version: d.version, hash: s.hash, name: s.name, signedAt: now, validUntil: until, signature }) : null;
  const signaturePath = `${athleteId}/${id}/signature.png`;
  const pdfPath = pdf ? `${athleteId}/${id}/declaration.pdf` : null;
  const paths = pdfPath ? [signaturePath, pdfPath] : [signaturePath];
  try {
    await putFile(db, signaturePath, signature, 'image/png');
    if (pdf && pdfPath) await putFile(db, pdfPath, pdf, 'application/pdf');
  } catch (error) {
    await dropFiles(db, paths);
    throw error;
  }
  const { error } = await db.from(HEALTH_DECLARATIONS_TABLE).insert({
    id, request_id: s.requestId, athlete_id: athleteId, version: d.version, locale: s.locale, full_name: s.name,
    outcome: s.outcome, answers: s.answers, approval: s.approval, text: s.text, text_sha256: s.hash, text_approved_by: d.approved.by, text_approved_on: d.approved.on,
    signed_at: now.toISOString(), valid_until: until,
    signature_path: signaturePath, signature_sha256: sha256(signature), pdf_path: pdfPath, pdf_sha256: pdf && sha256(pdf),
  });
  if (!error) return 'ok';
  // An error does not say that the row is not there: the answer can be lost after it was written. Its files go only when a read
  // says there is no such row. Not read = they stay, and go with the person.
  const kept = await db.from(HEALTH_DECLARATIONS_TABLE).select('id').eq('id', id).maybeSingle();
  if (!kept.error && kept.data) return 'ok';
  if (!kept.error) await dropFiles(db, paths);
  if ((error as { code?: string }).code !== '23505') throw error;
  return 'ok';
}
