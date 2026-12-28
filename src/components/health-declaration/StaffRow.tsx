'use client';

import { HeartPulse } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { InsetRow, InsetSection } from '@/components/ui';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { readsSomebodysAnswers } from '@/lib/health-declaration/rules';
import { isPreviewing } from '@/lib/impersonation';
import { isViewingPerson } from '@/lib/view-as-person';

/**
 * The management area's door to /health-declaration/staff. The same line the page's own route draws
 * (`readsSomebodysAnswers`): an admin, the academy manager and an academy coach, not a club coach, and not while viewing as somebody.
 * Nothing while `health_declaration` is off or not read. `section`: a card of its own, where the row has no neighbours.
 */
export function HealthDeclarationStaffRow({ section }: { section?: boolean }) {
  const t = useTranslations('healthDeclaration');
  const on = useFeature('health_declaration');
  const { data: me } = useApi<{ role?: string; roles?: string[]; isSuper?: boolean }>(on ? '/api/auth/me' : null);
  if (!on || !me || isPreviewing() || isViewingPerson() || !readsSomebodysAnswers({ ...me, isSuperUser: me.isSuper })) return null;
  const row = <InsetRow icon={HeartPulse} iconBg="bg-accent-red" label={t('staffTitle')} sublabel={t('staffRowHint')} href="/health-declaration/staff" />;
  return section ? <InsetSection>{row}</InsetSection> : row;
}
