import { ageFrom } from '@/lib/email/academy-new-applicant';
import { chosenTrack } from '@/lib/academy/online';
import { GROUP_DISPLAY } from '@/lib/academy/intake-display';
import { cleanIntake } from '@/lib/join/intake';
import { MIN_PEOPLE } from '@/lib/quality-session/team-summary';
import { israelToday } from '@/lib/utils';
import type { Lead } from './leads';

/**
 * 'ניהול מועדון' (design/patrick/madregot-club-management-25-12.html): who registered, how far they got, and the answers they gave.
 * Pure: club-management-server.ts reads, the routes gate.
 *
 * SMALL NUMBERS. A count under MIN_PEOPLE is never in the answer: `n` / `total` is null and the phone says "לא מוצג". So is a number
 * that would give a hidden one away: by subtraction from the total, from the other rows, or from the other periods (hideSmall).
 * An answer nobody gave is a hidden row too. 'מחכים עכשיו' is exempt, as drawn. So is 'עד איפה הגיעו', but only in a period whose
 * total the chart shows. Behind a hidden number there is no list and no count.
 * UNDER 21. Nobody under 21 is counted or named in any part.
 */

export const PERIODS = ['month', 'm3', 'year'] as const;
export type Period = (typeof PERIODS)[number];
export const CUTS = ['source', 'age', 'goal', 'track', 'experience'] as const;
export type Cut = (typeof CUTS)[number];
export const FUNNEL = ['registered', 'approved', 'entered', 'watch'] as const;
export type FunnelStep = (typeof FUNNEL)[number];
export const WAITING = ['new', 'call', 'entry', 'finish'] as const;
export type WaitingStep = (typeof WAITING)[number];

export type PersonTrack = 'runners' | 'teams' | 'online' | 'academy';

/** One person who registered. `academy` = the academy, and nobody knows yet which kind. */
export interface Registrant {
  ref: string;
  name: string;
  athleteId: string | null;
  /** The Israel day of the first form. */
  day: string;
  track: PersonTrack;
  approved: boolean;
  entered: boolean;
  watch: boolean;
  source: string;
  age: string;
  goal: string;
  experience: string;
}

const NONE = 'none';
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

// ── the answers ──────────────────────────────────────────────────────────────

/** The rows of each cut, in the order they stand when their numbers are hidden. */
const ROWS: Record<Exclude<Cut, 'track'>, readonly string[]> = {
  source: ['friends', 'instagram', 'saw_us', 'race', 'facebook', 'other', NONE],
  age: ['21-29', '30-39', '40-49', '50+', NONE],
  goal: ['marathon', 'half', 'short', 'beginner', NONE],
  experience: ['no_race', '10k', 'half', 'marathon', '5k', NONE],
};

const CLUB_SOURCE: Record<string, string> = {
  'club-member': 'friends', 'saw-us': 'saw_us', race: 'race', instagram: 'instagram', facebook: 'facebook', other: 'other',
};
const ACADEMY_SOURCE: Record<string, string> = { חברים: 'friends', אינסטגרם: 'instagram', פייסבוק: 'facebook' };

export function sourceOf(academyIntake: unknown, clubIntake: unknown): string {
  const heard = text(obj(academyIntake).hearAbout);
  if (heard) return ACADEMY_SOURCE[heard] ?? 'other';
  const club = cleanIntake(clubIntake)?.heardFrom;
  return club ? CLUB_SOURCE[club] : NONE;
}

export function ageOf(age: number | null): string {
  if (age == null) return NONE;
  if (age < 30) return '21-29';
  if (age < 40) return '30-39';
  return age < 50 ? '40-49' : '50+';
}

/** By the level they asked for in the academy's form: there is no question about a goal. */
export function goalOf(academyIntake: unknown): string {
  const g = text(obj(academyIntake).group);
  const n = GROUP_DISPLAY[g]?.n ?? Number(/^דבוקה\s*(\d+)/.exec(g)?.[1]);
  if (n >= 4 && n <= 6) return 'marathon';
  return n === 7 ? 'half' : n === 8 ? 'short' : n === 9 ? 'beginner' : NONE;
}

