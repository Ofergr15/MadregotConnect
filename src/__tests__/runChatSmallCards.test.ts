// Run chat: smaller run cards. The real AI route and the real seeding; Stream, the DB and the model are fakes.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoachTool } from '@/lib/run-chat/ai-complete';
import type { StravaRunAttachment, ToolTraceAttachment } from '@/lib/run-chat/attachments';
import { resetAiLockForTests } from '@/lib/run-chat/ai-lock';

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  rows: [] as any[], messages: [] as any[], sent: [] as any[], updated: [] as any[], selects: [] as string[],
  youth: { ids: new Set<string>(), failed: false }, turn: async (_tools: any[]) => {}, gpx: '', feed: [] as any[], feedDown: false, options: [] as any[],
}));

const db = {
  from: (table: string) => {
    let rows: Row[] = table === 'run_chats'
      ? [{ id: 'chat-1', activity_id: 'now', athlete_id: 'runner-1', coach_id: null, planned_text: 'plan', planned_workout: null }]
      : table === 'athletes' ? [{ id: 'runner-1', role: 'runner', extra_roles: [] }]
        : table === 'feed_items' ? h.feed : h.rows;
    const b: Row = {};
    for (const k of ['or', 'order', 'limit', 'gte', 'lte', 'update']) b[k] = () => b;
    b.select = (c: string) => { if (table === 'athlete_activities') h.selects.push(c); return b; };
    b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b; };
    b.neq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] !== v); return b; };
    b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
    b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve(table === 'feed_items' && h.feedDown ? { data: null, error: { message: 'down' } } : { data: rows, error: null }).then(ok);
    return b;
  },
};
const channel = {
  watch: async () => {}, sendEvent: async () => {},
  // The newest ones, as Stream does.
  query: async (q: Row) => ({ messages: h.messages.slice(-(q?.messages?.limit ?? 100)) }),
  sendMessage: async (m: Row) => { h.sent.push(structuredClone(m)); return { message: { id: 'trace' } }; },
  // As Stream does: a full update leaves only what was sent, a partial one changes only what was set.
  getClient: () => ({
    updateMessage: async (m: Row, _by: string, o: unknown) => { h.options.push(o); h.updated.push(structuredClone(m)); },
    partialUpdateMessage: async (id: string, { set }: { set: Row }, _by: string, o: unknown) => { h.options.push(o); h.updated.push(structuredClone({ ...h.messages.find((m) => m.id === id), ...set })); },
  }),
};

vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'runner-1', isStaff: false } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/youth/flag-guard', () => ({ youthNoAi: async () => 'off' }));
vi.mock('@/lib/run-chat/run-artifacts', () => ({ ensureLapsArtifact: async () => 'https://img.test/laps.png' }));
vi.mock('@/lib/strava/gpx-store', async (orig) => ({ ...(await orig<object>()), readGpx: async () => h.gpx }));
vi.mock('@/lib/run-chat/ai-complete', () => ({ completeCoachTurn: async (t: { tools: CoachTool[] }) => { await h.turn(t.tools); return 'the answer'; } }));
vi.mock('@/lib/stream/server', () => ({
  getStreamServerClient: () => ({ channel: () => channel }),
  CHANNEL_TYPE: 'messaging', channelId: (id: string) => id, ensureAiUser: async () => {}, AI_USER_ID: 'aicoach',
}));

const POINTS = Array.from({ length: 50 }, (_, i) => ({ lat: 11.1 + i / 1000, lng: 22.2 + i / 1000 }));
const run = (id: string, over: Row = {}): Row => ({
  id, athlete_id: 'runner-1', activity_name: `run ${id}`, start_time: '2026-12-01T06:00:00Z', distance: 10000, duration: 3000,
  average_pace: 300, average_hr: 150, laps: [], gps_points: POINTS, strava_gpx_url: `${id}.gpx`, ...over,
});
const LAPS = [{ distance: 1000, moving_time: 300, average_heartrate: 150 }, { distance: 1000, moving_time: 300, average_heartrate: 150 }];
const ask = async () => {
  const { POST } = await import('@/app/api/run-chat/[chatId]/ai/route');
  return POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ messageId: 'q' }) }), { params: Promise.resolve({ chatId: 'chat-1' }) });
};
const written = () => JSON.stringify([h.sent, h.updated]);
let logged = '';

