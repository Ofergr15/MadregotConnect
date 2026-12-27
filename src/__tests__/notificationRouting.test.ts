import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Routing a management alert — `notification_routing` (migration 099) and the one
 * read every management sender goes through.
 *
 * The recipient list used to be compiled into `staffRecipientIds()` and was
 * narrowed twice in two days, each time by a deploy, each time discovered by
 * counting pushes on a real phone. Making it data introduces two failure modes
 * that are worse than the bug it fixes, and these tests are here for exactly
 * those two:
 *
 *   1. AN UNAPPLIED MIGRATION MUST NEVER SILENCE AN ALERT. Migrations here are
 *      pasted into the Supabase SQL editor by hand, so "table isn't there yet" is
 *      a real production state — and it has to mean "use the old hardcoded list",
 *      not "send to nobody". That is the `null` return, and it must survive a
 *      missing table, a missing column and a thrown connection error alike.
 *
 *   2. "CONFIGURED TO NOBODY" MUST BE HONOURED. `[]` is a choice the admin screen
 *      lets somebody make; quietly falling back to the admins there would make
 *      the screen lie about what it just saved.
 *
 * `null` and `[]` are therefore different answers, and everything below is about
 * keeping them different.
 *
 * The third property is the safety one: only staff-ish ROLES resolve. A pain
 * report names an athlete and links into admin screens, so a `runner` row —
 * which nothing in the app can create, but a hand-written INSERT can — must not
 * fan a private report out to the whole club.
 */

type Query = { table: string; columns: string; column?: string; values?: unknown; value?: unknown };
type Result = { data?: Array<Record<string, unknown>>; error?: { code: string } | null };

const calls: Query[] = [];
let answer: (q: Query) => Result;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => ({
      select: (columns: string) => {
        // `.select()` is awaited directly by routingMatrix and further filtered by
        // `.in()` (routing) or `.eq()` (the staff.ts fallback), so the same object
        // has to be both thenable and chainable — and each shape is recorded, so a
        // test can tell "asked the athletes table" from "never asked it".
        const run = (q: Query) => {
          calls.push(q);
          return Promise.resolve(answer(q));
        };
        return {
          then: (resolve: (r: Result) => unknown) => resolve(answer({ table, columns })),
          in: (column: string, values: unknown) => run({ table, columns, column, values }),
          eq: (column: string, value: unknown) => run({ table, columns, column, value }),
        };
      },
    }),
  }),
}));

// staff.ts drags the whole push stack in; none of it is under test here, and the
// real module wants web-push + VAPID env just to be imported.
const push = {
  localesForAthletes: vi.fn(async () => new Map<string, string>()),
  persistNotifications: vi.fn(async () => undefined),
  sendPushLocalized: vi.fn(async () => ({ sent: 0, byAthlete: {} as Record<string, number> })),
  subscriptionsForAthletes: vi.fn(async () => [] as unknown[]),
};
vi.mock('@/lib/push', () => push);

const { ROUTABLE_ROLES, ROUTED_KINDS, ROUTED_KIND_KEYS, recipientsForKind, rolesForKind, routingMatrix } = await import('@/lib/notifications/routing');
const { notifyStaff } = await import('@/lib/notifications/staff');
const { SUPER_USER_EMAIL } = await import('@/lib/constants');

/** `[kind, role, enabled]` triples, as the table stores them. */
const rows = (triples: Array<[string, string, boolean]>) =>
  triples.map(([kind, role, enabled]) => ({ kind, role, enabled }));

/** The seeded default: every management kind to the admins only. */
const ADMIN_ONLY = rows([
  ['problem_report', 'admin', true],
  ['problem_report', 'coach', false],
  ['problem_report', 'academy_coach', false],
]);

const athletesCalls = () => calls.filter((c) => c.table === 'athletes');

beforeEach(() => {
  calls.length = 0;
  answer = () => ({ data: [], error: null });
  push.subscriptionsForAthletes.mockClear();
  push.persistNotifications.mockClear();
  push.sendPushLocalized.mockClear();
});

