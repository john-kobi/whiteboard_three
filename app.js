const $ = i => document.getElementById(i), uid = () => Math.random().toString(36).slice(2, 10);
// Notebook id lives in the URL hash: share the link and others join the same notebook.
// Notebook name comes from ?nb=name (old #name links still work); with neither, a new random notebook is created.
const cl = s => String(s).replace(/[^\w-]/g, '').slice(0, 40);
const nb = cl(new URLSearchParams(location.search).get('nb') || location.hash.slice(1)) || uid().slice(0, 6);
const link = () => location.origin + location.pathname + '?nb=' + nb;
try { history.replaceState(null, '', '?nb=' + nb); } catch (e) {}

const cv = $('cv'), g = cv.getContext('2d'), Lc = document.createElement('canvas'), L = Lc.getContext('2d');
let boards = [{ id: 'b1', name: 'Board 1' }], strokes = { b1: [] }, cur = 'b1', tool = 'pen';
let images = {}, sel = null, drag = null, fingerDraw = 0;
const imgCache = new Map();
let v = { x: 0, y: 0, k: 1 }, dpr = 1, dirty = 1, ws, cs = null, pan = null, zm = null, ready = 0;
const S = { pen: 4, eraser: 24 }, HS = {}, P = new Map(), G = { on: 1, t: 1, c: '#d0d7e2', sp: 40 };
const hs = () => HS[cur] || (HS[cur] = { u: [], r: [] });
const cc = () => (tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair');

function rs() { dpr = devicePixelRatio || 1; cv.width = Lc.width = innerWidth * dpr; cv.height = Lc.height = innerHeight * dpr; dirty = 1; }
addEventListener('resize', rs); rs();

// ---------- networking ----------
function setReady(r) {
  ready = r; if (!r) cs = null;
  $('msg').hidden = !!r; $('st').style.color = r ? '#2a2' : '#d33'; $('st').title = r ? 'Live' : 'Offline';
}
function conn() {
  try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host); }
  catch (e) { $('msg').textContent = 'Not connected: open the server URL (e.g. http://localhost:3000), not the .html file.'; return; }
  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', nb }));
  ws.onmessage = e => on(JSON.parse(e.data));
  ws.onclose = () => { setReady(0); setTimeout(conn, 1500); };
}
// Only send once the server has confirmed the notebook (drawing is disabled until then, so nothing is silently lost).
const send = o => { if (ready && ws.readyState === 1) ws.send(JSON.stringify(o)); };
function on(d) {
  const A = d.b && (strokes[d.b] || (strokes[d.b] = []));
  if (d.t === 'init') { boards = d.boards; strokes = d.strokes; images = d.images || {}; sel = null; updIb(); if (!boards.some(b => b.id === cur)) cur = boards[0].id; tabs(); ub(); setReady(1); }
  else if (d.t === 'board') { if (!boards.some(b => b.id === d.id)) { boards.push({ id: d.id, name: d.name }); strokes[d.id] = []; tabs(); } }
  else if (d.t === 'ren') { const b = boards.find(b => b.id === d.id); if (b) { b.name = d.name; tabs(); } }
  else if (d.t === 'bdel') { if (cur === d.id) toast('This board was deleted by someone else.'); removeBoard(d.id); }
  else if (d.t === 'iadd') { const I = images[d.b] || (images[d.b] = []); if (!I.some(x => x.id === d.i.id)) I.push(d.i); }
  else if (d.t === 'iupd') { const m = (images[d.b] || []).find(x => x.id === d.id); if (m) { iu(m, d.d); updIb(); } }
  else if (d.t === 'idel') { images[d.b] = (images[d.b] || []).filter(x => !d.ids.includes(x.id)); if (d.ids.includes(sel)) { sel = null; } updIb(); }
  else if (d.t === 'add') A.push(d.s);
  else if (d.t === 'pts') { let s; for (let i = A.length - 1; i >= 0; i--) if (A[i].id === d.id) { s = A[i]; break; } if (s) for (const q of d.p) s.p.push(q); }
  else if (d.t === 'del') strokes[d.b] = A.filter(s => !d.ids.includes(s.id));
  dirty = 1;
}

