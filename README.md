# Crowd Thief server

One small Node process that serves the game and passes messages between players in a room.
The room maker's device runs the game, so the server stores nothing and needs no database.

## Try it on your own computer

Needs Node 18 or newer.

    npm install
    npm start

Open http://localhost:3000. To test with phones on the same Wi-Fi, open http://YOUR-COMPUTER-IP:3000 on each one.

## Put it online for free (Cloudflare)

`worker/index.js` is the same relay for Cloudflare Workers, with one Durable Object per room. `wrangler.jsonc` holds the settings.

1. In the Cloudflare dashboard open **Workers & Pages > Create application > Import a repository**.
2. Pick this repository, keep the settings as they are and deploy.

Every push to `main` then updates the live game.

## Put it online on your own server

You need a server with Node, a domain pointing at it, and HTTPS.

**1. Copy this folder to the server** (for example `/var/www/crowd-thief`), then:

    cd /var/www/crowd-thief
    npm ci --omit=dev

**2. Keep it running** with systemd. Save as `/etc/systemd/system/crowd-thief.service`:

    [Unit]
    Description=Crowd Thief
    After=network.target

    [Service]
    WorkingDirectory=/var/www/crowd-thief
    ExecStart=/usr/bin/node server.js
    Environment=PORT=3000 HOST=127.0.0.1 TRUST_PROXY=1
    Restart=always
    User=www-data

    [Install]
    WantedBy=multi-user.target

Then:

    sudo systemctl daemon-reload
    sudo systemctl enable --now crowd-thief

**3. Point nginx at it.** Replace the domain:

    server {
        listen 80;
        server_name play.example.com;

        location / {
            proxy_pass http://127.0.0.1:3000;
            proxy_http_version 1.1;
            proxy_set_header Host $http_host;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection "upgrade";
            proxy_read_timeout 120s;
        }
    }

Reload nginx, then add HTTPS:

    sudo nginx -t && sudo systemctl reload nginx
    sudo certbot --nginx -d play.example.com

**4. Check it:** https://play.example.com/health should answer `{"ok":true,...}`.

A `Dockerfile` is included if you would rather use a container host.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 3000 | Port to listen on |
| `HOST` | 0.0.0.0 | Use 127.0.0.1 behind nginx |
| `TRUST_PROXY` | off | Set to 1 behind nginx, so limits count each visitor and not the proxy |
| `MAX_ROOMS` | 2000 | Most rooms open at once |

## Good to know

- Run a single process. Rooms live in its memory, so PM2 cluster mode or several copies would split players up.
- A restart ends the games in progress. Players reconnect by themselves, but the current round may be lost.
- To update the game, replace `public/index.html` and restart the service.
- The room maker's device knows who every thief is, and so does the data sent in party mode. A player who opens developer tools could cheat. That is fine among friends, but add server-side rules before running prizes.
