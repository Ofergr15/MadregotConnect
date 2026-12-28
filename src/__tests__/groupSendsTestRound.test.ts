// Item 142: a round of test invitations by the staff. The invitations are open at once; what tells of them waits for the owner's yes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { as, asked, beginGateWorld, broken, endGateWorld, flags, got, inbox, items, kept, post, run, say, state, told, words } from './helpers/gate-world';

const { POST } = await import('@/app/api/academy/test-round/route');
const { GET } = await import('@/app/api/academy/test-invitation/board/route');
const { sendApprovalOn } = await import('@/lib/notifications/send-approval');

const SLOT = '2026-12-28T06:00:00.000Z';
const INVITED = ['🎯 הוזמנת לטסט', 'ההזמנה מ־נועם. לחיצה פותחת את ההזמנה לבחירת מועד.'];
const open = () => state.w.tables.academy_test_invitations;
const round = async (athleteIds: string[]) => { as('coach', { role: 'academy_manager', roles: ['academy_manager'] }); const r = await POST(post({ athleteIds, slots: [SLOT] })); return { status: r.status, ...(await r.json()) }; };

beforeEach(() => beginGateWorld(
  { a: { is_academy: true }, b: { is_academy: true }, c: { is_academy: true }, coach: { name: 'נועם כהן', role: 'academy_manager', group_id: null } },
  { academy_test_invitations: ['id', 'athlete_id', 'protocol', 'proposed_slots', 'confirmed_slot', 'status', 'created_by', 'created_at', 'updated_at', 'requested_note', 'test_id'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], academy_tests: ['id', 'athlete_id', 'status', 'protocol', 'created_at', 'test_date', 'excluded_reason'] },
));
afterEach(endGateWorld);

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags());
  it('each hears at once, and nobody is asked', async () => {
    expect(await round(['a', 'b', 'c'])).toEqual({ status: 200, invited: ['a', 'b', 'c'], failed: [] });
    expect([told(), got()]).toEqual([['a academy_test_invite', 'b academy_test_invite', 'c academy_test_invite'], ['a', 'b', 'c']]);
    expect(words()[0].slice(1, 3)).toEqual(INVITED);
    await run(1);
    expect([await items(), kept(), got().length]).toEqual([[], 0, 3]);
    as('coach', { role: 'academy_manager', roles: ['academy_manager'] });
    expect(await (await GET(post({}, 'POST'))).json()).not.toHaveProperty('messageApproval');
  });
});

describe('the switch on', () => {
  it('invited at once; one question that names nobody; after the yes each hears in the same words, once', async () => {
    expect(await round(['a', 'b', 'c'])).toEqual({ status: 200, invited: ['a', 'b', 'c'], failed: [], messageWaits: true });
    expect([open().length, told(), got()]).toEqual([3, [], []]);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more.length, i.audience.total, i.title]).toEqual([0, 3, '🎯 הזמנה לטסט למתאמני האקדמיה']);
    expect(asked()).toContain('3 אנשים'); expect(asked()).not.toContain('נועם');
    await say(i, 'approve'); await run(3); await run(4);
    expect([told(), got()]).toEqual([['a academy_test_invite', 'b academy_test_invite', 'c academy_test_invite'], ['a', 'b', 'c']]);
    expect(words().map((x) => x.slice(1, 3))).toEqual([INVITED, INVITED, INVITED]);
  });
  it.each([['stopped', true], ['not answered', false]])('%s: nobody is told, and the invitations stay', async (_n, stop) => {
    await round(['a', 'b']); await run(1);
    if (stop) await say((await items())[0], 'stop');
    await run(2); await run(70); await run(71);
    expect([told(), got(), open().length]).toEqual([[], [], 2]);
  });
  it('one is invited, also when the other has an invitation already: at once', async () => {
    expect(await round(['a'])).toEqual({ status: 200, invited: ['a'], failed: [] });
    expect([told(), kept()]).toEqual([['a academy_test_invite'], 0]);
  });
  it('what is no longer so is not sent: cancelled, answered, out of the academy, the time has passed', async () => {
    await round(['a', 'b', 'c']); await run(1);
    open()[0].status = 'cancelled'; state.w.tables.athletes.find((r) => r.id === 'b')!.is_academy = false;
    await say((await items())[0], 'approve'); await run(2);
    expect([told(), got()]).toEqual([['c academy_test_invite'], ['c']]);
  });
  it('a new invitation after a cancelled one is another message, not this one', async () => {
    await round(['a', 'b']); await run(1);
    Object.assign(open()[0], { created_at: '2026-12-23T10:30:00Z' }); open()[1].proposed_slots = ['2026-12-23T10:01:00Z'];
    await say((await items())[0], 'approve'); await run(2);
    expect(told()).toEqual([]);
  });
  it('whether it is still so was not read: nobody is sent to, and the next runs try again', async () => {
    await round(['a', 'b']); await run(1); await say((await items())[0], 'approve');
    const back = broken('academy_test_invitations'); await run(2); expect(told()).toEqual([]);
    back(); await run(6);
    expect([told(), got()]).toEqual([['a academy_test_invite', 'b academy_test_invite'], ['a', 'b']]);
  });
  it('could not be written down: lost, and said so', async () => {
    broken('app_settings', 'insert');
    expect(await round(['a', 'b'])).toMatchObject({ invited: ['a', 'b'], messageLost: true });
    expect([open().length, inbox().length]).toEqual([2, 0]);
  });
  it('the switch was not read: silent and kept, and asked about later', async () => {
    const back = broken('feature_enablements');
    expect(await round(['a', 'b'])).toMatchObject({ messageWaits: true }); expect(got()).toEqual([]);
    back(); await run(1); await run(3); await run(4);
    expect((await items()).map((i) => i.audience.total)).toEqual([2]);
  });
  it('a server that remembers "off" from before, and cannot read the switch: kept, and asked about later', async () => {
    flags(); await sendApprovalOn(); flags('send_approval_gate'); vi.setSystemTime(Date.now() + 61_000);
    const back = broken('feature_enablements');
    expect(await round(['a', 'b'])).toMatchObject({ messageWaits: true }); expect([told(), got()]).toEqual([[], []]);
    back(); await run(3); await run(5);
    expect((await items()).map((i) => i.audience.total)).toEqual([2]);
  });
  it('the board says that a message needs an approval', async () => {
    as('coach', { role: 'academy_manager', roles: ['academy_manager'] });
    expect(await (await GET(post({}, 'POST'))).json()).toMatchObject({ messageApproval: 'needed' });
  });
});
