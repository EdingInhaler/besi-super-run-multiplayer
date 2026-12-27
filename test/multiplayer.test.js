'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');

const {
  CODE_ALPHABET,
  generateRoomCode,
  normalizeRoomCode,
  formatRoomCode,
  sanitizeNickname,
  validateStatePayload,
  TokenBucket
} = require('../server/security');
const { createAppServer } = require('../server/index');
const seededTrack = require('../public/seeded-track');
const { computeNextDailyStreak } = require('../public/daily');
const { getViennaDateKey } = require('../server/leaderboard');

function createWsHelper(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx !== -1) {
        const w = waiters.splice(idx, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        queue.push(msg);
      }
    });

    function waitFor(predicate, timeoutMs = 4000) {
      const qIdx = queue.findIndex(predicate);
      if (qIdx !== -1) {
        return Promise.resolve(queue.splice(qIdx, 1)[0]);
      }
      return new Promise((res, rej) => {
        const entry = {
          predicate,
          resolve: res,
          timer: setTimeout(() => {
            const pos = waiters.indexOf(entry);
            if (pos !== -1) waiters.splice(pos, 1);
            rej(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
          }, timeoutMs)
        };
        waiters.push(entry);
      });
    }

    function send(payload) {
      ws.send(JSON.stringify(payload));
    }

    function close() {
      return new Promise((res) => {
        if (ws.readyState === WebSocket.CLOSED) return res();
        ws.once('close', res);
        ws.close();
      });
    }

    ws.once('open', () => resolve({ ws, waitFor, send, close }));
    ws.once('error', reject);
  });
}

test('Security helpers: code format, XSS nickname sanitization, payload clamping, TokenBucket', () => {
  for (const ch of ['0', 'O', '1', 'I', 'L']) {
    assert.equal(CODE_ALPHABET.includes(ch), false);
  }
  const code = generateRoomCode();
  assert.equal(code.length, 6);
  assert.equal(normalizeRoomCode(`  ${code.slice(0, 3).toLowerCase()}-${code.slice(3).toLowerCase()} `), code);
  assert.equal(normalizeRoomCode('0O1IL2'), null);
  assert.equal(formatRoomCode(code), `${code.slice(0, 3)}-${code.slice(3)}`);

  const clean = sanitizeNickname('  <script>alert("x")</script>MaxMustermann123456 ');
  assert.equal(clean.includes('<'), false);
  assert.equal(clean.includes('>'), false);
  assert.ok(Array.from(clean).length <= 16);

  assert.equal(validateStatePayload({ x: NaN, y: 100 }), null);
  const clamped = validateStatePayload({
    x: 999999,
    y: -9999,
    vx: 5000,
    vy: -5000,
    facing: -1,
    lives: 150,
    score: -50,
    progress: 2.5,
    seq: 7
  });
  assert.equal(clamped.x, 10000);
  assert.equal(clamped.y, -400);
  assert.equal(clamped.vx, 1200);
  assert.equal(clamped.vy, -1500);
  assert.equal(clamped.lives, 99);
  assert.equal(clamped.score, 0);
  assert.equal(clamped.progress, 1);

  const bucket = new TokenBucket(2, 0);
  assert.equal(bucket.consume(1), true);
  assert.equal(bucket.consume(1), true);
  assert.equal(bucket.consume(1), false);
});

test('Seeded track determinism and obstacle safety invariants', () => {
  const trackA1 = seededTrack.buildSeededLevel(987654, 0);
  const trackA2 = seededTrack.buildSeededLevel(987654, 0);
  const trackB = seededTrack.buildSeededLevel(123456, 0);

  assert.deepEqual(trackA1, trackA2);
  assert.notDeepEqual(trackA1.grid, trackB.grid);

  for (let theme = 0; theme < 4; theme++) {
    for (let s = 1; s <= 15; s++) {
      const built = seededTrack.buildSeededLevel(s * 7919 + theme * 31, theme);
      // Verify spawn (0..12), checkpoint (74), and finish (140..147) have solid ground
      for (const safeCol of [2, 10, 74, 140, 142, 145]) {
        assert.equal(built.grid[12][safeCol], '#', `Safe col ${safeCol} must have solid ground`);
      }

      // Check wide gaps (>=4) are always covered by a moving platform
      let col = 0;
      while (col < built.cfg.width) {
        if (built.grid[12][col] === '.') {
          let end = col;
          while (end + 1 < built.cfg.width && built.grid[12][end + 1] === '.') {
            end++;
          }
          const gapTiles = end - col + 1;
          if (gapTiles >= 4) {
            const hasBridge = built.platforms.some(
              (p) => p.minX <= col * seededTrack.TILE && p.maxX >= (end + 1) * seededTrack.TILE
            );
            assert.equal(hasBridge, true, `Gap ${col}..${end} in seed ${s} theme ${theme} lacks bridge`);
          }
          col = end + 1;
        } else {
          col++;
        }
      }
    }
  }
});

test('HTTP security headers, CSP & /healthz endpoint', async () => {
  const app = createAppServer({ dbPath: ':memory:', host: '127.0.0.1', port: 0 });
  const port = await app.listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('BESI'));
    assert.equal(html.includes('<script>'), false);

    const csp = res.headers.get('content-security-policy');
    assert.ok(csp && csp.includes("script-src 'self'"));
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

    const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.rooms, 0);

    const travRes = await fetch(`http://127.0.0.1:${port}/../package.json`);
    assert.ok(travRes.status === 403 || travRes.status === 404);
  } finally {
    await app.close();
  }
});

