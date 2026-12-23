import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A mail names a member's pack the way the app does: "דבוקה 2", never "קבוצה 2". */
const sent: Array<{ template: string; html: string }> = [];
vi.mock('@/lib/email/send', () => ({
  sendEmail: async (m: { template: string; html: string }) => { sent.push(m); return { ok: true, status: 'sent' }; },
}));

const { notifyJoinReminder, notifyRegistrationApproved, notifyUserApproved } = await import('@/lib/email');

const mails: Array<[string, (groupName: string | null) => Promise<unknown>]> = [
  ['the approval mail of a signed-in member', (groupName) => notifyUserApproved({ name: 'Dana Levi', email: 'd@example.test', groupName })],
  ['the approval mail of an applicant', (groupName) => notifyRegistrationApproved({ email: 'd@example.test', token: 'tok', groupName })],
  ['the join reminder', (groupName) => notifyJoinReminder({ email: 'd@example.test', token: 'tok', groupName })],
];

describe.each(mails)('%s', (_name, send) => {
  beforeEach(() => { sent.length = 0; });

  it.each(['Group 2', 'SUB 2:35', 'קבוצה 2', 'דבוקה 2'])('stored as "%s" it reads "דבוקה 2"', async (stored) => {
    await send(stored);
    expect(sent).toHaveLength(1);
    expect(sent[0].html).toContain('דבוקה 2');
    expect(sent[0].html).not.toMatch(/קבוצה|Group 2|SUB 2:35/);
  });

  it("keeps the club's own name when it is not one of the numbered packs", async () => {
    await send('Sprinters');
    expect(sent[0].html).toContain('Sprinters');
  });

  it('no pack, no pack line', async () => {
    await send(null);
    expect(sent[0].html).not.toMatch(/דבוקה|קבוצה|שובצתם/);
  });
});

it('the approval mails say "שובצתם לדבוקה 2", without the word twice', async () => {
  sent.length = 0;
  await notifyUserApproved({ name: 'Dana Levi', email: 'd@example.test', groupName: 'Group 2' });
  await notifyRegistrationApproved({ email: 'd@example.test', token: 'tok', groupName: 'Group 2' });
  for (const m of sent) expect(m.html).toContain('שובצתם לדבוקה 2.');
});
