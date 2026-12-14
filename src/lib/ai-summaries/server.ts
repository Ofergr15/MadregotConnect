/**
 * Item 20 — AI summaries: reads, generation, edit, publish (model.ts has the rules). THE ONLY MODULE THAT
 * TOUCHES `ai_summaries` (migration 418): the routes under /api/ai-summaries, /api/admin/ai-summaries and
 * /api/cron/ai-summaries import it, nothing else does (pinned by aiSummaries.test.ts).
 *
 * Reused: the activity-week window (lib/week-summary/model.ts, #516), qualifying-run filter
 * (lib/prs/pr-buckets.ts), the youth closed world (lib/youth/world.ts), the pack attendance already
 * written into `pack_week_summaries` (migration 218; only its aggregate `attendance` — never its chat
 * `items`, which can name a member's pain), and the shared Claude client setup (ai.ts).
 */
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { enablementRowsFor, featureResolutions } from '@/lib/features/server';
import { resolveClubScope, resolveFeature } from '@/lib/features/flags';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { filterQualifyingRuns } from '@/lib/prs/pr-buckets';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { youthAthleteIds } from '@/lib/youth/world';
import { addDays } from '@/lib/week-story/model';
import { planWeekStartOf } from '@/lib/utils';
import { completeWithClaude, type AiComplete } from './ai';
import {
  FEATURE_KEY, MONTHLY_KEY, STORY_KEY, MODEL_ID, TABLE, isMonthKind, generationDecision, isPackKind, mayRead, packStats, personalStats, previousPeriod,
  rowOut, templateContent, validateAiContent, validateEdit, cronDue,
  type Period, type Reader, type Stats, type StatRun, type SummaryKind, type SummaryRow,
} from './model';

type Db = SupabaseClient;

export const err = (status: number, code: string, error?: string) => NextResponse.json({ error: error ?? code, code }, { status });
export const unavailable = () => err(503, 'unavailable', 'AI summaries are not available yet (migration 418)');

const COLS = 'id, kind, athlete_id, pack_id, period_start, period_end, stats, ai_content, edited_content, source, fallback_reason, model, status, generation_count, generated_by, generated_at, edited_by, edited_at, published_by, published_at';

/** The two settings under the main flag (both default off): the story view, and the monthly kinds. */
export interface SummarySettings { story: boolean; monthly: boolean }

export type Gate = { denied: Response } | { denied: null; caller: VerifiedCaller; db: Db; reader: Reader; settings: SummarySettings };

const isStaff = (c: VerifiedCaller) => c.isStaff || c.isSuperUser;

/**
 * Verified caller + flag `ai_week_summaries` (per caller; club scope for a staff account with no athlete row).
 * `staff`: staff or super user only (runners 403). `write`: also refused while viewing as someone (403 view_as).
 */
export async function summariesGate(request: Request, opts: { staff?: boolean; write?: boolean } = {}): Promise<Gate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (opts.staff && !isStaff(caller)) return { denied: err(403, 'staff_required', 'Staff access required') };
  const db = createServerClient();
  const keys = [FEATURE_KEY, STORY_KEY, MONTHLY_KEY] as const;
  let flags: Record<string, boolean>;
  if (caller.athleteId) {
    const res = await featureResolutions(keys, caller.athleteId, db);
    flags = Object.fromEntries(keys.map((k) => [k, !!res[k]?.enabled]));
  } else {
    const rows = isStaff(caller) ? ((await enablementRowsFor(keys, db)) ?? []) : [];
    flags = Object.fromEntries(keys.map((k) => [k, isStaff(caller) && resolveClubScope(k, rows)]));
  }
  if (!flags[FEATURE_KEY]) return { denied: err(404, 'feature_off', 'not found') };
  const settings: SummarySettings = { story: flags[STORY_KEY], monthly: flags[MONTHLY_KEY] };
  if (opts.write && caller.viewingAsBy) return { denied: err(403, 'view_as', 'Read-only while viewing as someone else') };
  let youth = false;
  if (!isStaff(caller) && caller.athleteId) {
    const y = await youthAthleteIds(db);
    youth = y.failed || y.ids.has(caller.athleteId); // a failed read fails closed: no pack reads
  }
  return { denied: null, caller, db, settings, reader: { athleteId: caller.athleteId, staff: isStaff(caller), groupId: caller.groupId ?? null, youth } };
}

