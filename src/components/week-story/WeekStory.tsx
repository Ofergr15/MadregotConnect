'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { NumberRuns } from '@/components/trainee/ui';
import { SizedImg } from '@/components/SizedImg';
import type { WeekStory as Story } from '@/lib/week-story/server';
import { fmtDuration, fmtPace, highlightOf, qualityVerdict, weekLabel, type Highlight, type WeekNumbers } from '@/lib/week-story/model';
import { useViewAsReadOnly } from '@/lib/view-as-person';
import { EXPORT_H, EXPORT_W, captureCard, captureSlide, shareImages } from '@/components/birthday/capture';
import { SLIDE_MS, blobImage, canRecordVideo, recordStory, reportVideoFail, shareVideo, videoLength } from '@/components/birthday/video';
import { CHIP_KEYS, DEFAULT_SUMMARY, HEADING_MAX, LINE_MAX, NAME_MAX, NAME_TOKEN, STAT_KEYS, TILE_COLORS, TILE_MAX, TILE_MIN, addTile, chipText, fillHeading, removeTile, setTile, shownCells, shownCollage, statValue, streakOf, tileColor, tileSpan, type ChipKey, type Delta, type StatKey, type StoryCopy, type StoryFacts, type TileColor } from '@/lib/week-story/card';
import { maskWeekStory, shareHiddenSet } from '@/lib/share/mask';
import { useFreshHidden, type FreshHidden } from '@/lib/share/fresh-hidden';
import { useFeatureKnown } from '@/lib/features/use-feature';
import { addDaysToDateStr } from '@/lib/utils';
import { academyBoardUrl } from '@/lib/academy/deep-links';
import { THEME_KEYS, hexToHsl, hslToHex, isCustom, partShown, slideShown, themeAccent, themeStops, toggleSlide, togglePart, FIXED_SLIDES, cleanLayout, type StoryLayout, type Theme, type WorkoutPick } from '@/lib/week-story/layout';
import '@/components/birthday/year-story.css';
import './week-story.css';

// "השבוע שלך" — the weekly story (mockup ~/.cache/madregot/weekly-summary/weekly-story.html),
// the birthday story's player with a week's slides: opening, km by day, against the plan,
// a record, the quality session, the pack, the club, and the poster to share. A slide with
// nothing to say this week is left out. Academy trainees get the coach's week and next
// week instead of the pack. Open Saturday 12:00 → Sunday 20:00 (lib/week-story/model.ts).

// Copy lives in messages/{he,en}.json under `weekStory`: dayShort_N / weekday_N (0 = Sunday),
// slide_<key>, stat_<StatKey>, chip_<ChipKey>, theme_<ThemeKey>. lib/week-story computes the
// values and takes the translator for their words (card.ts, model.ts).
const SLIDE_KEYS = ['intro', 'km', 'plan', 'record', 'workout', 'pack', 'coach', 'next', 'club', 'summary', 'collage'];
/** A number isolated inside the sentence (`<bdi>`), and one forced LTR (`<ltr>`, a pace range). */
const bdi = (chunks: React.ReactNode) => <bdi>{chunks}</bdi>;
const ltr = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;
const MEDAL = ['🥇', '🥈', '🥉'];
const km1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
const n = (v: number) => v.toLocaleString('en-US');
const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
const pace = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

interface Slide { key: string; dur: number; node: () => React.ReactNode }

/**
 * `editable`: the admin may switch to edit mode ON the story (mockup week-story-v2/v3.html):
 * hide a slide with the eye, hide a part by tapping it, pick the club's workout and
 * background; "סיום" saves the layout for everybody. `own`: the reader is the member
 * whose week it is, so they may switch their workout and background (their own prefs).
 */
// Not offered on the summary card (Ofer 10-24): single-run facts and comparisons.
const SUMMARY_HIDDEN = new Set<StatKey>(['rank', 'load', 'set', 'rep', 'moment', 'club', 'vs']);
/** Not offered on either card: the body's two go on a picture only by the runner's own tap (lib/share/mask.ts), and the place in the pack on none. */
const OFF_CARDS = new Set<StatKey>(['sleep', 'rhr', 'rank']);

