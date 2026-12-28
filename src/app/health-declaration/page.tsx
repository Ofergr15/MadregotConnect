'use client';

// The club's health declaration (switch `health_declaration`). The words and the questions come from the server
// (src/content/health-declaration.json), so this page holds none of them. Off or not written yet: it says there is
// nothing to sign. Outside the signed-in shell on purpose: the link opens the declaration and nothing on top of it.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { SignaturePad } from './SignaturePad';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';

interface Shown { text: string; textYes: string | null; questions: Array<{ id: string; lead: string | null; text: string }>; afterYes: string | null; confirm: string }
interface Own {
  status: 'missing' | 'valid' | 'in_review' | 'expired';
  validUntil: string | null;
  askedAgain: boolean;
  version: number;
  hash: string;
  hashYes: string | null;
  declaration: Shown;
  signed: { version: number; name: string; at: string; text: string; answers: Array<{ id: string; text: string; yes: boolean }> } | null;
}
type Phase = 'loading' | 'off' | 'signIn' | 'birthDate' | 'failed' | 'ready';

const dayOf = (iso: string, locale: string) =>
  new Date(iso).toLocaleDateString(locale === 'en' ? 'en-GB' : 'he-IL', { timeZone: 'Asia/Jerusalem' });

export default function HealthDeclarationPage() {
  const t = useTranslations('healthDeclaration');
  const locale = useLocale() === 'en' ? 'en' : 'he';
  const [phase, setPhase] = useState<Phase>('loading');
  const [own, setOwn] = useState<Own | null>(null);
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [name, setName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [drawn, setDrawn] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  // One for each form that is filled in: a second send of the same one is the same signature.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/health-declaration?locale=${locale}`, { headers: await bearerHeaders(false), cache: 'no-store' });
      if (res.status === 401) return setPhase('signIn');
      if (res.status === 403 || res.status === 404 || res.status === 503) return setPhase('off');
      if (!res.ok) return setPhase('failed');
      const body = (await res.json()) as Own | { status: 'birth_date_missing' };
      if (body.status === 'birth_date_missing') return setPhase('birthDate');
      setOwn(body);
      setPhase('ready');
    } catch {
      setPhase('failed');
    }
  }, [locale]);

  useEffect(() => { void load(); }, [load]);

  const complete = !!own && agreed && !!drawn && name.trim().length >= 2 && own.declaration.questions.every((q) => typeof answers[q.id] === 'boolean');

  const yes = !!own && own.declaration.questions.some((q) => answers[q.id] === true);

  const submit = async () => {
    if (!own || !complete || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch('/api/health-declaration', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ requestId, version: own.version, hash: yes ? own.hashYes : own.hash, locale, name: name.trim(), agreed, answers, signature: drawn }),
      });
      if (res.ok) {
        setOwn((await res.json()) as Own);
        setAgain(false);
        setDrawn(null);
        setAnswers({});
        setAgreed(false);
        setRequestId(crypto.randomUUID());
      } else if (res.status === 409) {
        setAnswers({});
        setAgreed(false);
        await load();
        setNotice(t('changed'));
      } else {
        setNotice(t('saveFailed'));
      }
    } catch {
      setNotice(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const done = !!own && !again && (own.status === 'valid' || own.status === 'in_review') && !!own.signed;

  return (
    <main className="ph-no-capture mx-auto min-h-[100dvh] max-w-xl px-4 py-8 text-ink-900">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-[22px] font-extrabold">{t('title')}</h1>
        <LocaleSwitcher />
      </div>
      {phase === 'loading' && <p role="status">{t('loading')}</p>}
      {phase === 'off' && <p>{t('off')}</p>}
      {phase === 'failed' && (
        <div>
          <p role="alert">{t('failed')}</p>
          <button type="button" onClick={() => { setPhase('loading'); void load(); }} className="mt-3 min-h-11 underline">{t('retry')}</button>
        </div>
      )}
      {phase === 'birthDate' && (
        <div>
          <p>{t('birthDateFirst')}</p>
          <Link href="/dashboard/profile?tab=personalInfo&focus=birthDate" className="mt-3 flex min-h-11 items-center underline">{t('toProfile')}</Link>
        </div>
      )}
      {phase === 'signIn' && (
        <div>
          <p>{t('signIn')}</p>
          <Link href="/welcome" className="mt-4 flex min-h-12 items-center justify-center rounded-xl bg-ink-900 px-4 font-bold text-white">{t('signInButton')}</Link>
        </div>
      )}
      {phase === 'ready' && own && done && own.signed && (
        <section>
          <p role="status" className="font-bold">{t('signedAt', { date: dayOf(own.signed.at, locale) })}</p>
          <p className="mt-1">{t('signedBy', { name: own.signed.name })}</p>
          {own.validUntil && <p className="mt-1">{t('validUntil', { date: dayOf(`${own.validUntil}T12:00:00Z`, locale) })}</p>}
          {own.status === 'in_review' && own.declaration.afterYes && <p className="mt-4 whitespace-pre-line">{own.declaration.afterYes}</p>}
          <h2 className="mt-6 font-bold">{t('readSigned')}</h2>
          <p className="mt-2 whitespace-pre-line leading-relaxed">{own.signed.text}</p>
          {own.signed.answers.length > 0 && (
            <>
              <h2 className="mt-6 font-bold">{t('yourAnswers')}</h2>
              <ul className="mt-2">
                {own.signed.answers.map((a) => <li key={a.id} className="mt-1">{a.text} <b>{a.yes ? t('yes') : t('no')}</b></li>)}
              </ul>
            </>
          )}
          <button type="button" onClick={() => setAgain(true)} className="mt-6 min-h-11 underline">{t('renew')}</button>
        </section>
      )}
      {phase === 'ready' && own && !done && (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {own.status === 'expired' ? <p className="mb-4 font-bold">{t('expired')}</p> : own.askedAgain && <p className="mb-4 font-bold">{t('again')}</p>}
          <p className="mb-4 text-[14px] text-ink-700">{t('private')}</p>
          {own.declaration.questions.map((q) => (
            <fieldset key={q.id} className="mt-5">
              <legend>{q.lead ? `${q.lead} ${q.text}` : q.text}</legend>
              <div className="mt-2 flex gap-6">
                {[true, false].map((v) => (
                  <label key={String(v)} className="flex min-h-11 items-center gap-2">
                    <input type="radio" name={q.id} checked={answers[q.id] === v} onChange={() => setAnswers((a) => ({ ...a, [q.id]: v }))} />
                    {v ? t('yes') : t('no')}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          {yes && own.declaration.afterYes && <p className="mt-5 whitespace-pre-line rounded-xl border border-ink-300 p-3">{own.declaration.afterYes}</p>}
          <p className="mt-6 whitespace-pre-line leading-relaxed">{(yes && own.declaration.textYes) || own.declaration.text}</p>
          <label className="mt-6 flex min-h-11 items-start gap-3">
            <input type="checkbox" className="mt-1" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span className="whitespace-pre-line">{own.declaration.confirm}</span>
          </label>
          <label className="mt-4 block">
            {t('name')}
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" className="mt-1 block min-h-12 w-full rounded-xl border border-ink-300 bg-white px-3 text-[16px]" />
          </label>
          <SignaturePad label={t('signature')} clear={t('clear')} onChange={setDrawn} />
          {notice && <p role="alert" className="mt-4">{notice}</p>}
          <button type="submit" disabled={!complete || saving} className="mt-6 min-h-12 w-full rounded-xl bg-ink-900 px-4 font-bold text-white disabled:opacity-40">
            {saving ? t('saving') : t('submit')}
          </button>
        </form>
      )}
    </main>
  );
}
