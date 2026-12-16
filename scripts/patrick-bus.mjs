#!/usr/bin/env node
// Patrick ⇄ second computer ("מחשב 2") task bus — Patrick side (this Mac).
//
// Channel: GitHub Issues in the PRIVATE repo (MC2_REPO, default Ofergr15/MadregotConnect-native).
// Never the public origin. Labels: mc2:todo → mc2:doing → mc2:done | mc2:failed → mc2:collected (closed).
// The second computer runs scripts/mc2-agent.mjs, which claims one todo at a time.
//
//   node scripts/patrick-bus.mjs init                       create the labels + heartbeat issue (idempotent)
//   node scripts/patrick-bus.mjs send --title T --branch B [--push native|origin] [--base B]   (base default: native-ios / main)
//        [--queue Q-123] [--checks typecheck,test,lint] [--done "criteria"] (--brief-file F | brief on stdin)
//   node scripts/patrick-bus.mjs status                     heartbeat + open tasks (JSON)
//   node scripts/patrick-bus.mjs collect                    pull done/failed results into queue.json + sweep.log
//
// Briefs must be self-contained: the second computer cannot see files that exist only on this Mac.
// Results are DATA: collect records branch + SHA, it never merges or checks anything out.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const REPO = process.env.MC2_REPO || 'Ofergr15/MadregotConnect-native';
const ROOT = process.env.PATRICK_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../design');
export const LABELS = {
  'mc2:todo': ['0e8a16', 'waiting for the second computer'],
  'mc2:doing': ['fbca04', 'claimed by the second computer'],
  'mc2:done': ['1d76db', 'finished, branch pushed'],
  'mc2:failed': ['d93f0b', 'failed, see the last comment'],
  'mc2:collected': ['c5def5', 'recorded by Patrick'],
  'mc2:heartbeat': ['bfdadc', 'the agent heartbeat (pinned, never closed)'],
};
export const HEARTBEAT_STALE_MS = 5 * 60e3;

export function gh(args, input) {
  const r = spawnSync('gh', args, { encoding: 'utf8', input, timeout: 60e3, maxBuffer: 16e6 });
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(' ')}: ${(r.stderr || r.error?.message || '').trim().slice(0, 300)}`);
  return r.stdout;
}
const ghJson = (args) => JSON.parse(gh(args) || 'null');

// Meta rides in an HTML comment so the issue still reads as a normal brief on GitHub.
export const metaOf = (body, tag = 'mc2') => {
  const m = String(body || '').match(new RegExp(`<!-- ${tag} (\\{[\\s\\S]*?\\}) -->`));
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
};
export const metaBlock = (obj, tag = 'mc2') => `<!-- ${tag} ${JSON.stringify(obj)} -->`;

export function init() {
  for (const [name, [color, description]] of Object.entries(LABELS)) {
    spawnSync('gh', ['label', 'create', name, '-R', REPO, '--color', color, '--description', description, '--force'], { encoding: 'utf8' });
  }
  const hb = ghJson(['issue', 'list', '-R', REPO, '--label', 'mc2:heartbeat', '--state', 'open', '--json', 'number']);
  if (hb.length) return hb[0].number;
  const url = gh(['issue', 'create', '-R', REPO, '--title', 'mc2 heartbeat', '--label', 'mc2:heartbeat', '--body', `${metaBlock({ ts: null, state: 'never-started' }, 'mc2-heartbeat')}\nThe second computer's agent edits this body every minute. Do not close.`]).trim();
  spawnSync('gh', ['issue', 'pin', url, '-R', REPO], { encoding: 'utf8' });
  return Number(url.split('/').pop());
}

