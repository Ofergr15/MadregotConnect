// @vitest-environment happy-dom
// A message or a survey to one track of the academy (`academy_track_audience`). Synthetic people only.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ on: true, caller: {} as object, data: undefined as unknown, error: undefined as unknown, asked: [] as unknown[], down: false, survey: vi.fn(async (..._a: unknown[]) => ({ survey: { id: 's1' }, sent: 1 })) }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => h.on && k === 'academy_track_audience' }));
vi.mock('@/lib/features/use-feature', async (o) => ({ ...(await o<object>()), useFeature: () => h.on }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'a@x.test' }) }));
vi.mock('@/lib/access/publish-gate', () => ({ publishGate: async () => ({ denied: null, user: h.caller }) }));
vi.mock('@/lib/week-setup/server', async (o) => ({ ...(await o<object>()), logWeek: async () => true }));
vi.mock('@/lib/surveys', async (o) => ({ ...(await o<object>()), createAndSendSurvey: h.survey, scheduleSurveyReminders: async () => 0 }));
vi.mock('@/lib/api', () => ({ useApi: (url: unknown) => { h.asked.push(url); return { data: url ? h.data : undefined, error: h.error }; } }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { resolveAudience, matchesAudience } = await import('@/lib/push');
const { surveyAudienceIds } = await vi.importActual<typeof import('@/lib/surveys')>('@/lib/surveys');
const { surveyAudienceAllows } = await import('@/lib/survey-audience');
const { trackIfAsked } = await import('@/lib/academy/track-audience-server');
const counts = await import('@/app/api/academy/track-audience/route');
const notes = await import('@/app/api/notifications/route');
const surveys = await import('@/app/api/admin/surveys/route');
const { publishAnnouncement } = await import('@/lib/feed/announce');
const { CLUB_WIDE_NOTICE, TRACK_ONLY_NOTICE } = await import('@/lib/publish/reach');
const { TrackChoice } = await import('@/components/academy/TrackChoice');

const BOSS = { athleteId: 'boss', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: false };
const COACH = { ...BOSS, role: 'academy_coach', roles: ['academy_coach'] };
const FORM = { focus: 'רק תכנית אימון און ליין ומעקב' };
const send = async (r: { POST: (x: Request) => Promise<Response> }, body: object) => (await r.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).status;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(h, { on: true, caller: BOSS, data: undefined, error: undefined, asked: [], down: false }); h.survey.mockClear();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'group_id', 'is_academy', 'role', 'extra_roles', 'is_youth', 'status', 'academy_track', 'academy_intake'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id'], athlete_devices: ['id', 'athlete_id', 'apns_token', 'revoked_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id', 'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'status', 'created_by', 'updated_at', 'last_sent_at', 'sent_count'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'pinned_until', 'group_id', 'visibility'],
    },
    fail: (q) => (h.down && q.table === 'athletes' ? { code: '57014', message: 'timeout' } : null),
  });
  const p = (id: string, over: object) => {
    db.tables.athletes.push({ id, coach_id: COACH_ID, group_id: null, is_academy: true, role: 'runner', extra_roles: [], is_youth: false, status: 'active', academy_track: null, academy_intake: null, ...over });
    db.tables.push_subscriptions.push({ id: `s-${id}`, endpoint: id, p256dh: 'k', auth: 'a', athlete_id: id });
  };
  p('teams', { academy_track: 'frontal' }); p('online', { academy_track: 'online' }); p('form', { academy_intake: FORM }); p('young', { academy_track: 'online', is_youth: true });
  p('left', { academy_track: 'online', is_academy: false }); p('club', { is_academy: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('who gets it', () => {
  const push = async (t: string) => (await resolveAudience(t, null)).map((s) => s.athlete_id);
  it('only whom staff put in the track; the whole academy is as before', async () => {
    expect([await push('academy_teams'), await push('academy_online')]).toEqual([['teams'], ['online']]);
    expect([await surveyAudienceIds(db.client as never, 'academy_teams'), await surveyAudienceIds(db.client as never, 'academy_online')]).toEqual([['teams'], ['online']]);
    expect(await push('academy')).toEqual(['teams', 'online', 'form', 'young']);
  });
  it('not read: an error, never the whole academy', async () => {
    h.down = true;
    await expect(push('academy_online')).rejects.toMatchObject({ name: 'PeopleNotRead' });
    await expect(surveyAudienceIds(db.client as never, 'academy_online', null, { orThrow: true })).rejects.toMatchObject({ name: 'PeopleNotRead' });
  });
  it('a poll, the inbox and the badge go by the same rule', async () => {
    const track = (id: string) => trackIfAsked(db.client as never, id, ['academy_online']);
    const n = { audience_type: 'academy_online', audience_id: null, last_sent_at: '2026-12-02' };
    for (const [id, yes] of [['online', true], ['teams', false], ['form', false], ['young', false], ['left', false]] as const) {
      const a = { id, group_id: null, is_academy: id !== 'left', track: await track(id) };
      expect([id, surveyAudienceAllows(n, a), matchesAudience(n, a, id, '2026-12-01')]).toEqual([id, yes, yes]);
    }
    // No track asked about: nothing is read.
    h.down = true;
    expect(await trackIfAsked(db.client as never, 'online', ['all', 'academy', null])).toBeNull();
  });
});

describe('who may send it', () => {
  const note = { title_he: 'x', body_he: 'y', audience_type: 'academy_online' }, poll = { question_he: 'q', options_he: ['a', 'b'], audience_type: 'academy_online' };
  it('a coach may not, and with the switch off nobody: nothing is kept, and it never becomes everybody', async () => {
    h.caller = COACH;
    expect([await send(notes, note), await send(surveys, poll)]).toEqual([403, 403]);
    h.caller = BOSS; h.on = false;
    expect([await send(notes, note), await send(surveys, poll)]).toEqual([409, 409]);
    expect((await notes.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ id: 'n', audience_type: 'academy_online' }) }))).status).toBe(409);
    expect(db.tables.scheduled_notifications).toEqual([]);
    expect(h.survey).not.toHaveBeenCalled();
  });
  it('the academy manager may: the survey keeps the track', async () => {
    expect(await send(surveys, poll)).toBe(200);
    expect(h.survey.mock.calls[0][0]).toMatchObject({ audienceType: 'academy_online', audienceId: null });
  });
});

