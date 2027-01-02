'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Search, GraduationCap, Bug, Sparkles, Trophy, Bell, ShieldCheck, Gauge, Image as ImageIcon, Footprints, Gift, Users, LifeBuoy } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useApi } from '@/lib/api';
import { InsetRow, InsetSection } from '@/components/ui';
import { StoreRow } from '@/components/podium/StoreAdminSection';
import { MANAGE_GROUPS, shownItems } from '@/lib/admin/manage-groups';
import { useFeatures } from '@/lib/features/use-feature';
import { findPlaces } from '@/lib/search/places';
import { placeText } from '@/lib/search/places-en';
import { WeekSetupGlance } from '@/components/week-setup/WeekSetupGlance';
import { FilesRow } from '@/components/file-library/FilesRow';
import { HealthDeclarationStaffRow } from '@/components/health-declaration/StaffRow';
import { SponsorsRow } from '@/components/sponsors/SponsorsRow';
import { SignupResults } from '@/components/admin/SignupResults';
import { ResultApprovalsRow } from '@/components/result-approvals/ResultApprovalsRow';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול — the admin's version (2026-10-20, mockups/admin-ia.html): seven rows
// instead of twenty, each opening one place that holds everything of its kind
// (NN/g: flat with visual grouping, at most two levels; Apple Settings: search on
// top). The search finds any tool or setting by name, or a runner by name. With
// no "עוד" in the admin's bar, the member pages the admin also uses sit at the
// bottom. Coaches keep the classic Management page (coach-tools).
// ═════════════════════════════════════════════════════════════════════════════

interface NeedsYou { join: number; joinOldestDays: number; reports: number }

/**
 * Every place reachable from here, for the search. Copy lives in messages/{he,en}.json under
 * `adminManage`: a place's name is `place_<key>`, its synonyms (when `also`) `place_<key>_also`.
 */
const PLACES = [
  { key: 'academy', href: '/dashboard/academy', also: true },
  { key: 'reports', href: '/dashboard/review/all', also: true },
  { key: 'versions', href: '/dashboard/whats-new', also: true },
  { key: 'controlRoom', href: '/dashboard/control-room' },
  { key: 'store', href: '/dashboard/manage/store', also: true },
  { key: 'podiumOrder', href: '/dashboard/store/podium/admin', also: true },
  { key: 'coachSpace', href: '/dashboard/coach/today', also: true },
  { key: 'signupTests', href: '/dashboard/tests', also: true },
  { key: 'numbers', href: '/dashboard/numbers', also: true },
  { key: 'planPublish', href: '/dashboard/plan/new', also: true },
  { key: 'weekOpen', href: '/dashboard/week' },
  { key: 'tomorrow', href: '/dashboard/day-session', also: true },
  { key: 'feedback', href: '/dashboard/workout-feedback' },
  { key: 'attendance', href: '/dashboard/practice-attendance' },
  { key: 'teamVolume', href: '/dashboard/team-volume' },
  { key: 'history', href: '/dashboard/history', also: true },
  { key: 'joinApprove', href: '/dashboard/onboarding-funnel?stage=approved', also: true },
  { key: 'groups', href: '/dashboard/groups', also: true },
] as const;

