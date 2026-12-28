'use client';

// A box to sign in with a finger or a mouse. It hands up a PNG (data URL), or null when it is empty.

import { useRef, type PointerEvent } from 'react';

const W = 600, H = 220;

export function SignaturePad({ label, clear, onChange }: { label: string; clear: string; onChange: (png: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const at = (e: PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - box.left) * W) / box.width, ((e.clientY - box.top) * H) / box.height] as const;
  };
  const start = (e: PointerEvent<HTMLCanvasElement>) => {
    const pen = e.currentTarget.getContext('2d');
    if (!pen) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    pen.lineWidth = 4;
    pen.lineCap = 'round';
    pen.lineJoin = 'round';
    pen.strokeStyle = '#000';
    pen.beginPath();
    pen.moveTo(...at(e));
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const pen = drawing.current ? e.currentTarget.getContext('2d') : null;
    if (!pen) return;
    pen.lineTo(...at(e));
    pen.stroke();
  };
  const end = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(canvas.current?.toDataURL('image/png') ?? null);
  };
  return (
    <div className="mt-4">
      <p id="signature-label">{label}</p>
      <canvas ref={canvas} width={W} height={H} role="img" aria-labelledby="signature-label" onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
        className="mt-1 w-full touch-none rounded-xl border border-ink-300 bg-white" />
      <button type="button" className="min-h-11 underline" onClick={() => { canvas.current?.getContext('2d')?.clearRect(0, 0, W, H); onChange(null); }}>{clear}</button>
    </div>
  );
}
