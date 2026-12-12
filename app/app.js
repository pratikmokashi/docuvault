/* DocuVault — app logic */
{
'use strict';
const $ = (s) => document.querySelector(s);
const DEFAULT_CATS = ['Identity', 'Finance', 'Bills', 'Invoices', 'Tax', 'Medical', 'Property', 'Vehicle', 'Insurance', 'Education', 'Work', 'Warranty', 'Receipts', 'Other'];
let CATS = DEFAULT_CATS.slice();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + '-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = (s) => parseDay(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const NATIVE = !!window.DVNative;   // running inside the Android app
const catColor = (name) => { let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360; return `hsl(${h} 52% 42%)`; };

// ---------------- settings ----------------
const S = { mode: 'color', quality: 2400, capture: 'photo', autoLock: 5, ocr: 'on', ocrLang: 'eng' };
async function loadSettings() {
  for (const k of Object.keys(S)) S[k] = await Vault.getSetting(k, S[k]);
}
async function loadCategories() {
  const c = await Vault.getSecure('categories', null);
  CATS = Array.isArray(c) && c.length ? c : DEFAULT_CATS.slice();
  for (const d of Vault.listDocs()) if (d.category && !CATS.includes(d.category)) CATS.push(d.category);
}
const saveCategories = () => Vault.setSecure('categories', CATS);

// ---------------- UI helpers ----------------
let current = null;
function show(id, opts = {}) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  if (!opts.replace && !NATIVE && current && current !== id && id !== 's-lock' && current !== 's-lock') history.pushState({ s: id }, '');
  current = id;
}
window.addEventListener('popstate', () => { handleBack(); });
// Android back button (called by the native shell): 'exit' lets the app close
window.dvBack = () => {
  if ($('#dlg').classList.contains('on')) { $('#dlg-no').click(); return 'handled'; }
  if ($('#zoom').classList.contains('on')) { $('#zoom').classList.remove('on'); return 'handled'; }
  if (current === 's-home' && homeView === 'time' && catFilter !== 'All') { catFilter = 'All'; homeView = 'cats'; renderHome(); return 'handled'; }
  if (current === 's-home' || current === 's-lock') return 'exit';
  handleBack(); return 'handled';
};
function handleBack() {
  if ($('#zoom').classList.contains('on')) { $('#zoom').classList.remove('on'); return; }
  const map = { 's-cam': closeCamera, 's-crop': () => backToFilterOrCamera(), 's-filter': () => retake(), 's-save': () => saveBack(), 's-doc': () => goHome(), 's-settings': () => goHome() };
  (map[current] || (() => {}))();
}
let toastT;
function toast(msg, ms = 2400) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }
function dialog(title, msg, yes, danger, input) {
  return new Promise(res => {
    $('#dlg-t').textContent = title; $('#dlg-m').textContent = msg; $('#dlg-m').hidden = !msg;
    $('#dlg-yes').textContent = yes; $('#dlg-yes').style.background = danger ? 'var(--danger)' : '';
    const inp = $('#dlg-in'); inp.hidden = input === undefined; if (input !== undefined) inp.value = input;
    $('#dlg').classList.add('on'); if (input !== undefined) setTimeout(() => { inp.focus(); inp.select(); }, 30);
    const done = (v) => { $('#dlg').classList.remove('on'); $('#dlg-yes').onclick = $('#dlg-no').onclick = inp.onkeydown = null; res(v); };
    $('#dlg-yes').onclick = () => done(input === undefined ? true : inp.value.trim());
    $('#dlg-no').onclick = () => done(input === undefined ? false : null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') $('#dlg-yes').click(); };
  });
}
const confirmDlg = (t, m, yes = 'OK', danger = false) => dialog(t, m, yes, danger);
const promptDlg = (t, value = '', yes = 'OK', m = '') => dialog(t, m, yes, false, value);

// Native bridge: stream the blob to the Android side in base64 chunks, then save or share it
async function nativeSend(blob, name, action) {
  DVNative.begin(name, blob.type || 'application/octet-stream');
  const CH = 786432; // multiple of 3 so base64 chunks concatenate cleanly
  for (let o = 0; o < blob.size; o += CH) {
    const u8 = new Uint8Array(await blob.slice(o, o + CH).arrayBuffer());
    let bin = ''; for (let i = 0; i < u8.length; i += 32768) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
    DVNative.append(btoa(bin));
  }
  DVNative.finish(action);
}
window.dvNativeResult = (st) => { if (st === 'saved') toast('Saved'); };
function download(blob, name) {
  if (NATIVE) { nativeSend(blob, name, 'save').catch(e => toast('Could not save: ' + e.message)); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function shareFile(blob, name, title) {
  if (NATIVE) { await nativeSend(blob, name, 'share'); return true; }
  const f = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f], title }); return true; } catch (e) { if (e.name === 'AbortError') return true; }
  }
  download(blob, name); toast('Sharing not supported here — saved the file instead'); return false;
}
const safeName = (s) => (s || 'document').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';

// ---------------- workers ----------------
function makeWorker() {
  const w = new Worker('worker.js'); let n = 0; const pending = new Map();
  w.onmessage = (e) => { const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id); e.data.ok ? p.res(e.data.result) : p.rej(new Error(e.data.error)); };
  return { call(msg, transfer) { return new Promise((res, rej) => { const id = ++n; pending.set(id, { res, rej }); w.postMessage({ ...msg, id }, transfer || []); }); } };
}
const liveW = makeWorker();    // live edge detection
const prevW = makeWorker();    // detection + fast previews of the current photo
const finalW = makeWorker();   // full-resolution pages, in the background

// ---------------- lock / unlock ----------------
let creating = false;
async function initLock() {
  creating = !(await Vault.isInitialized());
  $('#lock-sub').textContent = creating ? 'Create a passphrase to protect your documents' : 'Unlock your vault';
  $('#pass2-wrap').hidden = !creating; $('#lock-note').hidden = !creating;
  $('#lock-btn').textContent = creating ? 'Create vault' : 'Unlock';
  $('#pass1').autocomplete = creating ? 'new-password' : 'current-password';
  $('#pass1').value = $('#pass2').value = ''; $('#lock-err').textContent = '';
  show('s-lock', { replace: true });
  setTimeout(() => $('#pass1').focus(), 50);
}
$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p1 = $('#pass1').value, err = $('#lock-err'); err.textContent = '';
  $('#lock-btn').disabled = true; $('#lock-btn').textContent = creating ? 'Creating…' : 'Unlocking…';
  try {
    if (creating) {
      if (p1.length < 10) { err.textContent = 'Use at least 10 characters.'; return; }
      if (p1 !== $('#pass2').value) { err.textContent = 'Passphrases do not match.'; return; }
      await Vault.create(p1);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } else if (!(await Vault.unlock(p1))) { err.textContent = 'Wrong passphrase.'; return; }
    $('#pass1').value = $('#pass2').value = '';
    await loadSettings(); await loadCategories();
    goHome(true);
    setTimeout(ocrPump, 1500);
  } catch (ex) { err.textContent = ex.message; }
  finally { $('#lock-btn').disabled = false; $('#lock-btn').textContent = creating ? 'Create vault' : 'Unlock'; }
});
function lockNow() {
  stopCamera(); discardPage(); session = null; Vault.lock();
  document.querySelectorAll('img').forEach(i => { if (i.src.startsWith('blob:')) URL.revokeObjectURL(i.src); });
  $('#timeline').innerHTML = ''; $('#doc-pages').innerHTML = '';
  initLock();
}
$('#btn-lock').onclick = lockNow;

