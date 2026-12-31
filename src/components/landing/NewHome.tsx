'use client';

import { useTranslations } from 'next-intl';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';
import { LandingPhoto } from './LandingPhoto';
import { LandingSections } from './LandingSections';
import { LINKS } from './links';
import { PHOTOS } from './photos';
import './landing.css';

const LOGO = '/images/landing/logo.png';

/** On `/` the sign-in opens over the page (onSignIn); on /new-home it goes to `/?signin=1`. */
export function NewHome({ onSignIn }: { onSignIn?: () => void }) {
  const t = useTranslations('landing');
  const signIn = (e: React.MouseEvent) => {
    if (!onSignIn) return;
    e.preventDefault();
    onSignIn();
  };
  return (
    <div className="lp">
      <header>
        <a className="home" href="#top"><img className="logo" src={LOGO} alt={t('madregot')} /></a>
        <nav>
          <LocaleSwitcher />
          <a href={LINKS.signIn} onClick={signIn}>{t('signIn')}</a>
        </nav>
      </header>
      <main id="top">
        <section className="hero">
          <div className="ph">
            <picture>
              <source media="(max-width: 760px)" srcSet={PHOTOS.heroPhone.src} />
              <img src={PHOTOS.hero.src} alt={t('heroAlt')} fetchPriority="high" />
            </picture>
          </div>
          <div className="say">
            <h1>Train like professionals.<br />Live real life.</h1>
            <a className="btn" href="#activity">{t('chooseTrack')}</a>
          </div>
        </section>
        <LandingSections />
        <section className="end">
          <div className="strip">
            <LandingPhoto name="end1" /><LandingPhoto name="end2" /><LandingPhoto name="end3" />
          </div>
          <div className="go">
            <h2>{t('readyToRun')}</h2>
            <a className="btn" href="#activity">{t('chooseTrack')}</a>
            <a className="link" href={LINKS.signIn} onClick={signIn}>{t('alreadyMember')}</a>
          </div>
        </section>
      </main>
      <footer>
        <img src={LOGO} alt="" />
        <span>{t('photosBy')} <a href="https://www.nofar-shayman.com/" target="_blank" rel="noopener noreferrer"><bdi>Nofar Shayman</bdi></a></span>
      </footer>
    </div>
  );
}
