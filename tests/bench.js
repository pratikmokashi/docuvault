// node bench.js <dir> [imgproc path] -> success rates of detectDocument
const fs = require('fs'), path = require('path');
const dir = process.argv[2], lib = process.argv[3] || path.join(__dirname, '../app/imgproc.js');
const DV = require(lib);
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
function order(q) { // same convention as detector: TL = min(x+y), then clockwise
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let k = 0, mn = 1e9; s.forEach((p, i) => { if (p[0] + p[1] < mn) { mn = p[0] + p[1]; k = i; } });
  return [0, 1, 2, 3].map(i => s[(k + i) % 4]);
}
let ok = 0, precise = 0, none = 0, t = 0; const fails = [];
for (const f of files) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, f)));
  const raw = new Uint8ClampedArray(fs.readFileSync(path.join(dir, f.replace('.json', '.rgba'))));
  const t0 = Date.now();
  const r = DV.detectDocument(raw, m.w, m.h, +(process.env.SIDE || 800));
  t += Date.now() - t0;
  const diag = Math.hypot(m.w, m.h);
  if (!r) { none++; fails.push(f + ' none ' + m.bg + '/' + m.doc); continue; }
  const gt = order(m.corners), q = order(r.quad);
  // best cyclic alignment (robust to ordering ambiguity on ~45deg rotations)
  let err = 1e9; for (let s = 0; s < 4; s++) err = Math.min(err, Math.max(...q.map((p, i) => Math.hypot(p[0] - gt[(i + s) % 4][0], p[1] - gt[(i + s) % 4][1]))));
  const e = err / diag;
  if (e < 0.02) ok++; else fails.push(`${f} err=${(e * 100).toFixed(1)}% conf=${r.confidence.toFixed(2)} ${r.method} ${m.bg}/${m.doc}`);
  if (e < 0.006) precise++;
}
const n = files.length;
console.log(`n=${n}  found(<2% diag)=${ok} (${(100 * ok / n).toFixed(0)}%)  precise(<0.6%)=${precise}  none=${none}  avg ${(t / n).toFixed(0)} ms`);
if (process.env.V) console.log(fails.join('\n'));
