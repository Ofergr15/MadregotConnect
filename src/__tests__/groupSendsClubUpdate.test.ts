// Item 142: a club update that tags several people. It is in the updates at once; their pushes wait for the owner's yes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, asked, beginGateWorld, endGateWorld, flags, got, items, kept, post, run, say, state, told, words } from './helpers/gate-world';

const { GET, POST } = await import('@/app/api/club-updates/route');
const { DELETE } = await import('@/app/api/club-updates/[id]/route');
const { sendUpdatePush } = await import('@/lib/club-updates/server');

const [a, b, c] = ['a', 'b', 'c'].map((x) => `${x.repeat(8)}-0000-4000-8000-000000000000`);
const tag = (...ids: string[]) => ids.map((id) => `@[${id[0]}](${id})`).join(' ');
/** The update, and its push once the time to undo is over. */
const publish = async (body: string, o: object = {}) => {
  const r = await POST(post({ body, ...o })), j = await r.json();
  expect(state.after.splice(0)).toHaveLength(j.push ? 1 : 0);
  await sendUpdatePush(state.w.client as never, j.update.id);
  return { status: r.status, id: j.update.id as string, push: j.push, waits: j.messageWaits };
};
const remove = async (id: string) => { as('coach', { role: 'admin', roles: ['admin'] }); return (await DELETE(new Request('http://x.test'), { params: Promise.resolve({ id }) })).json(); };
const row = (id: string) => state.w.tables.club_updates.find((r) => r.id === id)!;
const tagged = (...ids: string[]) => ids.map((id) => `${id} club_update_mention`);

beforeEach(() => {
  beginGateWorld({ [a]: {}, [b]: {}, [c]: {}, coach: { name: 'נועם כהן', role: 'admin', group_id: null } }, {
    club_updates: ['id', 'author_athlete_id', 'topic_id', 'body', 'image_url', 'breaking', 'pinned', 'notify_at', 'notified_at', 'edited_at', 'deleted_at', 'created_at'], club_update_reactions: ['update_id', 'athlete_id', 'emoji'],
  });
  as('coach', { role: 'admin', roles: ['admin'] });
});
afterEach(endGateWorld);

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags());
  it('whoever is tagged hears at once, and so does everybody of a breaking one', async () => {
    expect(await publish(`${tag(a, b)} כל הכבוד`)).toMatchObject({ status: 200, push: true, waits: undefined });
    expect([told(), got()]).toEqual([tagged(a, b), [a, b]]);
    expect(words()[0].slice(1, 3)).toEqual(['אזכור מ־נועם בעדכונים מהמועדון', '@a @b כל הכבוד']);
    state.w.tables.scheduled_notifications.length = 0;
    await publish(`${tag(a, b)} האימון זז`, { breaking: true });
    expect(told()).toEqual([...tagged(a, b), `${c} club_update`]);
    await run(1); expect([await items(), kept()]).toEqual([[], 0]);
    expect(await remove(state.w.tables.club_updates[0].id)).toEqual({ ok: true, pushStopped: false });
  });
});

describe('the switch on', () => {
  it('several are tagged: published, one question that names nobody, and after the yes each hears as they would have', async () => {
    const u = await publish(`${tag(a, b)} כל הכבוד על התוצאה`);
    expect(u).toMatchObject({ status: 200, push: true, waits: true });
    expect([row(u.id).deleted_at ?? null, told()]).toEqual([null, []]);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more.length, i.audience.total, i.title]).toEqual([0, 2, '🟠 אזכור בעדכונים מהמועדון']);
    for (const no of ['נועם', 'התוצאה']) expect(asked() + JSON.stringify(i)).not.toContain(no);
    await say(i, 'approve'); await run(3); await run(4);
    expect([told(), got()]).toEqual([tagged(a, b), [a, b]]);
    expect(words()[0].slice(1, 3)).toEqual(['אזכור מ־נועם בעדכונים מהמועדון', '@a @b כל הכבוד על התוצאה']);
  });
  it('breaking, and several are tagged: one question for all', async () => {
    await publish(`${tag(a, b)} האימון זז`, { breaking: true }); expect(told()).toEqual([]);
    await run(1); const all = await items(); expect(all.map((i) => i.audience.total)).toEqual([3]);
    await say(all[0], 'approve'); await run(2); expect(told()).toEqual([...tagged(a, b), `${c} club_update`]);
  });
  it('one is tagged: at once', async () => {
    expect(await publish(`${tag(a)} כל הכבוד`)).toMatchObject({ push: true, waits: undefined }); expect([told(), kept()]).toEqual([tagged(a), 0]);
  });
  it('stopped: nobody hears, and the update stays', async () => {
    const u = await publish(tag(a, b)); await run(1); await say((await items())[0], 'stop'); await run(2); await run(70);
    expect([told(), row(u.id).deleted_at ?? null]).toEqual([[], null]);
  });
  it('a tag that was taken out is not told of, and nothing is once the update was deleted', async () => {
    const u = await publish(tag(a, b)); await run(1); row(u.id).body = tag(b);
    await say((await items())[0], 'approve'); await run(2); expect(told()).toEqual(tagged(b));
    as('coach', { role: 'admin', roles: ['admin'] }); const d = await publish(`${tag(a, c)} עוד`); await run(3); expect(await remove(d.id)).toEqual({ ok: true, pushStopped: true });
    await say((await items())[0], 'approve'); await run(4); expect(told()).toEqual(tagged(b));
    expect(await remove(u.id)).toEqual({ ok: true, pushStopped: false }); // it went out
  });
  it('the stream tells whoever may write that a message needs an approval', async () => {
    expect(await (await GET(new Request('http://x.test/api/club-updates'))).json()).toMatchObject({ canWrite: true, messageApproval: 'needed' });
  });
});