// ---------- edits & undo/redo ----------
// An action = {b: board, add: [strokes], rem: [strokes]}; its inverse swaps add/rem.
const IK = ['x', 'y', 'w', 'h', 'l'], iu = (m, d) => { for (const k of IK) if (k in d) m[k] = d[k]; };
const inv = a => ({ b: a.b, add: a.rem || [], rem: a.add || [], iadd: a.irem || [], irem: a.iadd || [], upd: (a.upd || []).map(([id, f, t]) => [id, t, f]) });
function ap(a) {
  const ids = new Set((a.rem || []).map(s => s.id));
  if (ids.size) { strokes[a.b] = (strokes[a.b] || []).filter(s => !ids.has(s.id)); send({ t: 'del', b: a.b, ids: [...ids] }); }
  (a.add || []).forEach(s => {
    const A = strokes[a.b] || (strokes[a.b] = []);
    if (!A.some(x => x.id === s.id)) { A.push(s); send({ t: 'add', b: a.b, s }); }
  });
  const I = () => images[a.b] || (images[a.b] = []);
  const gone = (a.irem || []).map(m => I().find(x => x.id === m.id)).filter(x => x && !x.l).map(x => x.id);
  if (gone.length) { images[a.b] = I().filter(x => !gone.includes(x.id)); send({ t: 'idel', b: a.b, ids: gone }); if (gone.includes(sel)) sel = null; }
  (a.iadd || []).forEach(m => { if (!I().some(x => x.id === m.id)) { I().push(m); send({ t: 'iadd', b: a.b, i: m }); } });
  (a.upd || []).forEach(([id, , to]) => { const m = I().find(x => x.id === id); if (m && !(m.l && !('l' in to))) { iu(m, to); send({ t: 'iupd', b: a.b, id, d: to }); } });
  updIb(); dirty = 1;
}
const ub = () => { const h = hs(); $('un').disabled = !h.u.length; $('re').disabled = !h.r.length; };
const pushU = a => { const h = hs(); h.u.push(a); h.r = []; ub(); };
$('un').onclick = () => { if (!ready) return; const h = hs(), a = h.u.pop(); if (a) { ap(inv(a)); h.r.push(a); } ub(); };
$('re').onclick = () => { if (!ready) return; const h = hs(), a = h.r.pop(); if (a) { ap(a); h.u.push(a); } ub(); };
addEventListener('keydown', e => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel && !/INPUT|SELECT/.test(e.target.tagName)) { e.preventDefault(); $('ide').click(); return; }
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (k === 'z') { e.preventDefault(); $(e.shiftKey ? 're' : 'un').click(); }
  else if (k === 'y') { e.preventDefault(); $('re').click(); }
});

// ---------- drawing ----------
const pt = e => [(e.clientX - v.x) / v.k, (e.clientY - v.y) / v.k];
const gm = () => { const [a, b] = [...P.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
function hit(s, q, r) {
  const p = s.p;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[i + 1] || a, dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l)) : 0;
    if (Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy) <= r) return 1;
  }
}
function wh(p) { // whole-line eraser
  const r = S.eraser / 2 / v.k;
  for (const s of (strokes[cs.b] || []).slice())
    if (!s.e && hit(s, p, r + s.w / 2)) { cs.gx.push(s); ap({ b: cs.b, add: [], rem: [s] }); }
}
function fl() {
  if (!cs || !cs.s) return;
  clearTimeout(cs.tm); cs.tm = 0;
  if (cs.pend.length) { send({ t: 'pts', b: cs.b, id: cs.s.id, p: cs.pend }); cs.pend = []; }
}
function endDraw() {
  endDrag();
  if (!cs) return;
  if (cs.s) { fl(); pushU({ b: cs.b, add: [cs.s], rem: [] }); }
  else if (cs.gx.length) pushU({ b: cs.b, add: [], rem: cs.gx });
  cs = null;
}
function zoomAt(x, y, f) {
  const k = Math.min(8, Math.max(0.1, v.k * f)); f = k / v.k;
  v.x = x - (x - v.x) * f; v.y = y - (y - v.y) * f; v.k = k; dirty = 1;
  $('zl').textContent = Math.round(k * 100) + '%';
}
$('zl').onclick = () => { v = { x: 0, y: 0, k: 1 }; zoomAt(0, 0, 1); };

