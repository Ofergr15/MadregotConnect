import { NextResponse } from 'next/server';
import { clubWeekDenied } from '@/lib/plans/write-gate';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import { sdkMaxRetries } from '@/lib/http/retry';
import Anthropic from '@anthropic-ai/sdk';
import { requireSession, authError } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { recordLegacyPlanWrite, stableJson } from '@/lib/plan-builder/server';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { CLUB, WEEK_BUSY, holdWeeks } from '@/lib/plans/week-guard';
import { extractJson, normalizeWorkoutParts } from '@/lib/ai/parser';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { GroupedWeeklyPlans, ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import {
  parsedWorkoutToClipboard,
  workoutToClipboardText,
} from '@/lib/plans/clipboard';
import { askedDayBody } from '@/lib/plans/bad-day';
import { renderGarminClipboardPng } from '@/lib/run-chat/garmin-clipboard';
import { planEstimateOptions } from '@/lib/plans/step-estimate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const BUCKET = 'run-chat';
const ARTIFACT_VERSION = 'v1';
/** Pictures uploaded side by side: the week is held meanwhile. */
const UPLOADS_AT_ONCE = 6;
const WEEK_COLUMNS = 'id, parsed_workouts, status, athlete_id, week_start_date';

function isGrouped(value: unknown): value is GroupedWeeklyPlans {
  const object = value as Partial<GroupedWeeklyPlans> | null;
  return Boolean(object?.group1?.workouts && object?.group2?.workouts && object?.group3?.workouts);
}

async function ensureBucket(supabase: ReturnType<typeof createServerClient>) {
  const { data } = await supabase.storage.getBucket(BUCKET);
  if (!data) {
    await supabase.storage.createBucket(BUCKET, { public: true, fileSizeLimit: 20_000_000 });
  }
}

/**
 * The group's whole week, for the pace band the board's derived distance is
 * priced off. Read from the stored plan rather than sent by the client: a tempo
 * session priced on its own comes out at tempo pace, and the preview would then
 * promise a distance the published board doesn't repeat. Absent group (or an
 * unsaved plan) falls back to the session alone — coarser, never wrong.
 */
async function groupWorkouts(planId: string, group?: 1 | 2 | 3): Promise<ParsedWorkout[]> {
  if (!group) return [];
  const supabase = createServerClient();
  const { data } = await supabase.from('weekly_plans').select('parsed_workouts').eq('id', planId).maybeSingle();
  const stored = data?.parsed_workouts;
  if (!stored) return [];
  const grouped = isGrouped(stored) ? stored : splitIntoGroups(stored as ParsedWeeklyPlan);
  return grouped[`group${group}`]?.workouts || [];
}

async function preview(workout: ParsedWorkout, siblings: ParsedWorkout[] = []) {
  const clipboardText = workoutToClipboardText(workout);
  const opts = planEstimateOptions(siblings.length ? siblings : [workout]);
  const png = await renderGarminClipboardPng(
    parsedWorkoutToClipboard({ ...workout, clipboardText }, opts),
  );
  return {
    workout: { ...workout, clipboardText },
    clipboardText,
    previewDataUrl: `data:image/png;base64,${png.toString('base64')}`,
  };
}

async function refine(workout: ParsedWorkout, instruction: string) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not configured');
  const client = new Anthropic({ apiKey, timeout: OUTBOUND_TIMEOUT_MS.anthropic, maxRetries: sdkMaxRetries('anthropic') });
  const response = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 4096,
    system: `You edit one structured running workout for a coach.
Return ONLY the complete updated workout JSON object.
Preserve dayOfWeek, workoutKey, partIndex, partCount, and partKind exactly.
Workout steps use durationValue in meters for distance or seconds for time.
Do not add group bracket notation to a single-group workout.
Apply only the requested change; preserve all other fields and Hebrew wording.`,
    messages: [{
      role: 'user',
      content: `Coach instruction:\n${instruction}\n\nCurrent workout:\n${JSON.stringify(workout)}`,
    }],
  });
  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
  const parsed = JSON.parse(extractJson(text)) as ParsedWorkout;
  if (!parsed || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    throw new Error('AI returned an invalid workout');
  }
  return {
    ...parsed,
    dayOfWeek: workout.dayOfWeek,
    workoutKey: workout.workoutKey,
    partIndex: workout.partIndex,
    dayPlace: workout.dayPlace,
    partCount: workout.partCount,
    partKind: workout.partKind,
    clipboardImageUrl: undefined,
    clipboardText: workoutToClipboardText(parsed),
  };
}

