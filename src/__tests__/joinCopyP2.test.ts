import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const join = readFileSync('src/components/join/JoinFlow.tsx', 'utf8');
const flow = JSON.parse(readFileSync('messages/he.json', 'utf8')).join.flow;

describe('join flow copy', () => {
  it('#22 step 1 shows "מצטרפים למדרגות" once (title only, no eyebrow)', () => {
    expect(flow.pathTitle).toBe('מצטרפים למדרגות');
    expect(join).toMatch(/hero\(t\('pathTitle'\), t\('pathSubtitle'\), null\)/);
  });
  it('#23 explains why the club name is in English, brands isolated', () => {
    expect(flow.latinWhy).toBe('באנגלית, כדי שנזהה אותך ב־<ltr>Strava</ltr> וב־<ltr>Garmin</ltr>');
    expect(join).toContain('const ltr = (c: React.ReactNode) => <bdi dir="ltr">{c}</bdi>;');
    expect(join).toContain("t.rich('latinWhy', { ltr })");
  });
});
