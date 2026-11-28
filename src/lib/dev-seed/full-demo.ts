/**
 * Task 234 — `npm run seed:demo`: everything the seed modules can build, as one ordered write
 * list. club.ts + extras.ts are written by scripts/seed-dev.mts as before; this adds the
 * marathon in progress (race-live.ts), the plans/RSVPs/poll/shoes (demo.ts) and the round-9
 * screens' states (screenshots.ts: chat mutes, a stale live runner), in an order where every
 * parent row is written before its children.
 */
import { seedId, type SeedClub } from '@/lib/dev-seed/club';
import { buildRaceLiveScenario, RACE_LIVE_SEED_CONFLICT, RACE_LIVE_SEED_TABLES } from '@/lib/dev-seed/race-live';
import { buildSeedDemo, SEED_DEMO_CONFLICT, SEED_DEMO_TABLES } from '@/lib/dev-seed/demo';
import { buildSeedScreenshots, SEED_SCREENSHOT_CONFLICT, SEED_SCREENSHOT_TABLES, withStaleRunner } from '@/lib/dev-seed/screenshots';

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
  const anchorIso = `${opts.anchor}T09:10:00.000Z`;
  const live = buildRaceLiveScenario({
    eventId: DEMO_LIVE_EVENT_ID,
    anchorIso,
    runnerIds: runners.slice(0, 12),
    mapViewerIds: [...staff, ...runners.slice(12, 16)],
  });
  // Task 264: one on-course runner's phone went quiet 6 min ago — the "not updated" row.
  live.race_positions = withStaleRunner(live.race_positions, anchorIso).positions;
  const rest = buildSeedDemo(club, opts);
  const shots = buildSeedScreenshots(club, opts);
  return [
    ...RACE_LIVE_SEED_TABLES.map((table) => ({ table, rows: live[table], onConflict: RACE_LIVE_SEED_CONFLICT[table] })),
    ...SEED_DEMO_TABLES.map((table) => ({ table, rows: rest[table], onConflict: SEED_DEMO_CONFLICT[table] })),
    ...SEED_SCREENSHOT_TABLES.map((table) => ({ table, rows: shots[table], onConflict: SEED_SCREENSHOT_CONFLICT[table] })),
  ];
}