export function experienceOf(clubIntake: unknown): string {
  const i = cleanIntake(clubIntake);
  return i?.bestDistance ?? (i?.noRace ? 'no_race' : NONE);
}

/** What the staff chose, else what the person asked for in the form (`focus`), else not known. */
export function academyKind(staffTrack: unknown, academyIntake: unknown): 'teams' | 'online' | 'academy' {
  const chosen = chosenTrack(staffTrack);
  if (chosen) return chosen === 'online' ? 'online' : 'teams';
  const focus = text(obj(academyIntake).focus);
  if (focus.startsWith('רק')) return 'online';
  return focus.includes('מפגשים') ? 'teams' : 'academy';
}

// ── who ──────────────────────────────────────────────────────────────────────

export interface AthleteExtra { approved: boolean; lastSeenAt: string | null; hasWatch: boolean; birthDate: unknown; track: unknown }
export interface CandidateExtra { intake: unknown; accepted: boolean }
export interface SignupExtra { intake: unknown; status: string }

export interface Extras {
  athletes: Map<string, AthleteExtra>;
  candidates: Map<string, CandidateExtra>;
  signups: Map<string, SignupExtra>;
}

const firstAge = (dates: unknown[], now: Date) => dates.map((d) => ageFrom(d, now)).find((a) => a != null) ?? null;

/** Every birth date we hold of one person, from each door and each account. */
const birthDates = (lead: Lead, x: Extras) => [
  ...lead.candidateIds.map((id) => obj(x.candidates.get(id)?.intake).birthDate),
  ...lead.athleteIds.map((id) => x.athletes.get(id)?.birthDate),
];

/** Under 21 by any birth date we hold. The mark on the account and the U21 form are isYouthInquiry's. */
export const isUnder21 = (lead: Lead, x: Extras, now: Date) =>
  birthDates(lead, x).some((d) => { const a = ageFrom(d, now); return a != null && a < 21; });

export function registrant(lead: Lead, x: Extras, now: Date): Registrant {
  const cards = lead.candidateIds.flatMap((id) => x.candidates.get(id) ?? []);
  const forms = lead.signupIds.flatMap((id) => x.signups.get(id) ?? []);
  const rows = [...new Set(lead.athleteIds)].flatMap((id) => x.athletes.get(id) ?? []);
  const academyIntake = cards.map((c) => c.intake).find((i) => i && typeof i === 'object');
  const clubIntake = forms.map((f) => f.intake).find((i) => i && typeof i === 'object');
  const academy = lead.tracks.includes('academy');
  // A member of the club who asks for the academy has an approved account already: only the academy's own yes counts for them.
  const letIn = forms.some((f) => f.status !== 'rejected' && (f.status === 'approved' || rows.some((r) => r.approved)));
  const approved = letIn || cards.some((c) => c.accepted);
  const entered = approved && rows.some((r) => !!r.lastSeenAt);
  return {
    ref: lead.ref,
    name: lead.name,
    athleteId: rows.some((r) => r.approved) ? lead.athleteId : null,
    day: israelToday(new Date(lead.since)),
    track: academy ? academyKind(rows.map((r) => r.track).find((t) => chosenTrack(t)), academyIntake) : 'runners',
    approved,
    entered,
    watch: entered && rows.some((r) => r.hasWatch),
    source: sourceOf(academyIntake, clubIntake),
    age: ageOf(firstAge(birthDates(lead, x), now)),
    goal: goalOf(academyIntake),
    experience: experienceOf(clubIntake),
  };
}

// ── the periods ──────────────────────────────────────────────────────────────