describe('recipientsForKind', () => {
  it('an admin-routed kind reaches the operator and the owner\'s own account, once each', async () => {
    answer = (q) => {
      if (q.table === 'notification_routing') return { data: rows([['signup_request', 'admin', true], ['signup_request', 'coach', false], ['signup_request', 'academy_coach', false]]), error: null };
      if (q.column === 'email') return { data: [{ id: 'ofer' }], error: null };
      return { data: [{ id: 'operator' }, { id: 'ofer' }], error: null };
    };
    await expect(recipientsForKind('signup_request')).resolves.toEqual(['operator', 'ofer']);
  });

  it('a kind not routed to admins does not add the owner', async () => {
    answer = (q) => {
      if (q.table === 'notification_routing') return { data: rows([['feedback_alert', 'coach', true], ['feedback_alert', 'admin', false], ['feedback_alert', 'academy_coach', false]]), error: null };
      if (q.column === 'email') return { data: [{ id: 'ofer' }], error: null };
      return { data: [{ id: 'coach-1' }], error: null };
    };
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual(['coach-1']);
  });

  it('returns null — not an empty list — for a kind with no rows', async () => {
    // The difference the whole module rests on: `null` sends the caller to its own
    // hardcoded list, so a kind added in code before its seed row is written still
    // reaches the admins.
    answer = () => ({ data: ADMIN_ONLY, error: null });
    await expect(recipientsForKind('sync_stalled')).resolves.toBeNull();
    expect(athletesCalls()).toHaveLength(0);
  });

  it('returns an empty list when every role is switched off, and asks nobody', async () => {
    // "Configured to nobody" is a real choice on the admin screen. Falling back
    // here would make the screen lie about what it saved.
    answer = () => ({ data: rows([
      ['problem_report', 'admin', false],
      ['problem_report', 'coach', false],
      ['problem_report', 'academy_coach', false],
    ]), error: null });
    await expect(recipientsForKind('problem_report')).resolves.toEqual([]);
    expect(athletesCalls()).toHaveLength(0);
  });

  it('unions the enabled roles in a fixed order and dedupes the people', async () => {
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: rows([
            ['feedback_alert', 'coach', true],
            ['feedback_alert', 'admin', true],
            ['feedback_alert', 'academy_coach', false],
          ]), error: null }
        // One person holding two rows is exactly how the original bug sent two
        // pushes for one bug report.
        : { data: [{ id: 'admin-1' }, { id: 'coach-1' }, { id: 'admin-1' }], error: null };
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual(['admin-1', 'coach-1']);
    // Order comes from ROUTABLE_ROLES, not from the table's row order, so the
    // screen's recipient preview and the send agree row for row.
    expect(athletesCalls()[0]?.values).toEqual(['admin', 'coach']);
  });

  it('ignores a role the app would never offer — a runner row cannot fan a pain report out', async () => {
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: rows([['feedback_alert', 'runner', true], ['feedback_alert', 'admin', true]]), error: null }
        : { data: [{ id: 'admin-1' }], error: null };
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual(['admin-1']);
    expect(athletesCalls()[0]?.values).toEqual(['admin']);
  });

  it('treats a kind routed ONLY to runners as unconfigured, not as a club-wide send', async () => {
    // Every row skipped leaves no readable rule at all, and the only safe reading
    // of that is "nothing is configured" → the admin fallback.
    answer = () => ({ data: rows([['feedback_alert', 'runner', true]]), error: null });
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
    expect(athletesCalls()).toHaveLength(0);
  });

  it('returns null when the table does not exist yet — the migration is applied by hand', async () => {
    answer = () => ({ error: { code: '42P01' } });
    await expect(recipientsForKind('problem_report')).resolves.toBeNull();
  });

  it('returns null when a column is missing — a partially applied 099', async () => {
    answer = () => ({ error: { code: '42703' } });
    await expect(recipientsForKind('problem_report')).resolves.toBeNull();
  });

  it('returns null rather than throwing when the read blows up', async () => {
    answer = () => { throw new Error('connection refused'); };
    await expect(recipientsForKind('problem_report')).resolves.toBeNull();
  });

  it('returns null when the roles are known but the people cannot be resolved', async () => {
    // Half an answer is not an answer: falling back is right, because the caller's
    // list still reaches somebody.
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: ADMIN_ONLY, error: null }
        : { error: { code: '08006' } };
    await expect(recipientsForKind('problem_report')).resolves.toBeNull();
  });
});

