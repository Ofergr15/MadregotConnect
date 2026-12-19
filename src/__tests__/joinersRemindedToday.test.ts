import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { remindedToday } from '@/lib/onboarding/in-progress-server';

const SCHEMA = {
  scheduled_notifications: ['id', 'audience_type', 'audience_id', 'kind', 'created_at'],
  email_log: ['id', 'athlete_id', 'signup_request_id', 'template', 'created_at'],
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
