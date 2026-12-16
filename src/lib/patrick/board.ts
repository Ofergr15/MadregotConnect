// The Patrick live board: turns the worker's queue + team snapshots into the six
// delivery stages Ofer reads at a glance, with each agent placed on the item it is
// working on. Pure — no fetch, no React — so the stage rules are pinned by tests.

export type BoardItem = {
  id: string; title?: string; priority?: string; stage?: string; needs_owner?: string;
  owner_session?: string | null; started?: string | null; done?: boolean; done_at?: string | null;
};
export type AgentDay = { ts: string; kind: string; item?: string | null; text?: string | null };
export type BoardAgent = {
  agent: string; role?: string | null; state?: string; what?: string; last?: string | null; ts?: string | null; stale?: boolean; action?: string | null;
  /** The queue item the agent is on right now, when it named one. */
  item?: { id: string; title?: string | null; stage?: string | null } | null;
  /** When the current run started (its 'started' row). */
  since?: string | null;
  /** Today's rows from the agents' report feed, newest last. */
  today?: AgentDay[];
};

export const STAGES = ['request', 'queued', 'working', 'qa', 'owner', 'live'] as const;
export type Stage = (typeof STAGES)[number];

const NO_OWNER = new Set(['', 'none', 'no']);
export const needsOwner = (i: BoardItem) => !!i.needs_owner && !NO_OWNER.has(String(i.needs_owner).trim().toLowerCase());

/** Which column an item sits in. Something waiting on Ofer is "owner" whatever its stage. */
export function stageOf(i: BoardItem): Stage | null {
  const s = String(i.stage || '');
  if (s === 'done' || i.done) return 'live';
  if (s.startsWith('closed') || s === 'dropped') return null;
  if (needsOwner(i)) return 'owner';
  if (s === 'intake' || s === 'triage') return 'request';
  if (s === 'in_progress' || s === 'train') return 'working';
  if (s === 'review') return 'qa';
  return 'queued'; // ready, blocked, anything new
}

/** The kind of decision, in words Ofer uses. Unknown kinds fall back to a plain "decision". */
export type DecisionKind = 'deploy' | 'upload' | 'design' | 'exposure' | 'mockup' | 'decision';
export function decisionKind(needs: string | undefined): DecisionKind {
  const n = String(needs || '').toLowerCase();
  if (n.includes('deploy')) return 'deploy';
  if (n.includes('upload')) return 'upload';
  if (n.includes('exposure')) return 'exposure';
  if (n.includes('mockup')) return 'mockup';
  if (n.includes('design')) return 'design';
  return 'decision';
}

export type AgentStatus = 'failed' | 'working' | 'waiting' | 'off';
export function agentStatus(a: BoardAgent): AgentStatus {
  if (a.state === 'failed' || a.stale) return 'failed';
  if (a.state === 'stopped') return 'off';
  if (a.state === 'running') return 'working';
  return 'waiting'; // scheduled, on-demand, ok
}

// Queue rows name their worker loosely ("second computer", "Patrick", "this Mac (qa-gate batch)").
const ALIASES: [RegExp, string][] = [
  [/patrick|פטריק/i, 'פטריק'],
  [/second computer|מחשב שני/i, 'מחשב שני'],
  [/kickoff/i, 'סשן הפתיחה'],
  [/this mac|qa-gate/i, 'המק'],
  [/ofer|עופר/i, 'עופר'],
];
/** Short display name for whoever holds an item, or null when nobody does. */
export function holderOf(i: BoardItem): string | null {
  const raw = String(i.owner_session || '').trim();
  if (!raw) return null;
  for (const [re, name] of ALIASES) if (re.test(raw)) return name;
  return raw.slice(0, 40);
}

export type Board = { columns: Record<Stage, BoardItem[]>; counts: Record<Stage, number>; liveToday: number };

export function buildBoard(all: BoardItem[], today: string, dayOf: (iso: string) => string): Board {
  const columns = Object.fromEntries(STAGES.map((s) => [s, [] as BoardItem[]])) as Record<Stage, BoardItem[]>;
  for (const i of all) {
    const s = stageOf(i);
    if (s) columns[s].push(i);
  }
  // "Live" shows what went up today first; the column is history otherwise.
  columns.live.sort((a, b) => String(b.done_at || '').localeCompare(String(a.done_at || '')));
  const liveToday = columns.live.filter((i) => i.done_at && dayOf(i.done_at) === today).length;
  const counts = Object.fromEntries(STAGES.map((s) => [s, columns[s].length])) as Record<Stage, number>;
  return { columns, counts, liveToday };
}

