'use client';

import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useTranslations } from 'next-intl';
import { createPortal } from 'react-dom';
import { useApi } from '@/lib/api';
import { useIsSuperUser, getViewMode, MAINTENANCE_MODE } from '@/lib/impersonation';
import { GROUP_HEX, GROUP_INK_HEX } from '@/lib/utils';
import { LoadError, Sheet as BottomSheet } from '@/components/ui';
import { ShareSheet } from '@/components/ShareSheet';
import { fetchFeedItemByActivity } from '@/lib/feed-client';
import { useFeatureKnown } from '@/lib/features/use-feature';
import { withoutHeartRate, type FeedItem } from '@/lib/feed/project';
import {
  PACKS, LAYOUTS, METRICS, METRIC_ORDER,
  initialState, newPack, runsFor, unassigned, dups, ranked, chartRun, slots,
  metricPreview, metricAvailable, fmtKm, fmtPace, SESSION_ENDS,
  type Pack, type PackSession, type StoryState, type MetricKey, type LogoKind, type Variant,
} from '@/lib/pack-stories/model';
import {
  drawStory, renderExport, toPngBlob, LOGO_KINDS, CLUB_BG_SRC, STORY_W, STORY_H,
  type StoryAssets, type StoryScene,
} from '@/lib/pack-stories/render';
import './pack-stories.css';

// Pack stories: one Instagram story per pack after a group session, built from
// the session's own runs. Still being tried out, so it is the super user's
// alone: no nav item (admins get every nav item), a Coach Tools row only the
// super user sees, and GET /api/pack-stories answers 403 to everybody else. Hidden while
// viewing as someone else, so view-as shows what they would see.
//
// Two steps: pick the session, then the picture, where the numbers, the design and
// the caption are changed in sheets over it. The design is
// ~/.cache/madregot/mockups/pack-stories-v3-options, option A (the canvas still follows
// pack-stories-proto); the pure selection rules are lib/pack-stories/model.ts, the canvas is render.ts.

const DAYS_BACK = 8;
const STEPS = [0, 1] as const;
const VARIANT_FILE: Record<Variant, string> = { full: 'full', noMap: 'nomap', splits: 'splits' };

/** Today and the days before it, as Israel calendar dates. */
function recentDates(): string[] {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  const base = new Date(`${today}T12:00:00Z`);
  return Array.from({ length: DAYS_BACK }, (_, i) => {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() - i);
    return d.toISOString().slice(0, 10);
  });
}

const loadImage = (src: string) => new Promise<HTMLImageElement | null>(res => {
  const i = new Image();
  i.onload = () => res(i);
  i.onerror = () => res(null);
  i.src = src;
});

type Sheet = null | { kind: 'slot'; i: number } | { kind: 'chart' } | { kind: 'runner' } | { kind: 'export' } | { kind: 'numbers' | 'design' | 'caption' };

