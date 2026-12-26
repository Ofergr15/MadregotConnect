import * as Sentry from '@sentry/nextjs';
import type { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

// A week's plan read from a file: what may be sent, and what came back. The old planner and the week table both read through
// here, so every way it can fail has one sentence (messages `planner.file`) and one report.

export const PLAN_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'];
/**
 * The most that can fit: a body of 4.5 MB (4,718,592 bytes at its widest reading), where a file grows by a third, with 1 KB left
 * for the rest. Nothing that could pass is refused here; what the platform still refuses is a 413, with the same sentence.
 */
export const PLAN_FILE_MAX_BYTES = 3_538_000;

/** The keys of `planner.file`. */
export type PlanFileFailure =
  | 'tooLarge' | 'badType' | 'heic' | 'locked' | 'damaged' | 'notOpened' // the file
  | 'empty' | 'slow' | 'broken' | 'offline' | 'busy' | 'credits' | 'signedOut' | 'noProgram' | 'failed'; // the reading

export class PlanFileError extends Error {
  constructor(readonly why: PlanFileFailure, readonly status?: number) {
    super(why);
    this.name = 'PlanFileError';
  }
}

const BY_NAME: Array<[RegExp, string]> = [
  [/\.pdf$/i, 'application/pdf'], [/\.jpe?g$/i, 'image/jpeg'], [/\.png$/i, 'image/png'], [/\.webp$/i, 'image/webp'],
  [/\.gif$/i, 'image/gif'], [/\.hei[cf]$/i, 'image/heic'],
];
const known = (t: string) => PLAN_FILE_TYPES.includes(t) || /^image\/hei[cf]/.test(t);
/** Some pickers give a file with no type, or a general one: its name says it then. */
export const planFileType = (file: File): string =>
  known(file.type) ? file.type : BY_NAME.find(([re]) => re.test(file.name))?.[1] || file.type;

/** Why this file cannot be sent, before anything is. null = it can. */
export function planFileProblem(file: File): PlanFileFailure | null {
  const type = planFileType(file);
  if (/^image\/hei[cf]/.test(type)) return 'heic';
  if (!PLAN_FILE_TYPES.includes(type)) return 'badType';
  if (!file.size) return 'notOpened';
  return file.size > PLAN_FILE_MAX_BYTES ? 'tooLarge' : null;
}

/** The body fields of a file. A file the device cannot open (still in the cloud, say) is a failure, not an endless wait. */
export function planFileBody(file: File): Promise<{ image: string; imageMediaType: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const image = String(r.result ?? '').split(',')[1];
      if (image) resolve({ image, imageMediaType: planFileType(file) }); else reject(new PlanFileError('notOpened'));
    };
    r.onerror = () => reject(new PlanFileError('notOpened'));
    r.readAsDataURL(file);
  });
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function stepOf(x: unknown): WorkoutStep | null {
  if (!isObject(x)) return null;
  const { repeatSteps, ...rest } = x;
  if (repeatSteps == null) return rest as unknown as WorkoutStep;
  const inner = Array.isArray(repeatSteps) ? repeatSteps.map(stepOf) : [null];
  return inner.includes(null) ? null : { ...rest, repeatSteps: inner } as unknown as WorkoutStep;
}

function workoutOf(x: unknown): ParsedWorkout | null {
  if (!isObject(x)) return null;
  const day = typeof x.dayOfWeek === 'string' && x.dayOfWeek.trim() ? Number(x.dayOfWeek) : x.dayOfWeek;
  if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) return null;
  const steps = x.steps == null ? [] : Array.isArray(x.steps) ? x.steps.map(stepOf) : [null];
  if (steps.includes(null)) return null;
  return { ...x, dayOfWeek: day, name: typeof x.name === 'string' ? x.name : '', steps } as unknown as ParsedWorkout;
}

/** The week as the screens can draw it, or null: a day or a step that is not one would take the page down when it is drawn. */
export function readPlan(json: unknown): ParsedWeeklyPlan | null {
  if (!isObject(json) || !Array.isArray(json.workouts)) return null;
  const workouts = json.workouts.map(workoutOf);
  return workouts.includes(null) ? null : { ...json, workouts } as ParsedWeeklyPlan;
}

const BY_CODE: Record<string, PlanFileFailure> = {
  no_program: 'noProgram', empty_parse: 'empty', insufficient_credits: 'credits', parse_timeout: 'slow', file_too_large: 'tooLarge', rate_limited: 'busy',
};
const FILE_WHY: Record<string, PlanFileFailure> = { heic: 'heic', unknown: 'badType', locked: 'locked', damaged: 'damaged', large: 'tooLarge' };

function failureOf(status: number, body: unknown): PlanFileFailure {
  const { code, why } = (isObject(body) ? body : {}) as { code?: unknown; why?: unknown };
  if (typeof why === 'string' && FILE_WHY[why]) return FILE_WHY[why];
  if (typeof code === 'string' && BY_CODE[code]) return BY_CODE[code];
  if (status === 413) return 'tooLarge';   // the platform's own answer: a page or plain text, before our code
  if (status === 415) return 'badType';
  if (status === 504 || status === 408) return 'slow';
  if (status === 401 || status === 403) return 'signedOut';
  return status === 429 || status === 503 ? 'busy' : 'failed';
}

/** Sends to a reading route and gives the week, or throws a PlanFileError. A stop by the coach goes through as it is. */
export async function askPlanReader(url: string, init: RequestInit): Promise<ParsedWeeklyPlan> {
  let res: Response, raw: string;
  try {
    res = await fetch(url, init);
    raw = await res.text();
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new PlanFileError('offline');
  }
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* a page of the platform, not an answer of ours */ }
  if (!res.ok) throw new PlanFileError(failureOf(res.status, body), res.status);
  const plan = readPlan(body);
  if (!plan) throw new PlanFileError('broken', res.status);
  if (!plan.workouts.length) throw new PlanFileError('empty', res.status);
  return plan;
}

/**
 * To Sentry: most of these never reach our server, so nothing else knows of them. The kind of file and its size only, never its
 * name or what is in it.
 */
export function reportPlanFile(screen: 'planner' | 'week-table', why: PlanFileFailure, file: File | null, status?: number): void {
  if (why === 'noProgram') return; // an ordinary answer
  try {
    Sentry.captureMessage(`Plan file not read: ${why}`, {
      level: 'warning',
      tags: { kind: 'plan-file', screen, why, status: String(status ?? 'none') },
      extra: { fileType: file ? planFileType(file) || 'unknown' : 'none', sizeKb: file ? Math.round(file.size / 1024) : null },
    });
  } catch {
    // never the reason a screen fails
  }
}