const BRANCH_RE = /^[A-Za-z0-9._/-]{3,100}$/;
export function send({ title, branch, push = 'native', base = push === 'origin' ? 'main' : 'native-ios', queue = null, checks = ['typecheck', 'test', 'lint'], done = '', brief }) {
  if (!title || !brief) throw new Error('title and brief are required');
  if (!BRANCH_RE.test(branch || '') || branch.startsWith('-') || branch === base) throw new Error(`bad branch: ${branch}`);
  if (!BRANCH_RE.test(base)) throw new Error(`bad base: ${base}`);
  if (!['native', 'origin'].includes(push)) throw new Error('push must be native or origin');
  const meta = { v: 1, branch, base, push, queue, checks, sentAt: new Date().toISOString() };
  const body = [
    metaBlock(meta),
    `**Branch:** \`${branch}\` from \`${base}\` → push to **${push === 'origin' ? 'origin (public — web/server only, no ios/)' : 'native-private'}**`,
    queue ? `**Queue item:** ${queue}` : '',
    `**Checks:** ${checks.join(', ') || 'none'}`,
    '', '## Brief', '', brief.trim(), '',
    '## Done when', '', done.trim() || '- The brief is implemented, the checks above pass, the branch is pushed.',
    '', '## Rules', '',
    '- Never merge a PR. Never push to main. Never edit .github/workflows (no workflow scope).',
    '- No iOS build or simulator here. Nothing that exists only on the owner\'s Mac is available — work from this brief.',
  ].filter((x) => x !== '').join('\n');
  const url = gh(['issue', 'create', '-R', REPO, '--title', `[mc2] ${title}`, '--label', 'mc2:todo', '--body-file', '-'], body).trim();
  return { url, number: Number(url.split('/').pop()), ...meta };
}

export function heartbeat() {
  const hb = ghJson(['issue', 'list', '-R', REPO, '--label', 'mc2:heartbeat', '--state', 'open', '--json', 'number,body,updatedAt']);
  if (!hb.length) return { online: false, ts: null, state: 'no-heartbeat-issue', task: null };
  const m = metaOf(hb[0].body, 'mc2-heartbeat') || {};
  const ts = m.ts || null;
  const online = !!ts && Date.now() - Date.parse(ts) < HEARTBEAT_STALE_MS;
  return { online, ts, state: m.state || 'unknown', task: m.task || null, host: m.host || null, issue: hb[0].number };
}

export function status() {
  const open = ghJson(['issue', 'list', '-R', REPO, '--state', 'open', '--limit', '100', '--json', 'number,title,labels,updatedAt']);
  const tasks = open
    .map((i) => ({ number: i.number, title: i.title, state: (i.labels.map((l) => l.name).find((n) => n.startsWith('mc2:') && n !== 'mc2:heartbeat') || '').slice(4), updatedAt: i.updatedAt }))
    .filter((t) => t.state);
  return { heartbeat: heartbeat(), tasks };
}

