/**
 * Personal AI coach chat — adults only. Data-based and always on: no flag, env variable or role opens it.
 *
 * Refused from what the club already knows: `athletes.is_youth`, the `u21` role, a birth date under 18, or a U21
 * registration under one of the member's addresses (approving one does not mark the athlete, so the mark alone is not
 * enough). Everyone else must confirm being 18 or over with the notice (service.ts giveConsent).
 * A read that fails, or a column that isn't there, is "unknown" and refused too.
 */
import type { createServerClient } from '@/lib/supabase/server';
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

interface Row { id: string; email?: string | null; role?: string | null; extra_roles?: string[] | null; status?: string | null; birth_date?: string | null; is_youth?: boolean | null }

export async function coachEligibility(
  db: Db, caller: { athleteId: string; email?: string | null }, today: string,
): Promise<Eligibility> {
  try {
    const { data, error } = await db.from('athletes')
      .select('id, email, role, extra_roles, status, birth_date, is_youth').eq('id', caller.athleteId).maybeSingle();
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
    return 'ok';
  } catch {
    return 'unknown';
  }
}
