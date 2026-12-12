/* DocuVault: pick a title and the document date out of OCR results.
 * Pure functions; runs in the browser (window.DVParse) and in Node (tests).
 * Input "lines": [{text, conf (0-100), x0, y0, x1, y1, h (text height px)}] in reading order,
 * with the page width W and the height H of the region that was read.
 */
(function (root) {
  'use strict';

  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const DOC_WORDS = /\b(tax invoice|invoice|bill of supply|bill|receipt|statement|certificate|policy|schedule|agreement|contract|quotation|estimate|purchase order|order|report|letter|notice|challan|form|prescription|warranty|guarantee|licen[cs]e|registration|application|memo|memorandum|declaration|affidavit|deed|lease|offer|appointment|payslip|salary slip|pay slip|marksheet|mark sheet|marks|result|admit card|ticket|voucher|delivery note|credit note|debit note|proforma|summary|passbook|card|bond|will|minutes)\b/i;
  const NOISE = /(@|www\.|https?:|\.com\b|\.in\b|\bgstin\b|\bpan\b\s*[:\-]|\bcin\b|\bph(one)?\b|\bmob(ile)?\b|\btel\b|\bfax\b|\bemail\b|\bpage\s*\d)/i;
  const ACRONYMS = new Set(['GST', 'GSTIN', 'PAN', 'LLP', 'ID', 'KYC', 'ITR', 'LIC', 'RTO', 'PUC', 'HSN', 'SAC', 'UPI', 'NEFT', 'RTGS', 'IFSC', 'ICICI', 'HDFC', 'SBI', 'IDBI', 'MSEDCL', 'BSNL', 'PF', 'EPF', 'UAN', 'TDS', 'USA', 'UK', 'PDF', 'PO', 'DC', 'AMC', 'EMI', 'CBSE', 'ICSE', 'SSC', 'HSC', 'IIT', 'NIT', 'AC', 'TV', 'LED', 'PCB', 'IC', 'II', 'III', 'IV']);
  const SMALL = new Set(['of', 'and', 'the', 'for', 'to', 'in', 'on', 'at', 'by', 'a', 'an', 'or', 'with']);

  /** Fix common OCR confusions inside digit groups ("2O26" -> "2026", "l2" -> "12"). */
  function fixDigits(s) {
    s = s.replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x966));   // Devanagari digits
    return s.replace(/[0-9OoIl|SB]{2,}/g, (m) => /\d/.test(m) ? m.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8') : m);
  }

  function titleCase(s) {
    const letters = s.replace(/[^A-Za-z]/g, '');
    const upper = letters.replace(/[^A-Z]/g, '').length;
    if (letters.length < 4 || upper < letters.length * 0.8) return s; // only rewrite (nearly) ALL-CAPS text; OCR may misread one letter's case
    let first = true;
    return s.split(/(\s+)/).map(w => {
      if (/^\s+$/.test(w) || !w) return w;
      const core = w.replace(/[^A-Za-z]/g, '');
      let out;
      if (/\d/.test(w) || ACRONYMS.has(core)) out = w;
      else if (!first && SMALL.has(core.toLowerCase())) out = w.toLowerCase();
      else out = w.charAt(0) + w.slice(1).toLowerCase();
      first = false; return out;
    }).join('');
  }

  function clean(t) {
    return t.replace(/[|_~`^*=<>\[\]{}]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—:;,.•·'"]+|[\s\-–—:;,•·'"]+$/g, '').trim()
      .replace(/^[Il1!]\s+(?=[A-Z0-9][A-Za-z0-9]*\s+[A-Z])/, '');   // a logo/box at the start is often read as "I" or "|"
  }

  function isDateOnly(t) { return findDates(t, 0).length > 0 && t.replace(/[^A-Za-z]/g, '').replace(/date|dated|dt/ig, '').length < 4; }

  /**
   * Choose a title. Prominent (tall) text near the top wins; a line naming the document type
   * (Invoice, Receipt, Statement…) gets a boost and is combined with the issuer's name when both exist.
   */
  function pickTitle(lines, W, H) {
    const good = lines.map(l => ({ ...l, t: clean(l.text) })).filter(l => {
      const t = l.t; if (t.length < 3 || l.conf < 50) return false;
      const letters = (t.match(/[A-Za-zऀ-ॿ]/g) || []).length;
      if (letters < 3 || letters / t.length < 0.55) return false;
      if (NOISE.test(t) || isDateOnly(t)) return false;
      if (/^(to|from|subject|sub|ref|dear|sir|madam)\b/i.test(t)) return false;
      return true;
    });
    if (!good.length) return null;
    const hs = good.map(l => l.h).sort((a, b) => a - b), medH = hs[hs.length >> 1] || 1;
    for (const l of good) {
      const cx = (l.x0 + l.x1) / 2, rel = l.h / medH;
      const words = l.t.split(' ').length;
      l.docType = DOC_WORDS.test(l.t) && words <= 8;
      l.score = Math.min(rel, 3) * 1.2
        + (l.docType ? 1.1 : 0)
        + (1 - Math.min(1, l.y0 / H)) * 0.6
        + (Math.abs(cx - W / 2) < W * 0.15 ? 0.25 : 0)
        + (l.t === l.t.toUpperCase() && /[A-Z]/.test(l.t) ? 0.15 : 0)
        - (words > 10 ? 0.8 : 0) - (l.t.length > 70 ? 1 : 0)
        + (l.conf - 75) / 100;
    }
    const byScore = good.slice().sort((a, b) => b.score - a.score);
    const best = byScore[0];
    const p75 = hs[Math.floor(hs.length * 0.75)] || medH;
    if (!best.docType && good.length > 3 && (best.h < 1.2 * p75 || best.h / medH < 1.25)) return null;   // nothing stands out: no headline
    let title = best.t;
    // "Tax Invoice" + issuer, e.g. "Tax Invoice – Acme Traders Pvt Ltd"
    const typeLine = best.docType ? null : byScore.find(l => l.docType && l.score > best.score - 1.6);
    const nameLine = best.docType ? byScore.find(l => !l.docType && l !== best && l.h >= best.h * 0.95 && l.y0 < best.y0) : null;
    if (typeLine) title = `${typeLine.t} – ${best.t}`;
    else if (nameLine) title = `${best.t} – ${nameLine.t}`;
    title = title.split(' – ').map(titleCase).join(' – ');
    if (title.length > 80) title = title.slice(0, 80).replace(/\s+\S*$/, '');
    return { title, confidence: Math.max(0, Math.min(1, (best.conf - 40) / 50)) };
  }

  function mkDate(y, m, d) {
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return dt;
  }
  function year4(y) {
    y = +y; if (y >= 100) return y;
    const now = new Date().getFullYear() % 100;
    return y <= now + 1 ? 2000 + y : 1900 + y;
  }

  /** All dates in a text, with their character position. dayFirst: Indian/European order. */
  function findDates(text, base, dayFirst = true) {
    const out = [], s = fixDigits(text);
    const push = (y, m, d, idx, len, kind) => {
      const dt = mkDate(y, m, d); if (!dt) return;
      if (y < 1950 || y > new Date().getFullYear() + 2) return;
      out.push({ date: dt, index: base + idx, len, kind });
    };
    let m;
    const reNum = /(?<![\d/.\-])(\d{1,2})\s?[\/\-.]\s?(\d{1,2})\s?[\/\-.]\s?(\d{4}|\d{2})(?![\d/.\-]*\d)/g;
    while ((m = reNum.exec(s))) {
      let a = +m[1], b = +m[2]; const y = year4(m[3]);
      let d = dayFirst ? a : b, mo = dayFirst ? b : a;
      if (mo > 12 && d <= 12) [d, mo] = [mo, d];
      push(y, mo, d, m.index, m[0].length, 'num');
    }
    const reIso = /(?<!\d)(\d{4})\s?[\/\-.]\s?(\d{1,2})\s?[\/\-.]\s?(\d{1,2})(?!\d)/g;
    while ((m = reIso.exec(s))) push(+m[1], +m[2], +m[3], m.index, m[0].length, 'iso');
    const reDMY = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-.,/]*${MONTH_RE}[a-z]*\\.?[\\s\\-.,/']*(\\d{4}|\\d{2})(?!\\d)`, 'gi');
    while ((m = reDMY.exec(s))) push(year4(m[3]), MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1], m.index, m[0].length, 'dmy');
    const reMDY = new RegExp(`${MONTH_RE}[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`, 'gi');
    while ((m = reMDY.exec(s))) push(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2], m.index, m[0].length, 'mdy');
    // remove overlaps (keep the longest match at a position)
    out.sort((a, b) => a.index - b.index || b.len - a.len);
    return out.filter((d, i) => !out.some((e, j) => j !== i && e.index <= d.index && e.index + e.len >= d.index + d.len && e.len > d.len));
  }

  const GOOD_LABEL = /(invoice|bill|receipt|issue|issued|statement|document|doc|order|po|txn|transaction|voucher|challan|policy|report|letter|print(?:ed)?)?\s*(date|dt)\b\.?\s*(of\s+issue)?\s*[:\-]?\s*$|\bdated\s*[:\-]?\s*$|\bdate\s*[:\-]?\s*$|\bon\s*$/i;
  const BAD_LABEL = /(due|expiry|expires?|valid(ity)?\s*(till|upto|up to|until)?|birth|dob|d\.o\.b|joining|delivery|maturity|renewal|next|last\s*date|from|period|to)\s*(date|dt)?\.?\s*[:\-]?\s*$/i;

  /**
   * Choose the document date from page text (top region first).
   * Prefers dates labelled "Date", "Invoice Date", "Dated"; avoids "Due Date", "DOB", periods.
   */
  function pickDate(text, opts = {}) {
    const ds = findDates(text, 0, opts.dayFirst !== false);
    if (!ds.length) return null;
    const today = new Date(); today.setHours(23, 59, 59);
    let best = null;
    ds.forEach((d, i) => {
      const before = text.slice(Math.max(0, d.index - 32), d.index);
      let sc = 1 - i * 0.05;
      if (GOOD_LABEL.test(before)) sc += 2;
      if (BAD_LABEL.test(before)) sc -= 2;
      if (d.date > today) sc -= (d.date - today) > 864e5 * 45 ? 1.5 : 0.5;
      if (d.kind !== 'num') sc += 0.15;               // spelled-out months are rarely misread
      if (!best || sc > best.score) best = { ...d, score: sc };
    });
    const y = best.date.getFullYear(), m = String(best.date.getMonth() + 1).padStart(2, '0'), dd = String(best.date.getDate()).padStart(2, '0');
    return { iso: `${y}-${m}-${dd}`, score: best.score, labelled: best.score >= 2.5 };
  }

  /** Convert a Tesseract.js result (blocks output) to the flat line list used above. */
  function linesFromTesseract(data, scale) {
    const k = scale || 1, lines = [];
    const emit = (ws) => {
      if (!ws.length) return;
      const hs = ws.filter(w => /[A-Za-z0-9ऀ-ॿ]/.test(w.text)).map(w => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
      const conf = ws.reduce((s, w) => s + w.confidence, 0) / ws.length;
      lines.push({
        text: ws.map(w => w.text).join(' '), conf, x0: ws[0].bbox.x0 * k, y0: Math.min(...ws.map(w => w.bbox.y0)) * k,
        x1: ws[ws.length - 1].bbox.x1 * k, y1: Math.max(...ws.map(w => w.bbox.y1)) * k, h: (hs.length ? hs[hs.length >> 1] : ws[0].bbox.y1 - ws[0].bbox.y0) * k
      });
    };
    for (const b of (data.blocks || [])) for (const p of (b.paragraphs || [])) for (const l of (p.lines || [])) {
      const ws = (l.words || []).filter(w => w.text && w.text.trim());
      if (!ws.length) continue;
      // split a line where words are far apart (e.g. title on the left, "PO No: 0098" on the right)
      const hs = ws.map(w => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b), hMed = hs[hs.length >> 1];
      let seg = [ws[0]];
      for (let i = 1; i < ws.length; i++) {
        if (ws[i].bbox.x0 - ws[i - 1].bbox.x1 > 2.5 * hMed) { emit(seg); seg = []; }
        seg.push(ws[i]);
      }
      emit(seg);
    }
    return lines;
  }

  const api = { pickTitle, pickDate, findDates, titleCase, linesFromTesseract, fixDigits };
  root.DVParse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