export function WeekStory({ story: given, onClose, editable = false, own = true }: { story: Story; onClose: () => void; editable?: boolean; own?: boolean }) {
  const router = useRouter();
  const tw = useTranslations('weekStory');
  const viewing = useViewAsReadOnly(); // somebody else's story is watched, never sent
  // Every slide is a picture to send, so the story is played as it may be shared. It may open from a
  // saved copy, with the list of that time: a send first waits for the list as it is now (`masked`).
  const [fresh, setFresh] = useState<FreshHidden | null>(null);
  // A line the server cuts is asked again with the list. When that fails, or it comes uncut with the switch on, there is
  // none; a switch that was not read is not "off".
  const cut = given.long?.routeCut;
  const areaCut = useFeatureKnown('route_area_cut');
  const noLine = fresh?.failed ? !!cut || areaCut !== false : !!fresh && areaCut === true && fresh.line === undefined;
  const line = noLine ? null : fresh?.line;
  const story = useMemo(() => maskWeekStory(given, fresh?.hidden ?? shareHiddenSet(given.shareHidden), line), [given, fresh, line]);
  const askHidden = useFreshHidden(viewing ? null
    : `/api/week-story?mode=share&from=${addDaysToDateStr(given.window.weekStart, -7)}&to=${given.window.weekEnd}&athleteId=${encodeURIComponent(given.athleteId)}${cut ? `&run=${encodeURIComponent(cut.run)}` : ''}`);
  const s = story.numbers;
  const label = weekLabel(story.window);
  const hl = highlightOf(s, story.biggestInWeeks);
  const [hidePack, setHidePack] = useState(story.hidePack);
  const [exporting, setExporting] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const waitFor = useRef<((n: HTMLDivElement) => void) | null>(null);
  const [video, setVideo] = useState<{ phase: 'prep' | 'rec'; p: number; slide: number } | null>(null);
  const [videoFile, setVideoFile] = useState<Blob | null>(null);
  const videoAbort = useRef<AbortController | null>(null);
  const videoRef = useRef<() => Promise<void>>(async () => {});
  const shareOneRef = useRef<() => Promise<void>>(async () => {});
  const shareCardRef = useRef<() => Promise<void>>(async () => {});
  const [canVideo, setCanVideo] = useState(false);
  useEffect(() => { setCanVideo(canRecordVideo()); }, []);
  // A story cached from before 2.41.403 (or a read without migration 170) has no layout: the defaults (#crash 10-23 "e.hiddenSlides").
  const [layout, setLayout] = useState<StoryLayout>(() => cleanLayout(story.layout));
  const [editing, setEditing] = useState(false);
  const [theme, setTheme] = useState<Theme>(story.theme);
  const [workout, setWorkout] = useState<WorkoutPick | null>(story.workout);
  const [sheet, setSheet] = useState<null | 'workout' | 'bg' | 'slides'>(null);
  // An edit menu on a share card: the hero, a cell, a chip, a collage tile, or the texts.
  const [menu, setMenu] = useState<null | { kind: 'hero' } | { kind: 'cell'; i: number } | { kind: 'chip'; i: number } | { kind: 'tile'; i: number } | { kind: 'text' }>(null);
  // "רקע שקוף": the shared picture as a PNG with no background (not the video: no alpha on iOS).
  const [clear, setClear] = useState(false);
  const [cardName, setCardName] = useState<string>(story.mine?.name ?? '');
  // A video this phone couldn't make: the same slides as pictures, one tap away (never a dead end).
  const [stills, setStills] = useState<Blob[] | null>(null);
  const flash = useCallback((t: string) => { setNotice(t); setTimeout(() => setNotice(null), 2600); }, []);

  // The member's own pick, saved at once; a failed save puts the old one back.
  const saveMine = useCallback(async (change: { workout?: WorkoutPick; theme?: Theme; name?: string }) => {
    const before = { workout, theme };
    if (change.workout) setWorkout(change.workout);
    if (change.theme) setTheme(change.theme);
    try {
      const r = await fetch('/api/week-story', { method: 'PATCH', headers: await apiHeaders(true), body: JSON.stringify({ ...change, weekEnd: story.window.weekEnd }) });
      if (!r.ok) throw new Error();
    } catch { setWorkout(before.workout); setTheme(before.theme); flash(tw('saveFailed')); }
  }, [workout, theme, story.window.weekEnd, flash, tw]);

  // Edit mode works on a draft; the club's background and workout show as picked.
  const pickClub = (change: Partial<StoryLayout>) => {
    setLayout((l) => ({ ...l, ...change }));
    if (change.theme) setTheme(change.theme);
    if (change.workout) setWorkout(change.workout);
  };
  // What edit mode started from, so "ביטול" puts it all back.
  const before = useRef<{ layout: StoryLayout; theme: Theme; workout: WorkoutPick | null } | null>(null);
  const startEdit = () => { before.current = { layout, theme, workout }; setSheet(null); setEditing(true); };
  const cancelEdit = () => {
    const b = before.current;
    if (b) { setLayout(b.layout); setTheme(b.theme); setWorkout(b.workout); }
    setSheet(null); setEditing(false);
  };
  const [saving, setSaving] = useState(false);
  const finishEdit = async () => {
    setSaving(true);
    try {
      const r = await fetch('/api/admin/stories', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ feature: 'weekly', layout }) });
      const j = (await r.json().catch(() => ({}))) as { code?: string };
      if (!r.ok) throw new Error(j.code || String(r.status));
      setSheet(null); setEditing(false); flash(tw('savedForClub'));
    } catch (e) { flash(saveError((e as Error).message, tw)); } finally { setSaving(false); }
  };
  /** A part of a slide: gone when hidden, and in edit mode a dashed box that hides on a tap. */
  const P = (slide: string, part: string, node: React.ReactNode, cls = '') => {
    const shown = partShown(layout, slide, part);
    if (!editing) return shown ? node : null;
    return (
      <div key={`${slide}-${part}`} className={`wk-part ${cls}${shown ? '' : ' off'}`} role="button" tabIndex={0} aria-pressed={!shown}
        onClick={(e) => { e.stopPropagation(); setLayout((l) => togglePart(l, slide, part)); }}>
        {node}<span className="wk-part-x" aria-hidden>{shown ? '👁' : '🙈'}</span>
      </div>
    );
  };

  // What the cards can say this week (card.ts): every value from the story itself.
  const facts = useMemo<StoryFacts>(() => {
    const q = story.quality, lg = story.long;
    return {
      km: s.km, seconds: s.seconds, runs: s.runs, planShare: s.planShare, daysActive: s.dayKm.filter((k) => k > 0).length,
      lastWeekKm: s.lastWeekKm, streak: streakOf(story.weeksKm ?? []),
      long: lg ? { km: lg.km, fastest: lg.kms.length ? Math.min(...lg.kms.map((k) => k.p)) : null } : null,
      set: q && q.reps.length ? q.label : null, fastestRep: q && q.reps.length ? Math.min(...q.reps) : null,
      rank: null, clubKm: story.club?.km ?? null,
      record: s.records[0]?.label ?? null, quality: q && qualityVerdict(q.vs, tw).ok ? qualityVerdict(q.vs, tw).text : null,
      now: story.more?.now ?? null, last: story.more?.last ?? null,
    };
  }, [story, s, tw]);

  const togglePack = useCallback(async () => {
    const next = !hidePack;
    setHidePack(next);
    try {
      const r = await fetch('/api/week-story', { method: 'PATCH', headers: await apiHeaders(true), body: JSON.stringify({ hidePack: next }) });
      if (!r.ok) throw new Error();
      setNotice(next ? tw('packHidden') : tw('packBack'));
    } catch { setHidePack(!next); setNotice(tw('saveFailed')); }
    setTimeout(() => setNotice(null), 2600);
  }, [hidePack, tw]);

  const slides = useMemo<Slide[]>(() => {
    const out: Slide[] = [];
    const opening = [tw('openRuns', { n: s.runs })];
    if (s.planShare != null) opening.push(tw('openPlan', { pct: Math.round(s.planShare * 100) }));
    if (s.records.length) opening.push(tw('newRecord'));
    out.push({ key: 'intro', dur: 4500, node: () => (<>
      <div className="bg plain" />
      <div className="c end">
        <p className="eyebrow-s rise">{tw.rich('yourWeekLabel', { label, bdi })}</p>
        <h1 className="rise d1">{tw('greet')}<br /><span className="name">{story.name}</span> 👋</h1>
        <p className="lead rise d2"><NumberRuns text={opening.join(', ')} />.<br />{tw('hereIsWeek')}</p>
        <p className="hint rise d3">{tw('tapHint')}</p>
      </div></>) });

    const top = Math.max(...s.dayKm, 1);
    const diff = s.lastWeekKm != null ? s.km - s.lastWeekKm : null;
    out.push({ key: 'km', dur: 5500, node: () => (<>
      <div className="bg plain" />
      <div className="c">
        <p className="k rise">{tw('ranThisWeek')}</p>
        {P('km', 'hero', <div className="hero rise d1"><b>{km1(s.km)}</b><u>{tw('kmUnit')}</u></div>)}
        {diff != null && Math.abs(diff) >= 0.5 && P('km', 'diff', <span className="wk-pill rise d1">{diff > 0 ? '▲' : '▼'} {tw.rich(diff > 0 ? 'diffMore' : 'diffLess', { km: km1(Math.abs(diff)), bdi })}</span>)}
        {P('km', 'days', <div className="wk-days rise d2">{s.dayKm.map((k, i) => {
          return (
            <div key={i}>
              <span>{k > 0 ? km1(k) : ''}</span>
              {/* A day without a run is empty — never red, whatever the plan said (Ofer, 10-23:
                  "there's red on the day I didn't run; it should show nothing"). */}
              {k > 0 ? <i style={{ height: `${(k / top) * 100}%` }} /> : <i className="z" />}
              {tw(`dayShort_${i}`)}
            </div>
          );
        })}</div>)}
        {P('km', 'line', <p className="lead rise d3">{s.seconds > 0 ? tw.rich('runsHours', { runs: s.runs, hours: fmtDuration(s.seconds), bdi }) : <NumberRuns text={tw('openRuns', { n: s.runs })} />}{s.seconds > 0 && fmtPace(s.seconds, s.km) && <> · {tw.rich('paceLine', { pace: fmtPace(s.seconds, s.km)!, ltr })}</>}</p>)}
      </div></>) });

    if (s.planShare != null) {
      const pct = Math.round(Math.min(1, s.planShare) * 100);
      out.push({ key: 'plan', dur: 5000, node: () => (<>
        <div className="bg plain" />
        <div className="c">
          <p className="k rise">{tw('vsPlan')}</p>
          {s.sessionsPlanned != null && P('plan', 'sessions', <h2 className="rise d1">{tw.rich('sessionsOf', { done: s.sessionsDone ?? '', planned: s.sessionsPlanned, bdi })}</h2>)}
          {P('plan', 'ring', <div className="wk-ring rise d1" style={{ ['--p' as string]: `${pct * 3.6}deg` }}><div><b><bdi>{Math.round(s.planShare! * 100)}%</bdi></b><small>{tw('ofPlannedKm')}</small></div></div>)}
          {story.missed.some(Boolean) && P('plan', 'missed',
            <div className="wk-list rise d2">{story.missed.map((m, i) => m ? <div key={i} className="li"><b>{tw(`weekday_${i}`)}</b><span className="r no">{tw('missed')}</span></div> : null)}</div>,
          )}
        </div></>) });
    }

    if (s.records.length) {
      const r = s.records[0];
      out.push({ key: 'record', dur: 5000, node: () => (<>
        <div className="bg plain warm" />
        <div className="c">
          <p className="eyebrow-s rise">{tw('recordEyebrow')}</p>
          <h2 className="rise d1">{r.label}</h2>
          {r.seconds > 0 && P('record', 'hero', <div className="hero rise d1"><b>{clock(r.seconds)}</b></div>)}
          {s.records.length > 1 && <p className="lead rise d2">{tw('andMore', { list: s.records.slice(1).map((x) => x.label).join(', ') })}</p>}
        </div></>) });
    }

    const q = story.quality;
    const lg = story.long;
    // The chips, on the slide: the admin picks the club's default, the member their own.
    const chips = editing && story.workouts.length > 1 && (
      <div className="wk-chips" onClick={(e) => e.stopPropagation()}>
        {q && q.reps.length > 0 && <button type="button" className={workout === 'quality' ? 'on' : ''} onClick={() => pickClub({ workout: 'quality' })}>{tw('chipQuality', { day: tw(`dayShort_${q.day}`) })} <NumberRuns text={q.label} /></button>}
        {lg && <button type="button" className={workout === 'long' ? 'on' : ''} onClick={() => pickClub({ workout: 'long' })}>{tw.rich('chipLong', { day: tw(`dayShort_${lg.day}`), km: km1(lg.km), bdi })}</button>}
      </div>
    );
    const swap = !editing && own && story.workouts.length > 1 && (
      <button type="button" className="wk-swap" onClick={(e) => { e.stopPropagation(); setSheet('workout'); }}>{tw('swapWorkout')}</button>
    );
    if (workout === 'quality' && q && q.reps.length) {
      const fast = Math.min(...q.reps, ...q.target), slow = Math.max(...q.reps, ...q.target);
      const h = (p: number) => 35 + (60 * (slow - p)) / Math.max(1, slow - fast);
      out.push({ key: 'workout', dur: 5500, node: () => (<>
        <div className="bg plain" />
        <div className="c">
          {chips}
          {P('workout', 'title', <><p className="eyebrow-s rise">{tw('qualityEyebrow', { day: tw(`weekday_${q.day}`) })}</p>
          <h2 className="rise d1"><NumberRuns text={q.label} /></h2></>)}
          {q.target.length > 0 && P('workout', 'pve', <p className="lead rise d1">{tw.rich('targetPace', { range: `${pace(Math.min(...q.target))}${Math.max(...q.target) !== Math.min(...q.target) ? `–${pace(Math.max(...q.target))}` : ''}`, ltr })}</p>)}
          {P('workout', 'chart', <div className="wk-reps rise d2">{q.reps.map((p, i) => <div key={i}><i><b style={{ height: `${h(p)}%` }} /></i><span>{pace(p)}</span></div>)}</div>)}
          {P('workout', 'verdict', <span className="wk-pill rise d3">{qualityVerdict(q.vs, tw).ok ? '✓ ' : ''}{qualityVerdict(q.vs, tw).text}</span>)}
        </div>
        {swap}</>) });
    } else if (workout === 'long' && lg && lg.kms.length) {
      const lo = Math.min(...lg.kms.map((k) => k.lo)), hi = Math.max(...lg.kms.map((k) => k.hi));
      out.push({ key: 'workout', dur: 5500, node: () => (<>
        <div className="bg plain" />
        <div className="c">
          {chips}
          {P('workout', 'title', <><p className="eyebrow-s rise">{tw('longEyebrow', { day: tw(`weekday_${lg.day}`) })}</p>
          <h2 className="rise d1">{tw.rich('kmValue', { km: km1(lg.km), bdi })}</h2></>)}
          {P('workout', 'pve', <p className="lead rise d1">{hi !== lo ? tw.rich('planRange', { from: pace(hi), to: pace(lo), bdi }) : tw.rich('planPace', { pace: pace(lo), bdi })}<br />{tw('squarePerKm')}</p>)}
          {P('workout', 'chart', <div className="wk-sq rise d2">{lg.kms.map((k, i) => <i key={i} className={k.mark} title={pace(k.p)}><span>{pace(k.p)}</span></i>)}</div>)}
          {P('workout', 'verdict', <span className="wk-pill rise d3">{tw.rich('kmOnPlan', { n: lg.onPlan, total: lg.kms.length, bdi })}</span>)}
        </div>
        {swap}</>) });
    }

    const p = story.pack;
    if (p && !hidePack) {
      const moved = p.lastRank != null ? p.lastRank - p.rank : 0;
      out.push({ key: 'pack', dur: 5500, node: () => (<>
        <div className="bg plain" />
        <div className="c">
          <p className="eyebrow-s rise">{p.name ? `${p.name} · ` : ''}{tw('thisWeek')}</p>
          {P('pack', 'rank', <h2 className="rise d1">{tw.rich('rankPlace', { rank: p.rank, bdi })} {MEDAL[p.rank - 1] ?? ''}</h2>)}
          {moved !== 0 && P('pack', 'moved', <span className="wk-pill rise d1">{moved > 0 ? '▲' : '▼'} {tw.rich('movedPlaces', { n: Math.abs(moved), bdi })}</span>)}
          {P('pack', 'table', <div className="wk-rank rise d2">{p.top.map((r) => (
            <div key={`${r.name}-${r.km}`} className={r.me ? 'rk me' : 'rk'}>
              {r.avatarUrl ? <SizedImg className="av" src={r.avatarUrl} px={48} alt="" /> : <i className="av" />}
              {r.name}<span className="km"><bdi>{km1(r.km)}</bdi></span>
            </div>
          ))}</div>)}
        </div>
        <button type="button" className="wk-hide" onClick={() => void togglePack()}>{tw('hidePackBtn')}</button></>) });
    }

    const a = story.academy;
    if (a && (a.comments > 0 || a.score != null)) {
      out.push({ key: 'coach', dur: 5000, node: () => (<>
        <div className="bg plain" />
        <div className="c">
          <p className="eyebrow-s rise">{tw('coachEyebrow')}</p>
          {P('coach', 'title', <h2 className="rise d1">{a.comments > 0 ? tw.rich('feedbacks', { n: a.comments, bdi }) : tw('boardWeek')}</h2>)}
          {a.score != null && P('coach', 'score', <span className="wk-pill rise d2">{tw.rich('planScore', { score: a.score, bdi })}</span>)}
        </div></>) });
    }
    if (a && a.nextSessions > 0) {
      out.push({ key: 'next', dur: 5000, node: () => (<>
        <div className="bg plain warm" />
        <div className="c end">
          <p className="eyebrow-s rise">{tw('nextReady')}</p>
          {P('next', 'title', <h2 className="rise d1">{tw.rich('nextSessions', { n: a.nextSessions, bdi })}{a.nextKm ? <><br />{tw.rich('nextKm', { km: a.nextKmMin ? `${a.nextKmMin}–${a.nextKm}` : a.nextKm, bdi })}</> : null}</h2>)}
        </div>
        <button type="button" className="wk-go" onClick={() => { onClose(); router.push(academyBoardUrl()); }}>{tw('toBoard')}</button></>) });
    }

    const c = story.club;
    if (c && c.runners > 1) {
      out.push({ key: 'club', dur: 5000, node: () => (<>
        <div className="bg plain" />
        <div className="c end">
          <p className="eyebrow-s rise">{tw('clubEyebrow')}</p>
          <h2 className="rise d1">{tw('ranTogether')}</h2>
          <div className="wk-club rise d2">
            {P('club', 'km', <div><b><bdi>{n(c.km)}</bdi></b><small>{tw('kmUnit')}</small></div>)}
            {P('club', 'runners', <div><b><bdi>{c.runners}</bdi></b><small>{tw('runners')}</small></div>)}
            {c.records > 0 && P('club', 'records', <div><b><bdi>{c.records}</bdi></b><small>{tw('records')}</small></div>)}
            {c.marathons > 0 && P('club', 'marathons', <div><b><bdi>{c.marathons}</bdi></b><small>{tw('marathons')}</small></div>)}
          </div>
        </div></>) });
    }

    const card = layout.summary;
    // The default heading is the app's own copy, so it follows the language; one the admin typed stays as typed.
    const head = fillHeading(card.heading === DEFAULT_SUMMARY.heading ? tw('defaultHeading', { name: NAME_TOKEN }) : card.heading, (own && cardName) || story.name);
    const sv = (k: StatKey) => statValue(k, facts, tw);
    const heroV = sv(card.hero) ?? sv('km')!;
    // The pack rank is not a summary-card fact (Ofer 10-24), even on a layout saved with it.
    const cardChips = card.chips.filter((k) => k !== 'rank');
    const chipTexts = cardChips.map((k) => chipText(k, facts, tw)).filter((t): t is string => !!t);
    /**
     * A piece of the summary card that opens its item menu — the whole piece is the target
     * (Ofer 10-24: "tap ANY square and change what's in it"). The admin may tap it straight
     * from the story too: that enters edit mode on the spot.
     */
    const E = (open: () => void, node: React.ReactNode, cls = '') => (editing || editable
      ? <div className={`wk-ed ${editing ? 'on' : 'view'} ${cls}`} role="button" tabIndex={0} aria-label={tw('change')}
          onClick={(e) => { e.stopPropagation(); if (!editing) startEdit(); open(); }}>{node}</div>
      : node);
    const collageShown = editing || slideShown(layout, 'collage');
    const acts = (
      <div className="acts rise d2">
        {!viewing && canVideo && <button type="button" className="v" onClick={() => void videoRef.current()} disabled={!!video}>{tw('videoForStory')}</button>}
        {!viewing && <button type="button" className="p" onClick={() => void shareOneRef.current()} disabled={busy}>{busy ? tw('preparing') : clear ? tw('shareImageClear') : tw('shareImage')}</button>}
        {p && hidePack && <button type="button" onClick={() => void togglePack()}>{tw('restorePack')}</button>}
      </div>
    );
    const summaryActs = (
      <div className="acts rise d2">
        {!viewing && !collageShown && canVideo && <button type="button" className="v" onClick={() => void videoRef.current()} disabled={!!video}>{tw('videoForStory')}</button>}
        {!viewing && <div className="wk-share-row">
          <button type="button" className="p" onClick={() => void shareCardRef.current()} disabled={busy}>{busy ? tw('preparing') : clear ? tw('shareCardClear') : tw('shareCard')}</button>
          {/* The colour (or transparent) right where you save it, not only behind 🎨 (Ofer 10-25). */}
          <button type="button" className="wk-bg-go" onClick={() => setSheet('bg')} aria-label={tw('cardColor')}>
            <i className="dot" style={clear ? undefined : themeVars(theme)} data-clear={clear || undefined} /> {clear ? tw('transparent') : tw('color')}
          </button>
        </div>}
        {!viewing && !collageShown && <button type="button" onClick={() => void shareOneRef.current()} disabled={busy}>{clear ? tw('shareImageClear') : tw('shareImage')}</button>}
        {!collageShown && p && hidePack && <button type="button" onClick={() => void togglePack()}>{tw('restorePack')}</button>}
      </div>
    );
    out.push({ key: 'summary', dur: 20000, node: () => (<>
      <div className="bg plain deep" />
      <div className="c wk-poster-wrap">
        <div className="wk-poster rise">
          {/* The logo on the card's top-left, beside the name (Ofer 10-24). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="plogo" src="/images/wordmark-white.png" alt="" />
          {E(() => setMenu({ kind: 'text' }), <div className="pt">{head.pre && <small><NumberRuns text={head.pre} /></small>}{head.name && <b>{head.name}</b>}{head.post && <small><NumberRuns text={head.post} /></small>}<span><bdi>{label}</bdi></span></div>)}
          {E(() => setMenu({ kind: 'hero' }), <div className="pk"><bdi>{heroV.value}</bdi>{heroV.unit && <u>{heroV.unit}</u>}{!heroV.unit && card.hero !== 'km' && <u>{heroV.label}</u>}</div>)}
          <div className="pg">
            {(editing ? card.cells : shownCells(card, facts)).map((k, i) => {
              const v = sv(k);
              return <div key={i}>{E(() => setMenu({ kind: 'cell', i }), <><b><bdi>{v ? v.value : '—'}</bdi></b><small>{v ? v.label : tw(`stat_${k}`)}</small></>)}</div>;
            })}
          </div>
          {card.line && <p className="pl2"><NumberRuns text={card.line} /></p>}
          <p className="hl">
            {chipTexts.length || editing ? <>
              {card.chips.map((k, i) => ({ k, i, t: chipText(k, facts, tw) })).filter((x) => x.k !== 'rank' && (x.t || editing)).map(({ k, i, t }, pos) => {
                return <span key={k} className="hc">{pos > 0 && <i className="sep" aria-hidden>·</i>}{E(() => setMenu({ kind: 'chip', i }), <NumberRuns text={t ?? tw('chipNone', { name: tw(`chip_${k}`) })} />, t ? '' : 'none')}</span>;
              })}
              {editing && card.chips.length < 4 && <button type="button" className="wk-add" onClick={(e) => { e.stopPropagation(); setMenu({ kind: 'chip', i: card.chips.length }); }}>＋</button>}
            </> : <NumberRuns text={highlightText(hl, s, tw)} />}
          </p>
        </div>
        {!editing && summaryActs}
      </div></>) });

    // The closing card: the week's best numbers on colour blocks (mockup strava-style slide 8).
    // A reader sees only the tiles with a value this week; the editor sees them all.
    const col = editing ? layout.collage : shownCollage(layout.collage, facts);
    out.push({ key: 'collage', dur: 20000, node: () => (<>
      <div className="bg plain deep" />
      <div className="c wk-col-wrap">
        <div className={`wk-col rise n${col.tiles.length}`} style={{ gridTemplateRows: `auto repeat(${Math.ceil((col.tiles.reduce((t, _, i) => t + tileSpan(col, i), 0) + (editing && col.tiles.length < TILE_MAX ? 1 : 0)) / 2)}, minmax(0, 1fr)) auto` }}>
          <p className="wk-col-k"><NumberRuns text={[head.pre, head.name, head.post].filter(Boolean).join(' ')} /> · <bdi>{label}</bdi></p>
          {col.tiles.map((t, i) => {
            const v = sv(t.stat);
            const route = t.stat === 'long' ? story.long?.route : undefined;
            return (
              <div key={i} className={`wk-tile t-${tileColor(col, i)}${tileSpan(col, i) === 2 ? ' tall' : ''}${v ? '' : ' empty'}`} role={editing ? 'button' : undefined}
                onClick={editing ? (e) => { e.stopPropagation(); setMenu({ kind: 'tile', i }); } : undefined}>
                {route && <RouteThumb pts={route} />}
                <b><bdi>{v ? v.value : '—'}</bdi>{v?.unit && <u>{v.unit}</u>}</b>
                {(!v || v.label !== v.unit) && <small>{v ? v.label : tw(`stat_${t.stat}`)}</small>}
                {v?.delta && <DeltaTag d={v.delta} />}
                {editing && <span className="wk-ed-x" aria-hidden>✎</span>}
              </div>
            );
          })}
          {editing && col.tiles.length < TILE_MAX && (
            <button type="button" className="wk-tile add" onClick={(e) => { e.stopPropagation(); setLayout((l) => ({ ...l, collage: addTile(l.collage, STAT_KEYS.find((k) => sv(k) && !l.collage.tiles.some((x) => x.stat === k)) ?? 'km') })); }}>{tw('addTile')}</button>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <div className="wk-col-l"><img src="/images/wordmark-white.png" alt="" /></div>
        </div>
        {collageShown && acts}
      </div></>) });
    // Hidden slides are gone for the reader; in edit mode they stay, dimmed, to bring back.
    return editing ? out : out.filter((x) => slideShown(layout, x.key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story, s, label, hl, hidePack, togglePack, busy, canVideo, video, onClose, router, layout, editing, workout, sheet, own, clear, cardName, facts, tw, viewing]);

  const [at, setAt] = useState(0);
  const [mounted, setMounted] = useState(false);
  // Hiding the pack removes its slide under the reader: stay within the row.
  // The row changes under the reader (hiding the pack, entering edit mode shows hidden slides):
  // stay on the same slide, not the same index — tapping a summary cell jumped to the club.
  const onKey = useRef<string | null>(null);
  const order = slides.map((x) => x.key).join(',');
  useEffect(() => {
    const keys = order.split(',');
    const i = onKey.current ? keys.indexOf(onKey.current) : -1;
    setAt((cur) => (i >= 0 ? i : Math.min(cur, keys.length - 1)));
  }, [order]);
  useEffect(() => { onKey.current = order.split(',')[at] ?? null; }, [at, order]);

  const renderStill = useCallback((i: number) => new Promise<HTMLDivElement>((resolve) => {
    waitFor.current = resolve;
    setExporting(i);
  }), []);
  useEffect(() => {
    if (exporting == null || !exportRef.current || !waitFor.current) return;
    const node = exportRef.current;
    const done = waitFor.current;
    waitFor.current = null;
    requestAnimationFrame(() => requestAnimationFrame(() => done(node)));
  }, [exporting]);

  const base = `madregot-week-${story.window.weekEnd}`;
  const slidesNow = useRef(slides);
  slidesNow.current = slides;
  /** Before any picture is drawn: the list as it is now, on the whole story. Resolves with the slides left, once they are on screen. */
  const masked = async (): Promise<Slide[]> => {
    const now = await askHidden();
    flushSync(() => setFresh(now));
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return slidesNow.current;
  };
  shareOneRef.current = async () => {
    if (viewing) return;
    const key = slides[at].key;
    setBusy(true); setNotice(null);
    try {
      // The slide itself may be one of the things that are hidden now.
      const i = (await masked()).findIndex((x) => x.key === key);
      if (i < 0) throw new Error('slide hidden');
      const r = await shareImages([await captureSlide(await renderStill(i), { transparent: clear })], `${base}-${key}`);
      if (r === 'downloaded') { setNotice(tw('savedImage')); setTimeout(() => setNotice(null), 2600); }
    } catch {
      setNotice(tw('failImage'));
    } finally {
      setExporting(null); setBusy(false);
    }
  };
  // Only the card: the live summary's rectangle, cropped, 3× — a sticker on transparency or on the theme.
  shareCardRef.current = async () => {
    if (viewing) return;
    setBusy(true); setNotice(null);
    try {
      await masked();
      const card = document.querySelector<HTMLElement>('.ys.wk .sl.show .wk-poster');
      if (!card) throw new Error('no card');
      const r = await shareImages([await captureCard(card, { transparent: clear, bg: themeStops(theme) })], `${base}-card`);
      if (r === 'downloaded') { setNotice(tw('cardSaved')); setTimeout(() => setNotice(null), 2600); }
    } catch {
      setNotice(tw('failCard'));
    } finally { setBusy(false); }
  };
  videoRef.current = async () => {
    if (viewing) return;
    const ac = new AbortController();
    videoAbort.current = ac;
    setNotice(null); setVideoFile(null); setStills(null);
    setVideo({ phase: 'prep', p: 0, slide: 1 });
    const shots: Blob[] = [];
    const pictures: HTMLImageElement[] = [];
    let phase = 'capture';
    let count = slides.length;
    try {
      count = (await masked()).length;
      for (let i = 0; i < count; i++) {
        if (ac.signal.aborted) return;
        setVideo({ phase: 'prep', p: i / count, slide: i + 1 });
        shots.push(await captureSlide(await renderStill(i)));
      }
      setExporting(null);
      phase = 'decode';
      for (const b of shots) pictures.push(await blobImage(b));
      phase = 'record';
      const total = videoLength(pictures.length);
      const blob = await recordStory(pictures, {
        signal: ac.signal,
        onProgress: (p) => setVideo({ phase: 'rec', p, slide: Math.min(pictures.length, Math.floor((p * total) / SLIDE_MS) + 1) }),
      });
      // Safari opens the share sheet only right after a tap: the ready video waits for one.
      setVideoFile(blob);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      reportVideoFail('week', phase, err);
      // The pictures made so far are the story still: offered instead of an error.
      if (shots.length === count) setStills(shots);
      else setNotice(tw('videoUnsupported'));
    } finally {
      pictures.forEach((im) => URL.revokeObjectURL(im.src));
      setExporting(null); setVideo(null); videoAbort.current = null;
    }
  };
  const sendStills = async () => {
    if (!stills) return;
    const r = await shareImages(stills, base);
    if (r === 'downloaded') { setNotice(tw('savedImages')); setTimeout(() => setNotice(null), 2600); }
    if (r !== 'cancelled') setStills(null);
  };
  const sendVideo = async () => {
    if (!videoFile) return;
    const r = await shareVideo(videoFile, base);
    if (r === 'downloaded') { setNotice(tw('videoSaved')); setTimeout(() => setNotice(null), 2600); }
    if (r !== 'cancelled') setVideoFile(null);
  };

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A tap that closes a sheet must not also land on the slide's tap zone under it (it moved the story a slide back).
  const sheetClosedAt = useRef(0);
  useEffect(() => { if (!menu && !sheet) sheetClosedAt.current = Date.now(); }, [menu, sheet]);
  const go = useCallback((d: number) => {
    if (Date.now() - sheetClosedAt.current < 450) return;
    setAt((i) => Math.max(0, Math.min(slides.length - 1, i + d)));
  }, [slides.length]);
  useEffect(() => { setMounted(true); const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = prev; }; }, []);
  const [fit, setFit] = useState(1);
  useEffect(() => {
    const measure = () => setFit(Math.max(0.7, Math.min(1, window.innerHeight / 820)));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (at < slides.length - 1 && !busy && !video && !editing && !sheet && !menu) timer.current = setTimeout(() => go(1), slides[at].dur);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [at, slides, go, busy, video, editing, sheet, menu]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') go(1);
      if (e.key === 'ArrowRight') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  if (!mounted) return null;
  return createPortal(
    <div className={`ys wk th-${theme}${editing ? ' editing' : ''}${editable ? ' can-edit' : ''}`} role="dialog" aria-modal="true" aria-label={tw('yourWeek')} dir="rtl" style={{ ['--fit' as string]: fit, ...themeVars(theme) }}>
      <div className="bars-top">{slides.map((sl, i) => (
        <i key={sl.key} className={i < at ? 'done' : i === at ? 'now' : ''} style={{ ['--dur' as string]: `${sl.dur}ms` }}><b key={i === at ? `run-${at}` : 'x'} /></i>
      ))}</div>
      <div className="top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/images/wordmark-white.png" alt={tw('logoAlt')} />
        {editable && !editing && <button type="button" className="wk-edit-go" onClick={startEdit}>{tw('editBtn')}</button>}
        {own && !editing && <button type="button" className="wk-edit-go" aria-label={tw('background')} onClick={() => setSheet('bg')}>🎨</button>}
        <button type="button" onClick={onClose} aria-label={tw('close')} className="ys-x">✕</button>
      </div>
      {editing && (() => {
        // The slide's own switch, up top beside the logo: the one thing about a slide that must stay obvious.
        const key = slides[at]?.key;
        const fixed = FIXED_SLIDES.includes(key);
        const shown = slideShown(layout, key);
        return <><span className="wk-mode">{tw('editMode')}</span><button type="button" className={`wk-eye${shown ? '' : ' off'}`} disabled={fixed} onClick={() => setLayout((l) => toggleSlide(l, key))}>{fixed ? tw('alwaysShown') : shown ? tw('slideShown') : tw('slideHidden')}</button></>;
      })()}
      {slides.map((sl, i) => (
        <section key={sl.key} className={`sl s-${sl.key}${i === at ? ' show' : ''}${editing && !slideShown(layout, sl.key) ? ' hid' : ''}`} aria-hidden={i !== at}>
          {Math.abs(i - at) <= 1 && <SlideBody key={i === at ? `live-${at}` : 'idle'}>{sl.node()}</SlideBody>}
          {editing && !slideShown(layout, sl.key) && <div className="wk-hid" aria-hidden><b>🙈</b>{tw('hidden')}</div>}
        </section>
      ))}
      {editing && (
        <div className="wk-editbar">
          <button type="button" onClick={() => setSheet('slides')}>{tw('slides')} <small><bdi>{at + 1}</bdi>/<bdi>{slides.length}</bdi></small></button>
          <button type="button" onClick={() => setSheet('bg')}><i className="dot" style={themeVars(layout.theme)} /> {tw('background')}</button>
          <button type="button" className="cancel" onClick={cancelEdit}>{tw('cancel')}</button>
          <button type="button" className="done" disabled={saving} onClick={() => void finishEdit()}>{saving ? tw('saving') : tw('done')}</button>
        </div>
      )}
      {sheet === 'slides' && (
        <Sheet title={tw('slidesTitle')} onClose={() => setSheet(null)}>
          <div className="wk-slides">{slides.map((sl, i) => (
            <button key={sl.key} type="button" className={`${i === at ? 'now' : ''}${slideShown(layout, sl.key) ? '' : ' off'}`} onClick={() => { setAt(i); setSheet(null); }}>
              <b><bdi>{i + 1}</bdi></b><span>{SLIDE_KEYS.includes(sl.key) ? tw(`slide_${sl.key}`) : sl.key}</span><em>{slideShown(layout, sl.key) ? '👁' : '🙈'}</em>
            </button>
          ))}</div>
        </Sheet>
      )}
      {sheet === 'bg' && (
        <Sheet title={tw('background')} onClose={() => setSheet(null)}>
          <ThemeGrid value={editing ? layout.theme : theme} onPick={(t) => (editing ? pickClub({ theme: t }) : void saveMine({ theme: t }))} />
          <label className="wk-clear"><input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} /> <span><b>{tw('clearTitle')}</b><small>{tw('clearHelp')}</small></span></label>
          {own && !editing && (
            <label className="wk-name"><span>{tw('nameOnCard')}</span>
              <input type="text" dir="auto" maxLength={NAME_MAX} placeholder={story.name} value={cardName} onChange={(e) => setCardName(e.target.value)}
                onBlur={() => void saveMine({ name: cardName })} />
              <small>{tw('emptyAuto')}</small>
            </label>
          )}
        </Sheet>
      )}
      {menu && (() => {
                const sum = layout.summary;
        const pickStat = (k: StatKey) => {
          setLayout((l) => {
            if (menu.kind === 'hero') return { ...l, summary: { ...l.summary, hero: k } };
            if (menu.kind === 'cell') { const cells = [...l.summary.cells] as typeof l.summary.cells; cells[menu.i] = k; return { ...l, summary: { ...l.summary, cells } }; }
            if (menu.kind === 'tile') return { ...l, collage: setTile(l.collage, menu.i, { stat: k }) };
            return l;
          });
          setMenu(null);
        };
        if (menu.kind === 'text') {
          return (
            <Sheet title={tw('cardTexts')} onClose={() => setMenu(null)}>
              <label className="wk-name"><span>{tw('headingLine')}</span>
                <input type="text" dir="auto" maxLength={HEADING_MAX} value={sum.heading} onChange={(e) => setLayout((l) => ({ ...l, summary: { ...l.summary, heading: e.target.value } }))} />
                <small>{tw.rich('headingHint', { token: NAME_TOKEN, max: HEADING_MAX, bdi })}</small>
              </label>
              <label className="wk-name"><span>{tw('ownLine')}</span>
                <input type="text" dir="auto" maxLength={LINE_MAX} value={sum.line} placeholder={tw('ownLinePh')} onChange={(e) => setLayout((l) => ({ ...l, summary: { ...l.summary, line: e.target.value } }))} />
                <small>{tw.rich('upTo', { max: LINE_MAX, bdi })}</small>
              </label>
            </Sheet>
          );
        }
        if (menu.kind === 'chip') {
          const cur = sum.chips[menu.i];
          const put = (k: ChipKey) => { setLayout((l) => { const chips = [...l.summary.chips]; chips[menu.i] = k; return { ...l, summary: { ...l.summary, chips: [...new Set(chips)] } }; }); setMenu(null); };
          return (
            <Sheet title={cur ? tw('replaceOrRemove') : tw('addLine')} onClose={() => setMenu(null)}>
              <div className="wk-menu">{CHIP_KEYS.filter((k) => k !== 'rank').map((k) => {
                const t = chipText(k, facts, tw);
                return <button key={k} type="button" className={k === cur ? 'on' : ''} disabled={!t} onClick={() => put(k)}><b>{tw(`chip_${k}`)}</b><span>{t ? <NumberRuns text={t} /> : tw('noneThisWeek')}</span></button>;
              })}</div>
              {cur && <button type="button" className="wk-rm" onClick={() => { setLayout((l) => ({ ...l, summary: { ...l.summary, chips: l.summary.chips.filter((_, j) => j !== menu.i) } })); setMenu(null); }}>{tw('removeLine')}</button>}
            </Sheet>
          );
        }
        const cur: StatKey = menu.kind === 'hero' ? sum.hero : menu.kind === 'cell' ? sum.cells[menu.i] : layout.collage.tiles[menu.i].stat;
        return (
          <Sheet title={menu.kind === 'tile' ? tw('theSquare') : tw('changeStat')} onClose={() => setMenu(null)}>
            <div className="wk-menu">{STAT_KEYS.filter((k) => !OFF_CARDS.has(k)).filter((k) => menu.kind === 'tile' || !SUMMARY_HIDDEN.has(k)).map((k) => {
              const v = statValue(k, facts, tw);
              return <button key={k} type="button" className={k === cur ? 'on' : ''} disabled={!v} onClick={() => pickStat(k)}><b>{tw(`stat_${k}`)}</b><span>{v ? <><bdi>{v.value}</bdi>{v.unit ? <> {v.unit}</> : null}</> : tw('noneThisWeek')}</span></button>;
            })}</div>
            {menu.kind === 'tile' && <>
              <div className="wk-tcol"><span>{tw('color')}</span>{TILE_COLORS.map((cl) => (
                <button key={cl} type="button" aria-label={cl} className={`sw2 t-${cl === 'auto' ? 'auto' : cl}${layout.collage.tiles[menu.i].color === cl ? ' on' : ''}`} onClick={() => setLayout((l) => ({ ...l, collage: setTile(l.collage, menu.i, { color: cl as TileColor }) }))}>{cl === 'auto' ? tw('auto') : ''}</button>
              ))}</div>
              <button type="button" className="wk-rm" disabled={layout.collage.tiles.length <= TILE_MIN} onClick={() => { setLayout((l) => ({ ...l, collage: removeTile(l.collage, menu.i) })); setMenu(null); }}>{tw('removeTile')}{layout.collage.tiles.length <= TILE_MIN ? <> {tw.rich('atLeast', { n: TILE_MIN, bdi })}</> : null}</button>
            </>}
          </Sheet>
        );
      })()}
      {sheet === 'workout' && (
        <Sheet title={tw('workoutInStory')} onClose={() => setSheet(null)}>
          <div className="wk-chips">
            {story.quality && <button type="button" className={workout === 'quality' ? 'on' : ''} onClick={() => void saveMine({ workout: 'quality' })}>{tw('chipQuality', { day: tw(`dayShort_${story.quality.day}`) })} <NumberRuns text={story.quality.label} /></button>}
            {story.long && <button type="button" className={workout === 'long' ? 'on' : ''} onClick={() => void saveMine({ workout: 'long' })}>{tw.rich('chipLong', { day: tw(`dayShort_${story.long.day}`), km: km1(story.long.km), bdi })}</button>}
          </div>
        </Sheet>
      )}
      {at < slides.length - 1 && <>
        <button type="button" className="tap l" aria-label={tw('next')} onClick={() => go(1)} />
        <button type="button" className="tap r" aria-label={tw('prev')} onClick={() => go(-1)} />
      </>}
      {at === slides.length - 1 && <button type="button" className="tap r back" aria-label={tw('prev')} onClick={() => go(-1)} />}
      {!viewing && !editing && at < slides.length - 1 && (
        <button type="button" className="ys-share" onClick={() => void shareOneRef.current()} disabled={busy}>
          {busy ? tw('preparing') : <><svg viewBox="0 0 24 24" aria-hidden><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></svg>{tw('shareToStory')}</>}
        </button>
      )}
      {notice && <p className="ys-notice" role="status">{notice}</p>}
      {stills && !video && (
        <div className="ys-video" role="status">
          <b>{tw('videoUnsupportedTitle')}</b>
          <small>{tw.rich('stillsReady', { n: stills.length, bdi })}</small>
          <button type="button" className="go" onClick={() => void sendStills()}>{tw('shareImages')}</button>
          <button type="button" className="ghost" onClick={() => setStills(null)}>{tw('close')}</button>
        </div>
      )}
      {(video || videoFile) && (
        <div className="ys-video" role="status">
          {video ? (<>
            <b>{tw('videoMaking')}</b>
            <div className="bar"><i style={{ width: `${Math.round((video.phase === 'prep' ? video.p * 0.25 : 0.25 + video.p * 0.75) * 100)}%` }} /></div>
            <small>{video.phase === 'prep' ? tw('prepSlides') : tw.rich('slideOf', { n: video.slide, total: slides.length, bdi })}<br />{tw('keepOpen')}</small>
            <button type="button" className="ghost" onClick={() => videoAbort.current?.abort()}>{tw('cancel')}</button>
          </>) : (<>
            <b>{tw('videoReady')}</b>
            <small>{tw('videoWhere')}</small>
            <button type="button" className="go" onClick={() => void sendVideo()}>{tw('shareVideo')}</button>
            <button type="button" className="ghost" onClick={() => setVideoFile(null)}>{tw('close')}</button>
          </>)}
        </div>
      )}
      {exporting != null && (
        <div ref={exportRef} className={`ys wk ys-export still${clear && !video ? ' clear' : ''}`} dir="rtl" aria-hidden style={{ width: EXPORT_W, height: EXPORT_H, ['--fit' as string]: EXPORT_H / 820, ...themeVars(theme) }}>
          {!['summary', 'collage'].includes(slides[exporting].key) && (
            <div className="top">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/wordmark-white.png" alt="" />
            </div>
          )}
          <section className={`sl show s-${slides[exporting].key}`}>{slides[exporting].node()}</section>
        </div>
      )}
    </div>,
    document.body,
  );
}

/**
 * The background's three stops as CSS variables. --c1..--c4 keep the older rules in the
 * theme, and the accent (the ring's fill, the "me" row, the white buttons' text) is the
 * darkest stop — so a colour of one's own fits every slide like a preset does.
 */
function themeVars(t: Theme): React.CSSProperties {
  const [a, b, c] = themeStops(t);
  const acc = themeAccent(t);
  return { ['--g1' as string]: a, ['--g2' as string]: b, ['--g3' as string]: c, ['--c1' as string]: a, ['--c2' as string]: a, ['--c3' as string]: acc, ['--c4' as string]: b, ['--blue' as string]: acc } as React.CSSProperties;
}

/** "▲ 6%" against last week: green better, red worse, grey where neither way is better. */
function DeltaTag({ d }: { d: Delta }) {
  return <i className={`wk-dl ${d.tone}`}><bdi dir="ltr">{d.text}</bdi></i>;
}

/** The long run's route as one bold line (the collage's tile), north up. */
function RouteThumb({ pts }: { pts: Array<[number, number]> }) {
  const lat0 = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const xs = pts.map((p) => p[1] * kx), ys = pts.map((p) => p[0]);
  const W = 100, H = 70, w = Math.max(...xs) - Math.min(...xs) || 1e-6, h = Math.max(...ys) - Math.min(...ys) || 1e-6;
  const sc = Math.min((W - 8) / w, (H - 8) / h), ox = (W - w * sc) / 2, oy = (H - h * sc) / 2;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${(ox + (p[1] * kx - Math.min(...xs)) * sc).toFixed(1)},${(H - oy - (p[0] - Math.min(...ys)) * sc).toFixed(1)}`).join(' ');
  return <svg className="wk-route" viewBox={`0 0 ${W} ${H}`} aria-hidden><path d={d} /></svg>;
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const tw = useTranslations('weekStory');
  return (
    <div className="wk-sheet" role="dialog" aria-label={title} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <i className="grab" />
        <b className="ttl">{title}</b>
        {children}
        <button type="button" className="ok" onClick={onClose}>{tw('close')}</button>
      </div>
    </div>
  );
}

/**
 * The backgrounds as a 3×3 grid of large moving circles, the ninth "צבע משלך": it turns the
 * sheet into two smooth sliders (hue, lightness) and a live circle; the colour is made
 * readable for white text on its way to the gradient (deriveStops).
 */
function ThemeGrid({ value, onPick }: { value: Theme; onPick: (t: Theme) => void }) {
  const tw = useTranslations('weekStory');
  const custom = isCustom(value);
  const [own, setOwn] = useState(false);
  const [hsl, setHsl] = useState<[number, number]>(() => { const [h, , l] = custom ? hexToHsl(value) : [330, 0, 0.55]; return [Math.round(h), Math.round(l * 100)]; });
  const hex = hslToHex(hsl[0], 0.75, hsl[1] / 100) as Theme;
  if (own) {
    return (
      <div className="wk-own">
        <div className="sw big" style={themeVars(hex)}><i /></div>
        <label>{tw('hue')}<input type="range" className="hue" min={0} max={359} value={hsl[0]} onChange={(e) => setHsl([Number(e.target.value), hsl[1]])} /></label>
        <label>{tw('lightness')}<input type="range" className="lit" min={15} max={90} value={hsl[1]} style={{ ['--h' as string]: hsl[0] }} onChange={(e) => setHsl([hsl[0], Number(e.target.value)])} /></label>
        <div className="row2">
          <button type="button" className="ghost" onClick={() => setOwn(false)}>{tw('back')}</button>
          <button type="button" className="pick" onClick={() => { onPick(hex); setOwn(false); }}>{tw('pick')}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="wk-grid">
      {THEME_KEYS.map((k) => (
        <button key={k} type="button" aria-pressed={value === k} className={value === k ? 'on' : ''} onClick={() => onPick(k)}>
          <span className="sw" style={themeVars(k)}><i /></span><small>{tw(`theme_${k}`)}</small>
        </button>
      ))}
      <button type="button" aria-pressed={custom} className={custom ? 'on' : ''} onClick={() => setOwn(true)}>
        <span className={`sw${custom ? '' : ' own'}`} style={custom ? themeVars(value) : undefined}><i />{!custom && <b>+</b>}</span><small>{tw('ownColor')}</small>
      </button>
    </div>
  );
}

/** The summary's facts, one chip each with its numbers isolated, an explicit separator between. */
export function SummaryChips({ tags }: { tags: string[] }) {
  return <>{tags.map((t, i) => <span key={i} className="hc">{i > 0 && <i className="sep" aria-hidden>·</i>}<NumberRuns text={t} /></span>)}</>;
}

/** The week's highlight in the reader's language (`Highlight.text` is the Hebrew the push and the app's API carry). */
function highlightText(h: Highlight, s: WeekNumbers, t: StoryCopy): string {
  switch (h.kind) {
    case 'record': return t('highlight_record', { label: s.records[0].label });
    case 'fullPlan': return t('highlight_fullPlan');
    case 'bigWeek': return t('highlight_bigWeek', { weeks: h.biggestInWeeks });
    case 'up': return t('highlight_up', { km: n(Math.round((s.km - (s.lastWeekKm ?? 0)) * 10) / 10) });
    case 'easy': return t('highlight_easy');
  }
}

/** Why a save failed, in words the admin can act on (Ofer 10-23: "it says it can't save"). */
export function saveError(code: string, t: (key: string) => string): string {
  if (code === 'no_layout_column') return t('saveErrNoLayout');
  if (code === '401') return t('saveErr401');
  if (code === '403') return t('saveErr403');
  if (code === '400') return t('saveErr400');
  if (/^5\d\d$/.test(code)) return t('saveErr5xx');
  return t('saveErrOffline');
}

/** Remounted every time its slide comes up, so the entrance animations play again. */
function SlideBody({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
