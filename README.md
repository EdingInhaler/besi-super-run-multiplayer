# BESI Super Run – Online-Multiplayer

Playable 2D Jump-&-Run browser game inspired by **BESI** (BE Semiconductor Industries N.V.) — built as part of the [terfens.me](https://terfens.me) project ecosystem.

**Live Demo:** [besirunner.terfens.me](https://besirunner.terfens.me)

## Features

- **4-Stage Solo Campaign:** *Tagebau / Mine*, *CNC-Werk*, *Reinraum / Hybrid Bonding*, and *Börsen-Finale*
- **Online Multiplayer (2–8 Players):**
  - Private rooms via 6-character Friend Code (`K7P-4M9`) & direct invite links (`/?room=K7P4M9`)
  - **Quick Match** open public lobbies
  - Deterministic synchronized level seed, ~18–20 Hz WebSocket sync (`ws` / `wss`), ghost rendering with nametags & live HUD
- **Live BESI.AS Stock Ticker (`/api/besi-stock`):** Fetches live BESI stock market data and broadcasts WebSocket stock quotes that shape in-game market regimes (with safe fallback)
- **Persistent SQLite Top-10 Leaderboard:** Separate Solo & Multiplayer highscores stored across server restarts
- **Game Modes:** **Last Runner Standing** (3 lives) and **Punkte-Rennen** (infinite respawns)
- **Controls:** Full PC keyboard controls & responsive Mobile touch/swipe controls
- **Security Hardening:** Strict Content-Security-Policy & security headers, WebSocket `Origin` validation, token-bucket rate limiting, and `maxRooms` capacity guard

## Local Development & Tests

Requires **Node.js 20+** (tested on Node 22 with built-in `node:sqlite`).

```bash
npm ci
npm test
npm start
```

Open `http://127.0.0.1:3002`.

## Docker Deployment (`cloudflared` Reverse Proxy)

The Docker Compose setup binds strictly to `127.0.0.1:3002` on the host so a reverse proxy or Cloudflare Tunnel (`cloudflared`) can serve `https://besirunner.terfens.me` cleanly over HTTPS/WSS while persisting highscores in a Docker volume.

```bash
docker compose up -d --build
```

Verify health:

```bash
curl -fsS http://127.0.0.1:3002/healthz
```
