'use client';

// Race Pace host for the web app (flag `race_pace_game`). The engine (lib/games/race-pace/engine.ts) plays the game on
// the canvas; this screen draws the menus around it, reads the bests from /api/games/race-pace and saves a finished
// run there. While migration 470 is unapplied the board read answers 503 and the game still plays, with nothing saved.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { isNewPersonalBest } from '@/lib/games/race-pace/scores';
import {
  CHARACTERS, COURSE_LIST, GAME_H, PACKS, createRacePace, renderPortrait,
  type CharacterId, type CourseId, type PackId, type GameState, type RacePaceHandle, type StateInfo,
} from '@/lib/games/race-pace/engine';

interface BoardRow { athleteId: string; name: string; avatarUrl: string | null; meters: number; me: boolean }
interface Bests { personalBest: number | null; clubBest: { name: string; meters: number } | null; board: BoardRow[] }
type Saved = 'unknown' | 'on' | 'not_set_up';

const COURSE_KEY = 'race_pace_course';
const MUTE_KEY = 'race_pace_muted';
const PACK_KEY = 'race_pace_pack';
const RUNNER_KEY = 'race_pace_runner';
const readRunner = (): CharacterId => { const v = readLocal(RUNNER_KEY); return v === 'josel' || v === 'shalev' ? v : 'club'; };
const PACK_IDS: PackId[] = [1, 2, 3];
const readPack = (): PackId => { const v = Number(readLocal(PACK_KEY)); return v === 2 || v === 3 ? v : 1; };
const paceText = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const readLocal = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const writeLocal = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