export const monthlyOff = () => err(404, 'feature_off', 'Monthly summaries are off (ai_summaries_monthly)');

function kindAllowed(kind: SummaryKind, s: SummarySettings): boolean {
  return s.monthly || !isMonthKind(kind);
}

// ── Stats ────────────────────────────────────────────────────────────────────

interface ActRow { id: string; athlete_id: string; activity_type: string | null; start_time: string; distance: number; duration: number }

async function runsBetween(db: Db, athleteIds: string[], from: string, to: string): Promise<StatRun[]> {
  if (!athleteIds.length) return [];
  const rows = await fetchAllRows<ActRow>((a, b) => db.from('athlete_activities')
    .select('id, athlete_id, activity_type, start_time, distance, duration')
    .in('athlete_id', athleteIds)
    .gte('start_time', `${from}T00:00:00`)
    .lt('start_time', `${addDays(to, 1)}T00:00:00`)
    .order('start_time').order('id').range(a, b));
  return filterQualifyingRuns(rows).map((r) => ({
    athleteId: r.athlete_id, day: r.start_time.slice(0, 10), meters: Number(r.distance) || 0, seconds: Number(r.duration) || 0,
  }));
}

const within = (p: Period) => (r: StatRun) => r.day >= p.start && r.day <= p.end;

/** Active, ADULT members of a pack. A failed youth read throws (fail closed: no draft may carry a minor). */
export async function adultPackMembers(db: Db, packId: string): Promise<string[]> {
  const [{ data, error }, youth] = await Promise.all([
    db.from('athletes').select('id, status').eq('coach_id', COACH_ID).eq('group_id', packId),
    youthAthleteIds(db),
  ]);
  if (error) throw new Error(error.message);
  if (youth.failed) throw new Error('youth read failed');
  return ((data || []) as Array<{ id: string; status: string | null }>)
    .filter((a) => (a.status ?? 'active') === 'active' && !youth.ids.has(a.id)).map((a) => a.id);
}

/** Attendance per session date in the period, from pack_week_summaries (218). Empty before 218 / on error. */
async function packAttendance(db: Db, packId: string, p: Period): Promise<Array<{ date: string; present: number }>> {
  const weeks: string[] = [];
  for (let w = planWeekStartOf(p.start); w <= p.end; w = addDays(w, 7)) weeks.push(w);
  const { data, error } = await db.from('pack_week_summaries').select('week_start, attendance').eq('pack_id', packId).in('week_start', weeks);
  if (error) return [];
  return ((data || []) as Array<{ attendance: unknown }>)
    .flatMap((r) => (Array.isArray(r.attendance) ? r.attendance : []) as Array<{ date?: unknown; present?: unknown }>)
    .filter((a) => typeof a.date === 'string' && a.date >= p.start && a.date <= p.end && typeof a.present === 'number')
    .map((a) => ({ date: a.date as string, present: a.present as number }));
}

export async function loadStats(db: Db, kind: SummaryKind, subjectId: string, p: Period): Promise<Stats | null> {
  const prev = previousPeriod(kind, p);
  if (isPackKind(kind)) {
    const members = await adultPackMembers(db, subjectId);
    const [runs, att] = await Promise.all([runsBetween(db, members, prev.start, p.end), packAttendance(db, subjectId, p)]);
    return packStats(members, runs.filter(within(p)), runs.filter(within(prev)), att);
  }
  const runs = await runsBetween(db, [subjectId], prev.start, p.end);
  return personalStats(runs.filter(within(p)), runs.filter(within(prev)));
}

// ── Rows ─────────────────────────────────────────────────────────────────────

