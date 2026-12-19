import { describe, expect, it } from 'vitest';
import {
  authorAllowed, claudePermissionArgs, formatSecretHits, parseAuthors, pushGate, redact, scanDiffForSecrets,
  shouldDeleteLocalBranch, OWNER_OK_LABEL,
} from '../../scripts/mc2-agent-guards.mjs';

// Q-161: guards for scripts/mc2-agent.mjs. Fake secrets are built by concatenation so this file
// never contains a literal token-shaped string (keeps GitHub push protection and the scanner quiet).

describe('author allowlist', () => {
  it('defaults to Ofergr15, case-insensitive', () => {
    const a = parseAuthors(undefined);
    expect(authorAllowed({ author: { login: 'Ofergr15' } }, a)).toBe(true);
    expect(authorAllowed({ author: { login: 'ofergr15' } }, a)).toBe(true);
    expect(authorAllowed({ author: { login: 'someone-else' } }, a)).toBe(false);
  });
  it('empty env falls back to the default', () => {
    expect([...parseAuthors('')]).toEqual(['ofergr15']);
    expect([...parseAuthors(' , ')]).toEqual(['ofergr15']);
  });
  it('accepts a comma/space list', () => {
    const a = parseAuthors('Ofergr15, bot-two  third');
    expect(authorAllowed({ author: { login: 'BOT-TWO' } }, a)).toBe(true);
    expect(authorAllowed({ author: { login: 'third' } }, a)).toBe(true);
    expect(authorAllowed({ author: { login: 'fourth' } }, a)).toBe(false);
  });
  it('rejects issues without an author', () => {
    const a = parseAuthors('Ofergr15');
    expect(authorAllowed({}, a)).toBe(false);
    expect(authorAllowed({ author: null }, a)).toBe(false);
    expect(authorAllowed(null, a)).toBe(false);
  });
});