/** The week changed, or was taken back, while its boards were drawn (minutes): nothing was written. */
const CHANGED_MEANWHILE = {
  error: 'השבוע השתנה בזמן הכנת הלוחות, ולכן הלוחות לא פורסמו. צריך לטעון את השבוע מחדש ולהכין את הלוחות שוב.',
  code: 'week_changed',
} as const;

interface WeekRow { id: string; parsed_workouts: GroupedWeeklyPlans | ParsedWeeklyPlan; status: string | null; athlete_id: string | null; week_start_date: string }
const isUp = (row: Pick<WeekRow, 'status'>) => (PLAN_STATUSES as readonly string[]).includes(row.status ?? '');

/** The week without what the boards put in it: another press of the same button is no change of the week. */
const withoutBoards = (week: GroupedWeeklyPlans) => stableJson({
  ...week,
  ...Object.fromEntries((['group1', 'group2', 'group3'] as const).map((g) => [g, {
    ...week[g], workouts: week[g].workouts.map((w) => ({ ...w, clipboardImageUrl: undefined, clipboardText: undefined })),
  }])),
});

/** Is the stored row still the week the boards were drawn from? One that was up and is not any more was taken back. */
const isSameWeek = (now: WeekRow, read: WeekRow, drawn: GroupedWeeklyPlans) => (isUp(now) || !isUp(read))
  && (stableJson(now.parsed_workouts) === stableJson(read.parsed_workouts)
    || (isGrouped(now.parsed_workouts) && withoutBoards(now.parsed_workouts) === withoutBoards(drawn)));

/** Draws the boards and puts them on the week, only while it is still the week that was read. Anything else = why it was not written. */
async function publish(
  supabase: ReturnType<typeof createServerClient>,
  row: WeekRow,
  by: string | null,
  startedAt: string,
) {
  const { id: planId, parsed_workouts: stored } = row;
  const grouped = isGrouped(stored) ? structuredClone(stored) : splitIntoGroups(stored);

  // Plans saved before per-part normalization existed (workoutKey/partIndex/
  // partCount, added 2026-08-12) have those fields missing entirely — backfill
  // deterministically from dayOfWeek + position among same-day siblings
  // instead of hard-failing; each group is normalized independently but the
  // formula only depends on shape (day, sibling order), which is identical
  // across group1/2/3, so the derived keys still line up.
  for (const group of [1, 2, 3] as const) {
    grouped[`group${group}`] = normalizeWorkoutParts(grouped[`group${group}`]);
  }

  const baseKeys = grouped.group1.workouts.map((workout) => workout.workoutKey);
  if (baseKeys.some((key) => !key)) {
    throw new Error('Every workout part must have a stable workoutKey before publishing');
  }

  const pictures: Array<{ path: string; png: Buffer }> = [];
  for (const group of [1, 2, 3] as const) {
    const plan = grouped[`group${group}`];
    if (plan.workouts.length !== baseKeys.length) {
      throw new Error(`Group ${group} has a different number of workout parts`);
    }
    // Priced off THIS group's week: the groups run the same sessions at
    // different paces, so the same minutes are not the same kilometres.
    const opts = planEstimateOptions(plan.workouts);
    for (let index = 0; index < plan.workouts.length; index++) {
      const workout = plan.workouts[index];
      if (workout.workoutKey !== baseKeys[index]) {
        throw new Error(`Group ${group} workout order does not match Group 1`);
      }
      const clipboardText = workoutToClipboardText(workout);
      const png = await renderGarminClipboardPng(
        parsedWorkoutToClipboard({ ...workout, clipboardText }, opts),
      );
      const path = `weekly-plans/${planId}/${workout.workoutKey}/group-${group}-${ARTIFACT_VERSION}.png`;
      pictures.push({ path, png });
      const { data: publicUrl } = supabase.storage.from(BUCKET).getPublicUrl(path);
      plan.workouts[index] = {
        ...workout,
        clipboardText,
        clipboardImageUrl: `${publicUrl.publicUrl}?v=${ARTIFACT_VERSION}`,
      };
    }
  }

  // A picture in the week's folder says the week was sent (lib/plans/given-plan.ts), and its path is the one the boards
  // already out have: none is uploaded before the week is known to be the same.
  const upload = async () => {
    for (let i = 0; i < pictures.length; i += UPLOADS_AT_ONCE) {
      await Promise.all(pictures.slice(i, i + UPLOADS_AT_ONCE).map(async ({ path, png }) => {
        const { error } = await supabase.storage.from(BUCKET).upload(path, png, { contentType: 'image/png', upsert: true });
        if (error) throw error;
      }));
    }
  };
  const readNow = async () => {
    const { data, error } = await supabase.from('weekly_plans').select(WEEK_COLUMNS).eq('id', planId).maybeSingle();
    if (error) throw error;
    const now = data as WeekRow | null;
    return now && isSameWeek(now, row, grouped) ? now : null;
  };
  // The check and the write are one step for every save that takes the week's turn (lib/plans/week-guard.ts). A take-back
  // takes none, so it is part of the write itself.
  const held = await holdWeeks(supabase, [row.athlete_id ?? CLUB], String(row.week_start_date).slice(0, 10), async () => {
    if (!await readNow()) return null;
    await upload();
    // Again: a door that takes no turn may have written while they were uploaded.
    const now = await readNow();
    if (!now) return null;
    const write = supabase.from('weekly_plans').update({ parsed_workouts: grouped, status: 'pushed' }).eq('id', planId);
    const { data, error } = await (isUp(now) ? write.in('status', [...PLAN_STATUSES]) : write.eq('status', 'draft'))
      .select('id, athlete_id, week_start_date, status, created_at, parsed_workouts')
      .maybeSingle();
    if (error) throw error;
    return data;
  });
  if (held.busy) return { stopped: WEEK_BUSY };
  const updated = held.value;
  if (!updated) return { stopped: CHANGED_MEANWHILE };
  const { athlete_id: athleteId, ...plan } = updated;
  // A later edit takes the row back to 'draft'; the version is what still says it was sent (lib/plans/given-plan.ts).
  await recordLegacyPlanWrite(supabase, { weekStart: String(plan.week_start_date), athleteId, parsed: grouped, status: plan.status, planId, by, kind: 'boards', keepSchedule: true, startedAt });
  return { plan };
}

