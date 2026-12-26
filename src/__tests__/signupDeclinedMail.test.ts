// The mail after a "no" (question 94): once, after the ten minutes in which staff can take it back,
// and only while its switch is on. Real code on an in-memory DB; synthetic people, no mail leaves.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES } from '@/lib/features/flags';
import { UNDO_WINDOW_MS } from '@/lib/signup-decisions';

const NOW = new Date('2026-12-25T12:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
let broken = '';
const SCHEMA = {
  signup_requests: ['id', 'email', 'notify_email', 'full_name', 'status', 'rejected_at', 'rejected_by', 'decision_reason', 'decision_note', 'athlete_id', 'created_at'],
  athletes: ['id', 'email', 'approved', 'status'],
  onboarding_events: ['id', 'step', 'signup_request_id', 'app_version', 'meta', 'created_at'],
  join_request_audit: ['id', 'request_id', 'action', 'reason', 'created_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_at'],
};
const make = () => createMemoryDb({
  schema: SCHEMA,
  fail: (q) => (`${q.table}:${q.op}` === broken ? { code: 'XX000', message: 'down' } : null),
});
let db = make();
const sent = vi.hoisted(() => [] as Array<{ template: string; to: string; replyTo?: string; idempotencyKey?: string; html: string; subject: string }>);
let mail: { ok: boolean; status?: string } = { ok: true };
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: (typeof sent)[number]) => { sent.push(m); return mail; } }));

const { runDeclinedMails } = await import('@/lib/onboarding/declined-mail');
const run = () => runDeclinedMails(db.client, NOW);
const add = (row: object = {}) => db.tables.signup_requests.push({ id: `r${db.tables.signup_requests.length}`, email: 'dana@example.test', notify_email: null, full_name: 'Dana Levi', status: 'rejected', rejected_at: ago(12), rejected_by: 'coach@example.test', decision_reason: null, decision_note: null, athlete_id: null, ...row });
const flag = (enabled: boolean, set_at: string | null = ago(60 * 24 * 7)) => { db.tables.feature_enablements = [{ feature: 'signup_rejection_mail', scope_type: 'club', scope_id: '*', enabled, set_at }]; };