test('Multiplayer E2E: 2-player join by code, seed sync, world_state, finish, results, rematch', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    countdownMs: 80,
    broadcastIntervalMs: 30,
    finishGraceMs: 300
  });
  const port = await app.listen();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const clients = [];

  try {
    const c1 = await createWsHelper(wsUrl);
    const c2 = await createWsHelper(wsUrl);
    clients.push(c1, c2);

    c1.send({ type: 'create_room', name: '<b>Alice</b>', color: '#0ea5e9', mode: 'points_race', theme: 2 });
    const c1Joined = await c1.waitFor((m) => m.type === 'room_joined');
    assert.equal(c1Joined.room.players.length, 1);
    assert.equal(c1Joined.room.players[0].name, 'bAlice/b');

    const formattedCode = c1Joined.room.displayCode.toLowerCase();
    c2.send({ type: 'join_room', code: formattedCode, name: 'Bob', color: '#22c55e' });
    const c2Joined = await c2.waitFor((m) => m.type === 'room_joined');
    assert.equal(c2Joined.room.code, c1Joined.room.code);
    assert.equal(c2Joined.room.players.length, 2);

    await c1.waitFor((m) => m.type === 'room_update' && m.room.players.length === 2);

    c2.send({ type: 'set_ready', ready: true });
    await Promise.all([
      c1.waitFor((m) => m.type === 'room_update' && m.room.players[1].ready === true),
      c2.waitFor((m) => m.type === 'room_update' && m.room.players[1].ready === true)
    ]);

    c1.send({ type: 'start_match' });
    const [cd1, cd2] = await Promise.all([
      c1.waitFor((m) => m.type === 'match_countdown'),
      c2.waitFor((m) => m.type === 'match_countdown')
    ]);
    assert.equal(cd1.seed, cd2.seed);
    assert.equal(cd1.theme, 2);
    assert.equal(cd1.mode, 'points_race');

    const [st1, st2] = await Promise.all([
      c1.waitFor((m) => m.type === 'match_start'),
      c2.waitFor((m) => m.type === 'match_start')
    ]);
    assert.equal(st1.seed, st2.seed);

    c1.send({
      type: 'state',
      x: 1200,
      y: 360,
      vx: 150,
      vy: 0,
      facing: 1,
      score: 650,
      items: 12,
      stockPrice: 68.5,
      progress: 0.25,
      seq: 2
    });
    const wsUpdateForBob = await c2.waitFor(
      (m) => m.type === 'world_state' && m.players.some((p) => p.id === c1Joined.playerId && p.x === 1200)
    );
    const aliceInBob = wsUpdateForBob.players.find((p) => p.id === c1Joined.playerId);
    assert.equal(aliceInBob.score, 650);

    c1.send({ type: 'finish', score: 2500, items: 40, stockPrice: 92, progress: 1, runTimeMs: 14500 });
    c2.send({ type: 'finish', score: 1800, items: 30, stockPrice: 78, progress: 1, runTimeMs: 17200 });

    const [res1, res2] = await Promise.all([
      c1.waitFor((m) => m.type === 'match_results'),
      c2.waitFor((m) => m.type === 'match_results')
    ]);
    assert.equal(res1.leaderboard.length, 2);
    assert.equal(res1.leaderboard[0].id, c1Joined.playerId);
    assert.equal(res2.leaderboard[1].id, c2Joined.playerId);

    c1.send({ type: 'rematch' });
    const [rm1, rm2] = await Promise.all([
      c1.waitFor((m) => m.type === 'room_update' && m.room.status === 'lobby' && m.notice && m.notice.includes('Neue Runde')),
      c2.waitFor((m) => m.type === 'room_update' && m.room.status === 'lobby' && m.notice && m.notice.includes('Neue Runde'))
    ]);
    assert.equal(rm1.room.players.length, 2);
    assert.equal(rm2.room.players.find((p) => p.id === c2Joined.playerId).ready, false);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await app.close();
  }
});

test('Last Runner Standing elimination & Host migration + empty room cleanup', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    countdownMs: 60,
    broadcastIntervalMs: 30
  });
  const port = await app.listen();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const clients = [];

  try {
    const host = await createWsHelper(wsUrl);
    const guest = await createWsHelper(wsUrl);
    clients.push(host, guest);

    host.send({ type: 'create_room', name: 'HostA', mode: 'last_standing' });
    const hJoin = await host.waitFor((m) => m.type === 'room_joined');

    guest.send({ type: 'join_room', code: hJoin.room.code, name: 'GuestB' });
    const gJoin = await guest.waitFor((m) => m.type === 'room_joined');
    await host.waitFor((m) => m.type === 'room_update');

    guest.send({ type: 'set_ready', ready: true });
    await host.waitFor((m) => m.type === 'room_update' && m.room.players[1].ready);

    host.send({ type: 'start_match' });
    await Promise.all([
      host.waitFor((m) => m.type === 'match_start'),
      guest.waitFor((m) => m.type === 'match_start')
    ]);

    // Guest loses all 3 lives -> match ends immediately with Host winning
    guest.send({ type: 'eliminated', score: 300, progress: 0.42 });
    const [resH, resG] = await Promise.all([
      host.waitFor((m) => m.type === 'match_results'),
      guest.waitFor((m) => m.type === 'match_results')
    ]);
    assert.equal(resH.reason, 'last_runner_standing');
    assert.equal(resH.leaderboard[0].id, hJoin.playerId);
    assert.equal(resG.leaderboard[1].eliminated, true);

    // Host disconnects -> guest becomes migrated host on results screen
    await host.close();
    const migrated = await guest.waitFor(
      (m) => m.type === 'room_update' && m.room.hostId === gJoin.playerId
    );
    assert.equal(migrated.room.players.length, 1);

    // Guest closes -> empty room gets cleaned up
    await guest.close();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(app.roomManager.getStats().rooms, 0);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await app.close();
  }
});

test('Room capacity limit (8 players), bad JSON resilience, and per-IP WS connection limit', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    maxConnectionsPerIp: 2
  });
  const port = await app.listen();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const clients = [];

  try {
    const c1 = await createWsHelper(wsUrl);
    const c2 = await createWsHelper(wsUrl);
    clients.push(c1, c2);

    // Malformed JSON should return an error frame and keep connection open
    c1.ws.send('{bad-json');
    const errMsg = await c1.waitFor((m) => m.type === 'error');
    assert.ok(errMsg.error.length > 0);

    // 3rd concurrent WS from same IP should fail upgrade (429)
    await assert.rejects(
      new Promise((resolve, reject) => {
        const extra = new WebSocket(wsUrl);
        extra.once('open', () => {
          extra.close();
          resolve();
        });
        extra.once('unexpected-response', (_req, res) => {
          reject(new Error(`HTTP ${res.statusCode}`));
        });
        extra.once('error', reject);
      }),
      /429|ECONNRESET/
    );
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await app.close();
  }

  // Separate server with default higher IP limit to test 8-player room cap
  const appCap = createAppServer({ dbPath: ':memory:', host: '127.0.0.1', port: 0, maxConnectionsPerIp: 20 });
  const portCap = await appCap.listen();
  const urlCap = `ws://127.0.0.1:${portCap}/ws`;
  const eight = [];

  try {
    const host = await createWsHelper(urlCap);
    eight.push(host);
    host.send({ type: 'create_room', name: 'P1' });
    const hJoined = await host.waitFor((m) => m.type === 'room_joined');
    const code = hJoined.room.code;

    for (let i = 2; i <= 8; i++) {
      const cli = await createWsHelper(urlCap);
      eight.push(cli);
      cli.send({ type: 'join_room', code, name: `P${i}` });
      await cli.waitFor((m) => m.type === 'room_joined');
    }

    const ninth = await createWsHelper(urlCap);
    eight.push(ninth);
    ninth.send({ type: 'join_room', code, name: 'P9' });
    const fullErr = await ninth.waitFor((m) => m.type === 'error');
    assert.ok(fullErr.error.includes('voll'));
  } finally {
    await Promise.all(eight.map((c) => c.close()));
    await appCap.close();
  }
});

