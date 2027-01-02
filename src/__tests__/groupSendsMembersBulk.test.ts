// Item 142: a write to several trainees from the members list. It is saved and the coaches hear at once; what the trainees are told waits for the owner's yes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, asked, beginGateWorld, broken, endGateWorld, flags, got, inbox, items, kept, post, run, say, state, told, words } from './helpers/gate-world';

const { POST } = await import('@/app/api/academy/members/bulk/route');
const imports = await import('@/app/api/academy/import/route');

const manager = () => as('boss', { role: 'academy_manager', roles: ['academy_manager'] });
type Row = { athleteId: string; ok: boolean; error?: string; messageWaits?: boolean; messageLost?: boolean };
const bulk = async (athleteIds: string[], action: string, o: object = {}) => {
  manager();
  const r = await POST(post({ athleteIds, action, ...o })), j = await r.json();
  expect([r.status, j.error]).toEqual([200, undefined]);
  return (j.results as Row[]).map((x) => `${x.athleteId} ${x.ok ? 'ok' : x.error}${x.messageWaits ? ' waits' : ''}${x.messageLost ? ' lost' : ''}`);
};
const who = (id: string) => state.w.tables.athletes.find((a) => a.id === id)!;
const members = () => state.w.tables.athletes.filter((a) => a.is_academy).map((a) => a.id).sort();

beforeEach(() => {
  const coach = { role: 'academy_coach', group_id: null };
  beginGateWorld(
    { a: { is_academy: true }, b: { is_academy: true }, c: { is_academy: true, academy_coach_id: 'k1' }, x: {}, y: {}, k1: { ...coach, name: 'נועם כהן' }, k2: { ...coach, name: 'שקד לוי' }, boss: { name: 'רותם בר', role: 'academy_manager', group_id: null } },
    {
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
      academy_slots: ['athlete_id', 'active_to'], academy_bands: ['id', 'name', 'active', 'band_number', 'pace_profile'], academy_test_invitations: ['id', 'athlete_id', 'status'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'invited_at', 'accepted_at', 'archived_at', 'updated_at', 'created_at', 'intake', 'goal'],
    },
  );
  state.w.tables.academy_bands.push({ id: 'band1', name: '4:00', active: true, band_number: 1 }, { id: 'band2', name: '4:30', active: true, band_number: 2 });
});
afterEach(endGateWorld);

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags());
  it('a level, a coach, out and in: each trainee and each coach hears at once', async () => {
    expect(await bulk(['a', 'b'], 'band', { bandId: 'band1' })).toEqual(['a ok', 'b ok']);
    expect(told()).toEqual(['a academy_band_set', 'b academy_band_set']);
    state.w.tables.scheduled_notifications.length = 0;
    expect(await bulk(['a', 'b'], 'addCoach', { coachId: 'k2', notify: true })).toEqual(['a ok', 'b ok']);
    expect(told()).toEqual(['a academy_coach_assigned', 'b academy_coach_assigned', 'k2 academy_trainee_assigned']);
    state.w.tables.scheduled_notifications.length = 0;
    expect(await bulk(['a', 'c'], 'remove')).toEqual(['a ok', 'c ok']);
    expect(told()).toEqual(['a academy_removed', 'c academy_removed', 'k1 academy_trainee_removed', 'k2 academy_trainee_removed']);
    state.w.tables.scheduled_notifications.length = 0;
    expect(await bulk(['x', 'y'], 'add', { notify: true })).toEqual(['x ok', 'y ok']);
    expect(words().map((r) => r.slice(0, 3))).toEqual([['x', '🎓 נכנסת לאקדמיה', 'נוספת על ידי רותם. לחיצה פותחת את לשונית האקדמיה, עם יעדי הקצב שלך.'], ['y', '🎓 נכנסת לאקדמיה', 'נוספת על ידי רותם. לחיצה פותחת את לשונית האקדמיה, עם יעדי הקצב שלך.']]);
    await run(1);
    expect([await items(), kept()]).toEqual([[], 0]);
  });
});

