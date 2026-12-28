'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Copy, Send } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { cn } from '@/lib/utils';
import { LoadingBlock, Sheet } from '@/components/ui';
import { joinHebrewList } from '@/lib/academy/members';
import { CoachesPicker } from './CoachesPicker';

type T = ReturnType<typeof useTranslations<'admitSheets'>>;

// ── Sending the form, and letting somebody in ────────────────────────────────
//
// The two actions on a funnel card that write to a stranger. Both sheets show the
// mail itself before it goes — the server builds the preview with the very
// function the send uses (lib/email: academyInviteEmail / academyAcceptedEmail),
// so what the coach reads here is what arrives, not a description of it.

export interface CandidateEmail {
  id: string;
  template: string;
  status: string;
  createdAt: string;
  error: string | null;
}

/** An academy coach the accept can pair with; `trainees` when the caller knows the load. */
export interface FunnelCoach { id: string; name: string; trainees?: number }

const TEMPLATE_LABEL: Record<string, 'templateInvite' | 'templateFormReceived' | 'templateAccepted'> = {
  academy_invite: 'templateInvite',
  academy_form_received: 'templateFormReceived',
  academy_accepted: 'templateAccepted',
  academy_approved: 'templateAccepted',
};

type StatusKey =
  | 'statusDelivered' | 'statusSent' | 'statusDelayed' | 'statusBounced'
  | 'statusComplained' | 'statusRefused' | 'statusFailed' | 'statusSkipped';

/** What happened to it, as far as anyone knows. `sent` is only "Resend took it";
 *  the webhook is what promotes it to delivered or bounced. */
const STATUS: Record<string, { label: StatusKey; tone: 'ok' | 'bad' | 'wait' }> = {
  delivered: { label: 'statusDelivered', tone: 'ok' },
  sent: { label: 'statusSent', tone: 'wait' },
  delayed: { label: 'statusDelayed', tone: 'wait' },
  bounced: { label: 'statusBounced', tone: 'bad' },
  complained: { label: 'statusComplained', tone: 'bad' },
  refused: { label: 'statusRefused', tone: 'bad' },
  failed: { label: 'statusFailed', tone: 'bad' },
  skipped: { label: 'statusSkipped', tone: 'bad' },
};

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
}

