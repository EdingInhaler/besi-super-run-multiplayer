# BESI Super Run – Online-Multiplayer

Playable 2D Jump-&-Run browser game inspired by **BESI** (BE Semiconductor Industries N.V.) — built as part of the [terfens.me](https://terfens.me) project ecosystem.

**Live Demo:** [besirunner.terfens.me](https://besirunner.terfens.me)

## Features

- **4-Stage Solo Campaign:** *Tagebau / Mine*, *CNC-Werk*, *Reinraum / Hybrid Bonding*, and *Börsen-Finale*
- **Online Multiplayer (2–8 Players):**
  - Private rooms via 6-character Friend Code (`K7P-4M9`) & direct invite links (`/?room=K7P4M9`)
  - **Quick Match** open public lobbies
  - Deterministic synchronized level seed, ~18–20 Hz WebSocket sync (`ws` / `wss`), ghost rendering with nametags & live HUD
- **Live BESI.AS Stock Ticker & Börsen-Live-Events (`/api/besi-stock`):** Fetches live BESI stock market data and broadcasts WebSocket stock quotes (`liveEvent`) that dynamically switch gameplay modes:
  - **Bullrun-Modus (`>= +1.5 %`):** Visible HUD badge, Gold-Bonus multiplier (`1.5×`), and boosted stock pickups
  - **Crash-Challenge (`<= -1.5 %`):** Higher risk & faster hazards/enemies with extra score multiplier (`1.5×`)
  - **Seitwärtsmarkt (`-1.5 %` to `+1.5 %`):** Balanced standard market mode
- **#1 Solo Ghost-Replay (`/api/ghost/solo`):** Automatically records compact, validated `(t, x, y)` replay telemetry (`<= 32 KB` limit) for new #1 Solo highscores in SQLite, toggleable in the Solo HUD (`G` key or HUD button) as a semi-transparent `#1 Ghost` runner
- **Unlockable Player Skins (`5` Skins):** Unlock *BESI Ingenieur*, *Reinraum-Elite*, *Börsen-Bulle*, *Cyber-Bonding*, and *ATH-Legende* via score milestones stored in `localStorage`; selectable in Start/Join/Lobby menus and synchronized live across Multiplayer matches
- **Persistent SQLite Top-10 Leaderboard & Safe Migrations:** Separate Solo & Multiplayer highscores stored across server restarts (`CREATE TABLE IF NOT EXISTS` / idempotent `ALTER TABLE` upgrades preserve existing data)
- **Game Modes:** **Last Runner Standing** (3 lives) and **Punkte-Rennen** (infinite respawns)
- **Controls:** Full PC keyboard controls (`Arrow`/`WASD`, `Space`, `G` for Ghost) & responsive Mobile touch/swipe controls
- **Security Hardening:** Strict Content-Security-Policy & security headers, WebSocket `Origin` validation, token-bucket rate limiting, ghost payload bounds (`<= 32 KB`), and `maxRooms` capacity guard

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
