import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { RETENTION_RULES, cutoffFor, filtersFor, DAY_MS, type RetentionRule } from '@/lib/retention/policy';
import { runRetention, retentionModeFromEnv, type RetentionDb } from '@/lib/retention/run';

/** Records every builder call; answers per table. */
type Call = { table: string; kind: 'select' | 'delete'; ops: unknown[][] };
function fakeDb(answer: (c: Call) => { count: number | null; error: { message: string; code?: string } | null } | Error) {
  const calls: Call[] = [];
  const db: RetentionDb = {
    from(table: string) {
      const mk = (kind: Call['kind']) => {
        const c: Call = { table, kind, ops: [] };
        calls.push(c);
        const q: Record<string, unknown> = {};
        for (const m of ['lt', 'in', 'neq', 'not', 'or']) q[m] = (...a: unknown[]) => { c.ops.push([m, ...a]); return q; };
        q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
          const a = answer(c);
          return (a instanceof Error ? Promise.reject(a) : Promise.resolve(a)).then(res, rej);
        };
        return q as never;
      };
      return { select: () => mk('select'), delete: () => mk('delete') };
    },
  };
  return { db, calls };
}

const NOW = Date.UTC(2026, 11, 6, 2, 50); // Valencia morning
const rule = (id: string) => RETENTION_RULES.find((r) => r.id === id)!;

describe('policy', () => {
  it('cutoff = now − days', () => {
    expect(cutoffFor(rule('race_positions'), NOW)).toBe(new Date(NOW - 2 * DAY_MS).toISOString());
    expect(cutoffFor(rule('notifications'), NOW)).toBe(new Date(NOW - 400 * DAY_MS).toISOString());
  });
  it('rule ids and tables are unique; every window is positive', () => {
    expect(new Set(RETENTION_RULES.map((r) => r.id)).size).toBe(RETENTION_RULES.length);
    expect(new Set(RETENTION_RULES.map((r) => r.table)).size).toBe(RETENTION_RULES.length);
    for (const r of RETENTION_RULES) expect(r.days).toBeGreaterThan(0);
  });
  it('notifications: only sent/cancelled, never recurring, never an idempotency ledger row', () => {
    const f = filtersFor(rule('notifications'), NOW);
    expect(f).toContainEqual({ op: 'in', column: 'status', values: ['sent', 'cancelled'] });
    expect(f).toContainEqual({ op: 'neq', column: 'schedule_type', value: 'recurring' });
    expect(f).toContainEqual({ op: 'or', expr: 'url.is.null,url.not.like."#ledger:*"' });
  });
  it('email_log keeps bounces and complaints', () => {
    expect(filtersFor(rule('email_log'), NOW)).toContainEqual({ op: 'notIn', column: 'status', values: ['bounced', 'complained'] });
  });
});

// ---------------------------------------------------------------------------
// Doc parity (T-38). docs/data-retention.md is the human copy of RETENTION_RULES.
// We parse the doc's rules TABLE (not a substring search) and compare both ways,
// keyed by table name: same set of tables, same "measured on" column, same window
// in days, and "also required to delete" is '—' exactly when the rule has no extras.
// ---------------------------------------------------------------------------

const DOC_URL = new URL('../../docs/data-retention.md', import.meta.url);
const NONE = '—';

interface DocRow { table: string; column: string; days: number | null; window: string; alsoRequired: string; line: number }