async function readRow(db: Db, q: { id: string } | { kind: SummaryKind; subjectId: string; start: string }): Promise<SummaryRow | null | 'missing'> {
  let sel = db.from(TABLE).select(COLS);
  if ('id' in q) sel = sel.eq('id', q.id);
  else sel = sel.eq('kind', q.kind).eq(isPackKind(q.kind) ? 'pack_id' : 'athlete_id', q.subjectId).eq('period_start', q.start);
  const { data, error } = await sel.maybeSingle();
  if (error) {
    if (isMissingTable(error)) return 'missing';
    throw new Error(error.message);
  }
  return (data as SummaryRow | null) ?? null;
}

/** Subject exists and is the right kind of thing: an athlete of this club, or a pack (groups.id). */
async function subjectInfo(db: Db, kind: SummaryKind, subjectId: string): Promise<{ youth: boolean } | null> {
  if (isPackKind(kind)) {
    const { data } = await db.from('groups').select('id').eq('id', subjectId).maybeSingle();
    return data ? { youth: false } : null;
  }
  const { data } = await db.from('athletes').select('id').eq('id', subjectId).eq('coach_id', COACH_ID).maybeSingle();
  if (!data) return null;
  const y = await youthAthleteIds(db);
  if (y.failed) throw new Error('youth read failed');
  return { youth: y.ids.has(subjectId) };
}

export interface GenerateInput { kind: SummaryKind; subjectId: string; period: Period; force: boolean; by: string | null }

/**
 * Generate (or reuse) the draft for one subject and period. The cost guard is `generationDecision`: an
 * existing row is returned with no model call unless staff force it (draft only, ≤ MAX_GENERATIONS).
 * A youth subject never reaches the model (template). Any model failure or invalid answer → template.
 */
export async function generate(db: Db, input: GenerateInput, settings: SummarySettings, complete: AiComplete = completeWithClaude): Promise<Response> {
  if (!kindAllowed(input.kind, settings)) return monthlyOff();
  const subject = await subjectInfo(db, input.kind, input.subjectId);
  if (!subject) return err(404, 'not_found', 'No such athlete or pack');
  const existing = await readRow(db, { kind: input.kind, subjectId: input.subjectId, start: input.period.start });
  if (existing === 'missing') return unavailable();
  const decision = generationDecision(existing, input.force);
  if (decision === 'reuse') return NextResponse.json({ summary: rowOut(existing as SummaryRow, true, settings.story), generated: false });
  if (decision === 'published') return err(409, 'already_published', 'This summary is already published');
  if (decision === 'cap') return err(429, 'generation_cap', 'Regenerated too many times for this period');

  const stats = await loadStats(db, input.kind, input.subjectId, input.period);
  if (!stats) return err(409, 'no_runs', 'No runs in this period: nothing to summarise');

  let content = templateContent(input.kind, stats);
  let source: 'ai' | 'template' = 'template';
  let fallback: string | null = null;
  if (subject.youth) fallback = 'youth';
  else {
    try {
      const v = validateAiContent(await complete(input.kind, stats), stats);
      if (v.ok) { content = v.value; source = 'ai'; } else fallback = v.reason;
    } catch (e) {
      console.warn('[ai-summaries] model call failed, using the template:', e instanceof Error ? e.message : e);
      fallback = 'ai_error';
    }
  }
  const now = new Date().toISOString();
  const fields = {
    stats, ai_content: content, edited_content: null, source, fallback_reason: fallback,
    model: source === 'ai' ? MODEL_ID : null, generated_by: input.by, generated_at: now,
    edited_by: null, edited_at: null, updated_at: now,
  };
  if (decision === 'regenerate') {
    const ex = existing as SummaryRow;
    const { data, error } = await db.from(TABLE).update({ ...fields, generation_count: ex.generation_count + 1 })
      .eq('id', ex.id).eq('status', 'draft').select(COLS).single<SummaryRow>();
    if (error) throw new Error(error.message);
    return NextResponse.json({ summary: rowOut(data, true, settings.story), generated: true });
  }
  const { data, error } = await db.from(TABLE).insert({
    ...fields, kind: input.kind,
    athlete_id: isPackKind(input.kind) ? null : input.subjectId,
    pack_id: isPackKind(input.kind) ? input.subjectId : null,
    subject_id: input.subjectId,
    period_start: input.period.start, period_end: input.period.end,
    status: 'draft', generation_count: 1,
  }).select(COLS).single<SummaryRow>();
  if (error) {
    if (isMissingTable(error)) return unavailable();
    // Two coaches at once: the other insert won (UNIQUE kind, subject_id, period_start) — answer with it.
    const again = await readRow(db, { kind: input.kind, subjectId: input.subjectId, start: input.period.start });
    if (again && again !== 'missing') return NextResponse.json({ summary: rowOut(again, true, settings.story), generated: false });
    throw new Error(error.message);
  }
  return NextResponse.json({ summary: rowOut(data, true, settings.story), generated: true });
}

