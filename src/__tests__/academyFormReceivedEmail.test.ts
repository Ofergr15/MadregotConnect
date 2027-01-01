import { describe, expect, it } from 'vitest';
import { academyFormReceivedEmail } from '@/lib/email';
import { senderWithName } from '@/lib/email/send';

/** The applicant's first mail: what they sent, on their track, and no promise of a call. */
describe('academyFormReceivedEmail', () => {
  const p = { name: 'עופר גרוספלד', email: 'a@example.com', phone: '050-000-0000', focus: 'רק תכנית אימון און ליין ומעקב' };

  it('says it arrived, on which track, and what was sent', () => {
    const { subject, html } = academyFormReceivedEmail(p);
    expect(subject).toBe('קיבלנו את הבקשה שלך לאקדמיה');
    for (const s of ['הבקשה שלך מחכה עכשיו לאישור של מנהל. אחרי האישור יגיע עוד מייל', 'ONLINE PERSONAL COACHING', p.name, p.email, p.phone]) expect(html).toContain(s);
    expect(academyFormReceivedEmail({ ...p, focus: 'שילוב של תכנית און ליין עם מפגשים פיזיים' }).html).toContain('ACADEMY TEAMS');
    expect(html).not.toMatch(/נתקשר|מבחן|שיחת היכרות/);
    expect(html).toContain('/images/mail-logo.png');
  });

  it('escapes the name, and still reads without one', () => {
    const { html } = academyFormReceivedEmail({ name: '<script>x' });
    expect(html).not.toContain('<script>x');
    expect(html).toContain('&lt;script&gt;x');
    expect(academyFormReceivedEmail({ name: '' }).html).toContain('קיבלנו את הבקשה');
  });
});

describe('senderWithName', () => {
  it('swaps the display name and keeps the address', () => {
    expect(senderWithName('Madregot <noreply@madregot.app>', 'האקדמיה של מדרגות')).toBe('האקדמיה של מדרגות <noreply@madregot.app>');
    expect(senderWithName('noreply@madregot.app', 'X')).toBe('X <noreply@madregot.app>');
  });
  it('cannot be used to inject a header or a second address', () => {
    expect(senderWithName('Madregot <a@b.c>', 'Evil <x@y.z>\r\nBcc: q')).toBe('Evil x@y.zBcc: q <a@b.c>');
  });
  it('leaves the sender alone with no name', () => {
    expect(senderWithName('Madregot <a@b.c>', null)).toBe('Madregot <a@b.c>');
  });
});
