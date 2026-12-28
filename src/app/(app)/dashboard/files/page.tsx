'use client';

import { useApi } from '@/lib/api';
import { mayOpenControlRoom, type StaffGateMe } from '@/lib/auth/staff-pages';
import { FileLibrary } from '@/components/file-library/FileLibrary';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { LoadError, Spinner } from '@/components/ui';

/**
 * /dashboard/files: the club's file library (item 136, `file_library`). Admins only, a coach too is told so; the routes decide
 * on their own (403), this only keeps the page from asking for what the account may not read.
 */
export default function FilesPage() {
  const { data: me, error, mutate } = useApi<StaffGateMe>('/api/auth/me');
  const allowed = mayOpenControlRoom(me);
  if (allowed === undefined && error) return <LoadError onRetry={() => { void mutate(); }} />;
  if (allowed === undefined) return <div className="mt-20 flex justify-center"><Spinner size={32} /></div>;
  if (!allowed) return <StaffOnlyNotice scope="admin" />;
  return <FileLibrary />;
}
