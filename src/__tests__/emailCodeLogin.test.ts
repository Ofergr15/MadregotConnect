import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('sign in with a code by email', () => {
  beforeAll(() => { process.env.ENCRYPTION_KEY = 'k'.repeat(40); });

  it('codes are six digits, hashed per address, and compared in constant time', async () => {
    const { newCode, hashCode, codeMatches, normaliseCode } = await import('@/lib/auth/email-code');
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(/^\d{6}$/);
    const h = hashCode('Noa@Gmail.com ', '012345')!;
    expect(codeMatches('noa@gmail.com', '012345', h)).toBe(true);
    expect(codeMatches('noa@gmail.com', '012346', h)).toBe(false);
    // Bound to the address: the same code's hash does not open another account.
    expect(codeMatches('dan@gmail.com', '012345', h)).toBe(false);
    expect(normaliseCode('012 345')).toBe('012345');
  });

  it('never says whether an address is a member, and only an approved one gets a code', () => {
    const r = read('app/api/auth/email-code/route.ts');
    // A stranger and a removed member get the same { ok } (the removed one is told why
    // by mail — gap 6, see emailCodeClosedAccount.test.ts).
    const noMember = r.slice(r.indexOf('if (!member) {'), r.indexOf('const since', r.indexOf('return NextResponse.json({ ok: true });')));
    expect(noMember).toMatch(/return NextResponse\.json\(\{ ok: true \}\);\n +\}\n/);
    expect(noMember).not.toMatch(/status: 4\d\d/);
    expect(r).toMatch(/data\.approved !== true \|\| data\.status === 'removed'/);
  });

  it('caps sends and tries, burns codes on use, and lets an approved invitee in as active', () => {
    const r = read('app/api/auth/email-code/route.ts');
    expect(r).toMatch(/\(count \?\? 0\) >= MAX_SENDS/);
    expect(r).toMatch(/row\.attempts >= MAX_ATTEMPTS/);
    expect(r).toMatch(/await supabase\.from\('login_codes'\)\.delete\(\)\.eq\('email', email\)\s+\.select\(/);
    expect(r).toMatch(/if \(takeError\) \{/);
    expect(r).toMatch(/if \(!spent\) return NextResponse\.json\(\{ error: 'expired' \}, \{ status: 401 \}\);/);
    expect(r).toMatch(/mintMemberSession\(supabase, \{ \.\.\.member, email \}, \{ way: 'email_code'/);
    const mint = read('lib/auth/member-session.ts');
    expect(mint).toMatch(/if \(member\.status === 'invited'\) await supabase\.from\('athletes'\)\.update\(\{ status: 'active' \}\)/);
    expect(mint).toMatch(/createSyntheticSession\(admin, member\.email,/);
  });

  it('is THE sign-in on the landing page: no Strava/Google sign-in buttons (2026-11-25)', () => {
    const page = read('app/page.tsx');
    expect(page).toMatch(/if \(showEmailCode \|\| resolveError\) return <EmailCodeSheet open /);
    expect(page).not.toMatch(/useStravaLogin|signInWithStrava|strava\?mode=login|showSignIn/);
    // The landing page's "כניסה" and ?signin=1 open the code sheet, and there is one landing page for every device.
    expect(page).toMatch(/<NewHome onSignIn=\{\(\) => \{[^\n]*setShowEmailCode\(true\); \}\}/);
    expect(page).not.toMatch(/hero-running|<section/);
    expect(page).toMatch(/if \(!open\) return;\s+setShowEmailCode\(true\);/);
    expect(read('components/auth/EmailCodeSheet.tsx')).not.toMatch(/להיכנס עם Strava/);
    expect(read('components/auth/EmailCodeSheet.tsx')).toMatch(/autoComplete="one-time-code"/);
  });
});

describe('phase 4: nobody stuck quietly', () => {
  it('approving an athlete closes the request they came in on', () => {
    // Since 2026-10-19 through the one shared step (lib/onboarding/approval-sync,
    // tested in approvalSync.test.ts), which also closes a form request by address.
    const r = read('app/api/admin/approve/route.ts');
    expect(r).toMatch(/const sync = await syncApprovedJoiner\(\{\s+athleteId,/);
    const sync = read('lib/onboarding/approval-sync.ts');
    expect(sync).toMatch(/\.eq\('athlete_id', athlete\.id\)\.eq\('status', 'pending'\)/);
  });

  it('the reminders: every approval, never seen (invited or details-saved), real address, day 2 and day 5', async () => {
    const { runJoinReminders, isSynthetic } = await import('@/lib/onboarding/join-reminder');
    expect(isSynthetic('strava_1@strava.madregot.local')).toBe(true);
    expect(isSynthetic('noa@gmail.com')).toBe(false);
    const src = read('lib/onboarding/join-reminder.ts');
    expect(src).toMatch(/\(a\.status !== 'invited' && a\.status !== 'active'\) \|\| a\.last_seen_at \|\| !a\.invite_token \|\| isSynthetic\(a\.email\)/);
    expect(src).toMatch(/if \(\(await ledger\.already\(tag\)\) !== false\) continue;/);
    expect(src).toMatch(/joinReminder2:/);
    expect(typeof runJoinReminders).toBe('function');
    expect(read('app/api/cron/tick/route.ts')).toMatch(/if \(hour === 10\) \{\s+try \{\s+const reminded = await runJoinReminders/);
  });
});
