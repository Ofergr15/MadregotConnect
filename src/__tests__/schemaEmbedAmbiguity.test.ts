import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * A second foreign key between two tables breaks every unhinted embed between them.
 *
 * PostgREST resolves `athletes.select('…, groups(name)')` by the ONE foreign key from
 * athletes to groups. Migration 125 added a second (`pending_group_id`), and from the
 * moment it was pasted every such select failed with "Could not embed because more
 * than one relationship was found for 'athletes' and 'groups'" — the feed, the roster,
 * attendance and the watch push, all at once, on prod, with no deploy involved.
 *
 * Nothing in code review catches that: the migration is two correct lines, and the
 * selects it breaks are in files it never touches. So this file does two things:
 *
 *  1. Every pair of tables joined by more than one foreign key is listed below. A new
 *     pair fails here, at the moment the migration is written — before it is pasted.
 *     The fix is to hint every embed of that pair (`groups!group_id(name)`), or to
 *     leave the new column without a REFERENCES, and only then add the pair.
 *  2. athletes→groups is such a pair, and `groups` is embedded all over the app, so an
 *     unhinted `groups(` anywhere in src fails too.
 *  3. The same for every pair: an unhinted embed in src (every select under
 *     src/app/api, and the lib helpers) between two tables listed below fails.
 */

const ROOT = join(__dirname, '..', '..');

type Fk = { table: string; column: string; ref: string; file: string };

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '');
}