export function monthBack(ym: string, by: number): string {
  const [y, m] = ym.split('-').map(Number);
  const i = y * 12 + (m - 1) - by;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

const lastMonths = (ym: string, count: number) => Array.from({ length: count }, (_, i) => monthBack(ym, count - 1 - i));

/** The months of each period, the current one included. The year is the calendar year. */
export function periodMonths(today: string): Record<Period, string[]> {
  const cur = today.slice(0, 7);
  return { month: [cur], m3: lastMonths(cur, 3), year: lastMonths(cur, Number(cur.slice(5))) };
}

// ── small numbers ────────────────────────────────────────────────────────────

/** One number somebody could read or work out: it is known only while none of `ids` is hidden. */
export interface Cell { n: number; ids: string[] }

/**
 * Which ids to hide, so that in every table (its total is known) no number under MIN_PEOPLE is left, and what is hidden is at
 * least two cells and MIN_PEOPLE people together. `zeroShows`: a zero may stand (a month nobody registered in).
 */
export function hideSmall(tables: Cell[][], zeroShows = false): Set<string> {
  const hidden = new Set<string>();
  const known = (c: Cell) => !c.ids.some((id) => hidden.has(id));
  const pick = (cells: Cell[]) => [...cells].sort((a, b) => Number(a.n === 0) - Number(b.n === 0) || a.n - b.n)[0];
  for (let again = true; again;) {
    again = false;
    for (const table of tables) {
      const shown = table.filter(known);
      if (!shown.length) continue;
      const gone = table.filter((c) => !known(c));
      const small = shown.find((c) => c.n < MIN_PEOPLE && !(zeroShows && c.n === 0));
      const next = small ?? (gone.length && !covers(gone) ? pick(shown) : null);
      if (!next) continue;
      hidden.add(next.ids[next.ids.length - 1]);
      again = true;
    }
  }
  return hidden;
}

const covers = (gone: Cell[]) => gone.length >= 2 && gone.reduce((s, c) => s + c.n, 0) >= MIN_PEOPLE;

/** Periods that hold one another, the shorter first: their difference can be worked out. */
function nested(months: Record<Period, string[]>): Array<[Period, Period]> {
  const inside = (a: Period, b: Period) => months[a].length < months[b].length && months[a].every((m) => months[b].includes(m));
  return PERIODS.flatMap((a) => PERIODS.filter((b) => inside(a, b)).map((b): [Period, Period] => [a, b]));
}

// ── the parts ────────────────────────────────────────────────────────────────

export interface MonthBar {
  month: string;
  /** null = a small number. */
  total: number | null;
  /** null = only the total is shown. `academy` = both kinds together. */
  parts: { runners: number; teams: number; online: number } | { runners: number; academy: number } | null;
}

export interface Chart {
  /** Up to 12 months, the last one is the current. From the first month anybody registered in. */
  months: MonthBar[];
  totals: Record<Period, number | null>;
}

const isAcademy = (r: Registrant) => r.track !== 'runners';
const monthOf = (r: Registrant) => r.day.slice(0, 7);

function partsOf(people: Registrant[]): MonthBar['parts'] {
  const count = (t: PersonTrack) => people.filter((r) => r.track === t).length;
  const [runners, teams, online] = [count('runners'), count('teams'), count('online')];
  const academy = people.length - runners;
  if (runners < MIN_PEOPLE || academy < MIN_PEOPLE) return null;
  const apart = teams >= MIN_PEOPLE && online >= MIN_PEOPLE && teams + online === academy;
  return apart ? { runners, teams, online } : { runners, academy };
}

export function buildChart(all: Registrant[], today: string): Chart {
  const months = periodMonths(today);
  const by = new Map<string, Registrant[]>();
  for (const r of all) by.set(monthOf(r), [...(by.get(monthOf(r)) ?? []), r]);
  const first = [...by.keys()].sort()[0] ?? months.month[0];
  const size = (m: string) => by.get(m)?.length ?? 0;
  const line = [...new Set([...lastMonths(months.month[0], 12)])].filter((m) => m >= first || m === months.month[0]);
  const table = (ms: string[]): Cell[] => ms.filter((m) => line.includes(m)).map((m) => ({ n: size(m), ids: [m] }));
  const outer = nested(months).filter(([a]) => a !== 'month').map(([a, b]) => table(months[b].filter((m) => !months[a].includes(m))));
  const hidden = hideSmall([...line.map((m) => table([m])), table(months.m3), table(months.year), ...outer], true);
  const total = (p: Period): number | null => {
    const cells = table(months[p]);
    const gone = cells.filter((c) => hidden.has(c.ids[0]));
    return gone.length && !covers(gone) ? null : cells.reduce((s, c) => s + c.n, 0);
  };
  return {
    months: line.map((m) => (hidden.has(m) ? { month: m, total: null, parts: null } : { month: m, total: size(m), parts: partsOf(by.get(m) ?? []) })),
    totals: { month: total('month'), m3: total('m3'), year: total('year') },
  };
}

export interface CutRow { key: string; n: number | null }
export interface CutPart {
  rows: CutRow[];
  /** Months left out, because only their total is shown. */
  without: string[];
  /** Track only: the two kinds of academy are counted together. */
  merged?: true;
}
export type Cuts = Record<Cut, Record<Period, CutPart>>;

/** The months of a period that a cut counts, and the people in them. `source` asks everybody, so it leaves no month out. */
function scope(cut: Cut, period: Period, all: Registrant[], today: string, chart: Chart) {
  const ms = periodMonths(today)[period];
  const without = cut === 'source' ? [] : chart.months.filter((b) => ms.includes(b.month) && !b.parts && b.total !== 0).map((b) => b.month);
  const asks = (r: Registrant) => cut === 'source' || cut === 'track' || (cut === 'experience' ? !isAcademy(r) : isAcademy(r));
  return { without, people: all.filter((r) => ms.includes(monthOf(r)) && !without.includes(monthOf(r)) && asks(r)) };
}

const isMerged = (period: Period, today: string, chart: Chart) =>
  chart.months.some((b) => periodMonths(today)[period].includes(b.month) && !!b.parts && 'academy' in b.parts);

function trackPart(period: Period, all: Registrant[], today: string, chart: Chart): CutPart {
  const { without, people } = scope('track', period, all, today, chart);
  if (!people.length) return { rows: [], without };
  const n = (...t: PersonTrack[]) => people.filter((r) => t.includes(r.track)).length;
  const runners = { key: 'runners', n: n('runners') };
  // Sums of numbers the chart shows by month: there is nothing small in them.
  return isMerged(period, today, chart)
    ? { rows: [runners, { key: 'academy', n: n('teams', 'online', 'academy') }], without, merged: true }
    : { rows: [runners, { key: 'teams', n: n('teams') }, { key: 'online', n: n('online') }], without };
}

function answerParts(cut: Exclude<Cut, 'track'>, all: Registrant[], today: string, chart: Chart): Record<Period, CutPart> {
  const scopes = Object.fromEntries(PERIODS.map((p) => [p, scope(cut, p, all, today, chart)])) as Record<Period, ReturnType<typeof scope>>;
  // "Not known" of the goal stands only where somebody's level was not asked.
  const keys = ROWS[cut].filter((k) => cut !== 'goal' || k !== NONE || all.some((r) => isAcademy(r) && r.goal === NONE));
  const n = (p: Period, key: string) => scopes[p].people.filter((r) => r[cut] === key).length;
  const table = (p: Period): Cell[] => keys.map((k) => ({ n: n(p, k), ids: [`${p}:${k}`] }));
  // The same months counted: nothing is learned from the second one.
  const differ = nested(periodMonths(today)).filter(([a, b]) => scopes[a].people.length !== scopes[b].people.length);
  const between = differ.map(([a, b]): Cell[] => keys.map((k) => ({ n: n(b, k) - n(a, k), ids: [`${a}:${k}`, `${b}:${k}`] })));
  const hidden = hideSmall([...PERIODS.map(table), ...between]);
  return Object.fromEntries(PERIODS.map((p) => {
    // A period whose own total is hidden: its rows would add up to it.
    const closed = chart.totals[p] == null;
    const rows = keys.map((key): CutRow => ({ key, n: closed || hidden.has(`${p}:${key}`) ? null : n(p, key) }));
    const last = (r: CutRow) => Number(r.key === NONE);
    rows.sort((a, b) => last(a) - last(b) || (b.n ?? -1) - (a.n ?? -1));
    return [p, { rows: scopes[p].people.length ? rows : [], without: scopes[p].without }];
  })) as Record<Period, CutPart>;
}

export function buildCuts(all: Registrant[], today: string, chart: Chart): Cuts {
  const track = Object.fromEntries(PERIODS.map((p) => [p, trackPart(p, all, today, chart)])) as Record<Period, CutPart>;
  return {
    source: answerParts('source', all, today, chart), age: answerParts('age', all, today, chart),
    goal: answerParts('goal', all, today, chart), track, experience: answerParts('experience', all, today, chart),
  };
}

const reached = (r: Registrant, s: FunnelStep) => s === 'registered' || r[s];

/**
 * A period whose total the chart hides has no number in any step. Not only the steps equal to the total: a step that shows says
 * the total is above it, and one hidden for being equal says which it is (2 approved of a total under 4 = 3 registered).
 */
export function buildFunnel(all: Registrant[], today: string, chart: Chart): Record<Period, Record<FunnelStep, number | null>> {
  const months = periodMonths(today);
  return Object.fromEntries(PERIODS.map((p) => {
    const people = all.filter((r) => months[p].includes(monthOf(r)));
    const closed = chart.totals[p] == null;
    return [p, Object.fromEntries(FUNNEL.map((s) => [s, closed ? null : people.filter((r) => reached(r, s)).length]))];
  })) as Record<Period, Record<FunnelStep, number | null>>;
}

/** The stages of 'פניות'. Whoever is settled, turned down or archived waits for nothing. */
const WAITS: Record<string, Record<string, WaitingStep>> = {
  club: { pending: 'new', blocked: 'entry', never: 'entry', setup: 'finish' },
  academy: { form: 'new', intro_call: 'call', characterization: 'call', signup: 'entry', test: 'finish', analysis: 'finish', first_plan: 'finish' },
};

export function buildWaiting(leads: Array<Pick<Lead, 'track' | 'stage'>>): Record<WaitingStep, number> {
  const out: Record<WaitingStep, number> = { new: 0, call: 0, entry: 0, finish: 0 };
  for (const l of leads) { const step = WAITS[l.track]?.[l.stage]; if (step) out[step] += 1; }
  return out;
}

// ── the people behind a row ──────────────────────────────────────────────────

export type PeopleAsk = { period: Period; funnel: FunnelStep } | { period: Period; cut: Cut; row: string };

const oneOf = <T extends string>(list: readonly T[], v: string | null): T | null => (list as readonly (string | null)[]).includes(v) ? (v as T) : null;

export function parseAsk(q: URLSearchParams): PeopleAsk | null {
  const period = oneOf(PERIODS, q.get('period'));
  if (!period) return null;
  const funnel = oneOf(FUNNEL, q.get('funnel'));
  if (funnel) return { period, funnel };
  const cut = oneOf(CUTS, q.get('cut'));
  const row = q.get('row');
  if (!cut || !row) return null;
  const rows = cut === 'track' ? ['runners', 'teams', 'online', 'academy'] : ROWS[cut];
  return rows.includes(row) ? { period, cut, row } : null;
}

/** Newest first. A row without a number gives nobody and no count: the length of the list would be the number. */
export function peopleBehind(ask: PeopleAsk, all: Registrant[], today: string) {
  const chart = buildChart(all, today);
  let people: Registrant[];
  let count: number | null;
  if ('funnel' in ask) {
    const ms = periodMonths(today)[ask.period];
    people = all.filter((r) => ms.includes(monthOf(r)) && reached(r, ask.funnel));
    count = buildFunnel(all, today, chart)[ask.period][ask.funnel];
  } else {
    const { cut, row, period } = ask;
    const inRow = (r: Registrant) => (cut !== 'track' ? r[cut] === row : row === 'academy' ? isAcademy(r) : r.track === row);
    people = scope(cut, period, all, today, chart).people.filter(inRow);
    count = buildCuts(all, today, chart)[cut][period].rows.find((r) => r.key === row)?.n ?? null;
  }
  if (count == null) return { count, people: [] };
  return {
    count,
    people: [...people].sort((a, b) => b.day.localeCompare(a.day) || a.name.localeCompare(b.name, 'he'))
      .map((r) => ({ name: r.name, track: r.track, day: r.day, athleteId: r.athleteId })),
  };
}
