// @vitest-environment happy-dom
/**
 * T-17 (owner 14.12, N-6) — the WCAG 2.1 contrast check on the staff colour pickers. Pins: the
 * ratio maths against known pairs; the AA bars (4.5 text, 3 large / UI); a failing colour holds
 * saving in 'block' mode, not in 'warn', and nothing is checked with the flag off; the pack card's
 * pairs; the check's words (pass / fail said in text, not colour alone).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render as rtlRender } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AA_MIN, contrastBlocks, contrastMode, contrastRatio, formatRatio, gradePairs, parseHex, passesAA, relativeLuminance,
} from '@/lib/color/contrast';
import { cardContrastPairs, CLUB_CARD_BLUE } from '@/lib/share/card-contrast';
import { ContrastCheck } from '@/components/staff/ContrastCheck';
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

describe('blocking', () => {
  const fail = gradePairs([{ key: 'a', label: 'x', fg: '#777777', bg: '#ffffff', use: 'text' }]);
  const pass = gradePairs([{ key: 'a', label: 'x', fg: '#767676', bg: '#ffffff', use: 'text' }]);
  it('a failing pair holds saving in block mode only', () => {
    expect(contrastBlocks(fail, 'block')).toBe(true);
    expect(contrastBlocks(fail, 'warn')).toBe(false);
    expect(contrastBlocks(fail, null)).toBe(false);
    expect(contrastBlocks(pass, 'block')).toBe(false);
  });
  it('the flags: off = no check, on = block, on + warn-only = warn; both default off', () => {
    expect(contrastMode(false, true)).toBeNull();
    expect(contrastMode(true, false)).toBe('block');
    expect(contrastMode(true, true)).toBe('warn');
    expect(FEATURES.staff_color_contrast.defaultEnabled).toBe(false);
    expect(FEATURES.staff_color_contrast_warn_only.defaultEnabled).toBe(false);
  });
  it('the pack card editor holds "להחיל" while the check blocks', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/share/WorkoutShareEditor.tsx'), 'utf8');
    expect(src).toContain('disabled={rendering || !previewUrl || contrastHeld}');
    expect(src).toContain('if (!contrastHeld) applyAll.onApply(');
    expect(src).toContain('aria-describedby={contrast ? CONTRAST_STATUS_ID : undefined}');
    const flow = readFileSync(join(process.cwd(), 'src/components/share/PackShareFlow.tsx'), 'utf8');
    expect(flow).toContain("contrastMode(useFeature('staff_color_contrast'), useFeature('staff_color_contrast_warn_only'))");
    expect(flow).toContain('contrast={contrast}');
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
    const { getByTestId } = render(<ContrastCheck results={ok} mode="block" />);
    expect(getByTestId('contrast-check').textContent).toContain('הניגודיות תקינה');
    expect(getByTestId('contrast-check').querySelector('[role=status]')?.textContent).toBe('');
  });
  it('each pair with its ratio and pass / fail in words', () => {
    const { getByTestId } = render(<ContrastCheck results={results} mode="block" />);
    const text = getByTestId('contrast-check').textContent ?? '';
    expect(text).toContain('עובר AA');
    expect(text).toContain('לא עובר AA');
    expect(text).toContain('2.37:1');
    expect(text).toContain('אי אפשר להחיל');
    expect(text).toContain('כדאי לבחור קו לבן');
    expect(text).toContain('נדרש 3:1 לפחות');
    expect(getByTestId('contrast-check').querySelector('[role=status]')?.id).toBe('contrast-check-status');
    expect(getByTestId('contrast-check').getAttribute('dir')).toBe('rtl');
  });
  it('warn-only says saving is still possible', () => {
    const { getByTestId } = render(<ContrastCheck results={results} mode="warn" />);
    expect(getByTestId('contrast-check').textContent).toContain('אפשר להחיל בכל זאת');
  });
  it('nothing graded: nothing shown', () => {
    const { container } = render(<ContrastCheck results={[]} mode="block" />);
    expect(container.innerHTML).toBe('');
  });
});
