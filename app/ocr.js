/* DocuVault OCR: on-device text recognition (Tesseract, bundled, no network).
 * - header(): reads the top of page 1 -> {title, date, text}
 * - fullText(): reads a whole page -> text (for search)
 * All work is queued on one background worker that shuts down after a minute idle.
 */
(function (root) {
  'use strict';
  const base = new URL('ocr/', location.href).href;
  const simd = (() => {
    try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); }
    catch (e) { return false; }
  })();
  let gzipLayout = null, worker = null, workerLang = null, chain = Promise.resolve(), idleT = 0, busy = 0;

  async function getWorker(lang) {
    clearTimeout(idleT);
    if (worker && workerLang === lang) return worker;
    if (worker) { try { await worker.terminate(); } catch (e) {} worker = null; }
    // The Android packager stores .gz assets decompressed (and drops the extension); the web build ships .gz.
    // Try the expected layout first and fall back to the other one.
    const make = (gzip) => Tesseract.createWorker(lang.split('+'), 1, {
      workerPath: base + 'worker.min.js',
      corePath: base + 'core/' + (simd ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js'),
      langPath: base + 'lang', gzip, cacheMethod: 'none', workerBlobURL: false, errorHandler: () => {}
    });
    const pref = gzipLayout !== null ? gzipLayout : !window.DVNative;
    try { worker = await make(pref); gzipLayout = pref; }
    catch (e) { worker = await make(!pref); gzipLayout = !pref; }
    await worker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' }); // automatic layout
    workerLang = lang;
    return worker;
  }
  function scheduleIdle() {
    clearTimeout(idleT);
    idleT = setTimeout(() => { if (!busy && worker) { worker.terminate().catch(() => {}); worker = null; workerLang = null; } }, 60000);
  }
  function queue(fn) {
    const p = chain.then(async () => { busy++; try { return await fn(); } finally { busy--; scheduleIdle(); } });
    chain = p.catch(() => {});
    return p;
  }

  /** Draw part of an image into a canvas no wider than maxW. region: fraction of height from the top. */
  async function toCanvas(src, maxW, region) {
    const bmp = src instanceof Blob ? await createImageBitmap(src) : src;
    const W = bmp.width, H = Math.round(bmp.height * (region || 1));
    const k = Math.min(1, maxW / W), c = document.createElement('canvas');
    c.width = Math.round(W * k); c.height = Math.round(H * k);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, W, H, 0, 0, c.width, c.height);
    if (src instanceof Blob && bmp.close) bmp.close();
    return { c, k, W, H };
  }

  const tidy = (t) => (t || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  function header(blob, lang) {
    return queue(async () => {
      const w = await getWorker(lang);
      const { c, k, W, H } = await toCanvas(blob, 1200, 0.4);
      const { data } = await w.recognize(c, {}, { blocks: true, text: true });
      const lines = DVParse.linesFromTesseract(data, 1 / k);
      return { title: DVParse.pickTitle(lines, W, H), date: DVParse.pickDate(data.text), text: tidy(data.text) };
    });
  }
  function fullText(blob, lang) {
    return queue(async () => {
      const w = await getWorker(lang);
      const { c } = await toCanvas(blob, 1700, 1);
      const { data } = await w.recognize(c);
      return tidy(data.text).slice(0, 20000);
    });
  }
  root.DVOcr = { header, fullText, get busy() { return busy > 0; } };
})(window);
