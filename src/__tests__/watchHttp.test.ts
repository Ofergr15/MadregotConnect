import { describe, it, expect } from 'vitest';
import { json, readJson, str, bool, UUID_RE } from '@/lib/watch/http';

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('http://localhost/x', { method: 'POST', body, headers });

describe('json', () => {
  it('serialises with status and no-store', async () => {
    const res = json({ ok: true }, 201);
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(await res.json()).toEqual({ ok: true });
  });
  it('defaults to 200', () => {
    expect(json({}).status).toBe(200);
  });
});

describe('readJson', () => {
  it('parses an object body', async () => {
    expect(await readJson(post('{"a":1}'))).toEqual({ a: 1 });
  });
  it.each([
    ['empty body', ''],
    ['invalid json', '{nope'],
    ['an array', '[1,2]'],
    ['a string', '"x"'],
    ['null', 'null'],
    ['a number', '5'],
  ])('returns null for %s', async (_l, body) => {
    expect(await readJson(post(body))).toBeNull();
  });
  it('refuses a declared content-length over the cap without reading', async () => {
    expect(await readJson(post('{"a":1}', { 'content-length': '999' }), 100)).toBeNull();
  });
  it('refuses a body over the cap', async () => {
    const body = JSON.stringify({ a: 'x'.repeat(200) });
    expect(await readJson(post(body), 100)).toBeNull();
  });
  it('counts bytes, not characters, for multibyte text', async () => {
    // 60 Hebrew letters = 120 bytes of value, plus JSON framing: under 100 chars, over 100 bytes.
    const body = JSON.stringify({ a: 'א'.repeat(60) });
    expect(body.length).toBeLessThanOrEqual(100);
    expect(await readJson(post(body), 100)).toBeNull();
    expect(await readJson(post(body), 200)).toEqual({ a: 'א'.repeat(60) });
  });
});

describe('str', () => {
  it('trims and caps', () => {
    expect(str('  hi  ')).toBe('hi');
    expect(str('abcdef', 3)).toBe('abc');
  });
  it('is null for blank or non-strings', () => {
    expect(str('   ')).toBeNull();
    expect(str('')).toBeNull();
    expect(str(5)).toBeNull();
    expect(str(null)).toBeNull();
    expect(str(undefined)).toBeNull();
  });
});

describe('bool', () => {
  it('passes real booleans only', () => {
    expect(bool(true)).toBe(true);
    expect(bool(false)).toBe(false);
    expect(bool('true')).toBeUndefined();
    expect(bool(1)).toBeUndefined();
    expect(bool(null)).toBeUndefined();
  });
});

describe('UUID_RE', () => {
  it('matches a uuid, any case', () => {
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(UUID_RE.test('123E4567-E89B-12D3-A456-426614174000')).toBe(true);
  });
  it('rejects near misses', () => {
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-42661417400')).toBe(false);
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-426614174000x')).toBe(false);
    expect(UUID_RE.test(' 123e4567-e89b-12d3-a456-426614174000')).toBe(false);
    expect(UUID_RE.test('')).toBe(false);
  });
});