describe('the switch on', () => {
  it('coaches: saved, the coach hears at once, and each trainee after the yes, in their own words', async () => {
    expect(await bulk(['a', 'b', 'c'], 'addCoach', { coachId: 'k2', notify: true })).toEqual(['a ok waits', 'b ok waits', 'c ok waits']);
    expect(told()).toEqual(['k2 academy_trainee_assigned']);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more.length, i.audience.total, i.title]).toEqual([0, 3, '🎓 שינוי מאמנים באקדמיה']);
    for (const name of ['נועם', 'שקד']) expect(asked() + JSON.stringify(i)).not.toContain(name);
    await say(i, 'approve'); await run(3); await run(4);
    expect(told()).toEqual(['a academy_coach_assigned', 'b academy_coach_assigned', 'c academy_coach_added', 'k2 academy_trainee_assigned']);
    expect(words()[2][1]).toBe('🎓 ליווי נוסף באקדמיה: שקד לוי');
  });
  it.each([
    ['band', ['a', 'b'], { bandId: 'band1' }, 'academy_band_set', '🎓 נקבעה רמה באקדמיה'],
    ['remove', ['a', 'b'], {}, 'academy_removed', '🎓 סיום באקדמיה'],
    ['add', ['x', 'y'], { notify: true }, 'academy_joined', '🎓 הצטרפות לאקדמיה'],
    ['restore', ['x', 'y'], { notify: true }, 'academy_joined', '🎓 חזרה לאקדמיה'],
  ])('%s: one question, and told after the yes', async (action, ids, o, kind, title) => {
    expect(await bulk(ids, action, o)).toEqual(ids.map((id) => `${id} ok waits`));
    expect(inbox()).toEqual([]);
    await run(1);
    const all = await items();
    expect(all.map((i) => [i.title, i.audience.total])).toEqual([[title, 2]]);
    expect(asked()).not.toContain('רותם');
    await say(all[0], 'approve'); await run(2);
    expect([told(), got()]).toEqual([ids.map((id) => `${id} ${kind}`), ids]);
  });
  it('stopped: nobody is told, and what was done stays', async () => {
    await bulk(['a', 'b'], 'remove'); await run(1); await say((await items())[0], 'stop'); await run(2); await run(70);
    expect([told(), members()]).toEqual([[], ['c']]);
  });
  it('one trainee, and one of two who changed: at once', async () => {
    who('b').academy_band_id = 'band1';
    expect(await bulk(['a', 'b'], 'band', { bandId: 'band1' })).toEqual(['a ok', 'b ok']);
    expect(await bulk(['c'], 'remove')).toEqual(['c ok']);
    expect([told(), kept()]).toEqual([['a academy_band_set', 'c academy_removed', 'k1 academy_trainee_removed'], 0]);
  });
  it('the last one of a press that is several requests waits with the others', async () => {
    await bulk(['a', 'b'], 'band', { bandId: 'band1', partOfMany: true }); expect(await bulk(['c'], 'band', { bandId: 'band1', partOfMany: true })).toEqual(['c ok waits']);
    await run(1); expect((await items()).map((i) => i.audience.total)).toEqual([3]);
  });
  it('taken out again before the yes: no "you joined"; back in: no "it ended"; another level and other coaches: not the old ones', async () => {
    await bulk(['x', 'y'], 'add', { notify: true }); await run(1); await bulk(['x'], 'remove');
    await say((await items())[0], 'approve'); await run(2);
    expect(told()).toEqual(['x academy_removed', 'y academy_joined']);
    state.w.tables.scheduled_notifications.length = 0;
    await bulk(['a', 'b'], 'remove'); await run(3); await bulk(['a'], 'restore');
    await say((await items())[0], 'approve'); await run(4);
    expect(told()).toEqual(['b academy_removed']);
    state.w.tables.scheduled_notifications.length = 0;
    await bulk(['a', 'c'], 'band', { bandId: 'band1' }); await run(5); who('c').academy_band_id = 'band2';
    await say((await items())[0], 'approve'); await run(6);
    expect(told()).toEqual(['a academy_band_set']);
    state.w.tables.scheduled_notifications.length = 0;
    await bulk(['a', 'y'], 'addCoach', { coachId: 'k1', notify: true }); await run(7); await bulk(['y'], 'addCoach', { coachId: 'k2' });
    await say((await items())[0], 'approve'); await run(8);
    expect(told()).toEqual(['a academy_coach_assigned', 'k1 academy_trainee_assigned']);
  });
  it('added with coaches, and one is taken off before the yes: they still hear that they joined, with no coach named', async () => {
    expect(await bulk(['x', 'y'], 'add', { coachIds: ['k1', 'k2'], notify: true })).toEqual(['x ok waits', 'y ok waits']); await run(1);
    await bulk(['x'], 'removeCoach', { coachId: 'k1' }); state.w.tables.scheduled_notifications.length = 0;
    await say((await items())[0], 'approve'); await run(2);
    expect(told()).toEqual(['x academy_joined', 'y academy_joined']);
    for (const w of words()) { expect(w[1]).toBe('🎓 נכנסת לאקדמיה'); expect(w.join()).not.toMatch(/נועם|שקד/); }
  });
  it('one added with coaches: at once, with their names, as today', async () => {
    expect(await bulk(['x'], 'add', { coachIds: ['k1', 'k2'], notify: true })).toEqual(['x ok']);
    expect(words().find((w) => w[0] === 'x')![1]).toMatch(/נועם.*שקד/);
  });
  it('could not be written down: lost, said so on the row, and the coach still heard', async () => {
    broken('app_settings', 'insert');
    expect(await bulk(['a', 'b'], 'addCoach', { coachId: 'k2', notify: true })).toEqual(['a ok lost', 'b ok lost']);
    expect(told()).toEqual(['k2 academy_trainee_assigned']);
  });
  it('club members taken in from the file, one by one: one press, one question; a single one hears at once', async () => {
    const card = (id: string, athlete_id: string | null) => state.w.tables.academy_candidates.push({ id, name: id, email: null, phone: null, source: 'form', athlete_id, invited_at: null, accepted_at: null, created_at: '2026-12-01T00:00:00Z', intake: { _import: { coachIds: [] } } });
    card('c1', 'x'); card('c2', 'y');
    const invite = async (cardIds: string[]) => { manager(); return (await (await imports.POST(post({ action: 'invite', cardIds }))).json()).results; };
    expect(await invite(['c1', 'c2'])).toEqual([{ cardId: 'c1', ok: true, moved: true, messageWaits: true }, { cardId: 'c2', ok: true, moved: true, messageWaits: true }]);
    expect(inbox()).toEqual([]);
    await run(1); await run(2);
    expect((await items()).map((i) => i.audience.total)).toEqual([2]);
    state.w.runner('z', { garmin_auth: null }); card('c3', 'z'); card('c4', null);
    expect((await invite(['c3', 'c4']))[0]).toEqual({ cardId: 'c3', ok: true, moved: true });
    expect(told()).toEqual(['z academy_joined']);
  });
});
