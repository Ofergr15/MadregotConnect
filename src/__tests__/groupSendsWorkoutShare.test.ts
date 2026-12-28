// Item 142: the staff share a workout with a pack. It is in the pack's list at once; the message waits for the owner's yes. A member's own share goes at once.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, asked, beginGateWorld, broken, endGateWorld, flags, got, items, kept, post, run, say, state, told, words } from './helpers/gate-world';

const { GET, POST } = await import('@/app/api/workout-shares/route');

const PACK = '11111111-1111-4111-8111-111111111111', RUNNER = '22222222-2222-4222-8222-222222222222', WORDS = 'מתאים גם למי שחוזר מפציעה';
const ON = ['native_workout_share', 'notif_workout_share'];
const share = async (o: object = {}) => { const r = await POST(post({ groupId: PACK, planDay: { weekStart: '2026-12-20', day: 4 }, message: WORDS, ...o })), j = await r.json(); return { status: r.status, notified: j.notified, waits: j.messageWaits, lost: j.messageLost, id: j.share?.id as string }; };
const to = (...ids: string[]) => ids.map((id) => `${id} workout_share`);

beforeEach(() => {
  beginGateWorld(
    { a: { group_id: PACK }, b: { group_id: PACK }, c: { group_id: PACK }, [RUNNER]: { group_id: null }, coach: { name: 'נועם כהן', role: 'coach', group_id: null } },
    { workout_shares: ['id', 'from_athlete', 'to_athlete', 'group_id', 'plan_week_start', 'plan_day', 'activity_id', 'message', 'status', 'created_at', 'updated_at'], workout_share_responses: ['share_id', 'athlete_id', 'status', 'updated_at'] },
  );
  state.w.tables.groups.push({ id: PACK, name: 'דבוקת הבוקר' });
  flags(...ON, 'send_approval_gate');
  as('coach');
});
afterEach(endGateWorld);

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags(...ON));
  it('the pack hears at once', async () => {
    expect(await share()).toMatchObject({ status: 201, notified: 3, waits: undefined, lost: undefined });
    expect([told(), got()]).toEqual([to('a', 'b', 'c'), ['a', 'b', 'c']]);
    expect(words()[0].slice(1, 3)).toEqual(['נועם שיתפו איתך אימון', WORDS]);
    expect(await (await GET(new Request('http://x.test/api?box=outgoing'))).json()).not.toHaveProperty('messageApproval');
    await run(1); expect([await items(), kept()]).toEqual([[], 0]);
  });
});

describe('the switch on', () => {
  it('shared at once; one question with the pack and none of the words; after the yes the message as it was', async () => {
    const s = await share();
    expect(s).toMatchObject({ status: 201, notified: 0, waits: true });
    expect([state.w.tables.workout_shares.length, told()]).toEqual([1, []]);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more.length, i.audience.total, i.title]).toEqual([0, 3, '🤝 שיתוף אימון עם דבוקת הבוקר']);
    for (const no of ['נועם', WORDS]) expect(asked() + JSON.stringify(i)).not.toContain(no);
    await say(i, 'approve'); await run(3); await run(4);
    expect([told(), got()]).toEqual([to('a', 'b', 'c'), ['a', 'b', 'c']]);
    expect(words()[0]).toEqual(['a', 'נועם שיתפו איתך אימון', WORDS, expect.stringContaining(s.id)]);
    expect(state.w.tables.scheduled_notifications.find((r) => r.audience_id === 'a')).toMatchObject({ object_id: s.id, dedup_key: expect.any(String) });
  });
  it('stopped: nobody is told, and the share stays', async () => {
    await share(); await run(1); await say((await items())[0], 'stop'); await run(2); await run(70);
    expect([told(), state.w.tables.workout_shares.length]).toEqual([[], 1]);
  });
  it('a member to their own pack, the staff to one person, and a pack of one: at once', async () => {
    as('a', { isStaff: false, role: 'athlete', roles: ['athlete'] }); expect(await share()).toMatchObject({ notified: 2, waits: undefined });
    as('coach'); expect(await share({ groupId: undefined, toAthleteId: RUNNER })).toMatchObject({ notified: 1, waits: undefined });
    for (const id of ['a', 'b']) state.w.tables.athletes.find((x) => x.id === id)!.group_id = 'g1';
    expect(await share()).toMatchObject({ notified: 1, waits: undefined });
    expect([told(), kept()]).toEqual([[...to(RUNNER), ...to('b', 'c', 'c')], 0]);
  });
  it('who left the pack does not hear, and nobody does once the share is gone', async () => {
    await share(); await run(1); state.w.tables.athletes.find((x) => x.id === 'b')!.group_id = 'g1';
    await say((await items())[0], 'approve'); await run(2);
    expect(told()).toEqual(to('a', 'c'));
    as('coach'); await share(); await run(3); state.w.tables.workout_shares.length = 0;
    await say((await items())[0], 'approve'); await run(4);
    expect(told()).toEqual(to('a', 'c'));
  });
  it('could not be written down: lost, and said so', async () => {
    broken('app_settings', 'insert');
    expect(await share()).toMatchObject({ status: 201, notified: 0, lost: true }); expect(told()).toEqual([]);
  });
  it('the list tells the staff, and only them, that a message needs an approval', async () => {
    const read = async () => (await GET(new Request('http://x.test/api?box=outgoing'))).json();
    expect(await read()).toMatchObject({ messageApproval: 'needed' });
    as('a', { isStaff: false, role: 'athlete', roles: ['athlete'] }); expect(await read()).not.toHaveProperty('messageApproval');
  });
});
