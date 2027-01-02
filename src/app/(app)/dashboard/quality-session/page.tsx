'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Bell, Camera, Crown, Ruler, Star, Timer, Zap, ZoomIn } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { getViewMode, useIsSuperUser } from '@/lib/impersonation';
import { GROUP_HEX, GROUP_ON_HEX } from '@/lib/utils';
import { Figure } from '@/components/BidiText';
import { PackShareFlow, type PackChoice } from '@/components/share/PackShareFlow';
import { ShareSheet } from '@/components/ShareSheet';
import { fetchFeedItemByActivity } from '@/lib/feed-client';
import { withoutHeartRate, type FeedItem } from '@/lib/feed/project';
import { fmtPace, type Pack } from '@/lib/pack-stories/model';
import { readClock } from '@/lib/quality-session/clock';
import { previewHidesShare, useQualitySessionAccessState } from '@/lib/quality-session/use-access';
import {
  fromMinutes, isNew, packRuns, runnersOf, shareTitle, suggestOrder,
  type QsClock, type QsRunner, type QsSession, type SortKey,
} from '@/lib/quality-session/model';
import {
  mainSet, paceOver, parseParts, partLabelIn, repUnit, targetFor,
  type Parsed, type Part, type PlanRep, type SetTarget,
} from '@/lib/quality-session/parts';
import { InlineIcon } from '@/components/ui/InlineIcon';
import { SessionPhotos } from '@/components/quality-session/SessionPhotos';
import './quality-session.css';

// The quality session for Instagram: on a quality morning, ONE runner per pack,
// shared the way that runner would share the run themselves, titled as the pack
// ("דבוקה 1 · 6×1000" — this is what pack 1 ran). Pick on a scatter of km against
// the main set's pace and a list under it (one row per runner), look at the run
// part by part against the plan, then the workout share editor opens on that
// run's own feed item. The super user's, and whoever has the "אינסטגרם" switch on
// the roles screen (lib/quality-session/access.ts); GET /api/quality-session
// answers 403 to anyone else. Design:
// ~/.cache/madregot/mockups/quality-session-v2.html.
//
// `?at=2026-09-29T08:00` makes it that moment (lib/quality-session/clock.ts):
// the day is that day, and a run not finished by then isn't there yet.

