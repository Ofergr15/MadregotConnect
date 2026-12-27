import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { todayRunCards } from '@/lib/home/today';

// R22 G8, ticket 153: the "היום" view showed only the last run of the day.
describe('every run of the day (ticket 153)', () => {
  const am = { id: 'am', start_time: '2026-12-21T06:05:00' };
  const pm = { id: 'pm', start_time: '2026-12-21T18:30:00' };
  const third = { id: 'late', start_time: '2026-12-21T21:00:00' };

  it('a double: both runs, in the order run, each against its own session', () => {
    expect(todayRunCards([pm, am], ['morning', 'evening'])).toEqual([
      { run: am, session: 'morning' },
      { run: pm, session: 'evening' },
    ]);
  });

  it('more runs than sessions: the extra run is held against the last session', () => {
    expect(todayRunCards([am, pm, third], ['easy']).map((c) => [c.run.id, c.session])).toEqual([
      ['am', 'easy'], ['pm', 'easy'], ['late', 'easy'],
    ]);
  });

  it('no plan today: every run still shows, with no session', () => {
    expect(todayRunCards([am, pm], [])).toEqual([{ run: am, session: null }, { run: pm, session: null }]);
    expect(todayRunCards([], ['easy'])).toEqual([]);
  });

  it('the today view renders one result card per run, not the last run only', () => {
    const s = readFileSync(path.join(__dirname, '..', 'components/home/TodayHome.tsx'), 'utf8');
    expect(s).not.toMatch(/todayRuns\[todayRuns\.length - 1\]/);
    expect(s).toMatch(/runCards\.map\(\(\{ run, session \}\) => \(\s*<RunResult key=\{run\.id\}/);
  });
});
