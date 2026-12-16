#!/usr/bin/env node
// Every agent reports to Patrick through this one line. It appends one JSON row to
// design/patrick/reports.jsonl; the Patrick worker reads that feed into the live board
// (team status, today's counts). Local file only — nothing is sent anywhere from here.
//
//   node scripts/patrick-report.mjs <agent> <kind> [--item Q-123] [--text "what happened"]
//   kinds: started | progress | done | failed | bug-found | pr-opened
//
// Env: PATRICK_ROOT (default <repo>/design).
import fs from 'node:fs';
import path from 'node:path';

export const KINDS = ['started', 'progress', 'done', 'failed', 'bug-found', 'pr-opened'];
const ROOT = process.env.PATRICK_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../design');
const FEED = path.join(ROOT, 'patrick/reports.jsonl');

const [agent, kind, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
if (!agent || !KINDS.includes(kind)) {
  console.error(`usage: patrick-report.mjs <agent> <${KINDS.join('|')}> [--item Q-123] [--text "..."]`);
  process.exit(2);
}
const row = {
  ts: new Date().toISOString(),
  agent: String(agent).slice(0, 60),
  kind,
  item: flag('item') ? String(flag('item')).slice(0, 40) : null,
  text: flag('text') ? String(flag('text')).replace(/\s+/g, ' ').slice(0, 400) : null,
};
fs.mkdirSync(path.dirname(FEED), { recursive: true });
fs.appendFileSync(FEED, JSON.stringify(row) + '\n');
console.log('reported', row.agent, row.kind, row.item || '');