const REFRESH_MS = 60_000;
const COLOR: Record<0 | Pack, string> = { 0: '#8E8E93', 1: GROUP_HEX[0], 2: GROUP_HEX[1], 3: GROUP_HEX[2], 4: GROUP_HEX[3] };
/** What is written on it. */
const onColor = (p: 0 | Pack) => (p ? GROUP_ON_HEX[p - 1] : '#ffffff');
const ltr = (c: React.ReactNode) => <bdi dir="ltr">{c}</bdi>;
/** The page's words, with the names of packs and of a run's parts. */
function useWords() {
  const tr = useTranslations('qualitySession');
  const tc = useTranslations('common');
  const km = tc('km');
  const partName: Record<Part['kind'], string> = { warm: tr('part_warm'), cool: tr('part_cool'), run: tr('part_run'), set: '' };
  return {
    tr, km, partName,
    dayNames: tc.raw('dayNames') as string[],
    packName: (p: 0 | Pack) => (p ? tr('pack', { n: p }) : tr('noPack')),
    label: (p: Part) => partLabelIn(p, { km, m: tc('meters') }, partName),
  };
}
const first = (n: string) => n.split(' ')[0] || n;
const initials = (n: string) => n.split(' ').map(w => w[0] || '').join('').slice(0, 2).toUpperCase();
const km1 = (m: number) => (m / 1000).toFixed(1);
const clockText = (sec: number) => {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;

/** A runner as the screen reads them: the parts of their main run, its main set, and what the plan asked of it. */
interface Seen {
  runner: QsRunner;
  parsed: Parsed;
  main: Part | null;
  /** The main set's pace, the scatter's height; null without a set. */
  key: number | null;
  tgt: SetTarget | null;
  /** One pace for the whole set from the plan (the 4 × 45″ descending ones averaged). */
  tgtPace: number | null;
  plan: PlanRep[] | undefined;
  /** The pack's plan had a fartlek (fast km, float km) and this run has none. */
  noFart: boolean;
}

function see(runner: QsRunner, plan: PlanRep[] | undefined): Seen {
  const parsed = parseParts(runner.run.laps);
  const main = mainSet(parsed.parts);
  const tgt = main ? targetFor(main, plan) : null;
  const planFart = !!plan?.some(x => x.unit === 'distance' && Math.abs(x.value - 1000) <= 60 && x.float != null);
  return {
    runner, parsed, main, plan, key: main ? main.p : null, tgt, tgtPace: tgt?.paces.length ? mean(tgt.paces) : null,
    noFart: planFart && !parsed.parts.some(p => p.unit === 'fart'),
  };
}

function vsTarget(d: number, tr: ReturnType<typeof useWords>['tr']) {
  if (Math.abs(d) < 1 || (d > 0 && d <= 3)) return { t: tr('onTarget'), ok: true };
  return d < 0 ? { t: tr('faster', { n: Math.round(-d) }), ok: true } : { t: tr('slower', { n: Math.round(d) }), ok: false };
}

export default function QualitySessionPage() {
  const { tr, packName, dayNames } = useWords();
  const access = useQualitySessionAccessState();
  // A super user previewing someone else's app (view-as) sees what THEY would: the
  // screen used to render nothing at all for that, which read as a page stuck
  // loading (Ofer, 2026-10-20 — three blank opens from the 7:30 push).
  const [viewAs, setViewAs] = useState<string | null>(null);
  useEffect(() => { setViewAs(getViewMode()); }, []);
  const allowed = access === 'yes' && !previewHidesShare(viewAs);
  const isSuper = useIsSuperUser();
  const [clock, setClock] = useState<QsClock | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    setClock(readClock());
    setAsked(new URLSearchParams(window.location.search).get('date'));
  }, []);
  // The real clock moves on its own; a travelled one stays at the moment asked for.
  useEffect(() => {
    if (!clock || clock.travelling) return;
    const t = setInterval(() => setClock(readClock()), REFRESH_MS);
    return () => clearInterval(t);
  }, [clock]);

  const date = (asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : null) || clock?.date || null;
  const { data: sess, error, mutate } = useApi<QsSession>(
    allowed && date ? `/api/quality-session?date=${date}` : null,
    { refreshInterval: clock?.travelling ? 0 : REFRESH_MS },
  );
  // On another day than the clock's, the whole morning is over.
  const nowMin = clock && date === clock.date ? clock.minutes : 24 * 60;

  const [pack, setPack] = useState<0 | Pack>(1);
  const [sortBy, setSortBy] = useState<SortKey>('reps');
  const [zoom, setZoom] = useState(true);
  const [sel, setSel] = useState<Partial<Record<0 | Pack, string>>>({});
  const [done, setDone] = useState<Partial<Record<0 | Pack, boolean>>>({});
  const [detail, setDetail] = useState(false);
  const [shareItem, setShareItem] = useState<FeedItem | null>(null);
  // "שיתוף כל הדבוקות": one look picked on pack 1, drawn on every pack (PackShareFlow).
  const [packShare, setPackShare] = useState<PackChoice[] | null>(null);
  const [askedAll, setAskedAll] = useState(false);
  const [opening, setOpening] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [marking, setMarking] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toast = (t: string) => {
    setToastMsg(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), 2200);
  };
  const rootRef = useRef<HTMLDivElement>(null);
  // Set when the card went out; read when the editor closes.
  const shared = useRef(false);
  const top = () => rootRef.current?.scrollIntoView({ block: 'start' });

  const packs = useMemo(() => {
    if (!sess) return [] as Array<0 | Pack>;
    const ps: Array<0 | Pack> = packRuns(sess, 4, nowMin).length ? [1, 2, 3, 4] : [1, 2, 3];
    return packRuns(sess, 0, nowMin).length ? [...ps, 0 as const] : ps;
  }, [sess, nowMin]);
  const byPack = useMemo(() => {
    const out: Partial<Record<0 | Pack, Seen[]>> = {};
    if (sess) for (const p of [0, 1, 2, 3, 4] as Array<0 | Pack>) out[p] = runnersOf(packRuns(sess, p, nowMin)).map(r => see(r, p ? sess.plan[p] : undefined));
    return out;
  }, [sess, nowMin]);
  const seen = useMemo(() => byPack[pack] || [], [byPack, pack]);
  const sorted = useMemo(() => seen.slice().sort(sortBy === 'km'
    ? (a, b) => b.runner.run.dist - a.runner.run.dist
    : (a, b) => (a.key ?? Infinity) - (b.key ?? Infinity) || b.runner.run.dist - a.runner.run.dist), [seen, sortBy]);
  const picked = seen.find(s => s.runner.run.id === sel[pack]) || null;

  // Every pack with runners, its runners longest first, and who is on its card: the one
  // picked on this screen, else the longest run of the morning.
  const packChoices = useMemo<PackChoice[]>(() => ([1, 2, 3, 4] as Pack[]).flatMap(p => {
    const list = (byPack[p] || []).slice().sort((a, b) => suggestOrder(a.runner, b.runner));
    if (!list.length) return [];
    const runners = list.map(s => ({ id: s.runner.run.id, name: s.runner.run.name, km: s.runner.run.dist / 1000, paceSec: s.runner.run.pace || null }));
    const chosen = list.some(s => s.runner.run.id === sel[p]) ? sel[p]! : runners[0].id;
    return [{ pack: p, title: shareTitle(p, sess?.workout ?? null), runners, chosen }];
  }), [byPack, sel, sess]);
  // From the feed's card (?all=1): straight into the one-look flow, once.
  useEffect(() => {
    if (askedAll || !packChoices.length || typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('all') === '1') { setAskedAll(true); setPackShare(packChoices); }
  }, [askedAll, packChoices]);

  if (!allowed) {
    const exitViewAs = () => { localStorage.removeItem('view_as_role'); window.location.reload(); };
    return (
      <div className="qsx" dir="rtl">
        <Link href="/feed" className="back">{tr('feed')}</Link>
        <h1 className="ttl">{tr('title')}</h1>
        {previewHidesShare(viewAs) && access === 'yes' ? (
          <div className="card empty">
            {tr('otherView')}
            <button className="try" onClick={exitViewAs}>{tr('exitView')}</button>
          </div>
        ) : access === 'no' ? (
          <div className="card empty">{tr('notOpen')}</div>
        ) : (
          <div className="note">{tr('loading')}</div>
        )}
      </div>
    );
  }

  // "שלישי · 22.9", from the session's date: `label` from the server is Hebrew only.
  const dayLabel = (iso: string) => {
    const [y, mo, d] = iso.split('-').map(Number);
    return `${dayNames[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]} · ${d}.${mo}`;
  };
  const title = !sess ? undefined : sess.workout?.name ? <><Figure text={sess.workout.name} /> · {dayLabel(sess.date)}</> : tr('workoutOn', { day: dayLabel(sess.date) });
  const runners = packs.reduce<number>((n, p) => n + (byPack[p]?.length || 0), 0);

  const openShare = async () => {
    if (!picked || opening) return;
    setOpening(true);
    try {
      const { item } = await fetchFeedItemByActivity(picked.runner.run.id);
      if (!item?.activity) throw new Error('no activity');
      // The runner's own card, heart rate out as on the pack stories, the title the pack's.
      const bare = withoutHeartRate(item);
      setShareItem({ ...bare, activity: { ...bare.activity!, activityName: shareTitle(pack, sess?.workout ?? null) } });
    } catch {
      toast(tr('runNotOpened'));
    } finally {
      setOpening(false);
    }
  };
  // The 7:30 push, sent to his own phone now, opening at the moment the screen is at.
  const sendPush = async () => {
    if (!date || pushing) return;
    setPushing(true);
    try {
      const at = clock?.travelling ? `${clock.date}T${fromMinutes(clock.minutes)}` : undefined;
      const res = await fetch('/api/quality-session', {
        method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ date, at }),
      });
      toast(res.ok ? tr('pushSent') : res.status === 404 ? tr('notQualityDay') : tr('sendFailed'));
    } catch {
      toast(tr('sendFailed'));
    } finally {
      setPushing(false);
    }
  };
  // The super user's mark: a quality day whatever the plan says, the feed row all day.
  const markSpecial = async (special: boolean) => {
    if (!date || marking) return;
    setMarking(true);
    try {
      const res = await fetch('/api/quality-session', {
        method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ date, special }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await mutate();
      toast(special ? tr('markedSpecial') : tr('unmarked'));
    } catch {
      toast(tr('saveFailed'));
    } finally {
      setMarking(false);
    }
  };
  // Only a card that went out counts the pack as done. Closing the editor without
  // sharing (the X, or a dismissed share sheet) leaves him on the runner he was at.
  const closeShare = () => {
    setShareItem(null);
    if (!shared.current) return;
    shared.current = false;
    const next = { ...done, [pack]: true };
    setDone(next);
    const nxt = packs.find(p => !next[p] && byPack[p]?.length);
    toast(nxt != null ? tr('nextPack', { done: packName(pack), next: packName(nxt) }) : tr('allPacksDone'));
    if (nxt != null) setPack(nxt);
    setDetail(false);
    top();
  };
  const pick = (id: string) => setSel(s => ({ ...s, [pack]: id }));

  return (
    <div ref={rootRef} className="qsx" dir="rtl">
      {toastMsg && <div className="toast">{toastMsg}</div>}
      {detail && picked ? (
        <Detail s={picked} pack={pack} onBack={() => { setDetail(false); top(); }} onShare={openShare} opening={opening} />
      ) : (
        <>
          <Link href="/feed" className="back">{tr('feed')}</Link>
          <h1 className="ttl">{title || tr('title')}</h1>
          {clock?.travelling && (
            <div className="travel">
              <InlineIcon icon={Timer} /> {tr.rich('asIf', { time: fromMinutes(clock.minutes), date: clock.date.split('-').reverse().slice(0, 2).join('.'), bdi: ltr })}
              <a href="?at=off">{tr('backToNow')}</a>
            </div>
          )}
          {sess?.workout && (
            <button className="try" disabled={pushing} onClick={sendPush}>
              <InlineIcon icon={Bell} /> {pushing ? tr('sending') : tr('sendMe')}
            </button>
          )}
          {sess && !sess.workout && <div className="note">{tr('planNotQuality')}</div>}
          {sess && isSuper && !sess.workout && (
            <button className="try" disabled={marking} onClick={() => markSpecial(true)}>
              <InlineIcon icon={Star} /> {marking ? tr('saving') : tr('markDay')}
            </button>
          )}
          {sess?.workout?.special && (
            <div className="note">
              <InlineIcon icon={Star} /> {tr('specialDay')}
              {isSuper && <button className="unmark" disabled={marking} onClick={() => markSpecial(false)}>{tr('remove')}</button>}
            </div>
          )}
          {sess && (
            <div className="live"><i />{clock?.travelling ? tr('asOf') : tr('live')} · {tr('finished', { n: runners })}</div>
          )}
          {/* Only before the first answer: a refresh keeps the morning on screen. */}
          {!sess && !error && <div className="note">{tr('loading')}</div>}
          {error && !sess && (
            <div className="note">
              {tr('loadFailed')}
              <button className="try" onClick={() => { void mutate(); }}>{tr('retry')}</button>
            </div>
          )}
          {sess && (
            <>
              <div className="tabs">
                {packs.map(p => (
                  <button key={p} className={p === pack ? 'on' : ''} style={{ ['--c' as string]: COLOR[p] }} onClick={() => setPack(p)}>
                    <i />{p ? p : tr('without')} · {byPack[p]?.length || 0}{done[p] ? ' ✓' : ''}
                  </button>
                ))}
              </div>
              {seen.length === 0 ? (
                <div className="card empty">{tr('noRunsIn', { pack: packName(pack) })}</div>
              ) : (
                <>
                  <Scatter seen={seen} pack={pack} zoom={zoom} setZoom={setZoom} sel={sel[pack]} onPick={pick} />
                  <div className="sort">
                    <button className={sortBy === 'reps' ? 'on f' : ''} onClick={() => setSortBy('reps')}><InlineIcon icon={Zap} className="me-1" />{tr('byPace')}</button>
                    <button className={sortBy === 'km' ? 'on k' : ''} onClick={() => setSortBy('km')}><InlineIcon icon={Ruler} className="me-1" />{tr('byKm')}</button>
                  </div>
                  <div className="card rows">
                    {sorted.map((s, i) => <Row key={s.runner.run.id} s={s} i={i} seen={seen} on={sel[pack] === s.runner.run.id} onPick={() => pick(s.runner.run.id)} />)}
                  </div>
                </>
              )}
              {/* After the session: the photographer's album, as one card in the feed (#106). */}
              <SessionPhotos date={sess.date} />
              <div className="foot">
                <div className="done">
                  {packs.map(p => {
                    const who = byPack[p]?.find(s => s.runner.run.id === sel[p]);
                    return <span key={p} className={done[p] ? 'ok' : ''}>{done[p] ? '✓ ' : ''}{packName(p)}{who ? `: ${first(who.runner.run.name)}` : ''}</span>;
                  })}
                </div>
                {packChoices.length > 1 && (
                  <button className="btn all" onClick={() => setPackShare(packChoices)}>{tr('shareAll')}</button>
                )}
                <button className="btn" disabled={!picked} onClick={() => { setDetail(true); top(); }}>
                  {picked ? tr.rich('toRunner', { name: first(picked.runner.run.name), bdi: ltr }) : tr('pickRunner', { pack: packName(pack) })}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {packShare && (
        <PackShareFlow packs={packShare} onClose={() => setPackShare(null)} onShared={p => setDone(d => ({ ...d, [p]: true }))} />
      )}
      {shareItem && (
        <ShareSheet subject={{ kind: 'workout', item: shareItem }} onClose={closeShare} onShared={() => { shared.current = true; }} />
      )}
    </div>
  );
}

function crowns(seen: Seen[]) {
  const topK = seen.reduce((a, b) => (b.runner.run.dist > a.runner.run.dist ? b : a));
  const keyed = seen.filter(s => s.key != null);
  const topF = keyed.length ? keyed.reduce((a, b) => ((b.key as number) < (a.key as number) ? b : a)) : null;
  return { topK, topF };
}

/** The pack's line on the scatter: what the plan asked of the main set, as most of the pack ran it. */
function packTarget(seen: Seen[]): number | null {
  const ts = seen.map(s => s.tgtPace).filter((t): t is number => t != null).sort((a, b) => a - b);
  return ts.length ? ts[ts.length >> 1] : null;
}

// The scatter, in an assumed box: names are placed only where they fit, and that is decided in pixels.
const SC_W = 330, SC_H = 280;

/** The smallest step that puts at most five ticks on the range (and so at least two). */
function niceStep(range: number, steps: number[]): number {
  return steps.find(s => range / s <= 5) ?? steps[steps.length - 1];
}

function Scatter({ seen, pack, zoom, setZoom, sel, onPick }: {
  seen: Seen[]; pack: 0 | Pack; zoom: boolean; setZoom: (z: boolean) => void; sel?: string; onPick: (id: string) => void;
}) {
  const { tr, packName } = useWords();
  const pts = seen.filter(s => s.key != null);
  if (!pts.length) return <div className="card empty">{tr('noSetsIn', { pack: packName(pack) })}</div>;
  const xs = pts.map(s => s.runner.run.dist / 1000).sort((a, b) => a - b);
  const ys = pts.map(s => s.key as number).sort((a, b) => a - b);
  const q = (a: number[], f: number) => a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))];
  // Zoomed on the crowd: the far ones are pinned to the edge, dashed.
  let [x0, x1] = zoom ? [q(xs, 0.15), q(xs, 0.9)] : [xs[0], xs[xs.length - 1]];
  let [y0, y1] = zoom ? [q(ys, 0.1), q(ys, 0.85)] : [ys[0], ys[ys.length - 1]];
  const tgt = packTarget(seen);
  if (tgt != null) { y0 = Math.min(y0, tgt); y1 = Math.max(y1, tgt); }
  const px = (x1 - x0) * 0.12 || 1, py = (y1 - y0) * 0.15 || 5;
  x0 -= px; x1 += px; y0 -= py; y1 += py;
  const X = (v: number) => Math.min(Math.max((v - x0) / (x1 - x0), 0), 1);
  const Y = (v: number) => Math.min(Math.max((y1 - v) / (y1 - y0), 0), 1);
  const at = (s: Seen) => ({ x: X(s.runner.run.dist / 1000), y: Y(s.key as number) });
  // Drawn inside a margin, so a dot pinned to an edge stays off the axis and its numbers.
  const pct = (v: number) => `${5 + v * 90}%`;
  const isOut = ({ x, y }: { x: number; y: number }) => x === 0 || x === 1 || y === 0 || y === 1;
  const hidden = pts.filter(s => isOut(at(s))).length;

  // The step is picked from the range, so a zoom on a tight pack (paces 3 s apart) still has numbers on its axis.
  const yStep = niceStep(y1 - y0, [1, 2, 5, 10, 15, 30, 60]), xStep = niceStep(x1 - x0, [0.5, 1, 2, 5]);
  const yTicks: number[] = [], xTicks: number[] = [];
  for (let v = Math.ceil(y0 / yStep) * yStep; v <= y1; v += yStep) yTicks.push(v);
  for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1; v += xStep) xTicks.push(v);

  // Names where they fit, the picked one first and always.
  const placed: number[][] = [];
  const names: Array<{ s: Seen; x: number; y: number }> = [];
  for (const s of pts.slice().sort((a, b) => Number(b.runner.run.id === sel) - Number(a.runner.run.id === sel))) {
    const p = at(s), x = (0.05 + p.x * 0.9) * SC_W, y = (0.95 - p.y * 0.9) * SC_H + 20;
    const w = first(s.runner.run.name).length * 6.5 + 8;
    const box = [x - w / 2, y, x + w / 2, y + 14];
    const hit = placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))
      || pts.some(o => o !== s && Math.abs((0.05 + at(o).x * 0.9) * SC_W - x) < 18 + w / 2 && Math.abs((0.95 - at(o).y * 0.9) * SC_H - (y + 7)) < 16);
    if (hit && s.runner.run.id !== sel) continue;
    placed.push(box);
    names.push({ s, x: p.x, y });
  }

  return (
    <div className="card">
      <div className="zoom">
        <button className={zoom ? 'on' : ''} onClick={() => setZoom(true)}><InlineIcon icon={ZoomIn} /> {tr('zoom')}</button>
        <button className={zoom ? '' : 'on'} onClick={() => setZoom(false)}>{tr('all')}</button>
        <span>{zoom && hidden ? tr('atEdges', { n: hidden }) : tr('runners', { n: pts.length })}</span>
      </div>
      <div className="axy">{tr('axisY')}</div>
      <div className="sc" style={{ height: SC_H }}>
        {yTicks.map(v => (
          <span key={`y${v}`}>
            <div className="grid" style={{ bottom: pct(Y(v)) }} />
            <span className="gl" style={{ bottom: pct(Y(v)) }}>{fmtPace(v)}</span>
          </span>
        ))}
        {xTicks.map(v => <span key={`x${v}`} className="xl" style={{ left: pct(X(v)) }}>{v}</span>)}
        {tgt != null && <div className="tgt" style={{ bottom: pct(Y(tgt)) }}><span>{tr('target', { pace: fmtPace(tgt) })}</span></div>}
        {pts.map(s => {
          const p = at(s);
          return (
            <button key={s.runner.run.id} className={`dot ${sel === s.runner.run.id ? 'on' : ''} ${isOut(p) ? 'out' : ''}`}
              style={{ ['--c' as string]: COLOR[s.runner.run.pack], ['--on' as string]: onColor(s.runner.run.pack), left: pct(p.x), bottom: pct(p.y) }}
              onClick={() => onPick(s.runner.run.id)} aria-label={s.runner.run.name}>
              {initials(s.runner.run.name)}
            </button>
          );
        })}
        {names.map(({ s, x, y }) => <span key={`n${s.runner.run.id}`} className="nm" style={{ left: pct(x), top: y }}>{first(s.runner.run.name)}</span>)}
      </div>
      <div className="axx">{tr('axisX')}</div>
    </div>
  );
}

