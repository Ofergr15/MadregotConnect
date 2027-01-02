// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetReturnTo, rememberReturnTo, returnToOr } from '@/lib/auth/return-to';

beforeEach(() => sessionStorage.clear());

describe('a link to a page inside, opened signed out', () => {
  it('the sign-in ends on that page, once', () => {
    rememberReturnTo('/dashboard/coach-tools?tab=plan');
    expect(returnToOr('/feed')).toBe('/dashboard/coach-tools?tab=plan');
    expect(returnToOr('/feed')).toBe('/feed');
  });
  it('the usual first screen stays as it was', () => {
    rememberReturnTo('/feed');
    expect(returnToOr('/dashboard')).toBe('/dashboard');
  });
  it('never another site', () => {
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', '/\t/evil.example', 'javascript:alert(1)']) {
      rememberReturnTo(bad);
      expect(returnToOr('/feed')).toBe('/feed');
      sessionStorage.setItem('mc:return-to', JSON.stringify({ path: bad, at: Date.now() }));
      expect(returnToOr('/feed')).toBe('/feed');
    }
  });
  it('forgotten after half an hour, on a sign-out, and when it is not readable', () => {
    rememberReturnTo('/chat');
    vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + 31 * 60_000);
    expect(returnToOr('/feed')).toBe('/feed');
    rememberReturnTo('/chat');
    forgetReturnTo();
    expect(returnToOr('/feed')).toBe('/feed');
    sessionStorage.setItem('mc:return-to', '{');
    expect(returnToOr('/feed')).toBe('/feed');
  });
  it('every way to sign in reads it, and the sign-out forgets it', () => {
    const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
    for (const p of ['src/components/auth/EmailCodeSheet.tsx', 'src/app/auth/resolve/page.tsx', 'src/app/welcome/page.tsx']) expect(src(p), p).toMatch(/returnToOr\(postLoginPath/);
    expect(src('src/lib/auth/sign-out.ts')).toMatch(/forgetReturnTo\(\)/);
    expect(src('src/app/(app)/layout.tsx').match(/rememberReturnTo\(/g)).toHaveLength(2);
  });
});
