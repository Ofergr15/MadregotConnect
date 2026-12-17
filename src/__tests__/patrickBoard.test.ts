import { describe, expect, it } from 'vitest';
import { agentStatus, ago, buildBoard, decisionKind, holderOf, stageOf } from '@/lib/patrick/board';

const dayOf = (iso: string) => iso.slice(0, 10);

describe('patrick board', () => {
  it('maps queue stages to the six delivery columns', () => {
    expect(stageOf({ id: 'a', stage: 'triage' })).toBe('request');
    expect(stageOf({ id: 'a', stage: 'intake', needs_owner: 'none' })).toBe('request');
    expect(stageOf({ id: 'a', stage: 'ready' })).toBe('queued');
    expect(stageOf({ id: 'a', stage: 'blocked' })).toBe('queued');
    expect(stageOf({ id: 'a', stage: 'train' })).toBe('working');
    expect(stageOf({ id: 'a', stage: 'in_progress' })).toBe('working');
    expect(stageOf({ id: 'a', stage: 'review' })).toBe('qa');
    expect(stageOf({ id: 'a', stage: 'done', needs_owner: 'go-deploy' })).toBe('live');
    expect(stageOf({ id: 'a', stage: 'closed-duplicate' })).toBeNull();
  });

  it('anything waiting on the owner sits in "waiting for you", whatever its stage', () => {
    expect(stageOf({ id: 'a', stage: 'review', needs_owner: 'go-deploy' })).toBe('owner');
    expect(stageOf({ id: 'a', stage: 'ready', needs_owner: 'None' })).toBe('queued');
  });

  it('every count matches its column', () => {
    const b = buildBoard([
      { id: '1', stage: 'in_progress' }, { id: '2', stage: 'train' }, { id: '3', stage: 'review', needs_owner: 'decision' },
      { id: '4', stage: 'done', done_at: '2026-12-16T08:00:00Z' }, { id: '5', stage: 'done', done_at: '2026-12-10T08:00:00Z' },
    ], '2026-12-16', dayOf);
    expect(b.counts.working).toBe(b.columns.working.length);
    expect(b.counts.working).toBe(2);
    expect(b.columns.owner.map((i) => i.id)).toEqual(['3']);
    expect(b.liveToday).toBe(1);
    expect(b.columns.live[0].id).toBe('4');
  });

  it('names decisions and holders in plain words', () => {
    expect(decisionKind('go-deploy')).toBe('deploy');
    expect(decisionKind('go-upload')).toBe('upload');
    expect(decisionKind('exposure (narrowing) — Ofer')).toBe('exposure');
    expect(decisionKind('mockup approval')).toBe('mockup');
    expect(decisionKind('approve-design')).toBe('design');
    expect(decisionKind('something new')).toBe('decision');
    expect(holderOf({ id: 'a', owner_session: 'second computer' })).toBe('מחשב שני');
    expect(holderOf({ id: 'a', owner_session: 'Patrick → design first' })).toBe('פטריק');
    expect(holderOf({ id: 'a' })).toBeNull();
  });

  it('never hides a failure: failed or stale is "failed"', () => {
    expect(agentStatus({ agent: 'x', state: 'failed' })).toBe('failed');
    expect(agentStatus({ agent: 'x', state: 'running', stale: true })).toBe('failed');
    expect(agentStatus({ agent: 'x', state: 'running' })).toBe('working');
    expect(agentStatus({ agent: 'x', state: 'stopped' })).toBe('off');
    expect(agentStatus({ agent: 'x', state: 'scheduled' })).toBe('waiting');
  });

  it('ago() rounds to whole units', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    expect(ago('2026-12-16T09:59:48Z', now)).toEqual({ unit: 's', n: 12 });
    expect(ago('2026-12-16T09:55:00Z', now)).toEqual({ unit: 'm', n: 5 });
    expect(ago('2026-12-16T07:00:00Z', now)).toEqual({ unit: 'h', n: 3 });
    expect(ago(null, now)).toBeNull();
  });
});
