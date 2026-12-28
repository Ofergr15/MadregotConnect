import type { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { isU21 } from './u21';

/**
 * Online trainees apart from the club's sessions (switch `academy_online_apart`, whole club, off by default). Only whom the
 * STAFF marked online: the form's answer is never used here, because every coach reads the attendance lists.
 */
export const ACADEMY_ONLINE_APART_FEATURE = 'academy_online_apart' as const;

/** Who they are. Nobody while the switch is off, before migration 411, or when it was not read: then everything is as before. */
export async function onlineApart(db: ReturnType<typeof createServerClient>): Promise<ReadonlySet<string>> {
  try {
    if (!(await clubSwitchOn(ACADEMY_ONLINE_APART_FEATURE, db))) return new Set();
    const { data, error } = await db.from('athletes').select('id, is_youth, role, extra_roles').eq('is_academy', true).eq('academy_track', 'online');
    if (error) {
      if (!isMissingColumn(error)) throw error;
      return new Set();
    }
    return new Set(((data || []) as Array<{ id: string; is_youth?: boolean | null; role?: string | null; extra_roles?: unknown }>).filter((r) => !isU21(r)).map((r) => r.id));
  } catch (err) {
    console.error('online trainees not read, so nobody is set apart:', errorCode(err));
    return new Set();
  }
}
