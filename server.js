const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000;
const DIR = path.join(process.env.DATA_DIR || __dirname, 'data');
// Works with files in a public/ folder OR all in the same folder as server.js (only these two files are ever served)
const PUB = fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : __dirname;
const ALLOW = new Set(['/index.html', '/app.js']);
const UP = path.join(DIR, 'uploads'), MAXIMG = 15 * 1024 * 1024;
const IDF = /^[a-f0-9]{16}\.(png|jpg|gif|webp)$/;
const IMT = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
// identify the image type from its first bytes (never trust the client's claim); the file itself is stored untouched
const sniff = b => b.length < 12 ? null : (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) ? 'png'
  : (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ? 'jpg' : b.toString('latin1', 0, 4) === 'GIF8' ? 'gif'
  : (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') ? 'webp' : null;
try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { console.warn('Cannot create data dir:', e.message); }
try { fs.mkdirSync(UP, { recursive: true }); } catch (e) { console.warn('Cannot create uploads dir:', e.message); }
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const srv = http.createServer((q, r) => {
  let f = q.url.split('?')[0];
  if (q.method === 'POST' && f === '/upload') {
    const parts = []; let size = 0, big = 0;
    q.on('data', c => { size += c.length; if (size > MAXIMG) { big = 1; q.destroy(); } else parts.push(c); });
    q.on('end', () => {
      if (big) return;
      const b = Buffer.concat(parts), ext = sniff(b);
      if (!ext) return r.writeHead(415).end('Unsupported image');
      const fid = crypto.randomBytes(8).toString('hex') + '.' + ext;
      fs.writeFile(path.join(UP, fid), b, e => e ? r.writeHead(500).end('Save failed')
        : r.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ f: fid })));
    });
    return;
  }
  if (q.method === 'GET' && f.startsWith('/img/')) {
    const fid = f.slice(5);
    if (!IDF.test(fid)) return r.writeHead(404).end('Not found');
    const st = fs.createReadStream(path.join(UP, fid));
    st.on('error', () => { if (!r.headersSent) r.writeHead(404).end('Not found'); else r.destroy(); });
    st.on('open', () => {
      r.writeHead(200, { 'Content-Type': IMT[fid.split('.')[1]], 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
      st.pipe(r);
    });
    return;
  }
  if (f === '/') f = '/index.html';
  const p = path.join(PUB, path.normalize(f));
  if (!ALLOW.has(f)) return r.writeHead(404).end('Not found');
  fs.readFile(p, (e, d) => {
    if (e) return r.writeHead(404).end('Not found');
    r.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' }).end(d);
  });
});

// Notebooks: { boards:[{id,name}], strokes:{boardId:[stroke]} } — kept in memory, saved to data/<id>.json
const nbs = {}, rooms = {}, timers = {};
const clean = s => String(s).replace(/[^\w-]/g, '').slice(0, 40) || 'main';
function load(id) {
  if (nbs[id]) return nbs[id];
  let n;
  try { n = JSON.parse(fs.readFileSync(path.join(DIR, id + '.json'))); }
  catch { n = { boards: [{ id: 'b1', name: 'Board 1' }], strokes: { b1: [] } }; }
  n.images = n.images || {};
  return (nbs[id] = n);
}
function save(id) {
  clearTimeout(timers[id]);
  timers[id] = setTimeout(() => {
    const n = nbs[id];
    fs.writeFile(path.join(DIR, id + '.json'), JSON.stringify(n), () => {});
  }, 1000);
}

const wss = new WebSocketServer({ server: srv, maxPayload: 2 * 1024 * 1024 });
wss.on('connection', ws => {
  let id, n;
  ws.on('message', m => { try {
    let d; try { d = JSON.parse(m); } catch { return; }
    if (d.t === 'join') {
      id = clean(d.nb); n = load(id);
      (rooms[id] = rooms[id] || new Set()).add(ws);
      ws.send(JSON.stringify({ t: 'init', boards: n.boards, strokes: n.strokes, images: n.images }));
      return;
    }
    if (!n) return;
    const S = n.strokes; let out = m.toString();
    if (d.t === 'board') {
      if (typeof d.id !== 'string' || n.boards.length >= 50 || S[d.id]) return;
      n.boards.push({ id: d.id.slice(0, 40), name: String(d.name).slice(0, 40) }); S[d.id] = [];
    } else if (d.t === 'ren') {
      const b = n.boards.find(b => b.id === d.id); if (!b) return;
      b.name = String(d.name).slice(0, 40);
    } else if (d.t === 'add') {
      if (!S[d.b] || !d.s || !Array.isArray(d.s.p)) return; S[d.b].push(d.s);
    } else if (d.t === 'pts') {
      const A = S[d.b]; let s;
      if (A) for (let i = A.length - 1; i >= 0; i--) if (A[i].id === d.id) { s = A[i]; break; }
      if (!s || !Array.isArray(d.p)) return;
      for (const q of d.p) s.p.push(q);
    } else if (d.t === 'del') {
      if (!S[d.b]) return; S[d.b] = S[d.b].filter(s => !d.ids.includes(s.id));
    } else if (d.t === 'iadd') {
      const i = d.i || {};
      if (!n.boards.some(b => b.id === d.b) || !IDF.test(String(i.f))) return;
      const c = { id: String(i.id).slice(0, 20), f: i.f, name: String(i.name || 'image').slice(0, 100), l: i.l ? 1 : 0 };
      for (const k of ['x', 'y', 'w', 'h', 'nw', 'nh']) { c[k] = +i[k]; if (!Number.isFinite(c[k])) return; }
      const I = (n.images[d.b] = n.images[d.b] || []);
      if (I.some(x => x.id === c.id)) return;
      I.push(c); out = JSON.stringify({ t: 'iadd', b: d.b, i: c });
    } else if (d.t === 'iupd') {
      const im = (n.images[d.b] || []).find(x => x.id === d.id), u = d.d || {};
      if (!im || (im.l && !('l' in u))) return; // locked images only accept an unlock
      const c = {};
      for (const k of ['x', 'y', 'w', 'h']) if (k in u && Number.isFinite(+u[k])) c[k] = +u[k];
      if ('l' in u) c.l = u.l ? 1 : 0;
      Object.assign(im, c); out = JSON.stringify({ t: 'iupd', b: d.b, id: d.id, d: c });
    } else if (d.t === 'idel') {
      const I = n.images[d.b]; if (!I || !Array.isArray(d.ids)) return;
      const gone = I.filter(x => d.ids.includes(x.id) && !x.l).map(x => x.id);
      if (!gone.length) return;
      n.images[d.b] = I.filter(x => !gone.includes(x.id)); out = JSON.stringify({ t: 'idel', b: d.b, ids: gone });
    } else if (d.t === 'bdel') {
      if (n.boards.length < 2 || !n.boards.some(b => b.id === d.id)) return; // a notebook always keeps one board
      n.boards = n.boards.filter(b => b.id !== d.id); delete S[d.id]; delete n.images[d.id];
      out = JSON.stringify({ t: 'bdel', id: d.id });
    } else return;
    for (const c of rooms[id]) if (c !== ws && c.readyState === 1) c.send(out);
    save(id);
  } catch (e) { console.error(e); } });
  ws.on('close', () => rooms[id]?.delete(ws));
});
setInterval(() => wss.clients.forEach(c => c.ping()), 25000); // keeps connections alive behind proxies

// never crash on a bad message; flush notebooks to disk when the host stops/restarts us
process.on('uncaughtException', e => console.error(e));
function flush() { for (const id in nbs) { try { fs.writeFileSync(path.join(DIR, id + '.json'), JSON.stringify(nbs[id])); } catch (e) {} } }
process.on('SIGTERM', () => { flush(); process.exit(0); });
process.on('SIGINT', () => { flush(); process.exit(0); });

srv.listen(PORT, () => console.log('Whiteboard running on port ' + PORT));
