// Item 142: the staff tag several people in a pack's chat. The line is in the chat at once; their pushes wait for the owner's yes, in one question with the rest.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, asked, beginGateWorld, broken, endGateWorld, flags, got, items, kept, post, run, say, state, told, words } from './helpers/gate-world';

const { POST } = await import('@/app/api/group-chat/messages/route');

const ON = ['native_pack_chat'];
const tag = (...ids: string[]) => ids.map((id) => `@[${id}](${id})`).join(' ');
const write = async (text: string) => {
  const r = await POST(post({ groupId: 'g1', text, id: `line-${state.lines.size}` })), j = await r.json();
  for (const work of state.after.splice(0)) await work();
  return { status: r.status, id: j.id as string, waits: j.messageWaits };
};
const mute = (id: string) => state.w.tables.group_chat_mutes.push({ group_id: 'g1', athlete_id: id, muted: true, muted_until: null, left_at: null });
const tagged = (...ids: string[]) => ids.map((id) => `${id} group_chat_mention`);

beforeEach(() => {
  beginGateWorld({ a: {}, b: {}, c: {}, coach: { name: 'נועם כהן', role: 'coach', group_id: null } }, {
    group_chat_mutes: ['group_id', 'athlete_id', 'muted', 'muted_until', 'left_at', 'created_at', 'updated_at'], pack_leaders: ['pack_id', 'athlete_id'],
  });
  mute('owner'); // the club's admin is in every pack's chat
  flags(...ON, 'send_approval_gate');
  as('coach');
});
afterEach(endGateWorld);

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags(...ON));
  it('whoever is tagged and whoever is not hears at once', async () => {
    expect(await write(`${tag('a', 'b')} ריצה קלה`)).toEqual({ status: 200, id: 'line-0', waits: undefined });
    expect([told(), got()]).toEqual([['a group_chat_mention', 'b group_chat_mention', 'c group_chat_message'], ['a', 'b', 'c']]);
    expect(words()[0].slice(1, 3)).toEqual(['אזכור מ־נועם כהן · קבוצה 1', '@a @b ריצה קלה']);
    await run(1); expect([await items(), kept()]).toEqual([[], 0]);
  });
});

describe('the switch on', () => {
  it('all are tagged: the line is there, one question without its words, and after the yes each hears as they would have', async () => {
    expect(await write(`${tag('a', 'b', 'c')} איך הברך?`)).toEqual({ status: 200, id: 'line-0', waits: true });
    expect([state.lines.has('line-0'), told()]).toEqual([true, []]);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more.length, i.audience.total, i.title]).toEqual([0, 3, '💬 תיוג בצ׳אט · קבוצה 1']);
    for (const no of ['נועם', 'הברך']) expect(asked() + JSON.stringify(i)).not.toContain(no);
    await say(i, 'approve'); await run(3); await run(4);
    expect([told(), got()]).toEqual([tagged('a', 'b', 'c'), ['a', 'b', 'c']]);
    expect(words()[0].slice(1, 3)).toEqual(['אזכור מ־נועם כהן · קבוצה 1', '@a @b @c איך הברך?']);
  });
  it('some are tagged: one question for them and for the rest', async () => {
    await write(`${tag('a', 'b')} ריצה קלה`); expect(told()).toEqual([]);
    await run(1); const all = await items();
    expect(all.map((i) => i.audience.total)).toEqual([3]);
    await say(all[0], 'approve'); await run(2);
    expect(told()).toEqual([...tagged('a', 'b'), 'c group_chat_message']);
  });
  it('one is tagged: at once, and the rest wait as before', async () => {
    expect((await write(`${tag('a')} ריצה קלה`)).waits).toBe(true); expect(told()).toEqual(tagged('a'));
    await run(1); expect((await items()).map((i) => i.audience.total)).toEqual([2]);
  });
  it('a member tags several: at once', async () => {
    as('a', { isStaff: false, role: 'athlete', roles: ['athlete'] });
    expect((await write(`${tag('b', 'c')} באים?`)).waits).toBeUndefined();
    expect([told(), kept()]).toEqual([['b group_chat_mention', 'c group_chat_mention', 'coach group_chat_message'], 0]);
  });
  it('stopped: nobody hears', async () => {
    await write(tag('a', 'b', 'c')); await run(1); await say((await items())[0], 'stop'); await run(2); await run(70); expect(told()).toEqual([]);
  });
  it('the line was deleted, or somebody muted the chat or left the pack: not sent to them', async () => {
    await write(tag('a', 'b', 'c')); await run(1);
    mute('a'); state.w.tables.athletes.find((x) => x.id === 'b')!.group_id = 'g2';
    await say((await items())[0], 'approve'); await run(2); expect(told()).toEqual(tagged('c'));
    state.w.tables.group_chat_mutes.pop();
    as('coach'); const { id } = await write(tag('c', 'a')); await run(3); state.lines.set(id, { type: 'deleted' });
    await say((await items())[0], 'approve'); await run(4); expect(told()).toEqual(tagged('c'));
  });
  it('whether the line is there was not read: not sent, and tried again', async () => {
    const { id } = await write(tag('a', 'b', 'c')); await run(1); await say((await items())[0], 'approve');
    state.lines.set(id, 'down'); await run(2); expect(told()).toEqual([]);
    state.lines.set(id, { type: 'regular' }); await run(6); expect(told()).toEqual(tagged('a', 'b', 'c'));
  });
  it('could not be written down: the line stays, and nobody is pushed', async () => {
    broken('app_settings', 'insert'); expect((await write(tag('a', 'b', 'c'))).status).toBe(200); expect([told(), state.lines.size]).toEqual([[], 1]);
  });
});