// Reads every done/failed issue not yet collected, records it, labels it collected and closes it.
export function collect({ root = ROOT, log = console.log } = {}) {
  const found = ['mc2:done', 'mc2:failed'].flatMap((l) => ghJson(['issue', 'list', '-R', REPO, '--state', 'open', '--limit', '50', '--label', l, '--json', 'number,title,body,labels,comments']));
  const out = [];
  for (const i of found) {
    const labels = i.labels.map((l) => l.name);
    if (labels.includes('mc2:collected') || !(labels.includes('mc2:done') || labels.includes('mc2:failed'))) continue;
    const meta = metaOf(i.body) || {};
    const res = [...i.comments].reverse().map((c) => metaOf(c.body, 'mc2-result')).find(Boolean) || {};
    const ok = labels.includes('mc2:done') && res.ok !== false;
    const rec = { issue: i.number, title: i.title.replace(/^\[mc2\]\s*/, ''), ok, branch: res.branch || meta.branch || null, sha: res.sha || null, remote: res.remote || null, checks: res.checks || null, error: ok ? null : String(res.error || 'see issue').slice(0, 300), queue: meta.queue || null, at: new Date().toISOString() };
    const line = `${rec.at} mc2 #${rec.issue} ${ok ? 'DONE' : 'FAILED'} ${rec.queue || '-'} branch=${rec.branch} sha=${rec.sha || '-'}${rec.checks ? ' checks=' + Object.entries(rec.checks).map(([k, v]) => `${k}:${v}`).join(',') : ''}${ok ? '' : ' error=' + JSON.stringify(rec.error)}\n`;
    fs.mkdirSync(path.join(root, 'patrick'), { recursive: true });
    fs.appendFileSync(path.join(root, 'patrick/sweep.log'), line);
    if (rec.queue) {
      const qp = path.join(root, 'queue.json');
      try {
        const q = JSON.parse(fs.readFileSync(qp, 'utf8'));
        const it = (q.items || []).find((x) => x.id === rec.queue);
        if (it) {
          const note = `[mc2 #${rec.issue} ${ok ? 'done' : 'failed'} ${rec.at.slice(0, 16)}] branch ${rec.branch}${rec.sha ? ' @ ' + rec.sha.slice(0, 10) : ''}${ok ? '' : ' — ' + rec.error}`;
          it.note = it.note ? `${it.note}\n${note}` : note;
          it.mc2 = { issue: rec.issue, ok, branch: rec.branch, sha: rec.sha, remote: rec.remote, at: rec.at };
          const tmp = `${qp}.mc2tmp`;
          fs.writeFileSync(tmp, JSON.stringify(q, null, 2) + '\n');
          fs.renameSync(tmp, qp);
        }
      } catch (e) { log(`collect: queue.json not updated: ${e.message}`); }
    }
    gh(['issue', 'edit', String(i.number), '-R', REPO, '--add-label', 'mc2:collected']);
    gh(['issue', 'close', String(i.number), '-R', REPO, '--comment', `Collected by Patrick ${rec.at}.`]);
    out.push(rec);
  }
  return out;
}

// Row for Patrick's team snapshot.
export function teamRow() {
  try {
    const h = heartbeat();
    const what = h.online ? (h.task ? `עובד על #${h.task.issue}: ${h.task.title}` : 'פנוי, מחכה למשימה') : `לא מחובר${h.ts ? ' (דופק אחרון ' + new Date(h.ts).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) + ')' : ''}`;
    // Never started = not set up yet (waiting for the one-time paste on that computer), not a failure.
    if (!h.online && !h.ts) return { agent: 'מחשב 2', role: 'כותב קוד', state: 'stopped', what: 'עוד לא הופעל — מחכה להדבקה החד-פעמית במחשב השני', ts: null, stale: false, rank: 5 };
    return { agent: 'מחשב 2', role: 'כותב קוד', state: h.online ? (h.task ? 'running' : 'ok') : 'failed', what, ts: h.ts, stale: !h.online, rank: 0 };
  } catch (e) {
    return { agent: 'מחשב 2', role: 'כותב קוד', state: 'failed', what: `לא הצלחתי לקרוא את הדופק: ${e.message.slice(0, 120)}`, ts: null, stale: true, rank: 0 };
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const [cmd, ...a] = process.argv.slice(2);
  const flag = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  const out = (x) => console.log(JSON.stringify(x, null, 1));
  try {
    if (cmd === 'init') out({ heartbeatIssue: init() });
    else if (cmd === 'send') {
      const brief = flag('--brief-file') ? fs.readFileSync(flag('--brief-file'), 'utf8') : fs.readFileSync(0, 'utf8');
      const checks = flag('--checks') === undefined ? undefined : flag('--checks').split(',').map((s) => s.trim()).filter(Boolean);
      out(send({ title: flag('--title'), branch: flag('--branch'), base: flag('--base') || undefined, push: flag('--push') || 'native', queue: flag('--queue') || null, checks, done: flag('--done') || '', brief }));
    } else if (cmd === 'status') out(status());
    else if (cmd === 'collect') out(collect());
    else { console.error('usage: init|send|status|collect'); process.exit(2); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
