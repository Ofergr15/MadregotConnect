import { Suspense } from 'react';
import { WeekEditor } from '@/components/web-admin/WeekEditor';

export default function MadregotAdminWorkoutsPage() {
  return (
    <Suspense>
      <WeekEditor />
    </Suspense>
  );
}
