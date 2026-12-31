'use client';

import { useState } from 'react';
import { ChevronDown, ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FlipCard } from './FlipCard';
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

/** A phone gets the long sections as one closed row at the end; the wide sections are hidden there. */
function PhoneMore() {
  const t = useTranslations('landing');
  return (
    <details className="fold">
      <summary>{t('aboutTitle')}<ChevronDown aria-hidden="true" /></summary>
      <div className="open">
        <p>{t('aboutFounded')}</p>
        <p>{t('visionText')}</p>
        <p><b>{t('coachName')}, {t('headCoach')}.</b> {t('seniorCoach')}</p>
        <Partners />
        <a className="link" href={LINKS.business}><bdi>{t('businessName')}</bdi></a>
      </div>
    </details>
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
      <section className="values">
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
