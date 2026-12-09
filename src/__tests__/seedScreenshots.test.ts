import { describe, expect, it } from 'vitest';
import { buildSeedClub } from '@/lib/dev-seed/club';
import { buildDemoSeed, DEMO_LIVE_EVENT_ID } from '@/lib/dev-seed/full-demo';
import {
  buildSeedScreenshots, currentWeekCoverage, photoPath, SEED_STALE_AGE_MIN, STALE_AFTER_MIN, withStaleRunner,
} from '@/lib/dev-seed/screenshots';

/** Task 264 — the round-9 screens' states in the demo seed. */

const anchor = '2026-11-28';
const club = buildSeedClub({ anchor });

describe('buildSeedScreenshots', () => {
  const shots = buildSeedScreenshots(club, { anchor });
  const runnerIds = new Set(club.athletes.filter((a) => a.group_id).map((a) => a.id));
  const groupOf = new Map(club.athletes.map((a) => [a.id, a.group_id]));

  it('one muted member per pack, each muting their OWN pack', () => {
    expect(shots.group_chat_mutes).toHaveLength(3);
    for (const m of shots.group_chat_mutes) {
      expect(runnerIds.has(m.athlete_id)).toBe(true);
      expect(groupOf.get(m.athlete_id)).toBe(m.group_id);
    }
  });

  it('two photo messages per pack, posted by a member, in #285’s attachment shape', () => {
    expect(shots.chatPhotos).toHaveLength(6);
    for (const p of shots.chatPhotos) {
      expect(groupOf.get(p.userId)).toBe(p.groupId);
      expect(p.channelId).toBe(`academy-pack-${p.groupId}`);
      expect(p.attachment.type).toBe('group_photo');
      expect(p.attachment.paths).toEqual({
        thumb: photoPath(p.groupId, p.photoId, 'thumb'), medium: photoPath(p.groupId, p.photoId, 'medium'), full: photoPath(p.groupId, p.photoId, 'full'),
      });
      expect(p.attachment.paths.full).toMatch(new RegExp(`^${p.groupId}/[0-9a-f-]{36}@full\\.webp$`));
      // Paths only — never a URL in a message.
      expect(JSON.stringify(p.attachment)).not.toMatch(/https?:/);
    }
    expect(new Set(shots.chatPhotos.map((p) => p.messageId)).size).toBe(6);
  });

  it('is deterministic', () => {
    expect(buildSeedScreenshots(club, { anchor })).toEqual(shots);
  });
});

describe('race day — the stale runner', () => {
  it(`one position is ${SEED_STALE_AGE_MIN} min old, past the ${STALE_AFTER_MIN}-min line; the rest stay fresh`, () => {
    const anchorIso = `${anchor}T09:10:00.000Z`;
    const demo = buildDemoSeed(club, { anchor });
    const positions = demo.find((w) => w.table === 'race_positions')!.rows;
    const ages = positions.map((p) => (Date.parse(anchorIso) - Date.parse(String(p.at))) / 60_000);
    expect(ages.filter((m) => m > STALE_AFTER_MIN)).toEqual([SEED_STALE_AGE_MIN]);
    expect(ages.filter((m) => m <= STALE_AFTER_MIN).length).toBeGreaterThan(3);
    expect(positions.every((p) => p.event_id === DEMO_LIVE_EVENT_ID)).toBe(true);
  });

  it('does not touch its input and copes with nothing to age', () => {
    const input = [{ athlete_id: 'a', at: 'x' }, { athlete_id: 'b', at: 'x' }, { athlete_id: 'c', at: 'x' }];
    const { positions, staleAthleteId } = withStaleRunner(input, '2026-11-28T09:10:00Z');
    expect(staleAthleteId).toBe('c');
    expect(input[2].at).toBe('x');
    expect(positions[2].at).toBe('2026-11-28T09:04:00.000Z');
    expect(withStaleRunner([], '2026-11-28T09:10:00Z').staleAthleteId).toBeNull();
  });
});

describe('demo write list', () => {
  it('writes group_chat_mutes after the athletes/groups (club.ts goes first in the script) and keeps every earlier table', () => {
    const tables = buildDemoSeed(club, { anchor }).map((w) => w.table);
    expect(tables.at(-1)).toBe('group_chat_mutes');
    expect(tables).toEqual(expect.arrayContaining(['events', 'race_positions', 'weekly_plans', 'shoes']));
  });
});

describe('weekly summary — every runner has runs in the week the screens open on', () => {
  it('Monday activity week of the anchor, all 25 runners', () => {
    const c = currentWeekCoverage(club, anchor);
    expect(c.week).toBe('2026-11-23');
    expect(c.withRuns).toBe(c.runners);
    expect(c.runners).toBe(25);
  });
});
