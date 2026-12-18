import { describe, expect, it } from 'vitest';
import { DynamicServerError } from 'next/dist/client/components/hooks-server-context';
import { rethrowIfDynamicBailout } from '@/lib/dynamic-bailout';

/** What `fn` threw, or a marker when it returned, so identity can be checked for any thrown value. */
function thrownBy(fn: () => void): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return 'did not throw';
}

describe('rethrowIfDynamicBailout', () => {
  it("rethrows Next's own DynamicServerError, same instance", () => {
    // The real class, not a look-alike: if a Next upgrade changes the digest, this fails.
    const bailout = new DynamicServerError('headers');
    expect(thrownBy(() => rethrowIfDynamicBailout(bailout))).toBe(bailout);
  });

  it('matches on the digest alone, whatever the error class', () => {
    const tagged = Object.assign(new Error('synthetic'), { digest: 'DYNAMIC_SERVER_USAGE' });
    const plain = { digest: 'DYNAMIC_SERVER_USAGE' };
    expect(thrownBy(() => rethrowIfDynamicBailout(tagged))).toBe(tagged);
    expect(thrownBy(() => rethrowIfDynamicBailout(plain))).toBe(plain);
  });

  it.each([
    ['an ordinary error', new Error('db down')],
    ['an error that only mentions the marker in its message', new Error('DYNAMIC_SERVER_USAGE')],
    ['another Next digest', Object.assign(new Error('x'), { digest: 'NEXT_REDIRECT;replace;/login;307;' })],
    ['a digest that only starts with the marker', { digest: 'DYNAMIC_SERVER_USAGE_2' }],
    ['a lower-case digest', { digest: 'dynamic_server_usage' }],
    ['a non-string digest', { digest: 500 }],
    ['an empty object', {}],
    ['null', null],
    ['undefined', undefined],
    ['a thrown string', 'DYNAMIC_SERVER_USAGE'],
    ['a thrown number', 0],
  ])('returns quietly for %s', (_label, error) => {
    expect(() => rethrowIfDynamicBailout(error)).not.toThrow();
  });

  it('in a route-style catch, lets the bailout out and still turns real failures into a 500', () => {
    const route = (failure: unknown) => {
      try {
        throw failure;
      } catch (error) {
        rethrowIfDynamicBailout(error);
        return 500;
      }
    };
    const bailout = new DynamicServerError('cookies');
    expect(thrownBy(() => route(bailout))).toBe(bailout);
    expect(route(new Error('db down'))).toBe(500);
  });
});