export function RacePaceGame({ fontClass }: { fontClass?: string }) {
  const t = useTranslations('racePace');
  const locale = useLocale();
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<RacePaceHandle | null>(null);
  const [state, setState] = useState<GameState>('ready');
  const [info, setInfo] = useState<StateInfo | null>(null);
  const [course, setCourse] = useState<CourseId>(() => (readLocal(COURSE_KEY) === 'valencia' ? 'valencia' : 'yarkon'));
  const [muted, setMuted] = useState(() => readLocal(MUTE_KEY) === '1');
  const [pack, setPack] = useState<PackId>(readPack);
  const [runner, setRunner] = useState<CharacterId>(readRunner);
  const [bests, setBests] = useState<Record<string, Bests>>({});
  const [saved, setSaved] = useState<Saved>('unknown');
  // The same value for onEnd, which keeps the callback it was given when the run started.
  const savedRef = useRef<Saved>('unknown');
  const markSaved = (v: Saved) => { savedRef.current = v; setSaved(v); };
  const [result, setResult] = useState<{ meters: number; isPb: boolean; gelsUsed: number } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const courseRef = useRef(course);
  courseRef.current = course;
  // Bests from this visit, for when the scores aren't saved on the server yet.
  const sessionBest = useRef<Record<string, number>>({});
  // The server's newest run mark, and the one held when the current run started: a save must bring back a mark from
  // before the run, so one that arrives during it waits for the next run.
  const latestToken = useRef<string | null>(null);
  const runToken = useRef<string | null>(null);
  const keepToken = (body: { runToken?: unknown }) => { if (typeof body.runToken === 'string') latestToken.current = body.runToken; };
  const startRun = () => { setResult(null); runToken.current = latestToken.current; gameRef.current?.start(); };

  const fmt = useCallback((m: number) => t('meters', { m: Math.floor(m).toLocaleString(locale === 'he' ? 'he-IL' : 'en-US') }), [t, locale]);

  const load = useCallback(async (c: CourseId) => {
    try {
      const res = await fetch(`/api/games/race-pace?course=${c}`, { headers: await bearerHeaders(false), cache: 'no-store' });
      if (res.status === 503) { markSaved('not_set_up'); return; }
      if (!res.ok) return;
      markSaved('on');
      const body = (await res.json()) as Bests & { runToken?: unknown };
      keepToken(body);
      setBests((b) => ({ ...b, [c]: body }));
    } catch { /* offline: the game still plays */ }
  }, []);

  const onEnd = useCallback(async (i: StateInfo) => {
    const c = courseRef.current;
    // Undefined while the saved best is not known: then only an earlier run of this visit can be beaten here, and
    // the server's answer to the save says whether it was a best.
    const savedBest = bests[c] ? bests[c].personalBest : undefined;
    setResult({ meters: i.meters, isPb: isNewPersonalBest(i.meters, savedBest, sessionBest.current[c]), gelsUsed: i.gelsUsed });
    sessionBest.current[c] = Math.max(sessionBest.current[c] ?? 0, i.meters);
    setSaveFailed(false);
    if (i.meters <= 0) return;
    // Scores aren't switched on on the server yet (the board read answered 503): nothing to save, and the
    // "not saved yet" note already says so, so no request and no "couldn't save" line.
    if (savedRef.current === 'not_set_up') return;
    try {
      const res = await fetch('/api/games/race-pace', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ course: c, meters: i.meters, durationMs: i.durationMs, gelsUsed: i.gelsUsed, runToken: runToken.current }),
      });
      if (res.status === 503) { markSaved('not_set_up'); return; }
      if (!res.ok) { setSaveFailed(true); return; }
      markSaved('on');
      const body = (await res.json()) as Bests & { newPersonalBest?: boolean; runToken?: unknown };
      keepToken(body);
      setBests((b) => ({ ...b, [c]: body }));
      if (typeof body.newPersonalBest === 'boolean') {
        const pb = body.newPersonalBest;
        setResult((r) => (r && r.meters === i.meters ? { ...r, isPb: pb } : r));
      }
    } catch { setSaveFailed(true); }
  }, [bests]);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  // the engine lives as long as the screen
  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const game = createRacePace({
      canvas,
      touchTarget: frame,
      course: courseRef.current,
      pack: readPack(),
      character: readRunner(),
      muted: readLocal(MUTE_KEY) === '1',
      reducedMotion: !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      onState: (s, i) => {
        setState(s);
        setInfo(i);
        if (s === 'over') void onEndRef.current(i);
      },
    });
    gameRef.current = game;
    const fit = () => { const r = frame.getBoundingClientRect(); if (r.height) game.resize((GAME_H * r.width) / r.height); };
    fit();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    ro?.observe(frame);
    return () => { ro?.disconnect(); game.destroy(); gameRef.current = null; };
  }, []);

  useEffect(() => { void load(course); }, [course, load]);

  // the PB and club-best lines on the road follow the course
  useEffect(() => {
    const b = bests[course];
    gameRef.current?.setBests({
      personalBest: b?.personalBest ?? sessionBest.current[course] ?? null,
      clubBest: b?.clubBest?.meters ?? null,
    });
  }, [bests, course, state]);

  const pickCourse = (c: CourseId) => {
    setCourse(c);
    writeLocal(COURSE_KEY, c);
    gameRef.current?.setCourse(c);
  };
  const pickRunner = (c: CharacterId) => {
    setRunner(c);
    writeLocal(RUNNER_KEY, c);
    gameRef.current?.setCharacter(c);
  };
  const pickPack = (p: PackId) => {
    setPack(p);
    writeLocal(PACK_KEY, String(p));
    gameRef.current?.setPack(p);
  };
  const toggleSound = () => {
    const m = !muted;
    setMuted(m);
    writeLocal(MUTE_KEY, m ? '1' : '0');
    gameRef.current?.setMuted(m);
  };

  const b = bests[course];
  const myBest = b?.personalBest ?? sessionBest.current[course] ?? null;
  const btn = 'min-h-[52px] rounded-xl px-8 text-[22px] font-bold text-[#0b1230] bg-[#9bee3b] shadow-[0_5px_0_#5aa315] active:translate-y-[3px] active:shadow-[0_2px_0_#5aa315] focus-visible:outline focus-visible:outline-3 focus-visible:outline-white';
  const link = 'min-h-11 px-3 text-[15px] text-[#a9b6e6] underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-white';
  const layer = 'absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center';
  const scrim = 'bg-[#0b1230]/90';
  const panel = 'rounded-xl border-[3px] border-[#24337a] bg-[#131d48]';
  const board = (rows: BoardRow[]) => (
    <ol className={cn(panel, 'w-full max-w-xs')} aria-label={t('board')}>
      {rows.slice(0, 5).map((r, i) => (
        <li key={r.athleteId} className={cn('grid grid-cols-[28px_1fr_auto] border-t border-[#24337a] px-3 py-1.5 text-start text-[15px] first:border-t-0', r.me && 'bg-[#1f62d8]/25')}>
          <span>{i + 1}</span><span className="truncate">{r.name}</span><b className={cn(i === 0 && 'text-[#f0b429]')} dir="ltr">{fmt(r.meters)}</b>
        </li>
      ))}
    </ol>
  );

  return (
    <div className={cn('fixed inset-0 z-50 grid place-items-center bg-[#0b1230] text-[#f3f6ff] select-none', fontClass)}
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div ref={frameRef} className="relative h-full w-full touch-none overflow-hidden sm:aspect-[9/16] sm:h-[min(100dvh,900px)] sm:w-auto sm:rounded-md sm:shadow-[0_0_0_4px_#1f62d8]">
        <canvas ref={canvasRef} width={288} height={512} className="absolute inset-0 block h-full w-full [image-rendering:pixelated]" aria-label={t('canvasLabel')} />

        {state === 'ready' && (
          <section className={cn(layer, scrim, 'overflow-y-auto')}>
            <h1 className="text-[clamp(40px,12vw,58px)] font-bold leading-none text-white [text-shadow:3px_3px_0_#1f62d8,6px_6px_0_#0b1230]" dir="ltr">RACE PACE</h1>
            <p className="text-[15px] text-[#a9b6e6]">{t('tagline')}</p>
            <div className={cn(panel, 'flex items-end gap-3 px-3 py-2 max-[640px]:hidden [@media(max-height:680px)]:hidden')}>
              <canvas key={runner} ref={(el) => { if (el) renderPortrait(el, 'runner', runner); }} className="h-[140px] w-[90px] [image-rendering:pixelated]" aria-label={t('kitRunner')} />
              <div>
                <canvas ref={(el) => { if (el) renderPortrait(el, 'shoe'); }} className="h-[64px] w-[124px] [image-rendering:pixelated]" aria-label={t('kitShoe')} />
                <small className="mt-1 block text-start text-[13px] text-[#a9b6e6]">{t('kit')}</small>
              </div>
            </div>
            <div className="grid w-full max-w-sm grid-cols-3 gap-2" role="group" aria-label={t('runner')}>
              {CHARACTERS.map((c) => (
                <button key={c.id} type="button" aria-pressed={c.id === runner} onClick={() => pickRunner(c.id)}
                  className={cn(panel, 'flex min-h-11 items-center gap-1.5 p-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white', c.id === runner && 'border-[#ff8a1f] bg-[#1c2a66]')}>
                  <canvas ref={(el) => { if (el) renderPortrait(el, 'runner', c.id); }} className="h-[40px] w-[26px] shrink-0 [image-rendering:pixelated]" aria-hidden="true" />
                  <b className="text-[14px] leading-tight">{t(`runner_${c.id}`)}</b>
                </button>
              ))}
            </div>
            <div className="grid w-full max-w-sm grid-cols-2 gap-2" role="group" aria-label={t('course')}>
              {COURSE_LIST.map((c) => (
                <button key={c.id} type="button" aria-pressed={c.id === course} onClick={() => pickCourse(c.id)}
                  className={cn(panel, 'min-h-11 p-2 text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-white', c.id === course && 'border-[#ff8a1f] bg-[#1c2a66]')}>
                  <b className="block text-[17px]">{t(`course_${c.id}`)}</b>
                  <span className="mt-0.5 block text-[13px] leading-tight text-[#a9b6e6]">{t(`course_${c.id}_sub`)}</span>
                </button>
              ))}
            </div>
            <div className="w-full max-w-sm">
              <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('pack')}>
                {PACK_IDS.map((p) => (
                  <button key={p} type="button" aria-pressed={p === pack} onClick={() => pickPack(p)}
                    className={cn(panel, 'min-h-11 p-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white', p === pack && 'border-[#ff8a1f] bg-[#1c2a66]')}>
                    <b className="block text-[15px]">{t('packOption', { n: p })}</b>
                    <span className="block text-[12px] text-[#a9b6e6]">{t('packTop', { pace: paceText(PACKS[p].topPace) })}</span>
                  </button>
                ))}
              </div>
              <p className="m-0 mt-1 text-[12px] text-[#a9b6e6]">{t('packNote')}</p>
            </div>
            <div className="grid w-full max-w-sm grid-cols-2 gap-2">
              <div className="rounded-lg bg-[#0f1840] px-3 py-1.5 text-start"><span className="block text-[13px] text-[#a9b6e6]">{t('yourBest')}</span><b className="text-lg" dir="ltr">{myBest ? fmt(myBest) : t('noRunYet')}</b></div>
              <div className="rounded-lg bg-[#0f1840] px-3 py-1.5 text-start"><span className="block text-[13px] text-[#a9b6e6]">{t('clubBest')}</span><b className="text-lg text-[#f0b429]">{b?.clubBest ? <><bdi dir="ltr">{fmt(b.clubBest.meters)}</bdi> · {b.clubBest.name}</> : '—'}</b></div>
            </div>
            <button type="button" className={btn} onClick={startRun}>{t('run')}</button>
            <p className="m-0 max-w-[340px] text-[13px] text-[#a9b6e6]">{t('how')}</p>
            {saved === 'not_set_up' && <p className="m-0 max-w-[340px] text-[12px] text-[#a9b6e6]">{t('notSetUp')}</p>}
            <div className="flex items-center gap-2">
              <button type="button" className={link} aria-pressed={!muted} onClick={toggleSound}>{muted ? t('soundOff') : t('soundOn')}</button>
              <Link href="/dashboard" className={link}>{t('close')}</Link>
            </div>
          </section>
        )}

        {state === 'running' && (
          <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
            <button type="button" aria-label={t('pause')} onClick={() => gameRef.current?.pause()}
              className="pointer-events-auto min-h-11 min-w-11 rounded-lg border-2 border-white/50 bg-[#0b1230]/60 text-white">II</button>
          </div>
        )}

        {state === 'paused' && (
          <section className={cn(layer, scrim)}>
            <p className="text-[clamp(44px,14vw,64px)] font-bold leading-none">{t('paused')}</p>
            <button type="button" className={btn} onClick={() => gameRef.current?.resume()}>{t('keepRunning')}</button>
            <button type="button" className={link} onClick={() => gameRef.current?.finish()}>{t('endRun')}</button>
          </section>
        )}

        {state === 'revive' && info && (
          <section className={cn(layer, scrim)}>
            <p className="text-[clamp(44px,14vw,64px)] font-bold leading-none">{t('ouch')}</p>
            <div className="grid h-[110px] w-[110px] place-items-center rounded-full text-[44px] font-bold"
              style={{ background: `conic-gradient(#9bee3b ${(info.reviveSecondsLeft / 5) * 360}deg, #ffffff22 0)` }}>
              <span className="grid h-[86px] w-[86px] place-items-center rounded-full bg-[#0b1230]" aria-live="polite">{info.reviveSecondsLeft}</span>
            </div>
            <button type="button" className={btn} onClick={() => gameRef.current?.revive()}>{t('takeGel', { count: info.gels })}</button>
            <button type="button" className={link} onClick={() => gameRef.current?.giveUp()}>{t('endRun')}</button>
          </section>
        )}

        {state === 'over' && result && (
          <section className={cn(layer, scrim, 'overflow-y-auto')}>
            <p className="text-[15px] text-[#a9b6e6]">{t('youRan')}</p>
            <p className="text-[clamp(44px,14vw,64px)] font-bold leading-none [text-shadow:3px_3px_0_#1f62d8]" dir="ltr">{fmt(result.meters)}</p>
            {result.isPb && <span className="rounded-md bg-[#f0b429] px-3 py-1 text-lg font-bold text-[#0b1230]">{t('newPb')}</span>}
            <div className="grid w-full max-w-sm grid-cols-2 gap-2">
              <div className="rounded-lg bg-[#0f1840] px-3 py-1.5 text-start"><span className="block text-[13px] text-[#a9b6e6]">{t('yourBest')}</span><b className="text-lg" dir="ltr">{fmt(Math.max(myBest ?? 0, result.meters))}</b></div>
              <div className="rounded-lg bg-[#0f1840] px-3 py-1.5 text-start"><span className="block text-[13px] text-[#a9b6e6]">{t('gels')}</span><b className="text-lg">{result.gelsUsed ? t('gelsUsed', { count: result.gelsUsed }) : t('noGels')}</b></div>
            </div>
            {b?.board?.length ? board(b.board) : null}
            {saveFailed && <p className="m-0 text-[13px] text-[#ffb4a8]">{t('saveFailed')}</p>}
            {saved === 'not_set_up' && <p className="m-0 max-w-[340px] text-[12px] text-[#a9b6e6]">{t('notSetUp')}</p>}
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button type="button" className={btn} onClick={startRun}>{t('again')}</button>
              <button type="button" className={cn(btn, 'bg-white px-5 text-lg shadow-[0_5px_0_#a9b6e6]')} onClick={() => gameRef.current?.reset()}>{t('menu')}</button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export default RacePaceGame;