export function AdminManage() {
  const t = useTranslations('adminManage');
  const locale = useLocale();
  const { data: needs } = useApi<NeedsYou>('/api/admin/needs-you');
  const { data: coachSpace } = useApi<{ on: boolean }>('/api/coach-space/switch');
  const [q, setQ] = useState('');
  const features = useFeatures();
  const hits = useMemo(() => {
    const s = q.trim();
    if (!s) return [];
    // This screen's own rows, then every screen and setting the shared index knows
    // (lib/search/places — the main search reads the same list); the admin opens them all.
    // The order the search has always listed them in: this screen's own places, the shared
    // groups' items (lib/admin/manage-groups, named by placeText), then the rest of this screen's.
    const place = (p: (typeof PLACES)[number]) => ({ label: t(`place_${p.key}`), href: p.href, also: 'also' in p ? t(`place_${p.key}_also`) : undefined });
    const index: Array<{ label: string; href: string; also?: string }> = [
      ...PLACES.slice(0, 9).map(place),
      ...MANAGE_GROUPS.flatMap((g) => shownItems(g, features).map((i) => ({ label: placeText(locale, i.label), href: i.href, also: `${i.label} ${g.title} ${placeText(locale, g.title)} ${i.also ?? ''}` }))),
      ...PLACES.slice(9).map(place),
    ];
    const own = index.filter((x) => `${x.label} ${x.also ?? ''}`.includes(s));
    const seen = new Set(own.map((x) => x.href));
    return [...own, ...findPlaces({ isSuper: true, features }, s, 12, locale).filter((p) => !seen.has(p.href))].slice(0, 10);
  }, [q, t, features, locale]);

  return (
    <div className="pb-8" dir="rtl">
      <h1 className="px-1 text-[32px] font-black tracking-tight text-ink-700">{t('title')}</h1>
      <label className="relative my-3 block">
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} aria-label={t('searchLabel')}
          className="min-h-[44px] w-full rounded-xl bg-card ps-9 pe-4 text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600" />
      </label>

      {q.trim() ? (
        <>
        {/* Whoever signed up comes first: at an event the staff look for a person, not for a tool (Ofer, 1.1.2027). */}
        <SignupResults query={q} />
        <InsetSection>
          {hits.map((h) => <InsetRow key={h.href} label={placeText(locale, h.label)} href={h.href} />)}
          {/* A name that is no tool is probably a runner. */}
          <InsetRow icon={Users} iconBg="bg-ink-400" label={t('searchPeople', { q: q.trim() })} href={`/dashboard/people?q=${encodeURIComponent(q.trim())}`} />
        </InsetSection>
        </>
      ) : (
        <>
          {/* The Saturday's setup, how far it is and who did what (components/week-setup, 10-24). */}
          <WeekSetupGlance />
          <InsetSection>
            {/* The coach space (lib/coach-space): visible here so the admin can open it while it is
                still off for the coaches — an address to type is not a place (Ofer 10-23). */}
            <InsetRow icon={Footprints} iconBg="bg-brand-600" label={t('place_coachSpace')} sublabel={coachSpace ? (coachSpace.on ? t('coachSpace_on') : t('coachSpace_off')) : t('coachSpace_sub')} href="/dashboard/coach/today" />
            <InsetRow icon={GraduationCap} iconBg="bg-[#af52de]" label={t('place_academy')} sublabel={t('academy_sub')} href="/dashboard/academy" />
            <InsetRow icon={Bug} iconBg="bg-accent-red" label={t('place_reports')} sublabel={needs?.reports ? t('reports_new', { count: needs.reports }) : t('reports_sub')} href="/dashboard/review/all"
              trailing={needs?.reports ? <span className="rounded-full bg-[#ff9500] px-2 text-[13px] font-bold leading-[20px] text-white tabular-nums">{needs.reports}</span> : null} />
            <InsetRow icon={Sparkles} iconBg="bg-[#ff9500]" label={t('place_versions')} sublabel={t('versions_sub')} href="/dashboard/whats-new" />
          </InsetSection>
          {/* חנות: one row here; the stores and their status inside (ניהול → חנות → פודיום, Ofer 10-26). */}
          <InsetSection>
            <StoreRow />
          </InsetSection>
          <InsetSection>
            {MANAGE_GROUPS.map((g) => (
              <InsetRow key={g.key} icon={g.key === 'staff' ? Users : g.key === 'club' ? Trophy : g.key === 'notify' ? Bell : ShieldCheck}
                iconBg={g.key === 'staff' ? 'bg-brand-600' : g.key === 'club' ? 'bg-[#ff9500]' : g.key === 'notify' ? 'bg-accent-red' : 'bg-ink-400'}
                label={placeText(locale, g.title)} sublabel={shownItems(g, features).map((i) => placeText(locale, i.label)).join(', ')} href={`/dashboard/manage/${g.key}`} />
            ))}
            <InsetRow icon={Gauge} iconBg="bg-ink-400" label={t('place_controlRoom')} sublabel={t('controlRoom_sub')} href="/dashboard/control-room" />
            <ResultApprovalsRow />
            <FilesRow />
            <SponsorsRow />
            <HealthDeclarationStaffRow />
            <InsetRow icon={ShieldCheck} iconBg="bg-[#16A34A]" label={t('place_signupTests')} sublabel={t('signupTests_sub')} href="/dashboard/tests" />
          </InsetSection>
          {/* No "עוד" in the admin's bar: the member pages the admin uses too. */}
          <p className="px-4 pb-1.5 text-[13px] font-semibold text-ink-400">{t('alsoInApp')}</p>
          <div className="grid grid-cols-3 gap-2">
            {[
              { href: '/dashboard/photos', icon: ImageIcon, bg: 'bg-[#ff2d55]', label: t('app_photos') },
              { href: '/dashboard/run-together', icon: Footprints, bg: 'bg-accent-900', label: t('app_runTogether') },
              { href: '/dashboard/records', icon: Trophy, bg: 'bg-[#ff9500]', label: t('app_records') },
              { href: '/dashboard/benefits', icon: Gift, bg: 'bg-[#af52de]', label: t('app_benefits') },
              { href: '/dashboard/search', icon: Search, bg: 'bg-ink-400', label: t('app_search') },
              { href: '/dashboard/review', icon: LifeBuoy, bg: 'bg-accent-red', label: t('app_report') },
            ].map((a) => (
              <Link key={a.href} href={a.href} className="rounded-2xl bg-card px-1 py-3 text-center active:opacity-80">
                <span className={cn('mx-auto grid h-10 w-10 place-items-center rounded-xl text-white', a.bg)}><a.icon className="h-5 w-5" /></span>
                <span className="mt-1.5 block text-[13px] font-semibold text-ink-700">{a.label}</span>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