/** One record, if this reader may see it. Hidden and unknown answer the same 404 (no existence leak). */
export async function readOne(g: Extract<Gate, { denied: null }>, id: string): Promise<Response> {
  const row = await readRow(g.db, { id });
  if (row === 'missing') return unavailable();
  if (!row || !mayRead(row, g.reader)) return err(404, 'not_found', 'Not found');
  if (!kindAllowed(row.kind, g.settings)) return monthlyOff();
  return NextResponse.json({ summary: rowOut(row, g.reader.staff, g.settings.story) });
}

/** The caller's own latest PUBLISHED personal summary, or their own pack's. No foreign id is accepted. */
export async function readLatest(g: Extract<Gate, { denied: null }>, scope: 'me' | 'pack', period: 'week' | 'month'): Promise<Response> {
  const kind: SummaryKind = scope === 'pack' ? (period === 'week' ? 'pack_week' : 'pack_month') : (period === 'week' ? 'personal_week' : 'personal_month');
  if (!kindAllowed(kind, g.settings)) return monthlyOff();
  const subject = scope === 'pack' ? g.reader.groupId : g.reader.athleteId;
  if (!subject || (scope === 'pack' && g.reader.youth)) return NextResponse.json({ summary: null });
  const { data, error } = await g.db.from(TABLE).select(COLS).eq('kind', kind)
    .eq(scope === 'pack' ? 'pack_id' : 'athlete_id', subject).eq('status', 'published')
    .order('period_start', { ascending: false }).limit(1);
  if (error) {
    if (isMissingTable(error)) return unavailable();
    throw new Error(error.message);
  }
  const row = ((data || []) as SummaryRow[])[0];
  if (!row || !mayRead(row, g.reader)) return NextResponse.json({ summary: null });
  // Staff reading their own: still the member view here (the staff trail is on GET /{id}).
  return NextResponse.json({ summary: rowOut(row, false, g.settings.story) });
}

/** Staff list (drafts and published), newest period first. */
export async function listForStaff(db: Db, q: { status?: string | null; kind?: SummaryKind | null; start?: string | null }, settings: SummarySettings): Promise<Response> {
  if (q.kind && !kindAllowed(q.kind, settings)) return monthlyOff();
  let sel = db.from(TABLE).select(COLS);
  if (!settings.monthly) sel = sel.in('kind', ['personal_week', 'pack_week']);
  if (q.status) sel = sel.eq('status', q.status);
  if (q.kind) sel = sel.eq('kind', q.kind);
  if (q.start) sel = sel.eq('period_start', q.start);
  const { data, error } = await sel.order('period_start', { ascending: false }).order('id').limit(200);
  if (error) {
    if (isMissingTable(error)) return unavailable();
    throw new Error(error.message);
  }
  return NextResponse.json({ summaries: ((data || []) as SummaryRow[]).map((r) => rowOut(r, true, settings.story)) });
}

/** A coach edits the text of a DRAFT. The AI original stays in ai_content; the edit and who/when are stored. */
export async function editDraft(db: Db, id: string, body: unknown, by: string | null, settings: SummarySettings): Promise<Response> {
  const row = await readRow(db, { id });
  if (row === 'missing') return unavailable();
  if (!row) return err(404, 'not_found', 'Not found');
  if (!kindAllowed(row.kind, settings)) return monthlyOff();
  if (row.status !== 'draft') return err(409, 'not_draft', 'Already published');
  const content = (body && typeof body === 'object' ? (body as Record<string, unknown>).content : undefined);
  const v = validateEdit(content, row.stats);
  if (!v.ok) return err(400, 'bad_request', v.error);
  const now = new Date().toISOString();
  const { data, error } = await db.from(TABLE).update({ edited_content: v.value, edited_by: by, edited_at: now, updated_at: now })
    .eq('id', id).eq('status', 'draft').select(COLS).single<SummaryRow>();
  if (error) throw new Error(error.message);
  return NextResponse.json({ summary: rowOut(data, true, settings.story) });
}

