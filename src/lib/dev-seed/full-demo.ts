/**
 * Task 234 — `npm run seed:demo`: everything the seed modules can build, as one ordered write
 * list. club.ts + extras.ts are written by scripts/seed-dev.mts as before; this adds the
 * marathon in progress (race-live.ts) and the plans/RSVPs/poll/shoes (demo.ts), in an order
 * where every parent row is written before its children.
 */
import { seedId, type SeedClub } from '@/lib/dev-seed/club';
import { buildRaceLiveScenario, RACE_LIVE_SEED_CONFLICT, RACE_LIVE_SEED_TABLES } from '@/lib/dev-seed/race-live';
import { buildSeedDemo, SEED_DEMO_CONFLICT, SEED_DEMO_TABLES } from '@/lib/dev-seed/demo';

export interface DemoWrite {
  table: string;
  rows: Array<Record<string, unknown>>;
  onConflict: string;
}

/** The live marathon's id, so docs and screenshots can link straight to it. */
export const DEMO_LIVE_EVENT_ID = seedId('event:race:live');

export function buildDemoSeed(club: SeedClub, opts: { anchor: string }): DemoWrite[] {
  const runners = club.athletes.filter((a) => a.group_id).map((a) => String(a.id));
  const staff = club.athletes.filter((a) => !a.group_id).map((a) => String(a.id));
  // 09:10 UTC on the anchor day: the gun went 2 h 10 min earlier, a morning start.
  const live = buildRaceLiveScenario({
    eventId: DEMO_LIVE_EVENT_ID,
    anchorIso: `${opts.anchor}T09:10:00.000Z`,
    runnerIds: runners.slice(0, 12),
    mapViewerIds: [...staff, ...runners.slice(12, 16)],
  });
  const rest = buildSeedDemo(club, opts);
  return [
    ...RACE_LIVE_SEED_TABLES.map((table) => ({ table, rows: live[table], onConflict: RACE_LIVE_SEED_CONFLICT[table] })),
    ...SEED_DEMO_TABLES.map((table) => ({ table, rows: rest[table], onConflict: SEED_DEMO_CONFLICT[table] })),
  ];
}
