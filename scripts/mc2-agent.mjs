#!/usr/bin/env node
// Second computer ("מחשב 2") agent — runs on the SECOND computer, in its own checkout.
//
// Polls the private repo's issues every 60 s, claims ONE `mc2:todo` task, runs Claude Code on a fresh
// branch, runs the repo checks, pushes the branch, reports back on the issue. One task at a time.
//
// ── SAFETY ─────────────────────────────────────────────────────────────────────
// - NEVER merges a PR, never pushes to main/master, never force-pushes, never pushes to a branch that
//   already exists on the remote (stacked PRs were lost that way once).
// - Never touches .github/workflows (the token has no workflow scope) and never sends ios/ to the
//   public origin: either one fails the task instead of pushing.
// - No iOS build or simulator here (no Xcode on this machine).
// - The brief is handed to `claude -p` as an argv string; this script never runs it through a shell.
// ───────────────────────────────────────────────────────────────────────────────
//
//   node scripts/mc2-agent.mjs run        loop: heartbeat every 60 s, claim + do one task at a time
//   node scripts/mc2-agent.mjs once       one claim attempt (then exit)
//   node scripts/mc2-agent.mjs beat       write one heartbeat and exit
// Env: MC2_REPO (default Ofergr15/MadregotConnect-native), MC2_DIR (checkout, default: this repo),
//      MC2_ID (agent name, default hostname), MC2_CLAUDE (claude binary, default `claude`),
//      MC2_TASK_TIMEOUT_MIN (default 90).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { REPO, gh, metaOf, metaBlock } from './patrick-bus.mjs';

const DIR = process.env.MC2_DIR || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ID = process.env.MC2_ID || os.hostname();
const CLAUDE = process.env.MC2_CLAUDE || 'claude';
const TASK_MS = Number(process.env.MC2_TASK_TIMEOUT_MIN || 90) * 60e3;
const REMOTES = { native: ['mc2-native', `https://github.com/${REPO}.git`], origin: ['mc2-origin', 'https://github.com/Ofergr15/MadregotConnect.git'] };
const PROTECTED = new Set(['main', 'master', 'native-ios']);
const log = (...x) => console.log(new Date().toISOString(), ...x);

// ── process helpers (async, so the heartbeat keeps beating during a long run) ──
function run(cmd, args, { timeout = 20 * 60e3, input } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: DIR, env: process.env, detached: true });
    const killTree = (sig) => { try { process.kill(-p.pid, sig); } catch {} };
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; if (out.length > 4e6) out = out.slice(-2e6); });
    p.stderr.on('data', (d) => { err += d; if (err.length > 4e6) err = err.slice(-2e6); });
    const t = setTimeout(() => { killTree('SIGTERM'); setTimeout(() => killTree('SIGKILL'), 10e3); }, timeout);
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: err + e.message }); });
    p.on('close', (code, sig) => { clearTimeout(t); killTree('SIGKILL'); /* reap vitest/next/tsc children left behind */ resolve({ code: sig ? -1 : code, out, err: sig ? err + `\nkilled by ${sig} (timeout?)` : err }); });
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}
const git = (...a) => spawnSync('git', a, { cwd: DIR, encoding: 'utf8', maxBuffer: 16e6 });
const gitOk = (...a) => { const r = git(...a); if (r.status !== 0) throw new Error(`git ${a[0]}: ${(r.stderr || '').trim().slice(0, 300)}`); return r.stdout.trim(); };

// ── heartbeat ──
let hbIssue = null;
let current = null; // { issue, title }
function beat(state) {
  try {
    if (!hbIssue) {
      const l = JSON.parse(gh(['issue', 'list', '-R', REPO, '--label', 'mc2:heartbeat', '--state', 'open', '--json', 'number']));
      if (!l.length) { log('no heartbeat issue — run `node scripts/patrick-bus.mjs init` on the Mac'); return; }
      hbIssue = l[0].number;
    }
    const meta = { ts: new Date().toISOString(), state: state || (current ? 'working' : 'idle'), task: current, host: ID, freeDiskGB: freeDiskGB() };
    gh(['issue', 'edit', String(hbIssue), '-R', REPO, '--body-file', '-'], `${metaBlock(meta, 'mc2-heartbeat')}\nThe second computer's agent edits this body every minute. Do not close.\n\nLast beat: ${meta.ts} · ${meta.state}${current ? ` · #${current.issue}` : ''}`);
  } catch (e) { log('heartbeat failed:', e.message); }
}
function freeDiskGB() {
  try { const s = fs.statfsSync(DIR); return Math.round((s.bavail * s.bsize) / 1e8) / 10; } catch { return null; }
}

// ── claim: label swap + a claim comment; the earliest claim comment after the swap wins ──
function claimNext() {
  const todo = JSON.parse(gh(['issue', 'list', '-R', REPO, '--label', 'mc2:todo', '--state', 'open', '--limit', '20', '--json', 'number,title,body,createdAt']));
  todo.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const i of todo) {
    const meta = metaOf(i.body);
    if (!meta) continue;
    const nonce = crypto.randomBytes(6).toString('hex');
    gh(['issue', 'edit', String(i.number), '-R', REPO, '--add-label', 'mc2:doing', '--remove-label', 'mc2:todo']);
    gh(['issue', 'comment', String(i.number), '-R', REPO, '--body-file', '-'], `${metaBlock({ by: ID, nonce, at: new Date().toISOString() }, 'mc2-claim')}\nClaimed by ${ID}.`);
    const comments = JSON.parse(gh(['issue', 'view', String(i.number), '-R', REPO, '--json', 'comments'])).comments;
    const first = comments.map((c) => metaOf(c.body, 'mc2-claim')).find(Boolean);
    if (first?.nonce === nonce) return { ...i, meta };
    log(`#${i.number} claimed first by ${first?.by}; skipping`);
  }
  return null;
}

