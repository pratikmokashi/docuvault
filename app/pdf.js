/* Minimal PDF writer: one JPEG per page, page sized to A4 width (595pt) keeping aspect ratio. */
(function (root) {
  'use strict';
  async function jpegsToPdf(pages /* [{bytes:Uint8Array, w, h, gray:boolean}] */, title) {
    const enc = new TextEncoder();
    const chunks = []; let len = 0; const offsets = [];
    const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
    const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n`); for (const b of body) push(b); push('\nendobj\n'); };
    const esc = (s) => String(s || '').replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, '?');

    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const n = pages.length;
    // 1 catalog, 2 pages, 3 info, then per page: page, image, content
    const kids = []; for (let i = 0; i < n; i++) kids.push(`${4 + i * 3} 0 R`);
    obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
    obj(2, [`<< /Type /Pages /Count ${n} /Kids [${kids.join(' ')}] >>`]);
    obj(3, [`<< /Title (${esc(title)}) /Producer (DocuVault) >>`]);
    pages.forEach((p, i) => {
      const pn = 4 + i * 3, im = pn + 1, cn = pn + 2;
      const W = 595.28, H = +(W * p.h / p.w).toFixed(2);
      obj(pn, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${cn} 0 R >>`]);
      obj(im, [`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /${p.gray ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`, p.bytes, '\nendstream']);
      const cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
      obj(cn, [`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`]);
    });
    const total = 4 + n * 3;
    const xref = len;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    push(x);
    push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(chunks, { type: 'application/pdf' });
  }
  root.DVPdf = { jpegsToPdf };
})(typeof self !== 'undefined' ? self : this);
