/**
 * Item 20 — AI summaries (flag `ai_week_summaries`, default off; migration 418). Pure: no DB, no clock, no model.
 *
 * Four kinds, one table (`ai_summaries`):
 *   personal_week / personal_month  one athlete — read by that athlete or staff
 *   pack_week / pack_month          one pack (groups.id) — read by that pack's members or staff
 *
 * The flow is generate → draft (staff only) → a coach edits the text → publish. Nothing is visible to an
 * athlete before publish, and nothing publishes by itself (the cron is a dry run).
 *
 * NUMBERS NEVER COME FROM THE MODEL. The server computes `stats` from the activities; the model writes words
 * only and points at a number by `statKey`. Any digit in the model's text fails validation and the record
 * falls back to the template (`templateContent`) — so a number on screen is always one the server computed.
 *
 * Weeks are the ACTIVITY week (Monday–Sunday, CLAUDE.md "Week starts"), the week the Sunday 19:00 summary
 * (#395) closes. Months are calendar months.
 */
import { z } from 'zod';
import { addDays } from '@/lib/week-story/model';
import { windowContaining } from '@/lib/week-summary/model';

export const FEATURE_KEY = 'ai_week_summaries' as const;
/** Settings under the main flag, both default off: the story format, and the monthly kinds. */
export const STORY_KEY = 'ai_summaries_story' as const;
export const MONTHLY_KEY = 'ai_summaries_monthly' as const;
export const TABLE = 'ai_summaries';
export const MODEL_ID = 'claude-haiku-4-5';

export type SummaryKind = 'personal_week' | 'pack_week' | 'personal_month' | 'pack_month';
export const KINDS: readonly SummaryKind[] = ['personal_week', 'pack_week', 'personal_month', 'pack_month'];
export const isKind = (v: unknown): v is SummaryKind => typeof v === 'string' && (KINDS as readonly string[]).includes(v);
export const isPackKind = (k: SummaryKind) => k === 'pack_week' || k === 'pack_month';
export const isMonthKind = (k: SummaryKind) => k === 'personal_month' || k === 'pack_month';

/** A staff "force" may regenerate a period at most this many times in all (the cost cap). */
export const MAX_GENERATIONS = 5;

// ── Periods ──────────────────────────────────────────────────────────────────

