import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewRecipients, previewWeekStart, reportRows, reportSkip } from '@/lib/academy/report-preview';
import { academyWeeklyReportEmail } from '@/lib/email';

// Task 306: the staff preview of the academy weekly report. Dry run: built, never sent, and built
// by the same code as the cron so the preview cannot drift from the real mail.

const h = vi.hoisted(() => ({
  denied: null as Response | null,
  athletes: [] as Array<{ athleteId: string; name: string; week: Record<string, number>; noPlan?: true }>,
  settings: { report: { on: true, recipients: [] as string[], day: 1 } },
  computed: [] as string[],
  send: vi.fn(),
}));

vi.mock('@/lib/academy/pairing-server', () => ({ requireAcademyManager: async () => ({ denied: h.denied, caller: {} }) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => h.settings }));
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/report')>()),
  computeAcademyWeekAdherence: async ({ weekStart }: { weekStart: string }) => {
    h.computed.push(weekStart);
    const [y, m, d] = weekStart.split('-').map(Number);
    const end = new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);
    return { weekStart, weekEnd: end, athletes: h.athletes, tolerances: {} };
  },
}));
vi.mock('@/lib/email/send', () => ({ sendEmail: h.send }));

import { GET } from '@/app/api/academy/report-preview/route';

const week = (completedCount: number, plannedCount: number) => ({ completedCount, plannedCount, completionRate: plannedCount ? completedCount / plannedCount : 0, avgScore: 0.5 });
const get = (q = '') => GET(new Request(`http://x/api/academy/report-preview${q}`));

beforeEach(() => {
  h.denied = null;
  h.athletes = [
    { athleteId: '1', name: 'דנה <b>', week: week(3, 4) },
    { athleteId: '2', name: 'יואב', week: week(0, 3) },
  ];
  h.settings = { report: { on: true, recipients: ['coach@example.com'], day: 1 } };
  h.computed = [];
  h.send.mockReset();
});

describe('GET /api/academy/report-preview', () => {
  it('builds the mail for the chosen week and sends nothing', async () => {
    const res = await get('?weekStart=2026-11-18');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(h.computed).toEqual(['2026-11-15']); // snapped to its Sunday
    expect(body).toMatchObject({ dryRun: true, weekStart: '2026-11-15', weekEnd: '2026-11-21', reportDay: 1, athletes: 2, wouldSend: true, reason: null });
    expect(body.recipients).toEqual({ list: ['coach@example.com'], fallback: false });
    expect(body.subject).toContain('15.11–21.11');
    // The same builder the cron sends with: identical HTML.
    expect(body.html).toBe(academyWeeklyReportEmail({ weekStart: '2026-11-15', weekEnd: '2026-11-21', rows: reportRows({ athletes: h.athletes as never }) })!.html);
    expect(body.html).toContain('דנה &lt;b&gt;'); // names are escaped
    expect(h.send).not.toHaveBeenCalled();
  });
  it('a trainee with no plan reads as in the mail: in words, last, never 0/0 and 0%', async () => {
    h.athletes = [{ athleteId: '3', name: 'Noplan', week: week(0, 0), noPlan: true }, ...h.athletes];
    const { html } = await (await get('?weekStart=2026-11-15')).json() as { html: string };
    const row = html.slice(html.indexOf('>Noplan</td>')).split('</tr>')[0];
    expect(row).toContain('אין תוכנית לשבוע הזה');
    expect(row).not.toMatch(/0\/0|0%/);
    expect(html.indexOf('>Noplan</td>')).toBeGreaterThan(html.indexOf('>יואב</td>'));
    expect(html).toContain('3/4');
  });
  it('says why a week would be skipped, with no mail', async () => {
    h.athletes = [{ athleteId: '1', name: 'א', week: week(0, 0) }];
    expect(await (await get()).json()).toMatchObject({ wouldSend: false, reason: 'no planned workouts', html: null, subject: null });
    h.athletes = [];
    expect(await (await get()).json()).toMatchObject({ wouldSend: false, reason: 'no academy athletes', html: null });
    expect(h.send).not.toHaveBeenCalled();
  });
  it('no recipients in settings = the club fallback, without naming its address', async () => {
    h.settings = { report: { on: true, recipients: [' ', ''], day: 0 } };
    const body = await (await get()).json();
    expect(body.recipients).toEqual({ list: [], fallback: true });
  });
  it('managers only: the gate’s answer goes back as is', async () => {
    h.denied = new Response(JSON.stringify({ error: 'Academy manager access required' }), { status: 403 });
    expect((await get()).status).toBe(403);
    expect(h.computed).toEqual([]);
  });
  it('the route file cannot send: it imports no sender', () => {
    const src = readFileSync(fileURLToPath(new URL('../app/api/academy/report-preview/route.ts', import.meta.url)), 'utf8');
    const imports = src.split('\n').filter((l) => l.startsWith('import ')).join('\n');
    expect(imports).not.toMatch(/sendEmail|sendAcademyWeeklyReport|email\/send/);
    expect(imports).toContain('academyWeeklyReportEmail');
  });
});

describe('the preview page stays client-safe', () => {
  it('imports neither lib/academy/report nor the email module at runtime (they pull server-only code)', () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    const runtimeImports = (src: string) => src.split('\n').filter((l) => l.startsWith('import ') && !l.startsWith('import type')).join('\n');
    for (const f of ['../app/(app)/dashboard/academy/report-preview/page.tsx', '../lib/academy/report-preview.ts']) {
      expect(runtimeImports(read(f))).not.toMatch(/lib\/academy\/report'|'\.\/report'|@\/lib\/email'/);
    }
  });
});

describe('report-preview helpers (shared with the cron)', () => {
  it('skip rule', () => {
    expect(reportSkip([])).toBe('no academy athletes');
    expect(reportSkip([{ name: 'a', completedCount: 0, plannedCount: 0, completionRate: 0, avgScore: 0 }])).toBe('no planned workouts');
    expect(reportSkip([{ name: 'a', completedCount: 0, plannedCount: 1, completionRate: 0, avgScore: 0 }])).toBeNull();
  });
  it('week: a valid date snaps to Sunday; missing or malformed = last completed week', () => {
    expect(previewWeekStart('2026-11-21')).toBe('2026-11-15');
    expect(previewWeekStart(null, '2026-11-29')).toBe('2026-11-22');
    expect(previewWeekStart('nope', '2026-11-25')).toBe('2026-11-15');
    expect(previewWeekStart('2026-13-45', '2026-11-25')).toBe('2026-11-15');
  });
  it('recipients trimmed', () => {
    expect(previewRecipients([' a@x.com ', ''])).toEqual({ list: ['a@x.com'], fallback: false });
  });
});
