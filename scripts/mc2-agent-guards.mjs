// Pure guards for scripts/mc2-agent.mjs (Q-161). No I/O here, so they can be unit tested
// (src/__tests__/mc2AgentGuards.test.ts) without spawning git, gh or claude.

export const OWNER_OK_LABEL = 'mc2:owner-ok';

// ── 1. issue author allowlist ──
// MC2_AUTHORS: comma/space-separated GitHub logins; default "Ofergr15". Logins compare case-insensitively.
export function parseAuthors(env = 'Ofergr15') {
  const list = String(env ?? '').split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return new Set(list.length ? list : ['ofergr15']);
}
export function authorAllowed(issue, allowed) {
  const login = issue?.author?.login;
  return typeof login === 'string' && allowed.has(login.toLowerCase());
}

// ── 2. checkout-only file access for the spawned `claude -p` ──
// Claude Code permission rules: `//abs/path` is absolute, `~/` is home, `./` is the cwd.
// The session runs in `dontAsk` mode, so anything not allowed here is denied (no prompt in -p).
// Read rules also cover Grep/Glob; Edit rules also cover Write. Deny rules win over allow rules,
// so the deny list only names places outside the checkout (plus .env files inside it).
export function claudePermissionArgs(dir) {
  const root = String(dir).replace(/\/+$/, '');
  if (!root.startsWith('/')) throw new Error(`checkout dir must be absolute: ${dir}`);
  const abs = `/${root}/**`; // "//Users/x/repo/**"
  const allowed = [
    'Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)', 'Bash(npx tsc *)',
    'Bash(git add *)', 'Bash(git commit *)', 'Bash(git status*)', 'Bash(git diff*)', 'Bash(git log*)',
    `Read(${abs})`, 'Read(./**)', `Edit(${abs})`, 'Edit(./**)', `Write(${abs})`, 'Write(./**)',
  ];
  const outside = ['~/.ssh/**', '~/.aws/**', '~/.config/**', '~/.claude/**', '~/.gnupg/**', '~/.docker/**', '~/.npmrc', '~/.netrc', '~/.gitconfig', '~/.zshrc', '~/.zsh_history', '~/.bash_history', '~/Library/**', '~/work/**', '//etc/**', '//private/**', '//tmp/**', '//var/**', '//Volumes/**'];
  const denied = [
    ...outside.flatMap((p) => [`Read(${p})`, `Edit(${p})`, `Write(${p})`]),
    'Read(**/.env)', 'Read(**/.env.*)', 'Edit(**/.env)', 'Edit(**/.env.*)',
    'WebFetch', 'WebSearch',
  ];
  return ['--permission-mode', 'dontAsk', '--allowedTools', ...allowed, '--disallowedTools', ...denied];
}
export const CHECKOUT_ONLY_PROMPT = 'Read, search and edit ONLY files inside this checkout (the current directory). Never read, list or grep anything outside it: not your home directory, ~/.ssh, ~/.config, ~/.claude, other repos, /etc or /tmp; never read .env files. Such access is blocked anyway; do not try to work around it.';

// ── 3. secret scan of `git diff base..HEAD` ──
const SECRET_RULES = [
  ['private key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['sk- API key', /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Supabase service role value', /SUPABASE_SERVICE_ROLE[A-Z_]*["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{20,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];
const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
const ENV_FILE_OK = /(^|\/)\.env\.(example|sample|template|defaults?)$/;
export const redact = (s) => (s.length <= 6 ? '[redacted]' : `${s.slice(0, 4)}…[redacted ${s.length} chars]`);

// diff: unified diff text (`git diff base..HEAD`); addedFiles: `git diff --name-only --diff-filter=A` paths.
// Only added lines are scanned. Returns [{ file, line, kind, sample }] with sample redacted.
export function scanDiffForSecrets(diff, addedFiles = []) {
  const hits = [];
  for (const f of addedFiles) if (ENV_FILE.test(f) && !ENV_FILE_OK.test(f)) hits.push({ file: f, line: 0, kind: '.env file added', sample: '' });
  let file = null, line = 0;
  for (const raw of String(diff || '').split('\n')) {
    if (raw.startsWith('+++ ')) { file = raw === '+++ /dev/null' ? null : raw.slice(4).replace(/^b\//, ''); continue; }
    if (raw.startsWith('--- ')) continue;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { line = Number(h[1]); continue; }
    if (!file) continue;
    if (raw.startsWith('+')) {
      for (const [kind, re] of SECRET_RULES) {
        const m = re.exec(raw.slice(1));
        if (m) { hits.push({ file, line, kind, sample: redact(m[0]) }); break; }
      }
      line++;
    } else if (!raw.startsWith('-') && !raw.startsWith('\\')) line++;
  }
  return hits;
}
export const formatSecretHits = (hits) => hits.slice(0, 10).map((h) => `${h.file}${h.line ? `:${h.line}` : ''} (${h.kind}${h.sample ? `: ${h.sample}` : ''})`).join('; ') + (hits.length > 10 ? `; +${hits.length - 10} more` : '');

// ── 4. origin (public repo) pushes need the owner's label ──
export function pushGate(kind, labels) {
  if (kind !== 'origin') return { push: true };
  const names = (labels || []).map((l) => (typeof l === 'string' ? l : l?.name));
  return names.includes(OWNER_OK_LABEL) ? { push: true } : { push: false, reason: `needs ${OWNER_OK_LABEL}` };
}

// ── 5. only drop the local branch when the push actually happened ──
export function shouldDeleteLocalBranch(branch, res, protectedBranches) {
  return Boolean(branch) && !protectedBranches.has(branch) && Boolean(res?.sha);
}
