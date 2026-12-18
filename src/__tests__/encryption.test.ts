import { createCipheriv, createDecipheriv } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt } from '@/lib/encryption';

// Synthetic keys and payloads only.
const KEY = '0123456789abcdef'.repeat(4);
const OTHER_KEY = 'fedcba9876543210'.repeat(4);
const IV_LENGTH = 12;
const HEADER_LENGTH = IV_LENGTH + 16; // iv + auth tag

const SAMPLE = { oauth1: { token: 'fake-token' }, expiresAt: 1234567890, scopes: ['a', 'b'] };

/** The same stored string with one bit flipped at `index`. */
function flipBit(encrypted: string, index: number): string {
  const bytes = Buffer.from(encrypted, 'base64');
  bytes[index] ^= 1;
  return bytes.toString('base64');
}

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', KEY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('encrypt / decrypt round trip', () => {
  it.each<[string, object]>([
    ['a nested object', SAMPLE],
    ['an empty object', {}],
    ['an array', [1, 'two', null, { three: 3 }]],
    ['Hebrew and emoji', { name: 'רץ לדוגמה', note: '🏃‍♂️ 5 ק"מ' }],
    ['a large payload', { blob: 'x'.repeat(200_000) }],
  ])('returns %s unchanged', (_label, data) => {
    expect(decrypt(encrypt(data))).toEqual(data);
  });

  it('follows JSON semantics: undefined is dropped and a Date becomes a string', () => {
    const data = { gone: undefined, at: new Date('2026-01-02T03:04:05.000Z') };
    expect(decrypt(encrypt(data))).toStrictEqual({ at: '2026-01-02T03:04:05.000Z' });
  });

  it('never repeats the IV or the output for the same input', () => {
    const outputs = Array.from({ length: 50 }, () => encrypt(SAMPLE));
    const ivs = outputs.map((o) => Buffer.from(o, 'base64').subarray(0, IV_LENGTH).toString('hex'));
    expect(new Set(outputs).size).toBe(50);
    expect(new Set(ivs).size).toBe(50);
  });

  it('does not leave the plaintext readable in the output', () => {
    const encrypted = encrypt(SAMPLE);
    expect(encrypted).not.toContain('fake-token');
    expect(Buffer.from(encrypted, 'base64').includes('fake-token')).toBe(false);
  });
});

// Credentials already in the database use this layout: changing it makes them unreadable.
describe('stored format: base64(iv[12] + authTag[16] + ciphertext), AES-256-GCM', () => {
  it('writes a value that plain AES-256-GCM can open', () => {
    const bytes = Buffer.from(encrypt(SAMPLE), 'base64');
    expect(bytes.length).toBe(HEADER_LENGTH + Buffer.byteLength(JSON.stringify(SAMPLE)));

    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), bytes.subarray(0, IV_LENGTH));
    decipher.setAuthTag(bytes.subarray(IV_LENGTH, HEADER_LENGTH));
    const plain = Buffer.concat([decipher.update(bytes.subarray(HEADER_LENGTH)), decipher.final()]);
    expect(plain.toString('utf8')).toBe(JSON.stringify(SAMPLE));
  });

  it('reads a value built independently in that layout', () => {
    const iv = Buffer.alloc(IV_LENGTH, 7);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(SAMPLE), 'utf8'), cipher.final()]);
    const stored = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    expect(decrypt(stored)).toEqual(SAMPLE);
  });
});

describe('decrypt refuses anything it cannot authenticate', () => {
  it.each([
    ['IV', 0],
    ['auth tag', IV_LENGTH],
    ['ciphertext', HEADER_LENGTH],
  ])('throws when one bit of the %s changed', (_label, index) => {
    const tampered = flipBit(encrypt(SAMPLE), index);
    expect(() => decrypt(tampered)).toThrow();
  });

  it('throws when the value was encrypted with another key', () => {
    const encrypted = encrypt(SAMPLE);
    vi.stubEnv('ENCRYPTION_KEY', OTHER_KEY);
    expect(() => decrypt(encrypted)).toThrow();
  });

  it('throws at every truncated length, including inside the IV and the auth tag', () => {
    const bytes = Buffer.from(encrypt({ a: 1 }), 'base64');
    for (let length = 0; length < bytes.length; length++) {
      const truncated = bytes.subarray(0, length).toString('base64');
      expect(() => decrypt(truncated), `${length} bytes`).toThrow();
    }
  });

  it('throws on plain JSON that was never encrypted', () => {
    expect(() => decrypt(JSON.stringify(SAMPLE))).toThrow();
  });
});

describe('ENCRYPTION_KEY validation', () => {
  const calls: [string, () => unknown][] = [
    ['encrypt', () => encrypt(SAMPLE)],
    ['decrypt', () => decrypt('AAAA')],
  ];

  it.each(calls)('%s throws when the key is missing or empty', (_name, call) => {
    vi.stubEnv('ENCRYPTION_KEY', undefined);
    expect(call).toThrow('ENCRYPTION_KEY environment variable is not set');
    vi.stubEnv('ENCRYPTION_KEY', '');
    expect(call).toThrow('ENCRYPTION_KEY environment variable is not set');
  });

  it.each(calls)('%s throws when the key is one character short or long', (_name, call) => {
    vi.stubEnv('ENCRYPTION_KEY', KEY.slice(1));
    expect(call).toThrow('ENCRYPTION_KEY must be 32 bytes (64 hex characters)');
    vi.stubEnv('ENCRYPTION_KEY', `${KEY}0`);
    expect(call).toThrow('ENCRYPTION_KEY must be 32 bytes (64 hex characters)');
  });

  it('refuses a 64-character key that is not hex instead of using a weaker one', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'z'.repeat(64));
    expect(() => encrypt(SAMPLE)).toThrow();
    vi.stubEnv('ENCRYPTION_KEY', `${KEY.slice(0, 62)}zz`);
    expect(() => encrypt(SAMPLE)).toThrow();
  });

  it('accepts an uppercase hex key as the same key', () => {
    const encrypted = encrypt(SAMPLE);
    vi.stubEnv('ENCRYPTION_KEY', KEY.toUpperCase());
    expect(decrypt(encrypted)).toEqual(SAMPLE);
  });
});
