'use client';

import { ChevronDown, ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LandingPhoto } from './LandingPhoto';
import { LINKS } from './links';

const VALUES = ['excellence', 'team', 'professional', 'innovation', 'inspiration'] as const;
// Brand names are written the same in both languages; only the field is translated.
const PARTNERS = [
  ['HOKA', 'partnerShoes'], ['Podium', 'partnerNutrition'],
  ['Physyou TLV', 'partnerPhysio'], ['LIFT', 'partnerGym'],
] as const;

function Partners() {
  const t = useTranslations('landing');
  return (
    <ul className="four partners">
      {PARTNERS.map(([name, field]) => <li key={name}><b><bdi>{name}</bdi></b><small>{t(field)}</small></li>)}
    </ul>
  );
}

/** How it started and grew. Only facts the club has given: more points go here. */
export function Milestones() {
  const t = useTranslations('landing');
  return (
    <ol className="miles">
      <li><b>2022</b><p>{t('aboutFounded')}</p></li>
      <li><b>{t('proofValenciaTitle')}</b><p>{t('proofValenciaText')}</p></li>
      <li><b>2027</b><p>{t('mile2027')}</p></li>
    </ol>
  );
}

/** A phone gets the long sections as one closed row at the end; the wide sections are hidden there. */
function PhoneMore() {
  const t = useTranslations('landing');
  return (
    <details className="fold">
      <summary>{t('aboutTitle')}<ChevronDown aria-hidden="true" /></summary>
      <div className="open">
        <Milestones />
        <p><b>{t('visionTitle')}.</b> {t('visionText')}</p>
        <p><b>{t('valuesTitle')}.</b> {VALUES.map((v) => t(`${v}Title`)).join(', ')}.</p>
        <p><b>{t('coachName')}, {t('headCoach')}.</b> {t('seniorCoach')}</p>
        <Partners />
        <a className="link" href={LINKS.business}><bdi>{t('businessName')}</bdi></a>
      </div>
    </details>
  );
}

export function Values() {
  const t = useTranslations('landing');
  return (
    <section className="values">
      <h2>{t('valuesTitle')}</h2>
      <ul className="wall">
        {VALUES.map((v) => <li key={v}><div><LandingPhoto name={v} /></div><b>{t(`${v}Title`)}</b></li>)}
      </ul>
    </section>
  );
}

export function LandingSections() {
  const t = useTranslations('landing');
  return (
    <>
      <PhoneMore />

      <section className="support">
        <h2>{t('academySupport')}</h2>
        <Partners />
      </section>

      <section id="business" className="end">
        <div><h2><bdi>{t('businessName')}</bdi></h2><p className="lead">{t('businessLead')}</p></div>
        <a className="link" href={LINKS.business}>{t('contactUs')}<ChevronLeft aria-hidden="true" /></a>
      </section>
    </>
  );
}
