/* Image-processing worker. The same file runs as three instances:
 *  - live:    edge detection on small video frames
 *  - preview: holds a ~1600px copy of the current photo, detects edges and renders fast previews
 *  - final:   full-resolution warp + enhance + JPEG encode, one page at a time, in the background
 */
importScripts('imgproc.js');

let pv = null;     // preview source {data, w, h}
let flat = null;   // cached warped preview {key, data, w, h, checks}
let chain = Promise.resolve(); // serialises 'final' jobs

function bitmapToRGBA(bmp) {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bmp, 0, 0);
  const id = x.getImageData(0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  return { data: id.data, w: id.width, h: id.height };
}
function rotateBuf(d, w, h, rot) {
  rot = ((rot || 0) % 360 + 360) % 360;
  for (let r = 0; r < rot; r += 90) { d = DVImg.rotate90(d, w, h, true); const t = w; w = h; h = t; }
  return { d, w, h };
}

async function handle(m) {
  switch (m.cmd) {
    case 'detect-live':
      return DVImg.detectDocument(new Uint8ClampedArray(m.buf), m.w, m.h, 400, { fast: true, prev: m.prev });

    case 'load': {           // m.bitmap: ImageBitmap (preview size)
      pv = bitmapToRGBA(m.bitmap); flat = null;
      const det = DVImg.detectDocument(pv.data, pv.w, pv.h, 640);
      return { det, w: pv.w, h: pv.h };
    }

    case 'preview': {        // quad in preview coords
      const key = m.quad.map(p => p.map(v => v.toFixed(1)).join(',')).join(';');
      if (!flat || flat.key !== key) {
        const sz = DVImg.outputSize(m.quad, m.maxSide || 1200);
        const data = DVImg.warp(pv.data, pv.w, pv.h, m.quad, sz.w, sz.h);
        flat = { key, data, w: sz.w, h: sz.h, checks: { sharpness: DVImg.sharpness(data, sz.w, sz.h), glare: DVImg.glare(data, sz.w, sz.h) } };
      }
      const r = rotateBuf(flat.data, flat.w, flat.h, m.rotate);
      const out = DVImg.enhance(r.d, r.w, r.h, m.mode);
      const c = new OffscreenCanvas(r.w, r.h);
      c.getContext('2d').putImageData(new ImageData(out, r.w, r.h), 0, 0);
      const bitmap = c.transferToImageBitmap();
      return { bitmap, w: r.w, h: r.h, checks: flat.checks, transfer: [bitmap] };
    }

    case 'final': {          // m.bitmap: full-resolution ImageBitmap, quad in its coords
      const job = chain.then(async () => {
        const src = bitmapToRGBA(m.bitmap);
        const sz = DVImg.outputSize(m.quad, m.maxSide || 2400);
        let d = DVImg.warp(src.data, src.w, src.h, m.quad, sz.w, sz.h);
        src.data = null;
        const r = rotateBuf(d, sz.w, sz.h, m.rotate);
        const out = DVImg.enhance(r.d, r.w, r.h, m.mode);
        const c = new OffscreenCanvas(r.w, r.h);
        c.getContext('2d').putImageData(new ImageData(out, r.w, r.h), 0, 0);
        const blob = await c.convertToBlob({ type: 'image/jpeg', quality: m.quality || 0.86 });
        return { blob, w: r.w, h: r.h };
      });
      chain = job.catch(() => {});
      return job;
    }

    case 'free':
      pv = null; flat = null; return true;
  }
  throw new Error('unknown command ' + m.cmd);
}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    const result = await handle(m);
    const transfer = (result && result.transfer) || [];
    if (result && result.transfer) delete result.transfer;
    self.postMessage({ id: m.id, ok: true, result }, transfer);
  } catch (e) {
    self.postMessage({ id: m.id, ok: false, error: String(e && e.message || e) });
  }
};
