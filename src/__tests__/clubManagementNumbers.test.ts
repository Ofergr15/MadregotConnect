import { describe, expect, it } from 'vitest';
import {
  academyKind, ageOf, buildChart, buildCuts, buildFunnel, buildWaiting, experienceOf, goalOf, hideSmall, parseAsk, peopleBehind,
  periodMonths, sourceOf, CUTS, PERIODS, type Cell, type Registrant,
} from '@/lib/admin/club-management';

/** 'ניהול מועדון': the numbers, and that no number under 4 is in the answer or can be worked out from it. */

const TODAY = '2026-12-24';
let seq = 0;
const one = (day: string, over: Partial<Registrant> = {}): Registrant => ({
  ref: `r${seq++}`, name: `Person ${seq}`, athleteId: null, day, track: 'runners', approved: false, entered: false, watch: false,
  source: 'friends', age: 'none', goal: 'none', experience: 'none', ...over,
});
const many = (n: number, day: string, over: Partial<Registrant> = {}) => Array.from({ length: n }, () => one(day, over));
const month = (ym: string, runners: number, teams: number, online: number) => [
  ...many(runners, `${ym}-10`), ...many(teams, `${ym}-10`, { track: 'teams' }), ...many(online, `${ym}-10`, { track: 'online' }),
];
const bar = (all: Registrant[], ym: string) => buildChart(all, TODAY).months.find((m) => m.month === ym);

