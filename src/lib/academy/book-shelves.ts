/** Item 159: the academy's shelves as one person sees them, for the comparison before a save (lib/workouts/book-duplicates.ts). */
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { createServerClient } from '@/lib/supabase/server';
import type { BookSeen } from '@/lib/workouts/book-duplicates';

/** As in GET /api/academy/library: the academy's shelf and `owner`'s own. Another coach's shelf is not read, so nothing of it can be named. */
export async function shelvesSeenBy(supabase: ReturnType<typeof createServerClient>, owner: string | null): Promise<BookSeen> {
  const shelf = (column: 'scope' | 'owner_id', value: string) => fetchAllRows<{ id: string; name: string | null; steps: unknown }>((from, to) => supabase
    .from('academy_workout_library').select('id, name, steps').eq(column, value).is('archived_at', null).order('id').range(from, to));
  const [canon, own] = await Promise.all([shelf('scope', 'academy'), owner ? shelf('owner_id', owner) : []]);
  return { entries: [...own, ...canon].map(r => ({ id: String(r.id), name: String(r.name || ''), group: null, steps: r.steps })), complete: true };
}
