import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';
import { painDetail, type PainRow } from '@/lib/feedback/pain-server';

/** R119-04: a pain report whose replies or check-ins were not read must not look like nobody answered. */

const REPORT = { id: 'p1', athlete_id: 'r1', area: 'knee', severity: 6, status: 'open', created_at: '2026-12-22T06:00:00Z' } as unknown as PainRow;
let db = createMemoryDb({ schema: {} });
const detail = (...fails: string[]) => painDetail(failingReads(db.client as never, (table) => fails.includes(table)) as never, REPORT, 'r1');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    pain_checkins: ['id', 'report_id', 'trend', 'severity', 'created_at'],
    pain_report_messages: ['id', 'report_id', 'sender_id', 'from_staff', 'body', 'created_at'],
    athletes: ['id', 'name'],
  } });
  db.tables.pain_checkins.push({ id: 'c1', report_id: 'p1', trend: 'better', severity: 3, created_at: '2026-12-23T06:00:00Z' });
  db.tables.pain_report_messages.push({ id: 'm1', report_id: 'p1', sender_id: 'coach', from_staff: true, body: 'rest', created_at: '2026-12-22T08:00:00Z' });
  db.tables.athletes.push({ id: 'coach', name: 'C' });
});

describe('the thread of a pain report', () => {
  it('all read: both parts, and no mark', async () => {
    const d = await detail();
    expect(d).toMatchObject({ checkins: [{ id: 'c1' }], messages: [{ id: 'm1', senderName: 'C' }] });
    expect(d).not.toHaveProperty('missing');
  });

  it('the replies were not read: said, and the report and the check-ins still open', async () => {
    expect(await detail('pain_report_messages')).toMatchObject({ id: 'p1', severity: 6, checkins: [{ id: 'c1' }], messages: [], missing: ['messages'] });
  });

  it('the check-ins were not read: said, and the replies stand', async () => {
    expect(await detail('pain_checkins')).toMatchObject({ checkins: [], messages: [{ id: 'm1' }], missing: ['checkins'] });
  });

  it('nobody answered yet: empty, and no mark', async () => {
    db.tables.pain_checkins.length = 0;
    db.tables.pain_report_messages.length = 0;
    const d = await detail();
    expect(d).toMatchObject({ checkins: [], messages: [] });
    expect(d).not.toHaveProperty('missing');
  });
});