beforeEach(() => {
  vi.restoreAllMocks();
  resetAiLockForTests();
  h.rows = [run('now'), run('old')];
  h.messages = [{ id: 'q', text: 'how was it @aicoach', user: { id: 'runner-1' } }];
  h.sent.length = 0; h.updated.length = 0; h.selects.length = 0;
  h.youth = { ids: new Set(), failed: false };
  h.turn = async () => {};
  h.feed = []; h.feedDown = false; h.options.length = 0;
  h.gpx = `<gpx><trkpt lat="11.1" lon="22.2"/></gpx>${'x'.repeat(3000)}`;
  logged = '';
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logged += `${a.map(String).join(' ')}\n`; });
});

describe('Run chat: smaller run cards', () => {
  it('a new card', async () => {
    h.turn = async (tools) => { await tools.find((t) => t.name === 'get_recent_runs').run({}); };
    expect((await ask()).status).toBe(200);
    const cards = h.sent.find((m) => m.text === 'the answer')!.attachments as StravaRunAttachment[];
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ type: 'strava_run', run: { id: 'old', distance_km: 10, pace: '5:00/km', average_hr: 150 }, laps_image_url: 'https://img.test/laps.png', route_points: [] });
    expect(cards[0].gpx_url).toBeTruthy();
    expect(written()).not.toMatch(/"lat"|11\.1/);
    expect(h.selects.filter((c) => c.includes('strava_gpx_url')).join()).not.toContain('gps_points');
  });

  it('a step with a short line', async () => {
    let given = '';
    h.turn = async (tools) => { given = await tools.find((t) => t.name === 'get_activity_gpx').run({}); };
    await ask();
    expect(given).toBe(h.gpx);
    const last = h.updated.at(-1)!.attachments[0] as ToolTraceAttachment;
    expect(last.steps).toEqual([{ id: 'get_activity_gpx-1', name: 'get_activity_gpx', status: 'complete', args: {}, result: 'הבדיקה הסתיימה.' }]);
    expect(written()).not.toMatch(/gpx>|trkpt|11\.1/);
    expect(logged).toContain('tool=get_activity_gpx done');
    expect(logged).not.toMatch(/gpx>|trkpt|11\.1/);
  });

  it.each([
    ['get_activity_details', {}], ['analyze_activity_laps', {}], ['get_planned_workout', {}], ['analyze_activity_workout', {}],
    ['get_recent_runs', {}], ['search_run_history', {}], ['compare_runs', { comparison_date: '2026-12-01' }], ['find_similar_workouts', {}],
  ])('step %s, with the same short line', async (name, args) => {
    h.rows = [run('now', { laps: LAPS, perceived_rpe: 7 }), run('old', { laps: LAPS, perceived_rpe: 7 })];
    let given = '';
    h.turn = async (tools) => { given = await tools.find((t) => t.name === name).run(args); };
    await ask();
    expect(given).toMatch(name === 'get_planned_workout' ? /^plan$/ : /5:00\/km[\s\S]*150|150[\s\S]*5:00\/km/);
    const steps = h.updated.at(-1)!.attachments[0].steps;
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ name, status: 'complete', result: 'הבדיקה הסתיימה.' });
    expect(JSON.stringify(steps)).not.toMatch(/km|average_hr|rpe/);
    expect(logged).toContain(`tool=${name} done`);
    expect(logged).not.toMatch(/5:00\/km|average_hr|rpe/);
  });
});