// auto-lock: on inactivity and after being in the background
let lastAct = Date.now(), hiddenAt = 0;
['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, () => { lastAct = Date.now(); }, true));
setInterval(() => { if (Vault.isUnlocked() && !['s-cam', 's-crop', 's-filter', 's-save'].includes(current) && Date.now() - lastAct > S.autoLock * 60000) lockNow(); }, 15000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); if (current === 's-cam') stopCamera(); } // release the camera in the background
  else {
    if (Vault.isUnlocked() && hiddenAt && Date.now() - hiddenAt > S.autoLock * 60000) { lockNow(); return; }
    if (current === 's-cam' && !capturing) openCamera();
  }
});

// ---------------- home: timeline + categories ----------------
let catFilter = 'All', homeView = 'time';
function goHome(fresh) {
  show('s-home', { replace: true });
  if (fresh) { $('#q').value = ''; catFilter = 'All'; homeView = 'time'; }
  renderHome();
}
function matches(d, terms) {
  const hay = [d.title, d.category, d.notes, (d.tags || []).join(' '), d.docDate, fmtDay(d.docDate), parseDay(d.docDate).toLocaleDateString(undefined, { month: 'long' }),
    ...d.pages.map(p => p.text || '')].join(' ').toLowerCase();
  return terms.every(t => hay.includes(t));
}
const docRow = (d) => `<button class="doc" data-id="${esc(d.id)}">${d.thumb ? `<img src="${esc(d.thumb)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
  <div style="flex:1"><div class="t">${esc(d.title)}</div><div class="m">${esc(fmtDay(d.docDate))} · ${esc(d.category)} · ${d.pages.length} page${d.pages.length > 1 ? 's' : ''}</div>
  <div>${(d.tags || []).slice(0, 4).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div></div></button>`;
async function renderHome() {
  const docs = Vault.listDocs();
  const terms = $('#q').value.toLowerCase().split(/\s+/).filter(Boolean);
  $('#v-time').classList.toggle('on', homeView === 'time'); $('#v-cats').classList.toggle('on', homeView === 'cats');
  $('.seg').hidden = docs.length === 0;
  const counts = {}; docs.forEach(d => counts[d.category] = (counts[d.category] || 0) + 1);
  const tl = $('#timeline');
  if (homeView === 'cats' && !terms.length && docs.length) {
    $('#cats').hidden = true;
    const all = CATS.concat(Object.keys(counts).filter(c => !CATS.includes(c)));
    const used = all.filter(c => counts[c]), empty = all.filter(c => !counts[c]);
    const card = (c) => {
      const ds = docs.filter(d => d.category === c).sort((a, b) => b.docDate.localeCompare(a.docDate));
      const latest = ds[0];
      return `<button class="cat${ds.length ? '' : ' empty-cat'}" data-c="${esc(c)}"><div class="ci" style="background:${catColor(c)}">${esc(c.slice(0, 1).toUpperCase())}</div>
        <div style="flex:1"><div class="t">${esc(c)}</div><div class="m">${ds.length ? `${ds.length} document${ds.length > 1 ? 's' : ''} · latest ${esc(fmtDay(latest.docDate))}` : 'Empty'}</div></div>
        <svg class="i" viewBox="0 0 24 24" style="color:var(--muted)"><path d="m9 18 6-6-6-6"/></svg></button>`;
    };
    tl.innerHTML = '<div style="height:4px"></div>' + used.map(card).join('') +
      (empty.length ? `<div class="month"><span>No documents yet</span><span>${empty.length}</span></div>` + empty.map(card).join('') : '');
  } else {
    const cats = ['All', ...CATS.filter(c => counts[c]), ...Object.keys(counts).filter(c => !CATS.includes(c))];
    if (!cats.includes(catFilter)) catFilter = 'All';
    $('#cats').innerHTML = cats.map(c => `<button class="chip${c === catFilter ? ' on' : ''}" data-c="${esc(c)}">${esc(c)}${c === 'All' ? '' : ' · ' + counts[c]}</button>`).join('');
    $('#cats').hidden = docs.length === 0;
    const list = docs.filter(d => (catFilter === 'All' || d.category === catFilter) && matches(d, terms))
      .sort((a, b) => b.docDate.localeCompare(a.docDate) || b.created - a.created);
    if (!docs.length) {
      tl.innerHTML = `<div class="empty"><svg class="i" viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg><p><b>Your vault is empty</b></p><p>Tap <b>Scan</b> and point the camera at a document. It finds the edges, flattens the page and cleans it up for you.</p></div>`;
    } else if (!list.length) {
      tl.innerHTML = `<div class="empty"><p>No documents match.</p></div>`;
    } else {
      let html = '', lastKey = '';
      const groups = {}; list.forEach(d => { const k = d.docDate.slice(0, 7); groups[k] = (groups[k] || 0) + 1; });
      for (const d of list) {
        const k = d.docDate.slice(0, 7);
        if (k !== lastKey) { lastKey = k; html += `<div class="month"><span>${esc(parseDay(k + '-01').toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}</span><span>${groups[k]}</span></div>`; }
        html += docRow(d);
      }
      tl.innerHTML = html;
    }
  }
  const last = await Vault.getSetting('lastBackup', 0);
  const lastDoc = Math.max(0, ...docs.map(d => d.updated || 0));
  const stale = docs.length && (!last || (lastDoc > last && Date.now() - last > 7 * 864e5));
  $('#nag').hidden = !stale;
  $('#nag-t').textContent = last ? `Last backup ${Math.round((Date.now() - last) / 864e5)} days ago` : 'No backup yet';
}
$('#q').addEventListener('input', renderHome);
$('#cats').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) { catFilter = b.dataset.c; renderHome(); } });
$('#timeline').addEventListener('click', e => {
  const b = e.target.closest('.doc'); if (b) { openDoc(b.dataset.id); return; }
  const c = e.target.closest('.cat'); if (c) { catFilter = c.dataset.c; homeView = 'time'; renderHome(); $('#timeline').scrollTop = 0; }
});
$('#v-time').onclick = () => { homeView = 'time'; renderHome(); };
$('#v-cats').onclick = () => { homeView = 'cats'; catFilter = 'All'; renderHome(); };
$('#fab').onclick = () => startScan(null);
$('#btn-settings').onclick = openSettings;
$('#nag-btn').onclick = openSettings;

// ---------------- scanning session ----------------
let session = null;  // {docId|null, pages:[{id, thumb, url, w, h, mode, blob, pending}], queue:[File]}
let page = null;     // page being reviewed: {full(ImageBitmap), fw, fh, sw, sh, k, quad, autoQuad, rotate, mode}

function startScan(docId) {
  session = { docId, pages: [], queue: [] };
  updateStack(); hideFreeze();
  show('s-cam'); openCamera();
}

// ---- camera ----
let stream = null, track = null, imageCapture = null, photoOpts = undefined, liveTimer = 0, liveBusy = false, torchOn = false;
let autoOn = true, lastQuad = null, smoothQuad = null, stableSince = 0, capturing = false, photoBroken = false;
const video = $('#video'), overlay = $('#overlay');
const small = document.createElement('canvas'); const sctx = small.getContext('2d', { willReadFrequently: true });

async function openCamera() {
  $('#cammsg').classList.remove('on');
  if (stream && track && track.readyState === 'live') { resumeLive(); return; }
  $('#pill').textContent = 'Starting camera…';
  if (stream) stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return camFail('This browser cannot open the camera here (it needs HTTPS).');
  const wantPhoto = S.capture === 'photo' && 'ImageCapture' in window && !photoBroken;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: wantPhoto ? 1920 : 3840 }, height: { ideal: wantPhoto ? 1080 : 2160 } } });
  } catch (e) { return camFail(e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access in settings, or pick a photo instead.' : 'Could not open the camera (' + e.name + ').'); }
  if (current !== 's-cam') { stopCamera(); return; }
  track = stream.getVideoTracks()[0];
  try { track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}); } catch (e) {}
  imageCapture = wantPhoto ? new ImageCapture(track) : null;
  if (imageCapture && photoOpts === undefined) {
    // cap very high-res sensors at ~12 MP: much faster to capture and decode, no visible loss on paper
    imageCapture.getPhotoCapabilities().then(c => {
      const iw = c && c.imageWidth; photoOpts = (iw && iw.max > 4032) ? { imageWidth: Math.max(iw.min || 0, 4032) } : null;
    }).catch(() => { photoOpts = null; });
  }
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  $('#cam-torch').hidden = !caps.torch; torchOn = false; $('#cam-torch').classList.remove('on');
  video.srcObject = stream;
  await video.play().catch(() => {});
  resumeLive();
}
function camFail(msg) { $('#cammsg-t').textContent = msg; $('#cammsg').classList.add('on'); $('#pill').textContent = ''; }
function resumeLive() { clearInterval(liveTimer); stableSince = 0; liveTimer = setInterval(liveTick, 90); }
function pauseCamera() { clearInterval(liveTimer); }
function stopCamera() {
  clearInterval(liveTimer);
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = track = imageCapture = null; video.srcObject = null; smoothQuad = null;
  const c = overlay.getContext('2d'); c.clearRect(0, 0, overlay.width, overlay.height);
}
$('#cam-torch').onclick = async () => {
  if (!track) return; torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch (e) { torchOn = false; }
  $('#cam-torch').classList.toggle('on', torchOn);
};
$('#cam-auto').onclick = () => { autoOn = !autoOn; $('#cam-auto').classList.toggle('on', autoOn); $('#cam-auto').setAttribute('aria-pressed', autoOn); stableSince = 0; setRing(0); };
async function closeCamera() {
  if (session && session.pages.length && !(await confirmDlg('Discard scan?', `${session.pages.length} scanned page(s) will be discarded.`, 'Discard', true))) return;
  stopCamera(); discardPage(); session = null; goHome();
}
$('#cam-close').onclick = closeCamera;
$('#cam-done').onclick = () => { if (session.pages.length) finishScan(); };

function setRing(f) { $('#ring').setAttribute('stroke-dashoffset', String(232.5 * (1 - f))); }
function videoToScreen() {
  const vw = video.videoWidth, vh = video.videoHeight, W = overlay.clientWidth, H = overlay.clientHeight;
  const s = Math.max(W / vw, H / vh);
  return { s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2 };
}
function drawOverlay(q, good) {
  const dpr = devicePixelRatio || 1, W = overlay.clientWidth, H = overlay.clientHeight;
  if (overlay.width !== Math.round(W * dpr)) { overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr); }
  const c = overlay.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  if (!q) return;
  const m = videoToScreen();
  c.beginPath(); q.forEach((p, i) => { const x = p[0] * m.s + m.ox, y = p[1] * m.s + m.oy; i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.closePath();
  c.fillStyle = good ? 'rgba(91,140,255,.22)' : 'rgba(255,255,255,.12)'; c.fill();
  c.lineWidth = 3; c.lineJoin = 'round'; c.strokeStyle = good ? '#5b8cff' : '#ffffffaa'; c.stroke();
}
function showFreeze() {
  const f = $('#freeze'), dpr = devicePixelRatio || 1, W = f.clientWidth || overlay.clientWidth, H = f.clientHeight || overlay.clientHeight;
  f.width = Math.round(W * dpr); f.height = Math.round(H * dpr);
  const m = videoToScreen(), c = f.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  try { c.drawImage(video, m.ox, m.oy, video.videoWidth * m.s, video.videoHeight * m.s); } catch (e) {}
  f.hidden = false; $('#cam-busy').classList.add('on');
}
function hideFreeze() { $('#freeze').hidden = true; $('#cam-busy').classList.remove('on'); }

async function liveTick() {
  if (liveBusy || capturing || !video.videoWidth || current !== 's-cam') return;
  liveBusy = true;
  try {
    const vw = video.videoWidth, vh = video.videoHeight, k = 400 / Math.max(vw, vh);
    small.width = Math.round(vw * k); small.height = Math.round(vh * k);
    sctx.drawImage(video, 0, 0, small.width, small.height);
    const id = sctx.getImageData(0, 0, small.width, small.height);
    let lum = 0; for (let i = 0; i < id.data.length; i += 64) lum += id.data[i + 1]; lum /= id.data.length / 64;
    const prev = smoothQuad ? smoothQuad.map(p => [p[0] * k, p[1] * k]) : null;
    const r = await liveW.call({ cmd: 'detect-live', buf: id.data.buffer, w: small.width, h: small.height, prev }, [id.data.buffer]);
    if (capturing || current !== 's-cam') return;
    const q = r && r.confidence > 0.3 ? r.quad.map(p => [p[0] / k, p[1] / k]) : null;
    const diag = Math.hypot(vw, vh);
    if (q) {
      if (smoothQuad) {
        const mv = Math.max(...q.map((p, i) => Math.hypot(p[0] - smoothQuad[i][0], p[1] - smoothQuad[i][1]))) / diag;
        smoothQuad = mv > 0.08 ? q : smoothQuad.map((p, i) => [p[0] * 0.4 + q[i][0] * 0.6, p[1] * 0.4 + q[i][1] * 0.6]);
        if (mv < 0.02 && r.confidence > 0.55) { if (!stableSince) stableSince = Date.now(); } else stableSince = 0;
      } else { smoothQuad = q; stableSince = 0; }
      lastQuad = smoothQuad;
    } else { smoothQuad = null; stableSince = 0; }
    const good = !!(q && r.confidence > 0.55);
    drawOverlay(smoothQuad, good);
    let hint = 'Point at a document';
    if (lum < 55) hint = $('#cam-torch').hidden === false ? 'Too dark — turn on the flash' : 'Too dark — find more light';
    else if (q && !good) hint = 'Hold the phone above the page';
    else if (good) hint = autoOn ? 'Hold steady…' : 'Tap to capture';
    $('#pill').textContent = hint;
    if (autoOn && stableSince) {
      const f = Math.min(1, (Date.now() - stableSince) / 900); setRing(f);
      if (f >= 1) { stableSince = 0; setRing(0); capture(); }
    } else setRing(0);
  } catch (e) { console.warn(e); }
  finally { liveBusy = false; }
}

$('#shutter').onclick = () => capture();
async function grabStill() {
  if (imageCapture && S.capture === 'photo' && !photoBroken) {
    try {
      const blob = await Promise.race([imageCapture.takePhoto(photoOpts || undefined), sleep(4000).then(() => { throw new Error('timeout'); })]);
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch (e) { photoBroken = true; console.warn('takePhoto failed, using video frames from now on', e); }
  }
  return await createImageBitmap(video);
}
async function capture() {
  if (capturing || !video.videoWidth) return;
  capturing = true; setRing(0);
  const hintQuad = lastQuad, vw = video.videoWidth, vh = video.videoHeight;
  showFreeze(); pauseCamera();
  if (navigator.vibrate) navigator.vibrate(25);
  try {
    const img = await grabStill();
    // the video stream is usually a centred crop of the photo sensor: map with a uniform scale
    let hint = null;
    if (hintQuad && (img.width > img.height) === (vw > vh)) {
      const s = Math.min(img.width / vw, img.height / vh), ox = (img.width - vw * s) / 2, oy = (img.height - vh * s) / 2;
      hint = hintQuad.map(p => [p[0] * s + ox, p[1] * s + oy]);
    }
    await loadSource(img, hint);
  } catch (e) { toast('Capture failed: ' + e.message); hideFreeze(); resumeLive(); }
  finally { capturing = false; }
}

// gallery / camera-app import
const onPick = (e) => { const files = Array.from(e.target.files); e.target.value = ''; if (!files.length) return; session.queue.push(...files); nextFromQueue(); };
$('#gallery').onchange = onPick; $('#native').onchange = onPick;
async function nextFromQueue() {
  const f = session.queue.shift(); if (!f) return false;
  pauseCamera(); $('#cam-busy').classList.add('on');
  try { await loadSource(await createImageBitmap(f, { imageOrientation: 'from-image' }), null); }
  catch (e) { toast('Could not read that image'); hideFreeze(); if (current === 's-cam') resumeLive(); }
  return true;
}

// ---- detect on a preview-size copy; keep the full-res bitmap for the background job ----
async function loadSource(full, hint) {
  let fw = full.width, fh = full.height;
  if (Math.max(fw, fh) > 4096) {           // e.g. 50 MP gallery photos
    const r = 4096 / Math.max(fw, fh), b = await createImageBitmap(full, { resizeWidth: Math.round(fw * r), resizeHeight: Math.round(fh * r), resizeQuality: 'high' });
    full.close(); full = b; if (hint) hint = hint.map(p => [p[0] * r, p[1] * r]); fw = full.width; fh = full.height;
  }
  const k = Math.min(1, 1600 / Math.max(fw, fh));
  const sw = Math.round(fw * k), sh = Math.round(fh * k);
  const smallBmp = await createImageBitmap(full, k < 1 ? { resizeWidth: sw, resizeHeight: sh, resizeQuality: 'medium' } : {});
  const r = await prevW.call({ cmd: 'load', bitmap: smallBmp }, [smallBmp]);
  const det = r.det;
  const hintS = hint ? hint.map(p => [p[0] * k, p[1] * k]) : null;
  const inset = [[sw * .03, sh * .03], [sw * .97, sh * .03], [sw * .97, sh * .97], [sw * .03, sh * .97]];
  const auto = (det && det.confidence >= 0.35 ? det.quad : (hintS || (det ? det.quad : null))) || inset;
  discardPage();
  page = { full, fw, fh, sw, sh, k, quad: auto.map(p => p.slice()), autoQuad: auto, rotate: 0, mode: S.mode };
  const confident = !!(det && det.confidence >= 0.5);
  if (confident || hintS) await applyCrop(); else openCrop();
}
function discardPage() { if (page && page.full) { try { page.full.close(); } catch (e) {} } page = null; }

// ---- crop editor ----
let cropGeom = null, dragIdx = -1;
function openCrop() { show('s-crop', { replace: current === 's-filter' || current === 's-cam' }); hideFreeze(); requestAnimationFrame(layoutCrop); }
function layoutCrop() {
  const wrap = $('#cropwrap'), W = wrap.clientWidth, H = wrap.clientHeight;
  const s = Math.min(W / page.sw, H / page.sh);
  const dw = page.sw * s, dh = page.sh * s, ox = (W - dw) / 2, oy = (H - dh) / 2;
  const c = $('#crop-c'), dpr = devicePixelRatio || 1;
  c.width = Math.round(dw * dpr); c.height = Math.round(dh * dpr); c.style.width = dw + 'px'; c.style.height = dh + 'px'; c.style.left = ox + 'px'; c.style.top = oy + 'px';
  const cx = c.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(page.full, 0, 0, c.width, c.height);
  cropGeom = { s, ox, oy, dw, dh };
  const svg = $('#crop-svg'); svg.setAttribute('width', W); svg.setAttribute('height', H);
  drawCrop();
}
function drawCrop() {
  const g = cropGeom, P = page.quad.map(p => [p[0] * g.s + g.ox, p[1] * g.s + g.oy]);
  const W = $('#cropwrap').clientWidth, H = $('#cropwrap').clientHeight;
  $('#crop-svg').innerHTML = `<path d="M0 0H${W}V${H}H0Z M${P.map(p => p.join(' ')).join(' L')}Z" fill="rgba(0,0,0,.5)" fill-rule="evenodd"/><polygon points="${P.map(p => p.join(',')).join(' ')}" fill="none" stroke="#5b8cff" stroke-width="2.5"/>` +
    P.map((p, i) => `<circle data-i="${i}" cx="${p[0]}" cy="${p[1]}" r="18"/>`).join('');
}
$('#crop-svg').addEventListener('pointerdown', (e) => {
  const c = e.target.closest('circle'); if (!c) return;
  dragIdx = +c.dataset.i; $('#crop-svg').setPointerCapture(e.pointerId); moveHandle(e);
});
$('#crop-svg').addEventListener('pointermove', (e) => { if (dragIdx >= 0) moveHandle(e); });
const endDrag = () => { dragIdx = -1; $('#loupe').style.display = 'none'; };
$('#crop-svg').addEventListener('pointerup', endDrag); $('#crop-svg').addEventListener('pointercancel', endDrag);
function moveHandle(e) {
  const r = $('#cropwrap').getBoundingClientRect(), g = cropGeom;
  let x = (e.clientX - r.left - g.ox) / g.s, y = (e.clientY - r.top - g.oy) / g.s;
  x = Math.max(0, Math.min(page.sw - 1, x)); y = Math.max(0, Math.min(page.sh - 1, y));
  page.quad[dragIdx] = [x, y]; drawCrop();
  // magnifier (3x) drawn from the full-resolution photo
  const L = $('#loupe'), lc = L.getContext('2d'), span = (40 / g.s) / page.k, fx = x / page.k, fy = y / page.k;
  lc.fillStyle = '#000'; lc.fillRect(0, 0, 240, 240);
  lc.drawImage(page.full, fx - span / 2, fy - span / 2, span, span, 0, 0, 240, 240);
  lc.strokeStyle = '#5b8cff'; lc.lineWidth = 2; lc.beginPath(); lc.moveTo(120, 96); lc.lineTo(120, 144); lc.moveTo(96, 120); lc.lineTo(144, 120); lc.stroke();
  const sx = x * g.s + g.ox, sy = y * g.s + g.oy;
  L.style.display = 'block'; L.style.left = Math.max(0, Math.min(r.width - 120, sx - 60)) + 'px'; L.style.top = (sy - 150 < 0 ? sy + 40 : sy - 150) + 'px';
}
$('#crop-auto').onclick = () => { page.quad = page.autoQuad.map(p => p.slice()); drawCrop(); };
$('#crop-full').onclick = () => { page.quad = [[0, 0], [page.sw - 1, 0], [page.sw - 1, page.sh - 1], [0, page.sh - 1]]; drawCrop(); };
$('#crop-ok').onclick = () => {
  const q = DVImg.orderQuad(page.quad);
  const area = Math.abs((q[2][0] - q[0][0]) * (q[3][1] - q[1][1]) - (q[3][0] - q[1][0]) * (q[2][1] - q[0][1])) / 2;
  if (area < 0.01 * page.sw * page.sh) { toast('That area is too small'); return; }
  page.quad = q; applyCrop();
};
$('#crop-back').onclick = () => backToFilterOrCamera();
function backToFilterOrCamera() { if (page && page.previewed) show('s-filter', { replace: true }); else retake(); }
addEventListener('resize', () => { if (current === 's-crop') layoutCrop(); });

// ---- page review (instant previews, rendered in the preview worker) ----
let rendering = false, wanted = null;
async function applyCrop() {
  show('s-filter', { replace: current === 's-crop' || current === 's-filter' });
  hideFreeze();
  $('#f-title').textContent = `Page ${session.pages.length + 1}`;
  $('#warn').hidden = true;
  await render();
}
function render() {
  wanted = { mode: page.mode, rotate: page.rotate, quad: page.quad };
  document.querySelectorAll('#modes .chip').forEach(c => c.classList.toggle('on', c.dataset.mode === page.mode));
  if (rendering) return;                 // the in-flight render will pick up the latest choice
  return (async () => {
    rendering = true; $('#f-busy').classList.add('on');
    try {
      while (wanted && page) {
        const w = wanted; wanted = null;
        const r = await prevW.call({ cmd: 'preview', quad: w.quad, rotate: w.rotate, mode: w.mode, maxSide: 1200 });
        if (!page) { r.bitmap.close(); break; }
        const pv = $('#pv'), wrap = pv.parentElement;
        const s = Math.min(wrap.clientWidth / r.w, wrap.clientHeight / r.h);
        pv.width = r.w; pv.height = r.h;
        pv.style.width = Math.round(r.w * s) + 'px'; pv.style.height = Math.round(r.h * s) + 'px';
        pv.getContext('2d').drawImage(r.bitmap, 0, 0); r.bitmap.close();
        page.previewed = true;
        const msgs = [];
        if (r.checks.sharpness < 90) msgs.push('Looks blurry — hold still and retake for best results.');
        if (r.checks.glare > 0.015) msgs.push('Glare detected — tilt the phone a little or turn off the flash.');
        $('#warn').hidden = !msgs.length; $('#warn-t').textContent = msgs.join(' ');
      }
    } catch (e) { toast('Processing failed: ' + e.message); }
    finally { rendering = false; $('#f-busy').classList.remove('on'); }
  })();
}
$('#modes').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (!c || !page || c.dataset.mode === page.mode) return; page.mode = c.dataset.mode; render(); });
$('#f-rot').onclick = () => { if (!page) return; page.rotate = (page.rotate + 90) % 360; render(); };
$('#f-crop').onclick = () => { if (page) openCrop(); };
$('#warn-retake').onclick = () => retake();
$('#f-retake').onclick = () => retake();
$('#f-del').onclick = () => retake();
async function retake() {
  discardPage(); prevW.call({ cmd: 'free' });
  if (session.queue.length) { show('s-cam', { replace: true }); await nextFromQueue(); return; }
  show('s-cam', { replace: true }); hideFreeze(); openCamera();
}
/** Hand the page to the background worker and return immediately. */
function keepPage() {
  if (!page) return;
  const p = page; page = null;
  const pv = $('#pv'), t = document.createElement('canvas');
  t.width = 200; t.height = Math.max(1, Math.round(200 * pv.height / pv.width));
  t.getContext('2d').drawImage(pv, 0, 0, t.width, t.height);
  const thumb = t.toDataURL('image/jpeg', 0.75);
  const entry = { id: uid(), thumb, url: thumb, mode: p.mode, w: 0, h: 0, blob: null };
  entry.pending = finalW.call({
    cmd: 'final', bitmap: p.full, quad: p.quad.map(q => [q[0] / p.k, q[1] / p.k]), rotate: p.rotate, mode: p.mode,
    maxSide: +S.quality, quality: p.mode === 'bw' || p.mode === 'gray' ? 0.82 : 0.88
  }, [p.full]).then(r => { entry.blob = r.blob; entry.w = r.w; entry.h = r.h; entry.pending = null; if (current === 's-save') renderStrip(); })
    .catch(e => { entry.error = e.message; entry.pending = null; if (current === 's-save') renderStrip(); });
  const first = !session.docId && session.pages.length === 0;
  session.pages.push(entry);
  if (first) readHeader(session, entry);
  prevW.call({ cmd: 'free' });
  updateStack();
}

// ---------------- OCR: title + date from page 1 ----------------
function readHeader(sess, entry) {
  if (S.ocr !== 'on' || !window.DVOcr) return;
  sess.ocr = { state: 'reading' };
  const pend = entry.pending || Promise.resolve();
  pend.then(async () => {
    if (!entry.blob) throw new Error('page not ready');
    const r = await DVOcr.header(entry.blob, S.ocrLang);
    sess.ocr = { state: 'done', title: r.title, date: r.date };
    applyOcrHint();
    if (!r.date || !r.date.labelled) {           // no clearly labelled date at the top: read the whole page
      sess.ocr.state = 'reading-date'; applyOcrHint();
      const t = await DVOcr.fullText(entry.blob, S.ocrLang);
      entry.text = t;
      const d2 = DVParse.pickDate(r.text + '\n' + t);
      if (d2 && (!r.date || d2.score > r.date.score)) sess.ocr.date = d2;
      sess.ocr.state = 'done';
    }
    applyOcrHint();
  }).catch(e => { console.warn('OCR failed', e); sess.ocr = { state: 'failed' }; applyOcrHint(); });
}
function applyOcrHint() {
  const note = $('#ocr-note');
  const o = editing && editing.isNew && editing.session && editing.session.ocr;
  if (!o) { note.hidden = true; return; }
  note.hidden = false; $('#ocr-spin').hidden = !o.state.startsWith('reading');
  if (o.state === 'failed') { note.hidden = true; return; }
  if (o.title && o.title.title && !editing.touched.title && !editing.filled.title) {
    $('#f-title-in').value = o.title.title; $('#f-title-in').classList.add('auto'); editing.filled.title = true;
  }
  if (o.date && !editing.touched.date && editing.filled.date !== o.date.iso) {
    $('#f-date').value = o.date.iso; $('#f-date').classList.add('auto'); editing.filled.date = o.date.iso;
  }
  const got = [editing.filled.title && 'title', editing.filled.date && 'date'].filter(Boolean);
  $('#ocr-note-t').textContent = o.state === 'reading' ? 'Reading the title and date from the page…'
    : o.state === 'reading-date' ? (got.length ? `Filled the ${got.join(' and ')} from the page. Looking for the date…` : 'Looking for the date on the page…')
    : got.length ? `Filled the ${got.join(' and ')} from the page. Check before saving.` : 'Couldn’t find a title or date on the page.';
}
['f-title-in', 'f-date'].forEach(id => $('#' + id).addEventListener('input', () => {
  if (!editing) return; editing.touched[id === 'f-date' ? 'date' : 'title'] = true; $('#' + id).classList.remove('auto');
}));

// ---------------- OCR: full text of every page, in the background (for search) ----------------
let pumping = false;
async function ocrPump() {
  if (pumping || S.ocr !== 'on' || !window.DVOcr || !Vault.isUnlocked()) return;
  pumping = true;
  try {
    while (Vault.isUnlocked() && S.ocr === 'on') {
      if (['s-cam', 's-crop', 's-filter'].includes(current) || DVOcr.busy) { await sleep(2500); continue; } // keep scanning fast
      const d = Vault.listDocs().find(x => x.pages.some(p => p.text === undefined));
      if (!d) break;
      const pg = d.pages.find(p => p.text === undefined);
      let text = '';
      try { text = await DVOcr.fullText(await Vault.getPageBlob(pg.id), S.ocrLang); } catch (e) { console.warn('OCR', e); }
      if (!Vault.isUnlocked()) break;
      const latest = Vault.getDoc(d.id); if (!latest) continue;
      await Vault.saveDoc({ ...latest, pages: latest.pages.map(x => x.id === pg.id ? { ...x, text } : x) }, [], { keepUpdated: true });
      if (current === 's-settings') ocrStat();
      if (current === 's-doc' && viewing && viewing.id === d.id) { viewing = Vault.getDoc(d.id); renderDocText(); }
    }
  } finally { pumping = false; }
}
function ocrStat() {
  const pages = Vault.listDocs().flatMap(d => d.pages);
  const done = pages.filter(p => p.text !== undefined).length;
  $('#ocr-stat').textContent = S.ocr !== 'on' ? 'Off' : `${done} of ${pages.length}` + (done < pages.length ? ' (reading…)' : '');
}
function updateStack() {
  const n = session ? session.pages.length : 0;
  $('#cam-done').hidden = !n; $('#stack-n').textContent = n;
  if (n) $('#stack-img').src = session.pages[n - 1].thumb;
}
$('#f-more').onclick = () => {
  keepPage();
  if (session.queue.length) { show('s-cam', { replace: true }); nextFromQueue(); return; }
  show('s-cam', { replace: true }); hideFreeze(); openCamera();
};
$('#f-done').onclick = () => {
  keepPage();
  if (session.queue.length) { show('s-cam', { replace: true }); nextFromQueue(); return; }
  finishScan();
};

// ---------------- save / edit ----------------
let editing = null; // {doc, pages:[{id, url, thumb?, w, h, mode, blob?, pending?}], isNew}
function finishScan() {
  stopCamera(); hideFreeze();
  if (session.docId) { // appending to an existing document
    const doc = Vault.getDoc(session.docId);
    editing = { doc, pages: doc.pages.map(p => ({ ...p })).concat(session.pages), isNew: false };
  } else {
    const now = new Date();
    editing = {
      doc: { id: uid(), title: 'Scan ' + now.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }), docDate: today(), category: catFilter !== 'All' ? catFilter : 'Other', tags: [], notes: '', created: Date.now(), pages: [] },
      pages: session.pages.slice(), isNew: true, session
    };
  }
  openEditor();
}
function fillCatSelect(sel, value) {
  const list = CATS.includes(value) ? CATS : CATS.concat([value]);
  sel.innerHTML = list.map(c => `<option${c === value ? ' selected' : ''}>${esc(c)}</option>`).join('') + '<option value="__new">＋ New category…</option>';
  sel.dataset.prev = value;
}
$('#f-cat').addEventListener('change', async (e) => {
  const sel = e.target; if (sel.value !== '__new') { sel.dataset.prev = sel.value; return; }
  const name = await promptDlg('New category', '', 'Add');
  const v = name && name.trim().slice(0, 40);
  if (v && !CATS.some(c => c.toLowerCase() === v.toLowerCase())) { CATS.push(v); await saveCategories(); fillCatSelect(sel, v); }
  else if (v) fillCatSelect(sel, CATS.find(c => c.toLowerCase() === v.toLowerCase()));
  else fillCatSelect(sel, sel.dataset.prev || 'Other');
});
function openEditor() {
  const d = editing.doc;
  editing.touched = {}; editing.filled = {};
  $('#f-title-in').classList.remove('auto'); $('#f-date').classList.remove('auto');
  $('#save-h').textContent = editing.isNew ? 'Save document' : 'Edit document';
  $('#f-title-in').value = d.title; $('#f-date').value = d.docDate;
  fillCatSelect($('#f-cat'), d.category);
  $('#f-tags').value = (d.tags || []).join(', '); $('#f-notes').value = d.notes || '';
  $('#save-btn').textContent = editing.isNew ? 'Save to vault' : 'Save changes';
  show('s-save', { replace: current === 's-filter' || current === 's-cam' });
  renderStrip(); applyOcrHint();
  editing.pages.forEach(async (p) => { if (!p.url) { const b = await Vault.getPageBlob(p.id); p.url = URL.createObjectURL(b); renderStrip(); } });
}
function renderStrip() {
  if (!editing) return;
  $('#strip').innerHTML = editing.pages.map((p, i) => `<div class="pg">${p.url ? `<img src="${p.url}" alt="Page ${i + 1}">` : '<img alt="">'}
    ${p.pending ? '<div class="w"><div class="spin"></div></div>' : ''}
    ${editing.pages.length > 1 ? `<button class="x" data-del="${i}" aria-label="Remove page ${i + 1}"><svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg></button>` : ''}
    ${i > 0 ? `<button class="mv" data-mv="${i}" aria-label="Move page ${i + 1} earlier"><svg class="i" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg></button>` : ''}
    <div class="n">${i + 1}</div></div>`).join('');
}
$('#strip').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]'), mv = e.target.closest('[data-mv]');
  if (del) { editing.pages.splice(+del.dataset.del, 1); renderStrip(); }
  if (mv) { const i = +mv.dataset.mv; [editing.pages[i - 1], editing.pages[i]] = [editing.pages[i], editing.pages[i - 1]]; renderStrip(); }
});
async function saveBack() {
  if (editing && editing.isNew) {
    if (!(await confirmDlg('Discard scan?', 'These pages have not been saved.', 'Discard', true))) return;
    session = null; editing = null; goHome();
  } else if (editing) { const id = editing.doc.id; editing = null; session = null; openDoc(id); }
}
$('#save-back').onclick = saveBack;
async function makeThumb(p) {
  if (p.thumb) return p.thumb;
  const bmp = await createImageBitmap(p.blob || await Vault.getPageBlob(p.id));
  const c = document.createElement('canvas'); c.width = 160; c.height = Math.round(160 * bmp.height / bmp.width);
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
  return c.toDataURL('image/jpeg', 0.72);
}
$('#save-btn').onclick = async () => {
  const title = $('#f-title-in').value.trim(), date = $('#f-date').value;
  if (!title) { $('#f-title-in').focus(); toast('Add a title'); return; }
  if (!date) { $('#f-date').focus(); toast('Pick the document date'); return; }
  const btn = $('#save-btn'); btn.disabled = true;
  try {
    const pend = editing.pages.filter(p => p.pending);
    if (pend.length) { btn.textContent = `Finishing ${pend.length} page${pend.length > 1 ? 's' : ''}…`; await Promise.all(pend.map(p => p.pending)); }
    const bad = editing.pages.find(p => p.error);
    if (bad) { toast('A page failed to process: ' + bad.error); return; }
    btn.textContent = 'Encrypting…';
    const d = editing.doc;
    const firstChanged = !d.pages.length || d.pages[0].id !== editing.pages[0].id;
    const cat = $('#f-cat').value === '__new' ? 'Other' : $('#f-cat').value;
    const doc = {
      ...d, title, docDate: date, category: cat,
      tags: $('#f-tags').value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).filter((t, i, a) => a.indexOf(t) === i),
      notes: $('#f-notes').value.trim(),
      pages: editing.pages.map(p => {
        const stored = (Vault.getDoc(d.id) || { pages: [] }).pages.find(x => x.id === p.id);
        const text = p.text !== undefined ? p.text : (stored ? stored.text : undefined);
        return text !== undefined ? { id: p.id, w: p.w, h: p.h, mode: p.mode, text } : { id: p.id, w: p.w, h: p.h, mode: p.mode };
      })
    };
    if (firstChanged || !doc.thumb) doc.thumb = await makeThumb(editing.pages[0]);
    await Vault.saveDoc(doc, editing.pages.filter(p => p.blob).map(p => ({ id: p.id, blob: p.blob })));
    editing.pages.forEach(p => p.url && p.url.startsWith('blob:') && URL.revokeObjectURL(p.url));
    const wasNew = editing.isNew; editing = null; session = null;
    toast(wasNew ? 'Saved to vault' : 'Changes saved');
    if (wasNew) goHome(); else openDoc(doc.id);
    setTimeout(ocrPump, 300);
  } catch (e) { toast('Save failed: ' + e.message); }
  finally { btn.disabled = false; btn.textContent = editing && !editing.isNew ? 'Save changes' : 'Save to vault'; }
};

// ---------------- document view ----------------
let viewing = null;
function openDoc(id) {
  const d = Vault.getDoc(id); if (!d) { goHome(); return; }
  viewing = d;
  $('#doc-h').textContent = d.title;
  $('#doc-meta').innerHTML = `<div class="d">${esc(fmtDay(d.docDate))} · ${esc(d.category)} · ${d.pages.length} page${d.pages.length > 1 ? 's' : ''}</div>
    <div>${(d.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>${d.notes ? `<div class="notes">${esc(d.notes)}</div>` : ''}`;
  document.querySelectorAll('#doc-pages img').forEach(i => i.src && URL.revokeObjectURL(i.src));
  $('#doc-pages').innerHTML = d.pages.map((p, i) => `<img data-i="${i}" alt="Page ${i + 1}" style="aspect-ratio:${p.w}/${p.h}">`).join('');
  renderDocText();
  show('s-doc', { replace: current === 's-save' });
  d.pages.forEach(async (p, i) => {
    const b = await Vault.getPageBlob(p.id); const img = $(`#doc-pages img[data-i="${i}"]`);
    if (img && viewing === d) img.src = URL.createObjectURL(b);
  });
}
function renderDocText() {
  const d = viewing, box = $('#doc-txt'); if (!d) return;
  const read = d.pages.filter(p => p.text !== undefined), any = read.some(p => p.text);
  box.hidden = S.ocr !== 'on' && !any;
  $('#doc-txt-s').textContent = read.length < d.pages.length ? `Text on the pages (reading ${read.length}/${d.pages.length}…)` : any ? 'Text on the pages' : 'Text on the pages (none found)';
  $('#doc-txt-b').innerHTML = d.pages.map((p, i) => p.text ? (d.pages.length > 1 ? `<h4>Page ${i + 1}</h4>` : '') + esc(p.text) : '').join('');
  $('#doc-txt-copy').hidden = !any;
}
$('#doc-txt-copy').onclick = async () => {
  const t = viewing.pages.map(p => p.text || '').filter(Boolean).join('\n\n');
  try { await navigator.clipboard.writeText(t); toast('Text copied'); } catch (e) { toast('Copy not allowed here'); }
};
$('#doc-back').onclick = () => goHome();
$('#doc-pages').addEventListener('click', (e) => { const i = e.target.closest('img'); if (!i || !i.src) return; $('#zoom-img').src = i.src; $('#zoom').className = 'zoom on'; if (!NATIVE) history.pushState({ z: 1 }, ''); });
$('#zoom-img').addEventListener('dblclick', () => $('#zoom').classList.toggle('big'));
$('#zoom-x').onclick = () => { if (NATIVE) $('#zoom').classList.remove('on'); else history.back(); };
async function buildPdf(d) {
  const pages = [];
  for (const p of d.pages) pages.push({ bytes: new Uint8Array(await (await Vault.getPageBlob(p.id)).arrayBuffer()), w: p.w, h: p.h });
  return DVPdf.jpegsToPdf(pages, d.title);
}
const pdfName = (d) => `${d.docDate} ${safeName(d.title)}.pdf`;
$('#d-pdf').onclick = async () => { download(await buildPdf(viewing), pdfName(viewing)); };
$('#d-share').onclick = async () => { await shareFile(await buildPdf(viewing), pdfName(viewing), viewing.title); };
$('#d-add').onclick = () => startScan(viewing.id);
$('#d-edit').onclick = () => { editing = { doc: viewing, pages: viewing.pages.map(p => ({ ...p })), isNew: false }; openEditor(); };
$('#d-del').onclick = async () => {
  if (!(await confirmDlg('Delete document?', `“${viewing.title}” and its ${viewing.pages.length} page(s) will be removed from this phone.`, 'Delete', true))) return;
  await Vault.deleteDoc(viewing.id); viewing = null; toast('Deleted'); goHome();
};

// ---------------- settings ----------------
const ICON_UP = '<svg class="i" viewBox="0 0 24 24"><path d="m18 15-6-6-6 6"/></svg>';
const ICON_EDIT = '<svg class="i" viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
const ICON_DEL = '<svg class="i" viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';
function renderCatSettings() {
  const counts = {}; Vault.listDocs().forEach(d => counts[d.category] = (counts[d.category] || 0) + 1);
  $('#cat-list').innerHTML = CATS.map((c, i) => `<div class="crow"><span class="ci" style="width:10px;height:10px;border-radius:50%;background:${catColor(c)};flex:none;margin-right:8px"></span>
    <span class="n">${esc(c)}</span><span class="c">${counts[c] || 0}</span>
    <button class="ib" data-act="up" data-i="${i}" aria-label="Move ${esc(c)} up"${i ? '' : ' disabled style="opacity:.3"'}>${ICON_UP}</button>
    <button class="ib" data-act="ren" data-i="${i}" aria-label="Rename ${esc(c)}">${ICON_EDIT}</button>
    <button class="ib" data-act="del" data-i="${i}" aria-label="Delete ${esc(c)}" style="color:var(--danger)">${ICON_DEL}</button></div>`).join('');
}
async function moveDocs(from, to) {
  for (const d of Vault.listDocs().filter(d => d.category === from)) await Vault.saveDoc({ ...d, category: to }, []);
}
$('#cat-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const i = +b.dataset.i, name = CATS[i];
  if (b.dataset.act === 'up' && i > 0) { [CATS[i - 1], CATS[i]] = [CATS[i], CATS[i - 1]]; await saveCategories(); renderCatSettings(); return; }
  if (b.dataset.act === 'ren') {
    const v0 = await promptDlg('Rename category', name, 'Rename'); const v = v0 && v0.trim().slice(0, 40);
    if (!v || v === name) return;
    if (CATS.some((c, j) => j !== i && c.toLowerCase() === v.toLowerCase())) { toast('A category with that name exists'); return; }
    CATS[i] = v; await saveCategories(); await moveDocs(name, v);
    if (catFilter === name) catFilter = v;
    renderCatSettings(); toast('Renamed'); return;
  }
  if (b.dataset.act === 'del') {
    if (CATS.length <= 1) { toast('Keep at least one category'); return; }
    const n = Vault.listDocs().filter(d => d.category === name).length;
    let target = name === 'Other' ? CATS.find(c => c !== name) : 'Other';
    if (!(await confirmDlg(`Delete “${name}”?`, n ? `Its ${n} document(s) will move to “${target}”.` : 'This category is empty.', 'Delete', true))) return;
    if (!CATS.includes(target)) CATS.push(target);
    CATS.splice(CATS.indexOf(name), 1); await saveCategories(); await moveDocs(name, target);
    if (catFilter === name) catFilter = 'All';
    renderCatSettings(); toast('Category deleted');
  }
});
$('#cat-add').onclick = async () => {
  const v = $('#cat-new').value.trim().slice(0, 40); if (!v) return;
  if (CATS.some(c => c.toLowerCase() === v.toLowerCase())) { toast('That category already exists'); return; }
  CATS.push(v); await saveCategories(); $('#cat-new').value = ''; renderCatSettings(); toast('Category added');
};
$('#cat-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#cat-add').click(); });

