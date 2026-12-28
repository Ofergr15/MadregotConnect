/**
 * POST /api/run-chat/[chatId]/ai
 *
 * Triggered by the client when a message mentions @aicoach.
 * Runs a toolRunner turn, then posts the reply into the Stream channel
 * as the aicoach bot user.
 */
import { gpsWithheld, youthAthleteIds } from '@/lib/youth/world';
import { RUN_CHAT_CLOSED, runChatClosed } from '@/lib/youth/chat';
import { aiWithheld } from '@/lib/youth/no-ai';
import { youthNoAi } from '@/lib/youth/flag-guard';
import { isFeatureEnabled } from '@/lib/features/server';
import { NextResponse } from 'next/server';
import { israelToday } from '@/lib/utils';
import { z } from 'zod';
import { completeCoachTurn, type CoachTool } from '@/lib/run-chat/ai-complete';
import { claimAiTurn, releaseAiTurn } from '@/lib/run-chat/ai-lock';
import { requireSession, authError } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { canAccessChat } from '@/lib/run-chat/access';
import {
  activitySummary,
  compareRuns,
  lapAnalysis,
  similarRunScore,
  type RunActivity,
} from '@/lib/run-chat/run-analysis';
import {
  getStreamServerClient,
  CHANNEL_TYPE,
  channelId,
  ensureAiUser,
  AI_USER_ID,
} from '@/lib/stream/server';
import { getStravaActivityUrl } from '@/lib/strava/client';
import { CARD_STATS, cardHidden, withoutHidden } from '@/lib/run-chat/card-stats';
import { ensureLapsArtifact } from '@/lib/run-chat/run-artifacts';
import { gpxHref, readGpx } from '@/lib/strava/gpx-store';
import {
  RUN_ATTACHMENT_VERSION,
  TOOL_TRACE_VERSION,
  type RunSummaryPayload,
  type StravaRunAttachment,
  type ToolTraceAttachment,
  type ToolTraceStep,
} from '@/lib/run-chat/attachments';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const AI_SYSTEM_PROMPT = `You are an AI running coach in a chat between a runner and their human coach.
You have tools for the planned workout, detailed activity and lap analysis, route data, run comparison, similar workouts, and full run-history search.
The planned workout is the exact published group-specific workout part matched to this activity. Its source metadata and structured field are authoritative; the clipboard image is only a visual attachment.
For questions about this run, call analyze_activity_workout first so you compare the coach's plan with what was actually executed.
Strava laps are often auto-laps rather than workout intervals. Align or merge consecutive laps against the planned time/distance structure; never assume one Strava lap equals one planned interval.
When comparing runs, a negative pace delta means the current run was faster.
Be specific, data-driven, and encouraging. Answer in the same language as the latest user message (Hebrew or English).
Keep replies concise — 2-4 sentences unless a detailed breakdown is requested.
When referencing lap data, include the actual numbers.`;

function hasInProgressCoachTurn(
  messages: Array<{
    user_id?: string;
    user?: { id?: string } | null;
    text?: string | null;
  }>,
): boolean {
  return messages.some((message) => {
    const uid = message.user_id || message.user?.id;
    return uid === AI_USER_ID && (message.text || '').includes('מנתח את נתוני הריצה');
  });
}

/** Added to the instructions when the person asking is not the runner: their turn gets no run tools. */
const NO_RUN_DATA_PROMPT = `
The person asking is not the runner of this chat, so no run data and no planned workout are available to you here. Say so plainly when the question needs them, and never guess at them.`;

type ClaudeMsg = { role: 'user' | 'assistant'; content: string };

type ChatMessage = {
  id?: string;
  cid?: string;
  type?: string;
  deleted_at?: string | null;
  text?: string | null;
  user_id?: string;
  user?: { id?: string } | null;
  mentioned_users?: Array<{ id?: string; name?: string } | string> | null;
};

const senderOf = (m: ChatMessage) => m.user_id || m.user?.id || '';

