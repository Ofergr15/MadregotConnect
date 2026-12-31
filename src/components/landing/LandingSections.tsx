'use client';

import { useState } from 'react';
import { ChevronDown, ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FlipCard } from './FlipCard';
import { LandingPhoto } from './LandingPhoto';
import { LINKS } from './links';

const VALUES = ['excellence', 'team', 'professional', 'innovation', 'inspiration'] as const;
const PACKS = [['1', '2:27–2:29'], ['2', '2:32–2:34'], ['3', '2:38–2:39'], ['4', '2:48–2:49']] as const;
const WAYS = ['teams', 'online', 'u21'] as const;
// Brand names are written the same in both languages; only the field is translated.
const PARTNERS = [
  ['HOKA', 'partnerShoes'], ['Podium', 'partnerNutrition'],
  ['Physyou TLV', 'partnerPhysio'], ['LIFT', 'partnerGym'],
] as const;

function Coach({ text }: { text: string }) {
  const t = useTranslations('landing');
  return (
    <div className="coach"><span>{t('headCoach')}</span><b>{t('coachName')}</b><p>{text}</p></div>
  );
}

function Partners() {
  const t = useTranslations('landing');
  return (
    <ul className="partners">
      {PARTNERS.map(([name, field]) => <li key={name}><b><bdi>{name}</bdi></b><small>{t(field)}</small></li>)}
    </ul>
  );
}

function BusinessRows() {
  const t = useTranslations('landing');
  return <ul className="rows">{(['businessRow1', 'businessRow2', 'businessRow3'] as const).map((k) => <li key={k}>{t(k)}</li>)}</ul>;
}

/** A row that opens in place. The shared name lets the browser keep one open at a time. */
function Fold({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <details name="landing-more">
      <summary><span><b><bdi>{title}</bdi></b>{note && <small>{note}</small>}</span><ChevronDown aria-hidden="true" /></summary>
      <div className="open">{children}</div>
    </details>
  );
}

/** A phone gets the long sections as four closed rows; the wide sections are hidden there. */
function PhoneMore() {
  const t = useTranslations('landing');
  return (
    <section className="folds">
      <Fold title={t('aboutTitle')}>
        <p>{t('aboutFounded')}</p>
        <p><b>{t('visionTitle')}:</b> {t('visionLead')}</p>
        <p>{t('visionText')}</p>
        <p><b>{t('proofValenciaTitle')}:</b> {t('proofValenciaText')}</p>
      </Fold>
      <Fold title={t('coachName')} note={t('headCoach')}>
        <p>{t('seniorCoach')}</p>
        <p>{t('academyCoach')}</p>
      </Fold>
      <Fold title={t('academySupport')} note={t('partnersTitle')}><Partners /></Fold>
      <Fold title={t('businessName')} note={t('businessLead')}>
        <BusinessRows />
        <a className="btn" href={LINKS.business}>{t('contactUs')}</a>
      </Fold>
    </section>
  );
}

export function LandingSections() {
  const t = useTranslations('landing');
  const [turned, setTurned] = useState<string | null>(null);
  const turn = (id: string) => ({
    open: turned === id,
    onOpenChange: (open: boolean) => setTurned((now) => (open ? id : now === id ? null : now)),
  });
  return (
    <>
      <section className="about">
        <div><h2>{t('aboutTitle')}</h2><p className="lead">{t('aboutFounded')}</p></div>
        <div><h2>{t('visionTitle')}</h2><p className="who">{t('visionLead')}</p><p className="lead">{t('visionText')}</p></div>
      </section>

      <section>
        <div className="head"><h2>{t('valuesTitle')}</h2><span>{t('valuesHint')}</span></div>
        <div className="wall">
          {VALUES.map((v) => (
            <FlipCard key={v} photo={v} title={t(`${v}Title`)} {...turn(v)}>
              <p>{t(`${v}Text`)}</p>
              <img className="stamp" src="/images/landing/logo.png" alt="" loading="lazy" />
            </FlipCard>
          ))}
        </div>
      </section>

      <PhoneMore />

      <section id="senior" className="split">
        <div className="ph"><LandingPhoto name="senior" /></div>
        <div className="tx">
          <h2>{t('seniorName')}</h2>
          <p className="lead">{t('seniorLead')}</p>
          <ul className="packs">
            {PACKS.map(([n, time]) => <li key={n}><span>{t('pack', { n })}</span><bdi dir="ltr">{time}</bdi></li>)}
          </ul>
          <div className="proof"><b>{t('proofValenciaTitle')}</b><p>{t('proofValenciaText')}</p></div>
          <Coach text={t('seniorCoach')} />
          <ul className="rows"><li>{t('seniorPlan')}</li><li>{t('seniorSupport')}</li></ul>
          <a className="btn" href={LINKS.club}>{t('detailsAndSignup')}</a>
        </div>
      </section>

      <section id="academy" className="split rev">
        <div className="ph"><LandingPhoto name="academy" /></div>
        <div className="tx">
          <h2>{t('academyName')}</h2>
          <Coach text={t('academyCoach')} />
          <p className="lead">{t('academyLead')}</p>
          <div>
            {WAYS.map((k) => (
              <a key={k} className="way" href={LINKS[k]}>
                <h3><bdi>{t(`${k}Name`)}</bdi></h3>
                <p>{t(`${k}Text`)}</p>
                <ChevronLeft aria-hidden="true" />
              </a>
            ))}
          </div>
          <div><h3>{t('academySupport')}</h3><p className="under">{t('partnersTitle')}</p></div>
          <Partners />
        </div>
      </section>

      <section id="business">
        <div className="band">
          <div>
            <h2><bdi>{t('businessName')}</bdi></h2>
            <p className="lead">{t('businessLead')}</p>
          </div>
          <BusinessRows />
          <a className="btn" href={LINKS.business}>{t('contactUs')}</a>
        </div>
      </section>
    </>
  );
}
