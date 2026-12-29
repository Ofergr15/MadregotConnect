/**
 * Personal AI coach chat — the tools the model may call. They are the data-access guardrail:
 *
 *  - Built per request with the signed-in member's athlete id in a closure (buildCoachTools). No tool takes an
 *    athlete id, a name or an email, and every schema is `.strict()`: a call that adds `athlete_id` is rejected,
 *    not ignored. Every query is `.eq('athlete_id', <member>)`, including the ones that take a run id, so a run id
 *    of somebody else's run reads as "not found".
 *  - Read-only. Nothing here writes, sends, or reaches outside the club's database.
 *  - No location: no GPS, route, GPX or start point column is ever selected.
 *  - No text that anyone wrote: a run's name (editable by its runner, and imported from Strava) and lap names are
 *    never sent, so an instruction planted in them has nowhere to reach the model from. The model reads numbers and
 *    dates only; the member's own question is the one piece of free text in its context.
 *  - Output is wrapped by `envelope()`: the model receives `{"untrusted_data": …}`, cut to TOOL_RESULT_MAX_CHARS.
 */
import { z } from 'zod';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { activityLocalDateStr, activityWeekStart, addDaysToDateStr, SUNDAY_WEEK } from '@/lib/utils';
import { clubWeekChoice } from '@/lib/week-choice-club';
import { activitySummary, compareRuns, lapAnalysis, type RunActivity } from '@/lib/run-chat/run-analysis';
import { FREE_TEXT_MAX, TOOL_RESULT_MAX_CHARS } from './limits';
import { cleanText } from './guard';

import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/** No GPS / route / GPX column, on purpose. */
export const RUN_COLUMNS =
  'id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, max_hr, elevation_gain, avg_cadence, perceived_rpe, perceived_feel, laps';

export interface CoachTool {
  name: string;
  description: string;
  schema: z.ZodObject;
  run: (args: Record<string, unknown>) => Promise<unknown>;
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const RUN_ID = z.string().uuid();

/** One line, cut short: what a member typed must not arrive as a paragraph of instructions. */
export function freeText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const one = cleanText(v).replace(/\s+/g, ' ');
  return one.length > FREE_TEXT_MAX ? `${one.slice(0, FREE_TEXT_MAX - 1)}…` : one;
}

/** A row read without its name: the shared run analysis wants the field, and it stays empty on purpose. */
type RunRow = Omit<RunActivity, 'activity_name'>;
const asRun = (r: RunRow): RunActivity => ({ ...r, activity_name: null });

/** The compact, sanitized view of one run that every tool returns. */
export function runView(a: RunActivity) {
  const s = activitySummary(a);
  return {
    run_id: s.id,
    date: activityLocalDateStr(a.start_time),
    distance_km: s.distance_km,
    duration_s: s.duration_s,
    pace: s.pace,
    average_hr: s.average_hr,
    max_hr: s.max_hr,
    elevation_gain_m: s.elevation_gain_m,
    average_cadence: s.average_cadence,
    perceived_rpe: s.perceived_rpe,
    lap_count: s.lap_count,
  };
}

/** Everything a tool hands the model goes through here. */
export function envelope(value: unknown): string {
  const json = JSON.stringify({ untrusted_data: value });
  return json.length > TOOL_RESULT_MAX_CHARS ? `${json.slice(0, TOOL_RESULT_MAX_CHARS)}…[truncated]` : json;
}