describe('rolesForKind', () => {
  it('lists only the enabled roles', async () => {
    answer = () => ({ data: rows([
      ['store_order', 'admin', true],
      ['store_order', 'coach', true],
      ['store_order', 'academy_coach', false],
    ]), error: null });
    await expect(rolesForKind('store_order')).resolves.toEqual(['admin', 'coach']);
  });

  it('is null for an unknown kind', async () => {
    answer = () => ({ data: ADMIN_ONLY, error: null });
    await expect(rolesForKind('not_a_kind')).resolves.toBeNull();
  });
});

describe('routingMatrix', () => {
  it('keys by kind then role and drops rows for roles the app does not route', async () => {
    answer = () => ({ data: rows([
      ['problem_report', 'admin', true],
      ['problem_report', 'coach', false],
      ['problem_report', 'viewer', true],
    ]), error: null });
    await expect(routingMatrix()).resolves.toEqual({
      problem_report: { admin: true, coach: false },
    });
  });

  it('is null when the table is missing, so the screen can say so', async () => {
    answer = () => ({ error: { code: '42P01' } });
    await expect(routingMatrix()).resolves.toBeNull();
  });
});

/**
 * The corners where `null`, `[]` and a hand-written non-staff row meet. Each one
 * is a table state the SQL editor can produce even though the admin screen can't.
 */
describe('null vs [] vs non-staff rows — edge cases', () => {
  const NON_STAFF = ['runner', 'core_runner', 'viewer', 'u21', 'Admin', ' admin', ''];
  const ALL_OFF: Array<[string, string, boolean]> = [
    ['feedback_alert', 'admin', false],
    ['feedback_alert', 'coach', false],
    ['feedback_alert', 'academy_coach', false],
  ];
  const routed = (
    triples: Array<[string, string, boolean]>,
    people: (q: Query) => Result = () => ({ data: [{ id: 'someone' }], error: null }),
  ) => {
    answer = (q) => (q.table === 'notification_routing' ? { data: rows(triples), error: null } : people(q));
  };

  it('offers exactly the staff roles', () => {
    expect([...ROUTABLE_ROLES]).toEqual(['admin', 'coach', 'academy_coach']);
  });

  it.each(NON_STAFF)('role %j alone is unconfigured (null), and nobody is looked up', async (role) => {
    routed([['feedback_alert', role, true]]);
    await expect(rolesForKind('feedback_alert')).resolves.toBeNull();
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
    expect(athletesCalls()).toHaveLength(0);
  });

  it.each(NON_STAFF)('role %j switched on does not undo "nobody" ([])', async (role) => {
    routed([...ALL_OFF, ['feedback_alert', role, true]]);
    await expect(rolesForKind('feedback_alert')).resolves.toEqual([]);
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual([]);
    expect(athletesCalls()).toHaveLength(0);
  });

  it('one staff row switched off is already a configuration: [] and not null', async () => {
    routed([['feedback_alert', 'coach', false]]);
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual([]);
    expect(athletesCalls()).toHaveLength(0);
  });

  it('reads a NULL enabled as off, so the kind is [] and not null', async () => {
    answer = () => ({ data: [{ kind: 'feedback_alert', role: 'admin', enabled: null }], error: null });
    await expect(routingMatrix()).resolves.toEqual({ feedback_alert: { admin: false } });
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual([]);
  });

  it('keeps kinds apart: off, on and runner-only in one table give three answers', async () => {
    routed(
      [...ALL_OFF, ['store_order', 'coach', true], ['pain_report', 'runner', true]],
      () => ({ data: [{ id: 'coach-1' }], error: null }),
    );
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual([]);
    await expect(recipientsForKind('store_order')).resolves.toEqual(['coach-1']);
    await expect(recipientsForKind('pain_report')).resolves.toBeNull();
  });

  it.each([{ data: [] }, { data: null }])('an existing table with no rows (%j) is {} for the screen, null for a sender', async ({ data }) => {
    // Unlike a missing table, where the matrix itself is null.
    answer = () => ({ data: data as unknown as Result['data'], error: null });
    await expect(routingMatrix()).resolves.toEqual({});
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
  });

  it('an unrecognised database error is unconfigured too, never a throw', async () => {
    answer = () => ({ error: { code: '57014' } });
    await expect(routingMatrix()).resolves.toBeNull();
    await expect(rolesForKind('feedback_alert')).resolves.toBeNull();
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
  });

  it('a role that is on but held by nobody is [], not a fallback', async () => {
    routed([['feedback_alert', 'academy_coach', true]], () => ({ data: [], error: null }));
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual([]);
    expect(athletesCalls()).toHaveLength(1);
  });

  it('returns null when the people read throws', async () => {
    routed([['feedback_alert', 'coach', true]], () => { throw new Error('connection refused'); });
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
  });

  it('finds the owner by address even when no row holds the admin role', async () => {
    routed(
      [['feedback_alert', 'admin', true]],
      (q) => ({ data: q.column === 'email' ? [{ id: 'owner' }] : [], error: null }),
    );
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual(['owner']);
    expect(athletesCalls().find((c) => c.column === 'email')?.value).toBe(SUPER_USER_EMAIL);
  });

  it('a failed owner lookup still reaches the admins', async () => {
    routed(
      [['feedback_alert', 'admin', true]],
      (q) => (q.column === 'email' ? { error: { code: '08006' } } : { data: [{ id: 'admin-1' }], error: null }),
    );
    await expect(recipientsForKind('feedback_alert')).resolves.toEqual(['admin-1']);
  });

  const sendPain = () => notifyStaff({
    kind: 'feedback_alert',
    url: '/dashboard',
    tag: 'feedback_alert',
    category: 'management',
    copy: () => ({ title: 'x', body: 'y' }),
  });

  it('notifyStaff: a runner-only rule goes to the admin fallback, never to the runners', async () => {
    routed(
      [['feedback_alert', 'runner', true]],
      (q) => {
        if (q.column === 'email') return { data: [], error: null }; // the owner, not under test here
        return { data: [{ id: q.value === 'admin' ? 'admin-1' : 'runner-1' }], error: null };
      },
    );
    await sendPain();
    expect(push.subscriptionsForAthletes).toHaveBeenCalledWith(['admin-1']);
  });

  it('notifyStaff: staff all off plus a runner row on sends to nobody', async () => {
    routed([...ALL_OFF, ['feedback_alert', 'runner', true]]);
    await expect(sendPain()).resolves.toEqual({ recipients: 0, sent: 0 });
    expect(athletesCalls()).toHaveLength(0);
    expect(push.subscriptionsForAthletes).not.toHaveBeenCalled();
  });
});

