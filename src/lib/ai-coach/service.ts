/**
 * Personal AI coach chat — the server side: who may use it, the thread, consent, and one question end to end.
 * The route (app/api/ai-coach) is a thin shell over this. Contract: docs/ai-coach-chat.md.
 *
 * Identity is the verified session only. Nothing in a request names an athlete: the thread, the caps, the consent
 * and the tools are all the caller's own (`athleteId` comes from resolveVerifiedCaller). There is no staff reader in
 * this version, and view-as is refused on every verb because the chat is private to the member.
 */
import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { resolveFeature } from '@/lib/features/flags';
import { athleteFacts, isFeatureEnabled, readEnablementRows } from '@/lib/features/server';
import { youthAthleteIds } from '@/lib/youth/world';
import { aiWithheld } from '@/lib/youth/no-ai';
import { israelToday } from '@/lib/utils';
import {
  AI_COACH_CONSENT_TABLE, AI_COACH_ENV, AI_COACH_FEATURE, AI_COACH_MESSAGES_TABLE, AI_COACH_NOTICE_VERSION, HISTORY_MESSAGES,
  PENDING_STALE_MS, PER_DAY, THREAD_PAGE,
} from './limits';
import {
  capDecision, checkAnswer, detectLang, errorText, parseTopicLabel, refusalText, screenQuestion, topicRefusal, topicSafety,
  type RefusalReason, type UsageToday,
} from './guard';
import { clubDecision, clubTokensSince, monthStartOf, readClubSettings, secondsToNextIsraelMonth } from './club-budget';
import { coachEligibility } from './eligibility';
import { coachSystemPrompt, newCanary } from './prompt';
import { safetyKind, safetyText, type SafetyKind } from './safety';
import { buildCoachTools, runCoachTool } from './tools';
import type { ChatTurn, CoachModel, Usage } from './model';

type Db = ReturnType<typeof createServerClient>;

export interface CoachMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'pending' | 'ok' | 'refused' | 'error';
  createdAt: string;
}

interface Row {
  id: string; athlete_id: string; role: 'user' | 'assistant'; content: string; status: CoachMessage['status'];
  refusal_reason: string | null; input_tokens: number; output_tokens: number; created_at: string; day: string;
}

export function coachErr(
  status: number, code: string, error = code, extra: Record<string, unknown> = {}, headers: Record<string, string> = {},
): Response {
  return NextResponse.json({ error, code, ...extra }, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } });
}

export type CoachGate = { denied: Response } | { denied: null; db: Db; athleteId: string };

export type CoachAccess = 'everyone' | 'owner' | 'tester' | null;

/**
 * The env part of who may use the chat (see AI_COACH_ENV). The owner is the super user (`isSuperUser`, the one
 * address in lib/constants); everyone else needs AI_COACH_FOR_EVERYONE=true, their id in AI_COACH_TESTER_IDS, or the
 * `ai_personal_chat` flag. Anything unreadable reads as "not open": a typo never opens it to the club.
 */
export function coachAccess(
  caller: { athleteId: string | null; isSuperUser: boolean },
  env: Record<string, string | undefined> = process.env,
): CoachAccess {
  if (caller.isSuperUser) return 'owner';
  const ids = (env[AI_COACH_ENV.testerIds] || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (caller.athleteId && ids.includes(caller.athleteId.toLowerCase())) return 'tester';
  if ((env[AI_COACH_ENV.forEveryone] || '').trim().toLowerCase() === 'true') return 'everyone';
  return null;
}

/**
 * AI_COACH_FOR_EVERYONE is a default, not an override: the feature flag's own "off" row (the club's, or one closer to
 * the member) still closes the chat. Flags that can't be read close it too, since an "off" may be among them.
 */
async function openForEveryone(db: Db, athleteId: string): Promise<boolean> {
  const [read, facts] = await Promise.all([readEnablementRows([AI_COACH_FEATURE], db), athleteFacts(athleteId, db)]);
  if (read.failed || !facts) return false;
  const r = resolveFeature(AI_COACH_FEATURE, read.rows ?? [], facts);
  return r.source ? r.enabled : true;
}

/** Session → own athlete row → not in view-as. All a member needs to withdraw or delete what is theirs. */
export async function ownChatGate(request: Request): Promise<{ denied: Response } | { denied: null; db: Db; athleteId: string; caller: Awaited<ReturnType<typeof resolveVerifiedCaller>>['caller'] }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId) return { denied: coachErr(403, 'no_identity', 'No athlete profile') };
  // The chat is private to the member: not even an admin viewing as them reads it.
  if (caller.viewingAsBy) return { denied: coachErr(403, 'view_as', 'Not available while viewing as someone else') };
  return { denied: null, db: createServerClient(), athleteId: caller.athleteId, caller };
}

