import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { GROUP_HEX, GROUP_INK_HEX, GROUP_ON_HEX, getGroupColors, resolveGroup } from '@/lib/utils';
import { contrastRatio, parseHex } from '@/lib/color/contrast';

// Ticket 164 (28.12): pack 2 is the app's yellow. GROUP_HEX in lib/utils.ts is the one source.

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (e === '__tests__' || e === 'node_modules') continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|css)$/.test(e)) out.push(relative(ROOT, p));
  }
  return out;
}
const files = [...walk(join(ROOT, 'src')), 'tailwind.config.ts'];

/** Where the old blue still stands, and what it says there: none of it is a pack. */
const OTHER_MEANINGS: Record<string, number> = {
  'src/app/(app)/dashboard/page.tsx': 1,             // an easy workout, when its type has no colour
  'src/app/(app)/dashboard/team-volume/page.tsx': 1, // the current week's bar
  'src/components/VolumeHistory.tsx': 1,             // a comment
  'src/components/academy/TraineeHeader.tsx': 1,     // the ring of every academy trainee
  'src/components/activity/charts.tsx': 1,           // cadence
  'src/components/birthday/year-story.css': 1,       // the year story
  'src/lib/plan-execution/verdict.ts': 2,            // "too long"
  'src/lib/plans/workout-parsing.ts': 1,             // an easy workout
  'tailwind.config.ts': 1,                           // band-2, the app's sky blue
};

/** What draws a pack in colours of its own or by classes. */
const PACK_FILES = [
  'src/lib/utils.ts', 'src/lib/pack-stories/render.ts', 'src/components/attendance/model.ts', 'src/components/club-numbers/ClubNumbers.tsx',
  'src/components/coach-space/Insights.tsx', 'src/components/day-session/WatchSend.tsx', 'src/components/feed/FeedScopeButton.tsx',
  'src/components/feed/PackStrip.tsx', 'src/components/feed/SessionRsvp.tsx', 'src/components/Header.tsx', 'src/components/LeaderboardsScreen.tsx',
  'src/components/publish/groups.ts', 'src/components/records/Champions.tsx', 'src/components/run-together/parts.tsx',
  'src/components/run-together/MeetupsMap.tsx', 'src/app/(app)/dashboard/packs/[n]/page.tsx', 'src/app/(app)/dashboard/pack-stories/pack-stories.css',
  'src/app/(app)/dashboard/pack-stories/page.tsx', 'src/app/(app)/dashboard/quality-session/page.tsx',
];

const over = (fg: string, alpha: number, bg: string) => {
  const [f, b] = [parseHex(fg)!, parseHex(bg)!];
  return `#${f.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
};

describe('pack 2 is yellow, from one place', () => {
  it('is the app\'s yellow, with its ink and what is written on it', () => {
    expect(GROUP_HEX[1]).toBe('#EAB308');
    expect(resolveGroup('דבוקה 2')).toMatchObject({ hex: GROUP_HEX[1], inkHex: GROUP_INK_HEX[1], onHex: GROUP_ON_HEX[1] });
    expect(JSON.stringify(getGroupColors('medium'))).not.toContain('band-2');
  });

  it('the tailwind twins are the same colours', () => {
    expect(read('tailwind.config.ts')).toContain(`pack: { 2: '${GROUP_HEX[1]}', '2-ink': '${GROUP_INK_HEX[1]}' }`);
  });

  it('no blue of pack 2 is left outside the source', () => {
    const left: Record<string, number> = {};
    for (const f of files) {
      const n = (read(f).match(/#159aff/gi) ?? []).length;
      if (n) left[f] = n;
    }
    expect(left).toEqual(OTHER_MEANINGS);
    for (const f of PACK_FILES) expect(read(f), f).not.toMatch(/band-2|#5BC0EB|#0B5285|#0B5FA8|#E3F2FF/i);
    // A list of the packs' classes in order, wherever it is written.
    expect(files.filter((f) => /['"](?:bg|text|border)-band-2[^'"]*['"],\s*['"](?:bg|text|border)-band-3/.test(read(f)))).toEqual([]);
  });

  it('letters can be read: the ink on white and on its own tint, dark letters on the fill', () => {
    for (const bg of ['#FFFFFF', over(GROUP_HEX[1], 0.2, '#FFFFFF'), over(GROUP_HEX[1], 0.2, '#F2F4F7')]) {
      expect(contrastRatio(GROUP_INK_HEX[1], bg)!).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(GROUP_ON_HEX[1], GROUP_HEX[1])!).toBeGreaterThanOrEqual(4.5);
  });

  it('packs 1 and 3 are as they were', () => {
    expect([GROUP_HEX[0], GROUP_HEX[2]]).toEqual(['#16a34a', '#FF5315']);
    expect([GROUP_INK_HEX[0], GROUP_INK_HEX[2]]).toEqual([GROUP_HEX[0], GROUP_HEX[2]]);
    expect([GROUP_ON_HEX[0], GROUP_ON_HEX[2]]).toEqual(['#ffffff', '#ffffff']);
  });
});