beforeEach(() => { db = make(); broken = ''; mail = { ok: true }; sent.length = 0; flag(true); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('the mail after a "no"', () => {
  it('is off by default, and then nothing is read or sent', async () => {
    expect(FEATURES.signup_rejection_mail.defaultEnabled).toBe(false);
    db.tables.feature_enablements = []; add();
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
    expect(db.log.map((q) => q.table)).toEqual(['feature_enablements']);
  });

  it('goes out once, with the words that were approved and a reply to the club', async () => {
    add();
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ template: 'registration_declined', to: 'dana@example.test', replyTo: expect.stringContaining('@') });
    for (const w of ['תודה שרציתם לרוץ איתנו.', 'הפעם לא נוכל לצרף אתכם.', 'לכל שאלה אפשר להשיב למייל הזה.']) expect(sent[0].html).toContain(w);
  });

  it('waits until staff can no longer take the "no" back, and never goes after an undo', async () => {
    add({ rejected_at: ago(UNDO_WINDOW_MS / 60_000 - 1) });
    add({ email: 'roy@example.test', rejected_at: ago(UNDO_WINDOW_MS / 60_000 + 0.5) }); // an undo in the last second may still be on its way
    add({ status: 'pending', rejected_at: null });
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('an old "no" gets nothing when the switch is turned on', async () => {
    add({ rejected_at: ago(60 * 24) });
    expect(await run()).toBe(0);
  });

  it('a "no" from before the switch went on gets nothing, one from after it does', async () => {
    flag(true, ago(30));
    add({ rejected_at: ago(31) }); add({ email: 'roy@example.test', rejected_at: ago(29) });
    expect(await run()).toBe(1);
    expect(sent.map((m) => m.to)).toEqual(['roy@example.test']);
  });

  it('when it went on, or why they were declined, cannot be read: nothing', async () => {
    add(); broken = 'feature_enablements:select';
    expect(await run()).toBe(0);
    db = createMemoryDb({ schema: { ...SCHEMA, signup_requests: SCHEMA.signup_requests.filter((c) => c !== 'decision_reason') } });
    broken = ''; flag(true); add();
    delete db.tables.signup_requests[0].decision_reason;
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('one key for a request, so the mail service sends it once even when its answer was lost', async () => {
    add(); mail = { ok: false, status: 'failed' }; await run();
    mail = { ok: true }; await run();
    expect(sent.map((m) => m.idempotencyKey)).toEqual(['registration-declined-r0', 'registration-declined-r0']);
  });

  it.each([
    ['a duplicate', { decision_reason: 'duplicate' }], ['spam', { decision_reason: 'spam' }],
    ['a duplicate in the words of the staff', { decision_reason: 'other', decision_note: 'בקשה כפולה' }], ['spam in their words', { decision_reason: 'other', decision_note: 'Looks like SPAM' }],
    ['a deleted account', { rejected_by: 'account-deleted' }], ['a blanked address', { email: 'deleted+r0@invalid' }],
    ['a Strava address nobody reads', { email: 'strava_55@strava.madregot.local' }],
  ])('not for %s', async (_n, row) => {
    add(row);
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('a Strava sign-in is told on the address they left', async () => {
    add({ email: 'strava_55@strava.madregot.local', notify_email: 'dana@example.test' });
    await run();
    expect(sent[0].to).toBe('dana@example.test');
  });

  it('not when they wait again, or were let in, since', async () => {
    add(); add({ status: 'pending', rejected_at: null });
    expect(await run()).toBe(0);
    db.tables.signup_requests.pop();
    db.tables.athletes.push({ id: 'a', email: 'dana@example.test', approved: true });
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
  });

  describe('the words of staff', () => {
    const said = (reason: string, created_at = ago(12)) => db.tables.join_request_audit.push({ id: `a${db.tables.join_request_audit.length}`, request_id: 'r0', action: 'reject', reason, created_at });

    it.each(['בקשה כפולה', 'כפילות', 'ספאם', 'spam', 'This is a duplicate'])('without a code, "%s" sends nothing', async (words) => {
      add(); said(words);
      expect(await run()).toBe(0);
    });
    it.each(['כבר חבר במועדון אחר', 'already in another club', 'not spam, just far away', 'לא ספאם, גר רחוק', 'not a duplicate', 'too far'])('without a code, "%s" is an ordinary "no"', async (words) => {
      add(); said(words);
      expect(await run()).toBe(1);
    });
    it('a chosen code wins over the words', async () => {
      add({ decision_reason: 'not_in_club', decision_note: 'spam?' }); said('spam?');
      expect(await run()).toBe(1);
    });
    it('the last decision counts, not one that was taken back', async () => {
      add(); said('spam', ago(60)); // then declined again on the web, which writes no words
      expect(await run()).toBe(1);
      add({ email: 'roy@example.test' }); db.tables.join_request_audit.push({ id: 'x', request_id: 'r1', action: 'reject', reason: 'spam', created_at: ago(12) });
      expect(await run()).toBe(0);
    });
    it('words that cannot be read: nothing goes; before the table exists (350) it is an ordinary "no"', async () => {
      add(); broken = 'join_request_audit:select';
      expect(await run()).toBe(0);
      const { join_request_audit: _none, ...older } = SCHEMA;
      db = createMemoryDb({ schema: older }); broken = ''; flag(true); add();
      expect(await run()).toBe(1);
    });
  });

  it.each([['a code', { decision_reason: 'spam' }], ['words', { decision_reason: 'other', decision_note: 'spam' }]])('sixty spam requests declined at once, by %s, do not hold up a real "no"', async (_n, why) => {
    for (let i = 0; i < 60; i++) add({ email: `s${i}@example.test`, rejected_at: ago(40), ...why });
    add();
    expect(await run()).toBe(1);
    expect(sent.map((m) => m.to)).toEqual(['dana@example.test']);
  });
  it('a mail service that is down gets fifty tries a run, not one for everybody', async () => {
    for (let i = 0; i < 60; i++) add({ email: `s${i}@example.test`, rejected_at: ago(40) });
    mail = { ok: false, status: 'failed' };
    expect(await run()).toBe(0);
    expect(sent).toHaveLength(50);
    expect(db.tables.onboarding_events).toEqual([]);
  });
  it('nor do sixty that were told already', async () => {
    for (let i = 0; i < 60; i++) {
      add({ email: `s${i}@example.test`, rejected_at: ago(40) });
      db.tables.onboarding_events.push({ id: `e${i}`, step: 'declined_mailed', signup_request_id: `r${i}`, created_at: ago(20) });
    }
    add();
    expect(await run()).toBe(1);
  });

  describe('a Strava sign-in with an address they left', () => {
    const strava = () => add({ email: 'strava_55@strava.madregot.local', notify_email: 'dana@example.test', athlete_id: 'shell' });
    beforeEach(() => { strava(); db.tables.athletes.push({ id: 'shell', email: 'strava_55@strava.madregot.local', approved: false, status: 'active' }); });

    it('is told', async () => { expect(await run()).toBe(1); });
    it.each([
      ['they wait again with that address', () => add({ email: 'Dana@example.test', status: 'pending', rejected_at: null })],
      ['another Strava sign-in left it and waits', () => add({ email: 'strava_56@strava.madregot.local', notify_email: 'dana@example.test', status: 'pending', rejected_at: null })],
      ['they are a member with it', () => db.tables.athletes.push({ id: 'm', email: 'dana@example.test', approved: true, status: 'active' })],
      ['an account with it waits', () => db.tables.athletes.push({ id: 'm', email: 'dana@example.test', approved: false, status: 'active' })],
      ['the made-up address was let in', () => { db.tables.athletes[0].approved = true; }],
    ])('is not when %s', async (_n, since) => {
      since();
      expect(await run()).toBe(0);
      expect(sent).toEqual([]);
    });
    it('an account that was removed does not count', async () => {
      db.tables.athletes.push({ id: 'm', email: 'dana@example.test', approved: false, status: 'removed' });
      expect(await run()).toBe(1);
    });
  });

  it("the declined request's own waiting account does not hold the mail back, another one does", async () => {
    add({ athlete_id: 'own' });
    db.tables.athletes.push({ id: 'own', email: 'dana@example.test', approved: false, status: 'active' });
    expect(await run()).toBe(1);
    add({ athlete_id: 'gone' });
    expect(await run()).toBe(0);
  });

  it('the member check is by the same address whatever its case, never by a pattern', async () => {
    add(); add({ email: 'da*@example.test' });
    db.tables.athletes.push({ id: 'a', email: 'Dana@Example.test', approved: true });
    expect(await run()).toBe(0);
    db.tables.athletes[0].email = 'xdana@example.test';
    expect(await run()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('two runs at once send one mail', async () => {
    add();
    await Promise.all([run(), run()]);
    expect(sent).toHaveLength(1);
  });

  it('not written down = not sent; refused by the mail service = tried again', async () => {
    add(); broken = 'onboarding_events:insert';
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
    broken = ''; mail = { ok: false, status: 'failed' };
    expect(await run()).toBe(0);
    mail = { ok: true };
    expect(await run()).toBe(1);
  });

  it('the note about it holds no address and no name', async () => {
    add(); await run();
    expect(JSON.stringify(db.tables.onboarding_events)).not.toMatch(/example\.test|Dana/);
  });
});
