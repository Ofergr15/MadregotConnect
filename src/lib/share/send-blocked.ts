'use client';

import { useEffect } from 'react';
import { announceReadOnly, useViewAsReadOnly } from '@/lib/view-as-person';

/** While viewing as somebody, their pictures are not sent: the share screen says "read-only" and closes. */
export function useSendBlocked(onClose: () => void): boolean {
  const viewing = useViewAsReadOnly();
  useEffect(() => {
    if (!viewing) return;
    announceReadOnly();
    onClose();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the screen opens
  }, [viewing]);
  return viewing;
}