function Row({ s, i, seen, on, onPick }: { s: Seen; i: number; seen: Seen[]; on: boolean; onPick: () => void }) {
  const { tr, km, label } = useWords();
  const { topK, topF } = crowns(seen);
  const r = s.runner.run;
  const sets = s.parsed.parts.filter(p => p.kind === 'set');
  return (
    <button className={`r ${on ? 'on' : ''}`} onClick={onPick}>
      <div className="top">
        <span className="rk">{i + 1}</span>
        <b className="n" dir="ltr">{r.name}</b>
        {s === topF && <span className="crown f"><InlineIcon icon={Crown} /> {tr('fastest')}</span>}
        {s === topK && <span className="crown k"><InlineIcon icon={Crown} /> {tr('longest')}</span>}
        {isNew(r) && <span className="new">{tr('new')}</span>}
        <span className="km">{km1(r.dist)} {km}</span>
      </div>
      <div className="parts">
        {sets.map((p, k) => <span key={k} className={`chip ${p === s.main ? 'main' : ''}`}>{label(p)}</span>)}
        {!sets.length ? <span className="chip miss">{s.noFart ? tr('noFartlek') : r.laps.length > 1 ? tr('noReps') : tr('noLaps')}</span>
          : s.noFart && <span className="chip miss">{tr('noFartlek')}</span>}
      </div>
      {s.main && <MainBars s={s} />}
    </button>
  );
}

