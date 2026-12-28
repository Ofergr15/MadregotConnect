import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  GUARDIAN_APPROVAL_TEXT, GUARDIAN_NAME_MAX, GUARDIAN_NAME_MIN, GUARDIAN_WORDING_PLACEHOLDER, pickKnownAnswers, validateU21Intake,
  type U21Answers,
} from '@/lib/u21/intake';

/**
 * F5 (13.12): the parent sign-off under 18 = typed name (2–80) + phone (the `phone` rule) + "I approve" checkbox
 * that must be `true`, validated on the server and stored on the u21_registrations row. Wording is a placeholder,
 * pending the lawyer.
 */

const NOW = new Date('2026-12-13T12:00:00Z');
const minor = (over: U21Answers = {}): U21Answers => ({
  firstName: 'נועה', lastName: 'כהן', email: 'a@example.com', phone: '0501234567', birthDate: '2009-06-01',
  framework: 'תיכון', goal: 'גיבוש', experience: 'אין ניסיון', runsPerWeek: '0', strengthExperience: 'אין',
  availableDays: ['שני'], sleepHours: '6–7', chestPain: 'no', fainting: 'no', bonePain: 'no', acuteInjury: 'no',
  guardianName: 'רונית כהן', guardianPhone: '052-123-4567', guardianConsent: true,
  ...over,
});
const err = (a: U21Answers) => validateU21Intake('basic', a, NOW).errors;

describe('validateU21Intake — parent sign-off', () => {
  it('accepts a full sign-off', () => {
    expect(validateU21Intake('basic', minor(), NOW).ok).toBe(true);
  });
  it(`name: ${GUARDIAN_NAME_MIN}–${GUARDIAN_NAME_MAX} characters after the trim`, () => {
    expect(err(minor({ guardianName: 'א' })).guardianName).toBeDefined();
    expect(err(minor({ guardianName: '  א  ' })).guardianName).toBeDefined();
    expect(err(minor({ guardianName: '   ' })).guardianName).toBeDefined();
    expect(err(minor({ guardianName: 'אב' })).guardianName).toBeUndefined();
    expect(err(minor({ guardianName: 'א'.repeat(GUARDIAN_NAME_MAX) })).guardianName).toBeUndefined();
    expect(err(minor({ guardianName: 'א'.repeat(GUARDIAN_NAME_MAX + 1) })).guardianName).toBeDefined();
    expect(err(minor({ guardianName: true as never })).guardianName).toBeDefined();
  });
  it('phone: the Israeli mobile rule the `phone` field uses', () => {
    for (const bad of ['123', '5212345678', '05212', 'abc', '+1 555 0100']) expect(err(minor({ guardianPhone: bad })).guardianPhone).toBeDefined();
    for (const ok of ['0521234567', '052-123-4567', '052 123 4567', '031234567']) expect(err(minor({ guardianPhone: ok })).guardianPhone).toBeUndefined();
  });
  it('the "I approve" checkbox must be exactly true', () => {
    for (const v of [false, 'true', 1, undefined]) expect(err(minor({ guardianConsent: v as never })).guardianConsent).toBeDefined();
  });
  it('an adult is not asked, and the guardian fields are dropped', () => {
    const adult = minor({ birthDate: '2006-01-01', guardianName: 'א' });
    expect(validateU21Intake('basic', adult, NOW).ok).toBe(true);
    expect(pickKnownAnswers(adult, 20).guardianName).toBeUndefined();
  });
});

describe('wording is placeholder-marked (pending the lawyer)', () => {
  it('the approval sentence says so, and the page shows it', () => {
    expect(GUARDIAN_WORDING_PLACEHOLDER).toBe(true);
    expect(GUARDIAN_APPROVAL_TEXT).toMatch(/נוסח זמני/);
    const page = readFileSync(join(__dirname, '..', 'app', 'u21', 'U21LongForm.tsx'), 'utf8');
    expect(page).toContain('GUARDIAN_APPROVAL_TEXT');
    const doc = readFileSync(join(__dirname, '..', '..', 'docs', 'contracts', 'u21-fields.md'), 'utf8');
    expect(doc).toContain(GUARDIAN_APPROVAL_TEXT);
    expect(doc).toMatch(/2–80/);
  });
});

// ── The route stores the sign-off on the registration row ───────────────────────────────────────
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fakeJwt = (payload: Record<string, unknown>) => `${b64({ alg: 'HS256' })}.${b64(payload)}.sig`;
const REF = 'rtcgklespcwvxashhamh';
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', `https://${REF}.supabase.co`);
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', fakeJwt({ role: 'service_role', ref: REF }));
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', fakeJwt({ role: 'anon', ref: REF }));
const inserted: Record<string, unknown>[] = [];
vi.mock('@/lib/u21/flag', () => ({ u21EntryOn: async () => true }));
// `u21_contact_only` was read and is off (not read = closed: u21Contact.test.ts).
vi.mock('@/lib/features/server', async (original) => ({ ...(await original<typeof import('@/lib/features/server')>()), readClubEnablementRows: async () => ({ rows: [], failed: false }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => ({
      select: () => { const q = { eq: () => q, gte: () => q, then: (r: (v: unknown) => unknown) => r({ data: [], error: null }) }; return q; },
      insert: (row: Record<string, unknown>) => { inserted.push({ table, ...row }); return Promise.resolve({ error: null }); },
    }),
  }),
}));
const { POST } = await import('@/app/api/u21/register/route');
const post = (answers: U21Answers, ip: string) => POST(new Request('http://x/api/u21/register', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ track: 'basic', answers }),
}));

describe('POST /api/u21/register — sign-off', () => {
  it('a 1-character parent name or a false checkbox is 400 and stores nothing', async () => {
    const a = await post(minor({ guardianName: 'א' }), '9.9.9.1');
    expect(a.status).toBe(400);
    expect((await a.json()).errors.guardianName).toBeDefined();
    const b = await post(minor({ email: 'b@example.com', guardianConsent: false }), '9.9.9.2');
    expect(b.status).toBe(400);
    expect(inserted).toEqual([]);
  });
  it('a valid sign-off lands on the registration row', async () => {
    const r = await post(minor({ email: 'c@example.com', guardianName: '  רונית כהן ' }), '9.9.9.3');
    expect(r.status).toBe(200);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      table: 'u21_registrations', age_band: '16-17', guardian_name: 'רונית כהן', guardian_phone: '052-123-4567', guardian_consent: true,
    });
  });
});
