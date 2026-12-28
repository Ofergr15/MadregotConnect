import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every place that asks "is the club's week theirs" (S37) goes by the first week of the rule (lib/plans/club-week-from.ts):
 * one that does not takes scores away from old weeks, and in the matcher deletes their matches for good. The rule lives in
 * club-week.ts; this test reads the source, so that a reader added later, or brought in by a merge, is seen here.
 * When it fails: go by `clubWeekRuleOn` or a function of club-week.ts, test a week before the rule, then add the file.
 */
const ROOT = join(process.cwd(), 'src');
const files = (readdirSync(ROOT, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/'))
  .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__/'));
const code = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8').split('\n')
  .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l) && !/^\s*import /.test(l)).join('\n')]));
const having = (re: RegExp) => [...code].filter(([, c]) => re.test(c)).map(([f]) => f).sort();

const RULE = 'lib/plans/club-week.ts';

describe('S37 is read only through its first week', () => {
  it('the undated rule is called in one place', () => {
    expect(having(/\bnoClubWeek\((?!athleteId, weekStart\)$)/m).filter((f) => f !== 'lib/groups/pack-history.ts')).toEqual([RULE]);
  });

  it('its readers are the known ones', () => {
    expect(having(/\b(noClubWeekFor|loadNoClubWeek|withoutClubWeeksNotTheirs|matchIsTheirs)\(/)).toEqual([
      'app/api/academy/segments/route.ts',
      'app/api/academy/week-board/route.ts',
      'app/api/athletes/[id]/attendance-weeks/route.ts',
      'lib/academy/load-server.ts',
      'lib/academy/missed-streak-server.ts',
      'lib/academy/morning-reminder-server.ts',
      'lib/academy/report.ts',
      'lib/academy/today-server.ts',
      'lib/coach/graded-weeks-server.ts',
      'lib/coach/roster-server.ts',
      'lib/feed/plan-verdicts.ts',
      'lib/feedback/prompts-server.ts',
      'lib/plan-execution/resolve.ts',
      'lib/plans/club-week.ts',
      'lib/plans/match-athlete-activities.ts',
      'lib/plans/matched-workout.ts',
      'lib/plans/week-target-history.ts',
      'lib/post-workout.ts',
      'lib/week-story/server.ts',
    ]);
  });

  it('only the three that keep no score ask about every week', () => {
    expect(having(/everyWeek: true/)).toEqual([
      'lib/academy/missed-streak-server.ts', // counts runs missed in a row when it is read: saves no score, deletes no match
      'lib/academy/morning-reminder-server.ts',
      'lib/academy/today-server.ts',
    ]);
  });

  it('"a youth has no club week" goes by the week too, but where this week\'s plan is chosen', () => {
    const undated = [...code].flatMap(([f, c]) => c.split('\n').filter((l) => /\b(youth|isYouth) !== false/.test(l) && !l.includes('clubWeekRuleOn(')).map(() => f)).sort();
    expect(undated).toEqual([
      'app/api/feed/highlight/route.ts', // the card of today's workout
      'lib/plans/scope-server.ts',       // their OWN rows count
      'lib/watch/own-plan.ts',           // what goes to the watch
    ]);
  });
});