function MainBars({ s }: { s: Seen }) {
  const { tr } = useWords();
  const main = s.main as Part;
  const fart = main.unit === 'fart';
  const reps = main.reps.map(l => l.p);
  const t = s.tgtPace;
  const ref = t ?? main.p;
  let lo = Math.min(...reps, ref) - 4, hi = Math.max(...reps, ref) + 4;
  if (hi - lo < 30) { const c = (hi + lo) / 2; lo = c - 15; hi = c + 15; }
  const H = (p: number) => 18 + ((hi - p) / (hi - lo)) * 82;
  const fl = fart ? paceOver(main.floats) : null;
  const vs = t != null ? vsTarget(main.p - t, tr) : null;
  return (
    <>
      <div className="bars">
        {reps.map((p, k) => <u key={k} className={p > ref + 8 ? 'slow' : ''} style={{ height: `${H(p)}%` }} />)}
        {t != null && <div className="tl" style={{ bottom: `${H(t)}%` }} />}
      </div>
      <div className="vs">
        <span>{fart ? tr('fast') : tr('average')} <b>{fmtPace(main.p)}</b>{vs && <> <span className={vs.ok ? 'ok' : 'bad'}>({vs.t})</span></>}</span>
        {fl != null && <span>{tr('easy')} <b>{fmtPace(fl)}</b></span>}
        <span>{s.tgt ? `${main.reps.length}/${s.tgt.planned}` : main.reps.length} {fart ? tr('fastKms') : tr('reps')}</span>
      </div>
    </>
  );
}

