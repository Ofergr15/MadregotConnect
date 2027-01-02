'use client';

import { approvalFetch } from '@/lib/onboarding/approval-fetch';
import { useState, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronUp, Check, Trash2, Mail, Phone, ExternalLink, Copy, CheckCircle2, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { canApprove } from '@/lib/constants';
import { Spinner, SkeletonList, EmptyState, ConfirmSheet, LoadError, SaveFailed } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { mailNotSentKey, type MailNotSentKey } from '@/lib/onboarding/approve-mail';
import { approveRefusal, type ApproveRefusal } from '@/lib/academy/approve-refusal';
import { ApproveRefused } from '@/components/admin/ApproveRefused';
import { focusShort, groupTag, HEALTHY_ANSWER, OTHER_ANSWER } from '@/lib/academy/intake-display';
import { NumberRuns } from '@/components/trainee/ui';

interface Registration {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  approved: boolean;
  hasGarmin: boolean;
  onboardingStatus: string | null;
  intake: Record<string, any> | null;
  createdAt: string;
}

// Message keys (under `academyRegistrations`) of the human labels for the intake
// keys (match the public form).
const LABELS: Record<string, string> = {
  // The intake blob keeps first/last separately as well as the joined `name`
  // column, so these two do get rendered here — unlabelled until now.
  firstName: 'labels.firstName',
  lastName: 'labels.lastName',
  focus: 'labels.focus',
  age: 'labels.age',
  birthDate: 'labels.birthDate',
  weight: 'labels.weight',
  height: 'labels.height',
  city: 'labels.city',
  goal: 'labels.goal',
  group: 'labels.group',
  runningHistory: 'labels.runningHistory',
  achievements: 'labels.achievements',
  strava: 'labels.strava',
  medicalHistory: 'labels.medicalHistory',
  medicalDetails: 'labels.medicalDetails',
  hearAbout: 'labels.hearAbout',
  hearAboutOther: 'labels.hearAboutOther',
  instagram: 'labels.instagram',
  shirtSize: 'labels.shirtSize',
  pantsSize: 'labels.pantsSize',
  tightsSize: 'labels.tightsSize',
  socksSize: 'labels.socksSize',
  shoeSize: 'labels.shoeSize',
  // The imported form (a card the academy's file opened): what the file never had.
  gender: 'labels.gender',
  stillHealthy: 'labels.stillHealthy',
};

// Questions the form no longer asks. Older registrations still carry the answer
// in their intake blob; it is not shown.
const RETIRED_KEYS = new Set(['maritalStatus']);

/** "1990-03-12" → "12.03.1990 (36)". Anything else is shown as it came. */
export function birthDateLabel(v: unknown, now = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''));
  if (!m) return String(v || '—');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < mo || (now.getMonth() + 1 === mo && now.getDate() < d)) age--;
  return `${m[3]}.${m[2]}.${m[1]} (${age})`;
}

function initialsOf(name: string) {
  return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || '?';
}

// ── The answers, grouped (academy-form-v3.html, "מה המנהל רואה") ─────────────
// One flat list of twenty "label: value" lines read like a database row. v3 sorts
// them by what the reader is deciding: the running, the health, the person, the kit,
// how to reach them. A question nobody answered is listed at the end, in grey, so
// "did they skip it" is answerable without counting.

/** Questions the form asks today, for the "לא ענה/תה" list. Name/email/phone are
 *  columns, shown in the card's header and contact section instead. */
const ASKED = [
  'focus', 'birthDate', 'weight', 'height', 'city', 'group', 'runningHistory', 'achievements',
  'medicalHistory', 'medicalDetails', 'hearAbout', 'hearAboutOther',
  'shirtSize', 'pantsSize', 'tightsSize', 'shoeSize',
] as const;
/** Keys the grouped sections below draw themselves; anything else labelled goes to "עוד". */
const GROUPED = new Set<string>([...ASKED, 'firstName', 'lastName']);

const has = (v: unknown) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== '');
const say = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v ?? '').trim());