cv.onpointerdown = e => {
  if (e.pointerType === 'touch' && [...P.values()].some(o => o.t === 'pen')) return; // palm rejection while the pen is down
  if (e.pointerType === 'pen') { for (const [id, o] of [...P]) if (o.t === 'touch') P.delete(id); pan = null; zm = null; }
  cv.setPointerCapture(e.pointerId); P.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.pointerType });
  if (P.size > 1) { endDraw(); pan = null; zm = gm(); return; }
  if (e.pointerType === 'touch' && !fingerDraw) { pan = 1; return; } // one finger moves the page
  if (tool === 'select' && !e.button) { // select / move / resize images; dragging empty space pans
    const p = pt(e), cu = selImg();
    if (cu && !cu.l && ready) { const hd = handleAt(cu, e); if (hd >= 0) { drag = { t: 'r', im: cu, hd, b: cur, ts: 0, o: { x: cu.x, y: cu.y, w: cu.w, h: cu.h } }; return; } }
    const h = imgAt(p); sel = h ? h.id : null; updIb(); dirty = 1;
    if (h && !h.l && ready) drag = { t: 'm', im: h, b: cur, ts: 0, sx: p[0], sy: p[1], o: { x: h.x, y: h.y, w: h.w, h: h.h } };
    else if (!h) { pan = 1; cv.style.cursor = 'grabbing'; }
    return;
  }
  if (tool === 'hand' || e.button === 1) { pan = 1; cv.style.cursor = 'grabbing'; return; }
  if (e.button || !ready) return;
  const p = pt(e);
  if (tool === 'pen' || $('em').value === 'p') {
    const s = { id: uid(), c: $('col').value, w: S[tool] / v.k, e: tool === 'eraser' ? 1 : 0, p: [p] };
    cs = { s, b: cur, pend: [], tm: 0 };
    (strokes[cur] || (strokes[cur] = [])).push(s); send({ t: 'add', b: cur, s }); dirty = 1;
  } else { cs = { gx: [], b: cur }; wh(p); }
};
cv.onpointermove = e => {
  const o = P.get(e.pointerId); if (!o) return;
  const dx = e.clientX - o.x, dy = e.clientY - o.y; o.x = e.clientX; o.y = e.clientY;
  if (P.size > 1) { // two fingers: move the page and pinch to zoom
    const n = gm();
    if (zm) { v.x += n.x - zm.x; v.y += n.y - zm.y; zoomAt(n.x, n.y, n.d / zm.d); }
    zm = n; return;
  }
  if (pan) { v.x += dx; v.y += dy; dirty = 1; return; }
  if (drag) { dragMove(pt(e)); return; }
  if (!cs) return;
  const p = pt(e);
  if (cs.s) { cs.s.p.push(p); cs.pend.push(p); dirty = 1; if (!cs.tm) cs.tm = setTimeout(fl, 40); }
  else wh(p);
};
cv.onpointerup = cv.onpointercancel = e => {
  if (!P.has(e.pointerId)) return; // e.g. a rejected palm touch
  const wasZoom = !!zm; P.delete(e.pointerId); if (P.size < 2) zm = null;
  if (!P.size) { pan = null; cv.style.cursor = cc(); } else if (wasZoom && P.size === 1) pan = 1; // keep panning with the remaining finger
  endDraw();
};
cv.addEventListener('wheel', e => { // trackpad two-finger swipe up/down (or mouse wheel) = zoom
  e.preventDefault(); v.x -= e.deltaX;
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
}, { passive: false });