/**
 * The contract from the sender's side. This is where `null` vs `[]` actually
 * costs something, so it is asserted through the real notifyStaff rather than
 * only on the routing module.
 */
describe('notifyStaff honours the routing contract', () => {
  const copy = () => ({ title: 'x', body: 'y' });
  const send = () => notifyStaff({
    kind: 'problem_report',
    url: '/dashboard/settings?tab=feedback',
    tag: 'problem_report',
    category: 'management',
    copy,
  });

  it('sends to the routed people without consulting the hardcoded fallback', async () => {
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: ADMIN_ONLY, error: null }
        : { data: [{ id: 'admin-1' }], error: null };
    await expect(send()).resolves.toEqual({ recipients: 1, sent: 0 });
    expect(push.subscriptionsForAthletes).toHaveBeenCalledWith(['admin-1']);
    // The fallback is an `.eq('role', 'admin')`; routing resolves with `.in`.
    expect(calls.some((c) => c.column === 'role' && c.value === 'admin')).toBe(false);
  });

  it('sends to nobody when the kind is routed to nobody', async () => {
    answer = () => ({ data: rows([
      ['problem_report', 'admin', false],
      ['problem_report', 'coach', false],
      ['problem_report', 'academy_coach', false],
    ]), error: null });
    await expect(send()).resolves.toEqual({ recipients: 0, sent: 0 });
    expect(push.subscriptionsForAthletes).not.toHaveBeenCalled();
    expect(push.persistNotifications).not.toHaveBeenCalled();
    // Not even to ask who the admins are — that query is what "helpfully" falling
    // back would look like.
    expect(calls.some((c) => c.column === 'role' && c.value === 'admin')).toBe(false);
  });

  it('falls back to the admins when migration 099 has not been applied', async () => {
    // The state this repo is actually in until the SQL is pasted in: routing reads
    // 42P01, and the bug report still has to arrive.
    answer = (q) =>
      q.table === 'notification_routing'
        ? { error: { code: '42P01' } }
        : { data: [{ id: 'admin-1' }], error: null };
    await expect(send()).resolves.toEqual({ recipients: 1, sent: 0 });
    expect(calls.some((c) => c.column === 'role' && c.value === 'admin')).toBe(true);
    expect(push.subscriptionsForAthletes).toHaveBeenCalledWith(['admin-1']);
  });
});