export function buildCoachTools(db: Db, athleteId: string, today: string): CoachTool[] {
  if (!athleteId) throw new Error('buildCoachTools needs the signed-in athlete id');

  const own = () => db.from('athlete_activities').select(RUN_COLUMNS).eq('athlete_id', athleteId).or(RUNS_ONLY_OR);

  const ownRun = async (runId: string): Promise<RunActivity | null> => {
    const { data, error } = await own().eq('id', runId).maybeSingle();
    if (error) throw new Error('read failed');
    return data ? asRun(data as RunRow) : null;
  };

  return [
    {
      name: 'get_recent_runs',
      description: "The member's most recent runs, newest first (date, distance, pace, heart rate).",
      schema: z.object({ count: z.number().int().min(1).max(10).optional() }).strict(),
      run: async ({ count }) => {
        const { data, error } = await own().order('start_time', { ascending: false }).limit((count as number) || 5);
        if (error) throw new Error('read failed');
        return { runs: ((data || []) as RunRow[]).map((r) => runView(asRun(r))) };
      },
    },
    {
      name: 'search_runs',
      description: "Find the member's runs by date range (inclusive, YYYY-MM-DD) and/or distance in metres, newest first.",
      schema: z.object({
        start_date: DATE.optional(),
        end_date: DATE.optional(),
        min_distance_m: z.number().nonnegative().max(500_000).optional(),
        max_distance_m: z.number().positive().max(500_000).optional(),
        limit: z.number().int().min(1).max(10).optional(),
      }).strict(),
      run: async (c) => {
        let q = own();
        if (c.start_date) q = q.gte('start_time', `${c.start_date}T00:00:00`);
        if (c.end_date) q = q.lte('start_time', `${c.end_date}T23:59:59`);
        if (c.min_distance_m != null) q = q.gte('distance', c.min_distance_m);
        if (c.max_distance_m != null) q = q.lte('distance', c.max_distance_m);
        const { data, error } = await q.order('start_time', { ascending: false }).limit((c.limit as number) || 10);
        if (error) throw new Error('read failed');
        return { runs: ((data || []) as RunRow[]).map((r) => runView(asRun(r))) };
      },
    },
    {
      name: 'get_run_laps',
      description: "Lap-by-lap detail of one of the member's runs (pace and heart rate per lap, fastest/slowest lap, heart-rate drift). Takes a run_id from another tool.",
      schema: z.object({ run_id: RUN_ID }).strict(),
      run: async ({ run_id }) => {
        const run = await ownRun(run_id as string);
        if (!run) return { error: 'No such run for this member.' };
        const a = lapAnalysis(run);
        return {
          run: runView(run),
          laps: a.laps.map((l) => ({
            lap: l.lap, distance_m: l.distance_m, time_s: l.time_s, pace: l.pace, average_hr: l.average_hr,
          })),
          analysis: {
            fastest_lap: a.analysis.fastest_lap?.lap ?? null,
            slowest_lap: a.analysis.slowest_lap?.lap ?? null,
            pace_spread_s_per_km: a.analysis.pace_spread_s_per_km,
            heart_rate_drift_bpm: a.analysis.heart_rate_drift_bpm,
          },
        };
      },
    },
    {
      name: 'compare_runs',
      description: "Compare two of the member's runs (by run_id). Negative pace delta = run A was faster.",
      schema: z.object({ run_id_a: RUN_ID, run_id_b: RUN_ID }).strict(),
      run: async ({ run_id_a, run_id_b }) => {
        const [a, b] = await Promise.all([ownRun(run_id_a as string), ownRun(run_id_b as string)]);
        if (!a || !b) return { error: 'No such run for this member.' };
        const c = compareRuns(a, b);
        return { run_a: runView(a), run_b: runView(b), delta_a_minus_b: c.delta_current_minus_comparison };
      },
    },
    {
      name: 'get_weekly_volume',
      description: "The member's running km per week, newest week first. week_start is the week's first day, and weeks_start_on names it.",
      schema: z.object({ weeks: z.number().int().min(1).max(12).optional() }).strict(),
      run: async ({ weeks }) => {
        const n = (weeks as number) || 6;
        const { startDay } = await clubWeekChoice(db);
        const thisWeek = activityWeekStart(`${today}T12:00:00Z`, startDay);
        const axis = Array.from({ length: n }, (_, i) => addDaysToDateStr(thisWeek, -7 * i));
        const from = axis[axis.length - 1];
        const { data, error } = await db.from('athlete_activities').select('distance, start_time')
          .eq('athlete_id', athleteId).or(RUNS_ONLY_OR).gte('start_time', `${from}T00:00:00`).limit(1000);
        if (error) throw new Error('read failed');
        const km = new Map<string, { km: number; runs: number }>(axis.map((w) => [w, { km: 0, runs: 0 }]));
        for (const r of (data || []) as { distance: number; start_time: string }[]) {
          const w = km.get(activityWeekStart(r.start_time, startDay));
          if (w) { w.km += (r.distance || 0) / 1000; w.runs += 1; }
        }
        return { weeks_start_on: startDay === SUNDAY_WEEK ? 'Sunday' : 'Monday', weeks: axis.map((w) => ({ week_start: w, km: Math.round(km.get(w)!.km * 10) / 10, runs: km.get(w)!.runs })) };
      },
    },
  ];
}

/**
 * Runs one model-requested call. Unknown tool, bad arguments (including any extra key such as `athlete_id`) or a
 * failed read come back as a short error the model can read; no detail of the failure, and never another member's
 * data. Returns the enveloped string the model receives.
 */
export async function runCoachTool(tools: CoachTool[], name: string, rawArgs: unknown): Promise<string> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return envelope({ error: `Unknown tool: ${freeText(name)}` });
  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) return envelope({ error: 'Invalid arguments for this tool.' });
  try {
    return envelope(await tool.run(parsed.data as Record<string, unknown>));
  } catch {
    return envelope({ error: 'The data could not be read right now.' });
  }
}

export function toolJsonSchema(schema: z.ZodObject): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}