describe('Run chat: smaller run cards, opening a chat again', () => {
  const card = (over: Row = {}) => ({ type: 'strava_run', version: 1, run: { id: 'old', lap_count: 0 }, laps_image_url: null, ...over });
  const open = async (attachment: Row, fields: Row = {}) => {
    h.messages = [{ id: 'old-answer', text: 'an old answer', user: { id: 'aicoach' }, attachments: [attachment], ...fields }];
    const { ensureChatSeeded } = await import('@/lib/run-chat/seed-chat');
    const url = 'https://img.test/plan.png';
    const plan = { title: 'the plan', prompt: 'plan', segments: [] };
    await ensureChatSeeded({
      supabase: db as never, channel: channel as never, weeklyPlanText: 'plan', structuredWorkout: plan, publishedImageUrl: url,
      chat: { id: 'chat-1', activity_id: 'now', athlete_id: 'runner-1', coach_id: null, stream_channel_id: 's', planned_text: 'plan', planned_workout: plan, clipboard_image_url: url },
    });
    return h.updated.filter((m) => m.id === 'old-answer');
  };

  it('an old card, nothing new', async () => {
    expect(await open(card())).toEqual([]);
    expect(written()).not.toContain('"lat"');
  });

  it('an old card whose laps came later', async () => {
    h.rows = [run('now'), run('old', { laps: [{ distance: 1000, moving_time: 300 }] })];
    const [m] = await open(card());
    expect(m.attachments[0]).toMatchObject({ laps_image_url: 'https://img.test/laps.png', run: { id: 'old', lap_count: 1 } });
    expect(m.attachments[0].route_points ?? []).toEqual([]);
  });

  it('the rest of the message stays when its card changes', async () => {
    h.rows = [run('now'), run('old', { laps: LAPS })];
    const rest = { asked_by: 'runner-1', pinned: true, parent_id: 'm1', anything_else: 'x' };
    const [m] = await open(card(), rest);
    expect(m).toMatchObject({ ...rest, id: 'old-answer', text: 'an old answer' });
    expect(m.attachments[0].run.lap_count).toBe(2);
  });

  it('an older card is left as it is', async () => {
    expect(await open(card({ route_points: POINTS.slice(0, 3) }))).toEqual([]);
  });

  it.each([['one', { ids: new Set(['runner-1']), failed: false }], ['two', { ids: new Set<string>(), failed: true }]])('as before, case %s', async (_n, youth) => {
    h.youth = youth;
    const [m] = await open(card({ route_points: POINTS.slice(0, 3) }));
    expect(m.attachments[0].route_points).toEqual([]);
  });
});