/** Pipe-split one markdown table row, dropping the outer empty cells. */
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
/** `` `foo` `` → foo; anything else is returned as-is so a bad cell shows up in the diff. */
const unticked = (c: string) => /^`([^`]+)`$/.exec(c)?.[1] ?? c;

/** Finds the table whose header starts `| table | measured on | window |` and returns its rows. */
function parseDocTable(doc: string): DocRow[] {
  const lines = doc.split('\n');
  const head = lines.findIndex((l) => /^\|\s*table\s*\|\s*measured on\s*\|\s*window\s*\|/.test(l));
  if (head < 0) throw new Error('docs/data-retention.md: rules table (header "| table | measured on | window | …") not found');
  const header = cells(lines[head]);
  const col = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`docs/data-retention.md: rules table has no "${name}" column`);
    return i;
  };
  const [iTable, iOn, iWin, iAlso] = [col('table'), col('measured on'), col('window'), col('also required to delete')];
  const rows: DocRow[] = [];
  for (let i = head + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) {
    const c = cells(lines[i]);
    const m = /^(\d+) days?$/.exec(c[iWin] ?? '');
    rows.push({ table: unticked(c[iTable] ?? ''), column: unticked(c[iOn] ?? ''), days: m ? Number(m[1]) : null, window: c[iWin] ?? '', alsoRequired: c[iAlso] ?? '', line: i + 1 });
  }
  return rows;
}

/** Every disagreement between the code rules and the doc rows, as one human-readable line each. */
function retentionDocMismatches(rules: readonly RetentionRule[], rows: DocRow[]): string[] {
  const out: string[] = [];
  const byTable = new Map<string, DocRow>();
  for (const r of rows) {
    if (byTable.has(r.table)) out.push(`${r.table}: listed twice in the doc table (line ${r.line})`);
    else byTable.set(r.table, r);
    if (r.days === null) out.push(`${r.table}: doc window "${r.window}" (line ${r.line}) is not "<N> days"`);
  }
  const codeTables = new Set(rules.map((r) => r.table));
  for (const rule of rules) {
    const row = byTable.get(rule.table);
    if (!row) { out.push(`${rule.table}: rule '${rule.id}' (${rule.days} days on ${rule.column}) is in policy.ts but missing from the doc table`); continue; }
    if (row.column !== rule.column) out.push(`${rule.table}: measured on — doc says "${row.column}", policy.ts says "${rule.column}"`);
    if (row.days !== null && row.days !== rule.days) out.push(`${rule.table}: window — doc says ${row.days} days, policy.ts says ${rule.days} days`);
    const docHasExtras = row.alsoRequired !== NONE && row.alsoRequired !== '';
    if (docHasExtras !== rule.extra.length > 0) out.push(`${rule.table}: "also required to delete" is "${row.alsoRequired}" but policy.ts has ${rule.extra.length} extra condition(s)`);
  }
  for (const row of rows) if (!codeTables.has(row.table)) out.push(`${row.table}: in the doc table (line ${row.line}) but no rule in policy.ts`);
  return out;
}

/**
 * Known doc/code disagreements, each waiting for an owner decision (retention is a privacy call,
 * so the test must not silently pick a side). Entries are exact mismatch lines from
 * retentionDocMismatches. Empty on 17.12: doc and code agreed. A stale entry fails the test too.
 */
const KNOWN_MISMATCHES: readonly string[] = [];

describe('docs/data-retention.md parity with RETENTION_RULES', () => {
  const doc = readFileSync(DOC_URL, 'utf8');

  it('the doc table and policy.ts agree (tables, measured-on column, window, extras)', () => {
    const found = retentionDocMismatches(RETENTION_RULES, parseDocTable(doc));
    const unexpected = found.filter((m) => !KNOWN_MISMATCHES.includes(m));
    expect(unexpected, `docs/data-retention.md and src/lib/retention/policy.ts disagree:\n  ${unexpected.join('\n  ')}\nFix one side (owner decides), or allowlist in KNOWN_MISMATCHES with a reason.`).toEqual([]);
    const stale = KNOWN_MISMATCHES.filter((m) => !found.includes(m));
    expect(stale, 'KNOWN_MISMATCHES entries that no longer happen: remove them').toEqual([]);
  });

  it('parses one row per rule (guards the parser itself)', () => {
    expect(parseDocTable(doc).map((r) => r.table).sort()).toEqual(RETENTION_RULES.map((r) => r.table).sort());
  });

  describe('fails with a clear message when the two drift (mutated copies of the real doc)', () => {
    const rowLine = (table: string) => doc.split('\n').find((l) => l.startsWith(`| \`${table}\` |`))!;
    const diff = (d: string) => retentionDocMismatches(RETENTION_RULES, parseDocTable(d));

    it('a rule missing from the doc', () => {
      expect(diff(doc.replace(rowLine('push_deliveries') + '\n', ''))).toEqual([
        "push_deliveries: rule 'push_deliveries' (90 days on sent_at) is in policy.ts but missing from the doc table",
      ]);
    });
    it('a doc row for a rule that no longer exists', () => {
      const extra = '| `old_table` | `created_at` | 30 days | — | — |';
      expect(diff(doc.replace(rowLine('login_handoffs'), `${rowLine('login_handoffs')}\n${extra}`))).toEqual([
        expect.stringMatching(/^old_table: in the doc table \(line \d+\) but no rule in policy\.ts$/),
      ]);
    });
    it('a different period', () => {
      expect(diff(doc.replace(rowLine('ai_coach_messages'), rowLine('ai_coach_messages').replace('90 days', '180 days')))).toEqual([
        'ai_coach_messages: window — doc says 180 days, policy.ts says 90 days',
      ]);
    });
    it('a period the parser cannot read', () => {
      expect(diff(doc.replace(rowLine('email_log'), rowLine('email_log').replace('365 days', '1 year')))).toEqual([
        expect.stringMatching(/^email_log: doc window "1 year" \(line \d+\) is not "<N> days"$/),
      ]);
    });
    it('a different measured-on column', () => {
      expect(diff(doc.replace(rowLine('race_positions'), rowLine('race_positions').replace('`at`', '`created_at`')))).toEqual([
        'race_positions: measured on — doc says "created_at", policy.ts says "at"',
      ]);
    });
    it('the doc drops the extra conditions of a rule', () => {
      expect(diff(doc.replace(rowLine('email_log'), '| `email_log` | `created_at` | 365 days | — | — |'))).toEqual([
        'email_log: "also required to delete" is "—" but policy.ts has 1 extra condition(s)',
      ]);
    });
    it('a duplicated row', () => {
      expect(diff(doc.replace(rowLine('login_codes'), `${rowLine('login_codes')}\n${rowLine('login_codes')}`))).toEqual([
        expect.stringMatching(/^login_codes: listed twice in the doc table \(line \d+\)$/),
      ]);
    });
    it('a policy.ts rule changed in code but not in the doc', () => {
      const rules = RETENTION_RULES.map((r) => (r.id === 'client_events' ? { ...r, days: 30 } : r));
      expect(retentionDocMismatches(rules, parseDocTable(doc))).toEqual(['client_events: window — doc says 90 days, policy.ts says 30 days']);
    });
    it('the table header is renamed', () => {
      expect(() => parseDocTable(doc.replace('| table | measured on | window |', '| data | measured on | window |'))).toThrow(/rules table .* not found/);
    });
  });
});