/** The Stream field on an AI answer that says whose question it answers. An answer without it is nobody's. */
const ASKED_BY = 'asked_by';

/** A tagged member's name is not part of the question. (Stream names read "name · role"; the text carries the name.) */
function withoutTaggedNames(m: ChatMessage, askerId: string): string {
  const names: string[] = [];
  for (const u of m.mentioned_users || []) {
    if (typeof u === 'string' || !u.name || u.id === AI_USER_ID || u.id === askerId) continue;
    names.push(u.name, u.name.split(' · ')[0]);
  }
  // The longest first, or a short name leaves the rest of a longer one behind.
  const tags = names.filter((n) => n.trim()).sort((x, y) => y.length - x.length);
  let text = m.text || '';
  for (const name of tags) text = text.replaceAll(`@${name}`, '@member');
  return text.trim();
}

/** What the model reads of the chat: what the person asking wrote, and the answers it gave to them. Nobody else's words. */
function buildClaudeMessages(streamMessages: ChatMessage[], askerId: string, athleteId: string): ClaudeMsg[] {
  const out: ClaudeMsg[] = [];

  for (const m of streamMessages) {
    const uid = senderOf(m);
    if (uid === AI_USER_ID ? (m as Record<string, unknown>)[ASKED_BY] !== askerId : uid !== askerId) continue;
    const text = withoutTaggedNames(m, askerId);
    if (!text) continue;

    if (uid === AI_USER_ID) {
      // Merge consecutive assistant turns
      const last = out[out.length - 1];
      if (last?.role === 'assistant') last.content += `\n${text}`;
      else out.push({ role: 'assistant', content: text });
      continue;
    }

    const speaker = uid === athleteId ? 'הרץ' : 'המאמן';
    const labeled = `[${speaker}]: ${text}`;
    const last = out[out.length - 1];
    if (last?.role === 'user') last.content += `\n${labeled}`;
    else out.push({ role: 'user', content: labeled });
  }

  // Claude requires the final message to be from the user.
  if (out.length === 0) {
    out.push({ role: 'user', content: 'שלום, אפשר עזרה בניתוח הריצה?' });
  } else if (out[out.length - 1].role === 'assistant') {
    out.push({ role: 'user', content: 'המשך בבקשה.' });
  }

  return out;
}

function collectRunSummaries(value: unknown, output: Map<string, RunSummaryPayload>) {
  if (!value) return;
  if (typeof value === 'string') {
    try {
      collectRunSummaries(JSON.parse(value), output);
    } catch {
      // Plain-text tool results do not contain linked activities.
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectRunSummaries(item, output));
    return;
  }
  if (typeof value !== 'object') return;

  const candidate = value as Partial<RunSummaryPayload> & Record<string, unknown>;
  if (
    typeof candidate.id === 'string' &&
    typeof candidate.date === 'string' &&
    typeof candidate.distance_m === 'number' &&
    typeof candidate.duration_s === 'number'
  ) {
    output.set(candidate.id, candidate as RunSummaryPayload);
  }
  Object.values(candidate).forEach((item) => collectRunSummaries(item, output));
}

