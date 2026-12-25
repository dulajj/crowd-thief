// Crowd Thief server: serves one page and passes messages between the players in a room.
// The room maker's device runs the game, so nothing is simulated, parsed or stored here.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // set to 1 only behind nginx or another proxy you run
const MAX_PEERS = 7;       // 6 players, plus room for one reconnecting
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 2000;
const MAX_PER_IP = 30;     // open connections from one address
const MAX_BYTES = 8 * 1024; // largest message
const RATE = 45;           // messages a second per player, with a burst of twice that

/* ---- the page, compressed once at start ---- */
const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8')
  .replace('<head>', '<head><script>window.CROWD_LIVE=1</script>');
const TYPES = { '.jpg': 'image/jpeg', '.png': 'image/png', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json' };
const files = new Map(fs.readdirSync(path.join(__dirname, 'public')).filter(f => TYPES[path.extname(f)])
  .map(f => ['/' + f, { type: TYPES[path.extname(f)], body: fs.readFileSync(path.join(__dirname, 'public', f)) }]));
const plain = Buffer.from(html);
const gzip = zlib.gzipSync(plain, { level: 9 });
const etag = '"' + crypto.createHash('sha1').update(plain).digest('hex').slice(0, 16) + '"';

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: wss.clients.size }));
  }
  const file = files.get(url);
  if (file) { res.writeHead(200, { 'content-type': file.type, 'cache-control': url === '/sw.js' ? 'no-cache' : 'max-age=86400' }); return res.end(file.body); }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404); return res.end('Not found'); }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  const head = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', etag, vary: 'accept-encoding', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
  const zip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (zip) head['content-encoding'] = 'gzip';
  res.writeHead(200, head);
  res.end(req.method === 'HEAD' ? undefined : zip ? gzip : plain);
});

/* ---- rooms ----
   client -> server   p{json}        my whole state
   server -> client   i{id}          your id          u{id} {json}  someone's state
                      l{id}          someone left     f             the room is full   */
const rooms = new Map(); // name -> Map(id -> { ws, last })
const perIp = new Map();
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BYTES, perMessageDeflate: false });

const ipOf = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;

server.on('upgrade', (req, socket, head) => {
  const refuse = code => { socket.write(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  socket.on('error', () => {});
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return refuse('400 Bad Request'); }
  const name = url.searchParams.get('room') || '';
  const key = url.searchParams.get('key') || '';
  if (url.pathname !== '/live' || !/^ct-[a-z]{4}$/.test(name) || !/^[0-9a-f]{24}$/.test(key)) return refuse('400 Bad Request');
  // only pages served by this site may connect
  try { if (new URL(req.headers.origin).host !== req.headers.host) return refuse('403 Forbidden'); } catch { return refuse('403 Forbidden'); }
  const ip = ipOf(req);
  if ((perIp.get(ip) || 0) >= MAX_PER_IP) return refuse('429 Too Many Requests');
  if (!rooms.has(name) && rooms.size >= MAX_ROOMS) return refuse('503 Service Unavailable');
  wss.handleUpgrade(req, socket, head, ws => join(ws, name, key, ip));
});

function join(ws, name, key, ip) {
  // The id comes from the client's secret key, so a dropped phone gets the same seat back.
  const id = crypto.createHash('sha256').update(name + key).digest('hex').slice(0, 10);
  let room = rooms.get(name);
  if (!room) rooms.set(name, room = new Map());
  const old = room.get(id);
  if (!old && room.size >= MAX_PEERS) { ws.send('f'); return ws.close(); }
  perIp.set(ip, (perIp.get(ip) || 0) + 1);
  const me = { ws, last: null };
  room.set(id, me);
  if (old) old.ws.terminate();

  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.send('i' + id);
  for (const [k, p] of room) if (k !== id && p.last) ws.send(p.last);

  let budget = RATE * 2, at = Date.now();
  ws.on('message', (data, binary) => {
    const now = Date.now();
    budget = Math.min(RATE * 2, budget + (now - at) / 1000 * RATE); at = now;
    if (budget < 1 || binary || data[0] !== 112 /* p */ || data[1] !== 123 /* { */) return;
    budget--;
    const msg = 'u' + id + ' ' + data.toString('utf8', 1);
    me.last = msg;
    for (const [k, p] of room) {
      // a slow phone skips old frames instead of building up a queue: every message is a complete state
      if (k !== id && p.ws.readyState === 1 && p.ws.bufferedAmount < 64 * 1024) p.ws.send(msg);
    }
  });
  ws.on('close', () => {
    const n = (perIp.get(ip) || 1) - 1;
    if (n) perIp.set(ip, n); else perIp.delete(ip);
    if (room.get(id) !== me) return; // already replaced by a reconnect
    room.delete(id);
    for (const p of room.values()) if (p.ws.readyState === 1) p.ws.send('l' + id);
    if (!room.size) rooms.delete(name);
  });
}

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 20000).unref();

server.listen(PORT, HOST, () => console.log(`Crowd Thief is on http://localhost:${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { for (const ws of wss.clients) ws.close(1001); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); });