test('Stock tracker: Yahoo Finance parser, 5 market regimes, /api/besi-stock, and fallback', async () => {
  const {
    createStockTracker,
    computeMarketRegime,
    parseYahooChartResponse,
    FALLBACK_QUOTE
  } = require('../server/stock-tracker');

  assert.equal(computeMarketRegime(2.1).id, 'bull');
  assert.equal(computeMarketRegime(0.8).id, 'mild_bull');
  assert.equal(computeMarketRegime(0.0).id, 'neutral');
  assert.equal(computeMarketRegime(-0.7).id, 'mild_bear');
  assert.equal(computeMarketRegime(-2.4).id, 'bear');

  const sampleYahoo = {
    chart: {
      result: [
        {
          meta: {
            symbol: 'BESI.AS',
            currency: 'EUR',
            exchangeName: 'AMS',
            regularMarketPrice: 142.5,
            chartPreviousClose: 138.0,
            regularMarketDayHigh: 143.1,
            regularMarketDayLow: 137.4,
            regularMarketVolume: 310500,
            regularMarketTime: 1797007000,
            longName: 'BE Semiconductor Industries N.V.'
          },
          indicators: {
            quote: [{ close: [138.2, 139.5, null, 141.0, 142.5] }]
          }
        }
      ]
    }
  };

  const parsed = parseYahooChartResponse(sampleYahoo);
  assert.equal(parsed.symbol, 'BESI.AS');
  assert.equal(parsed.price, 142.5);
  assert.equal(parsed.previousClose, 138);
  assert.equal(parsed.change, 4.5);
  assert.equal(parsed.changePercent, 3.26);
  assert.equal(parsed.regime.id, 'bull');
  assert.deepEqual(parsed.intraday, [138.2, 139.5, 141, 142.5]);

  // App with live mocked stockFetcher
  const appLive = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    stockAutoStart: false,
    stockFetcher: async () => sampleYahoo
  });
  const portLive = await appLive.listen();
  try {
    const updated = await appLive.stockTracker.refresh(true);
    assert.equal(updated.source, 'live');
    assert.equal(updated.price, 142.5);

    const res = await fetch(`http://127.0.0.1:${portLive}/api/besi-stock`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.price, 142.5);
    assert.equal(body.regime.id, 'bull');
  } finally {
    await appLive.close();
  }

  // Fallback when all endpoints fail
  const trackerFail = createStockTracker({
    autoStart: false,
    fetcher: async () => {
      throw new Error('upstream down');
    }
  });
  const fb = await trackerFail.refresh(true);
  assert.equal(fb.source, 'fallback');
  assert.equal(fb.stale, true);
  assert.equal(fb.price, FALLBACK_QUOTE.price);
});

test('WebSocket pushes stock_quote on connect and match_countdown carries live stockPrice', async () => {
  const mockedQuote = {
    chart: {
      result: [
        {
          meta: {
            symbol: 'BESI.AS',
            currency: 'EUR',
            exchangeName: 'AMS',
            regularMarketPrice: 151.25,
            chartPreviousClose: 150.0,
            regularMarketTime: 1797007000
          },
          indicators: { quote: [{ close: [150.0, 151.25] }] }
        }
      ]
    }
  };

  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    countdownMs: 60,
    broadcastIntervalMs: 30,
    stockAutoStart: false,
    stockFetcher: async () => mockedQuote
  });
  const port = await app.listen();
  await app.stockTracker.refresh(true);
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const clients = [];

  try {
    const c1 = await createWsHelper(wsUrl);
    const c2 = await createWsHelper(wsUrl);
    clients.push(c1, c2);

    const [q1, q2] = await Promise.all([
      c1.waitFor((m) => m.type === 'stock_quote'),
      c2.waitFor((m) => m.type === 'stock_quote')
    ]);
    assert.equal(q1.quote.price, 151.25);
    assert.equal(q2.quote.regime.id, 'mild_bull');

    c1.send({ type: 'create_room', name: 'LiveHost' });
    const joined = await c1.waitFor((m) => m.type === 'room_joined');
    assert.equal(joined.room.players[0].stockPrice, 151.25);

    c2.send({ type: 'join_room', code: joined.room.code, name: 'LiveGuest' });
    await c2.waitFor((m) => m.type === 'room_joined');
    c2.send({ type: 'set_ready', ready: true });
    await c1.waitFor((m) => m.type === 'room_update' && m.room.players[1].ready);

    c1.send({ type: 'start_match' });
    const [cd1, cd2] = await Promise.all([
      c1.waitFor((m) => m.type === 'match_countdown'),
      c2.waitFor((m) => m.type === 'match_countdown')
    ]);
    assert.equal(cd1.stockQuote.price, 151.25);
    assert.equal(cd2.room.players[0].stockPrice, 151.25);
    assert.equal(cd2.room.players[1].stockPrice, 151.25);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await app.close();
  }
});