/** What a finished step's card says. The result itself goes to the model only. */
const STEP_DONE = 'הבדיקה הסתיימה.';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ chatId: string }> },
) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const { user } = auth;
  const { chatId } = await params;
  let claimed = false;
  let switchedOn = false;

  try {
    const supabase = createServerClient();

    const { data: chat } = await supabase
      .from('run_chats')
      .select('id, activity_id, athlete_id, coach_id, planned_text, planned_workout')
      .eq('id', chatId)
      .maybeSingle();

    if (!chat) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!canAccessChat(user, chat)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    // The assistant's switch (`run_chat_ai`, default off), for whoever asks. Not read = off.
    switchedOn = await isFeatureEnabled('run_chat_ai', user.athleteId, supabase).catch(() => false);
    if (!switchedOn) {
      return NextResponse.json({ error: 'The assistant is not available', code: 'run_chat_ai_off' }, { status: 403 });
    }
    // No AI for youth (owner rule, 14.12; flag `youth_no_ai`, club scope, default off): a U21 youth's run
    // chat never goes to the model — not the runs, laps, messages or name — whoever mentions @aicoach (the
    // youth, the coach, an admin). Before any claim, Stream read or model call. Fails closed: a failed youth
    // read refuses too, and so does a failed read of the switch.
    const noAi = await youthNoAi(supabase as never);
    if (noAi === 'unread' || (noAi === 'on' && aiWithheld(await youthAthleteIds(supabase as never), chat.athlete_id, user.athleteId))) {
      return NextResponse.json({ error: 'The AI coach is not available in this chat', code: 'youth_no_ai' }, { status: 403 });
    }
    if (await runChatClosed(supabase, chat.athlete_id)) return NextResponse.json(RUN_CHAT_CLOSED, { status: 403 });

    let messageId: string | undefined;
    try {
      const body = (await request.json()) as { messageId?: unknown };
      if (typeof body?.messageId === 'string' && body.messageId) messageId = body.messageId;
    } catch {
      /* mention id is optional */
    }

    // The same id the chat token is made for (/api/run-chat/token).
    const askerId = user.athleteId ?? user.email;

    const stream = getStreamServerClient();
    await ensureAiUser(stream);

    const chId = channelId(chat.activity_id);
    const channel = stream.channel(CHANNEL_TYPE, chId);
    await channel.watch();

    const { messages: streamMessages } = await channel.query({ messages: { limit: 40 } });
    // Whoever wrote the question asks it. Before the claim, which remembers the message for good: another member's screen
    // that saw it go by must not use up the turn of the person who asked.
    let question: ChatMessage | undefined;
    let inThread = false;
    if (messageId) {
      question = streamMessages.find((m) => m.id === messageId);
      // A reply in a thread is not in the list above.
      if (!question) {
        question = await stream.getMessage(messageId).then((r) => r.message as ChatMessage, () => undefined);
        // Its words are read only when it is of this very chat: the id came from the phone.
        inThread = question?.cid === `${CHANNEL_TYPE}:${chId}` && question.type !== 'deleted' && !question.deleted_at;
      }
      if (question && senderOf(question) !== askerId) {
        return NextResponse.json({ ok: true, deduped: true });
      }
    }
    // A message nobody can read is not remembered: it may be somebody else's.
    if (!claimAiTurn(chat.id, question ? messageId : undefined)) {
      return NextResponse.json({ ok: true, deduped: true });
    }
    claimed = true;
    if (hasInProgressCoachTurn(streamMessages)) {
      return NextResponse.json({ ok: true, deduped: true });
    }
    // Last, as it is what they ask now. The rest of the thread is not read; only the asker's own words pass below.
    const messages = buildClaudeMessages(inThread && question ? [...streamMessages, question] : streamMessages, askerId, chat.athlete_id);
    const ownRun = Boolean(user.athleteId) && user.athleteId === chat.athlete_id;
    // Y5: a U21 youth's route (GPX, points) never goes to the model or into an attachment. Fails closed.
    const noGps = gpsWithheld(await youthAthleteIds(supabase as never), { athleteId: chat.athlete_id, isStaff: false }, chat.athlete_id);
    const traceSteps: ToolTraceStep[] = [];
    const relatedRuns = new Map<string, RunSummaryPayload>();
    let traceMessageId: string | null = null;

    const traceAttachment = (): ToolTraceAttachment => ({
      type: 'tool_trace',
      version: TOOL_TRACE_VERSION,
      steps: traceSteps.map((step) => ({ ...step })),
    });

    const publishTrace = async () => {
      const attachments = [traceAttachment() as unknown as Record<string, unknown>];
      if (!traceMessageId) {
        const sent = await channel.sendMessage({
          text: 'מנתח את נתוני הריצה…',
          user_id: AI_USER_ID,
          attachments,
        } as Record<string, unknown>);
        traceMessageId = sent.message.id;
        return;
      }
      await channel.getClient().updateMessage(
        {
          id: traceMessageId,
          text: 'מנתח את נתוני הריצה…',
          attachments,
        },
        AI_USER_ID,
      );
    };

    const tracked = async <T,>(
      name: string,
      args: Record<string, unknown>,
      run: () => Promise<T>,
    ): Promise<T> => {
      const step: ToolTraceStep = {
        id: `${name}-${traceSteps.length + 1}`,
        name,
        status: 'running',
        args,
      };
      traceSteps.push(step);
      const startedAt = Date.now();
      console.log(`[run-chat ai] chat=${chatId} tool=${name} request`, Object.keys(args).join(', '));
      await publishTrace();
      try {
        const result = await run();
        collectRunSummaries(result, relatedRuns);
        step.status = 'complete';
        step.result = STEP_DONE;
        console.log(`[run-chat ai] chat=${chatId} tool=${name} done ${Date.now() - startedAt}ms`);
        await publishTrace();
        return result;
      } catch (error) {
        step.status = 'error';
        step.result = error instanceof Error ? error.message : String(error);
        console.error(`[run-chat ai] chat=${chatId} tool=${name} failed`, errorCode(error));
        await publishTrace();
        throw error;
      }
    };

    const activityColumns =
      'id, activity_name, start_time, distance, duration, moving_duration, average_pace, average_hr, max_hr, elevation_gain, avg_cadence, perceived_rpe, perceived_feel, strava_activity_id, laps';

    const loadCurrentActivity = async (): Promise<RunActivity | null> => {
      const { data } = await supabase
        .from('athlete_activities')
        .select(activityColumns)
        .eq('id', chat.activity_id)
        .maybeSingle();
      return data as RunActivity | null;
    };

    const getCurrentDate: CoachTool = {
      name: 'get_current_date',
      description: 'Get the current date and day of week for date-relative run questions.',
      inputSchema: z.object({}),
      run: async () => tracked('get_current_date', {}, async () => {
        const now = new Date();
        return JSON.stringify({
          iso: now.toISOString(),
          // Israel's calendar day, not the server's UTC one (still yesterday 00:00-03:00 Israel).
          date: israelToday(now),
          day_of_week: now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Jerusalem' }),
        });
      }),
    };

    const getActivityDetails: CoachTool = {
      name: 'get_activity_details',
      description:
        'Get the complete summary for the run attached to this chat: distance, duration, pace, heart rate, elevation, effort and lap count.',
      inputSchema: z.object({}),
      run: async () => tracked('get_activity_details', {}, async () => {
        const activity = await loadCurrentActivity();
        return activity ? JSON.stringify(activitySummary(activity)) : 'No activity data found.';
      }),
    };

    const analyzeActivityLaps: CoachTool = {
      name: 'analyze_activity_laps',
      description:
        'Analyze every actual Strava lap for this run, including pace spread and heart-rate drift. Use for split/lap/pacing questions.',
      inputSchema: z.object({}),
      run: async () => tracked('analyze_activity_laps', {}, async () => {
        const activity = await loadCurrentActivity();
        if (!activity) return 'No activity data found.';
        if (!activity.laps?.length) return 'No lap data is stored for this activity.';
        return JSON.stringify(lapAnalysis(activity));
      }),
    };

    const getPlannedWorkout: CoachTool = {
      name: 'get_planned_workout',
      description:
        'Get the exact published, group-specific workout part matched to this run, including structured steps and match provenance.',
      inputSchema: z.object({}),
      run: async () => tracked('get_planned_workout', {}, async () => {
        if (chat.planned_workout) return JSON.stringify(chat.planned_workout);
        if (chat.planned_text) return chat.planned_text;
        return 'No planned workout on record for this run.';
      }),
    };

    const analyzeActivityWorkout: CoachTool = {
      name: 'analyze_activity_workout',
      description:
        'Analyze how this run executed the planned workout. Returns the plan plus normalized laps; align/merge auto-laps to the planned interval structure.',
      inputSchema: z.object({}),
      run: async () => tracked('analyze_activity_workout', {}, async () => {
        const activity = await loadCurrentActivity();
        if (!activity) return 'No activity data found.';
        return JSON.stringify({
          planned_workout: chat.planned_workout || chat.planned_text || null,
          actual: lapAnalysis(activity),
          analysis_instructions: [
            'Treat the planned workout as the source of truth.',
            'Strava laps may split a single planned interval; merge consecutive laps by cumulative time or distance.',
            'Compare each work/recovery phase for pace, heart rate, consistency and completion.',
            'Call out missing, shortened or extra segments explicitly.',
          ],
        });
      }),
    };

    const getActivityGpx: CoachTool = {
      name: 'get_activity_gpx',
      description:
        'Fetch the GPX (or route summary) for the actual run — use for route/terrain questions.',
      inputSchema: z.object({}),
      run: async () => tracked('get_activity_gpx', {}, async () => {
        const { data: act } = await supabase
          .from('athlete_activities')
          .select('strava_gpx_url, strava_streams, gps_points, distance, elevation_gain, activity_name')
          .eq('id', chat.activity_id)
          .maybeSingle();
        if (!act) return 'No activity found.';
        if (noGps) return JSON.stringify({ route: null, note: 'No route is shared for this runner.', distance: act.distance, elevation_gain: act.elevation_gain });
        if (act.strava_gpx_url) {
          // From the private bucket (lib/strava/gpx-store); there is no public link any more.
          const gpx = await readGpx(supabase as never, act.strava_gpx_url).catch(() => null);
          if (gpx) {
            // Cap for model context
            return gpx.length > 80_000
              ? `${gpx.slice(0, 80_000)}\n…[truncated]`
              : gpx;
          }
          return JSON.stringify({
            has_gpx: true,
            note: 'Could not read the GPX body.',
            streams_meta: act.strava_streams,
            gps_point_count: Array.isArray(act.gps_points) ? act.gps_points.length : 0,
          });
        }
        return JSON.stringify({
          gps_point_count: Array.isArray(act.gps_points) ? act.gps_points.length : 0,
          streams_meta: act.strava_streams,
          distance: act.distance,
          elevation_gain: act.elevation_gain,
        });
      }),
    };

    const getRecentRuns: CoachTool = {
      name: 'get_recent_runs',
      description: 'Get recent runs for this athlete to identify short-term trends.',
      inputSchema: z.object({
        count: z.number().int().min(1).max(30).optional().describe('Runs to return (default 5).'),
      }),
      run: async ({ count }) =>
        tracked('get_recent_runs', { count }, async () => {
          const { data: runs } = await supabase
            .from('athlete_activities')
            .select(activityColumns).or(RUNS_ONLY_OR)
            .eq('athlete_id', chat.athlete_id)
            .order('start_time', { ascending: false })
            .limit(count || 5);
          return JSON.stringify((runs || []).map((run) => activitySummary(run as RunActivity)));
        }),
    };

    const searchRunHistory: CoachTool = {
      name: 'search_run_history',
      description:
        'Search the athlete stored Strava history, excluding the run attached to this chat, by date, distance, or day of week. Use for questions about previous runs, Friday runs, long runs, or date ranges.',
      inputSchema: z.object({
        min_distance_m: z.number().nonnegative().optional(),
        max_distance_m: z.number().positive().optional(),
        start_date: z.string().optional().describe('Inclusive YYYY-MM-DD.'),
        end_date: z.string().optional().describe('Inclusive YYYY-MM-DD.'),
        day_of_week: z.number().int().min(0).max(6).optional().describe('0=Sunday ... 6=Saturday.'),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      run: async (criteria) =>
        tracked('search_run_history', criteria, async () => {
          let query = supabase
            .from('athlete_activities')
            .select(activityColumns).or(RUNS_ONLY_OR)
            .eq('athlete_id', chat.athlete_id)
            .neq('id', chat.activity_id)
            .order('start_time', { ascending: false });
          if (criteria.min_distance_m != null) query = query.gte('distance', criteria.min_distance_m);
          if (criteria.max_distance_m != null) query = query.lte('distance', criteria.max_distance_m);
          if (criteria.start_date) query = query.gte('start_time', `${criteria.start_date}T00:00:00`);
          if (criteria.end_date) query = query.lte('start_time', `${criteria.end_date}T23:59:59`);
          query = query.limit(Math.min((criteria.limit || 10) * 7, 200));
          const { data, error } = await query;
          if (error) return `Run-history search failed: ${error.message}`;
          const filtered = (data || []).filter(
            (run) =>
              criteria.day_of_week == null ||
              new Date(run.start_time).getUTCDay() === criteria.day_of_week,
          );
          return JSON.stringify({
            count: filtered.length,
            runs: filtered.slice(0, criteria.limit || 10).map((run) =>
              activitySummary(run as RunActivity),
            ),
          });
        }),
    };

    const compareRunTool: CoachTool = {
      name: 'compare_runs',
      description:
        'Compare this chat run with another stored run selected by Strava activity ID or local activity date.',
      inputSchema: z.object({
        comparison_strava_id: z.number().optional(),
        comparison_date: z.string().optional().describe('YYYY-MM-DD; latest run that day is used.'),
      }),
      run: async ({ comparison_strava_id, comparison_date }) =>
        tracked('compare_runs', { comparison_strava_id, comparison_date }, async () => {
          const current = await loadCurrentActivity();
          if (!current) return 'Current activity not found.';
          let query = supabase
            .from('athlete_activities')
            .select(activityColumns).or(RUNS_ONLY_OR)
            .eq('athlete_id', chat.athlete_id)
            .neq('id', chat.activity_id);
          if (comparison_strava_id != null) {
            query = query.eq('strava_activity_id', comparison_strava_id);
          } else if (comparison_date) {
            query = query
              .gte('start_time', `${comparison_date}T00:00:00`)
              .lte('start_time', `${comparison_date}T23:59:59`);
          } else {
            return 'Provide comparison_strava_id or comparison_date.';
          }
          const { data: other, error } = await query
            .order('start_time', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (error) return `Run comparison failed: ${error.message}`;
          if (!other) return 'No comparison run matched.';
          return JSON.stringify(compareRuns(current, other as RunActivity));
        }),
    };

    const findSimilarWorkouts: CoachTool = {
      name: 'find_similar_workouts',
      description:
        'Find stored runs most similar to this run using distance, lap count and pace. Use for historical context and progression.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(10).optional(),
      }),
      run: async ({ limit }) =>
        tracked('find_similar_workouts', { limit }, async () => {
          const current = await loadCurrentActivity();
          if (!current) return 'Current activity not found.';
          const { data, error } = await supabase
            .from('athlete_activities')
            .select(activityColumns).or(RUNS_ONLY_OR)
            .eq('athlete_id', chat.athlete_id)
            .neq('id', chat.activity_id)
            .order('start_time', { ascending: false })
            .limit(100);
          if (error) return `Similar-run search failed: ${error.message}`;
          const matches = (data || [])
            .filter(
              (candidate) =>
                candidate.id !== current.id &&
                !(
                  current.strava_activity_id &&
                  candidate.strava_activity_id === current.strava_activity_id
                ),
            )
            .map((candidate) => ({
              score: similarRunScore(current, candidate as RunActivity),
              run: activitySummary(candidate as RunActivity),
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit || 5);
          return JSON.stringify(matches);
        }),
    };

    try {
      await channel.sendEvent({ type: 'typing.start', user_id: AI_USER_ID } as never);
    } catch {
      /* typing is best-effort */
    }

    const replyText = await completeCoachTurn({
      system: ownRun ? AI_SYSTEM_PROMPT : AI_SYSTEM_PROMPT + NO_RUN_DATA_PROMPT,
      messages,
      tools: !ownRun ? [getCurrentDate] : [
        getCurrentDate,
        getActivityDetails,
        analyzeActivityLaps,
        getPlannedWorkout,
        analyzeActivityWorkout,
        getActivityGpx,
        getRecentRuns,
        searchRunHistory,
        compareRunTool,
        findSimilarWorkouts,
      ],
    });

    const relatedIds = [...relatedRuns.keys()]
      .filter((id) => id !== chat.activity_id)
      .slice(0, 3);
    const { data: relatedRows } = relatedIds.length
      ? await supabase
          .from('athlete_activities')
          .select(`${activityColumns}, strava_gpx_url`)
          .in('id', relatedIds)
      : { data: [] };
    const rowsById = new Map((relatedRows || []).map((row) => [row.id, row]));
    const runAttachments: StravaRunAttachment[] = [];
    for (const id of relatedIds) {
      const summary = relatedRuns.get(id);
      if (!summary) continue;
      const row = rowsById.get(id);
      const hidden = (await cardHidden(supabase, id)) ?? [...CARD_STATS];
      let lapsImageUrl: string | null = null;
      if (row && !hidden.length) {
        try {
          lapsImageUrl = await ensureLapsArtifact(supabase, row);
        } catch (error) {
          console.warn('Could not build historical laps artifact', id, errorCode(error));
        }
      }
      runAttachments.push({
        type: 'strava_run',
        version: RUN_ATTACHMENT_VERSION,
        run: withoutHidden(summary, hidden),
        hidden,
        strava_url: summary.strava_activity_id
          ? getStravaActivityUrl(summary.strava_activity_id)
          : null,
        chat_url: `/dashboard/run-chat/${summary.id}`,
        // The gated route, never the bucket (lib/strava/gpx-store).
        gpx_url: !noGps && row?.strava_gpx_url ? gpxHref(summary.id) : null,
        laps_image_url: lapsImageUrl,
        route_points: [],
      });
    }

    const answer = replyText || 'לא הצלחתי לנסח תשובה כרגע — נסו לשאול שוב.';
    if (traceMessageId) {
      await channel.getClient().updateMessage(
        {
          id: traceMessageId,
          text: '',
          attachments: [traceAttachment() as unknown as Record<string, unknown>],
        },
        AI_USER_ID,
      );
    }
    await channel.sendMessage({
      text: answer,
      user_id: AI_USER_ID,
      [ASKED_BY]: askerId,
      attachments: runAttachments.map(
        (attachment) => attachment as unknown as Record<string, unknown>,
      ),
    } as Record<string, unknown>);

    try {
      await channel.sendEvent({ type: 'typing.stop', user_id: AI_USER_ID } as never);
    } catch {
      /* ignore */
    }

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error('POST /api/run-chat/[chatId]/ai error:', errorCode(err));

    // Surface failure in-chat so tagging never looks like a no-op. Only once the switch was read as on.
    if (switchedOn) try {
      const supabase = createServerClient();
      const { data: chat } = await supabase
        .from('run_chats')
        .select('activity_id')
        .eq('id', chatId)
        .maybeSingle();
      if (chat?.activity_id) {
        const stream = getStreamServerClient();
        await ensureAiUser(stream);
        const channel = stream.channel(CHANNEL_TYPE, channelId(chat.activity_id));
        await channel.sendMessage({
          text: '⚠️ מאמן ה-AI נתקל בשגיאה. נסו שוב בעוד רגע.',
          user_id: AI_USER_ID,
        });
      }
    } catch (postErr) {
      console.error('Failed to post AI error message:', errorCode(postErr));
    }

    return NextResponse.json(internalErrorBody(), { status: 500 });
  } finally {
    if (claimed) releaseAiTurn(chatId);
  }
}
