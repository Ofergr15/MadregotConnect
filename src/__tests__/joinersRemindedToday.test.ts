import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { remindedMembers, remindedToday } from '@/lib/onboarding/in-progress-server';

const SCHEMA = {
  scheduled_notifications: ['id', 'audience_type', 'audience_id', 'kind', 'sent_count', 'created_at'],
  push_deliveries: ['id', 'nid', 'athlete_id', 'kind', 'accepted', 'error', 'shown_at', 'sent_at'],
  athletes: ['id', 'email'],
  signup_requests: ['id', 'athlete_id'],
  email_log: ['id', 'athlete_id', 'signup_request_id', 'template', 'status', 'error_code', 'created_at'],
};
// Midday in Israel, so "today" starts well before it and after the previous midnight.
const NOW = new Date('2026-12-17T10:00:00Z');
const TODAY = '2026-12-17T08:00:00Z';
const YESTERDAY = '2026-12-15T08:00:00Z';

describe('remindedToday', () => {
  it('collects entry-nudge pushes and mails by athlete, and approval mails by request', async () => {
    const db = createMemoryDb({ schema: SCHEMA });
    db.tables.scheduled_notifications.push(
      { id: 1, audience_type: 'athlete', audience_id: 'a1', kind: 'entry_nudge', created_at: TODAY },
      { id: 2, audience_type: 'athlete', audience_id: 'a2', kind: 'something_else', created_at: TODAY },
      { id: 3, audience_type: 'athlete', audience_id: 'a3', kind: 'entry_nudge', created_at: YESTERDAY },
      { id: 4, audience_type: 'group', audience_id: 'g1', kind: 'entry_nudge', created_at: TODAY },
    );
    db.tables.email_log.push(
      { id: 1, athlete_id: 'a4', signup_request_id: null, template: 'entry_nudge', created_at: TODAY },
      { id: 2, athlete_id: null, signup_request_id: 'r1', template: 'registration_approved', created_at: TODAY },
      { id: 3, athlete_id: 'a5', signup_request_id: 'r2', template: 'registration_approved', created_at: TODAY },
      { id: 4, athlete_id: 'a6', signup_request_id: null, template: 'entry_nudge', created_at: YESTERDAY },
      { id: 5, athlete_id: 'a7', signup_request_id: null, template: 'newsletter', created_at: TODAY },
    );
    const r = await remindedToday(db.client, NOW);
    expect([...r.athletes].sort()).toEqual(['a1', 'a4']);
    expect([...r.requests].sort()).toEqual(['r1', 'r2']);
  });

  it('a mail that certainly did not go is not a reminder; one that may have gone is', async () => {
    const db = createMemoryDb({ schema: SCHEMA });
    const DOWN = ['validation_error', 'invalid_from_address', 'missing_api_key', 'invalid_api_key', 'restricted_api_key', 'daily_quota_exceeded', 'monthly_quota_exceeded', 'rate_limit_exceeded'];
    type Row = [status: string | null, code: string | null];
    const COUNTS: Row[] = [
      ['refused', 'outbound_timeout'], ['refused', 'application_error'], ['refused', 'internal_server_error'], ['refused', 'resend_error'], ['refused', null],
      ['failed', 'exception'], ['failed', 'validation_error'], ['sent', null], ['bounced', null], [null, null],
    ];
    const rows: Row[] = [...COUNTS, ['skipped', 'email-not-configured'], ['skipped', null], ...DOWN.map((c): Row => ['refused', c])];
    db.tables.email_log.push(...rows.flatMap(([status, error_code], i) => [
      { id: i * 2, athlete_id: `a-${status}-${error_code}`, signup_request_id: null, template: 'entry_nudge', status, error_code, created_at: TODAY },
      { id: i * 2 + 1, athlete_id: null, signup_request_id: `r-${status}-${error_code}`, template: 'registration_approved', status, error_code, created_at: TODAY },
    ]));
    const seen = await remindedToday(db.client, NOW);
    expect([...seen.athletes].sort()).toEqual(COUNTS.map(([s, c]) => `a-${s}-${c}`).sort());
    expect([...seen.requests].sort()).toEqual(COUNTS.map(([s, c]) => `r-${s}-${c}`).sort());
    // Refused first, then sent the same day: reminded.
    db.tables.email_log.push({ id: 99, athlete_id: null, signup_request_id: 'r-refused-validation_error', template: 'registration_approved', status: 'sent', error_code: null, created_at: TODAY });
    expect((await remindedToday(db.client, NOW)).requests.has('r-refused-validation_error')).toBe(true);
  });

  it('is empty when nothing was sent today', async () => {
    const db = createMemoryDb({ schema: SCHEMA });
    const r = await remindedToday(db.client, NOW);
    expect(r.athletes.size).toBe(0);
    expect(r.requests.size).toBe(0);
  });

  it('throws when a log cannot be read, so nobody is told "no one was reminded" and gets two a day', async () => {
    const db = createMemoryDb({ schema: { scheduled_notifications: SCHEMA.scheduled_notifications } });
    await expect(remindedToday(db.client, NOW)).rejects.toThrow('reminder log read failed');
  });

  describe('an entry reminder that reached no device', () => {
    type Dev = { error: string | null; accepted?: boolean; shown_at?: string; nid?: string; sent_at?: string };
    type Mail = [status: string, code: string | null];
    type Case = { sends?: Array<number | null>; devices?: Dev[]; mails?: Mail[]; email?: string | null };
    const seen = async (c: Case, opts: { noDeviceLog?: boolean; noPeople?: boolean } = {}) => {
      const schema: Record<string, string[]> = { ...SCHEMA };
      if (opts.noDeviceLog) delete schema.push_deliveries;
      if (opts.noPeople) delete schema.athletes;
      const db = createMemoryDb({ schema });
      (c.sends ?? [0]).forEach((sent_count, i) => db.tables.scheduled_notifications.push({ id: i, audience_type: 'athlete', audience_id: 'a1', kind: 'entry_nudge', sent_count, created_at: TODAY }));
      if (!opts.noDeviceLog) (c.devices ?? []).forEach((d, i) => db.tables.push_deliveries.push({ id: i, nid: 'n1', athlete_id: 'a1', kind: 'entry_nudge', accepted: false, shown_at: null, sent_at: TODAY, ...d }));
      if (!opts.noPeople) db.tables.athletes.push({ id: 'a1', email: c.email === undefined ? 'a1@example.com' : c.email });
      (c.mails ?? []).forEach(([status, error_code], i) => db.tables.email_log.push({ id: i, athlete_id: 'a1', signup_request_id: null, template: 'entry_nudge', status, error_code, created_at: TODAY }));
      return (await remindedToday(db.client, NOW)).athletes.has('a1');
    };
    const NO_DEVICE: Dev = { error: 'no-device' };
    const NOT_SENT: Mail = ['skipped', 'email-not-configured'];

    it.each<[string, Case]>([
      ['no device, and the mail was not sent', { devices: [NO_DEVICE], mails: [NOT_SENT] }],
      ['no device and no address', { devices: [NO_DEVICE], email: null }],
      ['no device and a sign-in address that is no mailbox', { devices: [NO_DEVICE], email: 'strava_1@strava.madregot.local' }],
      ['every device refused it', { devices: [{ error: '410' }, { error: 'apns:410 Unregistered' }, { error: '503' }], email: null }],
      ['the maintenance wall', { devices: [{ error: 'maintenance' }], email: null }],
      ['twice, each with its own proof', { sends: [0, 0], devices: [NO_DEVICE, { error: '410', nid: 'n2' }], mails: [NOT_SENT, ['refused', 'validation_error']] }],
    ])('does not count: %s', async (_n, c) => { expect(await seen(c)).toBe(false); });

    it.each<[string, Case]>([
      ['a device took it', { sends: [1], devices: [{ error: null, accepted: true }], email: null }],
      ['the number is not known', { sends: [null], devices: [NO_DEVICE], email: null }],
      ['reached once, and not the other time', { sends: [0, 1], devices: [NO_DEVICE], email: null }],
      ['no device rows', { email: null }],
      ['device rows of another day only', { devices: [{ ...NO_DEVICE, sent_at: YESTERDAY }], email: null }],
      ['rows for one of two reminders', { sends: [0, 0], devices: [NO_DEVICE, NO_DEVICE], email: null }],
      ['one device refused, one took it', { devices: [{ error: '410' }, { error: null, accepted: true }], email: null }],
      ['the phone showed it', { devices: [{ error: '410', shown_at: TODAY }], email: null }],
      ['kept for after the quiet hours', { devices: [{ error: 'quiet' }], email: null }],
      ...['apns:0 timeout', 'apns:500 InternalServerError', '502', 'socket hang up', 'dry-run:410', '4100 bytes', null]
        .map((error): [string, Case] => [`no clear answer: ${error}`, { devices: [{ error }], email: null }]),
      ['the mail went', { devices: [NO_DEVICE], mails: [['sent', null]] }],
      ['the mail may have gone', { devices: [NO_DEVICE], mails: [['refused', 'outbound_timeout']] }],
      ['there is an address and no mail row', { devices: [NO_DEVICE] }],
      ['one mail row for two reminders', { sends: [0, 0], devices: [NO_DEVICE, { ...NO_DEVICE, nid: 'n2' }], mails: [NOT_SENT] }],
    ])('counts: %s', async (_n, c) => { expect(await seen(c)).toBe(true); });

    it('counts when the device log or the address cannot be read', async () => {
      expect(await seen({ devices: [NO_DEVICE], email: null }, { noDeviceLog: true })).toBe(true);
      expect(await seen({ devices: [NO_DEVICE], mails: [NOT_SENT] }, { noPeople: true })).toBe(true);
    });
  });
});

