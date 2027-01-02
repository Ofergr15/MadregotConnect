import type { createServerClient } from '@/lib/supabase/server';
import { readIn } from '@/lib/cron/tick-batch';
import { errorCode } from '@/lib/errors/swallowed';
import { deviceFromUa } from '@/lib/onboarding/events';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

/** Which phone somebody has. `unknown`: only a computer was seen, or nothing was. */
export type PhoneKind = 'iphone' | 'android' | 'unknown';

const kindOf = (device: string | null): PhoneKind | null =>
  device === 'iphone' || device === 'ipad' ? 'iphone' : device === 'android' ? 'android' : null;

/**
 * The phone of each of these members: the iPhone app itself when it is signed in, else the newest phone that was seen in
 * the browser (its notifications, or a step of the sign-up). Null when it could not be read, which is not "unknown".
 */
export async function phoneKinds(
  db: ReturnType<typeof createServerClient>, athleteIds: string[], hasIphoneApp: (id: string) => boolean,
): Promise<Map<string, PhoneKind> | null> {
  const ids = [...new Set(athleteIds)];
  const out = new Map<string, PhoneKind>(ids.map((id) => [id, hasIphoneApp(id) ? 'iphone' : 'unknown']));
  const ask = ids.filter((id) => !hasIphoneApp(id));
  if (!ask.length) return out;
  try {
    const [subs, events] = await Promise.all([
      readIn<{ athlete_id: string; created_at: string; user_agent: string | null }>('phone kinds, browsers', ask, (chunk, from, to) =>
        db.from('push_subscriptions').select('athlete_id, created_at, user_agent').in('athlete_id', chunk).order('created_at').order('id').range(from, to), { orThrow: true }),
      readIn<{ athlete_id: string; created_at: string; device: string | null }>('phone kinds, steps', ask, (chunk, from, to) =>
        db.from('onboarding_events').select('athlete_id, created_at, device').in('athlete_id', chunk).in('device', ['iphone', 'ipad', 'android'])
          .order('created_at').order('id').range(from, to), { orThrow: true })
        // The steps are not recorded in this database: the browsers alone answer.
        .catch((e: unknown) => { if (isSchemaMissing(e as never)) return []; throw e; }),
    ]);
    const newest = new Map<string, number>();
    for (const r of [...subs.map((s) => ({ ...s, device: deviceFromUa(s.user_agent) })), ...events]) {
      const kind = kindOf(r.device);
      const at = Date.parse(r.created_at) || 0;
      if (!kind || at < (newest.get(r.athlete_id) ?? -1)) continue;
      newest.set(r.athlete_id, at);
      out.set(r.athlete_id, kind);
    }
    return out;
  } catch (e) {
    console.error('[onboarding] phone kinds read failed:', errorCode(e));
    return null;
  }
}
