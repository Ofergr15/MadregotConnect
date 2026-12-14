/**
 * RACE-DAY CHECK (round 11, task 301; Valencia 2026-12-06). One READY / NOT READY answer for a
 * race, from the production app's own READ-ONLY routes. Nothing is written: every request is a
 * plain GET, and the script refuses any other method.
 *
 *   node scripts/race-day-check.ts --event <eventId> [--base https://www.madregot.app] [--json]
 *   env: RACE_CHECK_TOKEN  a STAFF access token (Bearer) — preflight + status are staff-only
 *        EXPECTED_VERSION  optional: the version that must be live (GET /api/version)
 *
 * (Node ≥ 23.6 runs this .ts file directly; older Node: `npx tsx scripts/race-day-check.ts …`.)
 *
 *   version    GET /api/version                         answers; equals EXPECTED_VERSION when set
 *   health     GET /api/health                          not 'down' (503); a late cron tick fails
 *   preflight  GET /api/race-live/{id}/preflight  staff  answers and ready === true; every failing
 *                                                       check is listed by key + reason
 *   status     GET /api/race-live/{id}/status     staff  answers; race errors of the last 10 min warn
 *   board      GET /api/race-live/{id}            staff  the spectator board answers
 *
 * READY = no check failed (warnings are printed, they do not block). Exit 0 READY, 1 NOT READY,
 * 2 bad usage. Output carries only check names, statuses, counts and the preflight's own reasons
 * — never the token, never runner names or positions.
 */

export type Level = 'ok' | 'warn' | 'fail';
export interface CheckResult { key: 'version' | 'health' | 'preflight' | 'status' | 'board'; level: Level; reason: string }
export interface HttpAnswer { status: number; body: unknown }
export interface Answers { version: HttpAnswer; health: HttpAnswer; preflight: HttpAnswer; status: HttpAnswer; board: HttpAnswer }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Transport / auth failures read the same for every route. null = the route answered 200. */
function httpProblem(a: HttpAnswer): string | null {
  if (a.status === 0) return `no answer (${typeof a.body === 'string' ? a.body : 'network error'})`;
  if (a.status === 401) return '401 — RACE_CHECK_TOKEN missing or expired';
  if (a.status === 403) return '403 — the token is not a staff account';
  // Next's missing-route 404 is an HTML page; a handler's own 404 ("no such event") is JSON.
  if (a.status === 404) return typeof a.body === 'object' && a.body ? '404 — no such event' : '404 — route not deployed on this server';
  if (a.status !== 200) return `HTTP ${a.status}`;
  return null;
}

export function judgeVersion(a: HttpAnswer, expected?: string): CheckResult {
  const bad = httpProblem(a);
  if (bad) return { key: 'version', level: 'fail', reason: bad };
  const v = obj(a.body).version;
  if (typeof v !== 'string' || !v) return { key: 'version', level: 'fail', reason: 'no version in the answer' };
  if (expected && v !== expected) return { key: 'version', level: 'fail', reason: `live ${v}, expected ${expected}` };
  return { key: 'version', level: 'ok', reason: `live ${v}` };
}

export function judgeHealth(a: HttpAnswer): CheckResult {
  const b = obj(a.body);
  if (a.status === 503 || b.status === 'down') return { key: 'health', level: 'fail', reason: 'database unreachable (503)' };
  const bad = httpProblem(a);
  if (bad) return { key: 'health', level: 'fail', reason: bad };
  if (b.status === 'ok') return { key: 'health', level: 'ok', reason: 'ok' };
  if (b.status === 'degraded') {
    const late = Object.entries(obj(b.checks)).filter(([, v]) => obj(v).state !== 'ok').map(([k]) => k);
    // Same rule as the preflight: a late cron tick means the race poller is not running.
    return { key: 'health', level: late.includes('cron_tick') ? 'fail' : 'warn', reason: `degraded: ${late.join(', ') || 'unknown'}` };
  }
  return { key: 'health', level: 'fail', reason: `unexpected status ${JSON.stringify(b.status ?? null)}` };
}