describe('runRetention', () => {
  let n = 0;
  beforeEach(() => { n = 0; });

  it('dry-run by default: counts with head:true selects, deletes nothing', async () => {
    const { db, calls } = fakeDb(() => ({ count: ++n, error: null }));
    const report = await runRetention(db, { nowMs: NOW });
    expect(report.mode).toBe('dry-run');
    expect(calls.every((c) => c.kind === 'select')).toBe(true);
    expect(calls).toHaveLength(RETENTION_RULES.length);
    expect(report.total).toBe((RETENTION_RULES.length * (RETENTION_RULES.length + 1)) / 2);
  });

  it('applies the age filter first, then the extras, to the right table', async () => {
    const { db, calls } = fakeDb(() => ({ count: 0, error: null }));
    await runRetention(db, { nowMs: NOW, mode: 'purge' });
    const notif = calls.find((c) => c.table === 'scheduled_notifications')!;
    expect(notif.kind).toBe('delete');
    expect(notif.ops).toEqual([
      ['lt', 'updated_at', new Date(NOW - 400 * DAY_MS).toISOString()],
      ['in', 'status', ['sent', 'cancelled']],
      ['neq', 'schedule_type', 'recurring'],
      ['or', 'url.is.null,url.not.like."#ledger:*"'],
    ]);
    const email = calls.find((c) => c.table === 'email_log')!;
    expect(email.ops).toContainEqual(['not', 'status', 'in', '(bounced,complained)']);
    const pos = calls.find((c) => c.table === 'race_positions')!;
    expect(pos.ops).toEqual([['lt', 'at', new Date(NOW - 2 * DAY_MS).toISOString()]]);
  });

  it('one failing rule (missing table, thrown error) does not stop the others', async () => {
    const { db } = fakeDb((c) => {
      if (c.table === 'login_handoffs') return { count: null, error: { message: 'relation does not exist', code: '42P01' } };
      if (c.table === 'client_events') return new Error('timeout');
      return { count: 3, error: null };
    });
    const report = await runRetention(db, { nowMs: NOW });
    expect(report.rules.find((r) => r.id === 'login_handoffs')).toMatchObject({ rows: null, error: 'table missing' });
    expect(report.rules.find((r) => r.id === 'client_events')).toMatchObject({ rows: null, error: 'timeout' });
    expect(report.total).toBe(3 * (RETENTION_RULES.length - 2));
  });
});