function ensureRemote(kind) {
  const [name, url] = REMOTES[kind];
  const have = git('remote', 'get-url', name);
  if (have.status !== 0) gitOk('remote', 'add', name, url);
  else if (have.stdout.trim() !== url) gitOk('remote', 'set-url', name, url);
  return name;
}

const SAFE_REF = /^[A-Za-z0-9._/-]{3,100}$/;
async function doTask(task) {
  const { meta } = task;
  const res = { ok: false, branch: meta.branch, base: meta.base, remote: null, sha: null, checks: {}, error: null, by: ID };
  try {
    if (!SAFE_REF.test(meta.branch) || meta.branch.startsWith('-') || PROTECTED.has(meta.branch)) throw new Error(`refusing branch name ${meta.branch}`);
    if (!SAFE_REF.test(meta.base) || meta.base.startsWith('-')) throw new Error(`bad base ${meta.base}`);
    const kind = meta.push === 'origin' ? 'origin' : 'native';
    const remote = ensureRemote(kind);
    res.remote = kind === 'origin' ? 'origin' : 'native-private';
    if (gitOk('status', '--porcelain')) throw new Error('checkout is dirty — clean it by hand (nothing was changed)');
    gitOk('fetch', '--quiet', remote, `+refs/heads/${meta.base}:refs/remotes/${remote}/${meta.base}`);
    if (gitOk('ls-remote', '--heads', remote, `refs/heads/${meta.branch}`)) throw new Error(`branch ${meta.branch} already exists on ${res.remote} — refusing to touch it; send a new branch name`);
    gitOk('switch', '--quiet', '-C', meta.branch, `${remote}/${meta.base}`);
    const baseSha = gitOk('rev-parse', 'HEAD');

    const prompt = [
      `You are the second computer's coding agent for the Madregot repo. Work ONLY in this checkout, on the current branch \`${meta.branch}\` (already created from ${meta.base}).`,
      'Do the task below completely. Commit your work with clear messages (git add/commit are fine).',
      'Do NOT push, do NOT merge, do NOT open or merge PRs, do NOT switch branches, do NOT edit .github/workflows.',
      'Do NOT run iOS builds, xcodebuild or simulators (none exist here). You may run npm run typecheck / npm test / npm run lint.',
      meta.push === 'origin' ? 'This branch goes to the PUBLIC repo: do not touch ios/ or anything native-only.' : '',
      'If the brief needs something you cannot see (a file only on the owner\'s Mac), stop and say exactly what is missing in your final message.',
      '', '--- TASK (issue #' + task.number + ': ' + task.title + ') ---', task.body,
    ].filter(Boolean).join('\n');
    const c = await run(CLAUDE, ['-p', prompt, '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)', 'Bash(npx tsc *)', 'Bash(git add *)', 'Bash(git commit *)', 'Bash(git status*)', 'Bash(git diff*)', 'Bash(git log*)', 'Read', 'Edit', 'Write', 'Grep', 'Glob'], { timeout: TASK_MS });
    res.claudeSummary = (c.out || '').trim().slice(-1500);
    if (c.code !== 0) throw new Error(`claude exited ${c.code}: ${(c.err || '').trim().slice(-400)}`);

    if (gitOk('status', '--porcelain')) { gitOk('add', '-A'); gitOk('commit', '--quiet', '-m', `mc2: ${task.title.replace(/^\[mc2\]\s*/, '')} (#${task.number})`); }
    if (gitOk('rev-parse', 'HEAD') === baseSha) throw new Error('no changes were made');
    const changed = gitOk('diff', '--name-only', `${baseSha}..HEAD`).split('\n').filter(Boolean);
    if (changed.some((f) => f.startsWith('.github/workflows/'))) throw new Error('the change touches .github/workflows — not pushed (no workflow scope)');
    if (kind === 'origin' && changed.some((f) => f.startsWith('ios/'))) throw new Error('the change touches ios/ but was meant for the public origin — not pushed');

    const checks = Array.isArray(meta.checks) ? meta.checks : ['typecheck', 'test', 'lint'];
    // Reinstall whenever package-lock.json differs from the one node_modules was built from:
    // a checkout that only installs when node_modules is missing runs every later branch on
    // stale packages, which failed 10 of 10 mc2 runs with ERR_MODULE_NOT_FOUND (16.12).
    if (checks.length) {
      const lock = path.join(DIR, 'package-lock.json');
      const stamp = path.join(DIR, 'node_modules', '.mc2-lock-sha');
      const want = fs.existsSync(lock) ? crypto.createHash('sha256').update(fs.readFileSync(lock)).digest('hex') : '';
      const have = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
      if (!fs.existsSync(path.join(DIR, 'node_modules')) || want !== have) {
        const ci = await run('npm', ['ci', '--no-audit', '--no-fund'], { timeout: 20 * 60e3 });
        if (ci.code !== 0) res.checks.install = 'fail';
        else fs.writeFileSync(stamp, want);
      }
    }
    for (const k of checks) {
      if (!['typecheck', 'test', 'lint'].includes(k)) { res.checks[k] = 'skipped'; continue; }
      const r = await run('npm', ['run', k], { timeout: 30 * 60e3 });
      res.checks[k] = r.code === 0 ? 'pass' : 'fail';
      if (r.code !== 0) res.checkTail = `${k}: ${(r.out + r.err).trim().slice(-800)}`;
    }

    gitOk('push', '--quiet', remote, `HEAD:refs/heads/${meta.branch}`); // no --force, ever
    res.sha = gitOk('rev-parse', 'HEAD');
    res.files = changed.length;
    const failed = Object.entries(res.checks).filter(([, v]) => v === 'fail').map(([k]) => k);
    if (failed.length) res.error = `pushed, but checks failed: ${failed.join(', ')}`;
    res.ok = failed.length === 0;
  } catch (e) {
    res.error = String(e.message || e).slice(0, 800);
  }
  // Leave the checkout clean for the next task without touching the pushed branch.
  if (git('status', '--porcelain').stdout.trim()) { git('reset', '--quiet', '--hard'); git('clean', '-fdq'); }
  cleanupAfterTask(meta.branch);
  return res;
}

