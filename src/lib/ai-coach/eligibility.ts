/**
 * Personal AI coach chat — adults only. Data-based and always on: no flag, env variable or role opens it.
 *
 * Refused from what the club already knows: `athletes.is_youth`, the `u21` role, a birth date under 18, or a U21
 * registration that is theirs (approving one does not mark the athlete, so the mark alone is not enough). Theirs means one
 * of their addresses, or two details that agree: phone + name, phone + birth date, or name + birth date. One detail alone is
 * not enough, because parents share a phone with their child and names repeat. Everyone else, a member with no birth date
 * and nothing else to match included, must confirm being 18 or over with the notice (service.ts giveConsent).
 * A read that fails, or a column that isn't there, is "unknown" and refused too.
 */
import type { createServerClient } from '@/lib/supabase/server';
import { athleteNameKeys, normalizeAthleteName } from '@/lib/auth/athlete-identity';
import { isMissingTable } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;

export const ADULT_AGE = 18;

export type Eligibility = 'ok' | 'youth' | 'under_18' | 'gone' | 'unknown';

/** Whole years between two `YYYY-MM-DD` dates; null when the birth date can't be read. */
export function ageOn(birthDate: string | null | undefined, today: string): number | null {
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate || '');
  const t = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  if (!b || !t) return null;
  const before = `${t[2]}-${t[3]}` < `${b[2]}-${b[3]}`;
  return Number(t[1]) - Number(b[1]) - (before ? 1 : 0);
}

const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The last nine digits: `050-123-4567`, `0501234567` and `+972 50 123 4567` are one number. Shorter is no number. */
export function phoneKey(raw: string | null | undefined): string | null {
  const digits = (raw || '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
}

/** The same full name in either word order, and across Hebrew and Latin letters ("נועה לוינסון" = "Noa Levinson"). */
export function sameName(a: string, b: string): boolean {
  const words = (n: string) => normalizeAthleteName(n).split(' ').sort().join(' ');
  if (!words(a) || !words(b)) return false;
  const keys = new Set(athleteNameKeys(b));
  return words(a) === words(b) || athleteNameKeys(a).some((k) => keys.has(k));
}

interface Registration { first_name?: string | null; last_name?: string | null; phone?: string | null; birth_date?: string | null }

/** Two of phone, name and birth date agree. */
export function isTheirRegistration(row: { name?: string | null; phone?: string | null; birth_date?: string | null }, reg: Registration): boolean {
  const phone = phoneKey(row.phone);
  const agree = [
    !!phone && phone === phoneKey(reg.phone),
    sameName(row.name || '', `${reg.first_name || ''} ${reg.last_name || ''}`),
    !!row.birth_date && row.birth_date.slice(0, 10) === (reg.birth_date || '').slice(0, 10),
  ];
  return agree.filter(Boolean).length >= 2;
}

interface Row { id: string; name?: string | null; phone?: string | null; email?: string | null; role?: string | null; extra_roles?: string[] | null; status?: string | null; birth_date?: string | null; is_youth?: boolean | null }

export async function coachEligibility(
  db: Db, caller: { athleteId: string; email?: string | null }, today: string,
): Promise<Eligibility> {
  try {
    const { data, error } = await db.from('athletes')
      .select('id, name, phone, email, role, extra_roles, status, birth_date, is_youth').eq('id', caller.athleteId).maybeSingle();
    if (error) {
      console.error('[ai-coach] age check failed', { athleteId: caller.athleteId, code: error.code });
      return 'unknown';
    }
    const row = data as Row | null;
    if (!row || row.status === 'removed') return 'gone';
    if (row.is_youth !== false || row.role === 'u21' || row.extra_roles?.includes('u21')) return 'youth';
    if (row.birth_date) {
      const age = ageOn(row.birth_date, today);
      if (age === null) return 'unknown';
      if (age < ADULT_AGE) return 'under_18';
    }
    const emails = [...new Set([caller.email, row.email].filter((e): e is string => !!e).map((e) => e.trim().toLowerCase()))];
    for (const email of emails) {
      const reg = await db.from('u21_registrations').select('id').ilike('email', likeLiteral(email)).limit(1);
      if (reg.error) {
        if (isMissingTable(reg.error)) break; // Migration 199 not applied: nobody ever registered there.
        console.error('[ai-coach] age check failed', { athleteId: caller.athleteId, code: reg.error.code });
        return 'unknown';
      }
      if (((reg.data ?? []) as unknown[]).length) return 'youth';
    }
    // Registered with another address: found by phone or birth date, then a second detail must agree.
    const phone = phoneKey(row.phone);
    const REG = 'first_name, last_name, phone, birth_date';
    const others = [
      // `%` between the digits: stored numbers carry spaces and dashes.
      ...(phone ? [db.from('u21_registrations').select(REG).ilike('phone', `%${phone.split('').join('%')}%`)] : []),
      ...(row.birth_date ? [db.from('u21_registrations').select(REG).eq('birth_date', row.birth_date.slice(0, 10))] : []),
    ];
    for (const reg of await Promise.all(others)) {
      if (reg.error) {
        if (isMissingTable(reg.error)) break;
        console.error('[ai-coach] age check failed', { athleteId: caller.athleteId, code: reg.error.code });
        return 'unknown';
      }
      if (((reg.data ?? []) as Registration[]).some((r) => isTheirRegistration(row, r))) return 'youth';
    }
    return 'ok';
  } catch {
    return 'unknown';
  }
}