// ---------- rendering ----------
function ds(c, s) {
  c.globalCompositeOperation = s.e ? 'destination-out' : 'source-over';
  c.strokeStyle = c.fillStyle = s.c; c.lineWidth = s.w; c.lineCap = c.lineJoin = 'round';
  const p = s.p; c.beginPath();
  if (p.length === 1) { c.arc(p[0][0], p[0][1], s.w / 2, 0, 7); c.fill(); return; }
  c.moveTo(p[0][0], p[0][1]);
  for (let i = 1; i < p.length - 1; i++) c.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
  c.lineTo(p[p.length - 1][0], p[p.length - 1][1]); c.stroke();
}
function grid() {
  const s = G.sp * v.k * dpr; if (s < 6) return;
  g.beginPath(); g.strokeStyle = G.c; g.lineWidth = Math.max(0.5, G.t * v.k * dpr);
  const ox = ((v.x * dpr) % s + s) % s, oy = ((v.y * dpr) % s + s) % s;
  for (let x = ox; x < cv.width; x += s) { g.moveTo(x, 0); g.lineTo(x, cv.height); }
  for (let y = oy; y < cv.height; y += s) { g.moveTo(0, y); g.lineTo(cv.width, y); }
  g.stroke();
}
function render() {
  requestAnimationFrame(render); if (!dirty) return; dirty = 0;
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  if (G.on) grid();
  g.setTransform(dpr * v.k, 0, 0, dpr * v.k, dpr * v.x, dpr * v.y);
  for (const m of images[cur] || []) { const el = getImg(m); if (el.complete && el.naturalWidth) g.drawImage(el, m.x, m.y, m.w, m.h); }
  g.setTransform(1, 0, 0, 1, 0, 0);
  L.setTransform(1, 0, 0, 1, 0, 0); L.clearRect(0, 0, Lc.width, Lc.height);
  L.setTransform(dpr * v.k, 0, 0, dpr * v.k, dpr * v.x, dpr * v.y);
  (strokes[cur] || []).forEach(s => ds(L, s));
  g.drawImage(Lc, 0, 0);
  overlay();
}