// Memory/disk hygiene after every task (Ofer 17.12: computer 2 was slowing down).
// The local branch is already pushed, so dropping it loses nothing; build caches regenerate on demand.
function cleanupAfterTask(branch) {
  try {
    git('switch', '--quiet', '--detach');
    if (branch && !PROTECTED.has(branch)) git('branch', '-D', branch);
    for (const d of ['.next', 'node_modules/.cache', 'node_modules/.vite', 'coverage', '.turbo']) fs.rmSync(path.join(DIR, d), { recursive: true, force: true });
    git('gc', '--auto', '--quiet');
    log('cleanup: done', branch || '');
  } catch (e) { log('cleanup: skipped', String(e.message || e).slice(0, 200)); }
}

function report(task, res) {
  const lines = [
    metaBlock({ ok: res.ok, branch: res.branch, sha: res.sha, remote: res.remote, checks: res.checks, error: res.error, by: res.by, at: new Date().toISOString() }, 'mc2-result'),
    res.ok ? `✅ Done on **${res.by}**` : `❌ Failed on **${res.by}**`,
    `- Branch: \`${res.branch}\`${res.sha ? ` @ \`${res.sha}\` on ${res.remote}` : ' (not pushed)'}`,
    `- Checks: ${Object.entries(res.checks).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none run'}`,
    res.error ? `- Error: ${res.error}` : '',
    res.checkTail ? `\n<details><summary>check output</summary>\n\n\`\`\`\n${res.checkTail}\n\`\`\`\n</details>` : '',
    res.claudeSummary ? `\n<details><summary>agent summary</summary>\n\n${res.claudeSummary}\n</details>` : '',
  ].filter(Boolean).join('\n');
  gh(['issue', 'comment', String(task.number), '-R', REPO, '--body-file', '-'], lines);
  gh(['issue', 'edit', String(task.number), '-R', REPO, '--add-label', res.ok ? 'mc2:done' : 'mc2:failed', '--remove-label', 'mc2:doing']);
}

async function once() {
  const task = claimNext();
  if (!task) return false;
  current = { issue: task.number, title: task.title.replace(/^\[mc2\]\s*/, ''), since: new Date().toISOString() };
  log(`claimed #${task.number} ${task.title}`);
  beat('working');
  const timer = setInterval(() => beat('working'), 60e3);
  try {
    const res = await doTask(task);
    report(task, res);
    log(`#${task.number} ${res.ok ? 'done' : 'failed'} ${res.error || ''}`);
  } finally { clearInterval(timer); current = null; beat('idle'); }
  return true;
}

const cmd = process.argv[2];
if (cmd === 'beat') beat();
else if (cmd === 'once') { beat(); await once(); }
else if (cmd === 'run') {
  log(`mc2 agent ${ID} on ${REPO}, checkout ${DIR}`);
  let stop = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop = true; log('stopping after the current step'); if (!current) process.exit(0); });
  while (!stop) {
    beat();
    try { await once(); } catch (e) { log('loop error:', e.message); }
    if (!stop) await new Promise((r) => setTimeout(r, 60e3));
  }
} else { console.error('usage: run|once|beat'); process.exit(2); }
