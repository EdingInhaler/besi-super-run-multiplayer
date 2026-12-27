'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const {
  TokenBucket,
  createIpCounter,
  getClientIp,
  applySecurityHeaders,
  buildAllowedOriginSet,
  isAllowedWsOrigin,
  sanitizeNickname
} = require('./security');
const { RoomManager } = require('./rooms');
const { createStockTracker } = require('./stock-tracker');
const { createLeaderboardStore, getDailySeedInfo, getViennaDateKey } = require('./leaderboard');

const crypto = require('node:crypto');

function applyTerfensReadCors(req, res) {
  const origin = req.headers && req.headers.origin;
  if (origin === 'https://terfens.me' || origin === 'https://www.terfens.me') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  }
}

function applyTerfensAdminCors(req, res) {
  const origin = req.headers && req.headers.origin;
  if (origin === 'https://terfens.me' || origin === 'https://www.terfens.me') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Besi-Admin-Token');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  }
}

function checkBesiAdminToken(req, expected) {
  const secret = String(expected || '').trim();
  if (!secret) return { ok: false, statusCode: 503, error: 'BESI_ADMIN_TOKEN nicht konfiguriert.' };
  const candidate = String(req.headers && req.headers['x-besi-admin-token'] || '').trim();
  if (!candidate) return { ok: false, statusCode: 401, error: 'Admin-Token fehlt.' };
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return { ok: false, statusCode: 401, error: 'Ungültiges Admin-Token.' };
  }
  return { ok: true };
}

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function readJsonBody(req, maxBytes = 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        reject(Object.assign(new Error('Payload zu groß'), { statusCode: 413, closeConnection: true }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        reject(Object.assign(new Error('Leerer Request-Body'), { statusCode: 400 }));
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON-Objekt erforderlich'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch (_) {
        reject(Object.assign(new Error('Ungültiges JSON'), { statusCode: 400 }));
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('Lesefehler'), { statusCode: 400 }));
    });
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, no-cache, must-revalidate, max-age=0',
    'CDN-Cache-Control': 'no-store',
    'Cloudflare-CDN-Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function createAppServer(options = {}) {
  const host = options.host || process.env.HOST || '0.0.0.0';
  const port = options.port !== undefined ? Number(options.port) : Number(process.env.PORT || 3002);
  const publicDir = options.publicDir || PUBLIC_DIR;
  const maxConnectionsPerIp = options.maxConnectionsPerIp || Number(process.env.MAX_WS_PER_IP || 20);
  const httpRateCapacity = options.httpRateCapacity || 60;
  const httpRateRefill = options.httpRateRefill || 20;
  const allowLocalhostWs = (options.nodeEnv || process.env.NODE_ENV) !== 'production';
  const allowedOrigins = buildAllowedOriginSet(options.allowedOrigins || process.env.ALLOWED_ORIGINS || '');

  const leaderboard = createLeaderboardStore(options.dbPath);
  const ipCounter = createIpCounter(maxConnectionsPerIp);
  const httpBuckets = new Map();
  const submitBuckets = new Map();

  function getBucket(map, ip, capacity, refillPerSec) {
    if (map.size > 2000) {
      const now = Date.now();
      for (const [k, b] of map.entries()) {
        const elapsed = Math.max(0, (now - b.lastRefill) / 1000);
        if (b.tokens + elapsed * b.refillPerSec >= b.capacity) {
          map.delete(k);
        }
      }
      if (map.size > 2000) {
        const dropCount = Math.ceil(map.size * 0.2);
        let dropped = 0;
        for (const k of map.keys()) {
          map.delete(k);
          dropped += 1;
          if (dropped >= dropCount) break;
        }
      }
    }
    let bucket = map.get(ip);
    if (!bucket) {
      bucket = new TokenBucket(capacity, refillPerSec);
      map.set(ip, bucket);
    }
    return bucket;
  }

  function sendWsJson(socket, payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch (_) {
      // ignore broken socket write
    }
  }

  let wss;
  function broadcastAll(payload) {
    if (!wss) return;
    for (const client of wss.clients) {
      sendWsJson(client, payload);
    }
  }

  const stockTracker = createStockTracker({
    autoStart: options.stockAutoStart !== false,
    pollIntervalMs: options.stockPollMs,
    fetcher: options.stockFetcher,
    onUpdate(quote) {
      broadcastAll({ type: 'stock_quote', quote });
    }
  });

  const roomManager = new RoomManager({
    maxPlayers: options.maxPlayers || 8,
    minPlayers: options.minPlayers || 2,
    maxRooms: options.maxRooms,
    countdownMs: options.countdownMs,
    broadcastIntervalMs: options.broadcastIntervalMs,
    finishGraceMs: options.finishGraceMs,
    maxMatchMs: options.maxMatchMs,
    roomTtlMs: options.roomTtlMs,
    onSend: sendWsJson,
    getStockQuote: () => stockTracker.getSnapshot(),
    onMatchFinished(board, room) {
      if (!Array.isArray(board) || board.length === 0) return;
      const modeLabel = room.mode === 'points_race' ? 'Punkte-Rennen' : 'Last Standing';
      const meta = `${modeLabel} · ${board.length} Sp.`;
      for (const entry of board) {
        if (typeof entry.score === 'number' && entry.score > 0) {
          try {
            leaderboard.recordScore({
              category: 'multiplayer',
              name: entry.name,
              score: entry.score,
              stockPrice: entry.stockPrice,
              skin: entry.skin,
              meta: `#${entry.rank} (${meta})`
            });
          } catch (_) {}
        }
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    try {
      applySecurityHeaders(res, req);

      const ip = getClientIp(req);
      let reqUrl;
      try {
        reqUrl = new URL(req.url || '/', 'http://localhost');
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (reqUrl.pathname === '/healthz') {
        applyTerfensReadCors(req, res);
        const dbOk = leaderboard.ping();
        sendJson(res, dbOk ? 200 : 503, { ok: dbOk, dbOk, ...roomManager.getStats() });
        return;
      }

      if (reqUrl.pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
        res.end();
        return;
      }

      if (!getBucket(httpBuckets, ip, httpRateCapacity, httpRateRefill).consume(1)) {
        res.writeHead(429, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Retry-After': '2',
          'Cache-Control': 'private, no-store, max-age=0',
          'CDN-Cache-Control': 'no-store',
          'Cloudflare-CDN-Cache-Control': 'no-store'
        });
        res.end('Too Many Requests - please wait a moment and reload');
        return;
      }

      if (reqUrl.pathname === '/api/besi-stock') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        const quote =
          reqUrl.searchParams.get('refresh') === '1'
            ? await stockTracker.refresh(false)
            : stockTracker.getSnapshot();
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'private, no-store, no-cache, must-revalidate, max-age=0',
          'CDN-Cache-Control': 'no-store',
          'Cloudflare-CDN-Cache-Control': 'no-store'
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        res.end(JSON.stringify(quote));
        return;
      }

      if (reqUrl.pathname === '/api/leaderboard') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        applyTerfensReadCors(req, res);
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }
        sendJson(res, 200, leaderboard.getLeaderboards(10));
        return;
      }

      if (reqUrl.pathname === '/api/daily-leaderboard') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        applyTerfensReadCors(req, res);
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }
        const dateParam = reqUrl.searchParams.get('date');
        const info = getDailySeedInfo(dateParam || getViennaDateKey());
        sendJson(res, 200, {
          ok: true,
          ...info,
          entries: leaderboard.getDailyLeaderboard(info.dateKey, 10)
        });
        return;
      }

      if (reqUrl.pathname === '/api/daily-score') {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        if (!getBucket(submitBuckets, ip, options.submitCapacity || 10, options.submitRefill || 10 / 600).consume(1)) {
          res.setHeader('Retry-After', '60');
          sendJson(res, 429, { ok: false, error: 'Einreichungslimit erreicht – bitte etwas warten.' });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req, 4 * 1024);
        } catch (err) {
          sendJson(
            res,
            err.statusCode || 400,
            { ok: false, error: err.message },
            err.closeConnection ? { Connection: 'close' } : {}
          );
          return;
        }
        const result = leaderboard.recordDailyScore({
          dateKey: body.dateKey,
          name: sanitizeNickname(body.name, 'BESI-Ing'),
          score: Number(body.score),
          runTimeMs: body.runTimeMs !== undefined ? Number(body.runTimeMs) : 0,
          skin: body.skin
        });
        if (!result.ok) {
          sendJson(res, result.statusCode || 400, { ok: false, error: result.error });
          return;
        }
        sendJson(res, 201, result);
        return;
      }

      if (reqUrl.pathname === '/api/ghost/solo') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'private, no-store, no-cache, must-revalidate, max-age=0',
            'CDN-Cache-Control': 'no-store',
            'Cloudflare-CDN-Cache-Control': 'no-store'
          });
          res.end();
          return;
        }
        sendJson(res, 200, { ok: true, ghost: leaderboard.getTopSoloGhost() });
        return;
      }

      if (reqUrl.pathname === '/api/leaderboard/solo') {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        if (!getBucket(submitBuckets, ip, options.submitCapacity || 10, options.submitRefill || 10 / 600).consume(1)) {
          res.setHeader('Retry-After', '60');
          sendJson(res, 429, { ok: false, error: 'Einreichungslimit erreicht – bitte etwas warten.' });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req, 40 * 1024);
        } catch (err) {
          sendJson(
            res,
            err.statusCode || 400,
            { ok: false, error: err.message },
            err.closeConnection ? { Connection: 'close' } : {}
          );
          return;
        }
        const lvlNum = typeof body.level === 'number' && Number.isFinite(body.level) ? Math.max(1, Math.min(4, Math.round(body.level))) : 1;
        const meta = body.victory ? 'Kampagne ✓' : `Level ${lvlNum}`;
        const result = leaderboard.recordScore({
          category: 'solo',
          name: sanitizeNickname(body.name, 'BESI-Ing'),
          score: Number(body.score),
          stockPrice: Number(body.stockPrice),
          level: lvlNum,
          skin: body.skin,
          ghost: body.ghost,
          meta
        });
        if (!result.ok) {
          sendJson(res, result.statusCode || 400, { ok: false, error: result.error });
          return;
        }
        sendJson(res, 201, result);
        return;
      }

      if (reqUrl.pathname === '/api/public-rooms') {
        if (req.method !== 'GET') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        applyTerfensReadCors(req, res);
        sendJson(res, 200, { rooms: roomManager.listPublicRooms() });
        return;
      }

      if (reqUrl.pathname.startsWith('/api/admin/')) {
        applyTerfensAdminCors(req, res);
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        const auth = checkBesiAdminToken(req, options.adminToken !== undefined ? options.adminToken : process.env.BESI_ADMIN_TOKEN);
        if (!auth.ok) {
          sendJson(res, auth.statusCode, { ok: false, error: auth.error });
          return;
        }
        const lbMatch = /^\/api\/admin\/leaderboard\/(\d+)$/.exec(reqUrl.pathname);
        if (lbMatch && req.method === 'DELETE') {
          const deleted = leaderboard.deleteEntryById(Number(lbMatch[1]));
          sendJson(res, deleted ? 200 : 404, deleted ? { ok: true, id: Number(lbMatch[1]) } : { ok: false, error: 'Eintrag nicht gefunden.' });
          return;
        }
        const roomMatch = /^\/api\/admin\/rooms\/([A-Za-z0-9-]+)\/close$/.exec(reqUrl.pathname);
        if (roomMatch && req.method === 'POST') {
          const closed = roomManager.forceCloseRoom(roomMatch[1]);
          sendJson(res, closed ? 200 : 404, closed ? { ok: true, code: roomMatch[1].toUpperCase() } : { ok: false, error: 'Raum nicht gefunden.' });
          return;
        }
        sendJson(res, 404, { ok: false, error: 'Admin-Endpunkt nicht gefunden.' });
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let safePath = '/';
      try {
        safePath = decodeURIComponent(reqUrl.pathname);
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (safePath.includes('\0')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (safePath === '/') {
        safePath = '/index.html';
      }

      const resolvedPath = path.resolve(publicDir, `.${safePath}`);
      if (!resolvedPath.startsWith(publicDir + path.sep) && resolvedPath !== path.join(publicDir, 'index.html')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      fs.stat(resolvedPath, (err, stat) => {
        if (err || !stat.isFile()) {
          if (!res.headersSent) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          }
          res.end('Not Found');
          return;
        }

        const ext = path.extname(resolvedPath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const isHtml = ext === '.html';
        const headers = {
          'Content-Type': contentType,
          'Content-Length': stat.size,
          'Cache-Control': isHtml
            ? 'private, no-store, no-cache, must-revalidate, max-age=0'
            : 'public, max-age=0, must-revalidate',
          'CDN-Cache-Control': isHtml ? 'no-store' : 'max-age=0, must-revalidate',
          'Cloudflare-CDN-Cache-Control': isHtml ? 'no-store' : 'max-age=0, must-revalidate'
        };

        res.writeHead(200, headers);

        if (req.method === 'HEAD') {
          res.end();
          return;
        }

        const stream = fs.createReadStream(resolvedPath);
        stream.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(500);
          }
          res.end();
        });
        stream.pipe(res);
      });
    } catch (_) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'Interner Serverfehler.' });
      } else {
        try { res.end(); } catch (_) {}
      }
    }
  });

  wss = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxPayload || 2048
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      let reqUrl;
      try {
        reqUrl = new URL(req.url || '/', 'http://localhost');
      } catch (_) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      if (reqUrl.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const origin = req.headers.origin;
      if (!isAllowedWsOrigin(origin, allowedOrigins, { allowLocalhost: allowLocalhostWs })) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const ip = getClientIp(req);
      if (!ipCounter.canAdd(ip)) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        ws._clientIp = ip;
        ipCounter.add(ip);
        wss.emit('connection', ws, req);
      });
    } catch (_) {
      try {
        socket.destroy();
      } catch (_) {}
    }
  });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    const stateBucket = new TokenBucket(60, 35);
    const controlBucket = new TokenBucket(16, 6);
    sendWsJson(ws, { type: 'stock_quote', quote: stockTracker.getSnapshot() });

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      if (typeof data !== 'string' && !Buffer.isBuffer(data)) return;
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : data;
      if (text.length > 2048) {
        sendWsJson(ws, { type: 'error', error: 'Nachricht zu groß.' });
        return;
      }

      let msg;
      try {
        msg = JSON.parse(text);
      } catch (_) {
        sendWsJson(ws, { type: 'error', error: 'Ungültiges JSON.' });
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        sendWsJson(ws, { type: 'error', error: 'Ungültiger Nachrichtentyp.' });
        return;
      }

      if (msg.type === 'state') {
        if (!stateBucket.consume(1)) return;
        roomManager.handleState(ws, msg);
        return;
      }

      if (!controlBucket.consume(1)) {
        sendWsJson(ws, { type: 'error', error: 'Zu viele Aktionen – bitte kurz warten.' });
        return;
      }

      let res;
      switch (msg.type) {
        case 'ping':
          sendWsJson(ws, { type: 'pong', t: Date.now() });
          break;
        case 'create_room':
          res = roomManager.createRoom(ws, msg);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'join_room':
          res = roomManager.joinRoom(ws, msg);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'quick_match':
          res = roomManager.quickMatch(ws, msg);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'update_profile':
          res = roomManager.updateProfile(ws, msg);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'update_settings':
          res = roomManager.updateSettings(ws, msg);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'set_ready':
          res = roomManager.setReady(ws, msg.ready);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'start_match':
          res = roomManager.startMatch(ws);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'finish':
          roomManager.handleFinish(ws, msg);
          break;
        case 'eliminated':
          roomManager.handleEliminated(ws, msg);
          break;
        case 'rematch':
          res = roomManager.rematch(ws);
          if (!res.ok) sendWsJson(ws, { type: 'error', error: res.error });
          break;
        case 'leave_room':
          roomManager.removeSocket(ws, 'leave');
          sendWsJson(ws, { type: 'left_room' });
          break;
        default:
          sendWsJson(ws, { type: 'error', error: 'Unbekannter Befehl.' });
      }
    });

    const cleanupSocket = () => {
      if (ws._cleanedUp) return;
      ws._cleanedUp = true;
      roomManager.removeSocket(ws, 'disconnect');
      if (ws._clientIp) {
        ipCounter.remove(ws._clientIp);
      }
    };

    ws.on('close', cleanupSocket);
    ws.on('error', cleanupSocket);
  });

  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch (_) {
        ws.terminate();
      }
    }
  }, options.heartbeatMs || 20000);
  if (typeof heartbeatInterval.unref === 'function') {
    heartbeatInterval.unref();
  }

  let actualPort = port;

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        const addr = server.address();
        actualPort = addr && typeof addr === 'object' ? addr.port : port;
        resolve(actualPort);
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      clearInterval(heartbeatInterval);
      stockTracker.stop();
      roomManager.shutdown();
      for (const ws of wss.clients) {
        try {
          ws.terminate();
        } catch (_) {
          // ignore
        }
      }
      wss.close(() => {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close(() => {
          try {
            leaderboard.close();
          } catch (_) {}
          resolve();
        });
      });
    });
  }

  return {
    server,
    wss,
    roomManager,
    stockTracker,
    leaderboard,
    get port() {
      return actualPort;
    },
    listen,
    close
  };
}

if (require.main === module) {
  const app = createAppServer();
  app.listen().then((boundPort) => {
    console.log(`BESI Super Run Multiplayer server listening on ${process.env.HOST || '0.0.0.0'}:${boundPort}`);
  });

  const handleSignal = () => {
    app.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', handleSignal);
  process.on('SIGINT', handleSignal);
}

module.exports = { createAppServer };
