import { describe, expect, it } from 'vitest';
import { matchDecision, placesOf, runKey, splitPublic, splitRows, toAsk, TOP, type Candidate, type Decision, type Runner } from '@/lib/result-approval/rule';

/** `club_result_approval`: no result stands in a top 10 without an approval. */
const run = (id: string, seconds: number, over: Partial<Candidate> = {}): Candidate => ({ resultKey: runKey(id), seconds, activityId: id, startAt: `2026-12-${String(1 + (Number(id.replace(/\D/g, '')) % 27)).padStart(2, '0')}T06:00:00`, distanceM: 10000, durationSec: seconds, fromSegment: false, ...over });
const said = (athleteId: string, c: Candidate, status: Decision['status'], over: Partial<Decision> = {}): Decision => ({
  id: `d-${c.resultKey}`, version: 1, table: 'records', bucket: '10k', athleteId, runnerName: null, resultKey: c.resultKey, activityId: c.activityId, startAt: c.startAt,
  distanceM: c.distanceM, durationSec: c.durationSec, seconds: c.seconds, fromSegment: false, status, origin: 'new', waitingSince: '2026-12-01T00:00:00Z',
  decidedAt: status === 'approved' || status === 'rejected' ? '2026-12-02T00:00:00Z' : null, decidedBy: null, ...over,
});
const who = (id: string, candidates: Candidate[], sex: Runner['sex'] = 'm', visible = true): Runner => ({ id, sex, visible, candidates });
/** Ten approved men, 2000 to 2009 seconds. */
const ten = Array.from({ length: 10 }, (_, i) => who(`m${i}`, [run(`a${i}`, 2000 + i)]));
const tenSaid = ten.map((r) => said(r.id, r.candidates[0], 'approved'));

describe('the rule', () => {
  it('a new result in the top 10 is held and the one before it stays; place 11 is public', () => {
    const s = splitPublic([...ten, who('new', [run('b1', 1990), run('b2', 2300)]), who('slow', [run('b3', 2010)])], tenSaid);
    expect(s.public.get('new')?.seconds).toBe(2300);
    expect(s.public.get('slow')?.seconds).toBe(2010);
    expect(toAsk(s).map((h) => h.candidate.activityId)).toEqual(['b1']);
  });
  it('a tie with place 10 waits', () => {
    expect(splitPublic([...ten, who('tie', [run('b1', 2009)])], tenSaid).public.has('tie')).toBe(false);
  });
  it('a woman outside the top 10 of everybody still enters the women’s', () => {
    const s = splitPublic([...ten, who('w', [run('b1', 2500)], 'f'), who('none', [run('b2', 2501)], null)], tenSaid);
    expect(s.public.has('w')).toBe(false);
    expect(s.public.has('none')).toBe(true);
  });
  it('who is off the boards takes no place, and nobody is asked about them', () => {
    const s = splitPublic([...ten.slice(0, 9), who('off', [run('b9', 1000)], 'm', false), who('x', [run('b1', 2300)])], tenSaid);
    expect(s.public.has('off')).toBe(false);
    expect(toAsk(s).map((h) => h.runnerId)).toEqual(['x']);
  });
  it('holds for any table: nobody at place 10 or better without an approval', () => {
    let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 60; round += 1) {
      const people = Array.from({ length: 30 }, (_, p) => who(`p${p}`, Array.from({ length: 1 + rnd(4) }, (_, k) => run(`r${p}x${k}`, 2000 + rnd(40), { startAt: `2026-${10 + k}-01T0${rnd(9)}:00:00`, officialSeconds: rnd(5) ? null : 1995 + rnd(50) })).sort((a, b) => a.seconds - b.seconds), (['m', 'f', null] as const)[rnd(3)], rnd(8) > 0));
      const decisions = people.flatMap((p) => p.candidates.flatMap((c) => { const x = rnd(4); return x === 0 ? [said(p.id, c, 'approved')] : x === 1 ? [said(p.id, c, 'rejected')] : []; }));
      const s = splitPublic(people, decisions);
      // Whichever of the two times a viewer is shown.
      for (const official of [false, true]) {
        const table = people.filter((p) => p.visible && s.public.has(p.id)).map((p) => { const c = s.public.get(p.id)!; return { p, c, sex: p.sex, seconds: (official && c.officialSeconds) || c.seconds }; });
        for (const row of table) {
          const place = placesOf(row.seconds, row.sex, table);
          if (place.all <= TOP || (place.sex ?? 99) <= TOP) expect(matchDecision(row.c, decisions.filter((d) => d.athleteId === row.p.id))?.status).toBe('approved');
        }
      }
      for (const c of s.public.values()) expect(decisions.some((d) => d.resultKey === c.resultKey && d.status === 'rejected')).toBe(false);
    }
  });
});

