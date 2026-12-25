import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { accessFor, DEFAULT_CONFIG, type Access, type ClubUpdatesConfig } from './model';
import { readConfig } from './server';

/**
 * The caller, the switch, and what the one allows the other (lib/club-updates/model accessFor).
 * When the switch could not be read it is off with no writers (nobody is let in on a guess) and `cfgFailed`
 * is true: `cfg` is then not what is stored, so it may be neither shown to the admin nor saved.
 */
export async function clubUpdatesCaller(request: Request): Promise<
  | { denied: Response; db?: never; athleteId?: never; access?: never; cfg?: never; cfgFailed?: never }
  | { denied: null; db: ReturnType<typeof createServerClient>; athleteId: string | null; access: Access; cfg: ClubUpdatesConfig; cfgFailed: boolean }
> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  let cfg: ClubUpdatesConfig = { ...DEFAULT_CONFIG };
  let cfgFailed = false;
  try { cfg = await readConfig(db); } catch (err) { noteSwallowed('club-updates.config', err); cfgFailed = true; }
  const admin = caller.isSuperUser || hasRole(caller, 'admin');
  return { denied: null, db, athleteId: caller.athleteId, access: accessFor(cfg, caller.athleteId, admin), cfg, cfgFailed };
}

export const forbidden = () => NextResponse.json({ error: 'Not allowed' }, { status: 403 });