test('SQLite Top-10 leaderboard persistence across restarts (Solo POST + Multiplayer finish)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'besirunner-lb-'));
  const dbPath = path.join(tmpDir, 'besi.sqlite');

  let app = createAppServer({
    dbPath,
    host: '127.0.0.1',
    port: 0,
    countdownMs: 40,
    broadcastIntervalMs: 25,
    stockAutoStart: false
  });
  let port = await app.listen();

  try {
    const soloPost = await fetch(`http://127.0.0.1:${port}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '<script>SoloPro</script>',
        score: 8400,
        stockPrice: 175.4,
        level: 4,
        victory: true
      })
    });
    assert.equal(soloPost.status, 201);
    const soloJson = await soloPost.json();
    assert.equal(soloJson.ok, true);
    assert.equal(soloJson.solo[0].name, 'scriptSoloPro/sc');
    assert.equal(soloJson.solo[0].meta, 'Kampagne ✓');

    // Play a quick multiplayer match and verify winner + runner auto-record into multiplayer Top 10
    const wsUrl = `ws://127.0.0.1:${port}/ws`;
    const c1 = await createWsHelper(wsUrl);
    const c2 = await createWsHelper(wsUrl);
    try {
      c1.send({ type: 'create_room', name: 'MpWinner', mode: 'points_race' });
      const j1 = await c1.waitFor((m) => m.type === 'room_joined');
      c2.send({ type: 'join_room', code: j1.room.code, name: 'MpSecond' });
      await c2.waitFor((m) => m.type === 'room_joined');
      c2.send({ type: 'set_ready', ready: true });
      await c1.waitFor((m) => m.type === 'room_update' && m.room.players[1].ready);
      c1.send({ type: 'start_match' });
      await Promise.all([
        c1.waitFor((m) => m.type === 'match_start'),
        c2.waitFor((m) => m.type === 'match_start')
      ]);
      c1.send({ type: 'finish', score: 3100, stockPrice: 144.2, progress: 1, runTimeMs: 9500 });
      c2.send({ type: 'finish', score: 2100, stockPrice: 120.5, progress: 1, runTimeMs: 11200 });
      await c1.waitFor((m) => m.type === 'match_results');
    } finally {
      await c1.close();
      await c2.close();
    }
  } finally {
    await app.close();
  }

  // Reopen server on same SQLite file to verify persistence across restarts
  app = createAppServer({ dbPath, host: '127.0.0.1', port: 0, stockAutoStart: false });
  port = await app.listen();
  try {
    const lb = await fetch(`http://127.0.0.1:${port}/api/leaderboard`).then((r) => r.json());
    assert.equal(lb.solo.length, 1);
    assert.equal(lb.solo[0].score, 8400);
    assert.equal(lb.multiplayer.length, 2);
    assert.equal(lb.multiplayer[0].name, 'MpWinner');
    assert.ok(lb.multiplayer[0].score >= 3100);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Quick Match, private room isolation, maxRooms cap, and strict WS Origin check', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    maxRooms: 2,
    stockAutoStart: false
  });
  const port = await app.listen();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const clients = [];

  try {
    // Origin checks on WS upgrade
    await assert.rejects(() => createWsHelper(wsUrl, { Origin: 'https://evil.example' }));
    const allowedCli = await createWsHelper(wsUrl, { Origin: 'https://besirunner.terfens.me' });
    clients.push(allowedCli);

    // 1. Private room is ignored by Quick Match
    allowedCli.send({ type: 'create_room', name: 'PrivHost', isPublic: false });
    const privRoom = await allowedCli.waitFor((m) => m.type === 'room_joined');
    assert.equal(privRoom.room.isPublic, false);

    // 2. First Quick Match user creates a new public lobby (since only private exists)
    const q1 = await createWsHelper(wsUrl);
    const q2 = await createWsHelper(wsUrl);
    const capCli = await createWsHelper(wsUrl);
    clients.push(q1, q2, capCli);

    q1.send({ type: 'quick_match', name: 'QuickOne' });
    const q1Joined = await q1.waitFor((m) => m.type === 'room_joined');
    assert.equal(q1Joined.room.isPublic, true);
    assert.notEqual(q1Joined.room.code, privRoom.room.code);

    const pubList = await fetch(`http://127.0.0.1:${port}/api/public-rooms`).then((r) => r.json());
    assert.equal(pubList.rooms.length, 1);
    assert.equal(pubList.rooms[0].code, q1Joined.room.code);

    // 3. Second Quick Match user automatically joins q1's open public lobby
    q2.send({ type: 'quick_match', name: 'QuickTwo' });
    const q2Joined = await q2.waitFor((m) => m.type === 'room_joined');
    assert.equal(q2Joined.room.code, q1Joined.room.code);
    assert.equal(q2Joined.room.players.length, 2);

    // 4. Host can toggle public/private visibility
    q1.send({ type: 'update_settings', isPublic: false });
    await q2.waitFor((m) => m.type === 'room_update' && m.room.isPublic === false);

    // 5. Global maxRooms=2 limit rejects creating a 3rd simultaneous room
    capCli.send({ type: 'create_room', name: 'OverLimit' });
    const limitErr = await capCli.waitFor((m) => m.type === 'error');
    assert.ok(limitErr.error.includes('Server-Raumlimit'));
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await app.close();
  }
});

test('Börsen-Live-Events: Schwellenwerte (+1,5% Bullrun / -1,5% Crash / Seitwärts), /api/besi-stock & WS stock_quote', async () => {
  const { computeMarketEvent } = require('../server/stock-tracker');

  // Threshold unit assertions
  const bullAtBoundary = computeMarketEvent(1.5);
  assert.equal(bullAtBoundary.id, 'bullrun');
  assert.equal(bullAtBoundary.goldBonusMultiplier, 1.5);
  assert.equal(bullAtBoundary.badge, 'BULLRUN-MODUS');

  const bullHigh = computeMarketEvent(3.25);
  assert.equal(bullHigh.id, 'bullrun');
  assert.equal(bullHigh.goldBonusMultiplier, 1.5);

  const crashAtBoundary = computeMarketEvent(-1.5);
  assert.equal(crashAtBoundary.id, 'crash');
  assert.equal(crashAtBoundary.scoreMultiplier, 1.5);
  assert.equal(crashAtBoundary.dipMultiplier, 1.25);
  assert.equal(crashAtBoundary.badge, 'CRASH-CHALLENGE');

  const crashDeep = computeMarketEvent(-4.2);
  assert.equal(crashDeep.id, 'crash');
  assert.equal(crashDeep.scoreMultiplier, 1.5);

  for (const pct of [1.49, 0.2, 0, -0.5, -1.49, Number.NaN, null, undefined]) {
    const sw = computeMarketEvent(pct);
    assert.equal(sw.id, 'sideways');
    assert.equal(sw.goldBonusMultiplier, 1);
    assert.equal(sw.scoreMultiplier, 1);
    assert.equal(sw.badge, 'SEITWÄRTSMARKT');
  }

  // Mutable mocked Yahoo Finance feed driving HTTP + WS broadcasts
  let currentPrice = 102.0; // +2.0% -> bullrun
  const prevClose = 100.0;
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    stockAutoStart: false,
    stockFetcher: async () => ({
      chart: {
        result: [
          {
            meta: {
              symbol: 'BESI.AS',
              currency: 'EUR',
              exchangeName: 'AMS',
              regularMarketPrice: currentPrice,
              chartPreviousClose: prevClose,
              regularMarketDayHigh: Math.max(currentPrice, prevClose),
              regularMarketDayLow: Math.min(currentPrice, prevClose),
              regularMarketVolume: 120000,
              regularMarketTime: 1797007000
            },
            indicators: { quote: [{ close: [prevClose, currentPrice] }] }
          }
        ]
      }
    })
  });

  const port = await app.listen();
  let cli;
  try {
    await app.stockTracker.refresh(true);
    const bullRes = await fetch(`http://127.0.0.1:${port}/api/besi-stock`);
    assert.equal(bullRes.status, 200);
    const bullQuote = await bullRes.json();
    assert.equal(bullQuote.changePercent, 2);
    assert.equal(bullQuote.liveEvent.id, 'bullrun');
    assert.equal(bullQuote.liveEvent.goldBonusMultiplier, 1.5);

    cli = await createWsHelper(`ws://127.0.0.1:${port}/ws`);
    const wsBull = await cli.waitFor((m) => m.type === 'stock_quote');
    assert.equal(wsBull.quote.liveEvent.id, 'bullrun');

    // Switch feed to Crash (-2.5%)
    currentPrice = 97.5;
    await app.stockTracker.refresh(true);
    const wsCrash = await cli.waitFor(
      (m) => m.type === 'stock_quote' && m.quote.liveEvent && m.quote.liveEvent.id === 'crash'
    );
    assert.equal(wsCrash.quote.liveEvent.scoreMultiplier, 1.5);

    const crashRes = await fetch(`http://127.0.0.1:${port}/api/besi-stock`);
    const crashQuote = await crashRes.json();
    assert.equal(crashQuote.liveEvent.id, 'crash');

    // Switch feed to Sideways (+0.5%)
    currentPrice = 100.5;
    await app.stockTracker.refresh(true);
    const sideRes = await fetch(`http://127.0.0.1:${port}/api/besi-stock`);
    const sideQuote = await sideRes.json();
    assert.equal(sideQuote.liveEvent.id, 'sideways');
  } finally {
    if (cli) await cli.close();
    await app.close();
  }
});

