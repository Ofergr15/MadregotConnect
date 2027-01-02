'use client';

import { useCoreConfirm } from '@/components/CoreAddConfirm';
import { personMatches } from '@/lib/search/match';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Eye, GraduationCap, Pencil, ShieldCheck, Users } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { teammateHref } from '@/lib/athletes/profile-link';
import { cn, GROUP_HEX, GROUP_INK_HEX } from '@/lib/utils';
import { EmptyState, SkeletonList, LoadError } from '@/components/ui';
import { MIN_IN_GROUP, type AgeCount } from '@/lib/club-numbers/ages';
import { useClubNumbers } from '@/lib/club-numbers/use-club-numbers';
import { ACADEMY_PACK, CLUB_PACKS, ENTRY_STEPS, FOURTH_PACK, packsShown, teamDaysBusier, type ClubNumbers } from '@/lib/club-numbers/compute';

type Data = ClubNumbers & { insights: { ageGroups?: AgeCount[] }; access: { admin: boolean; partners?: boolean; managers: string[] } };
import { Columns, CountColumns, Legend, Spark, WeekColumns, WeekLines, dm } from './charts';
import { Partners } from './Partners';

/**
 * "מדרגות במספרים" — the club's numbers for its admin (mockup ~/.cache/madregot/club-numbers-v3.html,
 * Ofer 2026-10-20). The overview opens on the people: the club's runners first, then the academy.
 * Every row leads to the screen where the thing it counts is handled.
 */

// Copy lives in messages/{he,en}.json under `clubNumbers` (tab_<tab>, step_<step>, funnel_<stage>,
// day_N / dayShort_N with 0 = Sunday, monShort_N with 1 = January).
const TABS = ['overview', 'academy', 'core', 'growth', 'packs', 'insights', 'stability', 'attention', 'partners'] as const;
type Tab = (typeof TABS)[number];
type T = ReturnType<typeof useTranslations>;

const BLUE = '#1525FF', VIO = '#6D28D9', GREY = '#9A9CA6', PINK = '#C2185B', GREEN = '#15803d';
const [PACK_1, PACK_2, PACK_3, , NO_PACK] = CLUB_PACKS;
const PACK_COLOR: Record<string, string> = { [PACK_1]: BLUE, [PACK_2]: GROUP_HEX[1], [PACK_3]: VIO, [FOURTH_PACK]: GROUP_HEX[3], [NO_PACK]: GREY, [ACADEMY_PACK]: PINK };
/** The same as a thin line, and in the legend of one. */
const PACK_LINE: Record<string, string> = { ...PACK_COLOR, [PACK_2]: GROUP_INK_HEX[1] };
/** Who the step waits on: the trainee, except the first plan (the coach's). */
const STEP_OWNER: Record<(typeof ENTRY_STEPS)[number], 'ownerTrainee' | 'ownerCoach'> = { inApp: 'ownerTrainee', watch: 'ownerTrainee', test: 'ownerTrainee', form: 'ownerTrainee', plan: 'ownerCoach' };
const FUNNEL_STAGES = ['contact', 'form', 'characterization', 'test', 'first_plan'];
const SUN_ORDER = [0, 1, 2, 3, 4, 5, 6];
/** Day letters in the week's own order: Mon–Sun under the activity-week flag (task 81). */
const daysOf = (d: { weekStartsOn?: string }, t: T, kind: 'day' | 'dayShort' = 'day') =>
  (d.weekStartsOn === 'monday' ? [...SUN_ORDER.slice(1), SUN_ORDER[0]] : SUN_ORDER).map((i) => t(`${kind}_${i}`));
/** A pack's data key ("דבוקה 2", "בלי דבוקה", the academy) → its label in the reader's language. */
const packLabel = (t: T, p: string) => {
  if (p === ACADEMY_PACK) return t('academy');
  if (p === NO_PACK) return t('noPack');
  if (p === FOURTH_PACK) return t('pack', { n: 4 });
  const m = /(\d+)$/.exec(p);
  // 1-3 are the club's packs; from 4 up it is a trainee's academy level.
  return m ? t(Number(m[1]) > 3 ? 'level' : 'pack', { n: m[1] }) : p;
};
const packHref = (p: string, other: string) => { const i = (CLUB_PACKS as readonly string[]).indexOf(p); return i >= 0 && p !== NO_PACK ? `/dashboard/packs/${i + 1}` : other; };
/** `monthShort` in the reader's language (1 = January). */
const mon = (t: T, m: number) => t(`monShort_${((m - 1 + 12) % 12) + 1}`);