describe('the club feed', () => {
  const note = { title_he: 'x', body_he: 'y' }, poll = { question_he: 'q', options_he: ['a', 'b'], feed: true, pin: 'day' };
  const answer = async (r: { POST: (x: Request) => Promise<Response> }, body: object) => (await r.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).json();
  it.each(['academy_teams', 'academy_online'])('%s: nothing goes up, and the sender is told', async (audience_type) => {
    const said = { visibleTo: 'none', notice: TRACK_ONLY_NOTICE };
    expect(await answer(notes, { ...note, audience_type })).toMatchObject({ notification: { audience_type }, ...said });
    expect(await answer(surveys, { ...poll, audience_type })).toMatchObject({ feedItemId: null, pinned: false, ...said });
    // The scanner's way, for one that was scheduled.
    await publishAnnouncement(db.client as never, { id: 'n9', ...note, audience_type });
    expect(db.tables.feed_items).toEqual([]);
  });
  it('the whole academy is as before', async () => {
    expect(await answer(notes, { ...note, audience_type: 'academy' })).toMatchObject({ visibleTo: 'club', notice: CLUB_WIDE_NOTICE });
    expect(await answer(surveys, { ...poll, audience_type: 'academy' })).toMatchObject({ visibleTo: 'club', notice: CLUB_WIDE_NOTICE });
    expect(db.tables.feed_items.map((i) => i.body)).toEqual(['x\ny', 'q']);
  });
});

describe('how many', () => {
  const get = async () => { const r = await counts.GET(new Request('http://x')); return [r.status, await r.json()]; };
  it('each track, and who is in neither, under 21 not counted; the manager only; off; not read', async () => {
    expect(await get()).toEqual([200, { teams: 1, online: 1, unmarked: 1 }]);
    h.down = true; expect((await get())[0]).toBe(503);
    h.on = false; expect((await get())[0]).toBe(404);
    h.caller = COACH; expect((await get())[0]).toBe(403);
  });
  const show = (value: 'all' | 'online', onChange = vi.fn()) => { render(<NextIntlClientProvider locale="he" messages={he}><TrackChoice value={value} onChange={onChange} /></NextIntlClientProvider>); return onChange; };
  it('is said before sending', () => {
    h.data = { teams: 4, online: 1, unmarked: 2 };
    show('online');
    expect(document.body.textContent).toContain('מתאמן אחד במסלול הזה. 2 מתאמנים בלי מסלול שנבחר לא יקבלו את זה. בלי פוסט בפיד.');
    cleanup();
    const pick = show('all');
    expect(document.body.textContent).not.toContain('לא יקבלו');
    fireEvent.click(screen.getByText('אקדמיה בדבוקות'));
    expect(pick).toHaveBeenCalledWith('teams');
  });
  it('not read: no track can be picked. Off: nothing is drawn or asked', () => {
    h.error = { status: 503 }; show('all');
    expect(document.body.textContent).toBe(he.trackChoice.notLoaded);
    cleanup(); h.asked = []; h.on = false; show('all');
    expect([document.body.textContent, h.asked]).toEqual(['', [null]]);
  });
});
