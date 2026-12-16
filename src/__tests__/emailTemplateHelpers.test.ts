import { describe, it, expect } from 'vitest';
import {
  esc,
  renderSetupProgress,
  renderJourney,
  renderSteps,
  renderScanOnPhone,
  renderNextUp,
} from '@/lib/email/template';

describe('esc', () => {
  it('escapes every HTML-significant character', () => {
    expect(esc(`<a href="x">Tom & 'Jo'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jo&#39;&lt;/a&gt;',
    );
  });
  it('escapes ampersands first, so entities are not double-decoded', () => {
    expect(esc('&lt;')).toBe('&amp;lt;');
  });
  it('turns null and undefined into an empty string and stringifies numbers', () => {
    expect(esc(null)).toBe('');
    expect(esc(undefined)).toBe('');
    expect(esc(42)).toBe('42');
  });
});

describe('renderSetupProgress', () => {
  const rows = [
    { name: 'Watch', hint: 'Connect it', done: true },
    { name: 'Sizes', hint: 'Add <b>sizes</b>', done: false },
  ];

  it('shows the score, the remaining count and one row per task', () => {
    const html = renderSetupProgress({ doneCount: 1, total: 5, rows });
    expect(html).toContain('>1</td>');
    expect(html).toContain('מתוך 5 מסודרים · נשאר 4');
    expect(html).toContain('&#10003;');
    expect(html).toContain('&#10007;');
  });

  it('omits the "remaining" suffix when everything is done', () => {
    const html = renderSetupProgress({ doneCount: 5, total: 5, rows: [] });
    expect(html).toContain('מתוך 5 מסודרים');
    expect(html).not.toContain('נשאר');
  });

  it('escapes row text', () => {
    const html = renderSetupProgress({ doneCount: 1, total: 5, rows });
    expect(html).toContain('Add &lt;b&gt;sizes&lt;/b&gt;');
    expect(html).not.toContain('<b>sizes</b>');
  });

  it('keeps a sliver of bar for a zero score and survives total = 0', () => {
    expect(renderSetupProgress({ doneCount: 0, total: 5, rows: [] })).toContain('width="6%"');
    expect(renderSetupProgress({ doneCount: 0, total: 0, rows: [] })).toContain('width="6%"');
  });

  it('goes green only when one step from finished', () => {
    expect(renderSetupProgress({ doneCount: 4, total: 5, rows: [] })).toContain('#16a34a');
    expect(renderSetupProgress({ doneCount: 2, total: 5, rows: [] })).not.toContain('color: #16a34a');
  });
});

describe('renderJourney', () => {
  it('fills the finished steps and renders four columns', () => {
    const html = renderJourney(2);
    expect(html.match(/width="25%"/g)).toHaveLength(4);
    expect(html.match(/✓/g)).toHaveLength(2);
  });
  it('shows no ticks at step 0 and four at the end', () => {
    expect(renderJourney(0)).not.toContain('✓');
    expect(renderJourney(4).match(/✓/g)).toHaveLength(4);
  });
});

describe('renderSteps / renderNextUp / renderScanOnPhone', () => {
  it('numbers steps from 1 and escapes titles', () => {
    const html = renderSteps([
      { title: 'A <i>', sub: 's1' },
      { title: 'B', sub: 's2' },
    ]);
    expect(html).toContain('width: 50%');
    expect(html).toContain('A &lt;i&gt;');
    expect(html).toContain('>1</div>');
    expect(html).toContain('>2</div>');
  });
  it('escapes the next-up card fields', () => {
    const html = renderNextUp('L&L', '<T>', '"s"');
    expect(html).toContain('L&amp;L');
    expect(html).toContain('&lt;T&gt;');
    expect(html).toContain('&quot;s&quot;');
  });
  it('escapes the QR src so it cannot break out of the attribute', () => {
    const html = renderScanOnPhone('x" onerror="y');
    expect(html).toContain('src="x&quot; onerror=&quot;y"');
  });
});
