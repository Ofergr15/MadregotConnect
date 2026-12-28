import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysToDateStr } from '@/lib/utils';
import { CHANNEL_TYPE, getStreamServerClient } from '@/lib/stream/server';
import { coachDays, newestMarks } from '@/lib/attendance/newest-mark';
import { errorCode } from '@/lib/errors/swallowed';
import { attendanceRows, coachDayCount, packChannelId, packMembers, savedPractice } from './server';
import { summariseWeek, type ChatMessage } from './summary';

/** Sunday 07:00 Israel (cron/tick): the week that just closed. */
export function isSummaryTick(weekday: number, hour: number): boolean {
  return weekday === 0 && hour === 7;
}

/**
 * Write `pack_week_summaries` for every pack for the plan week `weekStart`. Never throws.
 * A pack already summarised for that week is skipped, so the 12 ticks of the hour write once. A pack whose
 * attendance could not be read is not written: the row is kept for good, and the next tick tries again.
 */
export async function writePackWeekSummaries(db: SupabaseClient, weekStart: string): Promise<{ written: number }> {
  let written = 0;
  try {
    const [{ data: groups }, { data: done, error: doneErr }] = await Promise.all([
      db.from('groups').select('id'),
      db.from('pack_week_summaries').select('pack_id').eq('week_start', weekStart),
    ]);
    if (doneErr) return { written }; // 216 not pasted yet
    const skip = new Set(((done || []) as Array<{ pack_id: string }>).map((d) => d.pack_id));
    const weekEnd = addDaysToDateStr(weekStart, 7);
    const newest = await newestMarks(db, weekStart, addDaysToDateStr(weekStart, 6));
    let stream: ReturnType<typeof getStreamServerClient> | null = null;
    try { stream = getStreamServerClient(); } catch { stream = null; }
    for (const g of (groups || []) as Array<{ id: string }>) {
      if (skip.has(g.id)) continue;
      let messages: ChatMessage[] = [];
      if (stream) {
        try {
          const [ch] = await stream.queryChannels(
            { type: CHANNEL_TYPE, id: packChannelId(g.id) }, [{ last_message_at: -1 }],
            { limit: 1, message_limit: 300, state: true, watch: false, presence: false },
          );
          messages = ((ch?.state.messages ?? []) as any[]).map((m) => ({
            id: String(m.id), userId: m.user?.id ?? null, text: String(m.text ?? ''),
            createdAt: new Date(m.created_at).toISOString(),
          }));
        } catch (err) {
          console.warn('[pack-summary] Stream read failed', g.id, errorCode(err));
        }
      }
      const [members, { data: att, error: attError }] = await Promise.all([
        packMembers(db, g.id),
        db.from('pack_attendance').select('session_date').eq('pack_id', g.id)
          .gte('session_date', weekStart).lt('session_date', weekEnd),
      ]);
      if (attError) { console.error('[pack-summary] attendance not read', g.id, errorCode(attError)); continue; }
      const ids = new Set(members.map((m) => m.athleteId));
      const byCoach = coachDays(newest, g.id, (id) => ids.has(id));
      if (!messages.length && !(att || []).length && !byCoach.length) continue; // nothing happened: no row
      // A practice the leader saved, counted as the pack page shows it: the marks by hand, and the watch for everybody
      // else. The stored rows of a practice saved before the watch marks were stored with it hold the first part only.
      const saved = new Set((att || []).map((r: { session_date: string }) => r.session_date));
      const dates = [...new Set([...saved, ...byCoach])].sort();
      let attendance: { date: string; present: number; total: number }[];
      try {
        attendance = (await Promise.all(dates.map(async (date) => {
          if (!saved.has(date)) {
            const present = await coachDayCount(db, g.id, date, members, newest!);
            return present == null ? [] : [{ date, present, total: members.length }];
          }
          const rows = await attendanceRows(db, g.id, date, members, await savedPractice(db, date, g.id), { strict: true, newest });
          return [{ date, present: rows.filter((r) => r.status === 'present').length, total: members.length }];
        }))).flat();
        if (!messages.length && !attendance.length) continue;
      } catch (err) {
        console.error('[pack-summary] attendance not read', g.id, errorCode(err));
        continue;
      }
      const s = summariseWeek(weekStart, messages, attendance);
      const { error } = await db.from('pack_week_summaries').upsert({
        pack_id: g.id, week_start: weekStart, msg_by_day: s.msgByDay, items: s.items, attendance: s.attendance,
      }, { onConflict: 'pack_id,week_start', ignoreDuplicates: true });
      if (!error) written++;
    }
  } catch (err) {
    console.error('[pack-summary] failed', errorCode(err));
  }
  return { written };
}
