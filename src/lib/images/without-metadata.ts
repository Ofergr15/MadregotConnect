import sharp from 'sharp';

/** As the smaller copies are read (variants-server.ts): a small flaw in the file is no reason to refuse the photo. */
const READ = { failOn: 'error' } as const;

/**
 * A photo without what the camera wrote beside the picture (place, time, device). A file that carries nothing is returned as it
 * is, byte for byte. One that does is drawn again, turned the right way up first. Null = the file could not be read or drawn
 * again (HEIC from a phone, a damaged file): the caller refuses it.
 */
export async function photoWithoutMetadata(file: Buffer): Promise<{ buffer: Buffer; redrawn: 'jpeg' | 'png' | 'webp' | null } | null> {
  try {
    const m = await sharp(file, READ).metadata();
    const carries = m.exif || m.xmp || m.iptc || m.tifftagPhotoshop || m.comments?.length;
    if (!carries) return { buffer: file, redrawn: null };
    const upright = sharp(file, READ).rotate();
    if (m.format === 'png') return { buffer: await upright.png().toBuffer(), redrawn: 'png' };
    if (m.format === 'webp') return { buffer: await upright.webp({ quality: 90 }).toBuffer(), redrawn: 'webp' };
    return { buffer: await upright.jpeg({ quality: 90 }).toBuffer(), redrawn: 'jpeg' };
  } catch {
    return null;
  }
}