// ---------- images ----------
function getImg(m) {
  let el = imgCache.get(m.f);
  if (!el) { el = new Image(); el.onload = () => { dirty = 1; }; el.src = '/img/' + m.f; imgCache.set(m.f, el); }
  return el;
}
const selImg = () => (images[cur] || []).find(m => m.id === sel);
function imgAt(p) { const I = images[cur] || []; for (let i = I.length - 1; i >= 0; i--) { const m = I[i]; if (p[0] >= m.x && p[0] <= m.x + m.w && p[1] >= m.y && p[1] <= m.y + m.h) return m; } }
function handleAt(m, e) {
  const c = [[m.x, m.y], [m.x + m.w, m.y], [m.x, m.y + m.h], [m.x + m.w, m.y + m.h]];
  for (let i = 0; i < 4; i++) if (Math.abs(e.clientX - (c[i][0] * v.k + v.x)) <= 12 && Math.abs(e.clientY - (c[i][1] * v.k + v.y)) <= 12) return i;
  return -1;
}
function dragMove(p) {
  const m = drag.im, o = drag.o;
  if (drag.t === 'm') { m.x = o.x + p[0] - drag.sx; m.y = o.y + p[1] - drag.sy; }
  else { // resize from a corner, keeping the aspect ratio, anchored at the opposite corner
    const ax = (drag.hd & 1) ? o.x : o.x + o.w, ay = (drag.hd & 2) ? o.y : o.y + o.h;
    const w = Math.max(20 / v.k, Math.abs(p[0] - ax)); m.w = w; m.h = w * o.h / o.w;
    m.x = (drag.hd & 1) ? ax : ax - w; m.y = (drag.hd & 2) ? ay : ay - m.h;
  }
  const now = Date.now();
  if (now - drag.ts > 50) { drag.ts = now; send({ t: 'iupd', b: drag.b, id: m.id, d: { x: m.x, y: m.y, w: m.w, h: m.h } }); }
  dirty = 1;
}
function endDrag() {
  if (!drag) return;
  const m = drag.im, o = drag.o, n = { x: m.x, y: m.y, w: m.w, h: m.h }, b = drag.b; drag = null;
  send({ t: 'iupd', b, id: m.id, d: n });
  if (JSON.stringify(o) !== JSON.stringify(n)) pushU({ b, upd: [[m.id, o, n]] });
}
function overlay() {
  const m = selImg(); if (!m) return;
  const x = (m.x * v.k + v.x) * dpr, y = (m.y * v.k + v.y) * dpr, w = m.w * v.k * dpr, h = m.h * v.k * dpr;
  g.lineWidth = 2 * dpr; g.strokeStyle = m.l ? '#888' : '#2f6fed'; g.setLineDash(m.l ? [6 * dpr, 4 * dpr] : []); g.strokeRect(x, y, w, h); g.setLineDash([]);
  if (m.l) { g.font = 16 * dpr + 'px sans-serif'; g.fillText('🔒', x + 4 * dpr, y + 18 * dpr); return; }
  g.fillStyle = '#fff';
  for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) { g.fillRect(cx - 5 * dpr, cy - 5 * dpr, 10 * dpr, 10 * dpr); g.strokeRect(cx - 5 * dpr, cy - 5 * dpr, 10 * dpr, 10 * dpr); }
}
function updIb() {
  const m = selImg(); $('ib').hidden = !m;
  if (m) { $('ilk').textContent = m.l ? '🔓 Unlock' : '🔒 Lock'; $('ide').disabled = !!m.l; }
}
function toast(t) { const e = $('tt'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { e.hidden = true; }, 4000); }
async function addFile(f) {
  if (!ready) return toast('Not connected yet. Try again in a moment.');
  if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) return toast('Only PNG, JPEG, GIF or WebP images can be added.');
  if (f.size > 15 * 1024 * 1024) return toast('That image is over the 15 MB limit.');
  const b = cur;
  try {
    const u = URL.createObjectURL(f), el = new Image();
    await new Promise((ok, no) => { el.onload = ok; el.onerror = no; el.src = u; }); URL.revokeObjectURL(u);
    const r = await fetch('/upload', { method: 'POST', headers: { 'Content-Type': f.type }, body: f });
    if (!r.ok) throw 0;
    const { f: fid } = await r.json(), nw = el.naturalWidth, nh = el.naturalHeight;
    const w = Math.min(nw, innerWidth * 0.4 / v.k), h = w * nh / nw;
    const m = { id: uid(), f: fid, name: f.name || 'image', x: (innerWidth / 2 - v.x) / v.k - w / 2, y: (innerHeight / 2 - v.y) / v.k - h / 2, w, h, nw, nh, l: 0 };
    const a = { b, iadd: [m] }; ap(a); pushU(a);
    if (b === cur) { sel = m.id; setTool('select'); updIb(); }
  } catch (e) { toast('Could not add that image.'); }
}
$('ia').onclick = () => $('fi').click();
$('fi').onchange = e => { if (e.target.files[0]) addFile(e.target.files[0]); e.target.value = ''; };
addEventListener('paste', e => { for (const it of e.clipboardData.items) if (it.kind === 'file' && it.type.startsWith('image/')) { addFile(it.getAsFile()); break; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (f) addFile(f); });
$('ilk').onclick = () => { const m = selImg(); if (!m || !ready) return; const a = { b: cur, upd: [[m.id, { l: m.l ? 1 : 0 }, { l: m.l ? 0 : 1 }]] }; ap(a); pushU(a); };
$('ide').onclick = () => { const m = selImg(); if (!m || m.l || !ready) return; const a = { b: cur, irem: [m] }; ap(a); pushU(a); };
$('idl').onclick = () => { // downloads the original uploaded file, untouched
  const m = selImg(); if (!m) return;
  const ext = m.f.split('.')[1], a = document.createElement('a');
  a.href = '/img/' + m.f; a.download = /\.\w+$/.test(m.name) ? m.name : m.name + '.' + ext;
  document.body.append(a); a.click(); a.remove();
};

// ---------- UI ----------
function tabs() {
  const b = $('tabs'); b.innerHTML = '';
  boards.forEach(x => {
    const t = document.createElement('button'); t.textContent = x.name; t.className = x.id === cur ? 'on' : '';
    t.onclick = () => { cur = x.id; sel = null; updIb(); tabs(); ub(); dirty = 1; };
    t.ondblclick = () => $('rbtn').click();
    b.append(t);
  });
  const a = b.querySelector('.on'); if (a) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function removeBoard(id) {
  const i = boards.findIndex(b => b.id === id); if (i < 0) return;
  boards = boards.filter(b => b.id !== id); delete strokes[id]; delete images[id]; delete HS[id];
  if (cur === id) { cur = boards[Math.max(0, i - 1)].id; sel = null; }
  tabs(); ub(); updIb(); dirty = 1;
}
$('nbtn').onclick = () => { // new boards always appear at the end of the tab list; this button stays put on the left
  if (!ready) return;
  let k = boards.length + 1; while (boards.some(b => b.name === 'Board ' + k)) k++;
  const bd = { id: 'b' + uid(), name: 'Board ' + k };
  boards.push(bd); strokes[bd.id] = []; cur = bd.id; sel = null; updIb(); send({ t: 'board', ...bd }); tabs(); ub(); dirty = 1;
};
$('rbtn').onclick = () => {
  const x = boards.find(b => b.id === cur), n = ready && x && prompt('Rename board', x.name);
  if (n) { x.name = n.slice(0, 40); send({ t: 'ren', id: x.id, name: x.name }); tabs(); }
};
$('dbtn').onclick = () => {
  const x = boards.find(b => b.id === cur); if (!ready || !x) return;
  if (boards.length < 2) return toast('A notebook needs at least one board.');
  if (!confirm('Delete "' + x.name + '" and everything on it, for everyone? This cannot be undone.')) return;
  send({ t: 'bdel', id: x.id }); removeBoard(x.id);
};
function setTool(t) {
  tool = t;
  document.querySelectorAll('[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  $('sz').value = S[t] || 4; $('em').hidden = t !== 'eraser'; $('col').hidden = t !== 'pen'; $('sw').hidden = t === 'hand' || t === 'select';
  cv.style.cursor = cc();
}
document.querySelectorAll('[data-t]').forEach(b => b.onclick = () => setTool(b.dataset.t));
$('sz').oninput = e => { if (S[tool]) S[tool] = +e.target.value; };
$('gb').onclick = () => { $('gp').hidden = !$('gp').hidden; };
$('gon').onchange = e => { G.on = e.target.checked; dirty = 1; };
$('gt').oninput = e => { G.t = +e.target.value; dirty = 1; };
$('gs').oninput = e => { G.sp = +e.target.value; dirty = 1; };
$('gc').oninput = e => { G.c = e.target.value; dirty = 1; };
$('sh').onclick = async () => {
  try { await navigator.clipboard.writeText(link()); $('sh').textContent = '✔ Copied'; }
  catch { prompt('Copy this link to invite others', link()); }
  setTimeout(() => { $('sh').textContent = '🔗 Share'; }, 1500);
};

$('ft').onclick = () => { fingerDraw = 1 - fingerDraw; $('ft').textContent = fingerDraw ? '☝ Finger: Draw' : '☝ Finger: Pan'; };
if (!('ontouchstart' in window) && !navigator.maxTouchPoints) $('ft').hidden = true; // only useful on touchscreens
addEventListener('gesturestart', e => e.preventDefault()); // stop iPad Safari page-zooming
$('nbn').value = nb;
$('nbn').onchange = e => { const n = cl(e.target.value); if (n) location.search = '?nb=' + n; };
setTool('pen'); tabs(); ub(); render(); conn();
