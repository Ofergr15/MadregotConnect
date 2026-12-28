import { useTranslations } from 'next-intl';
import { JourneyHero, JourneyScreen } from '@/components/onboarding/journey-ui';

/** U21 while it takes nobody: the words of the app's own closed page, and no field. */
export function U21Closed() {
  const t = useTranslations('u21Contact');
  return <JourneyScreen testId="u21-closed" hero={<JourneyHero compact title="U21" subtitle={t('notOpen')} />} />;
}