/**
 * Gaps left by the cases above (issue native#252): the injected `db` path, the
 * people read answering with no rows object at all, the owner lookup only for
 * admin-routed kinds, and the catalogue the admin screen draws from.
 */
describe('routing — injected db, empty reads and the kind catalogue', () => {
  /** A stand-in for the `db` argument, recording its own calls apart from the default client's. */
  const fakeDb = (respond: (q: Query) => Result) => {
    const seen: Query[] = [];
    const db = {
      from: (table: string) => ({
        select: (columns: string) => {
          const run = (q: Query) => {
            seen.push(q);
            return Promise.resolve(respond(q));
          };
          return {
            then: (resolve: (r: Result) => unknown) => {
              seen.push({ table, columns });
              return resolve(respond({ table, columns }));
            },
            in: (column: string, values: unknown) => run({ table, columns, column, values }),
            eq: (column: string, value: unknown) => run({ table, columns, column, value }),
          };
        },
      }),
    };
    return { db: db as unknown as Parameters<typeof recipientsForKind>[1], seen };
  };

  it('uses the injected db for both reads and never the default client', async () => {
    answer = () => { throw new Error('default client must not be used'); };
    const { db, seen } = fakeDb((q) =>
      q.table === 'notification_routing'
        ? { data: rows([['store_order', 'coach', true]]), error: null }
        : { data: [{ id: 'coach-1' }], error: null },
    );
    await expect(recipientsForKind('store_order', db)).resolves.toEqual(['coach-1']);
    // The switch of F-13 first, on the same client.
    expect(seen.map((q) => q.table)).toEqual(['feature_enablements', 'notification_routing', 'athletes']);
    expect(calls).toHaveLength(0);
  });

  it('keeps null and [] apart on the injected db too', async () => {
    const missing = fakeDb(() => ({ error: { code: '42P01' } }));
    await expect(recipientsForKind('problem_report', missing.db)).resolves.toBeNull();
    const nobody = fakeDb(() => ({ data: rows([['problem_report', 'admin', false]]), error: null }));
    await expect(recipientsForKind('problem_report', nobody.db)).resolves.toEqual([]);
    expect(nobody.seen.filter((q) => q.table === 'athletes')).toHaveLength(0);
  });

  it('a people read with data null and no error is [] — configured, nobody holds the role', async () => {
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: rows([['store_order', 'coach', true]]), error: null }
        : { data: null as unknown as Result['data'], error: null };
    await expect(recipientsForKind('store_order')).resolves.toEqual([]);
  });

  it('does not look the owner up for a kind routed to coaches only', async () => {
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: rows([['store_order', 'coach', true], ['store_order', 'academy_coach', true], ['store_order', 'admin', false]]), error: null }
        : { data: [{ id: 'coach-1' }], error: null };
    await expect(recipientsForKind('store_order')).resolves.toEqual(['coach-1']);
    expect(athletesCalls().some((c) => c.column === 'email')).toBe(false);
    expect(athletesCalls()[0]?.values).toEqual(['coach', 'academy_coach']);
  });

  it('a role switched on for one kind does not leak into another kind with no rows', async () => {
    answer = () => ({ data: rows([['store_order', 'admin', true]]), error: null });
    await expect(rolesForKind('store_order')).resolves.toEqual(['admin']);
    await expect(rolesForKind('problem_report')).resolves.toBeNull();
  });

  it('current behaviour: a kind outside ROUTED_KINDS still resolves if it has rows', async () => {
    // The catalogue only drives the screen; the send path does not check it. Pinned
    // so a future "only catalogued kinds" rule is a deliberate change.
    expect(ROUTED_KIND_KEYS.has('not_catalogued')).toBe(false);
    answer = (q) =>
      q.table === 'notification_routing'
        ? { data: rows([['not_catalogued', 'coach', true]]), error: null }
        : { data: [{ id: 'coach-1' }], error: null };
    await expect(recipientsForKind('not_catalogued')).resolves.toEqual(['coach-1']);
  });

  it('the catalogue has one entry per kind, each with a label, hint and source', () => {
    const kinds = ROUTED_KINDS.map((k) => k.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect([...ROUTED_KIND_KEYS].sort()).toEqual([...kinds].sort());
    for (const k of ROUTED_KINDS) {
      expect(k.kind).toMatch(/^[a-z_]+$/);
      expect(k.label.trim()).not.toBe('');
      expect(k.hint.trim()).not.toBe('');
      expect(k.source.trim()).not.toBe('');
    }
  });
});

