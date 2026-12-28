'use client';

import { useApi } from '@/lib/api';
import { mayOpenControlRoom, type StaffGateMe } from '@/lib/auth/staff-pages';
import { ClubSponsors } from '@/components/sponsors/ClubSponsors';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { LoadError, Spinner } from '@/components/ui';

/** /dashboard/sponsors: the club's sponsors (item 138, `club_sponsors`). Admins only; the routes decide on their own (403), this only keeps the page from asking. */
export default function SponsorsPage() {
  const { data: me, error, mutate } = useApi<StaffGateMe>('/api/auth/me');
  const allowed = mayOpenControlRoom(me);
  if (allowed === undefined && error) return <LoadError onRetry={() => { void mutate(); }} />;
  if (allowed === undefined) return <div className="mt-20 flex justify-center"><Spinner size={32} /></div>;
  if (!allowed) return <StaffOnlyNotice scope="admin" />;
  return <ClubSponsors />;
}