export const ilDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

/** "updated N ago" in whole units, for the live pill. */
export function ago(fromIso: string | null | undefined, nowMs: number): { unit: 's' | 'm' | 'h' | 'd'; n: number } | null {
  if (!fromIso) return null;
  const d = Math.max(0, Math.round((nowMs - Date.parse(fromIso)) / 1000));
  if (!Number.isFinite(d)) return null;
  if (d < 60) return { unit: 's', n: d };
  if (d < 3600) return { unit: 'm', n: Math.floor(d / 60) };
  if (d < 86400) return { unit: 'h', n: Math.floor(d / 3600) };
  return { unit: 'd', n: Math.floor(d / 86400) };
}

// ── The team floor ─────────────────────────────────────────────────────────────
// Five lanes, in the order the owner reads them: who is working right now, what broke,
// who waits for their next scheduled run, who is called on demand, and who was never
// switched on. "Never switched on" is grey, never red: it is not a failure.
export type Floor = 'live' | 'problem' | 'scheduled' | 'ready' | 'notset';
export const FLOORS: Floor[] = ['live', 'problem', 'scheduled', 'ready', 'notset'];

export function floorOf(a: BoardAgent): Floor {
  if (a.state === 'stopped') return 'notset';
  if (a.state === 'failed' || a.stale) return 'problem';
  if (a.state === 'running') return 'live';
  if (a.state === 'scheduled' || nextRunText(a)) return 'scheduled';
  return 'ready';
}

/** Why a problem row is a problem, so it can be said in plain words. */
export type Cause = 'needs_input' | 'cut_off' | 'silent' | 'failed';
export function causeOf(a: BoardAgent): Cause {
  const txt = `${a.last ?? ''} ${a.what ?? ''}`;
  if (/אישור|הרשא|permission|needs[_ ]input/i.test(txt)) return 'needs_input';
  if (/נעצר|נקטע|לפני הסוף|cut off|killed/i.test(txt)) return 'cut_off';
  if (a.stale && a.state !== 'failed') return 'silent';
  return 'failed';
}

/** "HH:MM" of the next run, when the agent says it ("הבאה ב-12:08") or its role gives a cadence. */
export function nextRunText(a: BoardAgent, nowMs: number = Date.now()): string | null {
  const said = /הבא(?:ה)?\s*ב-?\s*(\d{1,2}:\d{2})/.exec(a.last ?? '');
  if (said) return said[1];
  const role = a.role ?? '';
  if (/כבוי/.test(role)) return null;
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' });
  const every = /כל\s*(\d+)\s*דק/.exec(role);
  if (every && a.ts) {
    const step = Number(every[1]) * 60e3;
    let t = Date.parse(a.ts) + step;
    while (t < nowMs) t += step;
    return hhmm(t);
  }
  const hourly = /כל שעה\s*ב-?:(\d{2})/.exec(role);
  if (hourly) {
    const d = new Date(nowMs);
    const min = Number(hourly[1]);
    const cur = Number(d.toLocaleString('en-GB', { minute: '2-digit', timeZone: 'Asia/Jerusalem' }));
    return hhmm(nowMs + ((min - cur + 60) % 60 || 60) * 60e3 - d.getSeconds() * 1e3);
  }
  const times = role.match(/\b\d{1,2}:\d{2}\b/g);
  if (times?.length) {
    const now = hhmm(nowMs);
    const pad = (x: string) => x.padStart(5, '0');
    return [...times].map(pad).sort().find((x) => x > now) ?? pad(times.map(pad).sort()[0]);
  }
  return null;
}

/** Which team-snapshot rows feed each station of the "brain and team" flow. */
export const FLOW_MATCH = {
  patrick: /^פטריק$/,
  polish: /משפר iOS|ליטוש|ios polish/i,
  qaGate: /^qa-gate$|בודק איכות/i,
  coder: /^מחשב (2|שני)$/,
  watchdog: /שומר סוכנים/,
  bugHunter: /צייד באגים/,
  dailyQaAgent: /^QA יומי/,
  disk: /ניקוי דיסק/,
  boardRefresh: /רענון (התור|לוח)/,
} as const;