/** "10×1k", "4×45″", "חימום": a part's name in the strip, where space is short. */
function shortLabel(p: Part, partName: Record<Part['kind'], string>) {
  if (p.kind !== 'set') return partName[p.kind];
  return `${p.reps.length}×${p.unit === 'fart' ? '1k' : repUnit(p, { km: 'k', m: 'm' }).replace(' ', '')}`;
}
// The strip's width, assumed, to decide which labels fit.
const STRIP_W = 330;

function Detail({ s, pack, onBack, onShare, opening }: {
  s: Seen; pack: 0 | Pack; onBack: () => void; onShare: () => void; opening: boolean;
}) {
  const { tr, km, packName, partName, label } = useWords();
  const [part, setPart] = useState<number | null>(null);
  const run = s.runner.run;
  const P = s.parsed.parts;
  const tot = P.reduce((a, p) => a + p.s, 0) || 1;
  const fl = P.map(p => Math.max(p.s / tot, 0.05)), flSum = fl.reduce((a, x) => a + x, 0);
  const show = part == null ? P.map((_, k) => k) : [part];
  const mainLbl = !s.main ? tr('paceMain') : s.main.unit === 'fart' ? tr('paceFast') : tr('paceIn', { part: label(s.main) });
  return (
    <>
      <button className="back" onClick={onBack}>› {packName(pack)}</button>
      <div className="hd">
        <div className="av" style={{ background: COLOR[pack], color: onColor(pack) }}>{initials(run.name)}</div>
        <div>
          <b dir="ltr">{run.name}</b>
          <div className="sub">{packName(pack)} · {tr.rich('finishedAt', { time: run.end, bdi: ltr })}</div>
        </div>
      </div>
      <div className="kp">
        <div><b>{(run.dist / 1000).toFixed(2)}</b><span>{km}</span></div>
        <div><b>{s.key != null ? fmtPace(s.key) : '–'}</b><span>{mainLbl}</span></div>
        <div><b>{clockText(run.dur)}</b><span>{tr.rich('timeAndPace', { pace: fmtPace(run.pace), bdi: ltr })}</span></div>
      </div>
      {P.length ? (
        <>
          <div className="pstrip">
            {P.map((p, k) => {
              const t = shortLabel(p, partName), w = (fl[k] / flSum) * STRIP_W;
              return (
                <button key={k} className={`${p.kind === 'set' ? `s${p === s.main ? ' main' : ''}` : 'w'} ${part === k ? 'on' : ''}`}
                  style={{ flex: fl[k] }} onClick={() => setPart(part === k ? null : k)} aria-label={label(p)}>
                  <span dir="ltr">{t.length * 6.2 + 6 < w ? t : ''}</span>
                </button>
              );
            })}
          </div>
          <div className="stripl">
            {part == null ? tr('touchPart') : <button onClick={() => setPart(null)}>{tr('allParts')}</button>}
          </div>
          {show.map(k => <PartCard key={k} s={s} p={P[k]} />)}
        </>
      ) : <div className="note">{tr('noParts')}</div>}
      <div className="foot">
        <button className="btn" disabled={opening} onClick={onShare}>{opening ? '…' : <><InlineIcon icon={Camera} className="me-1.5" />{tr('howToShare')}</>}</button>
      </div>
    </>
  );
}

