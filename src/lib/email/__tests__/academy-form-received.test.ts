import { describe, expect, it } from 'vitest';
import { renderAcademyFormReceived } from '../academy-form-received';

describe('renderAcademyFormReceived', () => {
  it('greets the applicant by first name, in the title and the header', () => {
    const html = renderAcademyFormReceived({ firstName: '  דנה ' });
    expect(html).toContain('<title>היי דנה,</title>');
    expect(html.match(/היי דנה,/g)?.length).toBe(2);
  });

  it('falls back to a bare greeting when there is no name', () => {
    for (const firstName of ['', '   ']) {
      const html = renderAcademyFormReceived({ firstName });
      expect(html).toContain('<title>היי,</title>');
      expect(html).not.toContain('היי ,');
    }
  });

  it('escapes markup in the name so it cannot inject HTML into the mail', () => {
    const html = renderAcademyFormReceived({ firstName: '<script>alert(1)</script>"x' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('is a right-to-left Hebrew document with the four steps and no fitness-test step', () => {
    const html = renderAcademyFormReceived({ firstName: 'דנה' });
    expect(html).toContain('<html dir="rtl" lang="he">');
    for (const label of ['הטופס', 'שיחת היכרות', 'שיחה עם מאמן', 'מתחילים באפליקציה']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('טסט');
    expect(html).toContain('<!DOCTYPE html>');
  });
});
