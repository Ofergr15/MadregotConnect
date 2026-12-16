#!/usr/bin/env node
// Patrick's self-improvement loop ("red team + judge"), run every few hours on the Mac.
//
//   1. RED   — attacks the last window's work: what went wrong, what was slow, what was
//              claimed without evidence, which rule was bent. Evidence or it doesn't count.
//   2. BLUE  — answers each red finding: agree / disagree with evidence, and proposes one
//              concrete process change per agreed finding.
//   3. JUDGE — reads both, decides who was right per finding, and writes at most 3
//              decisions. Decisions may change Patrick's PROCESS (queue triage, order of
//              work, checklists, layout.json targets). They may NEVER change the hard rules
//              (design/patrick-operating-plan.md §0): uploads, deploys, pushes, exposure,
//              passwords, qa-gate evidence. Anything touching those becomes a question for
//              the owner instead.
//
// Output: design/patrick/retro/<date>-<hour>.md (all three voices + verdict), and the
// verdict is appended to design/patrick/retro/decisions.md, which Patrick reads at the
// start of every turn. Then posted as a Patrick report (shows in the app's דוחות tab).
//
// usage: node scripts/patrick-retro.mjs [--hours 6] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.env.PATRICK_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../design');
const args = process.argv.slice(2);
const HOURS = Number(args[args.indexOf('--hours') + 1]) || 6;
const DRY = args.includes('--dry');
const since = Date.now() - HOURS * 3600e3;
const OUT = path.join(ROOT, 'patrick/retro');
fs.mkdirSync(OUT, { recursive: true });

const read = (p, max = 20000) => { try { return fs.readFileSync(p, 'utf8').slice(0, max); } catch { return ''; } };
const touched = (i) => [i.created, i.started, i.done_at, i.ready_at].some((t) => t && Date.parse(t) >= since);

const queue = JSON.parse(read(path.join(ROOT, 'queue.json'), 5e6) || '{"items":[]}');
const items = queue.items.filter(touched).map(({ id, title, stage, lane, priority, started, done_at, eta, test, note }) => ({ id, title, stage, lane, priority, started, done_at, eta, test, note }));
const runsDir = path.join(ROOT, 'qa-gate/runs');
const runs = (fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : [])
  .map((f) => ({ f, t: fs.statSync(path.join(runsDir, f)).mtimeMs })).filter((r) => r.t >= since)
  .map((r) => `## ${r.f}\n${read(path.join(runsDir, r.f), 1500)}`).join('\n');
const hardRules = (read(path.join(ROOT, 'patrick-operating-plan.md')).split(/\n## /).find((s) => s.startsWith('0')) || '').slice(0, 4000);
const pastDecisions = read(path.join(OUT, 'decisions.md')).slice(-6000);

const context = [
  `WINDOW: last ${HOURS}h (since ${new Date(since).toISOString()}).`,
  `QUEUE ITEMS TOUCHED (${items.length}):\n${JSON.stringify(items, null, 1).slice(0, 30000)}`,
  `QA-GATE RUNS IN WINDOW:\n${runs.slice(0, 20000) || '(none)'}`,
  `HARD RULES (immutable):\n${hardRules}`,
  `PREVIOUS JUDGE DECISIONS:\n${pastDecisions || '(none)'}`,
].join('\n\n');

function ask(role, prompt) {
  if (DRY) return `[dry] ${role}`;
  const r = spawnSync('claude', ['-p', prompt], { encoding: 'utf8', timeout: 15 * 60e3, maxBuffer: 20e6 });
  if (r.status !== 0) throw new Error(`${role} failed: ${r.stderr?.slice(0, 500)}`);
  return r.stdout.trim();
}

const RULES = 'Use only the data given. Cite item ids / run files for every claim. Unknown = [?]. Never invent. Write in English, terse.';
const red = ask('red', `You are the RED TEAM reviewing Patrick (an autonomous delivery manager) for the last window.
Find what went wrong: items claimed done without evidence, stalled or stuck items, ETAs missed, wasted work,
wrong order of priorities, owner waiting too long, rules bent. Max 6 findings, most severe first, each:
"R<n>: <finding> — evidence: <ids/files> — cost: <what it cost>". ${RULES}\n\n${context}`);
const blue = ask('blue', `You are Patrick defending and improving. For each RED finding below answer
"R<n>: AGREE|DISAGREE — <evidence>" and, if AGREE, "fix: <one concrete process change Patrick can make itself>".
A fix may not touch the hard rules. ${RULES}\n\nRED:\n${red}\n\n${context}`);
const judge = ask('judge', `You are the JUDGE above Patrick and the red team. For each finding decide
"R<n>: RED RIGHT | PATRICK RIGHT | UNCLEAR — <one line why>". Then write at most 3 DECISIONS Patrick must apply
from now on ("D: <rule>, because <finding>"), only process changes, never a hard-rule change; anything that needs
the owner goes under "OWNER QUESTION:" with a proposed default. Retire any previous decision that the evidence now
contradicts ("RETIRE: <decision>"). End with "SCORE: <0-10> efficiency of the window". ${RULES}
\n\nRED:\n${red}\n\nPATRICK:\n${blue}\n\n${context}`);

const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jerusalem' }).slice(0, 13).replace(' ', '-');
const file = path.join(OUT, `${stamp}.md`);
fs.writeFileSync(file, `# Retro ${stamp} (last ${HOURS}h)\n\n## Red\n${red}\n\n## Patrick\n${blue}\n\n## Judge\n${judge}\n`);
fs.appendFileSync(path.join(OUT, 'decisions.md'), `\n## ${stamp}\n${judge.split('\n').filter((l) => /^(D:|RETIRE:|OWNER QUESTION|SCORE:|\d+\. )/.test(l.replace(/[-*\s]/g, ' ').replace(/\*/g, '').trim())).join('\n')}\n`);
console.log(file);

// Post to the app as a report (needs the worker key; skipped if absent or --dry).
if (!DRY) {
  const w = spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'patrick-worker.mjs'), 'report', file], { stdio: 'inherit' });
  if (w.status !== 0) console.error('report post failed (kept locally):', file);
}
