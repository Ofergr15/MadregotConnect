// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { avatarUploadFailure, downscale } from '@/lib/feed-client';
import { avatarDecodeRefusal } from '@/lib/images/avatar-paths';

describe('avatarUploadFailure (profile photo errors)', () => {
  it('413 is "too large", with or without a JSON body', () => {
    expect(avatarUploadFailure(413, 'photo_dimensions')).toBe('photoTooLarge');
    expect(avatarUploadFailure(413)).toBe('photoTooLarge');
  });
  it('415 photo_format is "format"', () => {
    expect(avatarUploadFailure(415, 'photo_format')).toBe('photoFormat');
  });
  it('anything else is the generic message', () => {
    expect(avatarUploadFailure(415)).toBe('photo');
    expect(avatarUploadFailure(500)).toBe('photo');
    expect(avatarUploadFailure(200)).toBe('photo');
  });
});

describe('downscale fills white before drawing', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it('paints the canvas white first, so a transparent PNG does not turn black as JPEG', async () => {
    const calls: string[] = [];
    const ctx = {
      set fillStyle(v: string) { calls.push(`fill:${v}`); },
      fillRect: () => calls.push('fillRect'),
      drawImage: () => calls.push('draw'),
    };
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag !== 'canvas') return realCreate(tag);
      return {
        width: 0, height: 0,
        getContext: () => ctx,
        toBlob: (cb: (b: Blob) => void) => cb(new Blob(['x'], { type: 'image/jpeg' })),
      } as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200, close() {} }));
    const out = await downscale(new File(['a'], 'a.png', { type: 'image/png' }), 2048, 0.85);
    expect(out.blob.type).toBe('image/jpeg');
    expect(calls).toEqual(['fill:#ffffff', 'fillRect', 'draw']);
  });
});

describe('avatarDecodeRefusal (why sharp refused a photo)', () => {
  it('pixel limit is 413, a file it cannot read is 415, anything else is the server', () => {
    expect(avatarDecodeRefusal('Input image exceeds pixel limit')).toBe('pixels');
    expect(avatarDecodeRefusal('Input buffer contains unsupported image format')).toBe('format');
    expect(avatarDecodeRefusal('VipsJpeg: Premature end of JPEG file')).toBe('format');
    expect(avatarDecodeRefusal('heif: Unsupported feature: Unsupported codec')).toBe('format');
    expect(avatarDecodeRefusal('std::bad_alloc')).toBeNull();
    expect(avatarDecodeRefusal('vips_malloc: out of memory')).toBeNull();
    expect(avatarDecodeRefusal('VipsJpeg: Insufficient memory (case 4)')).toBeNull();
  });
});
