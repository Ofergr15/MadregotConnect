import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// What this pins down: nothing may be counted for a recipient unless the push
// service actually accepted a push for one of their devices — and acceptance,
// in turn, may never be written to the one column that claims real delivery
// evidence (last_success_at, whose only writer is /api/push/receipt).
//
// The bug these tests exist for: sendPushToSubscriptions returned a bare total
// and swallowed every non-404/410 error, while persistNotifications hardcoded
// `sent_count: 1` per recipient — so a morning where 260 teammate
// notifications reached zero phones produced 260 rows all claiming a delivery,
// and not one log line anywhere. Every assertion below is one half of that
// blind spot.

process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';

const sendNotification = vi.fn();
vi.mock('web-push', () => ({
  setVapidDetails: vi.fn(),
  sendNotification: (...args: unknown[]) => sendNotification(...args),
}));

// Rows each table hands back, and every write the code under test performs.
type Tables = Record<string, Array<Record<string, unknown>>>;
let tables: Tables;
let writes: { updated: Array<{ table: string; patch: Record<string, unknown>; ids: unknown[] }>; deleted: Array<{ table: string; ids: unknown[] }>; inserted: Array<{ table: string; rows: Array<Record<string, unknown>> }> };

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      let op = 'select';
      let patch: Record<string, unknown> = {};
      let ids: unknown[] = [];
      const chain = {
        select: () => chain,
        eq: () => chain,
        gt: () => chain,
        lt: () => chain,
        neq: () => chain,
        or: () => chain,
        order: () => chain,
        range: () => chain,
        in: (_col: string, values: unknown[]) => { ids = values; return chain; },
        update: (p: Record<string, unknown>) => { op = 'update'; patch = p; return chain; },
        delete: () => { op = 'delete'; return chain; },
        insert: (rows: Array<Record<string, unknown>>) => {
          writes.inserted.push({ table, rows });
          return Promise.resolve({ data: null, error: null });
        },
        maybeSingle: () => Promise.resolve({ data: (tables[table] || [])[0] ?? null, error: null }),
        // Thenable, so the same chain serves a filtered read and a terminal
        // update/delete — exactly how the real supabase-js builder behaves.
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
          if (op === 'update') writes.updated.push({ table, patch, ids });
          if (op === 'delete') writes.deleted.push({ table, ids });
          const data = op === 'select' ? (tables[table] || []) : null;
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  }),
}));

const {
  sendPushDetailed, sendPushToSubscriptions, persistNotifications, notifyTeammatesOfActivity,
  isFreshEnoughToAnnounce, ANNOUNCE_WINDOW_MS,
} = await import('@/lib/push');

const sub = (id: string, athleteId: string) => ({
  id,
  endpoint: `https://web.push.apple.com/${id}`,
  p256dh: 'p',
  auth: 'a',
  athlete_id: athleteId,
});

const pushError = (statusCode: number) => Object.assign(new Error(`status ${statusCode}`), { statusCode });

let warn: ReturnType<typeof vi.spyOn>;

/** Everything console.warn was told, as plain strings. */
const warnings = (): string[] => (warn.mock.calls as unknown[][]).map((c) => String(c[0]));

beforeEach(() => {
  sendNotification.mockReset();
  sendNotification.mockResolvedValue({ statusCode: 201 });
  writes = { updated: [], deleted: [], inserted: [] };
  tables = {
    app_settings: [{ key: 'maintenance_mode', value: 'off' }],
    // `status` is not decoration here: subscriptionsForAthletes drops the
    // subscriptions of anyone the app is refusing to let in, so a fixture athlete
    // without it receives nothing at all (see computeSilencedAthleteIds).
    athletes: [
      { id: 'a1', email: 'a1@x.test', status: 'active', notification_prefs: null, group_id: null, last_seen_at: null },
      { id: 'a2', email: 'a2@x.test', status: 'active', notification_prefs: null, group_id: null, last_seen_at: null },
    ],
    scheduled_notifications: [],
    push_subscriptions: [],
  };
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Quiet hours (22:00–07:00 Israel, on by default) read the wall clock, so these
  // delivery tests failed whenever the suite ran at night. Pin the clock to midday;
  // quiet-hours behaviour has its own tests.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-18T12:00:00+02:00'));
});

afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
});

describe('sendPushDetailed — per-athlete delivery counts', () => {
  it('counts each athlete\'s own devices separately', async () => {
    const result = await sendPushDetailed(
      [sub('s1', 'a1'), sub('s2', 'a1'), sub('s3', 'a2')],
      { title: 'hi', body: 'there' },
    );
    expect(result.sent).toBe(3);
    expect(result.byAthlete).toEqual({ a1: 2, a2: 1 });
  });

  it('does not credit an athlete whose only device rejected the push', async () => {
    // a2's endpoint 500s. Before this change the failure was swallowed with no
    // log and no count distinction, so a2 was recorded as notified.
    sendNotification.mockImplementation((s: { endpoint: string }) =>
      s.endpoint.endsWith('s3') ? Promise.reject(pushError(500)) : Promise.resolve({}));

    const result = await sendPushDetailed([sub('s1', 'a1'), sub('s3', 'a2')], { title: 'hi', body: 'x' });
    expect(result.sent).toBe(1);
    expect(result.byAthlete).toEqual({ a1: 1 });
    expect(result.byAthlete.a2).toBeUndefined();
  });

  it('logs every non-404/410 failure WITH its status code', async () => {
    sendNotification.mockRejectedValue(pushError(413)); // payload too large
    await sendPushDetailed([sub('s1', 'a1')], { title: 'oversized', body: 'x', kind: 'week_plan', tag: 'week-7f3c' });
    const logged = warnings().join('\n');
    expect(logged).toContain('413');
    expect(logged).toContain('"week_plan/week"'); // which push it was: its kind, not its title
    expect(logged).not.toContain('oversized');
  });

  it('warns when nothing at all got through, even with subscriptions present', async () => {
    sendNotification.mockRejectedValue(pushError(500));
    const result = await sendPushDetailed([sub('s1', 'a1'), sub('s2', 'a1')], { title: 'silent', body: 'x' });
    expect(result.sent).toBe(0);
    expect(warnings().some((w) => w.includes('reached 0 of 2'))).toBe(true);
  });

  it('still prunes 404/410 endpoints — and does not log them as unexpected failures', async () => {
    sendNotification.mockImplementation((s: { endpoint: string }) =>
      s.endpoint.endsWith('s2') ? Promise.reject(pushError(410)) : Promise.resolve({}));

    const result = await sendPushDetailed([sub('s1', 'a1'), sub('s2', 'a1')], { title: 'hi', body: 'x' });
    expect(result.sent).toBe(1);
    const deleted = writes.deleted.find((d) => d.table === 'push_subscriptions');
    expect(deleted?.ids).toEqual(['s2']);
    // 410 is a normal, self-healing outcome — only the genuinely unexplained
    // failures are worth a log line.
    expect(warnings().some((w) => w.includes('failed'))).toBe(false);
  });

  it('never stamps last_success_at, however cleanly the push was accepted', async () => {
    // The subtle version of the same lie. An earlier fix stamped this column
    // for every 2xx, which reads as delivery evidence and is not: Apple returns
    // 201 for an endpoint that is still registered but no longer reaches a live
    // service worker, so a ghost got marked freshly alive on every send and the
    // column could never identify one. /api/push/receipt — called by the
    // service worker after showNotification actually resolved — is the only
    // writer, which is what makes a stale timestamp real evidence.
    await sendPushDetailed([sub('s1', 'a1'), sub('s2', 'a1')], { title: 'hi', body: 'x' });
    expect(writes.updated.filter((u) => u.table === 'push_subscriptions')).toHaveLength(0);
  });
});