test('Ghost-Replay Validierung (<= 32 KB), SQLite Legacy-Migration & #1-Solo-Persistenz', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const { validateGhostReplay, MAX_GHOST_BYTES } = require('../server/security');

  // Validation unit checks
  const validMulti = validateGhostReplay({
    v: 1,
    levels: {
      '1': [[0, 72, 360], [150, 120, 355]],
      '2': [[0, 72, 360], [200, 140, 340]]
    }
  });
  assert.equal(validMulti.ok, true);
  assert.equal(validMulti.pointCount, 4);
  assert.ok(validMulti.byteSize <= MAX_GHOST_BYTES);

  const validSingle = validateGhostReplay({
    level: 2,
    points: [
      { t: 0, x: 72, y: 360 },
      { t: 150, x: 110, y: 350 }
    ]
  });
  assert.equal(validSingle.ok, true);
  assert.deepEqual(validSingle.replay.levels['2'], [[0, 72, 360], [150, 110, 350]]);

  // > 32 KB payload (~34.5 KB so HTTP body stays under the 40 KB parser cap and triggers 32 KB ghost validation -> 413)
  const oversizedPoints = Array.from({ length: 620 }, (_, i) => ({
    t: i * 150,
    x: 72 + (i % 500),
    y: 360,
    pad: 'padding_0123456789'
  }));
  const oversizedRes = validateGhostReplay({ level: 1, points: oversizedPoints });
  assert.equal(oversizedRes.ok, false);
  assert.equal(oversizedRes.code, 'TOO_LARGE');

  assert.equal(validateGhostReplay({ v: 1, levels: { '1': [[200, 72, 360], [100, 90, 360]] } }).code, 'NON_MONOTONIC');
  assert.equal(validateGhostReplay({ v: 1, levels: { '1': [[0, 99999, 360], [100, 100, 360]] } }).code, 'OUT_OF_RANGE');
  assert.equal(validateGhostReplay({ v: 1, levels: { '1': [[0, Number.NaN, 360], [100, 80, 360]] } }).code, 'INVALID_POINT');
  assert.equal(validateGhostReplay({ v: 1, levels: { '1': [[0, 72, 360]] } }).code, 'TOO_FEW_POINTS');
  assert.equal(validateGhostReplay({ v: 1, levels: { '9': [[0, 72, 360], [150, 90, 360]] } }).code, 'INVALID_LEVEL');

  // Legacy v1/v2 SQLite schema migration test (pre-existing highscores must survive)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'besi-v3-mig-'));
  const dbPath = path.join(tmpDir, 'besirunner.sqlite');

  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE leaderboard_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      score INTEGER NOT NULL,
      stock_price REAL NOT NULL,
      meta TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  legacyDb
    .prepare('INSERT INTO leaderboard_entries (category, name, score, stock_price, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('solo', 'AltMeister', 5000, 140.5, 'Kampagne ✓', 1700000000000);
  legacyDb
    .prepare('INSERT INTO leaderboard_entries (category, name, score, stock_price, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('multiplayer', 'AltMP', 3000, 132.0, '#1 (Last Standing · 2 Sp.)', 1700000000001);
  legacyDb.close();

  const app1 = createAppServer({
    dbPath,
    host: '127.0.0.1',
    port: 0,
    stockAutoStart: false,
    submitCapacity: 20
  });
  const port1 = await app1.listen();

  try {
    const lbBeforeRes = await fetch(`http://127.0.0.1:${port1}/api/leaderboard`);
    assert.equal(lbBeforeRes.status, 200);
    const lbBefore = await lbBeforeRes.json();
    assert.equal(lbBefore.solo.length, 1);
    assert.equal(lbBefore.solo[0].name, 'AltMeister');
    assert.equal(lbBefore.solo[0].score, 5000);
    assert.equal(lbBefore.solo[0].hasGhost, false);
    assert.equal(lbBefore.solo[0].skin, 'classic');
    assert.equal(lbBefore.multiplayer.length, 1);
    assert.equal(lbBefore.multiplayer[0].name, 'AltMP');
    assert.equal(lbBefore.multiplayer[0].score, 3000);

    const ghostEmpty = await (await fetch(`http://127.0.0.1:${port1}/api/ghost/solo`)).json();
    assert.equal(ghostEmpty.ok, true);
    assert.equal(ghostEmpty.ghost, null);

    // Lower score does NOT overwrite #1 ghost
    const lowerRes = await fetch(`http://127.0.0.1:${port1}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Challenger',
        score: 2000,
        stockPrice: 138.0,
        level: 2,
        skin: 'cleanroom_pro',
        ghost: { v: 1, levels: { '1': [[0, 72, 360], [150, 130, 340]] } }
      })
    });
    assert.equal(lowerRes.status, 201);
    const lowerBody = await lowerRes.json();
    assert.equal(lowerBody.isTopSolo, false);
    assert.equal(lowerBody.ghostSaved, false);

    const ghostStillEmpty = await (await fetch(`http://127.0.0.1:${port1}/api/ghost/solo`)).json();
    assert.equal(ghostStillEmpty.ghost, null);

    // > 32 KB ghost rejected with 413
    const tooLargeHttp = await fetch(`http://127.0.0.1:${port1}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'TooBig',
        score: 9900,
        stockPrice: 150,
        level: 1,
        ghost: { level: 1, points: oversizedPoints }
      })
    });
    assert.equal(tooLargeHttp.status, 413);

    // Invalid (non-monotonic) ghost rejected with 400
    const badGhostHttp = await fetch(`http://127.0.0.1:${port1}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'BadTime',
        score: 9900,
        stockPrice: 150,
        level: 1,
        ghost: { v: 1, levels: { '1': [[300, 72, 360], [100, 120, 350]] } }
      })
    });
    assert.equal(badGhostHttp.status, 400);

    // New #1 score saves validated Ghost-Replay & skin
    const recordRes = await fetch(`http://127.0.0.1:${port1}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'NeuRekord',
        score: 9500,
        stockPrice: 148.25,
        level: 3,
        victory: true,
        skin: 'gold_bull',
        ghost: {
          v: 1,
          levels: {
            '1': [[0, 72, 360], [150, 145, 340], [300, 220, 360]],
            '2': [[0, 72, 360], [200, 180, 320]]
          }
        }
      })
    });
    assert.equal(recordRes.status, 201);
    const recordBody = await recordRes.json();
    assert.equal(recordBody.isTopSolo, true);
    assert.equal(recordBody.ghostSaved, true);
    assert.equal(recordBody.entry.hasGhost, true);
    assert.equal(recordBody.entry.skin, 'gold_bull');
  } finally {
    await app1.close();
  }

  // Restart on migrated SQLite DB and verify persistence of old & new rows + #1 Ghost
  const app2 = createAppServer({ dbPath, host: '127.0.0.1', port: 0, stockAutoStart: false });
  const port2 = await app2.listen();
  try {
    const ghostRes = await fetch(`http://127.0.0.1:${port2}/api/ghost/solo`);
    assert.equal(ghostRes.status, 200);
    const ghostBody = await ghostRes.json();
    assert.equal(ghostBody.ok, true);
    assert.ok(ghostBody.ghost);
    assert.equal(ghostBody.ghost.name, 'NeuRekord');
    assert.equal(ghostBody.ghost.score, 9500);
    assert.equal(ghostBody.ghost.skin, 'gold_bull');
    assert.equal(ghostBody.ghost.replay.v, 1);
    assert.equal(ghostBody.ghost.replay.levels['1'].length, 3);
    assert.ok(ghostBody.ghost.byteSize <= MAX_GHOST_BYTES);

    const lbAfter = await (await fetch(`http://127.0.0.1:${port2}/api/leaderboard`)).json();
    assert.equal(lbAfter.solo.length, 3);
    assert.equal(lbAfter.solo[0].name, 'NeuRekord');
    assert.equal(lbAfter.solo[0].hasGhost, true);
    assert.equal(lbAfter.solo[0].skin, 'gold_bull');
    assert.equal(lbAfter.solo[1].name, 'AltMeister');
    assert.equal(lbAfter.solo[1].score, 5000);
    assert.equal(lbAfter.solo[1].hasGhost, false);
    assert.equal(lbAfter.solo[2].name, 'Challenger');
    assert.equal(lbAfter.solo[2].score, 2000);
    assert.equal(lbAfter.multiplayer[0].name, 'AltMP');
    assert.equal(lbAfter.multiplayer[0].score, 3000);
  } finally {
    await app2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Spieler-Skins: Meilenstein-Katalog & Multiplayer Skin-Sync über Lobby, World-State & Ergebnisse', async () => {
  const skins = require('../public/skins');
  const { sanitizeSkin } = require('../server/security');

  assert.equal(skins.SKINS.length, 8);
  assert.deepEqual(
    skins.SKINS.map((s) => s.unlockScore),
    [0, 1500, 4000, 8000, 15000, 22000, 30000, 40000]
  );
  assert.deepEqual(skins.getUnlockedSkinIds(0), ['classic']);
  assert.deepEqual(skins.getUnlockedSkinIds(4000), ['classic', 'cleanroom_pro', 'gold_bull']);
  assert.deepEqual(skins.getUnlockedSkinIds(40000), skins.VALID_SKIN_IDS);
  assert.equal(sanitizeSkin('GOLD_BULL'), 'gold_bull');
  assert.equal(sanitizeSkin('alpen_laser'), 'alpen_laser');
  assert.equal(sanitizeSkin('KARWENDEL_GOLD'), 'karwendel_gold');
  assert.equal(sanitizeSkin('wafer_neon'), 'wafer_neon');
  assert.equal(sanitizeSkin('<script>'), 'classic');
  assert.equal(sanitizeSkin('unknown', 'cyber_wafer'), 'cyber_wafer');

  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    countdownMs: 60,
    broadcastIntervalMs: 30,
    finishGraceMs: 120,
    stockAutoStart: false
  });
  const port = await app.listen();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let host;
  let guest;
  try {
    host = await createWsHelper(wsUrl);
    guest = await createWsHelper(wsUrl);

    host.send({ type: 'create_room', name: 'BulleHost', skin: 'gold_bull' });
    const hostJoined = await host.waitFor((m) => m.type === 'room_joined');
    assert.equal(hostJoined.room.players[0].skin, 'gold_bull');

    guest.send({ type: 'join_room', code: hostJoined.room.code, name: 'Gast', skin: 'hacked_skin' });
    const guestJoined = await guest.waitFor((m) => m.type === 'room_joined');
    const guestObjInit = guestJoined.room.players.find((p) => p.id === guestJoined.playerId);
    assert.equal(guestObjInit.skin, 'classic');

    guest.send({ type: 'update_profile', skin: 'bear_hunter' });
    const hostProfileUpdate = await host.waitFor(
      (m) => m.type === 'room_update' && m.room.players.some((p) => p.id === guestJoined.playerId && p.skin === 'bear_hunter')
    );
    assert.equal(hostProfileUpdate.room.players.find((p) => p.id === guestJoined.playerId).skin, 'bear_hunter');
    await guest.waitFor(
      (m) => m.type === 'room_update' && m.room.players.some((p) => p.id === guestJoined.playerId && p.skin === 'bear_hunter')
    );

    guest.send({ type: 'set_ready', ready: true });
    await host.waitFor((m) => m.type === 'room_update' && m.room.players.every((p) => p.ready));

    host.send({ type: 'start_match' });
    await Promise.all([
      host.waitFor((m) => m.type === 'match_start'),
      guest.waitFor((m) => m.type === 'match_start')
    ]);

    host.send({ type: 'state', seq: 1, x: 420, y: 310, progress: 0.45, score: 1200, skin: 'gold_bull' });
    guest.send({ type: 'state', seq: 1, x: 390, y: 310, progress: 0.42, score: 950, skin: 'bear_hunter' });

    const wsState = await guest.waitFor(
      (m) =>
        m.type === 'world_state' &&
        m.players.some((p) => p.id === hostJoined.playerId && p.skin === 'gold_bull' && p.x === 420) &&
        m.players.some((p) => p.id === guestJoined.playerId && p.skin === 'bear_hunter' && p.x === 390)
    );
    assert.equal(wsState.players.length, 2);

    host.send({ type: 'finish', score: 2500, progress: 1.0, stockPrice: 145.5, runTimeMs: 12000 });
    guest.send({ type: 'finish', score: 2100, progress: 0.99, stockPrice: 142.0, runTimeMs: 13200 });

    const results = await host.waitFor((m) => m.type === 'match_results');
    const hostRes = results.leaderboard.find((e) => e.id === hostJoined.playerId);
    const guestRes = results.leaderboard.find((e) => e.id === guestJoined.playerId);
    assert.equal(hostRes.skin, 'gold_bull');
    assert.equal(guestRes.skin, 'bear_hunter');
  } finally {
    if (host) await host.close();
    if (guest) await guest.close();
    await app.close();
  }
});

