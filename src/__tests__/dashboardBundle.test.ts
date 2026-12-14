import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Task 231: keep the home screen's (/dashboard) own JS small. Measured from the build's
 * client-reference manifest, the page-only chunks were 126 kB gzip; two static imports
 * carried most of it. These source checks stop them coming back.
 */
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (e.name !== '__tests__') sources(p, out); } else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('/dashboard bundle', () => {
  it('the release-notes file (~180 kB) is imported only by server code', () => {
    const importers = sources('src').filter((f) => /content\/release-notes\.json'|lib\/release-notes-bundled'/.test(read(f)));
    expect(importers.sort()).toEqual([
      'src/app/api/admin/content/route.ts',
      'src/app/api/whats-new/route.ts',
      'src/lib/release-notes-bundled.ts',
    ]);
    for (const f of importers) expect(read(f).startsWith("'use client'"), f).toBe(false);
  });

  it('lib/release-notes.ts (imported by client screens) does not import the JSON', () => {
    expect(read('src/lib/release-notes.ts')).not.toMatch(/from '@\/content\/release-notes\.json'|import\([^)]*release-notes\.json/);
  });

  it('the home cards load the share sheet and the session modal on demand', () => {
    const src = read('src/components/home/TodayHome.tsx');
    expect(src).not.toMatch(/import \{[^}]*\bShareSheet\b[^}]*\} from '@\/components\/ShareSheet'/);
    expect(src).not.toMatch(/import \{[^}]*\bWorkoutDetailModal\b[^}]*\} from '@\/components\/WorkoutDetailModal'/);
    expect(src).toMatch(/dynamic\(\(\) => import\('@\/components\/ShareSheet'\)/);
    expect(src).toMatch(/dynamic\(\(\) => import\('@\/components\/WorkoutDetailModal'\)/);
  });
});