function PartCard({ s, p }: { s: Seen; p: Part }) {
  const { tr, km, partName, label } = useWords();
  if (p.kind !== 'set') {
    return (
      <div className="card part">
        <h3>{partName[p.kind]} <small>{km1(p.m)} {km}</small></h3>
        <div className="sum"><span>{tr('pace')} <b>{fmtPace(p.p)}</b></span><span>{tr('time')} <b>{clockText(p.s)}</b></span></div>
      </div>
    );
  }
  const fart = p.unit === 'fart';
  const tgt = p === s.main ? s.tgt : targetFor(p, s.plan);
  // A column per rep; in a fartlek, the float after each fast km is written under it.
  const cols: Array<{ p: number; after?: number }> = [];
  if (fart) {
    for (const l of s.parsed.laps.slice(p.from, p.to + 1)) {
      const role = s.parsed.role[l.i];
      if (role === 'F') cols.push({ p: l.p });
      else if (role === 'f' && cols.length) cols[cols.length - 1].after = l.p;
    }
  } else for (const l of p.reps) cols.push({ p: l.p });
  const best = Math.min(...cols.map(c => c.p));
  const paces = tgt?.paces || [];
  const one = paces.length > 0 && paces.every(x => x === paces[0]) ? paces[0] : null;
  const all = [...cols.map(c => c.p), ...(one != null ? [one] : [])];
  let lo = Math.min(...all) - 6, hi = Math.max(...all) + 6;
  if (hi - lo < 40) { const c = (hi + lo) / 2; lo = c - 20; hi = c + 20; }
  const H = (v: number) => 12 + ((hi - v) / (hi - lo)) * 70;
  const fl = fart ? paceOver(p.floats) : null;
  const sub = fart ? tr('fartlekSub') : p.rest ? tr('walkRest', { time: clockText(p.rest / Math.max(1, p.reps.length)) }) : '';
  return (
    <div className="card part">
      <h3>{label(p)} {sub && <small>{sub}</small>}</h3>
      <div className="sum">
        <span>{fart ? tr('fast') : tr('average')} <b>{fmtPace(p.p)}</b></span>
        {fl != null && <span>{tr('easy')} <b>{fmtPace(fl)}</b></span>}
        {paces.length > 1 && one == null && <span>{tr.rich('inPlan', { paces: paces.map(fmtPace).join(' → '), bdi: ltr })}</span>}
        {tgt && <span>{p.reps.length}/{tgt.planned} {fart ? tr('fastKms') : tr('reps')}</span>}
      </div>
      <div className="pb">
        {cols.map((c, k) => (
          <div key={k} className="c">
            <em>{fmtPace(c.p)}</em>
            <u className={c.p === best ? 'best' : ''} style={{ height: `${H(c.p)}%` }} />
            <s>{c.after != null ? fmtPace(c.after) : k + 1}</s>
          </div>
        ))}
        {one != null && <div className="tl" style={{ bottom: `${H(one)}%` }}><span>{tr('target', { pace: fmtPace(one) })}</span></div>}
      </div>
      {fart
        ? <div className="leg"><span><i />{tr('legendFast')}</span><span className="mute">{tr('legendEasy')}{tgt?.float ? <> {tr.rich('legendTarget', { pace: fmtPace(tgt.float), bdi: ltr })}</> : null}</span></div>
        : <div style={{ height: 16 }} />}
    </div>
  );
}
