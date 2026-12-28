import { expect, vi } from 'vitest';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { NOW, watchWorld } from './watch-world';

/**
 * Item 142, for the tests of group sends: made-up people, a database in memory and phones that are lib/push-dry-run, under the real routes,
 * transport, minute job and approval. Import this before the routes. The person who presses is `state.user`; the owner answers through `say`.
 */
export const state = { w: null as unknown as ReturnType<typeof watchWorld>, user: {} as object, phones: [] as string[], after: [] as Array<() => Promise<unknown>>, lines: new Map<string, { type: string } | 'down'>() };
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => state.w.client }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (work: () => Promise<unknown>) => { state.after.push(work); } }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: state.user }) }));
vi.mock('@/lib/stream/server', async (orig) => ({
  ...(await orig<object>()),
  getStreamServerClient: () => ({
    channel: () => ({ sendMessage: async (m: { id?: string }) => { const id = m.id ?? `line-${state.lines.size}`; state.lines.set(id, { type: 'regular' }); return { message: { id } }; } }),
    getMessage: async (id: string) => { const l = state.lines.get(id); if (l === 'down') throw new Error('down'); if (!l) throw Object.assign(new Error('no such message'), { status: 404 }); return { message: l }; },
  }),
}));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/cron/auth', async (orig) => ({ ...(await orig<object>()), cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));

const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');
const cron = await import('@/app/api/cron/notifications/route');
const list = await import('@/app/api/admin/send-approvals/route');
const answer = await import('@/app/api/admin/send-approvals/[id]/route');

const OWNER = { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' };
export type Item = { id: string; version: string; state: string; label: string; title: string; text: string; audience: { total: number } };
export const as = (id: string, more: object = {}) => { state.user = { isSuperUser: false, canApprove: false, isStaff: true, name: id, email: `${id}@x.test`, athleteId: id, role: 'coach', roles: ['coach'], ...more }; };
export const run = async (min: number) => { vi.setSystemTime(NOW.getTime() + min * 60_000); A.resetSendApprovalMemo(); expect((await cron.GET(new Request('http://x.test/api/cron/notifications') as never)).status).toBe(200); };
export const items = async (): Promise<Item[]> => { state.user = OWNER; return (await (await list.GET(new Request('http://x.test'))).json()).items; };
export const say = async (i: Item, a: 'approve' | 'stop') => { state.user = OWNER; expect((await answer.POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ answer: a, version: i.version }) }), { params: Promise.resolve({ id: i.id }) })).status).toBe(200); };
export const flags = (...on: string[]) => { state.w.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' })); A.resetSendApprovalMemo(); };
export const inbox = () => state.w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.audience_id !== 'owner' && r.title_he);
export const told = () => inbox().map((r) => `${r.audience_id} ${r.kind}`).sort();
export const words = () => inbox().map((r) => [r.audience_id, r.title_he, r.body_he, r.url]).sort();
export const got = () => state.phones.filter((p) => p !== 'owner').sort();
/** What is kept of group messages, asked about or not. */
export const kept = () => state.w.tables.app_settings.filter((r) => String(r.key).startsWith('send_approval')).length;
/** What the owner's phone and inbox were asked with. */
export const asked = () => JSON.stringify(state.w.tables.scheduled_notifications.filter((r) => r.audience_id === 'owner'));
/** Breaks a table, for reading or for writing. The answer puts it back. */
export const broken = (table: string, method?: string) => {
  const c = state.w.client, was = c.from, from = c.from.bind(c);
  c.from = ((t: string) => { const q = from(t) as Record<string, unknown>; if (t === table) { if (!method) throw new Error('down'); q[method] = () => { throw new Error('down'); }; } return q; }) as never;
  return () => { c.from = was; };
};
export const post = (body: object, method = 'POST') => new Request('http://x.test/api', { method, body: JSON.stringify(body) });

export function beginGateWorld(people: Record<string, Record<string, unknown>>, schema: Record<string, string[]> = {}): void {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  state.phones.length = 0; state.after.length = 0; state.lines.clear();
  setPushDryRun((d) => { state.phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
  state.w = watchWorld({
    schema: {
      athletes: ['gender', 'avatar_url', 'notification_prefs', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at', 'academy_joined_on', 'academy_training_since'],
      scheduled_notifications: ['title_en', 'body_en', 'image_url', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id', 'created_by', 'updated_at', 'read_at'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
      athlete_follows: ['follower_id', 'followee_id'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
      ...schema,
    },
    unique: { app_settings: [['key']], scheduled_notifications: [['id']] },
  });
  const o = { notification_prefs: { quietHours: { enabled: false } }, garmin_auth: null, birth_date: '1990-01-01' };
  for (const [id, more] of Object.entries(people)) state.w.runner(id, { ...o, ...more });
  state.w.runner('owner', { ...o, role: 'admin', email: SUPER_USER_EMAIL, group_id: null });
  state.w.tables.push_subscriptions = state.w.tables.athletes.map((a) => ({ id: `d-${a.id}`, endpoint: `https://x.test/${a.id}`, p256dh: 'k', auth: 'a', athlete_id: a.id, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T09:00:00Z', user_agent: 'ua' }));
  flags('send_approval_gate');
}
export function endGateWorld(): void { vi.useRealTimers(); vi.restoreAllMocks(); setPushDryRun(null); }