const n = (v: number) => Math.round(v).toLocaleString('en-US');
const B = ({ children }: { children: React.ReactNode }) => <bdi dir="ltr">{children}</bdi>;
/** The `<num>` tag in the messages: a number isolated LTR, as `B`. */
const num = (chunks: React.ReactNode) => <B>{chunks}</B>;
const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%`;
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
const profile = (id: string) => teammateHref(id) ?? '/dashboard/people';
const mmss = (v: number | null) => (v == null ? '—' : `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`);

// ── small pieces ────────────────────────────────────────────────────────────────────

function Card({ children, className, href }: { children: React.ReactNode; className?: string; href?: string }) {
  const cls = cn('mx-4 mb-2 block rounded-[22px] bg-card p-4', href && 'active:opacity-80', className);
  return href ? <Link href={href} className={cls}>{children}</Link> : <section className={cls}>{children}</section>;
}
const Sub = ({ children }: { children: React.ReactNode }) => <div className="px-4 pb-2 pt-4 text-[12.5px] font-extrabold text-ink-400">{children}</div>;
function CardHead({ title, side }: { title: string; side?: React.ReactNode }) {
  return <div className="mb-2 flex items-baseline justify-between gap-2"><b className="text-sm font-extrabold text-ink-900">{title}</b>{side && <span className="text-[11.5px] text-ink-400">{side}</span>}</div>;
}
function Insight({ children, tone = 'b' }: { children: React.ReactNode; tone?: 'b' | 'y' }) {
  return <div className={cn('mt-2 rounded-[14px] px-4 py-2 text-[12.5px] font-medium leading-relaxed', tone === 'b' ? 'bg-[#EEF0FF] text-[#1D2A99]' : 'bg-[#FFF4E5] text-[#7A3E06]')}>{children}</div>;
}
function Tri({ items }: { items: Array<[React.ReactNode, string, string?]> }) {
  return (
    <div className="mt-2 flex border-t border-[#F0F1F4] pt-2">
      {items.map(([v, l, tone], i) => (
        <div key={i} className={cn('flex flex-1 flex-col gap-px', i > 0 && 'border-s border-[#F0F1F4] ps-2')}>
          <b className={cn('text-[17px] font-black', tone === 'up' && 'text-[#15803d]', tone === 'dn' && 'text-[#B42318]')}>{v}</b>
          <span className="text-[11px] leading-tight text-ink-400">{l}</span>
        </div>
      ))}
    </div>
  );
}
function Kpi({ label, value, note, tone, href }: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: 'pink' | 'pinkLine' | 'up'; href?: string }) {
  const body = (
    <>
      <span className={cn('text-[11.5px] font-extrabold', tone === 'pink' || tone === 'pinkLine' ? 'text-[#C2185B]' : 'text-ink-400')}>{label}</span>
      <b className={cn('mt-0.5 text-[32px] font-black leading-[1.1] tracking-tight', tone === 'pink' ? 'text-[#8E1043]' : 'text-ink-900')}>{value}</b>
      {note && <em className="text-[11px] not-italic text-ink-400">{note}</em>}
    </>
  );
  const cls = cn('flex flex-1 flex-col rounded-[20px] p-3', tone === 'pink' ? 'bg-[#FCE9F2]' : 'bg-card', tone === 'pinkLine' && 'shadow-[inset_0_0_0_1.5px_#F3D3E2]');
  return href ? <Link href={href} className={cn(cls, 'active:opacity-80')}>{body}</Link> : <div className={cls}>{body}</div>;
}
function SectionHead({ icon: Icon, title, side, academy }: { icon: typeof Users; title: string; side: string; academy?: boolean }) {
  return (
    <div className={cn('mx-4 mb-2.5 mt-6 flex items-center gap-2.5 border-t border-[#E1E3EA] pt-4', !academy && 'mt-3.5 border-t-0 pt-0')}>
      <span className={cn('grid h-[34px] w-[34px] place-items-center rounded-[11px]', academy ? 'bg-[#FCE9F2] text-[#C2185B]' : 'bg-[#EEF0FF] text-brand-600')}><Icon className="h-[18px] w-[18px]" /></span>
      <h2 className={cn('text-[22px] font-black tracking-tight', academy ? 'text-[#8E1043]' : 'text-ink-900')}>{title}</h2>
      <span className="ms-auto text-xs font-bold text-ink-400">{side}</span>
    </div>
  );
}
const Up = ({ v }: { v: number }) => <span className={v >= 0 ? 'text-[#15803d]' : 'text-[#B42318]'}><B>{pct(v)}</B></span>;

// ── the screen ──────────────────────────────────────────────────────────────────────

export function ClubNumbers() {
  const tn = useTranslations('clubNumbers');
  const [tab, setTab] = useState<Tab>('overview');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t && TABS.some((k) => k === t)) setTab(t as Tab);
  }, []);
  const { data, error, isLoading, mutate } = useClubNumbers<Data>();
  const go = (t: Tab) => { setTab(t); window.history.replaceState(null, '', `?tab=${t}`); window.scrollTo({ top: 0 }); };

  return (
    <div className="pb-28">
      <div className="flex items-center justify-between px-[18px] pt-2">
        <h1 className="text-[27px] font-black tracking-tight text-ink-900">{tn('title')}</h1>
        {data?.access?.admin && (
          // Who sees this screen is set where every other access is: the roles screen.
          <Link href="/dashboard/roles?filter=managers" className="flex min-h-[36px] items-center gap-1 rounded-full bg-card px-3 text-[12.5px] font-bold text-brand-600">
            <ShieldCheck className="h-4 w-4" />{tn('whoSees')}<span className="text-ink-400"> · <B>{data.access.managers.length}</B></span>
          </Link>
        )}
      </div>
      <div className="mt-2 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
        {/* Partner order amounts are the primary admin's (ROLE-AUDIT S12): the tab follows the route's own
            rule (access.partners = mayViewPartnerOrders), so no tab for a club manager or an extra-role admin. */}
        {TABS.filter((k) => k !== 'partners' || data?.access?.partners === true).map((k) => (
          <button key={k} type="button" onClick={() => go(k)} className={cn('min-h-[34px] flex-none rounded-full px-3 text-[12.5px] font-bold', tab === k ? 'bg-ink-900 text-white' : 'bg-card text-ink-500')}>{tn(`tab_${k}`)}</button>
        ))}
      </div>
      {error && (error as { status?: number }).status === 403 ? <EmptyState title={tn('forbidden')} />
        : error && !data ? <LoadError title={tn('loadFailed')} onRetry={() => { void mutate(); }} />
        : isLoading || !data ? <div className="p-4"><SkeletonList count={5} /></div>
          : (
            <>
              {tab === 'overview' && <Overview d={data} go={go} />}
              {tab === 'core' && <Core d={data} onSaved={async () => {
                // The screen reads a snapshot (up to 10 minutes old): after a change, ask for fresh
                // numbers, or the person just added stays under "מתאימים" and the tap looks dead (Ofer 10-27).
                const res = await fetch('/api/admin/club-numbers?fresh=1', { headers: await apiHeaders() }).catch(() => null);
                if (res?.ok) await mutate(await res.json(), { revalidate: false }); else await mutate();
              }} />}
              {tab === 'growth' && <Growth d={data} />}
              {tab === 'packs' && <Packs d={data} />}
              {tab === 'academy' && <Academy d={data} />}
              {tab === 'insights' && <Insights d={data} />}
              {tab === 'stability' && <Stability d={data} />}
              {tab === 'attention' && <Attention d={data} />}
              {tab === 'partners' && data.access?.partners === true && <Partners />}
            </>
          )}
    </div>
  );
}

// ── overview ────────────────────────────────────────────────────────────────────────

function EntryRow({ count, title, tone, people, action, href }: { count: number; title: string; tone: 'w' | 'r' | 'x' | 'ok'; people: Array<{ id: string; name: string }>; action?: string; href: string }) {
  const tones = { w: ['bg-[#FFF4E5] text-[#B45309]', '#B45309'], r: ['bg-[#EEF0FF] text-brand-600', BLUE], x: ['bg-[#FDECEA] text-[#B42318]', '#B42318'], ok: ['bg-[#E8F6EE] text-[#15803d]', GREEN] } as const;
  return (
    <Link href={href} className="flex items-center gap-2.5 border-b border-[#F3F4F6] py-2.5 last:border-0 active:opacity-70">
      <span className={cn('grid h-[34px] w-[34px] flex-none place-items-center rounded-[11px] text-[15px] font-black', tones[tone][0])}><B>{count}</B></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <b className="text-[13.5px] font-extrabold text-ink-900">{title}</b>
        <span className="truncate text-end text-[11.5px] text-ink-400" dir="ltr">{people.length ? people.map((p) => p.name).join(' · ') : '—'}</span>
      </span>
      {people.length > 0 && (
        <span className="flex flex-none">
          {people.slice(0, 3).map((p) => <i key={p.id} className="-ms-[7px] grid h-6 w-6 place-items-center rounded-full border-2 border-white text-[8.5px] font-extrabold not-italic text-white first:ms-0" style={{ background: tones[tone][1] }}>{initials(p.name)}</i>)}
        </span>
      )}
      {action && <span className="flex-none rounded-full bg-[#F2F3F6] px-2.5 py-[5px] text-[11.5px] font-extrabold text-brand-600">{action}</span>}
    </Link>
  );
}

function Overview({ d, go }: { d: Data; go: (t: Tab) => void }) {
  const tn = useTranslations('clubNumbers');
  const days = daysOf(d, tn, 'dayShort');
  const c = d.overview.club; const a = d.overview.academy;
  const fullWeeks = d.weeks.slice(0, -1);
  return (
    <>
      <SectionHead icon={Users} title={tn('runnersTitle')} side={tn('packsCount', { n: 3 })} />
      <div className="mx-4 flex gap-2">
        <Kpi label={tn('members')} value={<B>{c.members}</B>} note={<span className="text-[#15803d]">{tn.rich('plusThisMonth', { n: c.newThisMonth, num })}</span>} href="/dashboard/people" />
        <Kpi label={tn('ranThisWeek')} value={<B>{c.ranThisWeek}</B>} note={<>{tn.rich('openedApp', { opened: c.opened7, active: c.accountsActive, num })}</>} />
      </div>
      <Card className="mt-2.5" href="/dashboard/team-volume">
        <CardHead title={tn('weekVsWeek')} side={tn('kmSinceLaunch')} />
        <WeekColumns weeks={fullWeeks} km={c.weeklyKm.map((w) => w.km)} soFar={c.soFar} lastSame={c.lastSame} projected={c.projected} nowLabel={tn('thisWeek')} />
        <Legend items={[{ label: tn('weekSoFar'), color: BLUE }, { label: tn('projected'), color: BLUE, dashed: true }, { label: tn('lastWeekSamePoint'), color: '#16171F', line: true }]} />
        <Tri items={[[<B key="a">{n(c.soFar)}</B>, tn('weekSoFarRange', { range: d.dayIndex > 0 ? `${days[0]}–${days[d.dayIndex]}` : days[0] })], [<B key="b">{n(c.lastSame)}</B>, tn('lastWeekUntil', { day: days[d.dayIndex] })], [c.projected != null ? <B key="c">{n(c.projected)}</B> : '—', tn('projected')]]} />
      </Card>
      <Card>
        <button type="button" onClick={() => go('growth')} className="block w-full text-start">
          <CardHead title={tn('accountsTitle')} side={<>{tn.rich('accountsSide', { from: c.accounts[0], to: c.accounts.at(-1) ?? 0, num })}</>} />
          <WeekLines weeks={d.weeks} series={[{ label: 'accounts', color: BLUE, values: c.accounts }]} area />
        </button>
        <Tri items={[[<B key="a">{`${c.opened7}/${c.accountsActive}`}</B>, tn('openedThisWeek')], [<B key="b">+{c.accountsNewMonth}</B>, tn('lastMonth')], [<B key="c">{c.invited}</B>, tn('invitedNotIn')]]} />
      </Card>
      <Sub>{tn('entryTitle')}</Sub>
      <Card className="px-3.5 py-1.5">
        <EntryRow count={c.entry.pending.length} title={tn('entryPending')} tone="w" people={c.entry.pending} action={tn('approve')} href="/dashboard/entry-queue" />
        <EntryRow count={c.entry.ready.length} title={tn('entryReady')} tone="r" people={c.entry.ready} action={tn('resend')} href="/dashboard/registrations" />
        <EntryRow count={c.entry.silent.length} title={tn('entrySilent')} tone="x" people={c.entry.silent} action={tn('check')} href="/dashboard/people" />
        <EntryRow count={c.entry.active} title={tn('entryActive')} tone="ok" people={[]} href="/dashboard/people" />
        {c.entry.duplicates.length > 0 && (
          <Link href="/dashboard/people" className="my-1.5 block rounded-[10px] bg-[#FFF4E5] px-2.5 py-[7px] text-[11.5px] text-[#7A3E06]">
            {tn.rich('duplicates', { names: c.entry.duplicates.join(', '), bdi: (chunks) => <bdi>{chunks}</bdi> })}
          </Link>
        )}
      </Card>

      <SectionHead icon={GraduationCap} title={tn('academy')} side={tn('academySide', { coaches: a.coaches, bands: a.bandsTotal })} academy />
      <div className="mx-4 flex gap-2">
        <Kpi label={tn('trainees')} value={<B>{a.trainees}</B>} note={<span className="text-[#15803d]">{tn.rich('plusThisMonth', { n: a.newThisMonth, num })}</span>} tone="pink" href="/dashboard/academy?tab=members" />
        <Kpi label={tn('entering')} value={<B>{a.entering}</B>} note={a.entering ? tn('notDoneJoining') : tn('allIn')} tone="pinkLine" />
      </div>
      <Sub>{tn('whereWeStand')}</Sub>
      <Card>
        <div className="flex items-center justify-between"><b className="text-[14.5px] font-extrabold">{tn('entering')}</b><span className="rounded-full bg-[#FCE9F2] px-2.5 py-[3px] text-[11.5px] font-extrabold text-[#8E1043]">{tn.rich('outOf', { n: a.entering, total: a.trainees, num })}</span></div>
        {a.traineeRows.map((t) => (
          <Link key={t.id} href={`/dashboard/academy/week?athlete=${t.id}`} className="mt-2.5 block rounded-2xl bg-[#F7F7FA] px-3 py-2.5 active:opacity-80">
            <div className="flex items-baseline gap-1.5"><b className="text-sm">{t.name}</b><span className="text-[11.5px] text-ink-400">{tn.rich('joined', { pack: packLabel(tn, t.pack), date: dm(t.joined), num })}</span></div>
            <div className="mt-2 flex gap-[5px]">
              {ENTRY_STEPS.map((s) => (
                <i key={s} title={tn(`step_${s}`)} className={cn('grid h-[22px] flex-1 place-items-center rounded-[7px] text-xs font-black not-italic text-white',
                  t.done[s] ? 'bg-[#15803d]' : t.next === s ? 'bg-white shadow-[inset_0_0_0_2px_#6D28D9]' : 'bg-white shadow-[inset_0_0_0_1.5px_#E1E3EA]')}>{t.done[s] ? '✓' : ''}</i>
              ))}
            </div>
            <div className="mt-[7px] flex justify-between text-[11px] text-ink-400">
              <span className={cn('font-extrabold', t.next ? 'text-[#6D28D9]' : 'text-[#15803d]')}>{t.next ? tn(`waiting_${t.next}`) : tn('activeTrainee')}</span>
              {t.next && <span>{tn.rich('withOwner', { owner: tn(STEP_OWNER[t.next]), days: t.waitingDays, num })}</span>}
            </div>
          </Link>
        ))}
        <div className="mx-3 mt-1.5 flex gap-[5px]">{ENTRY_STEPS.map((s) => <span key={s} className="flex-1 text-center text-[8.5px] leading-tight text-ink-400">{tn(`step_${s}`)}</span>)}</div>
        {a.entering > 0 && <Insight tone="y">{tn('entryInsight', { list: a.traineeRows.filter((t) => t.next).map((t) => `${t.name} — ${tn(`waitingShort_${t.next!}`)}`).join(' · ') })}</Insight>}
        <Link href="/dashboard/academy?tab=funnel" className="mt-3.5 flex items-center justify-between">
          <b className="text-[14.5px] font-extrabold">{tn('candidates')}</b>
          <span className="rounded-full bg-[#FCE9F2] px-2.5 py-[3px] text-[11.5px] font-extrabold text-[#8E1043]"><B>{a.openCandidates.length}</B></span>
        </Link>
        <p className="mt-1 text-xs text-ink-400">{a.openCandidates.length ? a.openCandidates.map((x) => x.name).join(' · ') : tn('noCandidates')}</p>
      </Card>
    </>
  );
}

// ── core runners ────────────────────────────────────────────────────────────────────

function LoadChip({ load }: { load: { ratio: number | null; state: string } }) {
  const tn = useTranslations('clubNumbers');
  if (load.ratio == null) return <span className="rounded-full bg-[#F2F3F6] px-2 py-[3px] text-[11px] font-extrabold">—</span>;
  const p = Math.round((load.ratio - 1) * 100);
  const [cls, word] = load.state === 'spike' ? ['bg-[#FDECEA] text-[#B42318]', tn('loadSpike')] : load.state === 'drop' ? ['bg-[#FFF4E5] text-[#B45309]', tn('loadDrop')] : ['bg-[#E8F6EE] text-[#15803d]', tn('loadNormal')];
  return <span className={cn('flex-none rounded-full px-2 py-[3px] text-[11px] font-extrabold', cls)}>{word} · <B>{p === 0 ? '0%' : pct(p)}</B></span>;
}

function Core({ d, onSaved }: { d: Data; onSaved: () => void }) {
  const tn = useTranslations('clubNumbers');
  const days = daysOf(d, tn);
  const rs = d.core.runners;
  const balanced = rs.filter((r) => r.load.state === 'normal').length;
  const teamRate = rs.length ? Math.round((rs.reduce((s, r) => s + r.teamHit, 0) / rs.reduce((s, r) => s + r.teamOf, 0)) * 100) : 0;
  const long40 = rs.filter((r) => r.long.km >= 40).length;
  const spikes = rs.filter((r) => r.load.state === 'spike');
  return (
    <>
      <div className="flex items-center justify-between px-[18px] pt-3"><h2 className="text-[22px] font-black">{tn('tab_core')}</h2>
        {d.access?.admin && <Link href="/dashboard/roles?filter=core" className="flex min-h-[36px] items-center gap-1 text-[13px] font-bold text-brand-600"><Pencil className="h-3.5 w-3.5" />{tn('edit')}</Link>}</div>
      <p className="mx-[18px] mt-1 text-[13.5px] leading-relaxed text-ink-500">{tn.rich('coreLead', { n: rs.length, num })} {d.core.suggested.length > 0 && tn.rich('coreSuggested', { n: d.core.suggested.length, num })}</p>
      <div className="mx-4 mt-3 flex gap-2">
        <Kpi label={tn('ranThisWeek')} value={<B>{`${rs.filter((r) => r.soFar > 0).length}/${rs.length}`}</B>} />
        <Kpi label={tn('loadNormal')} value={<B>{balanced}</B>} note={<>{tn.rich('outOfOnly', { total: rs.length, num })}</>} />
        <Kpi label={tn('teamDays')} value={<B>{teamRate}%</B>} note={tn('fourWeeks')} />
      </div>
      <div className="mx-4 mt-2.5">
        <Insight>{spikes.length ? tn('spikes', { names: spikes.map((r) => r.name).join(', ') }) : tn('noSpikes')}{long40 ? ` ${tn('long40', { n: long40 })}` : ''}</Insight>
      </div>
      <Card className="mt-2.5">
        <b className="text-sm font-extrabold">{tn('whatIsLoad')}</b>
        <p className="mb-1.5 mt-1 text-[12.5px] leading-relaxed text-ink-500">{tn('loadExplain')}</p>
        {([['bg-[#E8F6EE] text-[#15803d]', tn('loadNormal'), tn('loadNormalExplain')], ['bg-[#FDECEA] text-[#B42318]', tn('loadSpike'), tn('loadSpikeExplain')], ['bg-[#FFF4E5] text-[#B45309]', tn('loadDrop'), tn('loadDropExplain')]] as const).map(([cls, w, t]) => (
          <div key={w} className="flex items-start gap-2 py-[5px] text-[11.5px] leading-snug text-ink-500"><span className={cn('w-[76px] flex-none rounded-full py-[3px] text-center text-[11px] font-extrabold', cls)}>{w}</span><span>{t}</span></div>
        ))}
      </Card>
      <Sub>{tn('coreWeek')} · <span className="text-[#15803d]">{tn('greenTeam')}</span></Sub>
      {rs.map((r) => (
        <Link key={r.id} href={profile(r.id)} className="mx-4 mb-2 block rounded-[20px] bg-card px-3 pb-2.5 pt-3 active:opacity-80">
          <div className="flex items-center gap-[7px]"><b className="text-[14.5px] font-extrabold">{r.name}</b><span className="flex-1 text-[11.5px] text-ink-400">{r.academy ? tn('academy') : packLabel(tn, r.pack)}</span><LoadChip load={r.load} /></div>
          <div className="mt-2.5 flex gap-1">
            {r.days.map((v, i) => (
              <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
                <span className={cn('text-[9.5px] font-bold', (d.insights.teamOffsets ?? d.insights.teamDays).includes(i) ? 'text-[#15803d]' : 'text-ink-400')}>{days[i]}{(d.insights.teamOffsets ?? d.insights.teamDays).includes(i) ? ` · ${tn('team')}` : ''}</span>
                <i className={cn('grid h-6 w-full place-items-center rounded-[7px] text-[10.5px] font-extrabold not-italic text-white',
                  // A team day that was run is green, so the team sessions read at a glance.
                  v > 0 ? ((d.insights.teamOffsets ?? d.insights.teamDays).includes(i) ? 'bg-[#15803d]' : 'bg-brand-600') : i > d.dayIndex ? 'bg-[repeating-linear-gradient(45deg,#F2F3F6_0_4px,#fff_4px_8px)]' : 'bg-[#F2F3F6]',
                  (d.insights.teamOffsets ?? d.insights.teamDays).includes(i) && v === 0 && 'shadow-[inset_0_0_0_1.5px_#15803d66]')}>{v > 0 ? <B>{Math.round(v)}</B> : ''}</i>
              </div>
            ))}
          </div>
          <div className="mt-[7px] text-[11px] text-ink-500">{tn.rich('last7', { last7: r.last7, usual: r.weekly28, num, strong: (chunks) => <b className="text-ink-900">{chunks}</b> })}</div>
          <div className="mt-2 flex items-center gap-2"><div className="h-[7px] flex-1 overflow-hidden rounded-full bg-[#ECEDF1]"><i className="block h-full rounded-full bg-brand-600" style={{ width: `${Math.min(100, r.avg4 ? (r.soFar / r.avg4) * 100 : 0)}%` }} /></div>
            <span className="text-[11px] text-ink-500">{tn.rich('soFarOfUsual', { soFar: r.soFar, usual: Math.round(r.avg4), num })}</span></div>
          <div className="mt-1.5 flex items-center gap-2.5 text-[11px] text-ink-400">
            <span>{tn('longLabel')} <b className="text-ink-900"><B>{r.long.km}</B></b>{r.long.date && <> · <B>{dm(r.long.date)}</B></>}</span>
            <span>{tn('teamDaysLabel')} <b className="text-ink-900"><B>{`${r.teamHit}/${r.teamOf}`}</B></b></span>
            <Spark values={r.km12.slice(-8)} className="ms-auto !h-[22px] !w-[70px]" />
          </div>
        </Link>
      ))}
      {d.core.suggested.length > 0 && <Suggested d={d} canEdit={!!d.access?.admin} onSaved={onSaved} />}
      {d.access?.admin && <AddAnyone d={d} onSaved={onSaved} />}
    </>
  );
}

/**
 * Anyone in the club into the core, by name — not only who the rule offers (Ofer, 10-28: Yair
 * "doesn't show up as an option at all": the rule had left him out, and the screen offered
 * nothing else). The same confirm and save as the suggestions.
 */
function AddAnyone({ d, onSaved }: { d: Data; onSaved: () => void | Promise<void> }) {
  const tn = useTranslations('clubNumbers');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { ask, sheet } = useCoreConfirm();
  const hits = q.trim() ? d.core.all.filter((a) => !a.inCore && personMatches(a.name, q)).slice(0, 8) : [];
  const add = async (id: string, name: string) => {
    setErr(null);
    const res = await ask({ id, name }, true);
    if (!res) return;
    setBusy(id);
    if (res.ok) { setAdded((a) => [...a, id]); await onSaved(); }
    else setErr(res.status === 403 ? tn('noPermission') : tn('addFailed'));
    setBusy(null);
  };
  return (
    <>
      {sheet}
      <Sub>{tn('addAnyone')}</Sub>
      <div className="mx-4">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tn('searchByName')} aria-label={tn('searchAria')}
          className="min-h-[44px] w-full rounded-xl bg-card px-4 text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600" />
      </div>
      {err && <p className="mx-[18px] mt-2 rounded-xl bg-red-50 px-3 py-2 text-[12.5px] font-bold text-red-700">{err}</p>}
      {q.trim() && (
        <Card className="mt-2 px-3.5 py-1.5">
          {hits.length === 0 && <p className="py-2.5 text-[12.5px] text-ink-400">{tn('noMatch')}</p>}
          {hits.map((a) => (
            <div key={a.id} className="flex items-center gap-2.5 border-b border-[#F3F4F6] py-2.5 last:border-0">
              <Link href={profile(a.id)} className="flex min-w-0 flex-1 flex-col">
                <b className="text-[13.5px] font-bold">{a.name}</b>
                <span className="text-[11.5px] text-ink-400">{packLabel(tn, a.pack)}</span>
              </Link>
              {added.includes(a.id)
                ? <span className="flex-none rounded-full bg-[#15803d] px-3 py-[5px] text-[11.5px] font-extrabold text-white">{tn('added')}</span>
                : <button type="button" disabled={!!busy} onClick={() => add(a.id, a.name)} className="min-h-[36px] flex-none rounded-full bg-[#E8F6EE] px-3 text-[11.5px] font-extrabold text-[#15803d] disabled:opacity-50">{busy === a.id ? tn('adding') : tn('add')}</button>}
            </div>
          ))}
        </Card>
      )}
    </>
  );
}

function Suggested({ d, canEdit, onSaved }: { d: Data; canEdit: boolean; onSaved: () => void | Promise<void> }) {
  const tn = useTranslations('clubNumbers');
  const [busy, setBusy] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { ask, sheet } = useCoreConfirm();
  const add = async (id: string) => {
    setErr(null);
    // Asked first (CoreAddConfirm): who it is and the pushes; the sheet does the save.
    const res = await ask({ id, name: d.core.suggested.find((r) => r.id === id)?.name || '' }, true);
    if (!res) return;
    setBusy(id);
    if (res?.ok) { setAdded((a) => [...a, id]); await onSaved(); }
    else setErr(res?.status === 403 ? tn('noPermission') : tn('addFailed'));
    setBusy(null);
  };
  return (
    <>
      {sheet}
      <Sub>{tn('suggestedTitle')}</Sub>
      {err && <p className="mx-[18px] mb-2 rounded-xl bg-red-50 px-3 py-2 text-[12.5px] font-bold text-red-700">{err}</p>}
      <Card className="px-3.5 py-1.5">
        {d.core.suggested.map((r) => (
          <div key={r.id} className="flex items-center gap-2.5 border-b border-[#F3F4F6] py-2.5 last:border-0">
            <Link href={profile(r.id)} className="flex min-w-0 flex-1 flex-col">
              <b className="text-[13.5px] font-bold">{r.name}</b>
              <span className="text-[11.5px] text-ink-400">{tn.rich('suggestedLine', { pack: packLabel(tn, r.pack), runs: r.runs8, km: Math.round(r.avg4), num })}</span>
            </Link>
            {canEdit && (added.includes(r.id)
              ? <span className="flex-none rounded-full bg-[#15803d] px-3 py-[5px] text-[11.5px] font-extrabold text-white">{tn('added')}</span>
              : <button type="button" disabled={!!busy} onClick={() => add(r.id)} className="flex-none rounded-full bg-[#E8F6EE] px-3 py-[5px] text-[11.5px] font-extrabold text-[#15803d] disabled:opacity-50">{busy === r.id ? tn('adding') : tn('add')}</button>)}
          </div>
        ))}
      </Card>
    </>
  );
}

// ── growth ──────────────────────────────────────────────────────────────────────────

function Growth({ d }: { d: Data }) {
  const tn = useTranslations('clubNumbers');
  const g = d.growth; const w = d.weeks; const full = w.slice(0, -1);
  const act = g.activeByWeek; const acc = g.accounts;
  const km = g.weeklyKm; const first4 = km.slice(0, 4).reduce((s, v) => s + v, 0) / 4; const last4 = km.slice(-4).reduce((s, v) => s + v, 0) / 4;
  const peak = Math.max(...km);
  const startAc = g.perRunnerAcademy.findIndex((v) => v != null);
  const packs = packsShown(FOURTH_PACK in g.packsByWeek);
  return (
    <>
      <div className="px-[18px] pt-3"><h2 className="text-[22px] font-black">{tn('tab_growth')}</h2></div>
      <p className="mx-[18px] mt-1 text-[13.5px] leading-relaxed text-ink-500">{tn.rich('growthLead', { date: dm(d.launchDate), num })}</p>
      <Card className="mt-3">
        <span className="text-[12.5px] font-extrabold text-ink-400">{tn('runnersInApp')}</span>
        <div className="flex flex-wrap items-baseline gap-1.5"><b className="text-[44px] font-black leading-tight tracking-tight"><B>{act.at(-1)}</B></b><span className="font-bold text-ink-500">{tn('ranThisWeek')}</span>
          <em className="w-full text-[12.5px] font-bold not-italic text-[#15803d]">{tn.rich('atLaunch', { n: act[0], change: act[0] ? pct(Math.round(((act.at(-1)! / act[0]) - 1) * 100)) : '', num })}</em></div>
      </Card>
      <Card>
        <CardHead title={tn('accountsVsActive')} side={tn('everyWeek')} />
        <WeekLines weeks={w} series={[{ label: tn('accounts'), color: BLUE, values: acc }, { label: tn('ran'), color: GREEN, values: act }]} height={160} />
        <Legend items={[{ label: tn('accounts'), color: BLUE }, { label: tn('ranThatWeek'), color: GREEN }]} />
        <Insight>{tn.rich('accountsRan', { n: act.at(-1) ?? 0, total: acc.at(-1) ?? 0, num })}</Insight>
      </Card>
      <Sub>{tn('weeklyKm')}</Sub>
      <Card href="/dashboard/team-volume">
        <CardHead title={tn('kmPerWeekClub')} side={<><B>{n(km[0] ?? 0)}</B> ← <B>{n(km.at(-1) ?? 0)}</B></>} />
        <WeekLines weeks={full} series={[{ label: 'km', color: BLUE, values: km }]} area />
        <Tri items={[[<Up key="a" v={first4 ? Math.round((last4 / first4 - 1) * 100) : 0} />, tn('last4VsFirst4')], [<B key="b">{n(last4)}</B>, tn('weeklyAvgNow')], [<B key="c">{n(peak)}</B>, tn('peakOn', { date: dm(full[km.indexOf(peak)]) })]]} />
      </Card>
      <Sub>{tn('packSizes')}</Sub>
      <Card>
        <WeekLines weeks={w} series={packs.map((p) => ({ label: packLabel(tn, p), color: PACK_LINE[p], values: g.packsByWeek[p] }))} endLabels={false} />
        <Legend items={packs.map((p) => ({ label: packLabel(tn, p), color: PACK_LINE[p] }))} />
        {packs.map((p) => {
          const s = g.packsByWeek[p];
          return (
            <Link key={p} href={packHref(p, '/dashboard/people')} className="flex items-center gap-2 border-b border-[#F5F6F8] py-2 text-[13px] last:border-0">
              <i className="h-[9px] w-[9px] rounded-[3px]" style={{ background: PACK_LINE[p] }} /><b className="flex-1">{packLabel(tn, p)}</b>
              <span className="text-xs text-ink-400"><B>{s[0]}</B> ← <B>{s.at(-1)}</B></span><span className="w-11 text-end font-extrabold text-[#15803d]"><B>+{(s.at(-1) ?? 0) - (s[0] ?? 0)}</B></span>
            </Link>
          );
        })}
      </Card>
      <Sub>{tn('academy')}</Sub>
      <Card><WeekLines weeks={w} series={[{ label: 'trainees', color: PINK, values: g.traineesByWeek }]} height={110} area /></Card>
      <Sub>{tn('kmPerRunnerSub')}</Sub>
      <Card>
        <CardHead title={tn('kmPerRunnerTitle')} side={tn('clubVsAcademy')} />
        {startAc >= 0 ? (
          <>
            <WeekLines weeks={full.slice(startAc)} series={[{ label: tn('club'), color: BLUE, values: g.perRunnerClub.slice(startAc) }, { label: tn('academy'), color: PINK, values: g.perRunnerAcademy.slice(startAc) }]} />
            <Legend items={[{ label: tn('clubRegular'), color: BLUE }, { label: tn('academy'), color: PINK }]} />
          </>
        ) : <WeekLines weeks={full} series={[{ label: tn('club'), color: BLUE, values: g.perRunnerClub }]} />}
      </Card>
    </>
  );
}

// ── packs ───────────────────────────────────────────────────────────────────────────

function Packs({ d }: { d: Data }) {
  const tn = useTranslations('clubNumbers');
  const p = d.packs; const packs = packsShown(FOURTH_PACK in p.sizeNow); const order = [...packs, ACADEMY_PACK]; const paced = packs.filter((k) => k !== NO_PACK);
  const max = Math.max(1, ...p.months.map((m, i) => order.reduce((s, k) => s + (p.packMonthKm[k]?.[i] ?? 0), 0)));
  const totalKm = p.share.reduce((s, r) => s + r.km, 0); const totalR = p.share.reduce((s, r) => s + r.runners, 0);
  const top = [...p.share].sort((a, b) => b.km - a.km)[0];
  return (
    <>
      <div className="px-[18px] pt-3"><h2 className="text-[22px] font-black">{tn('tab_packs')}</h2></div>
      <Sub>{tn('kmMonthByPack')}</Sub>
      <Card>
        <div className="flex h-[130px] items-end gap-1.5" dir="ltr">
          {p.months.map((m, i) => (
            <div key={m} className="flex h-full flex-1 flex-col items-center gap-[3px]">
              <div className="flex w-full flex-1 flex-col justify-end gap-px">
                {[...order].reverse().map((k) => <i key={k} className="block w-full rounded-[2px]" style={{ height: `${((p.packMonthKm[k]?.[i] ?? 0) / max) * 100}%`, background: PACK_COLOR[k] }} />)}
              </div>
              <em className="text-[9.5px] not-italic text-ink-400">{mon(tn, m)}</em>
            </div>
          ))}
        </div>
        <Legend items={order.map((k) => ({ label: packLabel(tn, k), color: PACK_COLOR[k] }))} />
      </Card>
      <Sub>{tn('whoPulls')}</Sub>
      <Card>
        <div className="grid grid-cols-[78px_62px_1fr] pb-1 text-[10.5px] font-extrabold text-ink-400"><span /><span>{tn('runners')}</span><span>{tn('kmUnit')}</span></div>
        {p.share.map((r) => (
          <Link key={r.pack} href={packHref(r.pack, '/dashboard/academy')} className="grid grid-cols-[78px_62px_1fr] items-center border-b border-[#F5F6F8] py-2 last:border-0">
            <span className="flex items-center gap-[5px] text-xs font-bold"><i className="h-2 w-2 rounded-[3px]" style={{ background: PACK_COLOR[r.pack] }} />{packLabel(tn, r.pack)}</span>
            <span className="flex flex-col leading-tight"><b className="text-[14px] font-black text-ink-900"><B>{r.runners}</B></b><span className="text-[10.5px] text-ink-400">{tn.rich('ofRunners', { pct: Math.round((r.runners / totalR) * 100), num })}</span></span>
            <span className="flex items-center gap-2">
              <i className="block h-3 rounded" style={{ width: `${Math.max(4, (r.km / totalKm) * 100)}%`, maxWidth: '55%', background: PACK_COLOR[r.pack] }} />
              <span className="flex flex-col leading-tight"><b className="text-[14px] font-black"><B>{n(r.km)}</B></b><span className="text-[10.5px] text-ink-400">{tn.rich('ofKm', { pct: Math.round((r.km / totalKm) * 100), num })}</span></span>
            </span>
          </Link>
        ))}
        <div className="grid grid-cols-[78px_62px_1fr] pt-2 text-xs font-extrabold text-ink-500"><span>{tn('total')}</span><span><B>{totalR}</B></span><span>{tn.rich('kmNum', { km: n(totalKm), num })}</span></div>
        {top && <Insight>{tn.rich('topShare', { pack: packLabel(tn, top.pack), runners: Math.round((top.runners / totalR) * 100), km: Math.round((top.km / totalKm) * 100), num })}</Insight>}
      </Card>
      <Sub>{tn('medianPace')}</Sub>
      <Card>
        <PaceChart months={p.months} mon={(m) => mon(tn, m)} series={paced.map((k) => ({ label: packLabel(tn, k), color: PACK_LINE[k], values: p.pace[k] }))} />
        <Legend items={paced.map((k) => ({ label: packLabel(tn, k), color: PACK_LINE[k] }))} />
        <Insight tone="y">{tn('paceNote')}</Insight>
      </Card>
      <Sub>{tn('membersPerPack')}</Sub>
      <Card>
        {packs.map((k) => (
          <div key={k} className="flex items-center gap-2 border-b border-[#F5F6F8] py-2 text-[13px] last:border-0">
            <i className="h-[9px] w-[9px] rounded-[3px]" style={{ background: PACK_COLOR[k] }} /><b className="flex-1">{packLabel(tn, k)}</b>
            <span className="font-extrabold"><B>{p.sizeAtLaunch[k]}</B> ← <B>{p.sizeNow[k]}</B></span>
          </div>
        ))}
      </Card>
    </>
  );
}

function PaceChart({ months, mon, series }: { months: number[]; mon: (m: number) => string; series: Array<{ label: string; color: string; values: Array<number | null> }> }) {
  const W = 300, H = 130; const vals = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  if (!vals.length) return null;
  const lo = Math.min(...vals) - 0.05, hi = Math.max(...vals) + 0.05;
  const x = (i: number) => (i * W) / Math.max(1, months.length - 1); const y = (v: number) => 8 + ((v - lo) / (hi - lo)) * (H - 30);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block w-full overflow-visible" style={{ height: H, direction: 'ltr' }}>
      {[lo, (lo + hi) / 2, hi].map((v) => <g key={v}><line x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="#EEF0F4" /><text x={W} y={y(v) - 2} textAnchor="end" className="fill-ink-400 text-[10px]">{mmss(v)}</text></g>)}
      {series.map((s) => <polyline key={s.label} fill="none" stroke={s.color} strokeWidth={2.4} strokeLinejoin="round" points={s.values.map((v, i) => (v == null ? null : `${x(i)},${y(v)}`)).filter(Boolean).join(' ')} />)}
      {months.map((m, i) => (i === 0 || i === months.length - 1 || i % 3 === 0) && <text key={m} x={x(i)} y={H - 4} textAnchor={i === 0 ? 'start' : i === months.length - 1 ? 'end' : 'middle'} className="fill-ink-400 text-[10px]">{mon(m)}</text>)}
    </svg>
  );
}

// ── academy ─────────────────────────────────────────────────────────────────────────

function Academy({ d }: { d: Data }) {
  const tn = useTranslations('clubNumbers');
  const a = d.academy; const tw = a.traineesByWeek; const ws = d.weeks;
  const maxF = Math.max(1, ...a.funnel.map((f) => f.count));
  return (
    <>
      <div className="px-[18px] pt-3"><h2 className="text-[22px] font-black text-[#8E1043]">{tn('academy')}</h2></div>
      <Card className="mt-3">
        <span className="text-[12.5px] font-extrabold text-ink-400">{tn('traineesInAcademy')}</span>
        <div className="flex flex-wrap items-baseline gap-1.5"><b className="text-[44px] font-black leading-tight"><B>{a.trainees.length}</B></b><span className="font-bold text-ink-500">{tn.rich('traineesCoaches', { coaches: a.coaches, num })}</span></div>
        <p className="text-[12.5px] text-ink-400">{a.trainees.map((t) => `${t.name} — ${dm(t.joined)}`).join(' · ')}</p>
        {/* The joins in order, and the next one still to come (mockup). */}
        <div className="mt-3.5 flex items-center">
          {[...a.trainees].sort((p, q) => p.joined.localeCompare(q.joined)).map((t, i) => (
            <div key={t.id} className="contents">
              {i > 0 && <div className="mx-1 mb-3.5 h-0.5 flex-1 bg-[#C2185B]" />}
              <div className="flex flex-col items-center gap-[3px]"><i className="block h-3.5 w-3.5 rounded-full bg-[#C2185B]" /><span className="text-[10.5px] text-ink-400"><B>{dm(t.joined)}</B></span></div>
            </div>
          ))}
          <div className="mx-1 mb-3.5 h-0.5 flex-1 bg-[repeating-linear-gradient(90deg,#C9CCD6_0_4px,transparent_4px_8px)]" />
          <div className="flex flex-col items-center gap-[3px]"><i className="block h-3.5 w-3.5 rounded-full bg-[#E6E7EC]" /><span className="text-[10.5px] text-ink-400">{tn('next')}</span></div>
        </div>
      </Card>
      <Sub>{tn('traineesWeekVsWeek')}</Sub>
      <Card>
        <CountColumns weeks={ws} values={tw} color={PINK} track="#F7EEF3" />
        <Tri items={[[<B key="a">{tw.at(-1)}</B>, tn('thisWeek')], [<B key="b">{(tw.at(-1) ?? 0) - (tw.at(-2) ?? 0)}</B>, tn('vsLastWeek')], [<B key="c">+{(tw.at(-1) ?? 0) - (tw.at(-5) ?? 0)}</B>, tn('in4Weeks')]]} />
      </Card>
      <Sub>{tn('funnelSub')}</Sub>
      <Card href="/dashboard/academy?tab=funnel">
        <div className="flex items-stretch gap-1.5">
          {a.funnel.map((f, i) => (
            <div key={f.stage} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <b className="text-lg font-black text-[#8E1043]"><B>{f.count}</B></b>
              <div className="flex h-[84px] w-full items-end overflow-hidden rounded-[10px] bg-[#F7EEF3]"><i className="block w-full rounded-t-[10px] bg-[#C2185B]" style={{ height: `${Math.max((f.count / maxF) * 100, 4)}%` }} /></div>
              <span className="min-h-[24px] text-center text-[10px] font-bold leading-tight text-ink-500">{FUNNEL_STAGES.includes(f.stage) ? tn(`funnel_${f.stage}`) : null}</span>
              <em className="h-3 text-[9.5px] not-italic text-ink-400">{i && a.funnel[i - 1].count ? <B>{Math.round((f.count / a.funnel[i - 1].count) * 100)}%</B> : ''}</em>
            </div>
          ))}
        </div>
      </Card>
      <Sub>{tn('academyPacks')}</Sub>
      <Card>
        <div className="flex gap-1.5">
          {a.bands.map((b) => (
            <div key={b.band} className={cn('flex flex-1 flex-col items-center rounded-xl py-2', b.trainees ? 'bg-[#FCE9F2]' : 'bg-[#F4F5F8]')}>
              <b className="text-[11px] text-ink-400">{b.band}</b><span className={cn('text-lg font-black', b.trainees ? 'text-[#C2185B]' : 'text-[#C9CCD6]')}><B>{b.trainees}</B></span>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-400">{tn.rich('emptyBands', { n: a.bands.filter((b) => !b.trainees).length, num })}</p>
      </Card>
      <Sub>{tn('traineeVolume')}</Sub>
      <Card><Columns values={a.monthKm} labels={d.packs.months.map((m) => mon(tn, m))} hi={a.monthKm.map((_, i) => i).slice(-2)} color={PINK} soft="#F3D3E2" showValues={[a.monthKm.indexOf(Math.max(...a.monthKm))]} /></Card>
    </>
  );
}

// ── insights ────────────────────────────────────────────────────────────────────────

function Insights({ d }: { d: Data }) {
  const tn = useTranslations('clubNumbers');
  const s = d.insights;
  const hv = s.hours.slice(3, 22); const peakH = s.hours.indexOf(Math.max(...s.hours));
  const morning = s.runs ? Math.round((s.hours.slice(4, 8).reduce((a, b) => a + b, 0) / s.runs) * 100) : 0;
  const busier = teamDaysBusier(s.dow, s.teamDays);
  const bucket = s.dist.indexOf(Math.max(...s.dist)); const dl = ['0–5', '5–10', '10–15', '15–20', '20–25', '25–30', '30–35', '35+'];
  const longTotal = s.longRuns.reduce((a, b) => a + b, 0); const longPeak = s.longRuns.indexOf(Math.max(...s.longRuns));
  const tPeak = Math.max(...s.treadmill);
  const ages = s.ages; const ab = [ages.filter((a) => a < 30).length, ages.filter((a) => a >= 30 && a < 35).length, ages.filter((a) => a >= 35 && a < 40).length, ages.filter((a) => a >= 40).length];
  return (
    <>
      <div className="px-[18px] pt-3"><h2 className="text-[22px] font-black">{tn('tab_insights')}</h2></div>
      <p className="mx-[18px] mt-1 text-[13.5px] text-ink-500">{tn('insightsLead')}</p>
      <Sub>{tn('whenRun')}</Sub>
      <Card>
        <Columns values={hv} labels={hv.map((_, i) => ([4, 6, 8, 12, 18, 21].includes(i + 3) ? String(i + 3) : ''))} hi={[peakH - 3]} />
        <Insight>{tn.rich('morningShare', { pct: morning, hour: peakH, num })}</Insight>
      </Card>
      <Card>
        <Columns values={s.dow} labels={SUN_ORDER.map((i) => tn(`day_${i}`))} hi={s.teamDays} showValues={s.teamDays} height={96} />
        {busier != null && <Insight>{tn.rich('teamDaysBusier', { pct: pct(busier), num })}</Insight>}
      </Card>
      <Sub>{tn('howRun')}</Sub>
      <Card>
        <Columns values={s.dist} labels={dl} hi={[bucket]} showValues={[bucket]} height={100} />
        <Insight>{tn.rich('commonRun', { range: dl[bucket], long: n(longTotal), month: mon(tn, s.months[longPeak]), peak: s.longRuns[longPeak], num })}</Insight>
      </Card>
      <Card className="flex gap-2.5">
        <div className="flex-1 rounded-[14px] bg-[#F4F5F8] p-2.5"><b className="block text-xl font-black"><B>{tPeak}%</B></b><span className="text-[11px] leading-snug text-ink-500">{tn.rich('treadmillHot', { jan: s.treadmill[0], num })}</span></div>
        <div className="flex-1 rounded-[14px] bg-[#F4F5F8] p-2.5"><b className="block text-xl font-black"><B>{s.longRuns[longPeak]}</B></b><span className="text-[11px] leading-snug text-ink-500">{tn('longInMonth', { month: mon(tn, s.months[longPeak]) })}</span></div>
      </Card>
      <Sub>{tn('whoRuns')}</Sub>
      <Card>
        {s.ageGroups ? <AgeGroups groups={s.ageGroups} women={s.gender} /> : <>
        <Columns values={ab} labels={['20–29', '30–34', '35–39', '40+']} hi={[ab.indexOf(Math.max(...ab))]} showValues={[0, 1, 2, 3]} height={90} format={(v) => String(v)} />
        {ages.length > 0 && <Insight tone="y">{tn.rich('ageLine', { median: ages[ages.length >> 1], min: ages[0], max: ages.at(-1) ?? 0, num })} {tn.rich('womenLine', { n: s.gender.female, known: s.gender.known, num })}</Insight>}
        </>}
      </Card>
    </>
  );
}

/** `club_numbers_age_groups`: the four groups, or one line that says why they are not shown. */
function AgeGroups({ groups, women }: { groups: AgeCount[]; women: { female: number; known: number } }) {
  const tn = useTranslations('clubNumbers');
  const counts = groups.flatMap((g) => g.count ?? []);
  const label = (g: AgeCount['group']) => (g === 'under30' ? tn('ageUpTo29') : g === '40plus' ? '40+' : g.replace('-', '–'));
  return (
    <>
      {counts.length === groups.length
        ? <Columns values={counts} labels={groups.map((g) => label(g.group))} hi={[counts.indexOf(Math.max(...counts))]} showValues={[0, 1, 2, 3]} height={90} format={(v) => String(v)} />
        : <p className="text-[12px] leading-snug text-ink-500">{tn('ageAllHidden', { min: MIN_IN_GROUP })}</p>}
      {women.known > 0 && <Insight tone="y">{tn.rich('womenLine', { n: women.female, known: women.known, num })}</Insight>}
    </>
  );
}

// ── stability ───────────────────────────────────────────────────────────────────────

function Stability({ d }: { d: Data }) {
  const tn = useTranslations('clubNumbers');
  const s = d.stability;
  const ranked = [...s.runners].sort((a, b) => b.counts12.filter((c) => c >= 3).length - a.counts12.filter((c) => c >= 3).length || b.runs8 - a.runs8);
  const row = (r: (typeof ranked)[number]) => (
    <Link key={r.id} href={profile(r.id)} className="flex items-center gap-2 border-b border-[#F5F6F8] py-[7px]">
      <span className="w-[108px] flex-none truncate text-[12.5px] font-bold">{r.name}</span>
      <div className="flex flex-1 gap-[3px]" dir="ltr">{r.counts12.map((c, i) => <i key={i} className={cn('block h-3 flex-1 rounded', c >= 3 ? 'bg-[#15803d]' : c > 0 ? 'bg-[#9FD9B4]' : 'bg-[#ECEDF1]')} />)}</div>
      <b className="w-6 text-end text-[13px] font-black"><B>{r.runs8}</B></b>
    </Link>
  );
  const steady = [...s.runners].filter((r) => r.cv != null).sort((a, b) => (a.cv ?? 9) - (b.cv ?? 9)).slice(0, 3);
  return (
    <>
      <div className="px-[18px] pt-3"><h2 className="text-[22px] font-black">{tn('tab_stability')}</h2></div>
      <Card className="mt-3">
        {/* No whole week of the year is over in its first days: nobody "ran every week" yet, and 0 of everybody would read as a fall. */}
        {s.weeksSinceJan > 0 && <>
          <span className="text-[12.5px] font-extrabold text-ink-400">{tn('everyWeekSinceJan')}</span>
          <div className="flex flex-wrap items-baseline gap-1.5"><b className="text-[44px] font-black leading-tight"><B>{s.everyWeekSinceJan}</B></b><span className="font-bold text-ink-500">{tn.rich('outOfOnly', { total: s.members, num })}</span><em className="w-full text-[12.5px] not-italic text-ink-400">{tn.rich('weeksStraight', { n: s.weeksSinceJan, num })}</em></div>
        </>}
        <Tri items={[[<B key="a">{s.threePlusAll8}</B>, tn('threePlus8')], [<B key="b">{s.runsPerWeek}</B>, tn('runsPerRunner')], [<B key="c">{s.ran7of8}</B>, tn('ran7of8')]]} />
      </Card>
      <Sub>{tn('consistentSub')}</Sub>
      <Card>
        <div className="flex justify-between border-b border-[#F0F1F4] pb-1.5 text-[10.5px] font-bold text-ink-400"><span>{tn('gridHint')}</span><span>{tn('runsIn8')}</span></div>
        {ranked.slice(0, 6).map(row)}
        {ranked.length > 9 && <div className="py-2 text-center text-[11.5px] text-ink-400">{tn.rich('moreRunners', { n: ranked.length - 9, num })}</div>}
        {ranked.length > 6 && <><div className="pt-1 text-[10.5px] font-bold text-ink-400">{tn('lessSteady')}</div>{ranked.slice(-3).map(row)}</>}
        <div className="mt-2 flex gap-3 text-[10.5px] text-ink-400">{([['bg-[#15803d]', tn('threePlusRuns')], ['bg-[#9FD9B4]', '1–2'], ['bg-[#ECEDF1]', tn('didntRun')]] as const).map(([c, l]) => <span key={l} className="flex items-center gap-1"><i className={cn('block h-3 w-3 rounded', c)} />{l}</span>)}</div>
      </Card>
      <Sub>{tn('steadiestVolume')}</Sub>
      <Card>
        {steady.map((r, i) => (
          <Link key={r.id} href={profile(r.id)} className="flex items-center gap-2.5 border-b border-[#F5F6F8] py-[7px] last:border-0">
            <span className="grid h-[26px] w-[26px] place-items-center rounded-full bg-[#FFF4E5] text-[13px] font-black text-[#B45309]">{i + 1}</span>
            <span className="flex min-w-0 flex-1 flex-col"><b className="text-sm font-bold">{r.name}</b><span className="text-[11.5px] text-ink-400">{tn.rich('steadyLine', { pack: packLabel(tn, r.pack), km: Math.round(r.avg12), num })}</span></span>
          </Link>
        ))}
      </Card>
    </>
  );
}

// ── attention ───────────────────────────────────────────────────────────────────────

function Attention({ d }: { d: Data }) {
  const tn = useTranslations('clubNumbers');
  const a = d.attention;
  return (
    <>
      <div className="px-[18px] pt-3"><h2 className="text-[22px] font-black">{tn('attentionTitle')}</h2></div>
      <p className="mx-[18px] mt-1 text-[13.5px] leading-relaxed text-ink-500">{tn('attentionLead')}</p>
      <Sub>{tn('volumeDropSub')}</Sub>
      <Card>
        {a.dropping.length ? a.dropping.map((r) => (
          <Link key={r.id} href={profile(r.id)} className="flex items-center gap-2.5 border-b border-[#F5F6F8] py-2.5 last:border-0">
            <span className="flex min-w-0 flex-1 flex-col"><b className="text-sm font-bold">{r.name}</b><span className="text-[11.5px] text-ink-400">{tn.rich('dropLine', { pack: packLabel(tn, r.pack), from: r.from, to: r.to, num })}</span></span>
            <span className="rounded-full bg-[#FDECEA] px-2.5 py-1 text-[11.5px] font-extrabold text-[#B42318]"><B>{pct(r.change ?? 0)}</B></span>
          </Link>
        )) : <p className="py-2 text-[13px] text-ink-400">{tn('noDrops')}</p>}
      </Card>
      <Sub>{tn('notOpeningSub')}</Sub>
      <Card>
        {a.notOpening.length ? a.notOpening.map((r) => (
          <Link key={r.id} href={profile(r.id)} className="flex items-center gap-2.5 border-b border-[#F5F6F8] py-2.5 last:border-0">
            <span className="flex min-w-0 flex-1 flex-col"><b className="text-sm font-bold">{r.name}</b><span className="text-[11.5px] text-ink-400">{tn.rich('notSince', { pack: packLabel(tn, r.pack), date: dm(r.lastSeen), num })}</span></span>
            <Eye className="h-4 w-4 text-[#B45309]" />
          </Link>
        )) : <p className="py-2 text-[13px] text-ink-400">{tn('allOpened')}</p>}
      </Card>
      <Sub>{tn('notStartedSub')}</Sub>
      <Card>
        {a.notStarted.map((r) => (
          <Link key={r.id} href="/dashboard/people" className="flex items-center gap-2.5 border-b border-[#F5F6F8] py-2.5 last:border-0">
            <span className="flex-1"><b className="text-sm font-bold">{r.name}</b><span className="block text-[11.5px] text-ink-400">{tn('noRunSynced')}</span></span>
            <span className="rounded-full bg-[#F2F3F6] px-2.5 py-1 text-[11.5px] font-extrabold">{tn('connectWatch')}</span>
          </Link>
        ))}
        <Link href="/dashboard/registrations" className="flex items-center gap-2.5 py-2.5">
          <span className="flex-1"><b className="text-sm font-bold">{tn.rich('invitedCount', { n: a.invited, num })}</b><span className="block text-[11.5px] text-ink-400">{tn('invitedNotJoined')}</span></span>
          <span className="rounded-full bg-[#F2F3F6] px-2.5 py-1 text-[11.5px] font-extrabold">{tn('resend')}</span>
        </Link>
      </Card>
    </>
  );
}

