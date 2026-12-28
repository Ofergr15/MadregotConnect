// The list of foreign keys that stop a hard delete, checked against the schema itself: a new
// `REFERENCES athletes(id)` with no ON DELETE rule (like practice_presence.marked_by, 197) makes every
// delete of the person it names fail, after the login is gone unless delete-guard knows about it.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLOCKING_REFS, deleteTargetRefusal } from '@/lib/admin/delete-guard';

interface Fk { table: string; column: string; to: string; rule: string | null; notNull: boolean }

function foreignKeys(): Fk[] {
  const files = ['supabase/schema.sql', ...readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort().map((f) => `supabase/migrations/${f}`)];
  const out: Fk[] = [];
  for (const f of files) {
    const sql = readFileSync(f, 'utf8').replace(/--.*/g, '').replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, '');
    for (const stmt of sql.split(';')) {
      const head = /(CREATE TABLE|ALTER TABLE)\s+(?:IF (?:NOT )?EXISTS\s+)?(?:ONLY\s+)?(?:public\.)?(\w+)/i.exec(stmt);
      if (!head) continue;
      let body = stmt.slice(head.index + head[0].length);
      if (/create/i.test(head[1])) body = body.slice(body.indexOf('(') + 1);
      const parts: string[] = []; let depth = 0; let cur = '';
      for (const ch of body) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
      }
      parts.push(cur);
      for (const p of parts) {
        const to = /REFERENCES\s+(?:public\.)?(\w+)/i.exec(p);
        if (!to) continue;
        const rule = /ON DELETE\s+(CASCADE|SET NULL|SET DEFAULT)/i.exec(p)?.[1].toUpperCase() ?? null;
        const column = /FOREIGN KEY\s*\((\w+)/i.exec(p)?.[1] ?? p.trim().replace(/^ADD COLUMN\s+(IF NOT EXISTS\s+)?/i, '').split(/\s+/)[0];
        out.push({ table: head[2], column, to: to[1], rule, notNull: /NOT NULL/i.test(p.replace(/SET NULL/gi, '')) });
      }
    }
  }
  return out;
}

/** Every table whose rows go when a row of `root` goes, `root` included. */
function cascade(root: string, fks: Fk[]): Set<string> {
  const gone = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const k of fks) if (gone.has(k.to) && k.rule === 'CASCADE' && !gone.has(k.table)) { gone.add(k.table); grew = true; }
  }
  return gone;
}

const blocking = (root: string, fks: Fk[]) => {
  const gone = cascade(root, fks);
  return fks.filter((k) => gone.has(k.to) && (k.rule === null || (k.rule === 'SET NULL' && k.notNull))).map((k) => `${k.table}.${k.column}`).sort();
};

describe('foreign keys that refuse a delete', () => {
  const fks = foreignKeys();
  it('the parser reads the schema (guards the guard)', () => {
    expect(fks.length).toBeGreaterThan(100);
    expect(cascade('athletes', fks).size).toBeGreaterThan(50);
    expect(fks).toContainEqual(expect.objectContaining({ table: 'practice_presence', column: 'athlete_id', rule: 'CASCADE' }));
  });
  it('delete-guard knows every one that stops deleting an athlete', () => {
    expect(blocking('athletes', fks)).toEqual(BLOCKING_REFS.athletes.map((r) => `${r.table}.${r.column}`).sort());
  });
  it('…and a legacy coaches row (its athletes go with it, so theirs count too)', () => {
    expect(blocking('coaches', fks)).toEqual([...BLOCKING_REFS.athletes, ...BLOCKING_REFS.coaches].map((r) => `${r.table}.${r.column}`).sort());
  });
});

describe('deleteTargetRefusal', () => {
  it('a member: allowed; an admin in any form: nobody, the role goes first; yourself: never', () => {
    const admin = { athleteId: 'a', isSuperUser: false }; const owner = { athleteId: 'o', isSuperUser: true };
    expect(deleteTargetRefusal(admin, 't', { role: 'coach', extra_roles: ['academy_coach'], is_super_user: false })).toBeNull();
    for (const t of [{ role: 'admin' }, { role: 'runner', extra_roles: ['admin'] }, { role: 'runner', is_super_user: true }]) {
      expect(deleteTargetRefusal(admin, 't', t)?.code).toBe('protected');
      expect(deleteTargetRefusal(owner, 't', t)?.code).toBe('protected');
    }
    expect(deleteTargetRefusal(owner, 'o', { role: 'runner' })?.code).toBe('yourself');
  });
});

it('the roster screen shows why a delete was refused', () => {
  const page = readFileSync('src/app/(app)/dashboard/athletes/page.tsx', 'utf8');
  const fn = page.slice(page.indexOf('const deleteAthlete = async'), page.indexOf('const copyLink'));
  expect(fn).toMatch(/if \(!res\.ok\)[\s\S]*setDeleteError\(body\.code && body\.error \? body\.error : t\('deleteFailed'\)\)/);
  expect(page).toMatch(/<p role="alert"[^>]*>\{deleteError\}<\/p>/);
});