export function judgePreflight(a: HttpAnswer): CheckResult[] {
  const bad = httpProblem(a);
  if (bad) return [{ key: 'preflight', level: 'fail', reason: bad }];
  const b = obj(a.body);
  const checks = Array.isArray(b.checks) ? b.checks.map(obj) : [];
  if (typeof b.ready !== 'boolean' || !checks.length) return [{ key: 'preflight', level: 'fail', reason: 'answer has no ready / checks' }];
  const out: CheckResult[] = checks
    .filter((c) => c.level === 'fail' || c.level === 'warn')
    .map((c) => ({ key: 'preflight' as const, level: c.level as Level, reason: `${String(c.key)}: ${String(c.reason ?? '')}` }));
  // Never trust a 'ready' that contradicts its own checks — either one failing is NOT READY.
  if (!b.ready && !out.some((c) => c.level === 'fail')) out.push({ key: 'preflight', level: 'fail', reason: 'preflight says not ready' });
  if (!out.some((c) => c.level === 'fail')) {
    const n = obj(b.numbers);
    out.unshift({ key: 'preflight', level: 'ok', reason: `ready — ${Number(n.sharing ?? 0)} sharing, ${Number(n.optedOut ?? 0)} opted out` });
  }
  return out;
}

export function judgeStatus(a: HttpAnswer): CheckResult {
  const bad = httpProblem(a);
  if (bad) return { key: 'status', level: 'fail', reason: bad };
  const b = obj(a.body);
  const counts = obj(b.counts);
  const errors = Array.isArray(b.errors) ? b.errors.length : 0;
  const summary = `${Number(counts.running ?? 0)} running, ${Number(counts.stale ?? 0)} stale, ${Number(counts.finished ?? 0)} finished`;
  if (errors) return { key: 'status', level: 'warn', reason: `${errors} race error(s) in the last 10 min; ${summary}` };
  return { key: 'status', level: 'ok', reason: summary };
}

export function judgeBoard(a: HttpAnswer): CheckResult {
  const bad = httpProblem(a);
  return bad ? { key: 'board', level: 'fail', reason: bad } : { key: 'board', level: 'ok', reason: 'spectator board answers' };
}

export function raceDayVerdict(a: Answers, expectedVersion?: string): { ready: boolean; results: CheckResult[] } {
  const results = [
    judgeVersion(a.version, expectedVersion),
    judgeHealth(a.health),
    ...judgePreflight(a.preflight),
    judgeStatus(a.status),
    judgeBoard(a.board),
  ];
  return { ready: !results.some((r) => r.level === 'fail'), results };
}

export function formatVerdict(v: { ready: boolean; results: CheckResult[] }, eventId: string, base: string): string {
  const mark: Record<Level, string> = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL' };
  return [
    `race-day check — event ${eventId} on ${base}`,
    ...v.results.map((r) => `  ${mark[r.level]}  ${r.key.padEnd(9)} ${r.reason}`),
    v.ready ? 'READY' : 'NOT READY',
  ].join('\n');
}

/** The only HTTP the script does: GET, no body, no cookies, 15 s timeout. */
export async function readOnlyGet(url: string, token: string | null, fetcher: typeof fetch = fetch): Promise<HttpAnswer> {
  const init: RequestInit = { method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(15_000) };
  if (token) init.headers = { authorization: `Bearer ${token}` };
  try {
    const res = await fetcher(url, init);
    const text = await res.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* keep text */ }
    return { status: res.status, body };
  } catch (e) {
    return { status: 0, body: e instanceof Error ? e.message : String(e) };
  }
}

export async function collectAnswers(base: string, eventId: string, token: string | null, fetcher: typeof fetch = fetch): Promise<Answers> {
  const root = base.replace(/\/$/, '');
  const ev = encodeURIComponent(eventId);
  const [version, health, preflight, status, board] = await Promise.all([
    readOnlyGet(`${root}/api/version`, null, fetcher),
    readOnlyGet(`${root}/api/health`, null, fetcher),
    readOnlyGet(`${root}/api/race-live/${ev}/preflight`, token, fetcher),
    readOnlyGet(`${root}/api/race-live/${ev}/status`, token, fetcher),
    readOnlyGet(`${root}/api/race-live/${ev}`, token, fetcher),
  ]);
  return { version, health, preflight, status, board };
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : undefined;
  };
  const eventId = arg('event');
  if (!eventId) {
    console.error('usage: node scripts/race-day-check.ts --event <eventId> [--base <url>] [--json]   (env RACE_CHECK_TOKEN = staff token)');
    process.exit(2);
  }
  const base = arg('base') || process.env.RACE_CHECK_BASE_URL || 'https://www.madregot.app';
  const token = process.env.RACE_CHECK_TOKEN || null;
  if (!token) console.warn('RACE_CHECK_TOKEN is not set — the staff checks will fail with 401');
  const verdict = raceDayVerdict(await collectAnswers(base, eventId, token), process.env.EXPECTED_VERSION || undefined);
  console.log(args.includes('--json') ? JSON.stringify({ eventId, base, ...verdict }, null, 2) : formatVerdict(verdict, eventId, base));
  process.exit(verdict.ready ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