export interface Period { start: string; end: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const weekdayOf = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();

function monthEnd(start: string): string {
  const [y, m] = start.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${start.slice(0, 8)}${String(last).padStart(2, '0')}`;
}

/** The period a client names: a week starts on a Monday, a month on the 1st. Null = invalid. */
export function periodFrom(kind: SummaryKind, start: string): Period | null {
  if (!DATE.test(start) || Number.isNaN(Date.parse(`${start}T12:00:00Z`))) return null;
  if (isMonthKind(kind)) return start.endsWith('-01') ? { start, end: monthEnd(start) } : null;
  if (weekdayOf(start) !== 1) return null;
  return { start, end: addDays(start, 6) };
}

/** Default period on `today` (Israel): the week containing it (closing Sunday night), or the last closed month. */
export function defaultPeriod(kind: SummaryKind, today: string): Period {
  if (isMonthKind(kind)) {
    const [y, m] = today.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 2, 1));
    const start = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
    return { start, end: monthEnd(start) };
  }
  const w = windowContaining('monSun', today);
  return { start: w.weekStart, end: w.weekEnd };
}

/** The period just before (last week / last month), for the "vs. before" numbers. */
export function previousPeriod(kind: SummaryKind, p: Period): Period {
  if (!isMonthKind(kind)) return { start: addDays(p.start, -7), end: addDays(p.end, -7) };
  const [y, m] = p.start.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  const start = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
  return { start, end: monthEnd(start) };
}

/**
 * Cron dry run (#395's slot): Sunday 19:00–19:59 Israel → the week closing tonight; the 1st of a month,
 * same hour → the month that just closed. Anything else → nothing due.
 */
export function cronDue(israel: { weekday: number; hour: number; day: string }): Array<{ kind: SummaryKind; period: Period }> {
  if (israel.hour !== 19) return [];
  const out: Array<{ kind: SummaryKind; period: Period }> = [];
  if (israel.weekday === 0) {
    const p = defaultPeriod('personal_week', israel.day);
    out.push({ kind: 'personal_week', period: p }, { kind: 'pack_week', period: p });
  }
  if (israel.day.endsWith('-01')) {
    const p = defaultPeriod('personal_month', israel.day);
    out.push({ kind: 'personal_month', period: p }, { kind: 'pack_month', period: p });
  }
  return out;
}

// ── Stats: the real numbers ──────────────────────────────────────────────────

export const STAT_KEYS = [
  'km', 'runs', 'activeDays', 'longestKm', 'runMinutes', 'avgPaceSec', 'prevKm', 'kmDelta',
  'members', 'runners', 'avgKmPerRunner', 'sessions', 'avgAttendance',
] as const;
export type StatKey = typeof STAT_KEYS[number];
export type Stats = Partial<Record<StatKey, number | null>>;

/** Hebrew label (gender-neutral) + unit for each number. The client prints `display`, never recomputes. */
export const STAT_META: Record<StatKey, { label: string; unit: string | null }> = {
  km: { label: 'קילומטרים', unit: 'ק״מ' },
  runs: { label: 'ריצות', unit: null },
  activeDays: { label: 'ימי ריצה', unit: null },
  longestKm: { label: 'הריצה הארוכה', unit: 'ק״מ' },
  runMinutes: { label: 'זמן ריצה', unit: 'דק׳' },
  avgPaceSec: { label: 'קצב ממוצע', unit: 'לק״מ' },
  prevKm: { label: 'בתקופה הקודמת', unit: 'ק״מ' },
  kmDelta: { label: 'שינוי מהתקופה הקודמת', unit: 'ק״מ' },
  members: { label: 'חברי הדבוקה', unit: null },
  runners: { label: 'יצאו לרוץ', unit: null },
  avgKmPerRunner: { label: 'ממוצע לכל מי שרץ', unit: 'ק״מ' },
  sessions: { label: 'מפגשים', unit: null },
  avgAttendance: { label: 'נוכחות ממוצעת במפגש', unit: null },
};

const r1 = (n: number) => Math.round(n * 10) / 10;

export function displayStat(key: StatKey, v: number): string {
  if (key === 'avgPaceSec') return `${Math.floor(v / 60)}:${String(Math.round(v) % 60).padStart(2, '0')}`;
  if (key === 'kmDelta') return `${v > 0 ? '+' : ''}${r1(v)}`;
  return String(r1(v));
}

export interface StatRun { athleteId: string; day: string; meters: number; seconds: number }

/** One athlete's period. `runs` = qualifying runs in the period, `prev` = the period before. Null = no run. */
export function personalStats(runs: StatRun[], prev: StatRun[]): Stats | null {
  if (!runs.length) return null;
  const meters = runs.reduce((s, r) => s + r.meters, 0);
  const seconds = runs.reduce((s, r) => s + (r.seconds > 0 ? r.seconds : 0), 0);
  const prevKm = r1(prev.reduce((s, r) => s + r.meters, 0) / 1000);
  const km = r1(meters / 1000);
  return {
    km,
    runs: runs.length,
    activeDays: new Set(runs.map((r) => r.day)).size,
    longestKm: r1(Math.max(...runs.map((r) => r.meters)) / 1000),
    runMinutes: seconds > 0 ? Math.round(seconds / 60) : null,
    avgPaceSec: seconds > 0 && meters > 0 ? Math.round(seconds / (meters / 1000)) : null,
    prevKm: prevKm > 0 ? prevKm : null,
    kmDelta: prevKm > 0 ? r1(km - prevKm) : null,
  };
}

/**
 * A pack's period, ADULT members only (the caller already dropped youth). Aggregates only — no member is
 * named or singled out. `attendance` comes from `pack_week_summaries` (migration 218), dates in the period.
 */
export function packStats(
  memberIds: string[],
  runs: StatRun[],
  prev: StatRun[],
  attendance: Array<{ date: string; present: number }>,
): Stats | null {
  const members = new Set(memberIds);
  const mine = runs.filter((r) => members.has(r.athleteId));
  if (!mine.length) return null;
  const meters = mine.reduce((s, r) => s + r.meters, 0);
  const runners = new Set(mine.map((r) => r.athleteId)).size;
  const prevKm = r1(prev.filter((r) => members.has(r.athleteId)).reduce((s, r) => s + r.meters, 0) / 1000);
  const km = r1(meters / 1000);
  const att = attendance.filter((a) => a.present > 0);
  return {
    km,
    runs: mine.length,
    members: members.size,
    runners,
    avgKmPerRunner: r1(km / runners),
    longestKm: r1(Math.max(...mine.map((r) => r.meters)) / 1000),
    prevKm: prevKm > 0 ? prevKm : null,
    kmDelta: prevKm > 0 ? r1(km - prevKm) : null,
    sessions: att.length ? att.length : null,
    avgAttendance: att.length ? r1(att.reduce((s, a) => s + a.present, 0) / att.length) : null,
  };
}

export const presentKeys = (s: Stats): StatKey[] => STAT_KEYS.filter((k) => s[k] != null);

// ── Content: the words ───────────────────────────────────────────────────────

const line = (max: number) => z.string().trim().min(1).max(max);
const statRef = z.enum(STAT_KEYS).nullable();

/** The stored text (AI original and coach edit share it). Strict: lengths and counts are capped. */
export const ContentSchema = z.object({
  headline: line(80),
  tone: line(160),
  highlights: z.array(z.object({ text: line(160), statKey: statRef })).min(1).max(4),
  slides: z.array(z.object({ title: line(60), body: line(240), statKey: statRef })).min(2).max(6),
  blocks: z.array(z.object({ title: line(60), body: line(400), statKey: statRef })).min(1).max(6),
});
export type SummaryContent = z.infer<typeof ContentSchema>;

/** The shape handed to the model's structured output (no length limits there; ContentSchema checks after). */
export const AiOutputSchema = z.object({
  headline: z.string(),
  tone: z.string(),
  highlights: z.array(z.object({ text: z.string(), statKey: statRef })),
  slides: z.array(z.object({ title: z.string(), body: z.string(), statKey: statRef })),
  blocks: z.array(z.object({ title: z.string(), body: z.string(), statKey: statRef })),
});

const DIGIT = /[0-9٠-٩۰-۹]/;
/** "רץ/ה", "את/ה": the club writes gender-neutral Hebrew, never slash forms. */
const SLASH_GENDER = /[֐-׿]\s*\/\s*[֐-׿]/;

function texts(c: SummaryContent): string[] {
  return [c.headline, c.tone, ...c.highlights.map((h) => h.text), ...c.slides.flatMap((s) => [s.title, s.body]), ...c.blocks.flatMap((b) => [b.title, b.body])];
}
function refs(c: SummaryContent): (StatKey | null)[] {
  return [...c.highlights.map((h) => h.statKey), ...c.slides.map((s) => s.statKey), ...c.blocks.map((b) => b.statKey)];
}

/**
 * The model's answer, accepted only if: it fits ContentSchema, it has NO digit anywhere (numbers come from
 * stats), every statKey names a number we have, and no slash-gendered Hebrew. Else `{ ok: false }` → template.
 */
export function validateAiContent(raw: unknown, stats: Stats): { ok: true; value: SummaryContent } | { ok: false; reason: string } {
  const p = ContentSchema.safeParse(raw);
  if (!p.success) return { ok: false, reason: 'schema' };
  const c = p.data;
  if (texts(c).some((t) => DIGIT.test(t))) return { ok: false, reason: 'digits' };
  if (texts(c).some((t) => SLASH_GENDER.test(t))) return { ok: false, reason: 'gendered' };
  const have = new Set(presentKeys(stats));
  if (refs(c).some((k) => k != null && !have.has(k))) return { ok: false, reason: 'unknown_stat' };
  return { ok: true, value: c };
}

/** A coach's edit: the same strict shape and statKeys we have. A person may type digits. */
export function validateEdit(raw: unknown, stats: Stats): { ok: true; value: SummaryContent } | { ok: false; error: string } {
  const p = ContentSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues[0] ? `${p.error.issues[0].path.join('.')}: ${p.error.issues[0].message}` : 'invalid content' };
  const have = new Set(presentKeys(stats));
  if (refs(p.data).some((k) => k != null && !have.has(k))) return { ok: false, error: 'statKey names a number this summary does not have' };
  return { ok: true, value: p.data };
}

/** The non-AI text: used when the model fails, is off, or the subject is youth (no youth data to AI). */
export function templateContent(kind: SummaryKind, stats: Stats): SummaryContent {
  const pack = isPackKind(kind);
  const month = isMonthKind(kind);
  const span = month ? 'החודש' : 'השבוע';
  const headline = pack ? `${span} של הדבוקה` : `${span} שלך בריצה`;
  const d = stats.kmDelta;
  const tone = d != null && d > 0 ? 'יותר קילומטרים מהתקופה הקודמת. כל הכבוד על ההתמדה.'
    : d != null && d < 0 ? 'תקופה רגועה יותר מהקודמת. גם מנוחה היא חלק מהאימון.'
      : 'עוד תקופה של ריצה. ממשיכים יחד.';
  const keys = (pack ? ['km', 'runners', 'runs', 'avgKmPerRunner', 'sessions', 'kmDelta'] : ['km', 'runs', 'longestKm', 'avgPaceSec', 'kmDelta'])
    .filter((k) => stats[k as StatKey] != null) as StatKey[];
  const highlights = keys.slice(0, 3).map((k) => ({ text: STAT_META[k].label, statKey: k }));
  const slides = [
    { title: headline, body: tone, statKey: null },
    ...keys.slice(0, 4).map((k) => ({ title: STAT_META[k].label, body: STAT_META[k].label, statKey: k })),
  ];
  if (slides.length < 2) slides.push({ title: 'נתראה בריצה הבאה', body: 'ממשיכים לרוץ.', statKey: null });
  const blocks = keys.length ? keys.map((k) => ({ title: STAT_META[k].label, body: STAT_META[k].label, statKey: k })) : [{ title: headline, body: tone, statKey: null }];
  return ContentSchema.parse({ headline, tone, highlights: highlights.length ? highlights : [{ text: tone, statKey: null }], slides, blocks });
}

// ── The two views a client gets from one record ─────────────────────────────

export interface StatView { key: StatKey; label: string; unit: string | null; value: number; display: string }

function statView(stats: Stats, key: StatKey | null): StatView | null {
  if (!key) return null;
  const v = stats[key];
  if (v == null) return null;
  return { key, label: STAT_META[key].label, unit: STAT_META[key].unit, value: v, display: displayStat(key, v) };
}

export function views(content: SummaryContent, stats: Stats, story = true) {
  return {
    story: !story ? null : {
      slides: content.slides.map((s, i) => ({ index: i, title: s.title, body: s.body, stat: statView(stats, s.statKey) })),
    },
    regular: {
      headline: content.headline,
      tone: content.tone,
      highlights: content.highlights.map((h) => ({ text: h.text, stat: statView(stats, h.statKey) })),
      blocks: content.blocks.map((b) => ({ title: b.title, body: b.body, stat: statView(stats, b.statKey) })),
      stats: presentKeys(stats).map((k) => statView(stats, k) as StatView),
    },
  };
}

// ── Who may read ─────────────────────────────────────────────────────────────

export interface SummaryRow {
  id: string;
  kind: SummaryKind;
  athlete_id: string | null;
  pack_id: string | null;
  period_start: string;
  period_end: string;
  stats: Stats;
  ai_content: SummaryContent;
  edited_content: SummaryContent | null;
  source: 'ai' | 'template';
  fallback_reason: string | null;
  model: string | null;
  status: 'draft' | 'published';
  generation_count: number;
  generated_by: string | null;
  generated_at: string;
  edited_by: string | null;
  edited_at: string | null;
  published_by: string | null;
  published_at: string | null;
}

export interface Reader {
  athleteId: string | null;
  /** Staff role or super user. */
  staff: boolean;
  /** The caller's pack (athletes.group_id). */
  groupId: string | null;
  /** A youth caller never reads a pack summary (U21 closed world). */
  youth: boolean;
}

/** Drafts: staff only. Published personal: that athlete. Published pack: that pack's (adult) members. */
export function mayRead(row: Pick<SummaryRow, 'kind' | 'status' | 'athlete_id' | 'pack_id'>, r: Reader): boolean {
  if (r.staff) return true;
  if (row.status !== 'published') return false;
  if (isPackKind(row.kind)) return !r.youth && !!r.groupId && r.groupId === row.pack_id;
  return !!r.athleteId && r.athleteId === row.athlete_id;
}

/** The record as a client sees it. Staff also get the AI original, the edit trail and the cost counters. */
export function rowOut(row: SummaryRow, staff: boolean, story = true) {
  const content = row.edited_content ?? row.ai_content;
  const base = {
    id: row.id,
    kind: row.kind,
    athleteId: row.athlete_id,
    packId: row.pack_id,
    period: { start: row.period_start, end: row.period_end },
    status: row.status,
    publishedAt: row.published_at,
    edited: row.edited_content != null,
    content,
    ...views(content, row.stats, story),
  };
  if (!staff) return base;
  return {
    ...base,
    staff: {
      source: row.source,
      fallbackReason: row.fallback_reason,
      model: row.model,
      aiContent: row.ai_content,
      editedContent: row.edited_content,
      generatedBy: row.generated_by,
      generatedAt: row.generated_at,
      generationCount: row.generation_count,
      editedBy: row.edited_by,
      editedAt: row.edited_at,
      publishedBy: row.published_by,
    },
  };
}

/**
 * The cost guard: one generation per subject per period. An existing row is returned as is; only a staff
 * `force` regenerates, only while it is a draft, and never past MAX_GENERATIONS.
 */
export function generationDecision(existing: Pick<SummaryRow, 'status' | 'generation_count'> | null, force: boolean):
  'create' | 'reuse' | 'regenerate' | 'published' | 'cap' {
  if (!existing) return 'create';
  if (!force) return 'reuse';
  if (existing.status === 'published') return 'published';
  if (existing.generation_count >= MAX_GENERATIONS) return 'cap';
  return 'regenerate';
}
