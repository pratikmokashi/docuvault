/* DocuVault image pipeline — pure JS, no dependencies.
 * Runs inside a Web Worker (self.DVImg) and in Node (module.exports) for testing.
 * All images are RGBA Uint8ClampedArray / Uint8Array with explicit width/height.
 */
(function (root) {
  'use strict';

  // ---------- basic helpers ----------
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  /** Area-average downscale of RGBA to gray (Uint8) so that the long side <= maxSide. */
  function downGray(rgba, w, h, maxSide) {
    const s = Math.max(1, Math.max(w, h) / maxSide);
    const ow = Math.max(1, Math.round(w / s)), oh = Math.max(1, Math.round(h / s));
    const out = new Uint8Array(ow * oh);
    const sx = w / ow, sy = h / oh;
    // sample a 3x3 grid inside each cell (cheap approximation of area averaging)
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        let acc = 0;
        for (let j = 0; j < 3; j++) {
          const yy = Math.min(h - 1, ((y + (j + 0.5) / 3) * sy) | 0);
          for (let i = 0; i < 3; i++) {
            const xx = Math.min(w - 1, ((x + (i + 0.5) / 3) * sx) | 0);
            const p = (yy * w + xx) * 4;
            acc += 77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2];
          }
        }
        out[y * ow + x] = (acc / 9) >> 8;
      }
    }
    return { g: out, w: ow, h: oh, scale: s };
  }

  /** Separable box blur on a single-channel Uint8 / Float32 buffer. */
  function boxBlur(src, w, h, r, Out) {
    const tmp = new Float32Array(w * h);
    const out = new (Out || Float32Array)(w * h);
    const d = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += src[row + clamp(i, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc / d;
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += tmp[clamp(i, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / d;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  function sobel(g, w, h) {
    const m = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const gx = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - 1] + g[i + w - 1]);
        const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - w] + g[i - w + 1]);
        m[i] = Math.sqrt(gx * gx + gy * gy) * 0.25;
      }
    }
    return m;
  }

  function otsu(hist, total) {
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, t = 127;
    for (let i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; t = i; }
    }
    return t;
  }

  /** Binary morphology (square kernel radius r) on Uint8 0/1 masks, separable. */
  function morph(mask, w, h, r, dilate) {
    const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
    const want = dilate ? 1 : 0;
    for (let y = 0; y < h; y++) {
      const row = y * w; let last = -1e9;
      // forward/backward passes track distance to nearest 'want' pixel
      for (let x = 0; x < w; x++) { if (mask[row + x] === want) last = x; tmp[row + x] = (x - last <= r) ? want : 1 - want; }
      last = 1e9;
      for (let x = w - 1; x >= 0; x--) { if (mask[row + x] === want) last = x; if (last - x <= r) tmp[row + x] = want; }
    }
    for (let x = 0; x < w; x++) {
      let last = -1e9;
      for (let y = 0; y < h; y++) { if (tmp[y * w + x] === want) last = y; out[y * w + x] = (y - last <= r) ? want : 1 - want; }
      last = 1e9;
      for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x] === want) last = y; if (last - y <= r) out[y * w + x] = want; }
    }
    return out;
  }

  /** Largest 4-connected component of mask==1. Returns {mask, count, touches} */
  function largestComponent(mask, w, h) {
    const lab = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    let best = 0, bestLab = 0, cur = 0;
    for (let s = 0; s < w * h; s++) {
      if (!mask[s] || lab[s]) continue;
      cur++; let sp = 0, cnt = 0; stack[sp++] = s; lab[s] = cur;
      while (sp) {
        const p = stack[--sp]; cnt++;
        const x = p % w, y = (p / w) | 0;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = cur; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = cur; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = cur; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = cur; stack[sp++] = p + w; }
      }
      if (cnt > best) { best = cnt; bestLab = cur; }
    }
    const out = new Uint8Array(w * h);
    if (bestLab) for (let i = 0; i < w * h; i++) out[i] = lab[i] === bestLab ? 1 : 0;
    return { mask: out, count: best };
  }

  /** Pixels reachable from the image border through mask==0 pixels. */
  function borderFill(edge, w, h) {
    const bg = new Uint8Array(w * h), stack = new Int32Array(w * h); let sp = 0;
    const push = (p) => { if (!edge[p] && !bg[p]) { bg[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p / w) | 0;
      if (x > 0) push(p - 1); if (x < w - 1) push(p + 1);
      if (y > 0) push(p - w); if (y < h - 1) push(p + w);
    }
    return bg;
  }

  // ---------- geometry ----------
  function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }

  function hullOfMask(mask, w, h) {
    const pts = [];
    for (let y = 0; y < h; y++) {
      let mn = -1, mx = -1;
      for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (mn < 0) mn = x; mx = x; }
      if (mn >= 0) { pts.push([mn, y]); if (mx !== mn) pts.push([mx + 1, y]); }
    }
    if (pts.length < 3) return [];
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const lower = [], upper = [];
    for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  function polyArea(q) {
    let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p[0] * n[1] - n[0] * p[1]; }
    return Math.abs(a) / 2;
  }

  /** Largest-area quadrilateral using hull vertices (hull reduced to <= 28 points). */
  function maxQuad(hull) {
    let H = hull;
    if (H.length > 28) { // keep the most "cornery" points by sub-sampling evenly by arc length then add extremes
      const step = H.length / 28; const r = [];
      for (let i = 0; i < 28; i++) r.push(H[Math.floor(i * step)]);
      H = r;
    }
    const n = H.length; if (n < 4) return null;
    let best = 0, bq = null;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
      const q = [H[a], H[b], H[c], H[d]]; const ar = polyArea(q);
      if (ar > best) { best = ar; bq = q; }
    }
    // local refinement: allow each corner to move to any original hull point near it
    if (bq && H !== hull) {
      for (let k = 0; k < 4; k++) {
        for (const p of hull) {
          const q = bq.slice(); q[k] = p; const ar = polyArea(q);
          if (ar > best && isConvex(q)) { best = ar; bq = q; }
        }
      }
    }
    return bq;
  }

  function isConvex(q) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const c = cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
      if (c === 0) return false;
      const s = c > 0 ? 1 : -1; if (!sign) sign = s; else if (s !== sign) return false;
    }
    return true;
  }

  /** Order as TL, TR, BR, BL */
  function orderQuad(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    // s is clockwise in screen coords starting near -PI (left). Find TL = min x+y
    let k = 0, mn = Infinity;
    for (let i = 0; i < 4; i++) { const v = s[i][0] + s[i][1]; if (v < mn) { mn = v; k = i; } }
    return [s[k], s[(k + 1) % 4], s[(k + 2) % 4], s[(k + 3) % 4]].map(p => [p[0], p[1]]);
  }

  function angleOk(q) {
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
      const ang = Math.acos(clamp(cos, -1, 1)) * 180 / Math.PI;
      if (ang < 45 || ang > 135) return false;
    }
    return true;
  }

  /** Fraction of points along quad sides that sit on a strong gradient. */
  function edgeSupport(q, mag, w, h, T) {
    let hit = 0, tot = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      const N = Math.max(8, Math.round(len / 2));
      let sideHit = 0;
      for (let k = 1; k < N; k++) {
        const t = k / N; let mx = 0;
        for (let o = -3; o <= 3; o++) {
          const x = Math.round(a[0] + (b[0] - a[0]) * t + nx * o), y = Math.round(a[1] + (b[1] - a[1]) * t + ny * o);
          if (x >= 0 && y >= 0 && x < w && y < h) mx = Math.max(mx, mag[y * w + x]);
        }
        if (mx > T) sideHit++;
      }
      // a side lying on the image border is plausible (document cut by frame) – count as half support
      const onBorder = (Math.max(a[0], b[0]) < 3 || Math.min(a[0], b[0]) > w - 4 || Math.max(a[1], b[1]) < 3 || Math.min(a[1], b[1]) > h - 4);
      hit += onBorder ? 0.5 * (N - 1) : sideHit; tot += N - 1;
    }
    return hit / tot;
  }

  /**
   * Step consistency: a real paper edge has the same brightness step (inside vs outside)
   * all along each side; a block of text or clutter does not.
   */
  function stepSupport(q, g, w, h) {
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    let tot = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; } // normal points inward
      const N = Math.max(10, Math.round(len / 2)); const diffs = [];
      for (let k = 2; k < N - 1; k++) {
        const t = k / N, px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
        let ins = 0, outs = 0, ni = 0, no = 0;
        for (let o = 2; o <= 4; o++) {
          let x = Math.round(px + nx * o), y = Math.round(py + ny * o);
          if (x >= 0 && y >= 0 && x < w && y < h) { ins += g[y * w + x]; ni++; }
          x = Math.round(px - nx * o); y = Math.round(py - ny * o);
          if (x >= 0 && y >= 0 && x < w && y < h) { outs += g[y * w + x]; no++; }
        }
        if (ni && no) diffs.push(ins / ni - outs / no);
      }
      if (diffs.length < 4) { tot += 0.5; continue; } // side on the image border
      const sd = diffs.slice().sort((x, y) => x - y), med = sd[sd.length >> 1];
      if (Math.abs(med) < 2.5) continue;
      let ok = 0; for (const d of diffs) if (Math.sign(d) === Math.sign(med) && Math.abs(d) >= Math.max(2, 0.35 * Math.abs(med))) ok++;
      tot += ok / diffs.length;
    }
    return tot / 4;
  }

  /**
   * Snap each side onto the strongest nearby edge (line fit), then re-intersect corners.
   * Removes the few-pixel outward bias of the mask-based detection.
   */
  function refineQuad(q, mag, w, h, T, R) {
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len, nx = -dy, ny = dx;
      const pts = [];
      for (let k = 1; k < 40; k++) {
        const t = 0.08 + 0.84 * k / 40, px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
        let best = -1, bo = 0;
        for (let o = -R; o <= R; o++) {
          const x = Math.round(px + nx * o), y = Math.round(py + ny * o);
          if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
          const m = mag[y * w + x]; if (m > best) { best = m; bo = o; }
        }
        if (best > T) pts.push([px + nx * bo, py + ny * bo, bo]);
      }
      if (pts.length < 10) { lines.push(null); continue; }
      const offs = pts.map(p => p[2]).sort((x, y) => x - y), med = offs[offs.length >> 1];
      const good = pts.filter(p => Math.abs(p[2] - med) <= 1.5);
      if (good.length < 8) { lines.push(null); continue; }
      // total least squares line fit
      let mx = 0, my = 0; for (const p of good) { mx += p[0]; my += p[1]; } mx /= good.length; my /= good.length;
      let sxx = 0, sxy = 0, syy = 0; for (const p of good) { const u = p[0] - mx, v = p[1] - my; sxx += u * u; sxy += u * v; syy += v * v; }
      const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      lines.push({ px: mx, py: my, dx: Math.cos(ang), dy: Math.sin(ang) });
    }
    const out = q.map(p => p.slice());
    for (let i = 0; i < 4; i++) { // corner i is between side i-1 and side i
      const L1 = lines[(i + 3) % 4], L2 = lines[i];
      if (!L1 || !L2) continue;
      const den = L1.dx * L2.dy - L1.dy * L2.dx; if (Math.abs(den) < 1e-3) continue;
      const t = ((L2.px - L1.px) * L2.dy - (L2.py - L1.py) * L2.dx) / den;
      const x = L1.px + L1.dx * t, y = L1.py + L1.dy * t;
      if (Math.hypot(x - q[i][0], y - q[i][1]) <= 2.5 * R) out[i] = [x, y];
    }
    return isConvex(out) ? out : q;
  }

  // ======================= detection v2 =======================
  /** Downscale RGBA to 3 float channels: luminance + two opponent-colour channels. */
  function downLab(rgba, w, h, maxSide) {
    const s = Math.max(1, Math.max(w, h) / maxSide);
    const W = Math.max(1, Math.round(w / s)), H = Math.max(1, Math.round(h / s));
    const L = new Float32Array(W * H), A = new Float32Array(W * H), B = new Float32Array(W * H);
    const sx = w / W, sy = h / H;
    const n = Math.max(2, Math.min(4, Math.round(s))); // sub-samples per axis (area average)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < n; j++) {
        const yy = Math.min(h - 1, ((y + (j + 0.5) / n) * sy) | 0);
        for (let i = 0; i < n; i++) {
          const p = (yy * w + Math.min(w - 1, ((x + (i + 0.5) / n) * sx) | 0)) * 4;
          r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2];
        }
      }
      const k = 1 / (n * n); r *= k; g *= k; b *= k;
      const o = y * W + x;
      L[o] = 0.299 * r + 0.587 * g + 0.114 * b;
      A[o] = 0.6 * (r - g);
      B[o] = 0.6 * (0.5 * (r + g) - b);
    }
    return { L, A, B, W, H, scale: s };
  }

  /** Colour gradient: per pixel, the strongest of the L/A/B Sobel responses. */
  function colorGradient(chs, W, H) {
    const N = W * H, gx = new Float32Array(N), gy = new Float32Array(N), mag = new Float32Array(N);
    for (const c of chs) {
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const dx = (c[i - W + 1] + 2 * c[i + 1] + c[i + W + 1]) - (c[i - W - 1] + 2 * c[i - 1] + c[i + W - 1]);
        const dy = (c[i + W - 1] + 2 * c[i + W] + c[i + W + 1]) - (c[i - W - 1] + 2 * c[i - W] + c[i - W + 1]);
        const m = Math.sqrt(dx * dx + dy * dy) * 0.25;
        if (m > mag[i]) { mag[i] = m; gx[i] = dx; gy[i] = dy; }
      }
    }
    return { gx, gy, mag };
  }

  function percentile(arr, p, maxV) {
    const bins = 512, hist = new Uint32Array(bins), k = bins / maxV;
    for (let i = 0; i < arr.length; i++) hist[Math.min(bins - 1, (arr[i] * k) | 0)]++;
    let acc = 0; const target = arr.length * p;
    for (let i = 0; i < bins; i++) { acc += hist[i]; if (acc >= target) return i / k; }
    return maxV;
  }

  /** Thin edges by non-maximum suppression along the gradient direction. */
  function nms(G, W, H, T) {
    const { gx, gy, mag } = G, out = new Uint8Array(W * H);
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const i = y * W + x, m = mag[i]; if (m < T) continue;
      const ax = Math.abs(gx[i]), ay = Math.abs(gy[i]);
      let a, b;
      if (ay * 2.414 < ax) { a = mag[i - 1]; b = mag[i + 1]; }                 // ~horizontal gradient
      else if (ax * 2.414 < ay) { a = mag[i - W]; b = mag[i + W]; }            // ~vertical
      else if ((gx[i] > 0) === (gy[i] > 0)) { a = mag[i - W - 1]; b = mag[i + W + 1]; }
      else { a = mag[i - W + 1]; b = mag[i + W - 1]; }
      if (m >= a && m > b) out[i] = 1;
    }
    return out;
  }

  /**
   * Remove edge pixels that belong to thin strokes (text, printed rules): a stroke has an
   * edge of opposite polarity a few pixels away across it, a paper border does not.
   */
  function dropStrokes(edges, G, W, H) {
    const { gx, gy, mag } = G;
    for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) {
      const i = y * W + x; if (!edges[i]) continue;
      const m = mag[i], ux = gx[i] * 0.25 / m, uy = gy[i] * 0.25 / m;
      let stroke = false;
      for (let k = -4; k <= 4 && !stroke; k++) {
        if (k > -2 && k < 2) continue;
        const j = Math.round(y + uy * k) * W + Math.round(x + ux * k);
        const mj = mag[j]; if (mj < 0.45 * m) continue;
        if ((gx[j] * ux + gy[j] * uy) * 0.25 / mj < -0.6) stroke = true;
      }
      if (stroke) edges[i] = 0;
    }
  }

  /** Orientation-constrained Hough transform -> strongest distinct straight lines. */
  const env = (k, d) => (typeof process !== 'undefined' && process.env && process.env[k]) ? +process.env[k] : d;
  const SPREAD = env('SPREAD', 6), MINV = env('MINV', 0.08), OCC = env('OCC', 1);
  const VW = Array.from({ length: 2 * SPREAD + 1 }, (_, i) => Math.exp(-((i - SPREAD) ** 2) / (2 * (SPREAD / 2) ** 2)));
  function houghLines(edges, G, W, H, maxLines) {
    const NT = 180, D = Math.ceil(Math.hypot(W, H)), NR = 2 * D + 1;
    const acc = new Float32Array(NT * NR);
    const cosT = new Float32Array(NT), sinT = new Float32Array(NT);
    for (let t = 0; t < NT; t++) { cosT[t] = Math.cos(t * Math.PI / NT); sinT[t] = Math.sin(t * Math.PI / NT); }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (!edges[i]) continue;
      let th = Math.atan2(G.gy[i], G.gx[i]); if (th < 0) th += Math.PI; if (th >= Math.PI) th -= Math.PI;
      const tb = Math.round(th * NT / Math.PI);
      for (let dt = -SPREAD; dt <= SPREAD; dt++) {   // low-contrast edges have noisy orientation
        const t = ((tb + dt) % NT + NT) % NT;
        const r = Math.round(x * cosT[t] + y * sinT[t]) + D;
        acc[t * NR + r] += VW[dt + SPREAD];
      }
    }
    // peaks
    const minVotes = MINV * Math.min(W, H);
    const peaks = [];
    for (let t = 0; t < NT; t++) for (let r = 1; r < NR - 1; r++) {
      const v = acc[t * NR + r]; if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -2; dt <= 2 && isMax; dt++) {
        const tt = ((t + dt) % NT + NT) % NT;
        for (let dr = -4; dr <= 4; dr++) {
          const rr = r + dr; if (rr < 0 || rr >= NR || (dt === 0 && dr === 0)) continue;
          const u = acc[tt * NR + rr]; if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) { isMax = false; break; }
        }
      }
      if (isMax) peaks.push({ t, rho: r - D, v });
    }
    peaks.sort((a, b) => b.v - a.v);
    const lines = [];
    for (const p of peaks) {
      const th = p.t * Math.PI / NT, c = Math.cos(th), s = Math.sin(th);
      // suppress near-duplicates (same direction and close offset)
      let dup = false;
      for (const l of lines) {
        let dth = Math.abs(l.th - th); const flip = dth > Math.PI / 2; if (flip) dth = Math.PI - dth;
        const dr = flip ? Math.abs(l.rho + p.rho) : Math.abs(l.rho - p.rho);
        if (dth < 0.05 && dr < 4) { dup = true; break; }
      }
      if (dup) continue;
      lines.push({ th, rho: p.rho, c, s, v: p.v });
      if (lines.length >= maxLines) break;
    }
    return lines;
  }

  function intersect(l1, l2) {
    const det = l1.c * l2.s - l1.s * l2.c; if (Math.abs(det) < 1e-6) return null;
    return [(l1.rho * l2.s - l2.rho * l1.s) / det, (l1.c * l2.rho - l2.c * l1.rho) / det];
  }
  function lineAngleDiff(a, b) { let d = Math.abs(a.th - b.th); if (d > Math.PI / 2) d = Math.PI - d; return d; }

  /**
   * Score a candidate quad: every side must lie on a continuous edge whose gradient is
   * perpendicular to the side and has the same polarity all along it (a real paper border).
   */
  const BORDER_SIDE = 0.3;
  function scoreQuad(q, G, W, H, T) {
    const { gx, gy, mag } = G;
    const sides = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 4) return null;
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      // side along the image border (document runs off the frame)
      const onB = (Math.max(a[0], b[0]) < 2.5) || (Math.min(a[0], b[0]) > W - 3.5) || (Math.max(a[1], b[1]) < 2.5) || (Math.min(a[1], b[1]) > H - 3.5);
      if (onB) { sides.push(BORDER_SIDE); continue; }
      const NS = Math.max(16, Math.min(60, Math.round(len / 3)));
      let pos = 0, neg = 0, both = 0, n = 0;
      for (let k = 0; k < NS; k++) {
        const t = 0.04 + 0.92 * (k + 0.5) / NS, px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
        if (px < 1 || py < 1 || px > W - 2 || py > H - 2) continue;
        n++;
        let bp = 0, bn = 0;
        for (let o = -2; o <= 2; o++) {
          const x = Math.round(px + nx * o), y = Math.round(py + ny * o);
          if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
          const i2 = y * W + x, m = mag[i2]; if (m < T) continue;
          const d = (gx[i2] * nx + gy[i2] * ny) * 0.25 / m; // cosine between gradient and side normal
          if (d > 0.88) bp = 1; else if (d < -0.88) bn = 1;
        }
        if (bp && bn) both++; else { pos += bp; neg += bn; }   // dark/light on both sides = printed line, not a paper edge
      }
      if (n < NS * 0.5) { sides.push(0.3); continue; }
      // consistent polarity along the side; up to ~1/4 of it may be hidden (finger, object, glare)
      sides.push(Math.min(1, Math.max(0, Math.max(pos, neg) - 0.5 * both) / (OCC * n)));
    }
    const mean = (sides[0] + sides[1] + sides[2] + sides[3]) / 4, mn = Math.min(...sides);
    return { sides, support: 0.55 * mean + 0.45 * mn };
  }

  function quadFromLines(l1, l2, l3, l4, W, H) {
    // l1,l2 opposite; l3,l4 opposite
    const p = [intersect(l1, l3), intersect(l3, l2), intersect(l2, l4), intersect(l4, l1)];
    if (p.some(v => !v)) return null;
    const mx = 0.03 * W, my = 0.03 * H;
    for (const v of p) if (v[0] < -mx || v[1] < -my || v[0] > W - 1 + mx || v[1] > H - 1 + my) return null;
    const q = p.map(v => [clamp(v[0], 0, W - 1), clamp(v[1], 0, H - 1)]);
    return isConvex(q) ? orderQuad(q) : null;
  }

  /** Snap sides to the strongest aligned edge nearby with a robust line fit. */
  function refineQuadG(q, G, W, H, T, R) {
    const { gx, gy, mag } = G;
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      const pts = [];
      const NS = Math.max(20, Math.min(80, Math.round(len / 2)));
      for (let k = 0; k < NS; k++) {
        const t = 0.06 + 0.88 * (k + 0.5) / NS, px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
        let best = 0, bo = 0, bm = -1, bp = 0;
        for (let o = -R; o <= R; o++) {
          const x = Math.round(px + nx * o), y = Math.round(py + ny * o);
          if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
          const i2 = y * W + x, m = mag[i2]; if (m < T) continue;
          const d = (gx[i2] * nx + gy[i2] * ny) * 0.25 / m;
          if (Math.abs(d) < 0.85) continue;
          if (m > bm) { bm = m; bo = o; bp = d > 0 ? 1 : -1; best = 1; }
        }
        if (best) {
          // sub-pixel peak by parabola on the magnitude profile
          const f = (o) => { const x = Math.round(px + nx * o), y = Math.round(py + ny * o); return (x < 0 || y < 0 || x >= W || y >= H) ? 0 : mag[y * W + x]; };
          const m0 = f(bo - 1), m1 = f(bo), m2 = f(bo + 1), den = m0 - 2 * m1 + m2;
          const sub = den < 0 ? clamp(0.5 * (m0 - m2) / den, -0.5, 0.5) : 0;
          pts.push([px + nx * (bo + sub), py + ny * (bo + sub), bo + sub, bp]);
        }
      }
      if (pts.length < 8) { lines.push(null); continue; }
      // keep the dominant polarity, then points near the median offset
      const pol = pts.reduce((s, p) => s + p[3], 0) >= 0 ? 1 : -1;
      let P = pts.filter(p => p[3] === pol);
      const offs = P.map(p => p[2]).sort((x, y) => x - y), med = offs[offs.length >> 1];
      P = P.filter(p => Math.abs(p[2] - med) <= 1.5);
      if (P.length < 8) { lines.push(null); continue; }
      let mx = 0, my = 0; for (const p of P) { mx += p[0]; my += p[1]; } mx /= P.length; my /= P.length;
      let sxx = 0, sxy = 0, syy = 0; for (const p of P) { const u = p[0] - mx, v = p[1] - my; sxx += u * u; sxy += u * v; syy += v * v; }
      const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      lines.push({ px: mx, py: my, dx: Math.cos(ang), dy: Math.sin(ang) });
    }
    const out = q.map(p => p.slice());
    for (let i = 0; i < 4; i++) {
      const L1 = lines[(i + 3) % 4], L2 = lines[i];
      if (!L1 || !L2) continue;
      const den = L1.dx * L2.dy - L1.dy * L2.dx; if (Math.abs(den) < 0.2) continue;
      const t = ((L2.px - L1.px) * L2.dy - (L2.py - L1.py) * L2.dx) / den;
      const x = L1.px + L1.dx * t, y = L1.py + L1.dy * t;
      if (Math.hypot(x - q[i][0], y - q[i][1]) <= 2 * R + 1) out[i] = [clamp(x, 0, W - 1), clamp(y, 0, H - 1)];
    }
    return isConvex(out) ? out : q;
  }

  /**
   * Find the document quadrilateral in an RGBA image.
   * opts.prev: previous quad in source px (live tracking), opts.fast: fewer candidates.
   * Returns {quad:[[x,y]x4] in source px (TL,TR,BR,BL), confidence 0..1} or null.
   */
  function detectDocument(rgba, w, h, maxSide, opts) { return detectAt(rgba, w, h, maxSide || 640, opts || {}); }

  function detectAt(rgba, w, h, maxSide, opts) {
    const d = downLab(rgba, w, h, maxSide || 640);
    const W = d.W, H = d.H, N = W * H, s = d.scale;
    const chs = [d.L, d.A, d.B].map(c => boxBlur(boxBlur(c, W, H, 1), W, H, 1));
    const G = colorGradient(chs, W, H);
    const pHi = percentile(G.mag, 0.8, 256);
    const T = Math.max(3, Math.min(14, pHi * 0.55));
    const edges = nms(G, W, H, T);
    dropStrokes(edges, G, W, H);
    const lines = houghLines(edges, G, W, H, opts.fast ? 22 : 30);
    // the frame border acts as a line when the page runs off the picture
    const border = [{ th: 0, rho: 0 }, { th: 0, rho: W - 1 }, { th: Math.PI / 2, rho: 0 }, { th: Math.PI / 2, rho: H - 1 }]
      .map(l => ({ ...l, c: Math.cos(l.th), s: Math.sin(l.th), v: 0, border: true }));
    const all = lines.concat(border);

    const cands = [];
    const consider = (q, tag) => {
      if (!q || !isConvex(q) || !angleOk(q)) return;
      const area = polyArea(q) / N; if (area < 0.06 || area > 0.995) return;
      const sc = scoreQuad(q, G, W, H, T); if (!sc) return;
      const borderSides = sc.sides.filter(v => v === BORDER_SIDE).length; if (borderSides > 2) return;
      const areaF = 0.8 + 0.2 * Math.min(1, area / 0.3);
      cands.push({ q, area, support: sc.support, sides: sc.sides, tag, score: sc.support * areaF });
    };

    // 1) quads from pairs of roughly-parallel lines
    const minSep = 0.12 * Math.min(W, H);
    const pairs = [];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.border && b.border) { /* both borders: allowed (page wider than frame) */ }
      if (lineAngleDiff(a, b) > 0.5) continue;               // ~29 deg
      // distance between the lines near the image centre
      const cx = W / 2, cy = H / 2, da = cx * a.c + cy * a.s - a.rho, pa = [cx - da * a.c, cy - da * a.s];
      const sep = Math.abs(pa[0] * b.c + pa[1] * b.s - b.rho);
      if (sep < minSep) continue;
      pairs.push([a, b, Math.atan2(a.s + b.s * Math.sign(a.c * b.c + a.s * b.s), a.c + b.c * Math.sign(a.c * b.c + a.s * b.s))]);
    }
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
      const P = pairs[i], Q = pairs[j];
      if (P[0] === Q[0] || P[0] === Q[1] || P[1] === Q[0] || P[1] === Q[1]) continue;
      let dd = Math.abs(P[2] - Q[2]) % Math.PI; if (dd > Math.PI / 2) dd = Math.PI - dd;
      if (dd < 0.75) continue;                                 // the two pairs must cross at > ~43 deg
      consider(quadFromLines(P[0], P[1], Q[0], Q[1], W, H), 'lines');
    }

    // 2) region-based candidates (good for rounded / blurred edges)
    const g = chs[0];
    const addFromMask = (mask, tag) => {
      const comp = largestComponent(mask, W, H);
      if (comp.count < N * 0.06) return;
      const q = maxQuad(hullOfMask(comp.mask, W, H)); if (!q) return;
      consider(orderQuad(q), tag);
    };
    for (const [thr, dil, tg] of [[T, 1, 'edge'], [T * 0.6, 2, 'soft']]) {
      let e = new Uint8Array(N); for (let i = 0; i < N; i++) e[i] = G.mag[i] > thr ? 1 : 0;
      e = morph(e, W, H, dil, true);
      const bg = borderFill(e, W, H), fg = new Uint8Array(N); for (let i = 0; i < N; i++) fg[i] = bg[i] ? 0 : 1;
      addFromMask(fg, tg);
    }
    const gh = new Uint32Array(256); for (let i = 0; i < N; i++) gh[clamp(g[i] | 0, 0, 255)]++;
    const ot = otsu(gh, N);
    let br = new Uint8Array(N); for (let i = 0; i < N; i++) br[i] = g[i] > ot ? 1 : 0;
    br = morph(morph(br, W, H, 3, true), W, H, 3, false);
    addFromMask(br, 'bright');

    // 3) live tracking: the previous answer competes with a small bonus (stops flicker)
    if (opts.prev) {
      const pq = opts.prev.map(p => [clamp(p[0] / s, 0, W - 1), clamp(p[1] / s, 0, H - 1)]);
      const before = cands.length; consider(orderQuad(pq), 'prev');
      if (cands.length > before) cands[cands.length - 1].score *= 1.06;
    }

    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    // prefer an enclosing candidate that is nearly as good (page edge vs. a printed frame inside it)
    let best = cands[0];
    for (const c of cands.slice(1, 40)) {
      if (c.area > best.area * 1.15 && c.score > best.score * 0.85 && Math.min(...c.sides) > 0.4 && contains(c.q, best.q)) best = c;
    }
    const R = Math.max(3, Math.round(Math.max(W, H) / 150));
    const q = refineQuadG(best.q, G, W, H, T * 0.7, R);
    return {
      quad: q.map(p => [clamp(p[0] * s, 0, w - 1), clamp(p[1] * s, 0, h - 1)]),
      confidence: clamp((best.support - 0.3) / 0.45, 0, 1),
      area: best.area, method: best.tag
    };
  }

  /** Fraction of the quad's interior that shares the dominant (paper) tone and colour. */
  function paperness(q, chs, W, H) {
    const [L, A, B] = chs, n = 18, vals = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const u = 0.06 + 0.88 * (i + 0.5) / n, v = 0.06 + 0.88 * (j + 0.5) / n;
      const x = (1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]);
      const y = (1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1]);
      const k = clamp(Math.round(y), 0, H - 1) * W + clamp(Math.round(x), 0, W - 1);
      vals.push([L[k], A[k], B[k]]);
    }
    const Ls = vals.map(v => v[0]).sort((a, b) => a - b), ref = Ls[Math.floor(Ls.length * 0.8)];
    const near = vals.filter(v => v[0] >= ref * 0.82);
    const ma = near.reduce((s, v) => s + v[1], 0) / near.length, mb = near.reduce((s, v) => s + v[2], 0) / near.length;
    let ok = 0;
    for (const v of vals) if (Math.abs(v[0] - ref) <= Math.max(14, ref * 0.16) && Math.abs(v[1] - ma) < 12 && Math.abs(v[2] - mb) < 12) ok++;
    return ok / vals.length;
  }

  function contains(outer, inner) {
    for (const p of inner) {
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const c = cross(outer[i], outer[(i + 1) % 4], p);
        const sg = c > 0 ? 1 : c < 0 ? -1 : 0; if (!sg) continue;
        if (!sign) sign = sg; else if (sg !== sign) return false;
      }
    }
    return true;
  }

  // ---------- perspective warp ----------
  function solve(A, b) { // Gaussian elimination, n x n
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
      for (let r = i + 1; r < n; r++) {
        const f = A[r][i] / A[i][i];
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
    return x;
  }
  /** Homography mapping points src[i] -> dst[i] */
  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const hm = solve(A, b); hm.push(1); return hm;
  }

  /** Natural output size for a quad, capped to maxSide, with A4/Letter snapping. */
  function outputSize(q, maxSide) {
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    let W = Math.max(d(q[0], q[1]), d(q[3], q[2]));
    let H = Math.max(d(q[0], q[3]), d(q[1], q[2]));
    const r = Math.max(W, H) / Math.min(W, H);
    for (const std of [Math.SQRT2, 11 / 8.5]) { // A-series, US Letter
      if (Math.abs(r - std) / std < 0.06) { if (W > H) W = H * std; else H = W * std; break; }
    }
    const s = Math.min(1, maxSide / Math.max(W, H));
    return { w: Math.max(16, Math.round(W * s)), h: Math.max(16, Math.round(H * s)) };
  }

  function warp(rgba, w, h, quad, ow, oh) {
    const dst = [[0, 0], [ow, 0], [ow, oh], [0, oh]];
    const H = homography(dst, quad); // output -> source
    const out = new Uint8ClampedArray(ow * oh * 4);
    // supersample when shrinking a lot
    const srcW = Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]);
    const ss = srcW / ow > 1.6 ? 2 : 1;
    const offs = ss === 1 ? [0.5] : [0.25, 0.75];
    const n = offs.length * offs.length;
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        let r = 0, g = 0, b = 0;
        for (const oy of offs) for (const ox of offs) {
          const X = x + ox, Y = y + oy;
          const z = H[6] * X + H[7] * Y + 1;
          let sx = (H[0] * X + H[1] * Y + H[2]) / z - 0.5, sy = (H[3] * X + H[4] * Y + H[5]) / z - 0.5;
          sx = clamp(sx, 0, w - 1.001); sy = clamp(sy, 0, h - 1.001);
          const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
          const p = (y0 * w + x0) * 4, q = p + w * 4;
          const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
          r += rgba[p] * w00 + rgba[p + 4] * w10 + rgba[q] * w01 + rgba[q + 4] * w11;
          g += rgba[p + 1] * w00 + rgba[p + 5] * w10 + rgba[q + 1] * w01 + rgba[q + 5] * w11;
          b += rgba[p + 2] * w00 + rgba[p + 6] * w10 + rgba[q + 2] * w01 + rgba[q + 6] * w11;
        }
        const o = (y * ow + x) * 4;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
      }
    }
    return out;
  }

  function rotate90(rgba, w, h, cw) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const nx = cw ? h - 1 - y : y, ny = cw ? x : w - 1 - x;
      const s = (y * w + x) * 4, d = (ny * h + nx) * 4;
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = 255;
    }
    return out;
  }

  // ---------- quality checks ----------
  /** Variance of Laplacian on a ~1000px gray version. Higher = sharper. */
  function sharpness(rgba, w, h) {
    const d = downGray(rgba, w, h, 1000);
    const g = d.g, W = d.w, H = d.h; let s = 0, s2 = 0, n = 0;
    for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W];
      s += l; s2 += l * l; n++;
    }
    const m = s / n; return s2 / n - m * m;
  }
  /** Fraction of blown-out (specular glare) pixels. */
  function glare(rgba, w, h) {
    let n = 0, c = 0;
    for (let i = 0; i < w * h * 4; i += 4 * 7) { c++; if (rgba[i] > 250 && rgba[i + 1] > 250 && rgba[i + 2] > 250) n++; }
    return n / c;
  }

  // ---------- enhancement ----------
  /**
   * Estimate the paper/illumination field per channel at low resolution.
   * Text, lines and small graphics are removed with a grayscale closing.
   */
  function backgroundField(rgba, w, h) {
    const B = Math.max(4, Math.round(Math.max(w, h) / 160));
    const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
    const ch = [new Float32Array(bw * bh), new Float32Array(bw * bh), new Float32Array(bw * bh)];
    // block 85th-percentile-ish: average of block mean and block max biases toward paper
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      const s = [0, 0, 0], mx = [0, 0, 0]; let n = 0;
      const y1 = Math.min(h, (by + 1) * B), x1 = Math.min(w, (bx + 1) * B);
      for (let y = by * B; y < y1; y += 2) for (let x = bx * B; x < x1; x += 2) {
        const p = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) { const v = rgba[p + c]; s[c] += v; if (v > mx[c]) mx[c] = v; }
        n++;
      }
      for (let c = 0; c < 3; c++) ch[c][by * bw + bx] = 0.5 * (s[c] / n) + 0.5 * mx[c];
    }
    const R = Math.max(3, Math.round(Math.min(bw, bh) / 14));
    const maxF = (a, r, isMax) => { // separable running max/min (simple O(n*r) is fine at this size)
      const t = new Float32Array(a.length), o = new Float32Array(a.length);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        let m = isMax ? -1 : 1e9;
        for (let k = Math.max(0, x - r); k <= Math.min(bw - 1, x + r); k++) { const v = a[y * bw + k]; m = isMax ? (v > m ? v : m) : (v < m ? v : m); }
        t[y * bw + x] = m;
      }
      for (let x = 0; x < bw; x++) for (let y = 0; y < bh; y++) {
        let m = isMax ? -1 : 1e9;
        for (let k = Math.max(0, y - r); k <= Math.min(bh - 1, y + r); k++) { const v = t[k * bw + x]; m = isMax ? (v > m ? v : m) : (v < m ? v : m); }
        o[y * bw + x] = m;
      }
      return o;
    };
    const field = ch.map(a => boxBlur(maxF(maxF(a, R, true), R, false), bw, bh, Math.max(1, R >> 1)));
    return { field, bw, bh, B };
  }

  function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /**
   * Enhance a flat (already warped) page.
   * mode: 'color' (shadow-free, white paper, vivid ink), 'gray', 'bw', 'none'
   * Returns new RGBA buffer.
   */
  function enhance(rgba, w, h, mode) {
    const out = new Uint8ClampedArray(rgba.length);
    if (mode === 'none') { out.set(rgba); return out; }
    const N = w * h;
    const bgf = backgroundField(rgba, w, h);
    const { field, bw, bh, B } = bgf;
    // reference paper level (90th percentile of field luminance)
    const fl = new Float32Array(bw * bh);
    for (let i = 0; i < bw * bh; i++) fl[i] = 0.299 * field[0][i] + 0.587 * field[1][i] + 0.114 * field[2][i];
    const sorted = Array.from(fl).sort((a, b) => a - b);
    const paperRef = Math.max(40, sorted[Math.floor(sorted.length * 0.9)]);
    const floor = 0.5 * paperRef;

    // pass 1: normalise by illumination -> L buffer + rgb into out
    const L = new Uint8Array(N);
    const hist = new Uint32Array(256);
    for (let y = 0; y < h; y++) {
      const fy = clamp((y + 0.5) / B - 0.5, 0, bh - 1.001), y0 = fy | 0, ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = clamp((x + 0.5) / B - 0.5, 0, bw - 1.001), x0 = fx | 0, tx = fx - x0;
        const i00 = y0 * bw + x0, i10 = i00 + 1, i01 = i00 + bw, i11 = i01 + 1;
        const p = (y * w + x) * 4;
        // luminance-based illumination (keeps colours) + per-channel white balance
        let bl = 0; const gains = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
          const f = field[c];
          const v = (f[i00] * (1 - tx) + f[i10] * tx) * (1 - ty) + (f[i01] * (1 - tx) + f[i11] * tx) * ty;
          gains[c] = v;
        }
        bl = 0.299 * gains[0] + 0.587 * gains[1] + 0.114 * gains[2];
        const eff = Math.max(bl, floor);
        const k = eff / bl;
        let r = rgba[p] / (gains[0] * k), g = rgba[p + 1] / (gains[1] * k), b = rgba[p + 2] / (gains[2] * k);
        // r,g,b ~ 1.0 on paper
        out[p] = clamp(r * 200, 0, 255); out[p + 1] = clamp(g * 200, 0, 255); out[p + 2] = clamp(b * 200, 0, 255); out[p + 3] = 255;
        const l = clamp((0.299 * r + 0.587 * g + 0.114 * b) * 200, 0, 255) | 0;
        L[y * w + x] = l; hist[l]++;
      }
    }
    // paper is ~200 in this intermediate scale; derive black point from 0.5th percentile
    let acc = 0, black = 0; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= N * 0.005) { black = i; break; } }
    black = Math.min(black, 90);
    const white = 200 * 0.9; // everything >= 90% of paper becomes pure white

    if (mode === 'bw') {
      // threshold between ink and paper (Otsu on the flattened luminance), soft edges for anti-aliasing
      let t = otsu(hist, N);
      t = clamp(t, black + 0.45 * (white - black), black + 0.85 * (white - black));
      const blur = boxBlur(L, w, h, 1);
      for (let i = 0; i < N; i++) {
        const v = 1.5 * L[i] - 0.5 * blur[i]; // light sharpening before threshold
        const o = smoothstep(t - 14, t + 10, v) * 255;
        const p = i * 4; out[p] = out[p + 1] = out[p + 2] = o;
      }
      return out;
    }

    // levels + gentle contrast curve
    const lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      let v = clamp((i - black) / (white - black), 0, 1);
      v = Math.pow(v, 1.25);            // deepen ink / midtones
      lut[i] = Math.round(v * 255);
    }
    // unsharp mask on luminance
    const blurL = boxBlur(L, w, h, 1);
    const sat = mode === 'color' ? 1.25 : 0;
    for (let i = 0; i < N; i++) {
      const p = i * 4;
      const sharpL = clamp(L[i] + 0.8 * (L[i] - blurL[i]), 0, 255);
      const Ln = lut[sharpL | 0];
      if (mode === 'gray') { out[p] = out[p + 1] = out[p + 2] = Ln; continue; }
      const l0 = Math.max(1, L[i]);
      // chroma relative to luminance, boosted, recombined with corrected luminance
      for (let c = 0; c < 3; c++) {
        const chroma = (out[p + c] - l0) / 200 * 255;
        out[p + c] = clamp(Ln + chroma * sat * (Ln / 255 * 0.7 + 0.3), 0, 255);
      }
    }
    return out;
  }

  /** Full still-image pipeline. */
  function processPage(rgba, w, h, quad, opts) {
    opts = opts || {};
    const size = outputSize(quad, opts.maxSide || 2800);
    let flat = warp(rgba, w, h, quad, size.w, size.h);
    let W = size.w, H = size.h;
    const rot = ((opts.rotate || 0) % 360 + 360) % 360;
    for (let r = 0; r < rot; r += 90) { flat = rotate90(flat, W, H, true); const t = W; W = H; H = t; }
    const checks = { sharpness: sharpness(flat, W, H), glare: glare(flat, W, H) };
    return { flat, w: W, h: H, checks };
  }

  const api = {
    detectDocument, warp, outputSize, enhance, rotate90, sharpness, glare, processPage,
    orderQuad, homography, _internals: { downGray, boxBlur, sobel, otsu, morph, hullOfMask, maxQuad, edgeSupport, downLab, colorGradient, nms, dropStrokes, houghLines, percentile, scoreQuad }
  };
  root.DVImg = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
