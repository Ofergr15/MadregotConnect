// Run chat: smaller run cards. The real AI route and the real seeding; Stream, the DB and the model are fakes.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoachTool } from '@/lib/run-chat/ai-complete';
import type { StravaRunAttachment, ToolTraceAttachment } from '@/lib/run-chat/attachments';
import { resetAiLockForTests } from '@/lib/run-chat/ai-lock';

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  rows: [] as any[], messages: [] as any[], sent: [] as any[], updated: [] as any[], selects: [] as string[],
  youth: { ids: new Set<string>(), failed: false }, turn: async (_tools: any[]) => {}, gpx: '',
}));

const db = {
  from: (table: string) => {
    let rows: Row[] = table === 'run_chats'
      ? [{ id: 'chat-1', activity_id: 'now', athlete_id: 'runner-1', coach_id: null, planned_text: 'plan', planned_workout: null }]
      : h.rows;
    const b: Row = {};
    for (const k of ['or', 'order', 'limit', 'gte', 'lte', 'update']) b[k] = () => b;
    b.select = (c: string) => { if (table === 'athlete_activities') h.selects.push(c); return b; };
    b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b; };
    b.neq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] !== v); return b; };
    b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
    b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok);
    return b;
  },
};
const channel = {
  watch: async () => {}, sendEvent: async () => {},
  query: async () => ({ messages: h.messages }),
  sendMessage: async (m: Row) => { h.sent.push(structuredClone(m)); return { message: { id: 'trace' } }; },
  // As Stream does: a full update leaves only what was sent, a partial one changes only what was set.
  getClient: () => ({
    updateMessage: async (m: Row) => { h.updated.push(structuredClone(m)); },
    partialUpdateMessage: async (id: string, { set }: { set: Row }) => { h.updated.push(structuredClone({ ...h.messages.find((m) => m.id === id), ...set })); },
  }),
};

vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'runner-1', isStaff: false } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/youth/flag-guard', () => ({ youthGuardOn: async () => false }));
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