/** The boards of a week: `preview` one session, `refine` it by a coach's words, or `publish` the whole week with them. Staff only. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ planId: string }> },
) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }
  const { planId } = await params;

  try {
    const body = await request.json();
    const action = body?.action as 'preview' | 'refine' | 'publish' | undefined;
    if (!action) return NextResponse.json({ error: 'action required' }, { status: 400 });

    // Which group's week to price the derived distance against; optional, and
    // only ever used for that.
    const group = ([1, 2, 3] as const).find((g) => g === Number(body?.group));

    if (action === 'preview') {
      if (!body.workout) return NextResponse.json({ error: 'workout required' }, { status: 400 });
      return NextResponse.json(await preview(body.workout as ParsedWorkout, await groupWorkouts(planId, group)));
    }
    if (action === 'refine') {
      if (!body.workout || !body.instruction?.trim()) {
        return NextResponse.json({ error: 'workout and instruction required' }, { status: 400 });
      }
      const workout = await refine(body.workout as ParsedWorkout, body.instruction.trim());
      return NextResponse.json(await preview(workout, await groupWorkouts(planId, group)));
    }

    const startedAt = new Date().toISOString();
    const supabase = createServerClient();
    const { data: plan, error } = await supabase
      .from('weekly_plans')
      .select(WEEK_COLUMNS)
      .eq('id', planId)
      .maybeSingle();
    if (error) throw error;
    if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    const owner = (plan as WeekRow).athlete_id;
    const refused = await clubWeekDenied(auth.user, owner ? [String(owner)] : null, supabase);
    if (refused) return refused;
    // The planner's publish: not while a workout's name still asks for its day.
    const askedDay = askedDayBody((plan as WeekRow).parsed_workouts, 'publish');
    if (askedDay) return NextResponse.json(askedDay, { status: 400 });
    await ensureBucket(supabase);
    const done = await publish(
      supabase,
      plan as WeekRow,
      auth.user.athleteId ?? null,
      startedAt,
    );
    if (done.stopped) return NextResponse.json(done.stopped, { status: 409 });
    revalidateWeeklyPlans();
    return NextResponse.json({ plan: done.plan });
  } catch (error: unknown) {
    console.error('POST plan clipboards error:', errorCode(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
