import type { createServerClient } from '@/lib/supabase/server';
import { athleteFacts, isFeatureEnabled, readEnablementRows } from '@/lib/features/server';
import { resolveFeature } from '@/lib/features/flags';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { awayFields, settled, type AwayFields } from './away';

type Db = ReturnType<typeof createServerClient>;

/** Is an injury only for staff to mark and clear, for this runner? null = not read: then nothing about an injury may be written. */
export async function injuryStaffOnly(db: Db, athleteId: string): Promise<boolean | null> {
  try {
    const [read, facts] = await Promise.all([readEnablementRows(['injury_staff_only'], db), athleteFacts(athleteId, db)]);
    if (read.failed) return null;
    if (!read.rows) return false; // no switches table: every switch is off
    if (!read.rows.some((r) => r.enabled)) return false; // on for nobody: whose runner it is does not matter, and off is exactly as before
    return facts ? resolveFeature('injury_staff_only', read.rows, facts).enabled : null;
  } catch {
    return null;
  }
}

export const AWAY_COLUMNS = 'id, availability, availability_set_by, availability_since, academy_pause_reason';
export interface AwayDbRow { id: string; availability?: unknown; availability_set_by?: unknown; availability_since?: string | null; academy_pause_reason?: unknown }

/** Who of these is out, as it is stored. null = not read. Columns that are not there yet: nobody. */
export async function readAway(db: Db, ids: string[]): Promise<AwayDbRow[] | null> {
  if (!ids.length) return [];
  const { data, error } = await db.from('athletes').select(AWAY_COLUMNS).in('id', ids);
  if (!error) return (data || []) as unknown as AwayDbRow[];
  if (!isMissingColumn(error)) { console.error('[away] not read:', (error as { code?: string }).code); return null; }
  const older = await db.from('athletes').select('id, availability, availability_since').in('id', ids);
  return older.error ? (isMissingColumn(older.error) ? [] : null) : ((older.data || []) as unknown as AwayDbRow[]);
}

/**
 * What a staff answer adds for each runner who is out, or has a break ahead. `sees`: who may know the kind of a break.
 * `must`: whose injury is said whatever the switch says, for a coach who stands in for theirs and has to train them safely.
 * The switch is read only when somebody is out.
 */
export async function awayById(db: Db, rows: AwayDbRow[], today: string, callerId: string | null, sees: (id: string) => boolean, must: (id: string) => boolean = () => false): Promise<Map<string, AwayFields>> {
  const out = rows.filter((r) => r.availability === 'injured' || r.availability === 'paused');
  if (!out.length) return new Map();
  const on = await isFeatureEnabled('injury_staff_only', callerId, db).catch(() => false);
  return new Map(out.map((r) => [r.id, awayFields(r, today, { on: on || must(r.id), kind: sees(r.id) })] as [string, AwayFields]).filter(([, f]) => Object.keys(f).length > 0));
}

/** Of these who are stored as paused: whose break is over, or has not begun. A break is told from its days (./away). null = not read. */
export async function notPausedToday(db: Db, pausedIds: string[], today: string): Promise<Set<string> | null> {
  const rows = await readAway(db, pausedIds);
  return rows && new Set(rows.filter((r) => settled(r, today).availability === 'active').map((r) => r.id));
}

/** Of these, who was out on `date`: injured, or on a break on that day. An injury or a break with no days counts from the day it was marked. null = not read. */
export async function outOn(db: Db, ids: string[], date: string): Promise<Set<string> | null> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const rows = await readAway(db, ids.slice(i, i + 100));
    if (!rows) return null;
    for (const r of rows) {
      const s = settled(r, date);
      if (s.availability !== 'active' && (s.break || !r.availability_since || israelToday(new Date(r.availability_since)) <= date)) out.add(r.id);
    }
  }
  return out;
}