describe('the periods', () => {
  it('the month, three months and the calendar year, over a new year too', () => {
    expect(periodMonths(TODAY)).toEqual({ month: ['2026-12'], m3: ['2026-10', '2026-11', '2026-12'], year: Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`) });
    expect(periodMonths('2027-01-05')).toEqual({ month: ['2027-01'], m3: ['2026-11', '2026-12', '2027-01'], year: ['2027-01'] });
  });
});

describe('the chart', () => {
  it('as drawn: three parts, the academy together when one of its kinds is small, only the total when that is small too', () => {
    const all = [...month('2026-12', 14, 6, 4), ...month('2026-11', 7, 3, 1), ...month('2026-10', 5, 1, 0)];
    expect(bar(all, '2026-12')).toEqual({ month: '2026-12', total: 24, parts: { runners: 14, teams: 6, online: 4 } });
    expect(bar(all, '2026-11')).toEqual({ month: '2026-11', total: 11, parts: { runners: 7, academy: 4 } });
    expect(bar(all, '2026-10')).toEqual({ month: '2026-10', total: 6, parts: null });
    expect(buildChart(all, TODAY).totals).toEqual({ month: 24, m3: 41, year: 41 });
  });

  it('an academy kind nobody knows is counted in the academy and never guessed', () => {
    const all = [...month('2026-12', 5, 4, 4), one('2026-12-01', { track: 'academy' })];
    expect(bar(all, '2026-12')?.parts).toEqual({ runners: 5, academy: 9 });
  });

  it('starts at the first month anybody registered in; a month with nobody is a zero', () => {
    const c = buildChart(month('2026-10', 9, 0, 0), TODAY);
    expect(c.months.map((m) => [m.month, m.total])).toEqual([['2026-10', 9], ['2026-11', 0], ['2026-12', 0]]);
    expect(buildChart([], TODAY)).toEqual({ months: [{ month: '2026-12', total: 0, parts: null }], totals: { month: 0, m3: 0, year: 0 } });
  });

  it('a small month is hidden, and with it the next one, or the total would give it away', () => {
    const c = buildChart([...month('2026-12', 2, 0, 0), ...month('2026-11', 9, 0, 0), ...month('2026-10', 6, 0, 0)], TODAY);
    expect(c.months.map((m) => m.total)).toEqual([null, 9, null]);
    expect(c.totals).toEqual({ month: null, m3: 17, year: 17 });
  });
});

describe('the cuts', () => {
  const src = (n: number, source: string, day = '2026-12-05') => many(n, day, { source });

  it('a small answer has no number, an answer nobody gave stays as a row, and "did not answer" is last', () => {
    const all = [...src(9, 'friends'), ...src(6, 'instagram'), ...src(2, 'saw_us'), ...src(2, 'other'), ...src(5, 'none')];
    const { rows } = buildCuts(all, TODAY, buildChart(all, TODAY)).source.month;
    expect(rows.map((r) => [r.key, r.n])).toEqual([['friends', 9], ['instagram', 6], ['saw_us', null], ['race', null], ['facebook', null], ['other', null], ['none', 5]]);
  });

  it('one small answer alone takes the next small one with it', () => {
    const all = [...many(9, '2026-12-05', { track: 'online', goal: 'marathon' }), ...many(6, '2026-12-05', { track: 'online', goal: 'half' }), ...many(5, '2026-12-05', { track: 'online', goal: 'short' }), ...many(1, '2026-12-05', { track: 'online', goal: 'beginner' }), ...many(4, '2026-12-05')];
    expect(buildCuts(all, TODAY, buildChart(all, TODAY)).goal.month.rows.map((r) => [r.key, r.n])).toEqual([['marathon', 9], ['half', 6], ['short', null], ['beginner', null]]);
  });

  it('a number that differs by less than 4 from a shorter period is hidden', () => {
    const all = [...src(8, 'friends'), ...src(8, 'instagram'), ...src(8, 'race'), ...src(2, 'saw_us'), ...src(2, 'other'), ...src(2, 'friends', '2026-11-05'), ...src(9, 'instagram', '2026-11-05'), ...src(9, 'race', '2026-11-05')];
    const c = buildCuts(all, TODAY, buildChart(all, TODAY)).source;
    expect(c.month.rows.find((r) => r.key === 'friends')?.n).toBe(8);
    expect(c.m3.rows.find((r) => r.key === 'friends')?.n).toBeNull();
  });

  it('a month that shows only its total is left out of the cuts of one track, and is named; the source counts it', () => {
    const all = [...month('2026-12', 14, 6, 4), ...src(2, 'saw_us'), ...src(2, 'other'), ...month('2026-11', 5, 1, 0), ...src(2, 'saw_us', '2026-11-05'), ...src(2, 'other', '2026-11-05')];
    const c = buildCuts(all, TODAY, buildChart(all, TODAY));
    expect(c.track.m3).toEqual({ rows: [{ key: 'runners', n: 18 }, { key: 'teams', n: 6 }, { key: 'online', n: 4 }], without: ['2026-11'] });
    expect(c.experience.m3.without).toEqual(['2026-11']);
    expect(c.source.m3.without).toEqual([]);
    expect(peopleBehind({ period: 'm3', cut: 'source', row: 'friends' }, all, TODAY).people).toHaveLength(30);
    expect(peopleBehind({ period: 'm3', cut: 'track', row: 'runners' }, all, TODAY).people).toHaveLength(18);
  });

  it('one month with the academy together makes the whole track cut so', () => {
    const all = [...month('2026-12', 14, 6, 4), ...month('2026-11', 7, 3, 1)];
    const { track } = buildCuts(all, TODAY, buildChart(all, TODAY));
    expect(track.month.merged).toBeUndefined();
    expect(track.m3).toEqual({ rows: [{ key: 'runners', n: 21 }, { key: 'academy', n: 14 }], without: [], merged: true });
  });

  it('nobody in the period: no rows', () => {
    const c = buildCuts([], TODAY, buildChart([], TODAY));
    for (const cut of CUTS) for (const p of PERIODS) expect(c[cut][p].rows).toEqual([]);
  });

  it('over many made-up clubs, no number under 4 is shown and none can be worked out', () => {
    let x = 7;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const sources = ['friends', 'instagram', 'saw_us', 'race', 'facebook', 'other', 'none'];
    for (let round = 0; round < 150; round++) {
      const all = Array.from({ length: rnd(120) }, () => one(`2026-${String(7 + rnd(6)).padStart(2, '0')}-10`, { source: sources[Math.min(rnd(7), rnd(7))], track: (['runners', 'runners', 'teams', 'online'] as const)[rnd(4)] }));
      const chart = buildChart(all, TODAY);
      for (const m of chart.months) {
        expect(m.total === null || m.total === 0 || m.total >= 4).toBe(true);
        for (const n of Object.values(m.parts ?? {})) expect(n).toBeGreaterThanOrEqual(4);
      }
      const months = periodMonths(TODAY);
      for (const p of PERIODS) {
        const gone = chart.months.filter((m) => months[p].includes(m.month) && m.total === null);
        const real = all.filter((r) => gone.some((g) => g.month === r.day.slice(0, 7))).length;
        if (gone.length && chart.totals[p] !== null) { expect(gone.length).toBeGreaterThan(1); expect(real).toBeGreaterThanOrEqual(4); }
      }
      const cut = buildCuts(all, TODAY, chart).source;
      const real = (p: 'month' | 'm3' | 'year', k: string) => all.filter((r) => months[p].includes(r.day.slice(0, 7)) && r.source === k).length;
      const shown = (p: 'month' | 'm3' | 'year', k: string) => cut[p].rows.find((r) => r.key === k)?.n ?? null;
      for (const p of PERIODS) {
        const hidden = sources.filter((k) => shown(p, k) === null);
        for (const k of sources) { const n = shown(p, k); if (n !== null) { expect(n).toBeGreaterThanOrEqual(4); expect(n).toBe(real(p, k)); } }
        if (hidden.length && hidden.length < sources.length) {
          expect(hidden.length).toBeGreaterThan(1);
          expect(hidden.reduce((s, k) => s + real(p, k), 0)).toBeGreaterThanOrEqual(4);
        }
      }
      for (const [a, b] of [['month', 'm3'], ['month', 'year'], ['m3', 'year']] as const) {
        const both = sources.filter((k) => shown(a, k) !== null && shown(b, k) !== null);
        if (real(a, 'x') === real(b, 'x') && all.filter((r) => months[b].includes(r.day.slice(0, 7))).length === all.filter((r) => months[a].includes(r.day.slice(0, 7))).length) continue;
        for (const k of both) expect(real(b, k) - real(a, k)).toBeGreaterThanOrEqual(4);
      }
    }
  });
});

describe('hideSmall', () => {
  const cells = (o: Record<string, number>): Cell[] => Object.entries(o).map(([k, n]) => ({ n, ids: [k] }));
  it('goes on until what is hidden is two rows and 4 people', () => {
    expect([...hideSmall([cells({ a: 9, b: 6, c: 1, d: 1 })])].sort()).toEqual(['b', 'c', 'd']);
    expect([...hideSmall([cells({ a: 9, b: 6 })])]).toEqual([]);
    expect([...hideSmall([cells({ a: 9, b: 0 })], true)]).toEqual([]);
    expect([...hideSmall([cells({ a: 9, b: 0 })])].sort()).toEqual(['a', 'b']);
  });
});

describe('the answers', () => {
  it('where from, from both forms; the academy\'s first', () => {
    expect(sourceOf({ hearAbout: 'חברים' }, { heardFrom: 'race' })).toBe('friends');
    expect([sourceOf(null, { heardFrom: 'saw-us' }), sourceOf({ hearAbout: 'רדיו' }, null), sourceOf({}, null)]).toEqual(['saw_us', 'other', 'none']);
  });
  it('age groups, the goal by the level asked for, and what they ran before', () => {
    expect([21, 29, 30, 49, 50, null].map(ageOf)).toEqual(['21-29', '21-29', '30-39', '40-49', '50+', 'none']);
    expect(['דבוקה 4 מרתון חזק עם רצון לסאב 3', 'דבוקה 7 הכנה לחצי מרתון', 'דבוקה 8', 'דבוקה 9 אימון למתחילים מ-0', 'משהו'].map((group) => goalOf({ group }))).toEqual(['marathon', 'half', 'short', 'beginner', 'none']);
    expect([experienceOf({ noRace: true }), experienceOf({ bestDistance: 'half', bestSeconds: 6000 }), experienceOf(null)]).toEqual(['no_race', 'half', 'none']);
  });
  it('which academy: what staff chose, else what was asked for, else not known', () => {
    const online = { focus: 'רק תכנית אימון און ליין ומעקב' }, teams = { focus: 'שילוב של תכנית און ליין עם מפגשים פיזיים' };
    expect([academyKind(null, online), academyKind(null, teams), academyKind('frontal', online), academyKind(null, {})]).toEqual(['online', 'teams', 'teams', 'academy']);
  });
});

describe('how far, who waits, and who they are', () => {
  it('small numbers stay in both while the period\'s total shows', () => {
    const all = [...many(4, '2026-12-04'), one('2026-12-02', { approved: true, entered: true, watch: true }), one('2026-12-03', { approved: true })];
    expect(buildFunnel(all, TODAY, buildChart(all, TODAY)).month).toEqual({ registered: 6, approved: 2, entered: 1, watch: 1 });
    const at = (track: 'club' | 'academy', stage: string) => ({ track, stage });
    expect(buildWaiting([at('club', 'pending'), at('academy', 'form'), at('academy', 'characterization'), at('club', 'never'), at('academy', 'test'), at('club', 'ready'), at('academy', 'archived')])).toEqual({ new: 2, call: 1, entry: 1, finish: 1 });
  });

  const NOTHING = { registered: null, approved: null, entered: null, watch: null };
  const far = (all: Registrant[]) => buildFunnel(all, TODAY, buildChart(all, TODAY));
  const yes = { approved: true, entered: true, watch: true };

  it('a total under 4 is hidden in how far they got too, with every step that would say it', () => {
    const all = [...many(2, '2026-12-05', yes), one('2026-12-06'), ...many(9, '2026-11-05', yes), ...many(6, '2026-10-05')];
    const chart = buildChart(all, TODAY);
    expect(chart.totals.month).toBeNull();
    expect(far(all).month).toEqual(NOTHING);
    const equal = [...many(3, '2026-12-05', yes), ...many(9, '2026-11-05'), ...many(6, '2026-10-05')];
    expect(far(equal).month).toEqual(NOTHING);
  });

  it('a total hidden to stop a subtraction is hidden there too, and a total that shows stays', () => {
    const all = [...many(8, '2026-12-05', yes), one('2026-11-05', yes)];
    const { totals } = buildChart(all, TODAY);
    for (const p of PERIODS) {
      if (totals[p] == null) expect([p, far(all)[p]]).toEqual([p, NOTHING]);
      else expect([p, far(all)[p].registered]).toEqual([p, totals[p]]);
    }
    expect(totals.month).toBeNull(); // 8 people, hidden so that November's one cannot be worked out
    expect(far(many(5, '2026-12-05', yes)).month).toEqual({ registered: 5, approved: 5, entered: 5, watch: 5 });
    expect(far([]).month).toEqual({ registered: 0, approved: 0, entered: 0, watch: 0 });
  });

  it('no list and no count behind any step or row of a period whose total is hidden', () => {
    const all = [...many(3, '2026-12-05', yes), ...many(9, '2026-11-05'), ...many(6, '2026-10-05')];
    for (const q of ['funnel=registered', 'funnel=approved', 'funnel=entered', 'funnel=watch', 'cut=source&row=friends', 'cut=track&row=runners']) {
      expect([q, peopleBehind(parseAsk(new URLSearchParams(`period=month&${q}`))!, all, TODAY)]).toEqual([q, { count: null, people: [] }]);
    }
  });

  it('a row without a number has no list and no count', () => {
    const all = [...many(9, '2026-12-05'), ...many(6, '2026-12-05', { source: 'instagram' }), one('2026-12-09', { source: 'saw_us', name: 'A' }), one('2026-12-20', { source: 'saw_us', name: 'B' }), ...many(2, '2026-12-05', { source: 'other' })];
    const ask = (q: string) => parseAsk(new URLSearchParams(q))!;
    const saw = peopleBehind(ask('period=month&cut=source&row=saw_us'), all, TODAY);
    expect(saw).toEqual({ count: null, people: [] });
    const seen = peopleBehind(ask('period=month&cut=source&row=instagram'), all, TODAY);
    expect([seen.count, seen.people.length]).toEqual([6, 6]);
    expect(peopleBehind(ask('period=month&funnel=registered'), all, TODAY).count).toBe(19);
  });

  it('only a real row can be asked for', () => {
    for (const q of ['', 'period=week&funnel=watch', 'period=month', 'period=month&cut=age', 'period=month&cut=age&row=20', 'period=month&cut=city&row=x']) expect(parseAsk(new URLSearchParams(q))).toBeNull();
  });
});
