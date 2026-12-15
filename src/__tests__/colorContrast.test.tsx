// @vitest-environment happy-dom
/**
 * T-17 (owner 14.12, N-6) — the WCAG 2.1 contrast check on the staff colour pickers. Pins: the
 * ratio maths against known pairs; the AA bars (4.5 text, 3 large / UI); a failing colour is warned
 * about and never holds saving (owner 15.12 — no 'block' mode, no warn-only flag), nothing is checked
 * with the flag off; the pack card's pairs; the check's words (pass / fail said in text, not colour
 * alone) and the warning reaching screen readers.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render as rtlRender } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AA_MIN, contrastMode, contrastRatio, formatRatio, gradePairs, parseHex, passesAA, relativeLuminance,
} from '@/lib/color/contrast';
import { cardContrastPairs, CLUB_CARD_BLUE } from '@/lib/share/card-contrast';
import { CONTRAST_STATUS_ID, ContrastCheck } from '@/components/staff/ContrastCheck';
import { FEATURES } from '@/lib/features/flags';

afterEach(cleanup);
const render = (el: React.ReactElement) => rtlRender(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);
const r2 = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);

describe('WCAG 2.1 ratio maths', () => {
  it('known pairs', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
    expect(r2(contrastRatio('#767676', '#ffffff'))).toBe(4.54); // the lightest grey that passes on white
    expect(r2(contrastRatio('#777777', '#ffffff'))).toBe(4.48); // one step lighter fails
    expect(r2(contrastRatio('#ff0000', '#ffffff'))).toBe(4);
    expect(r2(contrastRatio('#0000ff', '#ffffff'))).toBe(8.59);
    expect(r2(contrastRatio('#00ff00', '#000000'))).toBe(15.3);
    expect(r2(contrastRatio('#FF5315', CLUB_CARD_BLUE))).toBe(2.37); // Madregot orange on the club blue
  });
  it('order does not matter; #rgb and no "#" parse; junk is null', () => {
    expect(contrastRatio('#fff', '#000')).toBe(contrastRatio('000000', 'ffffff'));
    expect(parseHex('#1aF')).toEqual([0x11, 0xaa, 0xff]);
    expect(parseHex('blue')).toBeNull();
    expect(contrastRatio('#12345', '#fff')).toBeNull();
    expect(relativeLuminance('#ffffff')).toBe(1);
    expect(relativeLuminance('#000000')).toBe(0);
  });
  it('AA bars: 4.5 normal text, 3 large text and UI; never rounds a fail up', () => {
    expect(AA_MIN).toEqual({ text: 4.5, large: 3, ui: 3 });
    expect(passesAA(4.5, 'text')).toBe(true);
    expect(passesAA(4.499, 'text')).toBe(false);
    expect(formatRatio(4.499)).toBe('4.49:1');
    expect(passesAA(contrastRatio('#ff0000', '#ffffff')!, 'text')).toBe(false);
    expect(passesAA(contrastRatio('#ff0000', '#ffffff')!, 'large')).toBe(true);
    expect(passesAA(2.99, 'ui')).toBe(false);
  });
});

describe('warn, never block (owner 15.12)', () => {
  it('the flag: off = no check, on = warn; default off; the warn-only flag is gone', () => {
    expect(contrastMode(false)).toBeNull();
    expect(contrastMode(true)).toBe('warn');
    expect(FEATURES.staff_color_contrast.defaultEnabled).toBe(false);
    expect('staff_color_contrast_warn_only' in FEATURES).toBe(false);
  });
  it('fail does not block: "להחיל" is never disabled or skipped by the check', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/share/WorkoutShareEditor.tsx'), 'utf8');
    expect(src).toContain('disabled={rendering || !previewUrl}');
    expect(src).toContain("onClick={() => applyAll.onApply(look, bg === 'photo' ? photo : null)}");
    expect(src).not.toMatch(/contrastHeld|contrastBlocks|cursor-not-allowed/);
    // the button still points at the check's live status line, so the warning is read with it
    expect(src).toContain('aria-describedby={contrast ? CONTRAST_STATUS_ID : undefined}');
    expect(src).toContain('<ContrastCheck results={contrastResults} tone="dark" />');
    const flow = readFileSync(join(process.cwd(), 'src/components/share/PackShareFlow.tsx'), 'utf8');
    expect(flow).toContain("contrastMode(useFeature('staff_color_contrast'))");
    expect(flow).not.toContain('staff_color_contrast_warn_only');
    expect(flow).toContain('contrast={contrast}');
  });
  it('no "blocked" wording left in either locale', () => {
    const en = JSON.parse(readFileSync(join(process.cwd(), 'messages/en.json'), 'utf8'));
    expect(he.contrastCheck).not.toHaveProperty('blocked');
    expect(en.contrastCheck).not.toHaveProperty('blocked');
    expect(Object.keys(en.contrastCheck).sort()).toEqual(Object.keys(he.contrastCheck).sort());
  });
});

describe('the pack card pairs', () => {
  it('club background: the line colour on the club blue — orange fails, white passes', () => {
    const orange = gradePairs(cardContrastPairs({ bg: 'club', bgColor: '#E2561B', accent: 'orange', accentOk: true }));
    expect(orange.map((r) => [r.key, r.pass])).toEqual([['accent-bg', false]]);
    const white = gradePairs(cardContrastPairs({ bg: 'club', bgColor: '#E2561B', accent: 'white', accentOk: true }));
    expect(white.map((r) => [r.key, r.pass])).toEqual([['accent-bg', true]]);
  });
  it('a picked colour: graded as drawn (darkened for the white numbers), large text', () => {
    const [bgText] = gradePairs(cardContrastPairs({ bg: 'color', bgColor: '#ffee00', accent: 'white', accentOk: false }));
    expect(bgText.key).toBe('bg-text');
    expect(bgText.use).toBe('large');
    expect(bgText.pass).toBe(true);
    expect(bgText.bg).not.toBe('#ffee00');
  });
  it('a white line on a picked colour is the white numbers again: said once', () => {
    const res = cardContrastPairs({ bg: 'color', bgColor: '#E2561B', accent: 'white', accentOk: true });
    expect(res.map((r) => r.key)).toEqual(['bg-text']);
  });
  it('orange line on an orange card fails', () => {
    const res = gradePairs(cardContrastPairs({ bg: 'color', bgColor: '#E2561B', accent: 'orange', accentOk: true }));
    expect(res.find((r) => r.key === 'accent-bg')?.pass).toBe(false);
  });
  it('a photo or a sticker: nothing to grade', () => {
    expect(cardContrastPairs({ bg: 'photo', bgColor: '#E2561B', accent: 'orange', accentOk: true })).toEqual([]);
    expect(cardContrastPairs({ bg: 'sticker', bgColor: '#E2561B', accent: 'orange', accentOk: true })).toEqual([]);
  });
});

describe('<ContrastCheck>', () => {
  const results = gradePairs([
    { key: 'bg-text', label: 'x', fg: '#ffffff', bg: '#1525FF', use: 'large' },
    { key: 'accent-bg', label: 'y', fg: '#FF5315', bg: '#1525FF', use: 'ui' },
  ]);
  it('all passing: one line, the status region still mounted and empty', () => {
    const ok = gradePairs([{ key: 'bg-text', label: 'x', fg: '#ffffff', bg: '#1525FF', use: 'large' }]);
    const { getByTestId } = render(<ContrastCheck results={ok} />);
    expect(getByTestId('contrast-check').textContent).toContain('הניגודיות תקינה');
    expect(getByTestId('contrast-check').querySelector('[role=status]')?.textContent).toBe('');
  });
  it('each pair with its ratio and pass / fail in words', () => {
    const { getByTestId } = render(<ContrastCheck results={results} />);
    const text = getByTestId('contrast-check').textContent ?? '';
    expect(text).toContain('עובר AA');
    expect(text).toContain('לא עובר AA');
    expect(text).toContain('2.37:1');
    expect(text).not.toContain('אי אפשר להחיל');
    expect(text).toContain('כדאי לבחור קו לבן');
    expect(text).toContain('נדרש 3:1 לפחות');
    expect(getByTestId('contrast-check').querySelector('[role=status]')?.id).toBe('contrast-check-status');
    expect(getByTestId('contrast-check').getAttribute('dir')).toBe('rtl');
  });
  it('a fail is a visible warning that says saving is still possible', () => {
    const { getByTestId } = render(<ContrastCheck results={results} />);
    expect(getByTestId('contrast-check').textContent).toContain('אפשר להחיל בכל זאת');
    expect(getByTestId('contrast-check').querySelector('[data-pass=false]')).not.toBeNull();
  });
  it('the warning is announced: role=status live region, and an enabled button described by it', () => {
    const { getByTestId, getByRole } = render(
      <div>
        <ContrastCheck results={results} />
        <button type="button" aria-describedby={CONTRAST_STATUS_ID}>להחיל</button>
      </div>,
    );
    const status = getByTestId('contrast-check').querySelector('[role=status]')!;
    expect(status.id).toBe(CONTRAST_STATUS_ID);
    expect(status.textContent).toContain('הניגודיות נמוכה מדי');
    expect(status.textContent).toContain('כדאי לבחור קו לבן');
    const button = getByRole('button', { name: 'להחיל' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(document.getElementById(button.getAttribute('aria-describedby')!)).toBe(status);
  });
  it('nothing graded: nothing shown', () => {
    const { container } = render(<ContrastCheck results={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