describe('Run chat: run cards, what they leave out', () => {
  const PACE = /5:00\/km|"pace_s_per_km":300/;
  const HR = /"(average|max)_hr":1/;
  const hide = (id: string, ...hiddenFields: string[]) => { h.feed.push({ activity_id: id, payload: { hiddenFields } }); };
  const open = async (messages: Row[] = []) => {
    h.messages = messages;
    const { ensureChatSeeded } = await import('@/lib/run-chat/seed-chat');
    const url = 'https://img.test/plan.png';
    const plan = { title: 'the plan', prompt: 'plan', segments: [] };
    await ensureChatSeeded({
      supabase: db as never, channel: channel as never, weeklyPlanText: 'plan', structuredWorkout: plan, publishedImageUrl: url,
      chat: { id: 'chat-1', activity_id: 'now', athlete_id: 'runner-1', coach_id: null, stream_channel_id: 's', planned_text: 'plan', planned_workout: plan, clipboard_image_url: url },
    });
  };
  const actuals = () => [...h.sent, ...h.updated].filter((m) => m.run_chat_seed === 'actuals');
  const seeded = (m: Row): Row => ({ ...m, id: 'seed', user: { id: 'aicoach' } });
  // Pace can no longer be hidden (31.12.2026): a stored 'pace' is ignored, so it neither leaves the card nor lands in `hidden`.
  const CASES = [
    ['nothing', [], [], true, true], ['a stored pace (ignored)', ['pace'], [], true, true], ['heart rate', ['heart_rate'], ['heart_rate'], true, false],
    ['both stored (pace ignored)', ['pace', 'heart_rate'], ['heart_rate'], true, false],
  ] as const;

  beforeEach(() => { h.rows = [run('now', { laps: LAPS, max_hr: 170 }), run('old', { laps: LAPS, max_hr: 170 })]; });

  it.each(CASES)('the first card: %s', async (_n, fields, kept, pace, hr) => {
    hide('now', ...fields);
    await open();
    const [{ attachments: [card] }] = actuals();
    expect(PACE.test(JSON.stringify(card))).toBe(pace);
    expect(HR.test(JSON.stringify(card))).toBe(hr);
    expect(card).toMatchObject({ hidden: kept, laps_image_url: kept.length ? null : 'https://img.test/laps.png', run: { distance_km: 10, duration_s: 3000, lap_count: 2 } });
  });

  it.each(CASES)('a card with an answer: %s', async (_n, fields, kept, pace, hr) => {
    hide('old', ...fields);
    h.turn = async (tools) => { await tools.find((t) => t.name === 'get_recent_runs').run({}); };
    await ask();
    const [card] = h.sent.find((m) => m.text === 'the answer')!.attachments;
    expect(PACE.test(JSON.stringify(card))).toBe(pace);
    expect(HR.test(JSON.stringify(card))).toBe(hr);
    expect(card).toMatchObject({ hidden: kept, laps_image_url: kept.length ? null : 'https://img.test/laps.png' });
  });

  // NOTE: src/lib/run-chat/card-stats.ts still has CARD_STATS = ['pace', 'heart_rate'], so an unread list still closes pace on a run card.
  it('not read: both are left out', async () => {
    h.feedDown = true;
    await open();
    expect(JSON.stringify(actuals())).not.toMatch(PACE);
    expect(JSON.stringify(actuals())).not.toMatch(HR);
  });

  it('opened again: written once, and again only when the choice changes', async () => {
    hide('now', 'pace');
    await open();
    expect(actuals()[0].attachments[0]).toMatchObject({ hidden: [], run: { pace: '5:00/km' } }); // a stored pace is ignored
    h.feed = []; hide('now', 'heart_rate');
    await open();
    const first = seeded(actuals().at(-1)!);
    h.sent.length = 0; h.updated.length = 0;
    await open([first]);
    expect(actuals()).toEqual([]);
    h.feed = []; hide('now', 'pace', 'heart_rate');
    await open([first]);
    expect(actuals()).toEqual([]);
    h.feed = [];
    await open([first]);
    expect(actuals()[0].attachments[0]).toMatchObject({ hidden: [], run: { pace: '5:00/km', average_hr: 150 } });
  });

  describe('a first card from before', () => {
    const before = async (over: Row = {}) => {
      await open();
      const { hidden: _h, ...old } = actuals()[0].attachments[0];
      // The version is in the picture's name.
      const { LAPS_CLIPBOARD_VERSION } = await import('@/lib/run-chat/strava-laps-clipboard');
      old.laps_image_url = `https://img.test/laps-${LAPS_CLIPBOARD_VERSION}-2.png`;
      const message = seeded({ ...actuals()[0], attachments: [{ ...old, ...over }] });
      h.sent.length = 0; h.updated.length = 0; h.options.length = 0;
      return message;
    };

    it('nothing hidden: as it is', async () => {
      await open([await before()]);
      expect(actuals()).toEqual([]);
    });
    it('hidden now: written once, in place, with no notification', async () => {
      const old = await before();
      hide('now', 'pace', 'heart_rate');
      await open([old]);
      expect(h.sent.filter((m) => m.run_chat_seed === 'actuals')).toEqual([]);
      expect(actuals()).toHaveLength(1);
      expect(actuals()[0]).toMatchObject({ id: 'seed', attachments: [{ hidden: ['heart_rate'], laps_image_url: null }] });
      expect(JSON.stringify(actuals())).toMatch(PACE); // a stored pace is ignored
      expect(JSON.stringify(actuals())).not.toMatch(HR);
      expect(h.options.at(-1)).toEqual({ skip_push: true });
      const next = seeded(actuals()[0]);
      h.updated.length = 0;
      await open([next]);
      expect(actuals()).toEqual([]);
    });
    it('not read: as it is, even with later laps, and so is one from now', async () => {
      const old = await before({ run: { id: 'now', lap_count: 0, pace: '5:00/km' } });
      h.feedDown = true;
      await open([old]);
      await open([{ ...old, attachments: [{ ...old.attachments[0], hidden: [] }] }]);
      expect(actuals()).toEqual([]);
    });
    it('far back in a long chat: found, and no second one', async () => {
      const old = await before();
      hide('now', 'heart_rate');
      await open([old, ...Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, text: 'hi', user: { id: 'runner-1' } }))]);
      expect(h.sent.filter((m) => m.run_chat_seed === 'actuals')).toEqual([]);
      expect(actuals().map((m) => m.id)).toEqual(['seed']);
    });
  });

  describe('another run\'s card, opening the chat again', () => {
    const card = (over: Row = {}): Row => ({ type: 'strava_run', version: 1, run: { id: 'old', lap_count: 2, pace: '5:00/km', pace_s_per_km: 300, average_hr: 150 }, laps_image_url: 'https://img.test/x.png', ...over });
    const again = async (attachment: Row) => {
      await open([{ id: 'old-answer', text: 'an answer', user: { id: 'aicoach' }, attachments: [attachment] }]);
      return h.updated.filter((m) => m.id === 'old-answer');
    };

    const { hidden: _none, ...plain } = card({ hidden: undefined });
    const settled = async () => {
      const { LAPS_CLIPBOARD_VERSION } = await import('@/lib/run-chat/strava-laps-clipboard');
      return { ...plain, laps_image_url: `https://img.test/old/laps-${LAPS_CLIPBOARD_VERSION}-2.png` };
    };
    it('from before, nothing hidden: as it is', async () => {
      expect(await again(await settled())).toEqual([]);
    });
    it('from before, hidden now: left out once, with no notification', async () => {
      hide('old', 'pace', 'heart_rate');
      const [m] = await again(await settled());
      expect(m.attachments[0]).toMatchObject({ hidden: ['heart_rate'], laps_image_url: null, run: { id: 'old', pace: '5:00/km', pace_s_per_km: 300, average_hr: null, lap_count: 2 } });
      expect(h.options.at(-1)).toEqual({ skip_push: true });
      h.updated.length = 0;
      expect(await again(m.attachments[0])).toEqual([]);
    });
    it('from before, not read: as it is, even with later laps', async () => {
      h.feedDown = true;
      expect(await again(await settled())).toEqual([]);
      expect(await again({ ...(await settled()), run: { id: 'old', lap_count: 0, pace: '5:00/km' } })).toEqual([]);
    });
    it('the same picture beside it goes too, and other photos stay', async () => {
      hide('old', 'heart_rate');
      const photo = { type: 'image', image_url: 'https://img.test/other.png' };
      await open([{ id: 'old-answer', text: 'an answer', user: { id: 'aicoach' }, attachments: [await settled(), { type: 'image', image_url: 'https://img.test/old/laps-v1-2.png' }, photo] }]);
      expect(h.updated.find((m) => m.id === 'old-answer')!.attachments).toEqual([expect.objectContaining({ hidden: ['heart_rate'] }), photo]);
    });
    it('shown again and then hidden again: the picture goes each time', async () => {
      hide('old', 'heart_rate');
      const [m] = await again({ ...(await settled()), hidden: ['heart_rate'], run: { id: 'old', lap_count: 2, average_hr: null } });
      expect(m.attachments[0]).toMatchObject({ hidden: ['heart_rate'], laps_image_url: null });
    });
    it('from now, hidden since: left out', async () => {
      hide('old', 'heart_rate');
      const [m] = await again(card({ hidden: [] }));
      expect(m.attachments[0]).toMatchObject({ hidden: ['heart_rate'], laps_image_url: null, run: { pace: '5:00/km', pace_s_per_km: 300, average_hr: null, lap_count: 2 } });
    });
    it('from now, hidden from the start: no picture comes later', async () => {
      hide('old', 'heart_rate');
      expect(await again(card({ hidden: ['heart_rate'], laps_image_url: null, run: { id: 'old', lap_count: 2, pace: '5:00/km', pace_s_per_km: 300, average_hr: null } }))).toEqual([]);
    });
    it('laps that came later: no picture either', async () => {
      hide('old', 'heart_rate');
      const [m] = await again(card({ run: { id: 'old', lap_count: 0, pace: '5:00/km', average_hr: 150 }, laps_image_url: null }));
      expect(m.attachments[0]).toMatchObject({ hidden: ['heart_rate'], laps_image_url: null, run: { pace: '5:00/km', average_hr: null, lap_count: 2 } });
    });
  });
});