/** ownChatGate → open for THEM → not a youth, not under 18. Fails closed on every read behind the last two. */
export async function aiCoachGate(request: Request): Promise<CoachGate> {
  const own = await ownChatGate(request);
  if (own.denied) return own;
  const { db, athleteId, caller } = own;
  const access = coachAccess(caller);
  const open = access === 'everyone' ? await openForEveryone(db, athleteId)
    : access !== null || (await isFeatureEnabled(AI_COACH_FEATURE, athleteId, db));
  if (!open) return { denied: coachErr(404, 'feature_off', 'not found') };
  // No AI for youth (owner rule 14.12), whatever the flag says. A failed youth read refuses too.
  if (aiWithheld(await youthAthleteIds(db as never), athleteId, athleteId)) {
    return { denied: coachErr(403, 'youth_no_ai', 'The AI coach is not available for this account') };
  }
  const age = await coachEligibility(db, { athleteId, email: caller.email }, israelToday(new Date()));
  if (age === 'youth') return { denied: coachErr(403, 'youth_no_ai', 'The AI coach is not available for this account') };
  if (age === 'under_18') return { denied: coachErr(403, 'under_18', 'The AI coach is for members aged 18 or over') };
  if (age === 'gone') return { denied: coachErr(403, 'no_identity', 'No athlete profile') };
  if (age === 'unknown') return { denied: coachErr(503, 'age_check_failed', 'Could not check who may use the AI coach') };
  return { denied: null, db, athleteId };
}

const toMessage = (r: Row): CoachMessage =>
  ({ id: r.id, role: r.role, content: r.content, status: r.status, createdAt: r.created_at });

// ── Time ────────────────────────────────────────────────────────────────────

export function secondsToIsraelMidnight(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Math.max(1, 86_400 - (n('hour') * 3600 + n('minute') * 60 + n('second')));
}

// ── Reads ───────────────────────────────────────────────────────────────────

export async function hasConsent(db: Db, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from(AI_COACH_CONSENT_TABLE).select('notice_version').eq('athlete_id', athleteId).maybeSingle();
  if (error) throw error;
  return !!data && Number(data.notice_version) >= AI_COACH_NOTICE_VERSION;
}

async function todaysRows(db: Db, athleteId: string, day: string): Promise<Row[]> {
  const { data, error } = await db.from(AI_COACH_MESSAGES_TABLE)
    .select('id, role, status, input_tokens, output_tokens, created_at')
    .eq('athlete_id', athleteId).eq('day', day);
  if (error) throw error;
  return (data || []) as Row[];
}

export function usageOf(rows: Row[], now: Date): UsageToday {
  const minuteAgo = new Date(now.getTime() - 60_000).toISOString();
  const questions = rows.filter((r) => r.role === 'user');
  return {
    questionsToday: questions.length,
    questionsLastMinute: questions.filter((r) => r.created_at >= minuteAgo).length,
    tokensToday: rows.reduce((s, r) => s + (r.input_tokens || 0) + (r.output_tokens || 0), 0),
  };
}

/** What the member still has here, whatever notice version they accepted: decides whether a closed page offers to withdraw. */
export async function ownRecord(db: Db, athleteId: string): Promise<{ consent: boolean; chat: boolean }> {
  const [consent, chat] = await Promise.all([
    db.from(AI_COACH_CONSENT_TABLE).select('athlete_id').eq('athlete_id', athleteId).maybeSingle(),
    db.from(AI_COACH_MESSAGES_TABLE).select('id').eq('athlete_id', athleteId).is('cleared_at', null).limit(1),
  ]);
  if (consent.error) throw consent.error;
  if (chat.error) throw chat.error;
  return { consent: !!consent.data, chat: !!(chat.data as unknown[] | null)?.length };
}

export async function readThread(db: Db, athleteId: string, now: Date) {
  const { data, error } = await db.from(AI_COACH_MESSAGES_TABLE)
    .select('id, role, content, status, created_at')
    .eq('athlete_id', athleteId).is('cleared_at', null)
    .order('created_at', { ascending: false }).limit(THREAD_PAGE);
  if (error) throw error;
  const messages = ((data || []) as Row[]).slice().reverse().map(toMessage);
  const usage = usageOf(await todaysRows(db, athleteId, israelToday(now)), now);
  return {
    consent: await hasConsent(db, athleteId),
    messages,
    questionsLeft: Math.max(0, PER_DAY - usage.questionsToday),
    perDay: PER_DAY,
  };
}

