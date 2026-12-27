import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { featureKnown } from '@/lib/features/server';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isStaffRow } from './world';

type Row = { id: string; role?: string | null; extra_roles?: string[] | null; is_youth?: boolean | null; birth_date?: string | null };

/**
 * How old somebody is for a chat. The mark (`is_youth`) or the role `u21` says under 21, and so does the birth date; with
 * none of them it is not known. A real staff role (admin / coach / academy coach) comes first: staff are in as staff.
 */
export function chatAge(row: Omit<Row, 'id'>, today?: string): 'staff' | 'under_21' | 'unknown' | 'adult' {
  if (isStaffRow({ id: '', ...row })) return 'staff';
  if (row.role === 'u21' || isUnder21(row, today)) return 'under_21';
  return row.birth_date ? 'adult' : 'unknown';
}

/**
 * Who may not sit in a pack's chat for their age: `is_youth`, the role `u21` (a row can carry one without the other),
 * under 21 by the birth date, or no birth date at all: not known is not an adult. A row that also holds a real staff role (admin / coach / academy coach, primary or extra) is
 * staff and stays; leading a pack or the super user flag alone is not a staff role.
 *
 * Read now, never from the 60 s list of ./world: this decides who is put into a room of adults. THROWS when a read
 * failed, so nobody is let in on a guess. A missing `is_youth` column (migration 414 not pasted) is a real answer:
 * the role alone decides.
 */
export async function chatYouthIds(db: SupabaseClient): Promise<Set<string>> {
  const [flag, role, everybody] = await Promise.all([
    db.from('athletes').select('id, role, extra_roles, is_youth').eq('is_youth', true),
    db.from('athletes').select('id, role, extra_roles').eq('role', 'u21'),
    fetchAllRows<Row>((from, to) => db.from('athletes').select('id, role, extra_roles, birth_date').order('id').range(from, to))
      .catch((err: { message?: string } | null) => { throw new Error(`youth birth dates read failed: ${err?.message ?? err}`); }),
  ]);
  if (flag.error && !isMissingColumn(flag.error, 'is_youth')) throw new Error(`youth read failed: ${flag.error.message}`);
  if (role.error) throw new Error(`youth role read failed: ${role.error.message}`);
  const young = [
    ...((flag.error ? [] : flag.data ?? []) as Row[]).filter((r) => r.is_youth === true),
    ...((role.data ?? []) as Row[]).filter((r) => r.role === 'u21'),
  ];
  const byDate = everybody.filter((r) => { const age = chatAge(r); return age === 'under_21' || age === 'unknown'; });
  return new Set([...young.filter((r) => !isStaffRow(r)), ...byDate].map((r) => r.id));
}

/** One read of who is out for their age, for a caller that asks for many rosters. A failure is met where it is awaited. */
export function sharedYouthRead(db: SupabaseClient): Promise<Set<string>> {
  const youth = chatYouthIds(db);
  youth.catch(() => {});
  return youth;
}

/**
 * Is the run chat of this runner closed because they are under 21 (the mark, the role or the birth date)? Closed for
 * whoever opens it, staff too: the runner would be in it. Without a birth date it stays open, as it was. THROWS when it
 * was not read; no such person = closed. Only where `run_chat` is on for the runner: off, the website's chat is as it was.
 */
export async function runChatClosed(db: SupabaseClient, runnerId: string): Promise<boolean> {
  if ((await featureKnown('run_chat', runnerId, db)) === false) return false;
  const read = (cols: string) => db.from('athletes').select(cols).eq('id', runnerId).maybeSingle();
  let res = await read('role, extra_roles, is_youth, birth_date');
  if (res.error && isMissingColumn(res.error, 'is_youth')) res = await read('role, extra_roles, birth_date'); // before 414
  if (res.error) {
    console.error('run chat: the runner was not read:', res.error.message);
    throw new Error('Could not open this chat');
  }
  return !res.data || chatAge(res.data as unknown as Omit<Row, 'id'>) === 'under_21';
}

/** What the run chat routes answer then. */
export const RUN_CHAT_CLOSED = { error: 'This chat is not available', code: 'chat_closed' } as const;
