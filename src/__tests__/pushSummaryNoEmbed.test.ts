import { describe, expect, it } from 'vitest';
import { pushSummary } from '@/lib/plan-builder/server';

function db(rows: any[], athletes: any[] | 'throw') {
  return {
    from: (t: string) => {
      const q: any = { select: (cols: string) => { if (t === 'plan_push_status' && /athletes!/.test(cols)) q.bad = true; return q; }, eq: () => q, in: () => q };
      q.then = (ok: any, no: any) => (t === 'athletes' && athletes === 'throw' ? Promise.reject(new Error('x')) : Promise.resolve(
        q.bad ? { data: null, error: { code: 'PGRST200', message: 'Could not find a relationship in the schema cache' } } : { data: t === 'athletes' ? athletes : rows, error: null })).then(ok, no);
      return q;
    },
  } as any;
}
const rows = [{ athlete_id: 'a', state: 'sent', error_code: null, error: null, attempts: 1, retry_at: null, updated_at: 'x' }];

describe('pushSummary', () => {
  it('does not embed athletes (no foreign key) and still names them', async () => {
    const s = await pushSummary(db(rows, [{ id: 'a', name: 'אבי', is_academy: true }]), 'v1');
    expect(s.sent).toBe(1);
    expect(s.athletes[0]).toMatchObject({ name: 'אבי', academy: true });
  });
  it('a failed name read leaves names blank, not a 503', async () => {
    const s = await pushSummary(db(rows, 'throw'), 'v1');
    expect(s.athletes[0]).toMatchObject({ name: '', academy: false });
  });
});
