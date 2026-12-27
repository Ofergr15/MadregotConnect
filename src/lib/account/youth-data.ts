import type { SupabaseClient } from '@supabase/supabase-js';
import { rowsAtAddress } from '@/lib/db/exact-address';

/** The address `anonymise_athlete` leaves on a deleted member's row. */
export const DELETED_EMAIL = /^deleted\+[0-9a-f-]+@invalid$/i;

/** Only a table that is not there holds nothing. A missing COLUMN is a question that was not answered: it stops. */
const missingTable = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205');

/** Youth tables keyed by athlete_id (migrations 414, 415). They cascade from athletes, but in a
 *  self-delete the account is anonymised, not deleted, so the cascade never fires: delete them explicitly. */
export const YOUTH_ATHLETE_TABLES = ['youth_health', 'youth_guardian_consent', 'youth_messages'] as const;

/** The person's real addresses: not the one a deleted row carries, nor the one a Strava sign-in made. */
const realAddresses = (emails: Array<string | null | undefined>) => [...new Set(emails.map((e) => (e ?? '').trim().toLowerCase())
  .filter((e) => !!e && !DELETED_EMAIL.test(e) && !/@strava\.madregot\.local$/.test(e)))];

export const SHARED_ADDRESS = 'לא נמחק כלום: יש טופס של מתחת לגיל 21 עם כתובת המייל של החשבון הזה, ואי אפשר לדעת בוודאות שהוא של אותו אדם. '
  + 'צריך לברר את זה ולמחוק את הטופס הנכון ידנית לפני המחיקה. אפשר בינתיים להסיר מהמועדון (הסרה רכה).';
/** For somebody who may not see the under-21 forms: nothing about them. */
export const ASK_ADMIN = 'לא נמחק כלום. כדי למחוק את החשבון הזה צריך לפנות לניהול המועדון.';

interface Form { id: string; email: string | null; first_name: string | null; last_name: string | null; birth_date: string | null }
const plain = (s: string | null | undefined) => (s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const day = (s: string | null | undefined) => (s ?? '').slice(0, 10);

/**
 * Pure: which of the forms on one address are this person's. A parent may have put their own address on the forms of their
 * children. `null` = cannot be told.
 *  - One child on all of them: theirs when the birth date is the same AND the form's first name is one of the words of their name.
 *    The date alone is not enough: a twin has the same one, and the only form there may be the twin's. A name in other letters
 *    (Latin on the account, Hebrew on the form) can't be compared, so it is not guessed. With a date missing on either side only
 *    the same full name says so: a parent who never wrote their own birth date is not the child whose form carries their address.
 *  - Several: a form is theirs when the full name is the same and the birth date does not say otherwise, and somebody
 *    else's when both differ. Anything between (a twin, another spelling, a wrong date) is not guessed.
 */
export function formsOf(person: { name: string | null; birth_date?: string | null }, forms: Array<Omit<Form, 'email'>>): string[] | null {
  const name = (f: Omit<Form, 'email'>) => plain(`${f.first_name ?? ''} ${f.last_name ?? ''}`);
  const own = day(person.birth_date);
  if (new Set(forms.map((f) => `${name(f)}|${day(f.birth_date)}`)).size <= 1) {
    const born = day(forms[0]?.birth_date);
    const first = plain(forms[0]?.first_name);
    const called = !!first && ` ${plain(person.name)} `.includes(` ${first} `);
    const theirs = own && born ? own === born && called : !!name(forms[0]) && name(forms[0]) === plain(person.name);
    return theirs ? forms.map((f) => f.id) : null;
  }
  const named = forms.filter((f) => !!name(f) && name(f) === plain(person.name));
  const born = own || day(named[0]?.birth_date);
  if (!named.length || !born || named.some((f) => day(f.birth_date) !== born)) return null;
  if (forms.some((f) => !named.includes(f) && (!day(f.birth_date) || day(f.birth_date) === born))) return null;
  return named.map((f) => f.id);
}

export interface YouthForms {
  /** The forms to erase: the ones that were read and are surely theirs. */
  forms: string[];
  /** Forms on the address that stay. */
  kept: string[];
  /** Some of `kept` may be theirs: an admin delete stops here. */
  unsure: boolean;
  /** Something could not be read: stop. */
  error?: string;
}

/**
 * The under-21 forms (migration 199: health answers, a parent's name and phone) on the person's address(es). A form has no
 * athlete_id, so the address, compared whole (lib/db/exact-address), is the only thing that ties it to them. Asked BEFORE anything is touched, while
 * the address is known. When another account has the same address in other capitals, it is not known whose the form is.
 */
export async function youthFormsToErase(db: SupabaseClient, athleteId: string, emails: Array<string | null | undefined>): Promise<YouthForms> {
  const out: YouthForms = { forms: [], kept: [], unsure: false };
  const stop = (error: string): YouthForms => ({ forms: [], kept: [], unsure: false, error });
  for (const email of realAddresses(emails)) {
    const { data: rows, error } = await rowsAtAddress<Form>(db.from('u21_registrations').select('id, email, first_name, last_name, birth_date'), 'email', email);
    if (missingTable(error)) return out;
    if (error) return stop(`u21_registrations: ${error.message}`);
    if (!rows.length) continue;
    const same = await rowsAtAddress<{ id: string }>(db.from('athletes').select('id, email').neq('id', athleteId), 'email', email);
    if (same.error) return stop(`athletes: ${same.error.message}`);
    const { data: person, error: personError } = await db.from('athletes').select('name, birth_date').eq('id', athleteId).maybeSingle();
    if (personError || !person) return stop(`athletes: ${personError?.message ?? 'not read'}`);
    const theirs = same.data.length ? null : formsOf(person as { name: string | null; birth_date: string | null }, rows);
    if (!theirs) out.unsure = true;
    for (const f of rows) (theirs?.includes(f.id) ? out.forms : out.kept).push(f.id);
  }
  return out;
}

/**
 * Erase the youth data: exactly the `forms` that `youthFormsToErase` answered (one that arrived since stays), and the tables
 * that have the person's id. Used by the member's own deletion and by every admin delete that removes the row.
 */
export async function eraseYouthData(db: SupabaseClient, athleteId: string, forms: string[]): Promise<{ failed: string[]; erased: number }> {
  const failed: string[] = [];
  let erased = 0;
  if (forms.length) {
    const { data, error } = await db.from('u21_registrations').delete().in('id', forms).select('id');
    if (error && !missingTable(error)) failed.push(`u21_registrations: ${error.message}`);
    erased = ((data ?? []) as unknown[]).length;
  }
  for (const table of YOUTH_ATHLETE_TABLES) {
    const { error } = await db.from(table).delete().eq('athlete_id', athleteId);
    if (error && !missingTable(error)) failed.push(`${table}: ${error.message}`);
  }
  return { failed, erased };
}