/** Publish a draft: from now on its owner (personal) or its pack's members (pack) read it. Sends nothing. */
export async function publish(db: Db, id: string, by: string | null, settings: SummarySettings): Promise<Response> {
  const row = await readRow(db, { id });
  if (row === 'missing') return unavailable();
  if (!row) return err(404, 'not_found', 'Not found');
  if (!kindAllowed(row.kind, settings)) return monthlyOff();
  if (row.status !== 'draft') return err(409, 'not_draft', 'Already published');
  const now = new Date().toISOString();
  const { data, error } = await db.from(TABLE).update({ status: 'published', published_by: by, published_at: now, updated_at: now })
    .eq('id', id).eq('status', 'draft').select(COLS).single<SummaryRow>();
  if (error) throw new Error(error.message);
  return NextResponse.json({ summary: rowOut(data, true, settings.story) });
}

// ── Cron: dry run only ───────────────────────────────────────────────────────

/**
 * Who WOULD get a draft at `israel` (Sunday 19:00 → the week; the 1st, 19:00 → the month). Reads the flag rows,
 * the athletes and the packs once, and which drafts already exist. NO model call, NO write: a staff member
 * generates for real from the admin route.
 */
export async function cronDryRun(db: Db, israel: { weekday: number; hour: number; day: string }) {
  const due = cronDue(israel);
  if (!due.length) return { due: false as const };
  const rows = (await enablementRowsFor([FEATURE_KEY, MONTHLY_KEY], db)) ?? [];
  const [{ data: athletes }, { data: groups }, youth] = await Promise.all([
    db.from('athletes').select('id, group_id, role, extra_roles, is_academy, status').eq('coach_id', COACH_ID),
    db.from('groups').select('id'),
    youthAthleteIds(db),
  ]);
  type A = { id: string; group_id: string | null; role: string | null; extra_roles?: string[] | null; is_academy?: boolean | null; status: string | null };
  const active = ((athletes || []) as A[]).filter((a) => (a.status ?? 'active') === 'active');
  const on = (key: typeof FEATURE_KEY | typeof MONTHLY_KEY, a: A) => resolveFeature(key, rows, { id: a.id, groupId: a.group_id, role: a.role, extraRoles: a.extra_roles ?? [], isAcademy: !!a.is_academy }).enabled;
  const allGroups = ((groups || []) as Array<{ id: string }>).map((g) => g.id);
  const plans = [];
  for (const d of due) {
    // Monthly kinds also need the ai_summaries_monthly setting for the athlete (a pack: for one of its members).
    const flagged = active.filter((a) => on(FEATURE_KEY, a) && (!isMonthKind(d.kind) || on(MONTHLY_KEY, a)));
    const subjects = isPackKind(d.kind) ? allGroups.filter((id) => flagged.some((a) => a.group_id === id)) : flagged.map((a) => a.id);
    const { data: existing, error } = await db.from(TABLE).select('subject_id').eq('kind', d.kind).eq('period_start', d.period.start);
    if (error && isMissingTable(error)) return { due: true as const, dryRun: true as const, unavailable: true };
    const have = new Set(((existing || []) as Array<{ subject_id: string }>).map((r) => r.subject_id));
    const todo = subjects.filter((s) => !have.has(s));
    plans.push({
      kind: d.kind, period: d.period,
      wouldGenerate: todo.length,
      templateOnly: isPackKind(d.kind) ? 0 : todo.filter((s) => youth.failed || youth.ids.has(s)).length,
      alreadyThere: subjects.length - todo.length,
    });
  }
  return { due: true as const, dryRun: true as const, plans };
}