/** Top-level comma split, so `numeric(10,2)` stays one piece. */
function splitTopLevel(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const ident = (s: string) => s.replace(/^public\./i, '').replace(/"/g, '').toLowerCase();

export function foreignKeys(sql: string, file: string): Fk[] {
  const fks: Fk[] = [];
  for (const raw of stripComments(sql).split(';')) {
    const stmt = raw.trim();
    const create = /^CREATE TABLE(?:\s+IF NOT EXISTS)?\s+([\w."]+)\s*\(([\s\S]*)\)\s*$/i.exec(stmt);
    if (create) {
      const table = ident(create[1]);
      for (const part of splitTopLevel(create[2])) {
        const p = part.trim();
        const tableFk = /FOREIGN KEY\s*\(\s*([\w"]+)\s*\)\s*REFERENCES\s+([\w."]+)/i.exec(p);
        if (tableFk) { fks.push({ table, column: ident(tableFk[1]), ref: ident(tableFk[2]), file }); continue; }
        const colFk = /^([\w"]+)\s[\s\S]*?\bREFERENCES\s+([\w."]+)/i.exec(p);
        if (colFk && !/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK)$/i.test(colFk[1])) {
          fks.push({ table, column: ident(colFk[1]), ref: ident(colFk[2]), file });
        }
      }
      continue;
    }
    const alter = /^ALTER TABLE(?:\s+IF EXISTS)?(?:\s+ONLY)?\s+([\w."]+)\s+([\s\S]*)$/i.exec(stmt);
    if (alter) {
      const table = ident(alter[1]);
      for (const part of splitTopLevel(alter[2])) {
        const add = /ADD COLUMN(?:\s+IF NOT EXISTS)?\s+([\w"]+)\s[\s\S]*?\bREFERENCES\s+([\w."]+)/i.exec(part);
        if (add) { fks.push({ table, column: ident(add[1]), ref: ident(add[2]), file }); continue; }
        const con = /FOREIGN KEY\s*\(\s*([\w"]+)\s*\)\s*REFERENCES\s+([\w."]+)/i.exec(part);
        if (con) fks.push({ table, column: ident(con[1]), ref: ident(con[2]), file });
      }
    }
  }
  return fks;
}

/** Composite primary keys, by table — `PRIMARY KEY (a, b)` in CREATE TABLE or ALTER TABLE. */
export function primaryKeys(sql: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const raw of stripComments(sql).split(';')) {
    const stmt = raw.trim();
    const head = /^(?:CREATE TABLE(?:\s+IF NOT EXISTS)?|ALTER TABLE(?:\s+IF EXISTS)?(?:\s+ONLY)?)\s+([\w."]+)/i.exec(stmt);
    if (!head) continue;
    const pk = /PRIMARY KEY\s*\(([^)]*)\)/i.exec(stmt);
    if (pk) out.set(ident(head[1]), pk[1].split(',').map(c => ident(c.trim())));
  }
  return out;
}

/**
 * Tables PostgREST reads as a JUNCTION between two tables that are also joined
 * directly — a second path, so every unhinted embed between those two fails.
 *
 * It takes a table for a junction when it has keys to both and those key columns
 * are part of its composite primary key. That is what took /api/activities down
 * on 2026-10-17 for six hours: athlete_pr_exclusions(athlete_id → athletes,
 * activity_id → athlete_activities, PRIMARY KEY (athlete_id, activity_id, …)) made
 * `athlete_activities … athletes (name)` ambiguous (PGRST201). The pair-of-keys
 * check above can't see it — the two keys are on a third table.
 */
export function ambiguousJunctions(files: Array<{ sql: string; file: string }>): string[] {
  const fks = files.flatMap(f => foreignKeys(f.sql, f.file));
  const pks = new Map<string, string[]>();
  for (const f of files) for (const [t, cols] of primaryKeys(f.sql)) pks.set(t, cols);
  const direct = new Set(fks.map(f => `${f.table}->${f.ref}`));
  const out = new Set<string>();
  for (const [table, pk] of pks) {
    if (pk.length < 2) continue;
    const inPk = fks.filter(f => f.table === table && pk.includes(f.column) && f.ref !== table);
    for (const a of inPk) for (const b of inPk) {
      if (a.ref >= b.ref) continue;
      if (direct.has(`${a.ref}->${b.ref}`) || direct.has(`${b.ref}->${a.ref}`)) out.add(`${table}: ${a.ref}<->${b.ref}`);
    }
  }
  return [...out].sort();
}

function schemaFiles(): string[] {
  const dir = join(ROOT, 'supabase', 'migrations');
  return [
    join(ROOT, 'supabase', 'schema.sql'),
    ...readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => join(dir, f)),
  ];
}

function ambiguousPairs(): Map<string, string[]> {
  const byPair = new Map<string, Set<string>>();
  for (const file of schemaFiles()) {
    for (const fk of foreignKeys(readFileSync(file, 'utf8'), file)) {
      const key = `${fk.table}->${fk.ref}`;
      if (!byPair.has(key)) byPair.set(key, new Set());
      byPair.get(key)!.add(fk.column);
    }
  }
  const out = new Map<string, string[]>();
  for (const [key, cols] of byPair) if (cols.size > 1) out.set(key, [...cols].sort());
  return out;
}

/**
 * Every table pair with more than one foreign key, and the columns. Adding a pair here
 * is a statement that every embed between the two tables is hinted with `!column`.
 */
const KNOWN_AMBIGUOUS: Record<string, string[]> = {
  'academy_billing->athletes': ['athlete_id', 'updated_by'],
  'academy_coach_history->athletes': ['athlete_id', 'coach_id'],
  // 139: the trainee and the deciding coach. The one embed is hinted, `athletes!coach_id(name)`.
  'academy_coach_decisions->athletes': ['athlete_id', 'coach_id'],
  'academy_coach_pay->athletes': ['coach_id', 'updated_by'],
  'academy_payments->athletes': ['athlete_id', 'marked_by'],
  'academy_test_analyses->academy_bands': ['band_id', 'recommended_band_id'],
  'academy_test_analyses->athletes': ['approved_by', 'athlete_id', 'author_id', 'sent_by'],
  'academy_test_invitations->athletes': ['athlete_id', 'created_by'],
  'academy_test_invitations->scheduled_notifications': ['reminder_after_id', 'reminder_before_id'],
  // 135: a trainee and a coach. Nothing embeds across it; reads go through trainee-coaches.ts.
  'academy_trainee_coaches->athletes': ['athlete_id', 'coach_id'],
  'academy_tests->athletes': ['approved_by', 'athlete_id', 'author_id', 'submitted_by'],
  'academy_workout_feedback->athletes': ['athlete_id', 'author_id'],
  'athlete_claims->athletes': ['shell_athlete_id', 'target_athlete_id'],
  'athlete_favorites->athletes': ['athlete_id', 'favorite_athlete_id'],
  'athlete_follows->athletes': ['followee_id', 'follower_id'],
  // 125 pending_group_id. Every `groups(` embed in src is hinted — see the test below.
  'athletes->groups': ['group_id', 'pending_group_id'],
  'benchmark_results->athletes': ['athlete_id', 'submitted_by'],
  // 197: the athlete and the coach who marked them. Nothing embeds across it.
  'practice_presence->athletes': ['athlete_id', 'marked_by'],
  'run_chats->athletes': ['athlete_id', 'coach_id'],
  // 208: the applicant's row and the staff member who decided. Nothing embeds across it;
  // a future embed must say `athletes!athlete_id(…)` / `athletes!decided_by_id(…)`.
  'signup_requests->athletes': ['athlete_id', 'decided_by_id'],
};

/**
 * Junctions already on prod, each with why nothing breaks. Adding one is a promise
 * that no embed between the two tables is unhinted.
 */
const KNOWN_JUNCTIONS = [
  // 137 favourites: library ↔ athletes is ambiguous on prod (PGRST201, checked
  // 2026-10-17), but nothing embeds athletes from the library. One that does must
  // say `athletes!owner_id(…)`.
  'academy_library_favourites: academy_workout_library<->athletes',
];

/**
 * Unhinted embeds the scan below flags but that are left alone because which key is
 * meant can't be told from the code — each one waits on the owner. Format:
 * `path:line parent -> embedded`. Empty: every embed of an ambiguous pair is hinted.
 */
const UNRESOLVED_EMBEDS: string[] = [];

/** String literals of a TS source, comments skipped; a template's `${…}` becomes a space. */
export function stringLiterals(src: string): Array<{ text: string; offset: number }> {
  const out: Array<{ text: string; offset: number }> = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) break; i += 2; continue; }
    if (c !== "'" && c !== '"' && c !== '`') { i++; continue; }
    const offset = i++;
    let text = '';
    while (i < src.length && src[i] !== c) {
      if (src[i] === '\\') { text += src[i + 1]; i += 2; continue; }
      if (c !== '`' && src[i] === '\n') break;
      if (c === '`' && src[i] === '$' && src[i + 1] === '{') {
        let depth = 1;
        for (i += 2; i < src.length && depth; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; }
        text += ' ';
        continue;
      }
      text += src[i++];
    }
    i++;
    out.push({ text, offset });
  }
  return out;
}

/** The embeds in a PostgREST select string, each with the embed it sits in (null at the top). */
export function selectEmbeds(select: string): Array<{ table: string; hinted: boolean; parent: string | null }> {
  const out: Array<{ table: string; hinted: boolean; parent: string | null }> = [];
  const stack: string[] = [];
  const re = /([A-Za-z_]\w*)((?:\s*!\s*\w+)*)\s*\(|\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(select))) {
    if (m[0] === ')') { stack.pop(); continue; }
    // `!inner` / `!left` pick the join, not the key.
    const hints = m[2].split('!').map(h => h.trim()).filter(h => h && h !== 'inner' && h !== 'left');
    out.push({ table: m[1], hinted: hints.length > 0, parent: stack.length ? stack[stack.length - 1] : null });
    stack.push(m[1]);
  }
  return out;
}

const FROM = /\.from\(\s*['"`](\w+)['"`]\s*\)/g;

/**
 * Unhinted embeds across one of the `ambiguous` table pairs (`a|b`, both ways round).
 * A nested embed's parent is the embed around it. A top-level one belongs to the
 * `.from(…)` it is chained to; a select kept in a const can't be tied to its query,
 * so it is checked against every table the file reads from.
 */
export function unhintedAmbiguousEmbeds(src: string, ambiguous: Set<string>): Array<{ line: number; parent: string; table: string }> {
  const froms = [...src.matchAll(FROM)];
  const out: Array<{ line: number; parent: string; table: string }> = [];
  for (const lit of stringLiterals(src)) {
    const chained = froms.filter(f => f.index! < lit.offset).pop();
    const top = chained && !/[;{}]/.test(src.slice(chained.index!, lit.offset))
      ? [chained[1]]
      : [...new Set(froms.map(f => f[1]))];
    for (const e of selectEmbeds(lit.text)) {
      if (e.hinted) continue;
      for (const parent of e.parent ? [e.parent] : top) {
        if (ambiguous.has(`${parent}|${e.table}`)) {
          out.push({ line: src.slice(0, lit.offset).split('\n').length, parent, table: e.table });
        }
      }
    }
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'node_modules') continue;
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe('schema: tables joined by more than one foreign key', () => {
  it('parses a second key added by ALTER TABLE', () => {
    const fks = foreignKeys(
      'ALTER TABLE athletes ADD COLUMN IF NOT EXISTS pending_group_id uuid REFERENCES groups(id) ON DELETE SET NULL;',
      'x.sql',
    );
    expect(fks).toEqual([{ table: 'athletes', column: 'pending_group_id', ref: 'groups', file: 'x.sql' }]);
  });

  it('lists every such pair — a new one means hinting its embeds first', () => {
    const found = Object.fromEntries(ambiguousPairs());
    const added = Object.keys(found).filter(k => JSON.stringify(found[k]) !== JSON.stringify(KNOWN_AMBIGUOUS[k]));
    // Read the file header before adding the pair to KNOWN_AMBIGUOUS: a second foreign
    // key breaks every unhinted embed between the two tables, on prod, the moment the
    // migration is pasted. Hint them (`ref!column(…)`) or drop the REFERENCES.
    expect(added.map(k => `${k}: ${found[k].join(', ')}`)).toEqual([]);
  });

  it('has no junction table that opens a second path between two joined tables', () => {
    const files = schemaFiles().map(file => ({ sql: readFileSync(file, 'utf8'), file }));
    // Drop the REFERENCES on one side (as was done to athlete_pr_exclusions on prod),
    // or hint every embed between the two tables first.
    expect(ambiguousJunctions(files).filter(j => !KNOWN_JUNCTIONS.includes(j))).toEqual([]);
  });

  it('catches the junction that took /api/activities down (2026-10-17)', () => {
    const base = 'CREATE TABLE athlete_activities (id uuid PRIMARY KEY, athlete_id uuid REFERENCES athletes(id));';
    const prExclusions = `CREATE TABLE IF NOT EXISTS athlete_pr_exclusions (
      athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
      activity_id UUID NOT NULL REFERENCES athlete_activities(id) ON DELETE CASCADE,
      bucket_key TEXT NOT NULL DEFAULT '*',
      PRIMARY KEY (athlete_id, activity_id, bucket_key)
    );`;
    expect(ambiguousJunctions([{ sql: base, file: 'a' }, { sql: prExclusions, file: 'b' }]))
      .toEqual(['athlete_pr_exclusions: athlete_activities<->athletes']);
    // A surrogate key is not a junction, which is why activity_kudos never did this.
    const kudos = 'CREATE TABLE activity_kudos (id uuid PRIMARY KEY, activity_id uuid REFERENCES athlete_activities(id), athlete_id uuid REFERENCES athletes(id));';
    expect(ambiguousJunctions([{ sql: base, file: 'a' }, { sql: kudos, file: 'c' }])).toEqual([]);
  });

  it('hints every embed of groups, since athletes has two keys to it', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(ROOT, 'src'))) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/\bgroups\s*\(/.test(line)) offenders.push(`${file.slice(ROOT.length + 1)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('flags an unhinted embed across an ambiguous pair, chained, nested or in a const', () => {
    const amb = new Set(['run_chats|athletes', 'athletes|run_chats', 'athletes|groups', 'groups|athletes']);
    const found = (src: string) => unhintedAmbiguousEmbeds(src, amb).map(o => `${o.line} ${o.parent}->${o.table}`);
    expect(found(`supabase.from('run_chats').select('id, athletes(name)')`)).toEqual(['1 run_chats->athletes']);
    expect(found(`supabase.from('run_chats').select('id, coach:athletes!coach_id(name)')`)).toEqual([]);
    expect(found(`supabase.from('x').select('id, athletes!inner(name, groups(name))')`)).toEqual(['1 athletes->groups']);
    expect(found(`supabase.from('x').select('id, athletes!inner(name, groups!group_id(name))')`)).toEqual([]);
    expect(found(`const C = \`id,\n  athletes (name)\`;\nconst q = () => supabase.from('run_chats').select(C);`)).toEqual(['1 run_chats->athletes']);
    // Chained to a table with one key to athletes: fine, even if the file also reads run_chats.
    expect(found(`supabase.from('run_chats').select('id');\nsupabase.from('workout_attendance').select('athletes(name)')`)).toEqual([]);
    // Comments are not selects.
    expect(found(`supabase.from('run_chats'); // a bare athletes(name) would break`)).toEqual([]);
  });

  it('hints every embed across an ambiguous pair in src (all of src/app/api included)', () => {
    const ambiguous = new Set<string>();
    const add = (a: string, b: string) => { ambiguous.add(`${a}|${b}`); ambiguous.add(`${b}|${a}`); };
    for (const key of ambiguousPairs().keys()) add(...(key.split('->') as [string, string]));
    for (const j of KNOWN_JUNCTIONS) add(...(j.split(': ')[1].split('<->') as [string, string]));

    const files = sourceFiles(join(ROOT, 'src'));
    const api = files.filter(f => f.includes(join('src', 'app', 'api')));
    const selects = api.reduce((n, f) => n + (readFileSync(f, 'utf8').match(/\.select\(/g) ?? []).length, 0);
    // A guard on the scan itself: src/app/api has ~1,300 selects; zero means it read nothing.
    expect(selects).toBeGreaterThan(1000);

    const offenders: string[] = [];
    for (const file of files) {
      for (const o of unhintedAmbiguousEmbeds(readFileSync(file, 'utf8'), ambiguous)) {
        const at = `${file.slice(ROOT.length + 1)}:${o.line} ${o.parent} -> ${o.table}`;
        if (!UNRESOLVED_EMBEDS.includes(at)) offenders.push(at);
      }
    }
    // Hint it with the key the code means — `athletes!coach_id(…)` — read off the
    // migration that added the second key. If that can't be told, list it in
    // UNRESOLVED_EMBEDS for the owner rather than guess.
    expect(offenders).toEqual([]);
  });
});