/** The answered turns the model may see. Refused, failed and pending turns are never sent back to the model. */
async function history(db: Db, athleteId: string): Promise<ChatTurn[]> {
  const { data, error } = await db.from(AI_COACH_MESSAGES_TABLE)
    .select('role, content, created_at')
    .eq('athlete_id', athleteId).eq('status', 'ok').is('cleared_at', null)
    .order('created_at', { ascending: false }).limit(HISTORY_MESSAGES);
  if (error) throw error;
  const out: ChatTurn[] = [];
  for (const r of ((data || []) as Row[]).slice().reverse()) {
    const last = out[out.length - 1];
    if (last?.role === r.role) last.content += `\n${r.content}`;
    else out.push({ role: r.role, content: r.content });
  }
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}

// ── Writes ──────────────────────────────────────────────────────────────────

/**
 * The member accepted the notice AND confirmed being 18 or over (the route refuses without it): the stored version is
 * the record of both (AI_COACH_NOTICE_VERSION).
 */
export async function giveConsent(db: Db, athleteId: string): Promise<void> {
  const { error } = await db.from(AI_COACH_CONSENT_TABLE)
    .upsert({ athlete_id: athleteId, notice_version: AI_COACH_NOTICE_VERSION, consented_at: new Date().toISOString() }, { onConflict: 'athlete_id' });
  if (error) throw error;
}

/** Withdraw: the consent row goes, so every later question is refused (409). The chat stays unless they ask. */
export async function withdrawConsent(db: Db, athleteId: string, opts: { deleteChat: boolean }): Promise<void> {
  const { error } = await db.from(AI_COACH_CONSENT_TABLE).delete().eq('athlete_id', athleteId);
  if (error) throw error;
  if (opts.deleteChat) await clearThread(db, athleteId);
}

/**
 * What a cleared row keeps: that a question was asked, when, and its tokens. The text goes, and so does the reason it was
 * refused (`safety_self_harm` says as much as the text) with the model fields, whose absence marks a safety answer.
 */
const CLEARED = { content: '-', refusal_reason: null, provider: null, model: null };

/**
 * "Clear chat". The member clears their own rows only (`.eq('athlete_id', <caller>)`); consent stays. Rows from earlier
 * months are deleted. This month's rows lose their text and labels but stay, with their tokens, as the usage record: deleting
 * them would hand the member a fresh daily allowance (ask 25, clear, ask 25 more) and lower the club's monthly count
 * (club-budget.ts). The retention job deletes them after 90 days.
 */
export async function clearThread(db: Db, athleteId: string, now: Date = new Date()): Promise<void> {
  const monthStart = monthStartOf(israelToday(now));
  const old = await db.from(AI_COACH_MESSAGES_TABLE).delete().eq('athlete_id', athleteId).lt('day', monthStart);
  if (old.error) throw old.error;
  const kept = await db.from(AI_COACH_MESSAGES_TABLE)
    .update({ ...CLEARED, cleared_at: now.toISOString() })
    .eq('athlete_id', athleteId).gte('day', monthStart).is('cleared_at', null);
  if (kept.error) throw kept.error;
}

// One question per member at a time on this instance; the `pending` row covers the other instances.
const inFlight = new Set<string>();

/**
 * Pain, an emergency or distress: the fixed answer (./safety.ts). Nothing is sent to the model, so the club's pause, the
 * budget, a missing key and the daily limit don't hold it back. Stored as `refused`, which keeps it out of the history
 * later questions send. There is no limit on the answer: it costs no model call. The limit is on what is stored: past the
 * member's daily or per-minute limit it is answered but not stored, so repeating it can't fill the table.
 */