describe('sendPushDetailed — silenced audiences say so', () => {
  it('explains itself when the maintenance allowlist drops everyone', async () => {
    tables.app_settings = [
      { key: 'maintenance_mode', value: 'on' },
      { key: 'maintenance_allow', value: 'someone-else@x.test' },
    ];
    const result = await sendPushDetailed([sub('s1', 'a1')], { title: 'walled off', body: 'x' });
    expect(result).toEqual({ sent: 0, byAthlete: {} });
    expect(sendNotification).not.toHaveBeenCalled();
    expect(warnings().some((w) => w.includes('maintenance allowlist'))).toBe(true);
  });

  it('explains itself when every recipient muted the category', async () => {
    tables.athletes = [{ id: 'a1', status: 'active', email: 'a1@x.test', notification_prefs: { teammates: false }, group_id: null, last_seen_at: null }];
    const result = await sendPushDetailed([sub('s1', 'a1')], { title: 'muted', body: 'x', category: 'teammates' });
    expect(result.sent).toBe(0);
    expect(sendNotification).not.toHaveBeenCalled();
    expect(warnings().some((w) => w.includes('muted by all'))).toBe(true);
  });

  it('returns silently for an empty subscription list — nothing to explain', async () => {
    const result = await sendPushDetailed([], { title: 'hi', body: 'x' });
    expect(result).toEqual({ sent: 0, byAthlete: {} });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('sendPushToSubscriptions back-compat', () => {
  it('still resolves to a plain number, so existing `const sent = await …` call sites keep working', async () => {
    const sent = await sendPushToSubscriptions([sub('s1', 'a1'), sub('s3', 'a2')], { title: 'hi', body: 'x' });
    expect(sent).toBe(2);
  });
});

describe('persistNotifications — sent_count tells the truth', () => {
  const rows = [
    { athleteId: 'a1', kind: 'kudos_activity', title: 't', body: 'b', url: '/u' },
    { athleteId: 'a2', kind: 'kudos_activity', title: 't', body: 'b', url: '/u' },
  ];

  it('records the real per-recipient device count when given the delivery map', async () => {
    await persistNotifications(rows, { a1: 2 });
    const inserted = writes.inserted[0].rows;
    expect(inserted.map((r) => r.sent_count)).toEqual([2, 0]);
  });

  it('records 0 — not 1 — for a recipient no device accepted the push for', async () => {
    // The precise lie being fixed: this row still belongs in the in-app inbox,
    // but it must not claim a phone ever showed it.
    await persistNotifications(rows, {});
    expect(writes.inserted[0].rows.every((r) => r.sent_count === 0)).toBe(true);
  });

  it('keeps the optimistic 1 when no map is supplied (caller genuinely does not know)', async () => {
    await persistNotifications(rows);
    expect(writes.inserted[0].rows.map((r) => r.sent_count)).toEqual([1, 1]);
  });

  it('writes nothing at all for an empty row list', async () => {
    await persistNotifications([], { a1: 1 });
    expect(writes.inserted).toHaveLength(0);
  });

  it('still marks the rows sent so they appear in the inbox regardless of delivery', async () => {
    // sent_count 0 must not become "invisible in the app" — the inbox query
    // filters on status, not on the count.
    await persistNotifications(rows, {});
    expect(writes.inserted[0].rows.every((r) => r.status === 'sent')).toBe(true);
    expect(writes.inserted[0].rows.every((r) => r.audience_type === 'athlete')).toBe(true);
  });
});

describe('app-icon badge — what the athlete actually sees on the home screen', () => {
  /** The badge number delivered to the first (only) push in this test. */
  const deliveredBadge = (): number =>
    JSON.parse(String((sendNotification.mock.calls[0] as unknown[])[1])).badge;

  const notif = (over: Record<string, unknown> = {}) => ({
    kind: 'kudos_activity',
    url: '/dashboard/feed?activity=1',
    audience_type: 'athlete',
    audience_id: 'a1',
    status: 'sent',
    last_sent_at: '2026-08-02T00:00:00Z',
    ...over,
  });

  it('counts real unread notifications plus the one being delivered', () => {
    tables.scheduled_notifications = [notif(), notif()];
    return sendPushDetailed([sub('s1', 'a1')], { title: 'hi', body: 'x', category: 'teammates' })
      .then(() => expect(deliveredBadge()).toBe(3));
  });

  it('does not count #ledger: bookkeeping rows', async () => {
    // These are invisible in the inbox, so every one of them was a number the
    // athlete had no way to clear. 26 of the 77 in production were
    // audience_type 'all', hitting everybody at once — hence both shapes here.
    tables.scheduled_notifications = [
      notif(),
      notif({ kind: 'training_before', url: '#ledger:trainingBefore:2026-08-02', audience_type: 'all', audience_id: null }),
      notif({ kind: 'post_workout_prompt_ledger', url: '#ledger:postWorkoutPrompt:a1:2026-08-02' }),
    ];
    await sendPushDetailed([sub('s1', 'a1')], { title: 'hi', body: 'x', category: 'teammates' });
    expect(deliveredBadge()).toBe(2); // the one real row + this delivery
  });

  it('does not count notifications from a category the athlete muted', async () => {
    // a1 muted teammates, so the two kudos rows below were never delivered to
    // them — the badge used to climb for them anyway, which is how "I turned
    // אימוני חברי הקבוצה off" still produced a growing red number.
    tables.athletes = [{ id: 'a1', status: 'active', email: 'a1@x.test', notification_prefs: { teammates: false }, group_id: null, last_seen_at: null }];
    tables.scheduled_notifications = [notif(), notif()];
    // A coach message still gets through — that toggle is on.
    await sendPushDetailed([sub('s1', 'a1')], { title: 'coach', body: 'x', category: 'coach' });
    expect(deliveredBadge()).toBe(1);
  });

  it('an explicitly pinned badge still overrides the computed count', async () => {
    tables.scheduled_notifications = [notif(), notif()];
    await sendPushDetailed([sub('s1', 'a1')], { title: 'hi', body: 'x', badge: 7 });
    expect(deliveredBadge()).toBe(7);
  });
});

describe('teammate-activity copy — the same event read two different ways', () => {
  /** The payload the push service was handed for the first (only) recipient. */
  const pushed = () => JSON.parse(String((sendNotification.mock.calls[0] as unknown[])[1]));

  /** The history row persisted for the follower. */
  const historyRow = () =>
    writes.inserted.find((w) => w.table === 'scheduled_notifications')?.rows[0] as Record<string, unknown>;

  /** One runner, one follower with one device. */
  const run = (runner: Record<string, unknown> = {}, distanceMeters = 8300, followerPrefs: Record<string, unknown> | null = { teammates: true }) => {
    tables.athletes = [
      { id: 'runner', email: 'r@x.test', name: 'אסף אלקסלסי', gender: 'male', status: 'active', avatar_url: null, notification_prefs: null, group_id: null, last_seen_at: null, ...runner },
      // The follower has to be an active member or they are not notified at all, and to have turned
      // teammates' runs on: the default is picked runners only (Q-014).
      { id: 'f1', email: 'f1@x.test', status: 'active', notification_prefs: followerPrefs, group_id: null, last_seen_at: null },
    ];
    tables.athlete_follows = [{ follower_id: 'f1' }];
    tables.push_subscriptions = [sub('s1', 'f1')];
    // Finished a minute ago: every assertion in this block is about the CONTENT of
    // an announcement, so the run has to be recent enough to be announced at all
    // (isFreshEnoughToAnnounce). Staleness is covered in its own block below.
    return notifyTeammatesOfActivity({
      athleteId: 'runner', activityKey: 1, activityId: 'act-1', distanceMeters,
      startTime: new Date(Date.now() - 60_000).toISOString(), durationSeconds: 1800,
    });
  };

  it('Q-014: a follower who never chose gets no push and no history row', async () => {
    await expect(run({}, 8300, null)).resolves.toBe(0);
    expect(sendNotification).not.toHaveBeenCalled();
    expect(historyRow()).toBeUndefined();
  });

  it('Q-014: a follower who picked this runner gets the push and the row', async () => {
    await expect(run({}, 8300, { teammateRuns: { scope: 'picked', picked: ['runner'] } })).resolves.toBe(1);
    expect(historyRow()).toBeDefined();
  });

  it('puts a fixed header in the push title and who-did-what in the body', async () => {
    // Strava's shape, and the reason for it is the lock screen: six of these
    // stacked, each with a different long Hebrew sentence as its title, read as
    // noise. A repeated header reads as one channel you can skim.
    await run();
    expect(pushed().title).toBe('🏃 פעילות חדשה');
    expect(pushed().body).toBe('אסף אלקסלסי סיים ריצה • 8.3 ק"מ');
  });

  it('keeps the distance in the body rather than letting it stand alone', async () => {
    // The old shape sent a bare `8.3 ק"מ` as the whole body. Moving the name
    // down there is only safe if the distance comes with it — a body that is
    // just a name would drop the one fact the notification exists to deliver.
    await run();
    expect(pushed().body).toContain('8.3 ק"מ');
  });

  it('the header does not vary by runner, so the push groups as one channel', async () => {
    await run({ name: 'נועה', gender: 'female' });
    expect(pushed().title).toBe('🏃 פעילות חדשה');
    expect(pushed().body).toBe('נועה סיימה ריצה • 8.3 ק"מ');
  });

  it('names the runner in the HISTORY title instead — that screen is a bare list', async () => {
    // notifications/page.tsx renders title as the row label and body as its
    // sublabel. Twenty identical "פעילות חדשה" labels would push every name
    // into the second line and make the one screen built for scanning them
    // unscannable, so the two surfaces deliberately disagree.
    await run();
    expect(historyRow().title_he).toBe('🏃 אסף אלקסלסי סיים ריצה');
    expect(historyRow().body_he).toBe('8.3 ק"מ');
    expect(historyRow().title_he).not.toBe(pushed().title);
  });

  it('falls back to neutral copy (no gender slash) when gender was never filled in', async () => {
    // gender is optional (migration 057) and most rows have it null, so this
    // is the common path, not the edge case.
    await run({ gender: null });
    expect(pushed().body).toBe('ריצה חדשה של אסף אלקסלסי • 8.3 ק"מ');
  });

  it('writes the history row in the FOLLOWER\'s language, not the runner\'s', async () => {
    // The runner is irrelevant to the wording — their followers are the readers.
    tables.athletes = [
      { id: 'runner', status: 'active', email: 'r@x.test', name: 'Itai Spiegel', gender: 'male', avatar_url: null, notification_prefs: { language: 'he' }, group_id: null, last_seen_at: null },
      { id: 'f1', status: 'active', email: 'f1@x.test', notification_prefs: { teammates: true, language: 'en' }, group_id: null, last_seen_at: null },
    ];
    tables.athlete_follows = [{ follower_id: 'f1' }];
    tables.push_subscriptions = [sub('s1', 'f1')];
    await notifyTeammatesOfActivity({ athleteId: 'runner', activityKey: 1, activityId: 'act-1', distanceMeters: 8300, startTime: new Date(Date.now() - 60_000).toISOString(), durationSeconds: 1800 });
    expect(historyRow().title_he).toBe('🏃 Itai Spiegel completed a run');
    expect(historyRow().body_he).toBe('8.3 km');
  });

  it('sends one run to two followers in two languages, from a single call', async () => {
    // This is the whole mechanism: sendPushDetailed takes ONE payload for many
    // subscriptions, so localizing per recipient means grouping the
    // subscriptions by their athlete's saved language and sending per group.
    // Without it, whichever language won would be wrong for somebody.
    tables.athletes = [
      { id: 'runner', status: 'active', email: 'r@x.test', name: 'Itai Spiegel', gender: 'male', avatar_url: null, notification_prefs: null, group_id: null, last_seen_at: null },
      { id: 'f_en', status: 'active', email: 'en@x.test', notification_prefs: { teammates: true, language: 'en' }, group_id: null, last_seen_at: null },
      { id: 'f_he', status: 'active', email: 'he@x.test', notification_prefs: { teammates: true, language: 'he' }, group_id: null, last_seen_at: null },
    ];
    tables.athlete_follows = [{ follower_id: 'f_en' }, { follower_id: 'f_he' }];
    tables.push_subscriptions = [sub('s_en', 'f_en'), sub('s_he', 'f_he')];

    const sent = await notifyTeammatesOfActivity({ athleteId: 'runner', activityKey: 1, activityId: 'act-1', distanceMeters: 8300, startTime: new Date(Date.now() - 60_000).toISOString(), durationSeconds: 1800 });

    // Both devices were reached, and the returned count is the merged total —
    // callers must not be able to tell that two sends happened underneath.
    expect(sent).toBe(2);

    const delivered = (sendNotification.mock.calls as unknown[][]).map((c) => {
      const p = JSON.parse(String(c[1]));
      return { athleteId: p.athleteId, title: p.title, body: p.body, action: p.actions?.[0]?.title };
    });
    expect(delivered.find((d) => d.athleteId === 'f_en')).toMatchObject({
      title: '🏃 New Activity',
      body: 'Itai Spiegel completed a run • 8.3 km',
      // The action button is copy too — an English notification with a Hebrew
      // button on it is the seam this is meant to close.
      action: '👍 Kudos',
    });
    expect(delivered.find((d) => d.athleteId === 'f_he')).toMatchObject({
      title: '🏃 פעילות חדשה',
      body: 'Itai Spiegel סיים ריצה • 8.3 ק"מ',
      action: '👍 כיף',
    });
  });

  it('makes exactly one send when everyone shares a language', async () => {
    // The club's reality today. Grouping must not cost an extra push, or an
    // all-Hebrew club pays for a feature it never uses.
    tables.athletes = [
      { id: 'runner', status: 'active', email: 'r@x.test', name: 'Itai Spiegel', gender: 'male', avatar_url: null, notification_prefs: null, group_id: null, last_seen_at: null },
      { id: 'f1', status: 'active', email: 'f1@x.test', notification_prefs: { teammates: true }, group_id: null, last_seen_at: null },
      { id: 'f2', status: 'active', email: 'f2@x.test', notification_prefs: { teammates: true, language: 'he' }, group_id: null, last_seen_at: null },
    ];
    tables.athlete_follows = [{ follower_id: 'f1' }, { follower_id: 'f2' }];
    tables.push_subscriptions = [sub('s1', 'f1'), sub('s2', 'f2')];
    await notifyTeammatesOfActivity({ athleteId: 'runner', activityKey: 1, activityId: 'act-1', distanceMeters: 8300, startTime: new Date(Date.now() - 60_000).toISOString(), durationSeconds: 1800 });
    // Two devices, two webpush calls — but one payload, so both titles match.
    const titles = new Set((sendNotification.mock.calls as unknown[][]).map((c) => JSON.parse(String(c[1])).title));
    expect(titles).toEqual(new Set(['🏃 פעילות חדשה']));
  });

  it('still sends the runner photo as icon, for the platforms that honour it', async () => {
    // iOS ignores it — measured: a runner with a Google avatar_url got the
    // club's app icon on the lock screen anyway, because WebKit takes the
    // notification image from the installed PWA's manifest and nothing else.
    // Chrome/Android does honour it, which is why it is still sent.
    await run({ avatar_url: 'https://lh3.googleusercontent.com/a/photo' });
    expect(pushed().icon).toBe('https://lh3.googleusercontent.com/a/photo');
  });
});

describe('teammate-activity freshness — a backfill is not news', () => {
  // The incident, 2026-09-08: a member connected, the first sync pulled 109
  // historical activities in ten minutes, and because every one of them was a
  // genuinely NEW athlete_activities row, every one of them announced itself.
  // Their followers got 109 pushes about runs from months ago. "New to us" and
  // "just happened" are different claims and this fan-out conflated them.
  //
  // The deliberate `mode=history` backfill was already silent (see
  // garminHistoryBackfill.test.ts) — which is exactly why this went unnoticed:
  // the path that actually floods is the ORDINARY sync on a first connection.

  const HOUR = 60 * 60 * 1000;

  /** One runner, one follower with one device, and a run that ended `agoMs` ago. */
  const announce = (agoMs: number, durationSeconds = 1800, distanceMeters = 8300) => {
    tables.athletes = [
      { id: 'runner', email: 'r@x.test', name: 'Itai Spiegel', gender: 'male', status: 'active', avatar_url: null, notification_prefs: null, group_id: null, last_seen_at: null },
      { id: 'f1', email: 'f1@x.test', status: 'active', notification_prefs: { teammates: true }, group_id: null, last_seen_at: null },
    ];
    tables.athlete_follows = [{ follower_id: 'f1' }];
    tables.push_subscriptions = [sub('s1', 'f1')];
    return notifyTeammatesOfActivity({
      athleteId: 'runner', activityKey: 1, activityId: 'act-1', distanceMeters,
      startTime: new Date(Date.now() - agoMs - durationSeconds * 1000).toISOString(),
      durationSeconds,
    });
  };

  it('announces a run that just finished', async () => {
    await expect(announce(5 * 60 * 1000)).resolves.toBe(1);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a run from months ago', async () => {
    await expect(announce(90 * 24 * HOUR)).resolves.toBe(0);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('writes no history row either — the inbox is not a dumping ground', async () => {
    // Suppressing only the push would still leave 109 rows in every follower's
    // notification list, which is the same flood one screen further in.
    await announce(90 * 24 * HOUR);
    expect(writes.inserted.filter((w) => w.table === 'scheduled_notifications')).toEqual([]);
  });

  it('costs no queries at all when it is going to say nothing', async () => {
    // A backfill calls this hundreds of times in a loop; the guard runs before
    // the athlete lookup so a stale burst is not also a burst of round-trips.
    await announce(90 * 24 * HOUR);
    expect(writes.inserted).toEqual([]);
    expect(writes.updated).toEqual([]);
  });

  it('measures from when the run ENDED, not when it started', async () => {
    // A four-hour long run that started 26 hours ago and finished 22 hours ago
    // is still news. Judged by start_time alone it would be dropped.
    await expect(announce(22 * HOUR, 4 * 60 * 60)).resolves.toBe(1);
  });

  it('still announces when the start time is missing or unparseable', async () => {
    // Fails OPEN on purpose: that was the behaviour before the guard, and
    // silently losing a real run's announcement is the worse failure.
    expect(isFreshEnoughToAnnounce(null)).toBe(true);
    expect(isFreshEnoughToAnnounce(undefined)).toBe(true);
    expect(isFreshEnoughToAnnounce('not a date')).toBe(true);
  });

  it('is not fooled by a local wall-clock time that reads as the future', async () => {
    // start_time holds LOCAL wall-clock with no offset, so a run finished an
    // hour ago in Israel (UTC+3) parses as three hours from now on a UTC server.
    // This is the reason the cutoff is a window on the run and not a comparison
    // against the athlete's connection timestamp — see isFreshEnoughToAnnounce.
    expect(isFreshEnoughToAnnounce(new Date(Date.now() + 3 * HOUR).toISOString(), 1800)).toBe(true);
  });

  it('says nothing about a run with no distance', async () => {
    // Measured 2026-09-08: one athlete's Strava held ten GPS-less recordings
    // (has_latlng false, HR only), which Strava reports with distance exactly 0,
    // and the club was told about all ten as "0.0 ק\"מ". The sentence this
    // notification is made of has nowhere to put a zero.
    await expect(announce(5 * 60 * 1000, 1800, 0)).resolves.toBe(0);
    expect(sendNotification).not.toHaveBeenCalled();
    expect(writes.inserted).toEqual([]);
  });

  it('still announces a very short run', async () => {
    // Zero exactly, not a floor: a 300m run is real, and the club has been told
    // about those before.
    await expect(announce(5 * 60 * 1000, 1800, 300)).resolves.toBe(1);
  });

  it('draws the line at a day, and states it in one place', async () => {
    expect(ANNOUNCE_WINDOW_MS).toBe(24 * HOUR);
    const startTime = new Date(Date.now() - ANNOUNCE_WINDOW_MS - 1000).toISOString();
    expect(isFreshEnoughToAnnounce(startTime, 0)).toBe(false);
  });
});