test('Daily Challenge API: deterministic seed, SQLite persistence, Top-10 ordering, and read-only CORS', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    stockAutoStart: false,
    submitCapacity: 30
  });
  const port = await app.listen();
  const base = `http://127.0.0.1:${port}`;
  const todayKey = getViennaDateKey(new Date());
  const yesterdayKey = getViennaDateKey(new Date(Date.now() - 86400000));
  const futureKey = getViennaDateKey(new Date(Date.now() + 2 * 86400000));
  try {
    // 1. Deterministic seed for same dateKey + read-only CORS allow/deny + CORP header
    const d1Res = await fetch(`${base}/api/daily-leaderboard?date=${yesterdayKey}`, {
      headers: { Origin: 'https://terfens.me' }
    });
    assert.equal(d1Res.status, 200);
    assert.equal(d1Res.headers.get('access-control-allow-origin'), 'https://terfens.me');
    assert.equal(d1Res.headers.get('cross-origin-resource-policy'), 'cross-origin');
    const d1 = await d1Res.json();
    assert.equal(d1.ok, true);
    assert.equal(d1.dateKey, yesterdayKey);
    assert.ok(Number.isInteger(d1.dailyNumber) && d1.dailyNumber >= 1);
    assert.ok(d1.mutator && typeof d1.mutator.id === 'string' && typeof d1.mutator.label === 'string' && typeof d1.mutator.desc === 'string');
    assert.ok(Number.isInteger(d1.themeIndex) && d1.themeIndex >= 0 && d1.themeIndex <= 4);

    const d2Res = await fetch(`${base}/api/daily-leaderboard?date=${yesterdayKey}`, {
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(d2Res.headers.get('access-control-allow-origin'), null);
    const d2 = await d2Res.json();
    assert.equal(d1.seed, d2.seed);
    assert.deepEqual(d1.mutator, d2.mutator);

    const dOther = await (await fetch(`${base}/api/daily-leaderboard?date=${todayKey}`)).json();
    assert.notEqual(d1.seed, dOther.seed);

    // 2. Submit daily scores and verify Top-10 ranking
    const s1 = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: yesterdayKey, name: 'Alice', score: 3200, runTimeMs: 18500, skin: 'classic' })
    });
    assert.equal(s1.status, 201);

    const s2 = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: yesterdayKey, name: 'Bob', score: 4500, runTimeMs: 17200, skin: 'gold_bull' })
    });
    assert.equal(s2.status, 201);

    const bad = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: yesterdayKey, name: 'Bad', score: -5, runTimeMs: 1000 })
    });
    assert.equal(bad.status, 400);

    const badFuture = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: futureKey, name: 'TimeTravel', score: 1000, runTimeMs: 5000 })
    });
    assert.equal(badFuture.status, 400);

    const badCalendar = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: '2026-02-31', name: 'BadDate', score: 1000, runTimeMs: 5000 })
    });
    assert.equal(badCalendar.status, 400);

    const lb = await (await fetch(`${base}/api/daily-leaderboard?date=${yesterdayKey}`)).json();
    assert.equal(lb.entries.length, 2);
    assert.equal(lb.entries[0].name, 'Bob');
    assert.equal(lb.entries[0].score, 4500);
    assert.equal(lb.entries[1].name, 'Alice');

    // 3. Regular leaderboard also grants read-only CORS + CORP only to terfens.me
    const mainLb = await fetch(`${base}/api/leaderboard`, { headers: { Origin: 'https://terfens.me' } });
    assert.equal(mainLb.headers.get('access-control-allow-origin'), 'https://terfens.me');
    assert.equal(mainLb.headers.get('cross-origin-resource-policy'), 'cross-origin');
    const mainLbBad = await fetch(`${base}/api/leaderboard`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(mainLbBad.headers.get('access-control-allow-origin'), null);

    // 4. Tie-breaker orders faster runTimeMs first and rejects invalid runTimeMs / score bounds
    const tieSlow = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: todayKey, name: 'SlowTie', score: 3000, runTimeMs: 22000, skin: 'classic' })
    });
    assert.equal(tieSlow.status, 201);
    const tieFast = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: todayKey, name: 'FastTie', score: 3000, runTimeMs: 14500, skin: 'classic' })
    });
    assert.equal(tieFast.status, 201);
    const badTime = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: todayKey, name: 'BadTime', score: 1000, runTimeMs: -10 })
    });
    assert.equal(badTime.status, 400);
    const tooHighDaily = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: todayKey, name: 'Cheater', score: 999999, runTimeMs: 5000 })
    });
    assert.equal(tooHighDaily.status, 400);
    const tieLb = await (await fetch(`${base}/api/daily-leaderboard?date=${todayKey}`)).json();
    assert.equal(tieLb.entries[0].name, 'FastTie');
    assert.equal(tieLb.entries[1].name, 'SlowTie');

    // 5. Solo score bounds and JSON null/array crash resistance
    const nullDaily = await fetch(`${base}/api/daily-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null'
    });
    assert.equal(nullDaily.status, 400);
    const nullSolo = await fetch(`${base}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null'
    });
    assert.equal(nullSolo.status, 400);
    const zeroSolo = await fetch(`${base}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Zero', score: 0 })
    });
    assert.equal(zeroSolo.status, 400);
    const hugeSolo = await fetch(`${base}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Huge', score: 300000 })
    });
    assert.equal(hugeSolo.status, 400);

    // 6. Null-byte and malformed percent-encoding return 400 without crashing
    const rawStatus = (rawPath) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(await rawStatus('/%00'), 400);
    assert.equal(await rawStatus('/%E0%A4%A'), 400);
  } finally {
    await app.close();
  }
});

