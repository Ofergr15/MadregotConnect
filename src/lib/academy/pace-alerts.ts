import { createServerClient } from '@/lib/supabase/server';
import type { FeatureKey } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, ENABLEMENT_AUDIT_TABLE, featureKnown } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';
import { readAcademySettings } from './settings-server';

/**
 * Does this trainee's watch beep when they leave the pace range (Ofer, 25.12)? The one answer every sender asks for.
 *
 * Only when they chose it themselves, `native_pace_alerts_pref` is on for them, and the academy's own setting
 * (`academy_settings.paceAlerts`) does not stop it. That setting is a stop for everybody, never a "yes" for anybody.
 * Never answered, the switch off, or anything here not read = no beep: the pace is in the step's text either way.
 *
 * Nothing here sends a workout. A changed choice is on the watch from the next send.
 */

type Db = ReturnType<typeof createServerClient>;

export const PACE_ALERTS_SWITCH: FeatureKey = 'native_pace_alerts_pref';

/**
 * The trainee's own answer: one athlete row of `feature_enablements` under a name that is not a switch. The switches'
 * route refuses it as unknown (isFeatureKey), so nobody can write somebody else's answer there.
 */
export const PACE_ALERTS_CHOICE = 'own_choice:watch_pace_alerts';

export type PaceAlerts = {
  /** What they chose; null = never asked, which is "off". */
  pref: boolean | null;
  /** The academy's setting lets watches beep at all; null = it was not read, so nobody says that the academy stopped it. */
  allowed: boolean | null;
  /** The two together: what the next send of their own academy week does. */
  on: boolean;
};

/** null = the choice is not offered to this runner. THROWS when the switch or the choice could not be read. */
export async function readPaceAlerts(athleteId: string, db: Db = createServerClient()): Promise<PaceAlerts | null> {
  const offered = await featureKnown(PACE_ALERTS_SWITCH, athleteId, db);
  if (offered === null) throw new Error('pace-alerts-not-read');
  if (!offered) return null;
  const [{ data, error }, allowed] = await Promise.all([
    db.from(ENABLEMENTS_TABLE).select('enabled')
      .eq('feature', PACE_ALERTS_CHOICE).eq('scope_type', 'athlete').eq('scope_id', athleteId).maybeSingle(),
    readAcademySettings().then((s) => s.paceAlerts, () => null),
  ]);
  if (error) throw error;
  const pref = typeof data?.enabled === 'boolean' ? data.enabled : null;
  return { pref, allowed, on: allowed === true && pref === true };
}

/** Whether a send of this trainee's OWN academy week carries pace alerts. A club week never does: its senders say so themselves. */
export async function paceAlertsFor(athlete: { id: string; is_academy?: boolean | null }, db: Db = createServerClient()): Promise<boolean> {
  if (!athlete.is_academy) return false;
  try {
    const own = await readPaceAlerts(athlete.id, db);
    return own ? own.on : false;
  } catch {
    return false;
  }
}

/** Saves the runner's own answer. The caller has already made sure that it is theirs. */
export async function savePaceAlertsChoice(athleteId: string, pref: boolean, previous: boolean | null, db: Db = createServerClient()): Promise<void> {
  const at = new Date().toISOString();
  const { error } = await db.from(ENABLEMENTS_TABLE).upsert(
    { feature: PACE_ALERTS_CHOICE, scope_type: 'athlete', scope_id: athleteId, enabled: pref, set_by: athleteId, set_at: at },
    { onConflict: 'feature,scope_type,scope_id' },
  );
  if (error) throw error;
  if (previous === pref) return;
  // The history is a record beside it: the answer is saved also when this line is not.
  const { error: unlogged } = await db.from(ENABLEMENT_AUDIT_TABLE).insert({
    feature: PACE_ALERTS_CHOICE, scope_type: 'athlete', scope_id: athleteId, enabled: pref, previous, set_by: athleteId, set_at: at,
  });
  if (unlogged) console.error('[pace-alerts] a choice was saved without its history line:', errorCode(unlogged));
}
