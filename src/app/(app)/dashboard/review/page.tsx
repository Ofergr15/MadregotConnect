'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import {
  Send, CheckCircle2, Bug, Lightbulb, Dumbbell, MessageCircle, Camera, Images, X,
  ChevronDown, ChevronLeft, ChevronRight, Info, MapPin, RotateCcw, Inbox, Copy, Check, Share2,
} from 'lucide-react';
import { cn, memberPackName } from '@/lib/utils';
import { apiHeaders, useApi } from '@/lib/api';
import { Button, Spinner, Sheet, InsetSection, InsetRow, SaveFailed } from '@/components/ui';
import { useNavItems } from '@/lib/nav-items';
import { noteBackNavigation } from '@/lib/app-scroll';
import {
  collectReviewContext, compressImage, dataUrlBytes, formatBytes,
  reviewContextRows, REVIEW_DRAFT_KEY, REVIEW_LAST_PATH_KEY, type ReviewContext,
} from '@/lib/review-context';
import {
  normalizeStatus, splitByPhase, STATUS_LABEL_KEY, STATUS_PILL,
} from '@/lib/feedback/status';
import { compareAppVersions } from '@/lib/feedback/lifecycle';
import { APP_VERSION } from '@/lib/version';
import { DEFAULT_PRIORITY, QUEUE_PRIORITIES, type QueuePriority } from '@/lib/feedback/queue';

// The reporter's urgency, most urgent first. The dot is the same colour the
// admin's work-order groups use, so both ends read the level the same way.
const URGENCY_DOT: Record<QueuePriority, string> = {
  critical: 'bg-accent-red',
  high: 'bg-band-3',
  medium: 'bg-band-2',
  low: 'bg-ink-300',
};

/**
 * /dashboard/review — the club's "something isn't working" channel.
 *
 * ── WHAT CHANGED AND WHY ────────────────────────────────────────────────────
 * This was a centered marketing header over a textarea and a four-way segmented
 * control, and it produced reports that couldn't be acted on: one sentence, no
 * screen, no app version, no device — and screenshots big enough to fail
 * silently on the very screen whose job is to report failures.
 *
 * Four things changed, each of them the answer to a specific way the old screen
 * wasted the reporter's effort:
 *
 * 1. The category is FOUR TAPPABLE CARDS, bug first, each with a one-line hint.
 *    A phone-width segmented control with four Hebrew labels was unreadable, and
 *    it opened on "general", which is the one answer that tells us nothing.
 * 2. The screen it happened on is PREFILLED from where they just came from (the
 *    (app) layout leaves a breadcrumb) and changeable from a list. Nobody should
 *    have to describe a route in prose.
 * 3. Device, app version, viewport and PWA-vs-tab are collected automatically
 *    and SHOWN, collapsed, before sending. Attaching them silently would be a
 *    small betrayal; not attaching them costs an hour per report.
 * 4. The report SURVIVES. A draft is kept in localStorage until it sends, a
 *    failure keeps the text instead of clearing it, and the reporter can see
 *    their own past reports and what happened to them — a report whose fate you
 *    can't see is indistinguishable from one nobody read.
 */

type FeedbackCategory = 'bug_report' | 'feature_request' | 'training_feedback' | 'general';

const CATEGORIES = [
  // Bug first, and the default. This screen exists because things break; the
  // most common reason to open it should be the one already selected.
  { value: 'bug_report' as const, labelKey: 'bugReport', hintKey: 'bugHint', icon: Bug, tint: 'text-accent-red', bg: 'bg-accent-red/10' },
  { value: 'feature_request' as const, labelKey: 'featureRequest', hintKey: 'featureHint', icon: Lightbulb, tint: 'text-purple-600', bg: 'bg-purple-600/10' },
  { value: 'training_feedback' as const, labelKey: 'trainingFeedback', hintKey: 'trainingHint', icon: Dumbbell, tint: 'text-band-2-ink', bg: 'bg-band-2/15' },
  { value: 'general' as const, labelKey: 'general', hintKey: 'generalHint', icon: MessageCircle, tint: 'text-teal-600', bg: 'bg-teal-600/10' },
];