test('Host self-rejoin is idempotent and eliminated player state updates are ignored', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    host: '127.0.0.1',
    port: 0,
    stockAutoStart: false,
    countdownMs: 50
  });
  const port = await app.listen();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  let host;
  let guest;
  try {
    host = await createWsHelper(wsUrl);
    host.send({ type: 'create_room', name: 'Host', mode: 'last_standing' });
    const created = await host.waitFor((m) => m.type === 'room_joined');
    const code = created.room.code;

    // Self-rejoin should keep host inside the room and emit room_joined cleanly
    host.send({ type: 'join_room', code, name: 'Host' });
    const rejoined = await host.waitFor((m) => m.type === 'room_joined');
    assert.equal(rejoined.room.code, code);
    assert.equal(rejoined.room.players.length, 1);

    guest = await createWsHelper(wsUrl);
    guest.send({ type: 'join_room', code, name: 'Guest' });
    await guest.waitFor((m) => m.type === 'room_joined');
    await host.waitFor((m) => m.type === 'room_update' && m.room.players.length === 2);

    guest.send({ type: 'set_ready', ready: true });
    await host.waitFor((m) => m.type === 'room_update' && m.room.players.some((p) => p.name === 'Guest' && p.ready));

    host.send({ type: 'start_match' });
    await host.waitFor((m) => m.type === 'match_start');

    guest.send({ type: 'eliminated', score: 120, progress: 0.4, stockPrice: 110 });
    await host.waitFor((m) => m.type === 'player_event' && m.event === 'eliminated');

    // Attempt to overwrite score/progress after elimination via state message
    guest.send({ type: 'state', x: 500, y: 100, score: 99999, progress: 0.99, stockPrice: 999 });
    host.send({ type: 'finish', score: 500, progress: 1, stockPrice: 130, runTimeMs: 4000 });
    const results = await host.waitFor((m) => m.type === 'match_results');
    const guestEntry = results.leaderboard.find((p) => p.name === 'Guest');
    assert.equal(guestEntry.score, 120);
    assert.equal(guestEntry.progress, 0.4);
  } finally {
    if (host) await host.close();
    if (guest) await guest.close();
    await app.close();
  }
});

