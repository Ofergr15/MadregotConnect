import { describe, expect, it, vi } from 'vitest';
import { loadBoardMarks, rowMarks, talkCounts, type BoardMarks } from '@/lib/academy/board-server';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';

let threadDown = false;
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => ({ queryChannels: async () => { if (threadDown) throw new Error('stream down'); return []; } }) }));

/**
 * The week board's footer marks (screen 2), the pure halves: how many messages are about
 * each day of the week, and which marks a row shows — only the true ones (no 💬 0).
 */

const WEEK = '2026-10-11';
const END = '2026-10-17';

describe('talkCounts', () => {
  it('counts the messages tagged with each day of this week, never the review cards or blanks', () => {
    const counts = talkCounts([
      { text: 'איך היה?', workout_date: '2026-10-13' },
      { text: 'טוב', workout_date: '2026-10-13' },
      { text: '', workout_date: '2026-10-13' },
      { text: 'review', workout_date: '2026-10-13', academy_feedback: { note: 'x' } as never },
      { text: 'last week', workout_date: '2026-10-08' },
      { text: 'untagged' },
      { text: 'Saturday', workout_date: END },
    ], WEEK, END, 'shahar');
    expect(Object.fromEntries(counts)).toEqual({ '2026-10-13': 2, [END]: 1 });
  });

  it('the coach\'s untagged reply to a tagged message counts for that workout; not after an untagged one or two days on', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 9, 13, 9) + h * 3_600_000).toISOString();
    const counts = talkCounts([
      { text: 'רואה! שיא', created_at: at(1), user: { id: 'sahar' } },
      { text: 'האחרונה הרגישה קלה', created_at: at(0), user: { id: 'shahar' }, workout_date: '2026-10-13' },
      { text: 'משהו אחר', created_at: at(2), user: { id: 'shahar' } },
      { text: 'ענית לזה?', created_at: at(3), user: { id: 'sahar' } },
      { text: 'שאלה על חמישי', created_at: at(4), user: { id: 'shahar' }, workout_date: '2026-10-15' },
      { text: 'לאט מדי', created_at: at(60), user: { id: 'sahar' } },
    ], WEEK, END, 'shahar');
    expect(Object.fromEntries(counts)).toEqual({ '2026-10-13': 2, '2026-10-15': 1 });
  });
});

describe('rowMarks', () => {
  const marks: BoardMarks = {
    byActivity: new Map([['run1', { feel: 3, pr: '1k', comment: 'קצר בגלל החום' }], ['run2', {}]]),
    commentsByDate: new Map([['2026-10-13', 2]]),
    threadRead: true,
  };

  it('feel, comments and a record, when true', () => {
    expect(rowMarks(marks, '2026-10-13', 'run1')).toEqual({ feel: 3, comments: 2, pr: '1k' });
  });

  it('nothing is a mark at zero; a planned day with no run shows only its comments', () => {
    expect(rowMarks(marks, '2026-10-14', 'run2')).toEqual({});
    expect(rowMarks(marks, '2026-10-13', null)).toEqual({ comments: 2 });
  });
});

describe('which marks were not read', () => {
  const read = async (fails: Parameters<typeof failingReads>[1]) => {
    const db = createMemoryDb({ schema: {
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'strava_activity_id', 'start_time', 'activity_type', 'distance', 'duration', 'laps'],
      academy_workout_feedback: ['athlete_id', 'workout_date'],
      workout_feedback: ['athlete_id', 'garmin_activity_id', 'feel', 'comment', 'pain'],
    } });
    db.tables.athlete_activities.push({ id: 'run1', athlete_id: 't1', garmin_activity_id: 7, strava_activity_id: null, start_time: '2026-10-13T06:00:00', activity_type: 'running', distance: 5000, duration: 1500, laps: null });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unread, otherUnread, otherUnreadParts } = await loadBoardMarks(failingReads(db.client as never, fails), { athleteId: 't1', weekStart: WEEK, weekEnd: END, activityIds: ['run1'] });
    vi.mocked(console.error).mockRestore();
    return { unread, otherUnread, otherUnreadParts };
  };

  it('the record history alone is not "reports did not load"; the runs themselves are both', async () => {
    expect(await read(() => false)).toEqual({});
    expect(await read((table, calls) => table === 'athlete_activities' && filtersBy(calls, 'gte', 'distance'))).toEqual({ otherUnread: true, otherUnreadParts: ['records'] });
    expect(await read((table) => table === 'academy_workout_feedback')).toEqual({ otherUnread: true, otherUnreadParts: ['reviews'] });
    expect(await read((table) => table === 'athlete_activities')).toEqual({ unread: true, otherUnread: true, otherUnreadParts: ['records'] });
  });

  it('the thread alone: the comments counted are not all of them', async () => {
    threadDown = true;
    expect(await read(() => false)).toEqual({ otherUnread: true, otherUnreadParts: ['reviews'] });
    threadDown = false;
  });
});
