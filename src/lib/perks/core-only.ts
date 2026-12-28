import { NextResponse } from 'next/server';

/**
 * A perk meant for core runners only, on a database that cannot say so (club_perks.tier, migration 070): refused, and nothing
 * is saved. Saved without it, the perk would be everybody's. The app and the website say it by the code.
 */
export const coreOnlyNotYet = () => NextResponse.json(
  { error: 'A perk for core runners only is not available yet (migration 070). Nothing was saved.', code: 'migration_pending' },
  { status: 503 },
);
