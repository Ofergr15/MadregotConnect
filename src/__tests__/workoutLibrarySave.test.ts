import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 25.12 row 44, "שמירה לספר": POST /api/workouts/library against a fake `workout_library`. */

type Row = Record<string, unknown>;
let rows: Row[] = [];
let readError: unknown = null;
let insertError: unknown = null;
let on: string[] = [];
let denied: Response | null = null;

function table() {
  const eq: Array<[string, unknown]> = [];
  let added: Row | null = null;
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { eq.push([c, v]); return b; };
  b.order = () => b;
  b.limit = async () => (readError ? { data: null, error: readError } : { data: rows.filter((r) => eq.every(([c, v]) => r[c] === v)), error: null });
  b.insert = (r: Row) => { if (!insertError) { added = { id: `n${rows.length}`, ...r }; rows.push(added); } return b; };
  b.single = async () => (insertError ? { data: null, error: insertError } : { data: added, error: null });
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: table }) }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async (keys: string[]) => ({
    rows: on.filter((k) => keys.includes(k)).map((feature) => ({ feature, scope_type: 'athlete', scope_id: 'staff-1', enabled: true })), failed: false,
  }),
  athleteFacts: async (id: string) => ({ id, groupId: null, role: 'coach', isAcademy: false }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied, caller: { athleteId: 'staff-1' } }) }));

const { POST } = await import('@/app/api/workouts/library/route');