describe('remindedMembers', () => {
  const push = (id: string, sent_count: number) => ({ id, audience_type: 'athlete', audience_id: id, kind: 'entry_nudge', sent_count, created_at: TODAY });
  const mail = (over: Record<string, unknown>) => ({ athlete_id: null, signup_request_id: null, template: 'entry_nudge', status: 'sent', error_code: null, created_at: TODAY, ...over });
  const setup = (without?: string) => {
    const db = createMemoryDb({ schema: Object.fromEntries(Object.entries(SCHEMA).filter(([k]) => k !== without)) });
    db.tables.scheduled_notifications.push(push('pushed', 1), push('mailed', 0), push('both', 1), push('someone', 1));
    db.tables.email_log.push(mail({ id: 1, athlete_id: 'mailed' }), mail({ id: 2, athlete_id: 'both' }), mail({ id: 3, signup_request_id: 'r1', template: 'registration_approved' }));
    if (without !== 'signup_requests') db.tables.signup_requests.push({ id: 'r1', athlete_id: 'linked' }, { id: 'r2', athlete_id: 'free' });
    return db.client;
  };
  const IDS = ['pushed', 'mailed', 'both', 'linked', 'free'];

  it('says who, and how it went: a push, a mail, or the join link', async () => {
    expect(Object.fromEntries(await remindedMembers(setup(), IDS, NOW))).toEqual({ pushed: 'push', mailed: 'mail', both: 'push', linked: 'mail' });
  });

  it('throws when the registrations cannot be read', async () => {
    await expect(remindedMembers(setup('signup_requests'), IDS, NOW)).rejects.toBeTruthy();
  });
});
