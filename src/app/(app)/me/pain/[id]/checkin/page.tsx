'use client';

import { use } from 'react';
import { OwnPainReport } from '@/components/pain/OwnPainReport';

/** What the "how is it now?" push opens (lib/feedback/followups-server.ts): the same report, the question first. */
export default function OwnPainCheckinPage({ params }: { params: Promise<{ id: string }> }) {
  return <OwnPainReport id={use(params).id} askFirst />;
}