async function answerSafely(db: Db, athleteId: string, text: string, kind: SafetyKind, now: Date): Promise<AskResult> {
  const day = israelToday(now);
  const at = new Date(now.getTime() + 1).toISOString();
  const reply: CoachMessage = { id: crypto.randomUUID(), role: 'assistant', content: safetyText(kind, detectLang(text)), status: 'refused', createdAt: at };
  let questionsLeft: number | undefined;
  // Whatever happens to the record, the member gets the answer.
  try {
    const usage = usageOf(await todaysRows(db, athleteId, day), now);
    const cap = capDecision(usage, secondsToIsraelMidnight(now));
    // The day's real count: a full minute is not a full day.
    questionsLeft = Math.max(0, PER_DAY - usage.questionsToday - (cap.ok ? 1 : 0));
    if (cap.ok) {
      const base = { athlete_id: athleteId, status: 'refused', refusal_reason: `safety_${kind}`, day };
      const { error } = await db.from(AI_COACH_MESSAGES_TABLE).insert([
        { ...base, id: crypto.randomUUID(), role: 'user', content: text, created_at: now.toISOString() },
        { ...base, id: reply.id, role: 'assistant', content: reply.content, created_at: at },
      ]);
      if (error) console.error('[ai-coach] safety answer not stored', { athleteId, code: error.code });
    }
  } catch (err) {
    console.error('[ai-coach] safety answer not stored', { athleteId, error: err instanceof Error ? err.name : 'unknown' });
  }
  return { status: 200, body: { reply, ...(questionsLeft === undefined ? {} : { questionsLeft }) } };
}

export interface AskResult { status: number; body: Record<string, unknown>; headers?: Record<string, string> }

/**
 * One question, every guardrail in order (see ./guard.ts for the list). The question row is written first as
 * `pending`, so a second request from the same member sees it and waits; every outcome — answered, refused, failed —
 * is stored with its reason and tokens.
 */
