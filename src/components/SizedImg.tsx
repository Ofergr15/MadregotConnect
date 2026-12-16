'use client';

import { useState } from 'react';
import { displayImageUrl } from '@/lib/images/variants';

type Props = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'srcSet'> & {
  src: string;
  /** The drawn width in CSS px. Picks the copy to download (lib/images/variants.ts). */
  px: number;
};

/**
 * An `<img>` that downloads a copy near the size it is drawn at, not the original
 * (a 4032 px phone photo in a 34 px circle). If the small copy fails — a format the
 * optimizer can't read, its quota, a missing variant — the original is tried once
 * before the caller's own `onError` runs, so a thumbnail problem never costs the photo.
 */
export function SizedImg({ src, px, alt = '', onError, ...rest }: Props) {
  // The URL whose small copy failed; keyed by URL so a new photo starts over.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const small = displayImageUrl(src, px) ?? src;
  const current = failedSrc === src ? src : small;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...rest}
      src={current}
      alt={alt}
      onError={(e) => {
        if (current !== src) setFailedSrc(src);
        else onError?.(e);
      }}
    />
  );
}