export function EmailHistory({ emails }: { emails: CandidateEmail[] }) {
  const t = useTranslations('admitSheets');
  if (!emails.length) return null;
  return (
    <div className="mt-5">
      <h3 className="mb-1.5 text-xs font-bold text-ink-500">{t('emailsTitle')}</h3>
      <ul className="divide-y divide-page rounded-card bg-page">
        {emails.map(e => {
          const known = STATUS[e.status];
          const s = known ? { label: t(known.label), tone: known.tone } : { label: e.status, tone: 'wait' as const };
          const template = TEMPLATE_LABEL[e.template];
          return (
            <li key={e.id} className="flex min-h-[44px] items-center justify-between gap-2 px-3.5 py-2 text-sm">
              <span className="min-w-0 truncate text-ink-700" dir="auto">
                {template ? t(template) : e.template}
                <span className="text-xs text-ink-400"> · <bdi dir="ltr">{when(e.createdAt)}</bdi></span>
              </span>
              <span
                title={e.error ?? undefined}
                className={cn(
                  'shrink-0 text-xs font-bold',
                  s.tone === 'ok' ? 'text-accent-600' : s.tone === 'bad' ? 'text-accent-red-ink' : 'text-ink-400',
                )}
              >
                {s.label}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

async function patchCandidate(body: Record<string, unknown>) {
  const res = await fetch('/api/academy/candidates', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(await apiHeaders()) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json };
}

/** The mail, rendered. Sandboxed with no permissions: it is our own html, but
 *  nothing in a preview should be able to run or navigate. */
function MailPreview({ html, to }: { html: string | null; to: string | null }) {
  const t = useTranslations('admitSheets');
  return (
    <div className="mt-3 overflow-hidden rounded-card border border-page bg-page">
      <div className="px-3 py-2 text-xs text-ink-500" dir="auto">
        {t('mailTo')} {to ? <bdi dir="ltr">{to}</bdi> : <span className="text-accent-red-ink">{t('noEmailOnCard')}</span>}
      </div>
      {html
        ? <iframe title={t('previewTitle')} sandbox="" srcDoc={html} className="block h-[380px] w-full bg-white" />
        : <LoadingBlock />}
    </div>
  );
}

function sendError(t: T, json: any, fallback: string): string {
  if (json?.code === 'needs-126') return t('needsMigration126');
  if (json?.code === 'no_schema') return t('oneCoachUntilUpdate');
  if (json?.code === 'email_mismatch') return t('emailsDiffer');
  if (json?.code === 'email_changed') return t('emailChanged');
  if (json?.code === 'email_in_use') return t('emailInUse');
  if (json?.error === 'email-not-allowed') return t('emailNotAllowed');
  if (json?.email && json.email.ok === false) return t('emailNotSent', { reason: json.email.reason });
  return json?.error || fallback;
}

export function InviteSheet({
  open, onOpenChange, candidateId, candidateName, onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  candidateId: string;
  candidateName: string;
  onDone: () => void;
}) {
  const t = useTranslations('admitSheets');
  const [note, setNote] = useState('');
  const [previewNote, setPreviewNote] = useState('');
  const [preview, setPreview] = useState<{ html: string; to: string | null } | null>(null);
  const [busy, setBusy] = useState<'send' | 'copy' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);

  useEffect(() => { if (open) { setNote(''); setPreviewNote(''); setMessage(null); setLink(null); } }, [open, candidateId]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreview(null);
    void patchCandidate({ id: candidateId, action: 'invite', preview: true, note: previewNote }).then(({ ok, json }) => {
      if (live && ok) setPreview({ html: json.html, to: json.to ?? null });
    });
    return () => { live = false; };
  }, [open, candidateId, previewNote]);

  async function run(send: boolean) {
    setBusy(send ? 'send' : 'copy');
    setMessage(null);
    try {
      const { ok, json } = await patchCandidate({ id: candidateId, action: 'invite', send, note });
      if (!ok || (send && json.email?.ok === false)) {
        setMessage({ ok: false, text: sendError(t, json, t('sendFailed')) });
        if (ok) onDone();
        return;
      }
      if (!send) {
        setLink(json.url);
        try {
          await navigator.clipboard.writeText(json.url);
          setMessage({ ok: true, text: t('linkCopied') });
        } catch {
          setMessage({ ok: true, text: t('copyLinkFromHere') });
        }
      } else {
        setMessage({ ok: true, text: t('inviteSent') });
      }
      onDone();
    } catch {
      setMessage({ ok: false, text: t('sendFailed') });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('inviteTitle', { name: candidateName })}>
      <div className="px-4 pb-6">
        <p className="text-xs text-ink-500" dir="auto">
          {t('inviteHint')}
        </p>
        <label className="mt-3 block">
          <span className="mb-1 block text-xs font-semibold text-ink-500">{t('personalNote')}</span>
          <textarea
            value={note}
            onChange={e => setNote(e.target.value)}
            onBlur={() => setPreviewNote(note)}
            rows={2}
            maxLength={500}
            placeholder={t('notePlaceholder')}
            className="w-full rounded-card bg-page px-3 py-2.5 text-[16px] text-ink-900 placeholder:text-ink-400"
            dir="auto"
          />
        </label>

        <MailPreview html={preview?.html ?? null} to={preview?.to ?? null} />

        {message && (
          <p className={cn('mt-3 text-sm', message.ok ? 'text-accent-600' : 'text-accent-red-ink')} dir="auto">
            {message.text}
          </p>
        )}
        {link && (
          <p className="mt-1 select-all break-all rounded-card bg-page px-3 py-2 text-xs text-ink-700">
            <bdi dir="ltr">{link}</bdi>
          </p>
        )}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => void run(true)}
            disabled={!!busy || !preview?.to}
            className="flex flex-[2] min-h-[48px] items-center justify-center gap-1.5 rounded-card bg-brand-600 text-sm font-bold text-white disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            {busy === 'send' ? t('sending') : t('sendByEmail')}
          </button>
          <button
            type="button"
            onClick={() => void run(false)}
            disabled={!!busy}
            className="flex flex-1 min-h-[48px] items-center justify-center gap-1.5 rounded-card bg-page text-sm font-bold text-ink-700 disabled:opacity-50"
          >
            <Copy className="h-4 w-4" />
            {busy === 'copy' ? '…' : t('copyLink')}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export function AcceptSheet({
  open, onOpenChange, candidateId, candidateName, coaches, isManager, myId, linked, multiCoach, presetCoachIds, onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  candidateId: string;
  candidateName: string;
  coaches: FunnelCoach[];
  isManager: boolean;
  myId: string | null;
  /** No athlete row means nothing to let in yet; the sheet says what to do instead. */
  linked: boolean;
  /** `false` before migration 135: one coach. Unknown (the funnel) = the server says. */
  multiCoach?: boolean;
  /** Coaches already chosen for this trainee (an existing trainee's card): the sheet starts there. */
  presetCoachIds?: string[];
  onDone: () => void;
}) {
  const t = useTranslations('admitSheets');
  const locale = useLocale();
  // "שיבוץ מאמנים" at the door: one coach or several, all equal (migration 135).
  const [coachIds, setCoachIds] = useState<string[]>(myId ? [myId] : []);
  const [preview, setPreview] = useState<{ html: string; to: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const previewKey = coachIds.join(',');
  // The card's address and the account's, when they differ: one of them is confirmed before the accept.
  const [emails, setEmails] = useState<{ cardEmail: string; accountEmail: string } | null>(null);
  const [confirmed, setConfirmed] = useState('');

  // The default is set once per opening. Not on every `coaches` change: the
  // funnel reloads its payload after the accept (onDone), and re-defaulting then
  // wiped the coaches just picked off the sheet that reports the accept.
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (!open) { seeded.current = null; return; }
    if (seeded.current === candidateId || !coaches.length) return;
    seeded.current = candidateId;
    setMessage(null);
    setEmails(null);
    setConfirmed('');
    const preset = (presetCoachIds ?? []).filter(id => coaches.some(c => c.id === id));
    const mine = coaches.find(c => c.id === myId);
    setCoachIds(preset.length ? preset : mine ? [mine.id] : [coaches[0].id]);
  }, [open, candidateId, coaches, myId, presetCoachIds]);

  useEffect(() => {
    if (!open || !linked || !previewKey) return;
    let live = true;
    setPreview(null);
    void patchCandidate({ id: candidateId, action: 'accept', preview: true, coachIds: previewKey.split(','), ...(confirmed ? { confirmedEmail: confirmed } : {}) }).then(({ ok, json }) => {
      if (!live) return;
      if (ok) { setPreview({ html: json.html, to: json.to ?? null }); setEmails(json.emailChoice ?? null); }
      else setMessage({ ok: false, text: json?.error || t('prepareMailFailed') });
    });
    return () => { live = false; };
  }, [open, candidateId, previewKey, linked, confirmed, t]);

  async function accept() {
    setBusy(true);
    setMessage(null);
    try {
      const { ok, json } = await patchCandidate({ id: candidateId, action: 'accept', coachIds, ...(confirmed ? { confirmedEmail: confirmed } : {}) });
      if (!ok && (json?.code === 'email_mismatch' || json?.code === 'email_changed')) {
        setConfirmed('');
        setEmails(json.code === 'email_mismatch' ? { cardEmail: json.cardEmail, accountEmail: json.accountEmail } : null);
        // The question itself says it.
        if (json.code === 'email_mismatch') return;
      }
      if (!ok) { setMessage({ ok: false, text: sendError(t, json, t('acceptFailed')) }); return; }
      onDone();
      const again = json.signInEmailChanged ? ` ${t('signInAgain')}` : '';
      if (json.email && json.email.ok === false) {
        setMessage({ ok: false, text: t('acceptedEmailFailed', { reason: json.email.reason }) + again });
        return;
      }
      setMessage({ ok: true, text: t('acceptedWith', { coach: json.coachName }) + (again && `.${again}`) });
    } catch {
      setMessage({ ok: false, text: t('acceptFailed') });
    } finally {
      setBusy(false);
    }
  }

  const pickerCoaches = coaches.map(c => ({ coachId: c.id, coachName: c.id === myId ? t('coachMe', { name: c.name }) : c.name, trainees: c.trainees }));
  const chosen = coachIds.map(id => coaches.find(c => c.id === id)?.name || '').filter(Boolean);
  const names = locale === 'he' ? joinHebrewList(chosen) : new Intl.ListFormat(locale, { type: 'conjunction' }).format(chosen);

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('acceptTitle', { name: candidateName })}>
      <div className="px-4 pb-6">
        {!linked ? (
          <p className="rounded-card bg-page px-3 py-3 text-sm text-ink-700" dir="auto">
            {t('notLinked')}
          </p>
        ) : (
          <>
            <p className="mb-1.5 px-1 text-xs font-semibold text-ink-500">{t('assignCoaches')}</p>
            {isManager ? (
              <CoachesPicker
                coaches={pickerCoaches}
                value={coachIds}
                onChange={setCoachIds}
                sets={[[]]}
                multi={multiCoach !== false}
                showLoad={coaches.some(c => typeof c.trainees === 'number')}
              />
            ) : (
              <p className="rounded-card bg-page px-3 py-3 text-sm text-ink-700" dir="auto">{names || t('noCoach')}</p>
            )}
            <p className="mt-2 text-xs text-ink-500" dir="auto">
              {t('acceptHint')}
            </p>
            {emails && (
              <fieldset className="mt-3 rounded-card bg-page px-3 py-3">
                <legend className="sr-only">{t('emailsDiffer')}</legend>
                <p className="text-sm font-bold text-ink-900" dir="auto">{t('emailsDiffer')}</p>
                {([['emailOnCard', emails.cardEmail], ['emailOnAccount', emails.accountEmail]] as const).map(([label, email]) => (
                  <label key={label} className="mt-2 flex min-h-[44px] items-center gap-2.5 text-sm text-ink-700">
                    <input type="radio" name="confirmed-email" className="h-5 w-5 shrink-0" checked={confirmed === email} disabled={busy || message?.ok === true} onChange={() => { setMessage(null); setConfirmed(email); }} />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-ink-500">{t(label)}</span>
                      <bdi dir="ltr" className="block break-all">{email}</bdi>
                    </span>
                  </label>
                ))}
                <p className="mt-2 text-xs text-ink-500" dir="auto">{t('emailChoiceHint')}</p>
              </fieldset>
            )}
            {(!emails || confirmed) && <MailPreview html={preview?.html ?? null} to={preview?.to ?? null} />}
          </>
        )}

        {message && (
          <p className={cn('mt-3 flex items-center gap-1.5 text-sm', message.ok ? 'text-accent-600' : 'text-accent-red-ink')} dir="auto" role={message.ok ? 'status' : 'alert'}>
            {message.ok && <Check className="h-4 w-4" />}
            {message.text}
          </p>
        )}

        {linked && (
          <button
            type="button"
            onClick={() => void accept()}
            disabled={busy || !coachIds.length || (!!emails && !confirmed) || message?.ok === true}
            className="mt-4 flex w-full min-h-[48px] items-center justify-center gap-1.5 rounded-card bg-brand-600 text-sm font-bold text-white disabled:opacity-50"
          >
            {busy ? t('sending') : coachIds.length > 1 ? t('acceptAndSendMany', { count: coachIds.length }) : t('acceptAndSend')}
          </button>
        )}
      </div>
    </Sheet>
  );
}
