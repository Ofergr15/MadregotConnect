import { describe, expect, it } from 'vitest';
import { MAIN_ROUTES, TABLE_HEAD, parseCurlOutput, percentile, summarizeRoute } from '../../scripts/perf-ttfb.mjs';

// native#325: the TTFB script behind docs/PERF-BASELINE.md. Pure parts only, no network.

const curlOut = (timing: string, headers = '') =>
  `HTTP/2 200\r\ncontent-type: text/html\r\n${headers}\r\n\n__PERF__ ${timing}\n`;

describe('perf-ttfb', () => {
  it('reads curl timers as ms and takes the handshake out of the server share', () => {
    const r = parseCurlOutput(curlOut('200 0.002 0.010 0.040 0.190 0.250 5120', 'x-vercel-id: fra1::fra1::abc\r\nx-vercel-cache: MISS\r\n'));
    expect(r).toMatchObject({ status: 200, dnsMs: 2, connectMs: 10, tlsMs: 40, ttfbMs: 190, serverMs: 150, totalMs: 250, bytes: 5120 });
    expect(r.vercelId).toBe('fra1::fra1::abc');
    expect(r.vercelCache).toBe('MISS');
  });

  it('on plain http (no TLS) the server share starts at TCP connect', () => {
    expect(parseCurlOutput(curlOut('200 0 0.001 0 0.021 0.022 4')).serverMs).toBe(20);
  });

  it('keeps the last hop header after a redirect', () => {
    const out = 'HTTP/2 307\r\nx-vercel-cache: MISS\r\n\r\nHTTP/2 200\r\nx-vercel-cache: HIT\r\n\r\n\n__PERF__ 200 0 0 0 0.1 0.1 1\n';
    expect(parseCurlOutput(out).vercelCache).toBe('HIT');
  });

  it('throws without a timing line', () => {
    expect(() => parseCurlOutput('HTTP/2 200\r\n')).toThrow(/timing/);
  });

  it('nearest-rank percentile', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5, 1, 3], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
  });

  it('first run is reported apart from the warm p50', () => {
    const run = (ttfbMs: number) => ({ status: 200, ttfbMs, serverMs: ttfbMs - 10, bytes: 9, vercelId: 'fra1::fra1::x', vercelCache: 'MISS' });
    const row = summarizeRoute('/api/ping', [run(900), run(100), run(120), run(110)]);
    expect(row).toBe('| `/api/ping` | 200 | 900 | 110 | 120 | 100 | 9 | MISS | fra1→fra1 |');
    expect(row.split('|').length).toBe(TABLE_HEAD[0].split('|').length);
  });

  it('the default list is GET-safe paths only', () => {
    expect(MAIN_ROUTES.length).toBeGreaterThan(10);
    for (const p of MAIN_ROUTES) expect(p.startsWith('/')).toBe(true);
    expect(MAIN_ROUTES.some((p) => p.includes('/cron/') || p.includes('/admin'))).toBe(false);
  });
});
