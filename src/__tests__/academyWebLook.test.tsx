// @vitest-environment happy-dom
// The academy audit on the website: who sees the door to the health declarations, and whose number the trainee sheet offers. Synthetic data only.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ on: true, preview: false, viewing: false, data: {} as Record<string, unknown>, home: undefined as unknown }));
vi.mock('@/lib/features/use-feature', async (orig) => ({ ...(await orig<object>()), useFeature: (k: string) => k === 'health_declaration' && h.on }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), isPreviewing: () => h.preview }));
vi.mock('@/lib/view-as-person', async (orig) => ({ ...(await orig<object>()), isViewingPerson: () => h.viewing }));
vi.mock('@/components/profile/AthleteProgress', () => ({ AthleteProgress: () => null }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: key?.startsWith('/api/academy/me') ? h.home : key ? h.data[key] : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));
import { HealthDeclarationStaffRow } from '@/components/health-declaration/StaffRow';
import { MemberSheet } from '@/components/academy/MemberSheet';

const show = async (node: React.ReactElement) => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
};
const hrefs = () => Array.from(document.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
beforeEach(() => { h.on = true; h.preview = false; h.viewing = false; h.data = {}; h.home = undefined; vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the door to the health declarations', () => {
  const door = async (me: object | undefined) => { h.data['/api/auth/me'] = me; await show(<HealthDeclarationStaffRow section />); return hrefs().includes('/health-declaration/staff'); };
  it.each([
    ['the super user', { role: 'admin', roles: ['admin'], isSuper: true }, true],
    ['the academy manager', { role: 'academy_coach', roles: ['academy_coach', 'academy_manager'] }, true],
    ['an admin', { role: 'admin', roles: ['admin'] }, true],
    ['a coach', { role: 'coach', roles: ['coach'] }, false],
    ['an academy coach', { role: 'academy_coach', roles: ['academy_coach'] }, true],
    ['a member', { role: 'runner', roles: ['runner'] }, false],
    ['not read', undefined, false],
  ])('%s', async (_who, me, sees) => { expect(await door(me)).toBe(sees); });
  it('not while the switch is off, in a preview, or viewing as somebody', async () => {
    const boss = { role: 'admin', roles: ['admin'], isSuper: true };
    h.on = false; expect(await door(boss)).toBe(false); cleanup();
    h.on = true; h.preview = true; expect(await door(boss)).toBe(false); cleanup();
    h.preview = false; h.viewing = true; expect(await door(boss)).toBe(false);
    expect(document.body.textContent).toBe('');
  });
});

describe('WhatsApp and a call on the trainee sheet', () => {
  const member = { athleteId: 't1', name: 'Dana Synthetic', attention: [], coachIds: [], coachNames: [], weekKm: 0, totalKm: 0, totalRuns: 0, weekRuns: 0, plannedCount: 0, completedCount: 0, completionRate: null, daysSinceActivity: 1, hasWatch: true, hasGarmin: true };
  const home = (athleteId: string, phone?: string | null) => ({ isMember: true, athlete: { athleteId, name: 'x', phone } });
  const contact = async (answer: unknown) => { h.home = answer; await show(<MemberSheet member={member as never} weekStart="2026-12-20" onOpenChange={() => {}} />); return hrefs().filter((x) => /^(tel:|https:\/\/wa\.me)/.test(x)); };
  it('from the number the trainee page already answers with', async () => {
    expect(await contact(home('t1', '050-000 0001'))).toEqual(['https://wa.me/972500000001', 'tel:0500000001']);
  });
  it('never the last person\'s number while this one loads', async () => { expect(await contact(home('t2', '050-000 0002'))).toEqual([]); });
  it('no number, or no answer (not this viewer\'s trainee): no buttons', async () => {
    expect(await contact(home('t1', null))).toEqual([]); cleanup();
    expect(await contact(undefined)).toEqual([]);
  });
});