async function openSettings() {
  show('s-settings');
  renderCatSettings();
  $('#st-mode').value = S.mode; $('#st-q').value = String(S.quality); $('#st-cap').value = S.capture; $('#st-lock').value = String(S.autoLock);
  $('#st-ocr').value = S.ocr; $('#st-lang').value = S.ocrLang; ocrStat();
  const docs = Vault.listDocs();
  $('#sz-docs').textContent = docs.length; $('#sz-pages').textContent = docs.reduce((s, d) => s + d.pages.length, 0);
  const last = await Vault.getSetting('lastBackup', 0);
  $('#bk-last').textContent = last ? new Date(last).toLocaleString() : 'Never';
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(e => { $('#sz-used').textContent = (e.usage / 1048576).toFixed(1) + ' MB'; });
  }
  if (NATIVE) $('#sz-persist').textContent = 'Yes (private app storage)';
  else if (navigator.storage && navigator.storage.persisted) $('#sz-persist').textContent = (await navigator.storage.persisted()) ? 'Yes' : 'No';
}
$('#set-back').onclick = () => goHome();
for (const [id, key, num] of [['#st-mode', 'mode'], ['#st-q', 'quality', 1], ['#st-cap', 'capture'], ['#st-lock', 'autoLock', 1], ['#st-ocr', 'ocr'], ['#st-lang', 'ocrLang']]) {
  $(id).onchange = async () => {
    S[key] = num ? +$(id).value : $(id).value; await Vault.setSetting(key, S[key]);
    if (key === 'capture') { photoBroken = false; stopCamera(); }
    if (key === 'ocr' || key === 'ocrLang') { ocrStat(); ocrPump(); }
    toast('Saved');
  };
}
$('#ocr-redo').onclick = async () => {
  if (!(await confirmDlg('Read all pages again?', 'Useful after changing the languages. It runs in the background and can take a while on large vaults.', 'Read again'))) return;
  for (const d of Vault.listDocs()) await Vault.saveDoc({ ...d, pages: d.pages.map(({ text, ...p }) => p) }, [], { keepUpdated: true });
  ocrStat(); ocrPump(); toast('Reading pages in the background');
};
async function makeBackup() {
  const p1 = $('#bk-p1').value, p2 = $('#bk-p2').value;
  if (p1.length < 10) { toast('Backup passphrase: at least 10 characters'); return null; }
  if (p1 !== p2) { toast('Backup passphrases do not match'); return null; }
  const prog = $('#bk-prog'); prog.hidden = false; prog.value = 0;
  try {
    const blob = await Vault.exportBackup(p1, f => prog.value = f);
    $('#bk-p1').value = $('#bk-p2').value = '';
    $('#bk-last').textContent = new Date().toLocaleString();
    return blob;
  } catch (e) { toast('Backup failed: ' + e.message); return null; }
  finally { prog.hidden = true; }
}
const backupName = () => `DocuVault-backup-${today()}.dvault`;
$('#bk-save').onclick = async () => { const b = await makeBackup(); if (b) { download(b, backupName()); if (!NATIVE) toast('Backup saved to Downloads'); } };
$('#bk-share').onclick = async () => { const b = await makeBackup(); if (b) await shareFile(b, backupName(), 'DocuVault backup'); };
$('#rs-go').onclick = async () => {
  const f = $('#rs-file').files[0]; if (!f) { toast('Choose a .dvault file'); return; }
  $('#rs-go').disabled = true; $('#rs-go').textContent = 'Restoring…';
  try {
    const r = await Vault.importBackup(f, $('#rs-p').value);
    let changed = false;
    for (const c of [...r.categories, ...r.docCategories]) if (c && !CATS.includes(c)) { CATS.push(c); changed = true; }
    if (changed) await saveCategories();
    toast(`Restored ${r.added} document(s)` + (r.skipped ? `, ${r.skipped} already here` : ''));
    $('#rs-p').value = ''; $('#rs-file').value = ''; openSettings();
  } catch (e) { toast(e.message, 4000); }
  finally { $('#rs-go').disabled = false; $('#rs-go').textContent = 'Restore'; }
};
$('#cp-go').onclick = async () => {
  const o = $('#cp-old').value, n = $('#cp-new').value;
  if (n.length < 10) { toast('New passphrase: at least 10 characters'); return; }
  $('#cp-go').disabled = true;
  try { if (await Vault.changePassphrase(o, n)) { toast('Passphrase changed'); $('#cp-old').value = $('#cp-new').value = ''; } else toast('Current passphrase is wrong'); }
  finally { $('#cp-go').disabled = false; }
};
$('#wipe').onclick = async () => {
  if (!(await confirmDlg('Erase the vault?', 'All documents on this phone will be permanently deleted. Backups you made are not affected.', 'Erase everything', true))) return;
  await Vault.wipe(); toast('Vault erased'); initLock();
};

// ---------------- boot ----------------
if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (NATIVE) {
  document.documentElement.classList.add('native');
  $('#native').closest('label').firstChild.textContent = 'Choose a photo instead';
}
initLock();
}