/**
 * What is left once the module and the plain sends are pinned (issue #261): the
 * `null` / `[]` / runner-row rules where `notifyStaff` adds its own people, and
 * an owner lookup that throws after the admins were already found.
 */
describe('null vs [] vs runner row — extra recipients, inbox rows, a throwing owner lookup', () => {
  const OFF: Array<[string, string, boolean]> = [
    ['feedback_alert', 'admin', false],
    ['feedback_alert', 'coach', false],
    ['feedback_alert', 'academy_coach', false],
  ];
  const HOLDERS: Record<string, string> = { admin: 'admin-1', coach: 'coach-1', runner: 'runner-1' };
  /** Answers each athletes query with the people who really hold the role asked for. */
  const club = (triples: Array<[string, string, boolean]>) => {
    answer = (q) => {
      if (q.table === 'notification_routing') return { data: rows(triples), error: null };
      if (q.column !== 'role') return { data: [], error: null };
      const wanted = Array.isArray(q.values) ? (q.values as string[]) : [q.value as string];
      return { data: wanted.filter((r) => HOLDERS[r]).map((r) => ({ id: HOLDERS[r] })), error: null };
    };
  };
  const send = (extraRecipientIds?: string[]) => notifyStaff({
    kind: 'feedback_alert',
    url: '/dashboard',
    tag: 'feedback_alert',
    category: 'management',
    copy: () => ({ title: 'x', body: 'y' }),
    extraRecipientIds,
  });
  const inboxIds = () =>
    (push.persistNotifications.mock.calls as unknown as Array<[Array<{ athleteId: string }>]>)
      .flatMap(([inbox]) => inbox.map((r) => r.athleteId));

  it('[]: the extra people still get it, and the admins are not added back', async () => {
    club(OFF);
    await expect(send(['manager-1'])).resolves.toEqual({ recipients: 1, sent: 0 });
    expect(inboxIds()).toEqual(['manager-1']);
    expect(athletesCalls()).toHaveLength(0);
  });

  it('null: the extra people are added to the admin fallback, each once', async () => {
    club([]);
    await expect(send(['manager-1', 'admin-1'])).resolves.toEqual({ recipients: 2, sent: 0 });
    expect(inboxIds()).toEqual(['admin-1', 'manager-1']);
  });

  it('a runner row beside a coach row gives the runner no push and no inbox row', async () => {
    club([['feedback_alert', 'runner', true], ['feedback_alert', 'coach', true]]);
    await expect(send()).resolves.toEqual({ recipients: 1, sent: 0 });
    expect(push.subscriptionsForAthletes).toHaveBeenCalledWith(['coach-1']);
    expect(inboxIds()).toEqual(['coach-1']);
  });

  it('a runner row switched off is ignored too: null, not "configured to nobody"', async () => {
    club([['feedback_alert', 'runner', false]]);
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
    await send();
    expect(inboxIds()).toEqual(['admin-1']);
  });

  it('is null when the owner lookup throws, so the caller falls back', async () => {
    answer = (q) => {
      if (q.table === 'notification_routing') return { data: rows([['feedback_alert', 'admin', true]]), error: null };
      if (q.column === 'email') throw new Error('connection refused');
      return { data: [{ id: 'admin-1' }], error: null };
    };
    await expect(recipientsForKind('feedback_alert')).resolves.toBeNull();
  });
});
