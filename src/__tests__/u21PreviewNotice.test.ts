import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DATE_HINT, TEST_PREVIEW_NOTE } from '@/lib/u21/intake';

// U21Frame wraps every step of the long form (track, form, done) and the admin list, so the
// synthetic-data notice can't be skipped by any screen in this preview.
describe('/u21 test-preview notice', () => {
  it('says synthetic details only, no real personal or health details', () => {
    expect(TEST_PREVIEW_NOTE).toContain('בדויים');
    expect(TEST_PREVIEW_NOTE).toContain('אישיים');
    expect(TEST_PREVIEW_NOTE).toContain('רפואיים');
  });
  it('is rendered unconditionally around the long form and the admin list', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/u21/U21Frame.tsx'), 'utf8');
    expect(src).toContain('{TEST_PREVIEW_NOTE}');
    expect(src).not.toMatch(/&&\s*\(?\s*<p[^>]*u21-test-preview-notice/);
    expect(readFileSync(join(process.cwd(), 'src/app/u21/page.tsx'), 'utf8')).toContain('<U21Frame><U21LongForm /></U21Frame>');
    expect(readFileSync(join(process.cwd(), 'src/app/u21/admin/page.tsx'), 'utf8')).toContain('<U21Frame>');
  });
});

describe('/u21 date hint', () => {
  it('points to the calendar and defers the order to the device, claiming no fixed format', () => {
    expect(DATE_HINT).toContain('לוח השנה');
    expect(DATE_HINT).toBe('יש לבחור תאריך באמצעות סמל לוח השנה. סדר היום והחודש בתצוגה נקבע לפי הגדרות המכשיר.');
    expect(DATE_HINT).not.toContain('הדפדפן');
    expect(DATE_HINT).not.toMatch(/\d/);
    expect(DATE_HINT).not.toMatch(/יום\/חודש|חודש\/יום|DD|MM/);
  });
});

describe('/u21 draft copy is gone', () => {
  it('no screen renders the old draft note', () => {
    for (const f of ['src/app/u21/U21LongForm.tsx', 'src/app/u21/admin/page.tsx', 'src/lib/u21/intake.ts']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      expect(src).not.toContain('DRAFT_NOTE');
      expect(src).not.toContain('טיוטה - ממתין לאישור');
      expect(src).not.toContain('לא לשימוש אמיתי');
    }
  });
});
