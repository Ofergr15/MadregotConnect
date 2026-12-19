#!/usr/bin/env node
/**
 * TTFB per main route (native#325, docs/PERF-BASELINE.md). Read-only: GET only, sequential, one
 * request in flight, so it never adds load worth noticing.
 *
 * Uses curl's own timers (time_starttransfer = TTFB) so DNS / TCP / TLS are split out and the
 * server's share is TTFB minus the handshake. Run 1 per route is reported apart ("first", the
 * closest thing to a cold function); p50 / p95 are over the remaining runs.
 *
 * env:
 *   PERF_BASE_URL  default http://localhost:3000 — prod must be asked for explicitly
 *                  (PERF_BASE_URL=https://www.madregot.app).
 *   PERF_RUNS      runs per route, default 6 (1 first + 5 warm)
 *   PERF_BEARER    optional Supabase access token. Sent to /api/* only, through curl's stdin
 *                  (never argv, never printed). Without it the API rows measure the 401 path.
 *   PERF_ROUTES    optional comma list of paths, replaces the default list
 * Output: a markdown table ready to paste into docs/PERF-BASELINE.md §2. Never a response body.
 */
import { execFile } from 'node:child_process';

export const MAIN_ROUTES = [
  // public pages
  '/', '/login', '/welcome', '/privacy', '/support', '/offline.html',
  // signed-in pages (redirect to /login when there is no session cookie)
  '/dashboard', '/dashboard/week', '/feed',
  // public API, no DB / with DB
  '/api/ping', '/api/version', '/api/health',
  // hottest native reads (docs from ios/docs/PERF-BASELINE.md §7)
  '/api/features/me', '/api/feed?limit=30', '/api/dashboard/weekly', '/api/notifications/unread',
  '/api/athletes/me', '/api/activities?scope=self&limit=200',
];

const MARK = '__PERF__';
const WRITE_OUT = `\n${MARK} %{http_code} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_starttransfer} %{time_total} %{size_download}\n`;

/** Parses one curl `-D - -w WRITE_OUT` stdout into timings (ms) + the headers we care about. */
export function parseCurlOutput(out) {
  const line = out.split('\n').find((l) => l.startsWith(MARK));
  if (!line) throw new Error('no timing line in curl output');
  const [code, dns, connect, tls, ttfb, total, bytes] = line.slice(MARK.length).trim().split(/\s+/).map(Number);
  const header = (name) => {
    const m = out.match(new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'gim'));
    return m ? m[m.length - 1].replace(/^[^:]+:\s*/, '').trim() : null; // last hop wins after redirects
  };
  const ms = (s) => Math.round(s * 10000) / 10;
  return {
    status: code,
    dnsMs: ms(dns),
    connectMs: ms(connect),
    tlsMs: ms(tls),
    ttfbMs: ms(ttfb),
    // Time the server spent before the first byte: TTFB minus the handshake (TLS end, or TCP end on http).
    serverMs: ms(ttfb - Math.max(tls, connect)),
    totalMs: ms(total),
    bytes,
    vercelId: header('x-vercel-id'),
    vercelCache: header('x-vercel-cache'),
  };
}

/** Nearest-rank percentile; null for an empty list. */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** One markdown row from all runs of a route. */
export function summarizeRoute(path, runs) {
  const [first, ...warm] = runs;
  const ttfb = warm.map((r) => r.ttfbMs);
  const server = warm.map((r) => r.serverMs);
  const statuses = [...new Set(runs.map((r) => r.status))].join('/');
  const region = (first.vercelId || '').split('::').slice(0, -1).join('→') || '—';
  const fmt = (v) => (v == null ? '—' : String(v));
  return `| \`${path}\` | ${statuses} | ${fmt(first.ttfbMs)} | ${fmt(percentile(ttfb, 50))} | ${fmt(percentile(ttfb, 95))} | ${fmt(percentile(server, 50))} | ${fmt(first.bytes)} | ${first.vercelCache || '—'} | ${region} |`;
}

export const TABLE_HEAD = [
  '| Route | HTTP | TTFB first (ms) | TTFB p50 (ms) | TTFB p95 (ms) | server p50 (ms) | bytes | x-vercel-cache | edge→fn |',
  '|---|---|---|---|---|---|---|---|---|',
];

function curl(url, bearer) {
  const args = ['-s', '-o', '/dev/null', '-D', '-', '-w', WRITE_OUT, '--max-time', '30', '-H', 'Cache-Control: no-cache'];
  if (bearer) args.push('-H', '@-'); // header read from stdin: the token never shows in `ps`
  args.push(url);
  return new Promise((resolve, reject) => {
    const child = execFile('curl', args, { maxBuffer: 1 << 20 }, (err, stdout) => {
      if (err && !stdout.includes(MARK)) reject(err);
      else resolve(parseCurlOutput(stdout));
    });
    if (bearer) child.stdin.end(`Authorization: Bearer ${bearer}\n`);
    else child.stdin.end();
  });
}

async function main() {
  const base = (process.env.PERF_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const runs = Math.max(2, Number(process.env.PERF_RUNS) || 6);
  const bearer = process.env.PERF_BEARER || '';
  const routes = process.env.PERF_ROUTES ? process.env.PERF_ROUTES.split(',').map((s) => s.trim()).filter(Boolean) : MAIN_ROUTES;

  console.log(`TTFB against ${base}, ${runs} runs/route (first + ${runs - 1} warm), ${bearer ? 'with' : 'without'} bearer, ${new Date().toISOString()}`);
  console.log('');
  for (const l of TABLE_HEAD) console.log(l);
  for (const path of routes) {
    const results = [];
    for (let i = 0; i < runs; i++) {
      try {
        results.push(await curl(`${base}${path}`, path.startsWith('/api/') ? bearer : ''));
      } catch (e) {
        console.log(`| \`${path}\` | request failed: ${String(e.message).split('\n')[0]} | | | | | | | |`);
        results.length = 0;
        break;
      }
    }
    if (results.length) console.log(summarizeRoute(path, results));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