const tempo = {
  dayOfWeek: 4, name: ' טמפו 6 ', description: 'לשמור על קצב אחיד', important: true, clipboardText: 'x', source: { text: 'y' },
  steps: [
    { order: 0, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target', notes: 'עם מי שחוזר מפציעה' },
    { order: 1, type: 'active', durationType: 'distance', durationValue: 6000, targetType: 'pace', targetPaceMinPerKm: 230, targetPaceMaxPerKm: 230,
      group2Pace: { min: 240, max: 240 }, notes: '3:50 (4:00) ((4:10))' },
  ],
};
const post = async (body: unknown) => {
  const res = await POST(new Request('http://x/api/workouts/library', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};

beforeEach(() => { rows = []; readError = null; insertError = null; denied = null; on = ['workout_library', 'workout_library_save']; });

describe('POST /api/workouts/library', () => {
  it('staff only, and only with both switches', async () => {
    denied = new Response('{}', { status: 403 });
    expect((await post({ workout: tempo })).status).toBe(403);
    denied = null;
    for (const some of [[], ['workout_library'], ['workout_library_save']]) {
      on = some;
      expect(await post({ workout: tempo })).toEqual({ status: 404, body: { error: 'Not found', code: 'not_found' } });
    }
    expect(rows).toHaveLength(0);
  });

  it('keeps the workout and leaves the words out', async () => {
    const res = await post({ workout: tempo });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ saved: true, item: { name: 'טמפו 6', distanceKm: 8 } });
    expect(rows[0]).toMatchObject({ name: 'טמפו 6', group_number: null, source_plan_id: null });
    const kept = JSON.stringify(rows[0].workout);
    for (const word of ['אחיד', 'מפציעה', 'important', 'clipboardText', 'source', 'dayOfWeek']) expect(kept, word).not.toContain(word);
    expect(kept).toContain('3:50 (4:00) ((4:10))');
    expect((rows[0].workout as { steps: Row[] }).steps[1]).toMatchObject({ targetPaceMinPerKm: 230, group2Pace: { min: 240, max: 240 } });
  });

  it.each([
    ['קצב 3:50 (4:00) ((4:10)) עם הקבוצה', {}, '3:50 (4:00) ((4:10))'],
    ['קצב 3:50–3:55 (4:00-4:05) ((4:10)), אחיד', { targetType: 'pace', targetPaceMinPerKm: 230 }, '3:50–3:55 (4:00-4:05) ((4:10))'],
    ['3:50 אחיד', {}, '3:50'],
    ['3:50 אחיד', { targetType: 'pace', targetPaceMinPerKm: 230 }, undefined],
    ['2:00 הליכה', { type: 'rest' }, undefined],
    ['קצב 5:30, בלי לעצור', { type: 'recovery' }, '5:30'],
    ['מהמגרש, 4:75', {}, undefined],
    ['2:00 חזק, 1:00 קל', { durationType: 'time', durationValue: 180 }, undefined],
    ['קצב 3:20, חזק', { durationType: 'time', durationValue: 180 }, '3:20'],
    ['2:00 חזק, קצב 3:20', {}, '3:20'],
    ['2:00 חזק, 3:20 קצב', {}, '3:20'],
    ['לצאת ב־6:30', {}, undefined],
    ['לצאת ב-6:30', {}, undefined],
    ['לרוץ ב-3:50', {}, '3:50'],
    ['לצאת בשעה 6:30, קצב 5:10', {}, '5:10'],
  ])('a note that is left out leaves its paces: %s', async (notes, more, want) => {
    const step = { type: 'active', durationType: 'distance', durationValue: 1000, notes, ...more };
    await post({ workout: { name: 'א', steps: [{ type: 'interval', durationType: 'open', repeatCount: 3, repeatSteps: [step] }] } });
    const block = (rows[0].workout as { steps: Array<{ repeatSteps: Row[] }> }).steps[0];
    expect(block.repeatSteps[0].notes).toBe(want);
  });

  it.each(['open', 'distance'])('a length in the note of a repeat is not left there as a pace (%s)', async (durationType) => {
    const step = { type: 'active', durationType: 'distance', durationValue: 1000 };
    const block = { type: 'interval', durationType, durationValue: 3000, repeatCount: 3, notes: '2:00 מנוחה בין הסטים', repeatSteps: [step] };
    await post({ workout: { name: 'א', steps: [block] } });
    expect(JSON.stringify(rows[0].workout)).not.toContain('2:00');
  });

  it('keeps the words when asked', async () => {
    await post({ workout: tempo, keepNotes: true });
    const kept = JSON.stringify(rows[0].workout);
    expect(kept).toContain('אחיד');
    expect(kept).toContain('מפציעה');
  });

  it('the same workout does not go in twice', async () => {
    await post({ workout: tempo });
    expect(await post({ workout: { ...tempo, dayOfWeek: 1 }, sameName: true })).toEqual({ status: 200, body: { saved: false, already: true } });
    expect(rows).toHaveLength(1);
  });

  it('another one of that name is shown, and goes in only when asked again', async () => {
    await post({ workout: tempo });
    const before = JSON.stringify(rows[0]);
    const other = { ...tempo, steps: tempo.steps.slice(1) };
    const res = await post({ workout: other });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'same_name', items: [{ name: 'טמפו 6', distanceKm: 8 }] });
    expect(rows).toHaveLength(1);
    expect((await post({ workout: other, sameName: true })).status).toBe(201);
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows[0])).toBe(before);
  });

  it('somebody else saved it in between: already there', async () => {
    insertError = { code: '23505', message: 'duplicate key' };
    expect((await post({ workout: tempo })).body).toEqual({ saved: false, already: true });
  });

  it('refuses what is not a workout', async () => {
    for (const workout of [null, 'x', { name: 'א' }, { name: '', steps: tempo.steps }, { name: 'א', steps: [] },
      { name: 'א', steps: [{ type: 'active', durationType: 'distance' }] }, { name: 'א', steps: [{ type: 'nap', durationType: 'open' }] }]) {
      expect((await post({ workout })).status).toBe(400);
    }
    expect(rows).toHaveLength(0);
  });

  it('no table: not ready; any other error: the fixed body', async () => {
    readError = { code: 'PGRST205', message: "Could not find the table 'public.workout_library'" };
    expect(await post({ workout: tempo })).toMatchObject({ status: 503, body: { code: 'not_ready' } });
    readError = { code: '57014', message: 'statement timeout' };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post({ workout: tempo });
    err.mockRestore();
    expect(res).toMatchObject({ status: 500, body: { code: 'internal' } });
    expect(JSON.stringify(res.body)).not.toContain('timeout');
  });
});
