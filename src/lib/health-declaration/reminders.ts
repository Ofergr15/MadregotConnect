import { isFeatureEnabled } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysIso } from '@/lib/birthday-year/stats';
import { israelDay, REMIND_DAYS, reminderDue, reminderText } from './rules';
import { newestOfAll, reminderMembers } from './staff';
import { errorCode, HEALTH_DECLARATIONS_TABLE, type Db } from './service';

export type SendReminder = (athleteId: string, text: { he: ReturnType<typeof reminderText>; en: ReturnType<typeof reminderText> }) => Promise<void>;

/**
 * The one reminder in the last 30 days before a declaration ends. NOTHING CALLS THIS YET, and it sends only to a member for whom
 * both switches are on (`health_declaration`, `health_declaration_reminders`; both default off). Never to somebody under 18, an
 * under-21 member, or somebody who left. It is marked before it is sent: better none than two.
 */
export async function remindBeforeEnd(db: Db, send: SendReminder, now = new Date()): Promise<{ sent: number; failed: number }> {
  const today = israelDay(now);
  const near = await fetchAllRows<{ athlete_id: string }>((from, to) =>
    db.from(HEALTH_DECLARATIONS_TABLE).select('id, athlete_id').gte('valid_until', today).lte('valid_until', addDaysIso(today, REMIND_DAYS)).order('id').range(from, to));
  const out = { sent: 0, failed: 0 };
  if (!near.length) return out;
  const [newest, members] = await Promise.all([newestOfAll(db), reminderMembers(db, today)]);
  for (const id of new Set(near.map((r) => r.athlete_id))) {
    const row = newest.get(id);
    if (!row || !members.has(id) || !reminderDue(row, today)) continue;
    if (!(await isFeatureEnabled('health_declaration', id, db)) || !(await isFeatureEnabled('health_declaration_reminders', id, db))) continue;
    try {
      const { data, error } = await db.from(HEALTH_DECLARATIONS_TABLE).update({ reminded_at: now.toISOString() }).eq('id', row.id).is('reminded_at', null).select('id');
      if (error) throw error;
      if (!data?.length) continue;
      await send(id, { he: reminderText(row.valid_until, today, 'he'), en: reminderText(row.valid_until, today, 'en') });
      out.sent++;
    } catch (error) {
      console.error('[health-declaration] reminder failed:', errorCode(error));
      out.failed++;
    }
  }
  return out;
}