export async function askCoach(opts: {
  db: Db; athleteId: string; text: string; model: CoachModel | null; now?: Date;
}): Promise<AskResult> {
  const { db, athleteId, text, model } = opts;
  const now = opts.now ?? new Date();
  const day = israelToday(now);
  const lang = detectLang(text);

  // Before every limit: someone who writes "chest pain" must not be told the coach is resting until next month.
  const safety = safetyKind(text);
  if (safety && (await hasConsent(db, athleteId))) return answerSafely(db, athleteId, text, safety, now);

  if (!model) return { status: 503, body: { code: 'ai_unavailable', error: 'The AI coach is not configured' } };
  // The club's off switch (app_settings, no redeploy). Before consent: a paused chat asks nobody to agree to anything.
  const club = await readClubSettings(db);
  if (!club.enabled) return { status: 503, body: { code: 'ai_paused', error: 'The AI coach is paused' } };
  if (!(await hasConsent(db, athleteId))) return { status: 409, body: { code: 'consent_required', error: 'Consent required' } };

  const rows = await todaysRows(db, athleteId, day);
  const staleBefore = new Date(now.getTime() - PENDING_STALE_MS).toISOString();
  if (inFlight.has(athleteId) || rows.some((r) => r.role === 'user' && r.status === 'pending' && r.created_at >= staleBefore)) {
    return { status: 409, body: { code: 'busy', error: 'Still answering your previous question' } };
  }
  const cap = capDecision(usageOf(rows, now), secondsToIsraelMidnight(now));
  if (!cap.ok) {
    return {
      status: 429, body: { code: cap.code, error: 'Limit reached', retryAfterSec: cap.retryAfterSec },
      headers: { 'Retry-After': String(cap.retryAfterSec) },
    };
  }
  // The club's monthly cap, every member together (club-budget.ts). Read after the member's own caps: it sums the month.
  const toMidnight = secondsToIsraelMidnight(now);
  const month = clubDecision(club, await clubTokensSince(db, monthStartOf(day)), secondsToNextIsraelMonth(day, toMidnight));
  if (!month.ok) {
    if (month.code === 'ai_paused') return { status: 503, body: { code: 'ai_paused', error: 'The AI coach is paused' } };
    console.warn('[ai-coach] club monthly cap reached', { cap: club.monthlyTokenCap });
    return {
      status: 429, body: { code: month.code, error: 'Limit reached', retryAfterSec: month.retryAfterSec },
      headers: { 'Retry-After': String(month.retryAfterSec) },
    };
  }

  inFlight.add(athleteId);
  try {
    const { data: q, error: qErr } = await db.from(AI_COACH_MESSAGES_TABLE)
      .insert({ athlete_id: athleteId, role: 'user', content: text, status: 'pending', day, created_at: now.toISOString() })
      .select('id').single();
    if (qErr) throw qErr;
    const questionId = (q as { id: string }).id;
    const usage: Usage = { input: 0, output: 0 };

    const finish = async (
      status: 'ok' | 'refused' | 'error', content: string, extra: { reason?: RefusalReason; toolCalls?: string[] } = {},
    ): Promise<AskResult> => {
      const { data: asked, error: askedErr } = await db.from(AI_COACH_MESSAGES_TABLE)
        .update({ status, refusal_reason: extra.reason ?? null }).eq('id', questionId).eq('athlete_id', athleteId)
        .select('id, cleared_at');
      const question = ((asked ?? []) as Array<{ cleared_at: string | null }>)[0];
      // The account (and with it the chat) was deleted while the model was answering: write nothing back.
      if (!askedErr && !question) return { status: 403, body: { code: 'no_identity', error: 'No athlete profile' } };
      // Cleared meanwhile: keep the tokens for the count, not the words or the reason.
      const cleared = question?.cleared_at ?? null;
      if (cleared && extra.reason) {
        const { error } = await db.from(AI_COACH_MESSAGES_TABLE).update(CLEARED).eq('id', questionId).eq('athlete_id', athleteId);
        if (error) throw error;
      }
      const { data: a, error: aErr } = await db.from(AI_COACH_MESSAGES_TABLE).insert({
        athlete_id: athleteId, role: 'assistant', content, cleared_at: cleared, status, refusal_reason: extra.reason ?? null,
        provider: model.provider, model: model.model, input_tokens: usage.input, output_tokens: usage.output,
        tool_calls: extra.toolCalls ?? [], day, created_at: new Date(now.getTime() + 1).toISOString(),
        ...(cleared ? CLEARED : {}),
      }).select('id, role, content, status, created_at').single();
      if (aErr) throw aErr;
      // The log line every answer leaves: who (id only), what happened, what it cost. Never the text.
      const line = { athleteId, status, reason: extra.reason ?? null, provider: model.provider, model: model.model,
        inputTokens: usage.input, outputTokens: usage.output, tools: extra.toolCalls?.length ?? 0 };
      if (status === 'refused') console.warn('[ai-coach] refused', line);
      else console.info('[ai-coach] answer', line);
      return {
        status: status === 'error' ? 502 : 200,
        body: { reply: { ...toMessage(a as Row), content }, questionsLeft: Math.max(0, cap.questionsLeft - 1), ...(status === 'error' ? { code: 'model_error' } : {}) },
      };
    };

    // Asked again before every model call and before an answer is stored: withdrawing takes effect at once.
    const consented = () => hasConsent(db, athleteId);
    const withdrawn = async (toolCalls?: string[]): Promise<AskResult> => {
      await finish('refused', refusalText(lang), { reason: 'consent_withdrawn', toolCalls });
      return { status: 409, body: { code: 'consent_required', error: 'Consent required' } };
    };

    // 3. Free pattern screen.
    const screen = screenQuestion(text);
    if (screen.verdict === 'refuse') return await finish('refused', refusalText(lang), { reason: screen.reason });

    try {
      // 4. Topic check: the question alone, no tools, no history, no data.
      if (!(await consented())) return await withdrawn();
      const topic = await model.classify(text);
      usage.input += topic.usage.input; usage.output += topic.usage.output;
      const label = parseTopicLabel(topic.label);
      const health = topicSafety(label);
      if (health) return await finish('refused', safetyText(health, lang), { reason: `safety_${health}` });
      const off = topicRefusal(label);
      if (off) return await finish('refused', refusalText(lang), { reason: off });

      // 5. Main call, tools bound to this member. The model asks `mayCall` before each of its rounds.
      if (!(await consented())) return await withdrawn();
      const tools = buildCoachTools(db, athleteId, day);
      const canary = newCanary();
      const weekday = now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Jerusalem' });
      const turns = [...(await history(db, athleteId)), { role: 'user' as const, content: text }];
      const res = await model.respond({
        system: coachSystemPrompt({ today: day, weekday, canary }),
        messages: turns,
        tools,
        callTool: (name, args) => runCoachTool(tools, name, args),
        mayCall: consented,
      });
      usage.input += res.usage.input; usage.output += res.usage.output;
      if (res.stopped || !(await consented())) return await withdrawn(res.toolCalls);

      // 6. Answer check.
      const checked = checkAnswer(res.text, canary);
      if (!checked.ok) return await finish('refused', refusalText(lang), { reason: checked.reason, toolCalls: res.toolCalls });
      return await finish('ok', checked.text, { toolCalls: res.toolCalls });
    } catch (err) {
      console.error('[ai-coach] model call failed', { athleteId, error: err instanceof Error ? err.name : 'unknown' });
      return await finish('error', errorText(lang));
    }
  } finally {
    inFlight.delete(athleteId);
  }
}