/** Which categories are about a SCREEN. Training feedback isn't, and asking
 *  "where did it happen" about the paces would just be noise. */
const ASKS_WHERE: FeedbackCategory[] = ['bug_report', 'feature_request'];

// The labels and the pill colours moved to lib/feedback/status.ts so that this
// screen and the staff inbox cannot describe the same report differently — see
// that file's docblock (2d076a9c).

interface MyReport {
  id: string;
  /** Migration 120: the shareable "#84". Absent until it is applied. */
  ticket_no?: number | null;
  message: string;
  category: FeedbackCategory;
  status: string | null;
  created_at: string;
  /** Migration 116. Absent until it is applied, which is exactly when the confirm
   *  button must not be offered — there would be nowhere to record the answer. */
  fixed_in_version?: string | null;
  verified_at?: string | null;
}

export default function ReviewPage() {
  const t = useTranslations('review');
  const tn = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();

  const [category, setCategory] = useState<FeedbackCategory>('bug_report');
  const [urgency, setUrgency] = useState<QueuePriority>(DEFAULT_PRIORITY);
  const [message, setMessage] = useState('');
  const [page, setPage] = useState<string | null>(null);
  const [pageAuto, setPageAuto] = useState(false);
  /** The screen they left to come here — the way out. See the mount effect. */
  const [originPath, setOriginPath] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);

  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  /** The number the server gave the report just sent, when migration 120 has. */
  const [sentTicket, setSentTicket] = useState<number | null>(null);
  const [ticketCopied, setTicketCopied] = useState(false);
  const [error, setError] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [wherePickerOpen, setWherePickerOpen] = useState(false);

  const [athleteName, setAthleteName] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const libraryInputRef = useRef<HTMLInputElement>(null);

  const { data: groupsData } = useApi<{ groups?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>>(
    groupId ? '/api/groups' : null,
  );
  const groupName =
    (Array.isArray(groupsData) ? groupsData : groupsData?.groups || []).find(g => g.id === groupId)?.name || '';

  // The reachable screens, from the same resolver the nav uses — so the picker
  // can only ever offer somewhere this account can actually go.
  const { navItems, isStaffView } = useNavItems();
  const screenOptions = useMemo(
    () => navItems.filter(i => i.tab !== 'review').map(i => ({ href: i.href, label: tn(i.labelKey as any) })),
    [navItems, tn],
  );
  const pageLabel = useMemo(
    () => screenOptions.find(o => o.href === page)?.label || null,
    [screenOptions, page],
  );
  // The way back, named after the screen when the nav happens to know it. It
  // often does not — the report that asked for this button came from
  // /dashboard/activities/<uuid>, which is nobody's nav entry — so the label is
  // optional and the button says "back" on its own when there is none.
  const originLabel = useMemo(
    () => screenOptions.find(o => o.href === originPath)?.label || null,
    [screenOptions, originPath],
  );

  // A push, for the reason on the button below — but announced as a way BACK, so
  // the shell restores the origin screen where the reporter left it instead of
  // resetting it to the top. Reporting a bug from halfway down the feed used to
  // cost you your place in it (71806857).
  const goBack = () => {
    if (!originPath) return;
    noteBackNavigation();
    router.push(originPath);
  };

  const { data: mineData, mutate: refreshMine } = useApi<{ feedback?: MyReport[] }>('/api/feedback?mine=1');
  const myReports = mineData?.feedback || [];
  /** Which report we are mid-confirm on, so the row can't be double-tapped. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmFailed, setConfirmFailed] = useState<string | null>(null);

  /**
   * "Yes, this is actually fixed."
   *
   * The other half of the loop, and the half that was missing: `status = 'done'`
   * is the coach's opinion, and somebody holding a stale service worker will keep
   * seeing the bug and quietly conclude that reporting things is pointless. This
   * is the only place `verified_at` is ever written — the staff panel cannot set
   * it, deliberately.
   */
  const confirmFixed = useCallback(async (id: string) => {
    setConfirming(id);
    setConfirmFailed(null);
    try {
      const res = await fetch('/api/feedback', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ id, verified: true }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await refreshMine();
    } catch {
      setConfirmFailed(id); // the button comes back; nothing was said on their behalf
    } finally {
      setConfirming(null);
    }
  }, [refreshMine]);

  // Staff only, and counts only — never the list. The full staff response
  // carries a base64 screenshot per row, so fetching it just to show a badge
  // would cost megabytes on a phone (see `?count=1` in the route).
  const { data: counts } = useApi<{ total?: number; new?: number }>(
    isStaffView ? '/api/feedback?count=1' : null,
  );

  // ── Mount: identity, the breadcrumb, and any unsent draft ──────────────────
  useEffect(() => {
    setAthleteName(localStorage.getItem('athlete_name') || '');
    setGroupId(localStorage.getItem('athlete_group_id'));

    let draftPage: string | null = null;
    try {
      const raw = localStorage.getItem(REVIEW_DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw) as { message?: string; category?: FeedbackCategory; page?: string | null };
        if (d.message?.trim()) {
          setMessage(d.message);
          setDraftRestored(true);
          if (d.category) setCategory(d.category);
          draftPage = d.page ?? null;
        }
      }
    } catch { /* corrupt draft — ignore it rather than block the screen */ }

    // Where they physically came from. Read into its OWN state rather than
    // reusing `page`, because `page` is an answer the reporter can change ("it
    // happened on the calendar, actually") and the way out must still lead back
    // to the screen they were looking at. Reported as a bug on 2.40.12: this
    // screen had no exit at all — you filed a report from a run's detail page
    // and the only way back was the nav, which does not know about a run.
    let last: string | null = null;
    try {
      last = sessionStorage.getItem(REVIEW_LAST_PATH_KEY);
    } catch { /* private mode */ }
    if (last) setOriginPath(last);

    // The draft's own screen wins if it had one; otherwise fall back to wherever
    // they were standing when they opened this page.
    if (draftPage) {
      setPage(draftPage);
    } else if (last) {
      setPage(last);
      setPageAuto(true);
    }
  }, []);

  // ── Draft autosave ─────────────────────────────────────────────────────────
  // Cheap and synchronous: the payload is a few hundred bytes and the alternative
  // is losing a typed report to a backgrounded PWA, which is exactly the kind of
  // thing this screen is for reporting.
  useEffect(() => {
    try {
      if (message.trim()) {
        localStorage.setItem(REVIEW_DRAFT_KEY, JSON.stringify({ message, category, page }));
      } else {
        localStorage.removeItem(REVIEW_DRAFT_KEY);
      }
    } catch { /* quota / private mode */ }
  }, [message, category, page]);

  const discardDraft = () => {
    setMessage('');
    setDraftRestored(false);
    try { localStorage.removeItem(REVIEW_DRAFT_KEY); } catch { /* ignore */ }
  };

  // ── The auto-collected context ─────────────────────────────────────────────
  const [ctx, setCtx] = useState<ReviewContext | null>(null);
  const asksWhere = ASKS_WHERE.includes(category);
  useEffect(() => {
    setCtx(collectReviewContext({
      // Only stamp the screen when the category is actually about one.
      page: asksWhere ? page : null,
      pageLabel: asksWhere ? pageLabel : null,
      locale,
    }));
  }, [page, pageLabel, locale, asksWhere]);

  const contextRows = reviewContextRows(ctx, {
    page: t('ctxPage'), version: t('ctxVersion'), device: t('ctxDevice'),
    screen: t('ctxScreen'), mode: t('ctxMode'),
  });

  const handleFile = useCallback(async (file: File) => {
    setImageError(false);
    if (!file.type.startsWith('image/')) return;
    try {
      setImagePreview(await compressImage(file));
    } catch {
      setImageError(true);
    }
  }, []);

  const placeholder =
    category === 'bug_report' ? t('placeholderBug')
      : category === 'feature_request' ? t('placeholderFeature')
        : category === 'training_feedback' ? t('placeholderTraining')
          : t('placeholder');

  const handleSubmit = async () => {
    if (!message.trim() || sending) return;
    setSending(true);
    setError(false);
    try {
      // Identity (athlete, name, email, squad) is stamped server-side from the
      // session — `athleteName`/`groupName` below are only for the "filing as …"
      // line this screen shows.
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({
          message: message.trim(),
          category,
          // Only a bug is asked how urgent it is; the rest are filed as normal.
          priority: category === 'bug_report' ? urgency : DEFAULT_PRIORITY,
          image: imagePreview || undefined,
          // Re-collected at send time rather than reused from state: viewport and
          // timestamp should describe the moment the report was filed.
          context: collectReviewContext({
            page: asksWhere ? page : null,
            pageLabel: asksWhere ? pageLabel : null,
            locale,
          }),
        }),
      });
      if (!res.ok) { setError(true); return; }
      const saved = await res.json().catch(() => ({}));
      setSentTicket(typeof saved?.ticket_no === 'number' ? saved.ticket_no : null);
      setTicketCopied(false);
      // Only clear on success. A failed send used to be indistinguishable from a
      // successful one for the text: both left the box as it was, but nothing
      // told the athlete which had happened.
      setSent(true);
      setMessage('');
      setUrgency(DEFAULT_PRIORITY);
      setImagePreview(null);
      setDraftRestored(false);
      try { localStorage.removeItem(REVIEW_DRAFT_KEY); } catch { /* ignore */ }
      refreshMine();
    } catch {
      setError(true);
    } finally {
      setSending(false);
    }
  };

  const imageBytes = imagePreview ? dataUrlBytes(imagePreview) : 0;

  return (
    <div className="mx-auto max-w-2xl space-y-4" dir="rtl">
      {/* The way back, above the title where a back affordance belongs. A push
          rather than router.back(): they may well have arrived from the More
          sheet or a fresh tab, where "back" is either a sheet reopening or
          nothing at all, and this button has to mean one predictable thing. */}
      {originPath && (
        <button
          onClick={goBack}
          className="-mb-1 inline-flex items-center gap-1 text-xs font-bold text-brand-600"
        >
          <ChevronRight className="h-4 w-4" />
          {originLabel ? t('backTo', { screen: originLabel }) : t('back')}
        </button>
      )}
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink-700">{t('title')}</h1>
        <p className="mt-1 text-sm leading-relaxed text-ink-400">{t('subtitle')}</p>
      </div>

      {sent ? (
        /* A confirmation SCREEN, not a toast that vanishes after four seconds.
           The old banner auto-hid, so the one moment the athlete was looking for
           reassurance was also the moment it disappeared. */
        <div className="rounded-card bg-card p-6 text-center">
          <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-accent-600/15">
            <CheckCircle2 className="h-6 w-6 text-accent-900" />
          </span>
          <p className="text-base font-bold text-ink-700">{t('sentTitle')}</p>
          <p className="mx-auto mt-1.5 max-w-[300px] text-sm leading-relaxed text-ink-400">{t('sentBody')}</p>
          {/* The report's number, to quote back ("84 is still broken") instead
              of describing the bug a second time. Copy and share, because the
              place it goes next is a WhatsApp chat. */}
          {sentTicket !== null && (
            <div className="mx-auto mt-4 max-w-[260px] rounded-2xl border border-dashed border-brand-600/40 px-4 py-3">
              <p className="text-2xs font-bold text-ink-400">{t('sentTicket')}</p>
              <p className="mt-0.5 font-mono text-4xl font-extrabold text-brand-600" dir="ltr">#{sentTicket}</p>
              <div className="mt-2.5 flex gap-2">
                <button
                  onClick={async () => {
                    try { await navigator.clipboard.writeText(`#${sentTicket}`); setTicketCopied(true); } catch { /* read it off the screen */ }
                  }}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-page text-13 font-bold text-brand-600 active:bg-page/50"
                >
                  {ticketCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {ticketCopied ? t('sentCopied') : t('sentCopy')}
                </button>
                {typeof navigator !== 'undefined' && 'share' in navigator && (
                  <button
                    onClick={() => navigator.share({ text: t('ticketShareText', { ticket: `#${sentTicket}` }) }).catch(() => {})}
                    className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-page text-13 font-bold text-brand-600 active:bg-page/50"
                  >
                    <Share2 className="h-4 w-4" />
                    {t('sentShare')}
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="mt-5 flex justify-center gap-2">
            <Button variant="secondary" onClick={() => { setSent(false); setCategory('bug_report'); }}>
              {t('sendAnother')}
            </Button>
            {/* "Back to what I was doing" beats the feed as the second way out
                of a confirmation: they came here from somewhere on purpose. The
                feed stays as the fallback for a report filed from a cold start,
                where there is no screen to go back to. */}
            {originPath ? (
              <Button variant="ghost" onClick={goBack}>
                {originLabel ? t('backTo', { screen: originLabel }) : t('back')}
              </Button>
            ) : (
              <Link href="/feed">
                <Button variant="ghost">{tn('feed')}</Button>
              </Link>
            )}
          </div>
        </div>
      ) : (
        <>
          {draftRestored && (
            <div className="flex items-center gap-2.5 rounded-card bg-card px-4 py-3">
              <RotateCcw className="h-4 w-4 shrink-0 text-ink-400" />
              <span className="flex-1 text-xs font-medium text-ink-700">{t('draftRestored')}</span>
              <button onClick={discardDraft} className="shrink-0 text-xs font-bold text-accent-red">
                {t('draftDiscard')}
              </button>
            </div>
          )}

          {/* ── 1. What kind of report ── */}
          <div>
            <SectionCaption>{t('categoryQuestion')}</SectionCaption>
            <div className="grid grid-cols-2 gap-2.5">
              {CATEGORIES.map((c) => {
                const active = category === c.value;
                const Icon = c.icon;
                return (
                  <button
                    key={c.value}
                    onClick={() => {
                      if (active) return;
                      try { navigator.vibrate?.(6); } catch { /* no-op */ }
                      setCategory(c.value);
                    }}
                    aria-pressed={active}
                    className={cn(
                      'flex min-h-[92px] flex-col items-start gap-1.5 rounded-card p-3.5 text-start transition-all active:scale-[0.97]',
                      // The selected card is stated with a ring and not a fill:
                      // each category already owns a colour, and filling the card
                      // with it made the four look like four different controls.
                      active ? 'bg-card ring-2 ring-brand-600' : 'bg-card',
                    )}
                  >
                    <span className={cn('flex h-8 w-8 items-center justify-center rounded-full', c.bg)}>
                      <Icon className={cn('h-4 w-4', c.tint)} />
                    </span>
                    <span className="text-13 font-bold leading-tight text-ink-900">{t(c.labelKey as any)}</span>
                    <span className="text-2xs leading-snug text-ink-400">{t(c.hintKey as any)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* ── 1b. How urgent (bug only) ── */}
          {category === 'bug_report' && (
            <div>
              <SectionCaption>{t('urgencyQuestion')}</SectionCaption>
              <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label={t('urgencyQuestion')}>
                {QUEUE_PRIORITIES.map((p) => {
                  const active = urgency === p;
                  return (
                    <button
                      key={p}
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        if (active) return;
                        try { navigator.vibrate?.(6); } catch { /* no-op */ }
                        setUrgency(p);
                      }}
                      className={cn(
                        'flex min-h-[72px] flex-col items-center justify-center gap-1 rounded-card bg-card px-1 py-2 text-center transition-all active:scale-[0.97]',
                        active && 'ring-2 ring-brand-600',
                      )}
                    >
                      <span className={cn('h-2.5 w-2.5 rounded-full', URGENCY_DOT[p])} />
                      <span className="text-13 font-bold leading-tight text-ink-900">{t(`urgency_${p}` as any)}</span>
                      <span className="text-3xs leading-snug text-ink-400">{t(`urgencyHint_${p}` as any)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── 2. Which screen (bug / idea only) ── */}
          {asksWhere && (
            <div>
              <SectionCaption>{t('whereQuestion')}</SectionCaption>
              <button
                onClick={() => setWherePickerOpen(true)}
                className="flex min-h-[56px] w-full items-center gap-2.5 rounded-card bg-card px-4 text-start active:bg-page/40"
              >
                <MapPin className="h-4 w-4 shrink-0 text-ink-400" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink-900">
                    {pageLabel || page || t('whereAny')}
                  </span>
                  {/* Saying it was detected is what makes a wrong guess harmless:
                      the athlete can see it's an assumption and correct it. */}
                  {pageAuto && page && (
                    <span className="block text-3xs text-ink-400">{t('whereAuto')}</span>
                  )}
                </span>
                <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" />
              </button>
            </div>
          )}

          {/* ── 3. The report ── */}
          <div>
            <textarea
              value={message}
              onChange={e => setMessage(e.target.value)}
              placeholder={placeholder}
              // The placeholder was the field's only name, and it is gone the moment
              // somebody starts typing. The same question, kept as the real name.
              aria-label={placeholder}
              rows={6}
              className="w-full resize-none rounded-card bg-card px-4 py-3.5 text-sm leading-relaxed text-ink-900 placeholder-ink-400 transition-all focus:outline-none focus:ring-2 focus:ring-brand-600/40"
            />

            {/* ── 4. Screenshot ── */}
            {imagePreview ? (
              <div className="mt-2.5 flex items-center gap-3 rounded-card bg-card p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={imagePreview} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="text-13 font-semibold text-ink-900">{t('attached')}</p>
                  {/* The size, because it's the reassurance that the 4 MB photo
                      they just picked was shrunk and will actually arrive. */}
                  {/* dir="auto" — inside the RTL page "184 KB" otherwise renders
                      as "KB 184", the unit leading the number. */}
                  <p className="text-2xs text-ink-400" dir="auto">{formatBytes(imageBytes)}</p>
                  <button onClick={() => setPickerOpen(true)} className="mt-1 text-3xs font-bold text-brand-600">
                    {t('changeScreenshot')}
                  </button>
                </div>
                <button
                  onClick={() => setImagePreview(null)}
                  aria-label={t('removeScreenshot')}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-400 active:bg-page"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="mt-2.5 flex min-h-[52px] w-full items-center gap-2.5 rounded-card bg-card px-4 text-start active:bg-page/40"
              >
                <Camera className="h-4 w-4 shrink-0 text-ink-400" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-ink-900">{t('attachScreenshot')}</span>
                  <span className="block text-2xs text-ink-400">{t('attachHint')}</span>
                </span>
              </button>
            )}
            {imageError && <p className="mt-2 text-xs text-accent-red">{t('imageFailed')}</p>}
          </div>

          {/* ── 5. What we attach automatically ── */}
          {contextRows.length > 0 && (
            <div className="overflow-hidden rounded-card bg-card">
              <button
                onClick={() => setShowContext(v => !v)}
                aria-expanded={showContext}
                className="flex min-h-[48px] w-full items-center gap-2.5 px-4 text-start active:bg-page/40"
              >
                <Info className="h-4 w-4 shrink-0 text-ink-400" />
                <span className="flex-1 text-13 font-medium text-ink-700">{t('contextTitle')}</span>
                <ChevronDown className={cn('h-4 w-4 shrink-0 text-ink-400 transition-transform', showContext && 'rotate-180')} />
              </button>
              {showContext && (
                <div className="border-t border-page px-4 py-3">
                  <p className="mb-2 text-2xs leading-relaxed text-ink-400">{t('contextHint')}</p>
                  <dl className="space-y-1.5">
                    {contextRows.map(r => (
                      <div key={r.label} className="flex items-baseline gap-2 text-2xs">
                        <dt className="w-20 shrink-0 text-ink-400">{r.label}</dt>
                        <dd className="min-w-0 flex-1 truncate font-medium text-ink-700" dir="auto">{r.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </div>
          )}

          {/* ── 6. Send ── */}
          <div className="space-y-2">
            <Button
              variant="primary"
              size="lg"
              className="w-full"
              onClick={handleSubmit}
              disabled={!message.trim() || sending}
            >
              {sending ? <Spinner size={16} /> : <Send className="h-4 w-4" />}
              {t('send')}
            </Button>
            <p className="text-center text-2xs text-ink-400">
              <span className="font-medium text-ink-500">{athleteName || t('anonymous')}</span>
              {groupName && <span> · <bdi>{memberPackName(groupName)}</bdi></span>}
            </p>
            {error && <p className="text-center text-sm leading-relaxed text-accent-red">{t('submitError')}</p>}
          </div>
        </>
      )}

      {/* ── My past reports ── */}
      {myReports.length > 0 && (
        // Two lists, not one — "what is still open" above "what is closed", each
        // with its count in the caption. A single date-sorted list answered the
        // question this screen exists to answer ("did anything happen to what I
        // reported?") only by reading five different pills one at a time, which is
        // exactly what 2d076a9c said was hard. Open first, because that is the half
        // you can still be told something about.
        (() => {
          const { open, resolved } = splitByPhase(myReports, r => r.status);
          const rows = (list: MyReport[]) => (
            <div className="overflow-hidden rounded-card bg-card">
              {list.map((r, i) => {
                const status = normalizeStatus(r.status);
                return (
                  <div key={r.id} className={cn('px-4 py-3', i < list.length - 1 && 'border-b border-page')}>
                    <div className="flex items-center gap-2">
                      {r.ticket_no && (
                        <span className="shrink-0 rounded bg-brand-600/10 px-1.5 py-0.5 font-mono text-2xs font-bold text-brand-700" dir="ltr">
                          #{r.ticket_no}
                        </span>
                      )}
                      <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-3xs font-bold', STATUS_PILL[status])}>
                        {t(STATUS_LABEL_KEY[status] as any)}
                      </span>
                      <span className="text-2xs text-ink-400">
                        {new Date(r.created_at).toLocaleDateString(locale === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short' })}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-13 leading-snug text-ink-700" dir="auto">{r.message}</p>
                    {/* ── Did it actually work? ──
                        Only on a report marked fixed, only while `verified_at` is a
                        column we can read (migration 116), and only once. The
                        version line is there because the commonest reason a fix
                        looks broken is a PWA still running the old service worker —
                        so the app says which build has the fix and whether this
                        device is on it, rather than leaving them to guess. */}
                    {status === 'done' && r.verified_at !== undefined && (
                      r.verified_at ? (
                        <p className="mt-1.5 text-3xs font-semibold text-accent-900">{t('verifiedThanks')}</p>
                      ) : (
                        <div className="mt-2">
                          {r.fixed_in_version && compareAppVersions(APP_VERSION, r.fixed_in_version) < 0 && (
                            <p className="mb-1.5 text-2xs leading-relaxed text-ink-400" dir="auto">
                              {t('fixedInReload', { version: r.fixed_in_version })}
                            </p>
                          )}
                          <button
                            onClick={() => confirmFixed(r.id)}
                            disabled={confirming === r.id}
                            // 44, not 36: this is the one action the whole fixed-report
                            // loop waits on, and it measured 110×36 on both phones.
                            className="min-h-[44px] rounded-lg border border-accent-600/30 bg-accent-600/15 px-3 text-3xs font-bold text-accent-900 transition-colors active:bg-accent-600/25 disabled:opacity-50"
                          >
                            {confirming === r.id ? t('verifyingNow') : t('verifyItWorks')}
                          </button>
                          {confirmFailed === r.id && <SaveFailed className="mt-1" />}
                        </div>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          );
          return (
            <div className="space-y-4 pt-2">
              <div>
                <SectionCaption>{t('myReports')}</SectionCaption>
                {open.length > 0 ? (
                  <>
                    <p className="-mt-1 mb-1.5 px-4 text-2xs text-ink-400">
                      {t('myReportsOpen', { count: open.length })}
                    </p>
                    {rows(open)}
                  </>
                ) : (
                  // Everything filed has been answered. Worth SAYING, not leaving
                  // as an empty space above the closed pile — it is the good news.
                  <p className="px-4 text-13 leading-relaxed text-ink-400">{t('myReportsAllClosed')}</p>
                )}
              </div>
              {resolved.length > 0 && (
                <div>
                  <SectionCaption>{t('myReportsClosed', { count: resolved.length })}</SectionCaption>
                  {rows(resolved)}
                </div>
              )}
            </div>
          );
        })()
      )}

      {/* ── Staff: the other half of the loop ──
          A report nobody reads is worse than no channel at all, and the inbox
          used to live only as a tab inside Settings — four taps behind a grid of
          eleven management screens, which is why every report in prod was still
          `status = 'new'`. Staff now get the door to it on the same screen the
          club files from, with the unread count on it. Non-staff never see the
          row, and /api/feedback would refuse them anyway. */}
      {isStaffView && (
        <Link
          href="/dashboard/review/all"
          className="mt-2 flex min-h-[56px] items-center gap-2.5 rounded-card bg-card px-4 active:bg-page/40"
        >
          <Inbox className="h-4 w-4 shrink-0 text-brand-600" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink-900">{t('adminInbox')}</span>
            <span className="block text-2xs text-ink-400">{t('adminInboxHint')}</span>
          </span>
          {typeof counts?.new === 'number' && counts.new > 0 && (
            <span className="shrink-0 rounded-full bg-accent-red/15 px-2 py-0.5 text-2xs font-bold text-accent-red-ink">
              {counts.new}
            </span>
          )}
          <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" />
        </Link>
      )}

      {/* Screen picker */}
      <Sheet open={wherePickerOpen} onOpenChange={setWherePickerOpen} title={t('wherePick')}>
        <div className="space-y-1 pb-2">
          <button
            onClick={() => { setPage(null); setPageAuto(false); setWherePickerOpen(false); }}
            className={cn(
              'flex min-h-[44px] w-full items-center rounded-xl px-4 text-start text-sm font-semibold active:bg-page/50',
              page === null ? 'text-brand-600' : 'text-ink-700',
            )}
          >
            {t('whereAny')}
          </button>
          {screenOptions.map(o => (
            <button
              key={o.href}
              onClick={() => { setPage(o.href); setPageAuto(false); setWherePickerOpen(false); }}
              className={cn(
                'flex min-h-[44px] w-full items-center rounded-xl px-4 text-start text-sm font-semibold active:bg-page/50',
                page === o.href ? 'text-brand-600' : 'text-ink-700',
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </Sheet>

      {/* Camera / library action sheet — an HTML dropzone has no iOS equivalent. */}
      <Sheet open={pickerOpen} onOpenChange={setPickerOpen} title={t('attachScreenshot')}>
        <InsetSection>
          <InsetRow
            icon={Camera}
            iconBg="bg-brand-600"
            label={t('takePhoto')}
            onClick={() => { setPickerOpen(false); cameraInputRef.current?.click(); }}
          />
          <InsetRow
            icon={Images}
            iconBg="bg-ink-300"
            label={t('chooseFromLibrary')}
            onClick={() => { setPickerOpen(false); libraryInputRef.current?.click(); }}
          />
        </InsetSection>
      </Sheet>

      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }}
      />
      <input
        ref={libraryInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }}
      />
    </div>
  );
}

function SectionCaption({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 px-2 text-3xs font-semibold uppercase tracking-[0.09em] text-ink-400">{children}</p>
  );
}
