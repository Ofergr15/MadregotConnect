import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { remindedToday } from '@/lib/onboarding/in-progress-server';

const SCHEMA = {
  scheduled_notifications: ['id', 'audience_type', 'audience_id', 'kind', 'created_at'],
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
});