export default function PackStoriesPage() {
  const t = useTranslations('packStories');
  const tc = useTranslations('common');
  const isSuper = useIsSuperUser();
  const viewMode = getViewMode();
  // Previewing "admin" is the admin home, not someone else's app (use-access previewHidesShare).
  const previewing = !!viewMode && viewMode !== MAINTENANCE_MODE && viewMode !== 'admin';
  const allowed = isSuper && !previewing;

  const [dates] = useState(recentDates);
  const [date, setDate] = useState(dates[0]);
  const { data: given, error, isLoading, isStale, mutate } = useApi<PackSession>(allowed ? `/api/pack-stories?date=${date}` : null);
  // An answer from before the switch went on draws no line; the fresh one follows it. While the switch is not known,
  // an uncut answer draws one only when it is the fresh one.
  const areaCut = useFeatureKnown('route_area_cut');
  const old = !!given && !given.routeCut && (areaCut ?? (isStale || !!error));
  const sess = useMemo(() => (given && old ? { ...given, runs: given.runs.map(r => ({ ...r, route: null })) } : given), [given, old]);

  const [S, setS] = useState<StoryState>(initialState);
  const up = (f: (s: StoryState) => void) => setS(prev => { const n = structuredClone(prev); f(n); return n; });

  const [assets, setAssets] = useState<StoryAssets>({ clubBg: null, myBg: null, logos: {} });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    (async () => {
      const kinds = (Object.keys(LOGO_KINDS) as LogoKind[]).filter(k => LOGO_KINDS[k].src);
      const [bg, ...logos] = await Promise.all([loadImage(CLUB_BG_SRC), ...kinds.map(k => loadImage(LOGO_KINDS[k].src!))]);
      if (document.fonts?.ready) await document.fonts.ready;
      if (cancelled) return;
      setAssets(a => ({ ...a, clubBg: bg, logos: Object.fromEntries(kinds.map((k, i) => [k, logos[i]]).filter(([, im]) => im)) }));
      setReady(true);
    })();
    return () => { cancelled = true; };
  }, [allowed]);

  const [sheet, setSheet] = useState<Sheet>(null);
  // Something typed in the value's sheet that is not saved: closing it by Escape, Back, a drag or a tap outside asks first.
  const typed = useRef(false);
  const [asking, setAsking] = useState(false);
  const [X, setX] = useState<{ variant: Variant; all: boolean }>({ variant: 'full', all: false });
  const [toastMsg, setToastMsg] = useState('');
  // A runner's own run, open in the workout share editor: the story is exactly their share.
  const [shareItem, setShareItem] = useState<FeedItem | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toast = (text: string) => {
    setToastMsg(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), 2200);
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState(0);
  const scene: StoryScene | null = sess && ready ? { S, sess, assets } : null;
  const p = S.pack;

  useEffect(() => {
    if (!scene) return;
    if (cvRef.current) drawStory(cvRef.current, scene, p);
  });

  // The sheet draws its content later than this page (its code loads on the first opening), so its pictures are drawn when they appear.
  const drawThumb = (cv: HTMLCanvasElement | null, v: Variant) => {
    if (!cv || !scene) return;
    const src = renderExport(scene, p, v);
    cv.width = src.width / 3; cv.height = src.height / 3;
    const x = cv.getContext('2d')!;
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, cv.width, cv.height);
  };

  // Nothing at all rather than "no access": the super-user answer arrives after the
  // first render, and a flash of a refusal reads like a bug. The API is the real gate.
  if (!allowed) return null;

  const pickDate = (d: string) => {
    setDate(d);
    // Hand assignments and picked runs belong to that day's runs; the look stays.
    up(s => { s.assign = {}; s.packs = { 1: newPack(), 2: newPack(), 3: newPack(), 4: newPack() }; });
  };

  // The app scrolls an inner column, not the window, so bring the page's own top back.
  const go = (n: number) => { setStep(n); rootRef.current?.scrollIntoView({ block: 'start' }); };
  const title = <h1 className="text-3xl font-extrabold text-ink-700 tracking-tight" dir="rtl">{t('title')}</h1>;
  /** "2026-09-22" → "שלישי · 22.9", in the reader's language (the picture's own label is model.ts sessionLabel). */
  const dayLabel = (iso: string) => {
    const [y, mo, d] = iso.split('-').map(Number);
    return `${(tc.raw('dayNames') as string[])[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]} · ${d}.${mo}`;
  };
  const days = (
    <>
      <div className="sec">{t('whichWorkout')}</div>
      <div className="days">
        {dates.map(d => (
          <button key={d} className={d === date ? 'on' : ''} onClick={() => pickDate(d)}>{dayLabel(d)}</button>
        ))}
      </div>
    </>
  );

  if (!sess) {
    return (
      <div className="psx" dir="rtl">
        {title}
        {days}
        {error ? <LoadError title={t('loadFailed')} onRetry={() => { void mutate(); }} /> : <div className="empty">{isLoading ? t('loading') : ''}</div>}
      </div>
    );
  }

  const cfg = S.packs[p], rs = runsFor(S, sess, p), sl = slots(S, sess, p), un = unassigned(S, sess), du = dups(S, sess);
  const summ = S.layout === 'summary', fr = chartRun(S, sess, p), max = LAYOUTS[S.layout].max;
  // The fourth pack has a story only when somebody ran with it.
  const shown = PACKS.filter(n => n < 4 || runsFor(S, sess, n).length > 0);
  const counts = shown.map(n => runsFor(S, sess, n).length);
  const SHOW: Array<[keyof StoryState['show'], string]> = [
    ['pill', summ ? t('showPill') : t('showPillDate')],
    ...(summ ? [['date', t('showDate')] as [keyof StoryState['show'], string]] : []),
    ['title', t('showTitle')],
    ['name', t('showName')],
    ...(summ ? [] : [['chartName', t('showChartName')] as [keyof StoryState['show'], string]]),
  ];

  // The numbers and the graph are one choice for all three stories, so the three
  // packs read the same; hand edits stay per pack.
  const toggleMetric = (k: MetricKey) => {
    const list = cfg.metrics[S.layout];
    if (!list.includes(k) && list.length >= max) { toast(t('maxNumbers', { max })); return; }
    const next = list.includes(k) ? list.filter(x => x !== k) : [...list, k];
    up(s => PACKS.forEach(n => { s.packs[n].metrics[s.layout] = [...next]; delete s.packs[n].edits[k]; }));
  };
  const toggleChart = () => up(s => { const on = !s.packs[p].chart; PACKS.forEach(n => { s.packs[n].chart = on; }); });

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const im = await loadImage(URL.createObjectURL(f));
    if (!im) { toast(t('pictureUnread')); return; }
    setAssets(a => ({ ...a, myBg: im }));
    up(s => { s.bg = 'mine'; });
  };

  // ── export ──
  const exportOpts: Array<{ k: Variant; t: string; d: string }> = [
    { k: 'full', t: summ ? t('withMap') : t('withChart'), d: t('fullStory') },
    { k: 'noMap', t: summ ? t('noMap') : t('noChart'), d: t('numbersOnPicture') },
    { k: 'splits', t: t('splitsOnly'), d: t('splitsSub') },
  ];
  const noLaps = !chartRun(S, sess, p, 'laps');
  const canCopy = !X.all && typeof window !== 'undefined' && !!navigator.clipboard && 'ClipboardItem' in window;

  const doCopy = async () => {
    if (!scene) return;
    try {
      // The blob goes in as a promise so Safari still counts this as part of the tap.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPngBlob(renderExport(scene, p, X.variant)) })]);
      toast(t('copiedInstagram'));
    } catch {
      toast(t('copyBlocked'));
    }
  };

  const doShare = async () => {
    if (!scene) return;
    const files: File[] = [];
    for (const n of X.all ? shown : [p]) {
      if (X.variant === 'splits' && !chartRun(S, sess, n, 'laps')) continue;
      const blob = await toPngBlob(renderExport(scene, n, X.variant));
      files.push(new File([blob], `madregot-${sess.date}-pack${n}-${VARIANT_FILE[X.variant]}.png`, { type: 'image/png' }));
    }
    if (!files.length) return;
    if (navigator.canShare?.({ files })) {
      try { await navigator.share({ files }); return; } catch (err) { if ((err as Error).name === 'AbortError') return; }
    }
    for (const f of files) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    }
    toast(files.length > 1 ? t('picturesSaved', { n: files.length }) : t('pictureSaved'));
  };

  // The same card the runner gets from "Share" on the run: the feed item comes from
  // the lookup the run page's share uses, so their hidden stats stay hidden here too.
  const openRunner = async (id: string) => {
    if (opening) return;
    setOpening(id);
    try {
      const { item } = await fetchFeedItemByActivity(id);
      if (!item?.activity) throw new Error('no activity');
      setSheet(null);
      setShareItem(withoutHeartRate(item));
    } catch {
      toast(t('runNotOpened'));
    } finally {
      setOpening(null);
    }
  };

  // ── sheets ──
  let sheetBody: React.ReactNode = null;
  if (sheet?.kind === 'runner') {
    sheetBody = (
      <>
        <h3>{t('shareRunOf', { n: p })}</h3>
        <div className="pick">
          {rs.slice().sort((a, b) => b.dist - a.dist).map(r => (
            <button key={r.id} disabled={!!opening} onClick={() => openRunner(r.id)}>
              <span><bdi dir="ltr">{r.name}</bdi></span>
              <span>{opening === r.id ? '…' : `${fmtKm(r.dist)} · ${fmtPace(r.pace)}`}</span>
            </button>
          ))}
        </div>
        <div className="src">{t('shareRunSub')}</div>
        <div className="seg" style={{ marginTop: 14 }}><button className="on" onClick={() => setSheet(null)}>{tc('back')}</button></div>
      </>
    );
  } else if (sheet?.kind === 'chart') {
    sheetBody = (
      <>
        <h3>{t('runShown', { n: p })}</h3>
        <div className="pick">
          {rs.filter(summ ? r => !!r.route : r => r.laps.length > 0).map(r => (
            <button key={r.id} className={fr && r.id === fr.id ? 'on' : ''} onClick={() => { up(s => { s.packs[p].chartRun = r.id; }); setSheet({ kind: 'numbers' }); }}>
              <span>{r.name}</span>
              <span>{summ ? `${fmtPace(r.pace)} · ${fmtKm(r.dist)}` : `${r.laps.length} laps · ${fmtKm(r.dist)}`}</span>
            </button>
          ))}
        </div>
        <div className="src">{summ ? t('runShownMap') : t('runShownChart')}</div>
        <div className="seg" style={{ marginTop: 14 }}><button className="on" onClick={() => setSheet({ kind: 'numbers' })}>{tc('back')}</button></div>
      </>
    );
  } else if (sheet?.kind === 'slot' && sl[sheet.i]) {
    const s = sl[sheet.i], m = METRICS[s.key], ed = cfg.edits[s.key] || {};
    sheetBody = (
      <SlotEditor
        key={`${p}-${s.key}-${s.run?.id ?? ''}-${ed.value ?? ''}`}
        pack={p} slot={s}
        runners={m.rank ? ranked(s.key, rs).slice(0, 6).map(r => ({ id: r.id, name: r.name, val: m.val!(r) })) : null}
        hasValueEdit={ed.value != null}
        onPick={id => up(st => { const e = { ...(st.packs[p].edits[s.key] || {}), runId: id }; delete e.value; st.packs[p].edits[s.key] = e; })}
        onRestore={() => up(st => { delete st.packs[p].edits[s.key]!.value; })}
        typed={typed} asking={asking} onStay={() => setAsking(false)}
        onCancel={() => { setAsking(false); setSheet(null); }}
        onSave={(v, ti) => {
          up(st => {
            const e = { ...(st.packs[p].edits[s.key] || {}) };
            if (v && v !== s.auto) e.value = v; else delete e.value;
            if (ti && ti !== m.title) e.title = ti; else delete e.title;
            st.packs[p].edits[s.key] = e;
          });
          setAsking(false);
          setSheet(null);
        }}
      />
    );
  } else if (sheet?.kind === 'export') {
    sheetBody = (
      <>
        <div className="xhead"><h3>{t('shareAndCopy')}</h3><button className="xclose" aria-label={t('close')} onClick={() => setSheet(null)}>✕</button></div>
        <div className="seg" style={{ marginTop: 10 }}>
          <button className={!X.all ? 'on' : ''} onClick={() => setX(x => ({ ...x, all: false }))}><i style={{ background: GROUP_HEX[p - 1] }} />{t('pack', { n: p })}</button>
          <button className={X.all ? 'on' : ''} onClick={() => setX(x => ({ ...x, all: true }))}>{t('allThree')}</button>
        </div>
        <div className="xopts">
          {exportOpts.map(o => {
            const dis = o.k === 'splits' && noLaps;
            return (
              <button key={o.k} className={`xopt ${X.variant === o.k ? 'on' : ''}`} disabled={dis} onClick={() => setX(x => ({ ...x, variant: o.k }))}>
                <span className={`xth ${o.k === 'splits' ? 'stk' : ''}`}>
                  <canvas ref={el => { drawThumb(el, o.k); }} />
                  {X.all && <em>×3</em>}
                </span>
                <b>{o.t}</b>
                <small>{dis ? t('noLapsInPack') : o.d}</small>
                <span className="rad" />
              </button>
            );
          })}
        </div>
        <div className="xact">
          <button className="btn b2" disabled={!canCopy} onClick={doCopy}>{t('copy')}</button>
          <button className="btn b1" onClick={doShare}>{X.all ? t('shareThree') : t('shareSave')}</button>
        </div>
        <div className="src" style={{ textAlign: 'center' }}>
          {X.all ? t('copyOne') : t('afterCopy')}
        </div>
      </>
    );
  }

  const firstNames = (n: Pack) => runsFor(S, sess, n).map(r => r.name.split(' ')[0]).join(', ');
  const rankedOn = cfg.metrics[S.layout].filter(k => METRICS[k].rank).length;

  const numbersBody = (
    <>
      <div className="sec">{t('storyKind')}</div>
      <div className="seg">
        {(Object.keys(LAYOUTS) as Array<keyof typeof LAYOUTS>).map(k => (
          <button key={k} className={`lay ${S.layout === k ? 'on' : ''}`} onClick={() => up(s => { s.layout = k; })}>
            <span className="mini">{k === 'chart' ? <><b className="a" /><b className="b" /></> : <><b className="r" /><b className="s" /></>}</span>
            {t(`layout_${k}`)}
            <small>{k === 'chart' ? t('kindChartSub') : t('kindMapSub')}</small>
          </button>
        ))}
      </div>

      <div className="sec">{t('whatWritten')}</div>
      <div className="card">
        {METRIC_ORDER[S.layout].map(k => {
          const on = cfg.metrics[S.layout].includes(k);
          const dis = !on && !shown.some(n => metricAvailable(S, sess, n, k));
          return (
            <button key={k} className={`opt ${on ? 'on' : ''}`} disabled={dis} onClick={() => toggleMetric(k)}>
              <span className="ck">{on ? '✓' : ''}</span>
              <span className="tx">
                <span className="tt">{t(`metric_${k}`)}</span>
                <span className="ds" style={{ display: 'block' }}>{t(`metricDesc_${k}`)}</span>
                <span className="vals">
                  {shown.map(n => (
                    <span key={n}><i style={{ background: GROUP_HEX[n - 1] }} /><bdi dir="ltr">{metricPreview(S, sess, n, k)}</bdi></span>
                  ))}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="sec">{summ ? t('route') : t('chart')}</div>
      <div className="card">
        <button className={`opt ${cfg.chart ? 'on' : ''}`} onClick={toggleChart}>
          <span className="ck">{cfg.chart ? '✓' : ''}</span>
          <span className="tx">
            <span className="tt">{summ ? t('runRoute') : t('workoutChart')}</span>
            <span className="ds" style={{ display: 'block' }}>
              {summ ? t('routeOf') : t('lapsOf')}
            </span>
          </span>
        </button>
        {cfg.chart && shown.map(n => {
          const r = chartRun(S, sess, n);
          return (
            <button key={n} className="fr" disabled={!r} onClick={() => { up(s => { s.pack = n; }); setSheet({ kind: 'chart' }); }}>
              <span className="dot" style={{ background: GROUP_HEX[n - 1] }} />
              <span className="nm">{r ? <><bdi dir="ltr">{r.name}</bdi> · {summ ? <><bdi dir="ltr">{fmtKm(r.dist)}</bdi> {tc('km')}</> : t('laps', { n: r.laps.length })}</> : (summ ? t('noRoute') : t('noLaps'))}</span>
              {r && <span className="x">{t('swap')}</span>}
            </button>
          );
        })}
      </div>
      <div className="lim">
        {summ
          ? t('limMap', { max })
          : t('limChart', { max })}
      </div>
      {rankedOn >= 2 && (
        <button className={`tg ${S.nextInLine ? 'on' : ''}`} style={{ marginTop: 8 }} onClick={() => up(s => { s.nextInLine = !s.nextInLine; })}>
          <span>{t('nextInLine')}</span><i />
        </button>
      )}
    </>
  );

  const designBody = (
    <>
      <div className="sec">{t('background')}</div>
      <div className="seg">
        <button className={S.bg === 'club' ? 'on' : ''} onClick={() => up(s => { s.bg = 'club'; })}>{t('bgClub')}</button>
        <button className={S.bg === 'mine' ? 'on' : ''} onClick={() => fileRef.current?.click()}>{assets.myBg ? t('bgMine') : t('bgPick')}</button>
        <button className={S.bg === 'clear' ? 'on' : ''} onClick={() => up(s => { s.bg = 'clear'; })}>{t('bgClear')}</button>
      </div>

      <div className="sec">{t('logo')}</div>
      <div className="logos">
        {(Object.keys(LOGO_KINDS) as LogoKind[]).map(k => (
          <button key={k} className={`lgo ${S.logo.kind === k ? 'on' : ''}`} onClick={() => up(s => { s.logo.kind = k; })}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {LOGO_KINDS[k].src ? <img src={LOGO_KINDS[k].src} alt="" className={S.logo.color} /> : <span className="nolg">✕</span>}
            <small>{t(`logo_${k}`)}</small>
          </button>
        ))}
      </div>
      {S.logo.kind !== 'none' && (
        <div className="seg" style={{ marginTop: 8 }}>
          <button className={S.logo.color === 'white' ? 'on' : ''} onClick={() => up(s => { s.logo.color = 'white'; })}>{t('logoWhite')}</button>
          <button className={S.logo.color === 'black' ? 'on' : ''} onClick={() => up(s => { s.logo.color = 'black'; })}>{t('logoBlack')}</button>
        </div>
      )}

      <div className="sec">{t('whatSeen')}</div>
      <div className="card">
        {SHOW.map(([k, n]) => (
          <button key={k} className={`tg sw ${S.show[k] ? 'on' : ''}`} onClick={() => up(s => { s.show[k] = !s.show[k]; })}>
            <span>{n}</span><i />
          </button>
        ))}
      </div>
    </>
  );

  const captionBody = (
    <>
      <div className="sec">{t('captionPer')}</div>
      {shown.map(n => (
        <div key={n} className="capin">
          <span className="dot" style={{ background: GROUP_HEX[n - 1] }} />
          <input className="inp" aria-label={t('captionFor', { n })} placeholder={t('pack', { n })} value={S.packs[n].caption}
            onChange={e => { const v = e.target.value; up(s => { s.packs[n].caption = v; }); }} />
        </div>
      ))}
    </>
  );

  // Settings open as a sheet over the picture, with a live copy of the story at its
  // top so every tap shows what it changed.
  if (sheet?.kind === 'numbers' || sheet?.kind === 'design' || sheet?.kind === 'caption') {
    sheetBody = (
      <>
        <div className="shead">
          <canvas ref={el => { if (el && scene) drawStory(el, scene, p); }} className="lth" width={STORY_W} height={STORY_H} />
          <div>
            <h3>{sheet.kind === 'numbers' ? t('numbers') : sheet.kind === 'design' ? t('design') : t('caption')}</h3>
            <div className="src">{t('liveUpdate', { n: p })}</div>
          </div>
        </div>
        {sheet.kind === 'numbers' ? numbersBody : sheet.kind === 'design' ? designBody : captionBody}
        <button className="btn b1 done" onClick={() => setSheet(null)}>{tc('done')}</button>
      </>
    );
  }

  const on = cfg.metrics[S.layout];
  const numbersChip = on.length ? `${t(`metric_${on[0]}`)}${on.length > 1 ? ` +${on.length - 1}` : ''}` : t('none');
  const bgName = S.bg === 'club' ? t('bgClub') : S.bg === 'mine' ? t('bgMine') : t('bgClear');

  let body: React.ReactNode;
  if (step === 0) {
    body = (
      <>
        {days}
        <div className="sec">{t('whoRan')}</div>
        <div className="card">
          {shown.map((n, i) => (
            <div key={n} className="pk">
              <span className="dot" style={{ background: GROUP_HEX[n - 1] }} />
              <span className="n">{t('pack', { n })}</span>
              <span className="who" dir="ltr">{firstNames(n)}</span>
              <span className="c">{counts[i]}</span>
            </div>
          ))}
        </div>
        {un.length > 0 && (
          <>
            <div className="sec">{t('unknownPack', { n: un.length })}</div>
            <div className="card">
              {un.map(r => (
                <div key={r.id} className="un">
                  <span className="nm" dir="ltr">{r.name}</span>
                  <span className="km"><bdi dir="ltr">{fmtKm(r.dist)}</bdi> {tc('km')}</span>
                  {PACKS.map(n => (
                    <button key={n} style={{ color: GROUP_INK_HEX[n - 1] }} aria-label={t('toPack', { name: r.name, n })} onClick={() => up(s => { s.assign[r.id] = n; })}>{n}</button>
                  ))}
                </div>
              ))}
            </div>
          </>
        )}
        <div className="hint">
          {t.rich('onlyMorning', { time: SESSION_ENDS, bdi: (c) => <bdi dir="ltr">{c}</bdi> })}
          {du.length > 0 && <> {t('duplicates', { n: du.length })}</>}
          {' '}{t('changeOnPicture')}
        </div>
        <div className="stepfoot"><button className="btn b1" onClick={() => go(1)}>{t('makePicture')}</button></div>
      </>
    );
  } else {
    body = (
      <>
        <div className="ptabs">
          {shown.map((n, i) => (
            <button key={n} className={n === p ? 'on' : ''} onClick={() => up(s => { s.pack = n; })}>
              <span className="dot" style={{ background: GROUP_HEX[n - 1] }} />{t('pack', { n })} <small>{counts[i]}</small>
            </button>
          ))}
        </div>
        {rs.length > 0 && <button className="runShare" onClick={() => setSheet({ kind: 'runner' })}>{t('shareRunner')}</button>}
        <div className="prev">
          {!rs.length && <div className="hint">{t('noMorningRuns')}</div>}
          <div className="canvasBox"><canvas ref={cvRef} width={STORY_W} height={STORY_H} /></div>
        </div>
        <div className="chips">
          <button onClick={() => setSheet({ kind: 'numbers' })}>{t.rich('chipNumbers', { value: numbersChip, b: (c) => <b>{c}</b> })}</button>
          <button onClick={() => setSheet({ kind: 'design' })}>{t.rich('chipDesign', { value: `${t(`layout_${S.layout}`)} · ${bgName}`, b: (c) => <b>{c}</b> })}</button>
          <button onClick={() => setSheet({ kind: 'caption' })}>{t.rich('chipCaption', { value: cfg.caption || t('none'), b: (c) => <b>{c}</b> })}</button>
          {sl.map((s, i) => <button key={s.key} onClick={() => setSheet({ kind: 'slot', i })}>{t('editSlot', { title: s.title === METRICS[s.key].title ? t(`metric_${s.key}`) : s.title })}</button>)}
        </div>
        <div className="stepfoot">
          <button className="btn back" onClick={() => { setX(x => ({ ...x, all: true })); setSheet({ kind: 'export' }); }}>{t('allThree')}</button>
          <button className="btn b1" onClick={() => { setX(x => ({ ...x, all: false })); setSheet({ kind: 'export' }); }}>{t('shareCopy')}</button>
        </div>
      </>
    );
  }

  return (
    <div className="psx" dir="rtl" ref={rootRef}>
      {title}
      <div className="steps">
        {STEPS.map((i) => (
          <button key={i} className={i === step ? 'on' : i < step ? 'done' : ''} onClick={() => go(i)}>
            <i />{i + 1} · {t(`step_${i}`)}
          </button>
        ))}
      </div>
      {body}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} />

      {/* On <body>, not in the page: the app's content column is transformed, which
          would pin `position: fixed` to the column instead of the screen. */}
      <BottomSheet open={!!sheet} onOpenChange={(o) => { if (!o) setSheet(null); }} beforeClose={() => { if (!typed.current) return true; setAsking(true); return false; }} className="mx-auto max-w-[520px]" title={<span className="sr-only">{t('storyOf', { n: p })}</span>}>
        {/* Not dragged closed from inside: there are pictures and fields to press here. */}
        <div className="psx insheet" dir="rtl" data-vaul-no-drag="">{sheetBody}</div>
      </BottomSheet>
      {createPortal(
        <div className="psx" dir="rtl">
          <div className={`toast ${toastMsg ? 'show' : ''}`}>{toastMsg}</div>
        </div>,
        document.body,
      )}
      {shareItem && <ShareSheet subject={{ kind: 'workout', item: shareItem }} onClose={() => setShareItem(null)} />}
    </div>
  );
}

function SlotEditor({ pack, slot, runners, hasValueEdit, typed, asking, onStay, onPick, onRestore, onCancel, onSave }: {
  pack: Pack;
  slot: ReturnType<typeof slots>[number];
  runners: Array<{ id: string; name: string; val: string }> | null;
  hasValueEdit: boolean;
  /** Told whether something here is typed and not saved. */
  typed: MutableRefObject<boolean>;
  asking: boolean;
  onStay: () => void;
  onPick: (runId: string) => void;
  onRestore: () => void;
  onCancel: () => void;
  onSave: (value: string, title: string) => void;
}) {
  const t = useTranslations('packStories');
  const tc = useTranslations('common');
  const tu = useTranslations('unsaved');
  const [value, setValue] = useState(slot.value);
  const [title, setTitle] = useState(slot.title);
  const changed = value.trim() !== slot.value.trim() || title.trim() !== slot.title.trim();
  useEffect(() => { typed.current = changed; return () => { typed.current = false; }; }, [typed, changed]);
  const save = () => onSave(value.trim(), title.trim());
  if (asking) {
    return (
      <div role="alertdialog" aria-label={tu('change')}>
        <h3>{tu('change')}</h3>
        <div className="src">{t('unsavedSub')}</div>
        <div className="seg" style={{ marginTop: 16 }}>
          <button onClick={onCancel}>{tu('changeLeave')}</button>
          <button onClick={onStay}>{tu('changeStay')}</button>
          <button className="on" style={{ background: 'var(--brand)', color: '#fff' }} onClick={save}>{tc('save')}</button>
        </div>
      </div>
    );
  }
  return (
    <>
      <h3>{t('pack', { n: pack })} · {slot.title}</h3>
      {runners && (
        <>
          <div className="sec">{t('who')}</div>
          <div className="pick">
            {runners.map(r => (
              <button key={r.id} className={slot.run && r.id === slot.run.id ? 'on' : ''} onClick={() => onPick(r.id)}>
                <span>{r.name}</span><span>{r.val}</span>
              </button>
            ))}
          </div>
          <div className="src">{t('sortedByWatch')}</div>
        </>
      )}
      <div className="sec">{t('valueShown')}</div>
      <div className="row2">
        <input className="inp" value={value} onChange={e => setValue(e.target.value)} />
        <span style={{ fontSize: 12, color: '#6b7280' }}><bdi dir="ltr">{slot.unit}</bdi></span>
      </div>
      <div className="src">
        {t.rich('fromWatch', { value: slot.auto, b: (c) => <b dir="ltr">{c}</b> })}
        {hasValueEdit && <> · <button onClick={onRestore}>{t('restoreWatch')}</button></>}
      </div>
      <div className="sec">{t('slotTitle')}</div>
      <input className="inp" value={title} onChange={e => setTitle(e.target.value)} />
      <div className="seg" style={{ marginTop: 16 }}>
        <button onClick={onCancel}>{tc('cancel')}</button>
        <button className="on" style={{ background: 'var(--brand)', color: '#fff' }} onClick={save}>{tc('save')}</button>
      </div>
    </>
  );
}
