import { createServerClient } from '@/lib/supabase/server';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { byParts } from '@/lib/supabase/by-parts';

/** The one notification that is about shoes: "the shoes reached their limit". */
export const SHOE_ALERT_KIND = 'shoe_limit';

/** What a push waits for this at most, both reads together. */
const READ_MS = 2_000;

type Person = { id: string; group_id: string | null; role?: string | null; is_academy?: boolean | null };

/**
 * Of these people, those the shoes are hidden for (`native_shoes_hidden`, on by default): the site leaves old shoe alerts
 * out of the list and its count, so the number on the icon does too. App 46.25 still lists them; a later version leaves them out.
 * By the same rule as features/me.
 * One read for everybody, and one more (100 people at a time) only when somebody holds a row by role. Not read, or not in time = nobody: the count
 * stays as it was. The limit is here and not only on the client, which tries a read that timed out three more times (15 seconds).
 */
export async function shoesHiddenFor(people: ReadonlyArray<Person>): Promise<Set<string>> {
  if (people.length === 0) return new Set();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Set<string>>((done) => { timer = setTimeout(() => done(new Set()), READ_MS); });
  try {
    return await Promise.race([readHidden(people), late]);
  } catch {
    return new Set();
  } finally {
    clearTimeout(timer);
  }
}

async function readHidden(people: ReadonlyArray<Person>): Promise<Set<string>> {
  const none = new Set<string>();
  const db = createServerClient({ timeoutMs: READ_MS });
  const { rows, failed } = await readEnablementRows(['native_shoes_hidden'], db);
  if (failed || !rows) return none;
  const extra = new Map<string, string[]>();
  if (rows.some((r) => r.scope_type === 'role')) {
    // Not read = not hidden, for the people of that part.
    const unread = new Set<string>();
    const roles = await byParts(people.map((p) => p.id), async (part) => {
      const { data, error } = await db.from('athletes').select('id, extra_roles').in('id', part);
      if (error || !data) { for (const id of part) unread.add(id); return []; }
      return data as Array<{ id: string; extra_roles: string[] | null }>;
    });
    for (const a of roles) extra.set(a.id, a.extra_roles ?? []);
    people = people.filter((p) => !unread.has(p.id));
  }
  return new Set(people.filter((p) => resolveFeature('native_shoes_hidden', rows, {
    id: p.id, groupId: p.group_id, role: p.role, extraRoles: extra.get(p.id), isAcademy: !!p.is_academy,
  }).enabled).map((p) => p.id));
}
