// node ocr_test.js [names...]  — full pipeline: detect -> warp -> enhance -> OCR header -> title/date
// Setup: cd tests && npm install tesseract.js@7 && python3 ocr_docs.py ocr && node ocr_test.js
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const DV = require(path.join(__dirname, '../app/imgproc.js'));
const P = require(path.join(__dirname, '../app/ocrparse.js'));
const { createWorker } = require('tesseract.js');

function png(rgba, w, h) { // minimal RGBA PNG encoder
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
  const truth = JSON.parse(fs.readFileSync('ocr/truth.json'));
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(truth);
  const worker = await createWorker('eng', 1, { langPath: path.join(__dirname, '../app/ocr/lang'), gzip: true, cacheMethod: 'none' });
  await worker.setParameters({ tessedit_pageseg_mode: '3' });
  let okT = 0, okD = 0, tOcr = 0;
  for (const n of names) {
    const m = JSON.parse(fs.readFileSync(`ocr/${n}.json`));
    const raw = new Uint8ClampedArray(fs.readFileSync(`ocr/${n}.rgba`));
    const det = DV.detectDocument(raw, m.w, m.h, 640);
    const sz = DV.outputSize(det.quad, 2400);
    const flat = DV.warp(raw, m.w, m.h, det.quad, sz.w, sz.h);
    const page = DV.enhance(flat, sz.w, sz.h, 'color');
    const hh = Math.round(sz.h * 0.4);
    const k = Math.min(1, 1200 / sz.w), tw = Math.round(sz.w * k), th = Math.round(hh * k);
    const top = DV.warp(page.subarray(0, sz.w * hh * 4), sz.w, hh, [[0, 0], [sz.w, 0], [sz.w, hh], [0, hh]], tw, th);
    fs.writeFileSync(`ocr/${n}_top.png`, png(top, tw, th));
    let t = Date.now();
    const { data } = await worker.recognize(fs.readFileSync(`ocr/${n}_top.png`), {}, { blocks: true, text: true });
    const t1 = Date.now() - t; tOcr += t1;
    const lines = P.linesFromTesseract(data, 1 / k);
    const title = P.pickTitle(lines, sz.w, hh);
    let date = P.pickDate(data.text), src = 'top';
    if (!date || !date.labelled) { // read the rest of the page for a labelled date
      fs.writeFileSync(`ocr/${n}_full.png`, png(page, sz.w, sz.h));
      t = Date.now(); const r2 = await worker.recognize(fs.readFileSync(`ocr/${n}_full.png`)); tOcr += Date.now() - t;
      const d2 = P.pickDate(r2.data.text); if (d2 && (!date || d2.score > date.score)) { date = d2; src = 'page'; }
    }
    const tr = truth[n];
    const tOK = tr.title_has.length ? !!title && tr.title_has.every(k => title.title.toLowerCase().includes(k)) : !title;
    const dOK = !!date && date.iso === tr.date;
    okT += tOK; okD += dOK;
    console.log(`${tOK ? '✓' : '✗'} ${dOK ? '✓' : '✗'} ${n.padEnd(13)} title="${title ? title.title : ''}"  date=${date ? date.iso : '-'} (${src}, want ${tr.date})  ocr ${t1}ms`);
    if (process.env.V && (!tOK || !dOK)) console.log(lines.map(l => `   [${l.h}|${Math.round(l.conf)}] ${l.text.trim()}`).join('\n'));
  }
  console.log(`titles ${okT}/${names.length}  dates ${okD}/${names.length}  avg OCR ${(tOcr / names.length).toFixed(0)} ms/doc`);
  await worker.terminate();
})();