test('Daily streak helper tracks first run, same-day best, consecutive days, and gap reset', () => {
  const first = computeNextDailyStreak({}, { dateKey: '2026-12-25', score: 1800 });
  assert.deepEqual(first, { streak: 1, lastDateKey: '2026-12-25', bestScore: 1800, todayScore: 1800 });

  const sameDayLower = computeNextDailyStreak(first, { dateKey: '2026-12-25', score: 900 });
  assert.deepEqual(sameDayLower, { streak: 1, lastDateKey: '2026-12-25', bestScore: 1800, todayScore: 1800 });

  const sameDayHigher = computeNextDailyStreak(sameDayLower, { dateKey: '2026-12-25', score: 2400 });
  assert.deepEqual(sameDayHigher, { streak: 1, lastDateKey: '2026-12-25', bestScore: 2400, todayScore: 2400 });

  const nextDay = computeNextDailyStreak(sameDayHigher, { dateKey: '2026-12-26', score: 2100 });
  assert.deepEqual(nextDay, { streak: 2, lastDateKey: '2026-12-26', bestScore: 2400, todayScore: 2100 });

  const afterGap = computeNextDailyStreak(nextDay, { dateKey: '2026-12-29', score: 3100 });
  assert.deepEqual(afterGap, { streak: 1, lastDateKey: '2026-12-29', bestScore: 3100, todayScore: 3100 });
});

test('Admin endpoints enforce BESI_ADMIN_TOKEN, delete leaderboard entries, force-close rooms, and allow Karwendel-Nacht theme 4', async () => {
  const { VALID_THEMES } = require('../server/security');
  assert.ok(VALID_THEMES.includes(4), 'Expected theme 4 (Karwendel-Nacht) in VALID_THEMES');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'besi-admin-'));
  const adminToken = 'besi-test-admin-secret-99';
  const app = createAppServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'besi.sqlite'),
    adminToken
  });
  const port = await app.listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  let host;
  try {
    // Submit a solo score
    const postRes = await fetch(`${baseUrl}/api/leaderboard/solo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'FakeRunner', score: 4200, stockPrice: 75, level: 2 })
    });
    assert.equal(postRes.status, 201);
    const lbBefore = await (await fetch(`${baseUrl}/api/leaderboard`)).json();
    const fakeEntry = lbBefore.solo.find((e) => e.name === 'FakeRunner');
    assert.ok(fakeEntry && fakeEntry.id > 0);

    // Without token -> 401
    const noAuth = await fetch(`${baseUrl}/api/admin/leaderboard/${fakeEntry.id}`, {
      method: 'DELETE',
      headers: { Origin: 'https://terfens.me' }
    });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.headers.get('access-control-allow-origin'), 'https://terfens.me');

    // OPTIONS preflight -> 204
    const pre = await fetch(`${baseUrl}/api/admin/leaderboard/${fakeEntry.id}`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://terfens.me' }
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://terfens.me');

    // With token -> 200 and entry removed
    const delRes = await fetch(`${baseUrl}/api/admin/leaderboard/${fakeEntry.id}`, {
      method: 'DELETE',
      headers: { 'X-Besi-Admin-Token': adminToken, Origin: 'https://terfens.me' }
    });
    assert.equal(delRes.status, 200);
    const lbAfter = await (await fetch(`${baseUrl}/api/leaderboard`)).json();
    assert.ok(!lbAfter.solo.some((e) => e.id === fakeEntry.id));

    // Create a public room with theme 4 and force-close it via admin endpoint
    host = await createWsHelper(`ws://127.0.0.1:${port}/ws`);
    host.send({ type: 'create_room', name: 'HostA', mode: 'last_standing', theme: 4, isPublic: true });
    const joined = await host.waitFor((m) => m.type === 'room_joined');
    assert.equal(joined.room.theme, 4);

    const closeRes = await fetch(`${baseUrl}/api/admin/rooms/${joined.room.code}/close`, {
      method: 'POST',
      headers: { 'X-Besi-Admin-Token': adminToken }
    });
    assert.equal(closeRes.status, 200);
    const pubAfter = await (await fetch(`${baseUrl}/api/public-rooms`)).json();
    assert.equal(pubAfter.rooms.length, 0);
  } finally {
    if (host) await host.close();
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});