describe('claude permission args', () => {
  const args = claudePermissionArgs('/Users/me/code/repo/');
  const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'));
  const denied = args.slice(args.indexOf('--disallowedTools') + 1);
  it('runs in dontAsk mode so unlisted access is denied', () => {
    expect(args.slice(0, 2)).toEqual(['--permission-mode', 'dontAsk']);
    expect(args).not.toContain('--add-dir');
  });
  it('allows file tools only inside the checkout', () => {
    expect(allowed).toContain('Read(//Users/me/code/repo/**)');
    expect(allowed).toContain('Edit(//Users/me/code/repo/**)');
    for (const t of ['Read', 'Edit', 'Write', 'Grep', 'Glob']) expect(allowed).not.toContain(t); // no bare (unscoped) file tools
    expect(allowed.filter((r) => /^(Read|Edit|Write)\(/.test(r)).every((r) => r.includes('/Users/me/code/repo/**') || r.includes('(./**)'))).toBe(true);
  });
  it('denies secrets outside the checkout and .env files', () => {
    for (const r of ['Read(~/.ssh/**)', 'Read(~/.claude/**)', 'Read(//etc/**)', 'Read(**/.env)', 'Read(**/.env.*)', 'Edit(~/.config/**)']) expect(denied).toContain(r);
  });
  it('refuses a relative dir', () => {
    expect(() => claudePermissionArgs('code/repo')).toThrow(/absolute/);
  });
});

describe('secret scanner', () => {
  const diffOf = (file: string, added: string[], start = 10) => [
    `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -${start},2 +${start},${added.length + 2} @@`,
    ' context one', ...added.map((l) => `+${l}`), ' context two',
  ].join('\n');
  const gh = 'gh' + 'p_' + 'A1b2C3d4'.repeat(5);
  const aws = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
  const sk = 's' + 'k-ant-' + 'x'.repeat(30);
  const jwt = ['ey' + 'J' + 'hbGciOiJIUzI1NiJ9', 'ey' + 'J' + 'yb2xlIjoic2VydmljZSJ9', 'abcdefghijklmnop'].join('.');

  it('finds token shapes with file:line and redacts the value', () => {
    const hits = scanDiffForSecrets(diffOf('src/a.ts', ['const ok = 1;', `const t = "${gh}";`]));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ file: 'src/a.ts', line: 12, kind: 'GitHub token' });
    expect(hits[0].sample).not.toContain(gh);
    expect(formatSecretHits(hits)).toMatch(/^src\/a\.ts:12 \(GitHub token: ghp_…\[redacted/);
    expect(formatSecretHits(hits)).not.toContain(gh);
  });
  it.each([
    ['AWS access key', aws],
    ['sk- API key', sk],
    ['JWT', jwt],
    ['GitHub fine-grained token', 'github' + '_pat_' + 'Z'.repeat(40)],
    ['Slack token', 'xo' + 'xb-' + '1234567890-abcdef'],
    ['private key', '-----BEGIN ' + 'RSA PRIVATE KEY-----'],
    ['Supabase service role value', 'SUPABASE_SERVICE_ROLE_KEY=' + 'q'.repeat(40)],
  ])('detects %s', (kind, value) => {
    expect(scanDiffForSecrets(diffOf('x.txt', [value]))[0]?.kind).toBe(kind);
  });
  it('ignores removed lines, context and env-var references', () => {
    const diff = [
      '--- a/s.ts', '+++ b/s.ts', '@@ -1,3 +1,2 @@', `-const old = "${gh}";`, ` // ${aws} in context`,
      '+const key = process.env.SUPABASE_SERVICE_ROLE_KEY;',
    ].join('\n');
    expect(scanDiffForSecrets(diff)).toEqual([]);
  });
  it('tracks line numbers across hunks and files', () => {
    const diff = diffOf('a.ts', ['fine'], 1) + '\n' + diffOf('b.ts', ['x', `k=${aws}`], 40);
    expect(scanDiffForSecrets(diff)).toEqual([expect.objectContaining({ file: 'b.ts', line: 42 })]);
  });
  it('flags added .env files but not examples', () => {
    const hits = scanDiffForSecrets('', ['.env', 'apps/x/.env.local', '.env.example', 'docs/env.md']);
    expect(hits.map((h) => h.file)).toEqual(['.env', 'apps/x/.env.local']);
    expect(hits[0].kind).toBe('.env file added');
  });
  it('redact never returns the full value', () => {
    expect(redact('abc')).toBe('[redacted]');
    expect(redact('abcdefghij')).toBe('abcd…[redacted 10 chars]');
  });
});

describe('owner-ok push gate', () => {
  it('native-private pushes need no label', () => {
    expect(pushGate('native', [])).toEqual({ push: true });
  });
  it('origin needs mc2:owner-ok', () => {
    expect(pushGate('origin', [{ name: 'mc2:doing' }])).toEqual({ push: false, reason: `needs ${OWNER_OK_LABEL}` });
    expect(pushGate('origin', null)).toMatchObject({ push: false });
    expect(pushGate('origin', [{ name: 'mc2:doing' }, { name: 'mc2:owner-ok' }])).toEqual({ push: true });
    expect(pushGate('origin', ['mc2:owner-ok'])).toEqual({ push: true });
  });
});

describe('branch-delete guard', () => {
  const P = new Set(['main', 'master', 'native-ios']);
  it('deletes only after a successful push', () => {
    expect(shouldDeleteLocalBranch('mc2/x', { sha: 'abc123' }, P)).toBe(true);
    expect(shouldDeleteLocalBranch('mc2/x', { sha: null, localSha: 'abc123' }, P)).toBe(false);
    expect(shouldDeleteLocalBranch('mc2/x', {}, P)).toBe(false);
    expect(shouldDeleteLocalBranch('mc2/x', undefined, P)).toBe(false);
  });
  it('never deletes protected or empty branch names', () => {
    expect(shouldDeleteLocalBranch('main', { sha: 'abc' }, P)).toBe(false);
    expect(shouldDeleteLocalBranch('', { sha: 'abc' }, P)).toBe(false);
  });
});