/** Follow-ups only count as unanswered when their question called for them. */
function wasAsked(key: string, intake: Record<string, any>): boolean {
  if (key === 'medicalDetails') return has(intake.medicalHistory) && intake.medicalHistory !== HEALTHY_ANSWER;
  if (key === 'hearAboutOther') return intake.hearAbout === OTHER_ANSWER;
  return true;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-[#E6E6EC] bg-white">
      <h4 className="px-3.5 pb-1.5 pt-2.5 text-[12.5px] font-extrabold text-ink-400">{title}</h4>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1.5 px-3.5 pb-3 text-[14.5px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="whitespace-nowrap text-ink-400">{k}</dt>
          <dd className="min-w-0 break-words font-bold text-ink-900" dir="auto">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Prose({ label, text }: { label: string; text: string }) {
  return (
    <div className="px-3.5 pb-3 text-[14.5px] leading-normal text-ink-900">
      <span className="mb-px block text-[12.5px] font-bold text-ink-400">{label}</span>
      <span className="whitespace-pre-line" dir="auto">{text}</span>
    </div>
  );
}

/** "דבוקה 7 · חצי מרתון", "און ליין + מפגשים", and a soft-yellow "עבר רפואי". */
export function IntakeTags({ intake }: { intake: Record<string, any> | null | undefined }) {
  const t = useTranslations('academyRegistrations');
  if (!intake) return null;
  const flagged = has(intake.medicalHistory) && intake.medicalHistory !== HEALTHY_ANSWER;
  const tags = [groupTag(intake.group), focusShort(intake.focus)].filter(Boolean);
  if (!tags.length && !flagged) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.map(tag => (
        <span key={tag} className="rounded-[9px] border border-[#E6E6EC] bg-white px-2.5 py-1 text-[12.5px] font-bold text-[#4A4B57]"><NumberRuns text={tag} /></span>
      ))}
      {flagged && (
        <span className="rounded-[9px] border border-[#F1DFB4] bg-[#FBF3E2] px-2.5 py-1 text-[12.5px] font-bold text-[#8A5A00]">{t('labels.medicalHistory')}</span>
      )}
    </div>
  );
}

export function IntakeAnswers({
  intake,
  phone,
  email,
  cityInHeader = false,
}: {
  intake: Record<string, any> | null | undefined;
  /** The card's columns. Absent where the row above already shows them. */
  phone?: string | null;
  email?: string | null;
  /** The card's header already says where they live. */
  cityInHeader?: boolean;
}) {
  const t = useTranslations('academyRegistrations');
  const num = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;
  const a = intake ?? {};
  const answered = (k: string) => has(a[k]);

  const running = (['runningHistory', 'achievements'] as const).filter(answered);
  const heightWeight = [
    answered('height') ? t.rich('heightCm', { value: say(a.height), num }) : null,
    answered('weight') ? t.rich('weightKg', { value: say(a.weight), num }) : null,
  ].filter(Boolean);
  const heard = a.hearAbout === OTHER_ANSWER && has(a.hearAboutOther) ? say(a.hearAboutOther) : answered('hearAbout') ? say(a.hearAbout) : '';
  const about: Array<[string, React.ReactNode]> = [];
  if (heightWeight.length) about.push([t('heightWeight'),<>{heightWeight.map((x, i) => <span key={i}>{i > 0 && ' · '}{x}</span>)}</>]);
  if (answered('birthDate')) about.push([t('labels.birthDate'),<bdi key="b" dir="ltr">{birthDateLabel(a.birthDate)}</bdi>]);
  if (!cityInHeader && answered('city')) about.push([t('labels.city'), say(a.city)]);
  if (heard) about.push([t('labels.hearAbout'), heard]);
  const sizes = ([['shirtSize', t('sizeShirt')], ['pantsSize', t('sizePants')], ['tightsSize', t('sizeTights')], ['shoeSize', t('sizeShoes')]] as const);
  const contact: Array<[string, React.ReactNode]> = [];
  if (phone) contact.push([t('phone'),<bdi key="p" dir="ltr">{phone}</bdi>]);
  if (email) contact.push([t('email'),<bdi key="e" dir="ltr" className="text-[13.5px]">{email}</bdi>]);
  // Labelled answers an older form wrote (age, goal, strava…), so nothing goes missing.
  const more = Object.entries(a)
    .filter(([k]) => !RETIRED_KEYS.has(k)).filter(([k]) => k in LABELS)
    .filter(([k, v]) => !GROUPED.has(k) && has(v));
  const unanswered = ASKED.filter(k => wasAsked(k, a) && !answered(k));

  return (
    <div className="space-y-2.5" dir="rtl">
      {running.length > 0 && (
        <Section title={t('sectionRunning')}>
          {answered('runningHistory') && <Prose label={t('runningPastYear')} text={say(a.runningHistory)} />}
          {answered('achievements') && <Prose label={t('labels.achievements')}text={say(a.achievements)} />}
        </Section>
      )}
      {answered('medicalHistory') && (
        <Section title={t('sectionHealth')}>
          <p className="px-3.5 pb-3 text-[14.5px] leading-normal text-ink-900" dir="auto">
            <b className="font-extrabold">{say(a.medicalHistory)}</b>
            {answered('medicalDetails') && <> · {say(a.medicalDetails)}</>}
          </p>
        </Section>
      )}
      {about.length > 0 && <Section title={t('sectionAbout')}><Rows rows={about} /></Section>}
      {sizes.some(([k]) => answered(k)) && (
        <Section title={t('sectionSizes')}>
          <div className="grid grid-cols-4 gap-1.5 px-3.5 pb-3">
            {sizes.map(([k, label]) => (
              <div key={k} className="rounded-[10px] bg-[#F6F6F9] py-1.5 text-center">
                <span className="block text-[11px] font-bold text-ink-400">{label}</span>
                <bdi dir="ltr" className={cn('text-[15.5px] font-black', answered(k) ? 'text-ink-900' : 'text-ink-300')}>{answered(k) ? say(a[k]) : '—'}</bdi>
              </div>
            ))}
          </div>
        </Section>
      )}
      {contact.length > 0 && <Section title={t('sectionContact')}><Rows rows={contact} /></Section>}
      {more.length > 0 && (
        <Section title={t('sectionMore')}>
          <Rows rows={more.map(([k, v]) => [t(LABELS[k]),say(v)] as [string, React.ReactNode])} />
        </Section>
      )}
      {intake && unanswered.length > 0 && (
        <Section title={t('sectionUnanswered')}>
          <ul className="px-3.5 pb-3 text-[13.5px] leading-relaxed text-ink-400">
            {unanswered.map(k => <li key={k}>{t(LABELS[k])}</li>)}
          </ul>
        </Section>
      )}
    </div>
  );
}

const FORM_PATH = '/register?path=academy&src=form';

export function AcademyRegistrations() {
  const t = useTranslations('academyRegistrations');
  const tq = useTranslations('entryQueue');
  const [regs, setRegs] = useState<Registration[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  /** An approval refused with a reason. */
  const [refused, setRefused] = useState<ApproveRefusal | null>(null);
  /** Approved, but the mail to them did not go: said in the line of a failed action. */
  const [mailFailed, setMailFailed] = useState<{ key: MailNotSentKey; name: string } | null>(null);
  /** The list was not read: said, never shown as "nobody is waiting" (F-12). */
  const [unread, setUnread] = useState(false);
  // Only allowlisted accounts may approve; server re-checks in /api/admin/approve.
  const [canApproveHere, setCanApproveHere] = useState(false);

  useEffect(() => {
    const me = localStorage.getItem('coach_email') || localStorage.getItem('athlete_email') || '';
    setCanApproveHere(canApprove(me));
  }, []);

  const fetchRegs = useCallback(async (all: boolean) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/academy/registrations${all ? '?all=1' : ''}`, {
        headers: await bearerHeaders(false),
      });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.registrations)) throw new Error(`registrations ${res.status}`);
      setRegs(data.registrations);
      setUnread(false);
    } catch (err) {
      console.error('Failed to fetch registrations:', err);
      setUnread(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchRegs(showAll); }, [showAll, fetchRegs]);

  const approve = async (id: string) => {
    setBusy(id);
    setFailed(false);
    setMailFailed(null);
    setRefused(null);
    try {
      // The approver identity comes from the verified session, server-side.
      const res = await approvalFetch('/api/admin/approve', {
        method: 'POST', headers: await bearerHeaders(),
        body: JSON.stringify({ athleteId: id }),
      });
      if (!res.ok) { setRefused(approveRefusal(res.status, await res.json().catch(() => null))); setFailed(true); }
      else {
        // With their name: they are off the waiting list by the time it is read.
        const key = mailNotSentKey(await res.json().catch(() => null));
        setMailFailed(key && { key, name: regs.find(r => r.id === id)?.name ?? '' });
      }
      fetchRegs(showAll);
    } catch { setFailed(true); } finally { setBusy(null); }
  };

  const reject = async (id: string) => {
    setBusy(id);
    setFailed(false);
    setMailFailed(null);
    setRefused(null);
    setRegs(prev => prev.filter(r => r.id !== id));
    // A refused or failed delete (403 / 500) is not a removal: bring the row back
    // rather than let the optimistic hide pretend it went (launch N16).
    try {
      const res = await fetch(`/api/athletes?id=${id}`, { method: 'DELETE', headers: await bearerHeaders(false) });
      if (!res.ok) { setFailed(true); fetchRegs(showAll); }
    } catch { setFailed(true); fetchRegs(showAll); } finally { setBusy(null); }
  };

  const formUrl = typeof window !== 'undefined' ? `${window.location.origin}${FORM_PATH}` : FORM_PATH;
  const copyLink = () => {
    navigator.clipboard?.writeText(formUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (loading) return <SkeletonList count={4} />;

  return (
    <div className="space-y-4" dir="rtl">
      {/* Share the form */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-card/50 border border-page/50 rounded-card p-4">
        <div>
          <div className="text-sm font-semibold text-ink-700">{t('formTitle')}</div>
          <div className="text-xs text-ink-400">{t('formHint')}</div>
        </div>
        <div className="flex items-center gap-2">
          <a href={FORM_PATH} target="_blank" rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg bg-page hover:bg-ink-300/40 text-sm text-ink-700">
            <ExternalLink className="h-4 w-4" /> {t('open')}
          </a>
          <button onClick={copyLink}
            className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg bg-brand-600 hover:bg-brand-700 text-sm text-white font-semibold">
            {copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? t('copied') : t('copyLink')}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 bg-card/50 border border-page/50 rounded-xl p-1 w-fit">
        {([['pending', t('filterPending')], ['all', t('filterAll')]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setShowAll(k === 'all')}
            className={cn('px-4 min-h-[44px] rounded-lg text-sm font-semibold transition-colors',
              (showAll ? 'all' : 'pending') === k ? 'bg-brand-600 text-white' : 'text-ink-400 hover:text-ink-900')}>
            {label}
          </button>
        ))}
      </div>

      {(failed || mailFailed) && <SaveFailed action text={refused ? <ApproveRefused refusal={refused} /> : !failed && mailFailed ? `${tq(mailFailed.key)}${mailFailed.name && ` (${mailFailed.name})`}` : undefined} className="px-1" />}

      {unread ? <LoadError onRetry={() => { void fetchRegs(showAll); }} /> : regs.length === 0 ? (
        <EmptyState
          title={showAll ? t('emptyAll') : t('emptyPending')}
          description={t('emptyBody')}
        />
      ) : (
        <div className="space-y-2">
          {regs.map(r => {
            const open = expanded === r.id;
            return (
              <div key={r.id} className="bg-card/50 border border-page/50 rounded-card overflow-hidden">
                <div className="flex items-center gap-3 p-4">
                  <div className="bg-brand-600/20 w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-brand-600 shrink-0">
                    {initialsOf(r.name)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-ink-700 truncate" dir="auto">{r.name}</div>
                    <div className="text-xs text-ink-400 flex flex-wrap items-center gap-x-3" dir="ltr">
                      <span className="flex items-center gap-1"><Mail className="h-3 w-3" />{r.email}</span>
                      {r.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{r.phone}</span>}
                    </div>
                  </div>
                  {r.approved ? (
                    <span className="flex items-center gap-1 text-xs font-semibold text-accent-900 shrink-0">
                      <CheckCircle2 className="h-4 w-4" /> {r.hasGarmin ? t('garminConnected') : t('approved')}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-xs font-semibold text-band-3-ink shrink-0">
                      <Clock className="h-4 w-4" /> {t('waiting')}
                    </span>
                  )}
                  {r.intake && (
                    <button onClick={() => setExpanded(open ? null : r.id)} className="p-2.5 rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page min-h-[44px] min-w-[44px]">
                      {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                  )}
                </div>

                {open && r.intake && (
                  // The same grouped answers as the candidate card (v3): the contact is
                  // already on the row above, so it is not repeated here.
                  <div className="space-y-2.5 border-t border-page/50 bg-[#F6F6F9] p-3">
                    <IntakeTags intake={r.intake} />
                    <IntakeAnswers intake={r.intake} />
                  </div>
                )}

                {!r.approved && (
                  <div className="border-t border-page/50 p-3 flex items-center justify-end gap-2">
                    <button onClick={() => setRejectTarget(r.id)} disabled={busy === r.id}
                      className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10 text-sm font-semibold disabled:opacity-50">
                      <Trash2 className="h-4 w-4" /> {t('reject')}
                    </button>
                    {canApproveHere ? (
                      <button onClick={() => approve(r.id)} disabled={busy === r.id}
                        className="flex items-center gap-1.5 px-4 min-h-[44px] rounded-lg bg-accent-700 hover:opacity-90 text-white text-sm font-semibold disabled:opacity-50">
                        {busy === r.id ? <Spinner size={16} /> : <Check className="h-4 w-4" />} {t('approve')}
                      </button>
                    ) : (
                      <span className="text-xs font-medium text-ink-400 px-2">{t('approvalRestricted')}</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmSheet
        open={!!rejectTarget}
        onOpenChange={(o) => !o && setRejectTarget(null)}
        title={t('rejectTitle')}
        description={t('rejectBody')}
        confirmLabel={t('rejectConfirm')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (rejectTarget) reject(rejectTarget); }}
      />
    </div>
  );
}