describe('which decision is about this run', () => {
  const c = run('b1', 1990, { startAt: '2026-12-20T06:00:00' });
  const copy = run('c1', 1991, { startAt: '2026-12-20T06:00:40', distanceM: 10050 });
  it('a rejected run does not come back as its copy, nor after a new sync under another id', () => {
    const s = splitPublic([...ten, who('x', [c, copy])], [...tenSaid, said('x', c, 'rejected')]);
    expect(s.public.has('x')).toBe(false);
    expect(toAsk(s)).toEqual([]);
    expect(splitPublic([...ten, who('x', [copy])], [...tenSaid, said('x', c, 'rejected')]).public.has('x')).toBe(false);
  });
  it('held once, not once per copy', () => {
    const s = splitPublic([...ten, who('x', [c, copy, run('b5', 2400)])], tenSaid);
    expect(toAsk(s)).toHaveLength(1);
    expect(s.off.get('x')?.map((o) => o.activityId)).toEqual(['b1', 'c1']);
    expect(s.public.get('x')?.seconds).toBe(2400);
  });
  it('approved: the same time under a new id stays; more than 3 seconds faster waits; a faster copy beside it is not used', () => {
    const ok = [...tenSaid, said('x', c, 'approved')];
    expect(splitPublic([...ten, who('x', [{ ...copy, seconds: 1987 }])], ok).public.get('x')?.seconds).toBe(1987);
    expect(splitPublic([...ten, who('x', [{ ...c, seconds: 1986 }])], ok).held[0]).toMatchObject({ why: 'waiting', decision: { status: 'approved' } });
    expect(splitPublic([...ten, who('x', [{ ...copy, seconds: 1950 }, c])], ok).public.get('x')?.activityId).toBe('b1');
  });
  it('a slower result that was turned down is in no history either', () => {
    const old = run('b8', 2500, { startAt: '2026-11-01T06:00:00' });
    const s = splitPublic([...ten, who('x', [c, old])], [...tenSaid, said('x', c, 'approved'), said('x', old, 'rejected')]);
    expect(s.off.get('x')).toEqual([old]);
  });
});

it('a table cut by year: held in one list is held in all, and asked about once', () => {
  const row = (id: string, personId: string, seconds: number, scopes: string[] = []) => ({ resultKey: `race:${id}`, personId, sex: 'm' as const, visible: true, seconds, scopes });
  const old = ten.map((r, i) => row(`o${i}`, r.id, 2000 + i));
  const s = splitRows([...old, row('n1', 'x', 2200, ['year']), row('n2', 'x', 2300)], old.map((r) => ({ ...said(r.personId, run('q', r.seconds), 'approved'), id: r.resultKey, resultKey: r.resultKey, activityId: null })));
  expect(s.public.map((r) => r.resultKey)).toEqual([...old.map((r) => r.resultKey), 'race:n2']);
  expect(s.ask.map((a) => a.row.resultKey)).toEqual(['race:n1']);
});
