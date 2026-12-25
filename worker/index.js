// Crowd Thief on Cloudflare: the same relay as server.js, with one Durable Object per room.
// The room maker's device runs the game; this only passes complete states between players.
const MAX_PEERS = 7;        // 6 players, plus room for one reconnecting
const MAX_BYTES = 8 * 1024; // largest message
const RATE = 45;            // messages a second per player, with a burst of twice that
const SILENT = 35000;       // a page says "h" every 10 s; one this quiet is gone

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/health') return Response.json({ ok: true });
    if (url.pathname === '/live') {
      const room = url.searchParams.get('room') || '', key = url.searchParams.get('key') || '';
      if (req.headers.get('Upgrade') !== 'websocket' || !/^ct-[a-z]{4}$/.test(room) || !/^[0-9a-f]{24}$/.test(key)) return new Response('Bad request', { status: 400 });
      // only pages served by this site may connect
      let origin = ''; try { origin = new URL(req.headers.get('Origin')).host; } catch {}
      if (origin !== url.host) return new Response('Forbidden', { status: 403 });
      return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
    }
    const res = await env.ASSETS.fetch(req);
    if (!(res.headers.get('content-type') || '').includes('text/html')) return res;
    return new HTMLRewriter().on('head', { element(e) { e.prepend('<script>window.CROWD_LIVE=1</script>', { html: true }); } }).transform(res);
  },
};

export class Room {
  constructor() { this.peers = new Map(); this.timer = null; }

  async fetch(req) {
    const q = new URL(req.url).searchParams;
    // The id comes from the client's secret key, so a dropped phone gets the same seat back.
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(q.get('room') + q.get('key')));
    const id = [...new Uint8Array(hash)].slice(0, 5).map(b => b.toString(16).padStart(2, '0')).join('');
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const old = this.peers.get(id), reply = new Response(null, { status: 101, webSocket: client });
    if (!old && this.peers.size >= MAX_PEERS) { ws.send('f'); ws.close(1000, 'full'); return reply; }

    const me = { ws, last: null, seen: Date.now() };
    this.peers.set(id, me);
    if (old) try { old.ws.close(1000, 'replaced'); } catch {}
    ws.send('i' + id);
    for (const [k, p] of this.peers) if (k !== id && p.last) ws.send(p.last);

    let budget = RATE * 2, at = Date.now();
    ws.addEventListener('message', e => {
      const now = Date.now(), d = e.data; me.seen = now;
      if (typeof d !== 'string' || d[0] !== 'p' || d[1] !== '{') return;
      if (d.length > MAX_BYTES) { ws.close(1009, 'too big'); return this.drop(id, me); }
      budget = Math.min(RATE * 2, budget + (now - at) / 1000 * RATE); at = now;
      if (budget < 1) return;
      budget--;
      me.last = 'u' + id + ' ' + d.slice(1);
      this.tell(id, me.last);
    });
    const gone = () => this.drop(id, me);
    ws.addEventListener('close', () => { try { ws.close(); } catch {} gone(); });
    ws.addEventListener('error', gone);
    this.timer ??= setInterval(() => { const t = Date.now(); for (const [k, p] of [...this.peers]) if (t - p.seen > SILENT) { try { p.ws.close(1001, 'silent'); } catch {} this.drop(k, p); } }, 10000);
    return reply;
  }

  tell(from, msg) { for (const [k, p] of this.peers) if (k !== from) try { p.ws.send(msg); } catch {} }

  drop(id, me) {
    if (this.peers.get(id) !== me) return; // already replaced by a reconnect
    this.peers.delete(id);
    this.tell(id, 'l' + id);
    if (!this.peers.size) { clearInterval(this.timer); this.timer = null; }
  }
}