describe('a rule with its own switch', () => {
  const run = async (mode: 'purge' | 'dry-run', env: Record<string, string>) => {
    const { db, calls } = fakeDb(() => ({ count: 1, error: null }));
    const report = await runRetention(db, { nowMs: NOW, mode, env });
    return { report, kind: calls.find((c) => c.table === 'sign_in_sessions')!.kind, row: report.rules.find((r) => r.id === 'sign_in_sessions')! };
  };
  it('only counts in a purge until its switch is exactly on', async () => {
    for (const v of [{}, { SIGN_IN_RECORDS_PURGE: 'true' }, { SIGN_IN_RECORDS_PURGE: 'ON' }] as Record<string, string>[]) {
      const { report, kind, row } = await run('purge', v);
      expect([kind, row.waits, report.total]).toEqual(['select', true, RETENTION_RULES.length - 1]);
    }
  });
  it('deletes with both on, and never with its own alone', async () => {
    expect((await run('purge', { SIGN_IN_RECORDS_PURGE: 'on' })).kind).toBe('delete');
    expect((await run('dry-run', { SIGN_IN_RECORDS_PURGE: 'on' })).kind).toBe('select');
  });
});

describe('mode from env', () => {
  it('purges only for RETENTION_PURGE=on exactly', () => {
    expect(retentionModeFromEnv({ RETENTION_PURGE: 'on' })).toBe('purge');
    for (const v of [undefined, '', 'true', '1', 'ON', 'on ']) expect(retentionModeFromEnv({ RETENTION_PURGE: v })).toBe('dry-run');
  });
});

describe('GET /api/cron/retention', () => {
  beforeEach(() => { vi.resetModules(); });

  async function load(env: Record<string, string | undefined>, answer = () => ({ count: 5, error: null })) {
    const { db, calls } = fakeDb(answer);
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
    vi.doMock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
    const { GET } = await import('@/app/api/cron/retention/route');
    return { GET, calls };
  }
  /** Without the two passes that always run: the sign-up's (lib/join-flow/erase, joinFlow.test.ts) and the evening map's (lib/evening-map/store, eveningMap.test.ts). */
  const rules = (calls: Call[]) => calls.filter((c) => !c.table.startsWith('evening_map_') && c.table !== 'signup_requests' && !(c.table === 'onboarding_events' && JSON.stringify(c.ops).includes('join_code_')));
  const req = (auth?: string) => new Request('http://x/api/cron/retention', { headers: auth ? { authorization: auth } : {} }) as never;

  it('401 without CRON_SECRET configured, even with no header (fail closed)', async () => {
    const { GET, calls } = await load({ CRON_SECRET: '' });
    expect((await GET(req())).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
  it('401 on a wrong bearer', async () => {
    const { GET } = await load({ CRON_SECRET: 's3' });
    expect((await GET(req('Bearer nope'))).status).toBe(401);
  });
  it('dry run with the right bearer and no RETENTION_PURGE', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { GET, calls } = await load({ CRON_SECRET: 's3', RETENTION_PURGE: '' });
    const res = await GET(req('Bearer s3'));
    const body = await res.json();
    expect(body.mode).toBe('dry-run');
    expect(rules(calls).every((c) => c.kind === 'select')).toBe(true);
    expect(calls.filter((c) => c.kind === 'delete').map((c) => c.table)).toEqual(['onboarding_events', 'evening_map_lines', 'evening_map_people', 'evening_map_squares']);
    expect(log.mock.calls[0][0]).toMatch(/^\[retention\] dry-run: notifications=5 /);
    log.mockRestore();
  });
  it('purges with RETENTION_PURGE=on', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { GET, calls } = await load({ CRON_SECRET: 's3', RETENTION_PURGE: 'on', SIGN_IN_RECORDS_PURGE: '' });
    expect((await (await GET(req('Bearer s3'))).json()).mode).toBe('purge');
    // The deleted-members pass (lib/account/leftovers, own switch) only reads here, and only athletes.
    expect(rules(calls).filter((c) => c.kind !== 'delete').map((c) => c.table).filter((t) => t !== 'athletes')).toEqual(['sign_in_sessions']); // waits for its own switch: only counted
    expect(calls.some((c) => c.kind === 'delete' && c.table === 'athletes')).toBe(false);
    log.mockRestore();
  });
});
