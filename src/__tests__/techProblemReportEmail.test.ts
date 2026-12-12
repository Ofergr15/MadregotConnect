import { describe, expect, it, vi } from 'vitest';

/**
 * Owner 2026-12-12: every problem report also goes to the technical mailbox,
 * never to the club's public contact address.
 */
const h = vi.hoisted(() => ({ sent: [] as Array<{ template: string; to: string | string[]; subject: string; html: string }> }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: (typeof h.sent)[number]) => { h.sent.push(m); return { ok: true }; } }));

import { notifyTechProblemReport, TECH_EMAIL } from '@/lib/email';

describe('tech problem-report mail', () => {
  it('goes to the tech mailbox with the ticket, reporter and escaped message', async () => {
    h.sent = [];
    await notifyTechProblemReport({ ticketNo: 84, athleteName: 'Dana', category: 'bug_report', message: 'map <b>blank</b>' });
    expect(h.sent).toHaveLength(1);
    const m = h.sent[0];
    expect(TECH_EMAIL).toBe('app@madregot.app');
    expect(m.to).toBe('app@madregot.app');
    expect(m.to).not.toBe('madregot.club@gmail.com');
    expect(m.subject).toContain('#84');
    expect(m.subject).toContain('Dana');
    expect(m.html).toContain('&lt;b&gt;blank');
    expect(m.html).not.toContain('<b>blank');
  });
});
