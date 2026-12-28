import { coachIdsForWrite } from '@/lib/academy/trainee-coaches';
import { staffIds } from '@/lib/moderation/people';
import { TWO_PERSON_TYPES } from '@/lib/moderation/reporter';
import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
type Narrow = (ids: string[]) => Promise<string[]>;
type Send = (who: { narrow?: Narrow; extraRecipientIds?: string[] }) => Promise<unknown>;
export interface ToldOf { type: string; authorId: string | null; reporterId: string | null }

/** Nobody can say yet who wrote it. */
export const nobodyKnown = (r: Pick<ToldOf, 'type' | 'authorId'>) => TWO_PERSON_TYPES.includes(r.type) && !r.authorId;

/**
 * Sends the alert of one content report to the staff who will find it in their list (lib/moderation/reporter): never to its author, also when
 * only the reporter's phone names them. With nobody else on the routed list it goes to the other staff. On two people's words with nobody
 * known: only admins, and not one who coaches whoever reported, as it may be about them.
 * False = there was somebody to tell, and not one of them may hear: the caller has to tell in another way.
 */
export async function tellStaff(db: Db, r: ToldOf, send: Send): Promise<boolean> {
  const author = r.authorId?.toLowerCase() ?? null;
  const notAuthor = (ids: string[]) => ids.filter((x) => x.toLowerCase() !== author);
  let may: Narrow = async (ids) => notAuthor(ids);
  let others = () => staffIds(db, false);
  if (nobodyKnown(r)) {
    const admins = await staffIds(db, true).catch((err) => { console.error('content report: the admins were not read:', errorCode(err)); return [] as string[]; });
    const coaches = r.type === 'academy_message' && r.reporterId ? await coachIdsForWrite(db, r.reporterId).catch(() => null) : [];
    if (!coaches) console.error('content report: the coaches of the conversation were not read');
    const off = new Set((coaches ?? []).map((x) => x.toLowerCase()));
    const in_ = new Set(coaches ? admins.filter((x) => !off.has(x)) : []);
    may = async (ids) => ids.filter((x) => in_.has(x.toLowerCase()));
    others = async () => [...in_];
  }
  let nobody = false;
  await send({ narrow: async (ids) => { const kept = await may(ids); nobody = ids.length > 0 && !kept.length; return kept; } });
  if (!nobody) return true;
  const rest = notAuthor(await others().catch((err) => { console.error('content report: the other staff were not read:', errorCode(err)); return [] as string[]; }))
    .filter((x) => x !== r.reporterId?.toLowerCase());
  if (!rest.length) return false;
  const them = new Set(rest);
  await send({ extraRecipientIds: rest, narrow: async (ids) => ids.filter((x) => them.has(x.toLowerCase())) });
  return true;
}
