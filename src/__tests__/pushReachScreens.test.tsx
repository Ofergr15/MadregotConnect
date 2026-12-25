/**
 * MG-01 / S83: the staff screens that say whether a push reaches a member (people list, one
 * poll's results, the composer's preview) counted only push_subscriptions, so a member with
 * just the iPhone app read "notifications off". They now ask the send's own choice of devices.
 * Real routes and real lib/push on fixture tables whose filters work; made-up data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  fail: {} as Record<string, number>,     // how many of the next reads of a table fail
  apns: true,
}));

vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => (h.apns ? { host: 'h' } : null) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const keep: Array<(r: Row) => boolean> = [];
      let one = false; let head = false; let range: [number, number] | null = null;
      const q: Record<string, unknown> = {};
      for (const m of ['or', 'gte', 'gt', 'order', 'limit']) q[m] = () => q;
      q.select = (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return q; };
      q.eq = (c: string, v: unknown) => { if (table === 'surveys') keep.push((r) => r[c] === v); return q; };
      q.in = (c: string, v: unknown[]) => { if (c === 'id' || c === 'athlete_id') keep.push((r) => v.includes(r[c])); return q; };
      q.is = (c: string, v: unknown) => { keep.push((r) => (r[c] ?? null) === v); return q; };
      q.not = (c: string) => { keep.push((r) => r[c] != null); return q; };
      q.range = (a: number, b: number) => { range = [a, b]; return q; };
      q.maybeSingle = () => { one = true; return q; };
      q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
        if ((h.fail[table] ?? 0) > 0) { h.fail[table]--; return Promise.resolve({ data: null, count: null, error: { message: 'timeout' } }).then(ok, bad); }
        let rows = (h.tables[table] ?? []).filter((r) => keep.every((k) => k(r)));
        const count = rows.length;
        if (range) rows = rows.slice(range[0], range[1] + 1);
        return Promise.resolve({ data: head ? null : one ? rows[0] ?? null : rows, count, error: null }).then(ok, bad);
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied: null, caller: { role: 'admin', isSuperUser: false } }),
}));
vi.mock('@/lib/access/require-content', () => ({ requireContentLevel: async () => ({ denied: null }) }));
vi.mock('@/lib/scheduled-composer/gate', () => ({ composerGate: async () => ({ denied: null }) }));
vi.mock('@/lib/surveys', () => ({
  surveyAudienceIds: async () => h.tables.athletes.filter((a) => a.status === 'active').map((a) => a.id),
  cancelSurveyReminders: async () => {}, notifySurveyNonResponders: async () => 0,
}));
vi.mock('next-intl', () => ({ useTranslations: () => (k: string, v?: { n?: number }) => (v?.n === undefined ? k : `${k}:${v.n}`) }));

import { pushReach, subscriptionsForAthletes } from '@/lib/push';
import { GET as people } from '@/app/api/admin/people/route';
import { GET as survey } from '@/app/api/admin/content/surveys/[id]/route';
import { POST as preview } from '@/app/api/admin/scheduled-composer/preview/route';
import { SurveyResultsView, type SurveyResultsData } from '@/components/content/SurveyResults';

const T = (c: string) => c.repeat(64);
const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
const NAMES = ['web', 'iphone', 'both', 'revoked', 'notoken', 'none', 'left'];
const web = (athlete_id: string) => ({ id: `sub-${athlete_id}`, endpoint: `https://push.test/${athlete_id}`, p256dh: 'pkey', auth: 'akey', athlete_id, created_at: old, last_success_at: old });
const ios = (athlete_id: string, apns_token: string | null, revoked_at: string | null = null) => ({ id: `dev-${athlete_id}`, athlete_id, apns_token, revoked_at });

beforeEach(() => {
  h.fail = {}; h.apns = true;
  h.tables = {
    athletes: NAMES.map((id) => ({ id, name: id, role: 'runner', status: id === 'left' ? 'disconnected' : 'active', approved: true, group_id: 'g1' })),
    groups: [{ id: 'g1', name: 'A' }],
    push_subscriptions: [web('web'), web('both'), web('left')],
    athlete_devices: [ios('iphone', T('a')), ios('both', T('b')), ios('revoked', T('c'), old), ios('notoken', null)],
    surveys: [{ id: 's1', question_he: 'q', options_he: ['a', 'b'], closes_at: null, created_at: old, audience_type: 'all', audience_id: null }],
    scheduled_notifications: ['web', 'both'].map((id) => ({ id: `n-${id}`, audience_id: id })),
  };
});

const REACHED = ['both', 'iphone', 'web'];
const getPeople = () => people(new Request('http://x/api/admin/people'));
const getSurvey = async () => (await survey(new Request('http://x'), { params: Promise.resolve({ id: 's1' }) })).json() as Promise<SurveyResultsData>;
const postPreview = (over: Row = {}) => preview(new Request('http://x', { method: 'POST', body: JSON.stringify({ kind: 'message', titleHe: 'x', sendTime: '07:00', repeatDays: [0], audienceType: 'all', push: true, ...over }) }));
const surveyPush = (d: SurveyResultsData) => Object.fromEntries(d.waiting.flatMap((g) => g.people).map((p) => [p.id, p.push]));
const secret = /[abc]{64}|dev-|sub-|push\.test|pkey|akey/;

describe('the screens and the send choose the same members', () => {
  it('pushReach is the people a send reaches', async () => {
    const sent = [...new Set((await subscriptionsForAthletes(NAMES)).map((s) => s.athlete_id))].sort();
    expect(sent).toEqual(REACHED);
    expect([...(await pushReach(NAMES))!.keys()].sort()).toEqual(sent);
  });

  it('people list: an iPhone-only member is on; revoked, without a token and without a device are off', async () => {
    const res = await getPeople();
    const text = await res.text();
    const list = JSON.parse(text).people as Array<{ id: string; pushDevices: number; setupLeft: string[] }>;
    expect(Object.fromEntries(list.map((p) => [p.id, p.pushDevices]))).toEqual({ web: 1, iphone: 1, both: 2, revoked: 0, notoken: 0, none: 0, left: 0 });
    expect(list.find((p) => p.id === 'iphone')!.setupLeft).not.toContain('notifications');
    expect(list.find((p) => p.id === 'none')!.setupLeft).toContain('notifications');
    expect(text).not.toMatch(secret);
  });

  it('people list: a silent browser is "not arriving", but not when the iPhone app is there too', async () => {
    const list = (await (await getPeople()).json()).people as Array<{ id: string; pushDead: boolean }>;
    expect(list.find((p) => p.id === 'web')!.pushDead).toBe(true);
    expect(list.find((p) => p.id === 'both')!.pushDead).toBe(false);
  });

  it('survey results: the same', async () => {
    const d = await getSurvey();
    expect(surveyPush(d)).toEqual({ web: true, iphone: true, both: true, revoked: false, notoken: false, none: false });
    expect(JSON.stringify(d)).not.toMatch(secret);
  });

  it('preview: somebody with a browser and the iPhone app counts once', async () => {
    const res = await postPreview();
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ audience: 6, pushDevices: 3, sent: 0 });
    expect(text).not.toMatch(secret);
    expect(await (await postPreview({ push: false })).json()).toMatchObject({ pushDevices: 0, push: false });
  });

  it('without APNs keys nothing goes to an iPhone, and the screens say so', async () => {
    h.apns = false;
    expect([...(await pushReach(NAMES))!.keys()].sort()).toEqual(['both', 'web']);
  });

  it('a muted kind is not "off": the device count stays', async () => {
    Object.assign(h.tables.athletes[1], { notification_prefs: { coach: false, plan: false } });
    expect((await pushReach(['iphone']))!.get('iphone')).toEqual({ devices: 1, iphone: true });
  });

  it('a large club is read in parts and nobody is lost', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `m${i}`);
    h.tables.athletes = ids.map((id) => ({ id, status: 'active' }));
    h.tables.push_subscriptions = []; h.tables.athlete_devices = ids.map((id, i) => ios(id, String(i).padStart(64, '0')));
    expect((await pushReach(ids))!.size).toBe(450);
  });
});

describe.each(['push_subscriptions', 'athlete_devices'])('a failed read of %s is "not known", never "off"', (table) => {
  it('one failure is read again', async () => {
    h.fail[table] = 1;
    expect([...(await pushReach(NAMES))!.keys()].sort()).toEqual(REACHED);
  });
  it('the send goes on with what it has', async () => {
    h.fail[table] = 9;
    expect((await subscriptionsForAthletes(NAMES)).length).toBe(2);
  });
  it('survey: null for everybody, and the page writes no "no notifications"', async () => {
    h.fail[table] = 9;
    const d = await getSurvey();
    expect(new Set(Object.values(surveyPush(d)))).toEqual(new Set([null]));
    const noop = () => {};
    const html = renderToStaticMarkup(<SurveyResultsView data={d} busy={null} note={null} confirmClose={false} onAskClose={noop} onRemind={noop} onClose={noop} onCopy={noop} />);
    expect(html).toContain('remindNow:6');
    expect(html).not.toMatch(/noPush|withPush/);
  });
  it('people and preview: an error, not a zero', async () => {
    h.fail[table] = 9;
    expect((await getPeople()).status).toBe(500);
    h.fail[table] = 9;
    expect((await postPreview()).status).toBe(500);
  });
});
