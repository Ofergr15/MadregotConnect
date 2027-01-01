'use client';

import { use } from 'react';
import { OwnPainReport } from '@/components/pain/OwnPainReport';

/** What the push about a coach's answer to a pain report opens (api/pain-reports/[id]/reply). */
export default function OwnPainPage({ params }: { params: Promise<{ id: string }> }) {
  return <OwnPainReport id={use(params).id} />;
}
