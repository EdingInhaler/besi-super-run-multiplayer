'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { sanitizeNickname, sanitizeSkin, validateGhostReplay } = require('./security');

const VALID_CATEGORIES = ['solo', 'multiplayer'];

function clampInt(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const rounded = Math.round(val);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function clampFinite2(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const clamped = Math.max(min, Math.min(max, val));
  return Math.round(clamped * 100) / 100;
}

const DAILY_EPOCH_KEY = '2026-12-25';
const DAILY_REGIMES = ['bull', 'mild_bull', 'neutral', 'mild_bear', 'bear'];
const DAILY_MUTATORS = [
  { id: 'classic', label: 'Klassisch', desc: 'Standard-Physik & Tempo' },
  { id: 'low_gravity', label: 'Low-Gravity', desc: 'Leichtere Schwerkraft für höhere Sprünge' },
  { id: 'turbo', label: 'Turbo-Modus', desc: '+18 % Lauftempo' },
  { id: 'double_coins', label: 'Doppel-Punkte', desc: '2× Punkte auf jeden Treffer & Wafer' },
  { id: 'karwendel', label: 'Karwendel-Nacht', desc: 'Alpines Nacht-Biome mit Sternenhimmel' }
];
const MAX_REALISTIC_SCORE = 250000;
const MAX_REALISTIC_STOCK_PRICE = 5000;
const MAX_ROWS_PER_BUCKET = 100;

function isValidCalendarDateKey(raw) {
  const key = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === key;
}

function getViennaDateKey(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return formatter.format(date);
}

function getDailySeedInfo(dateKey = getViennaDateKey()) {
  const cleanKey = isValidCalendarDateKey(dateKey)
    ? String(dateKey).trim()
    : getViennaDateKey();
  const parseUtc = (k) => {
    const [y, m, d] = k.split('-').map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  const dailyNumber = Math.max(1, Math.floor((parseUtc(cleanKey) - parseUtc(DAILY_EPOCH_KEY)) / 86400000) + 1);
  const seedStr = `daily-${cleanKey}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const seed = h >>> 0;
  const regime = DAILY_REGIMES[seed % DAILY_REGIMES.length];
  const mutator = DAILY_MUTATORS[seed % DAILY_MUTATORS.length];
  const themeIndex = mutator.id === 'karwendel' ? 4 : (seed % 4);
  return { dateKey: cleanKey, dailyNumber, seed, seedLabel: seedStr, regime, mutator, themeIndex };
}

function createLeaderboardStore(dbPath) {
  const resolved = dbPath || path.join(process.env.DATA_DIR || path.resolve(__dirname, '..', 'data'), 'besirunner.sqlite');
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const db = new DatabaseSync(resolved);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS leaderboard_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      score INTEGER NOT NULL,
      stock_price REAL NOT NULL,
      meta TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_besi_lb_rank
      ON leaderboard_entries (category, score DESC, stock_price DESC, created_at ASC);
  `);

  // Safe, idempotent schema migration preserving all existing highscores
  const existingCols = new Set(
    db.prepare('PRAGMA table_info(leaderboard_entries)').all().map((row) => String(row.name))
  );
  if (!existingCols.has('has_ghost')) {
    db.exec('ALTER TABLE leaderboard_entries ADD COLUMN has_ghost INTEGER NOT NULL DEFAULT 0');
  }
  if (!existingCols.has('skin')) {
    db.exec("ALTER TABLE leaderboard_entries ADD COLUMN skin TEXT NOT NULL DEFAULT 'classic'");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS solo_ghost_replays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER,
      player_name TEXT NOT NULL,
      score INTEGER NOT NULL,
      stock_price REAL NOT NULL,
      level INTEGER NOT NULL DEFAULT 1,
      skin TEXT NOT NULL DEFAULT 'classic',
      replay_json TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_besi_ghost_rank
      ON solo_ghost_replays (score DESC, stock_price DESC, created_at ASC);
    CREATE TABLE IF NOT EXISTS daily_leaderboard (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date_key TEXT NOT NULL,
      name TEXT NOT NULL,
      score INTEGER NOT NULL,
      run_time_ms INTEGER NOT NULL,
      skin TEXT NOT NULL DEFAULT 'classic',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_besi_daily_rank
      ON daily_leaderboard (date_key, score DESC, run_time_ms ASC, created_at ASC);
  `);

  const insertStmt = db.prepare(`
    INSERT INTO leaderboard_entries (category, name, score, stock_price, meta, created_at, has_ghost, skin)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const topByCategoryStmt = db.prepare(`
    SELECT id, category, name, score, stock_price, meta, created_at, has_ghost, skin
    FROM leaderboard_entries
    WHERE category = ?
    ORDER BY score DESC, stock_price DESC, created_at ASC, id ASC
    LIMIT ?
  `);

  const topSoloIdStmt = db.prepare(`
    SELECT id
    FROM leaderboard_entries
    WHERE category = 'solo'
    ORDER BY score DESC, stock_price DESC, created_at ASC, id ASC
    LIMIT 1
  `);

  const clearOldGhostFlagsStmt = db.prepare(`
    UPDATE leaderboard_entries SET has_ghost = 0 WHERE category = 'solo' AND has_ghost = 1
  `);

  const markGhostStmt = db.prepare(`
    UPDATE leaderboard_entries SET has_ghost = 1 WHERE id = ?
  `);

  const deleteGhostsStmt = db.prepare('DELETE FROM solo_ghost_replays');

  const insertGhostStmt = db.prepare(`
    INSERT INTO solo_ghost_replays (entry_id, player_name, score, stock_price, level, skin, replay_json, byte_size, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const topGhostStmt = db.prepare(`
    SELECT id, entry_id, player_name, score, stock_price, level, skin, replay_json, byte_size, created_at
    FROM solo_ghost_replays
    ORDER BY score DESC, stock_price DESC, created_at ASC, id ASC
    LIMIT 1
  `);

  const pingStmt = db.prepare('SELECT 1 AS ok');

  function getCategoryTop(category, limit = 10) {
    const safeCat = VALID_CATEGORIES.includes(category) ? category : 'solo';
    const safeLimit = clampInt(limit, 1, 25, 10);
    return topByCategoryStmt.all(safeCat, safeLimit).map((row, idx) => ({
      rank: idx + 1,
      id: Number(row.id),
      category: row.category,
      name: row.name,
      score: Number(row.score),
      stockPrice: Number(row.stock_price),
      meta: row.meta,
      createdAt: Number(row.created_at),
      hasGhost: Boolean(row.has_ghost),
      skin: sanitizeSkin(row.skin, 'classic')
    }));
  }

  function getLeaderboards(limit = 10) {
    return {
      solo: getCategoryTop('solo', limit),
      multiplayer: getCategoryTop('multiplayer', limit)
    };
  }

  const pruneCategoryStmt = db.prepare(`
    DELETE FROM leaderboard_entries
    WHERE category = ? AND id NOT IN (
      SELECT id FROM leaderboard_entries
      WHERE category = ?
      ORDER BY score DESC, stock_price DESC, created_at ASC, id ASC
      LIMIT ?
    )
  `);

  function recordScore(payload = {}) {
    const category = VALID_CATEGORIES.includes(payload.category) ? payload.category : 'solo';
    if (
      typeof payload.score !== 'number' ||
      !Number.isFinite(payload.score) ||
      payload.score <= 0 ||
      payload.score > MAX_REALISTIC_SCORE
    ) {
      return { ok: false, statusCode: 400, error: `Ungültige Punktzahl (1–${MAX_REALISTIC_SCORE}).` };
    }

    const safeLevel = clampInt(payload.level, 1, 4, 1);
    let ghostRes = null;
    if (payload.ghost !== undefined && payload.ghost !== null) {
      ghostRes = validateGhostReplay(payload.ghost, safeLevel);
      if (!ghostRes.ok) {
        return {
          ok: false,
          error: ghostRes.error,
          statusCode: ghostRes.code === 'TOO_LARGE' ? 413 : 400
        };
      }
    }

    const score = clampInt(payload.score, 1, MAX_REALISTIC_SCORE, 1);
    const stockPrice = clampFinite2(payload.stockPrice, 0, MAX_REALISTIC_STOCK_PRICE, 50);
    const name = sanitizeNickname(payload.name, 'BESI-Ing');
    const skin = sanitizeSkin(payload.skin, 'classic');
    const metaRaw = typeof payload.meta === 'string' ? payload.meta.replace(/[<>&"'`]/g, '').trim() : '';
    const meta = metaRaw.slice(0, 40) || (category === 'multiplayer' ? 'Multiplayer' : 'Solo');
    const createdAt = Date.now();

    let newEntryId = 0;
    let isTopSolo = false;
    let ghostSaved = false;

    db.exec('BEGIN IMMEDIATE');
    try {
      const info = insertStmt.run(category, name, score, stockPrice, meta, createdAt, 0, skin);
      newEntryId = Number(info.lastInsertRowid);

      if (category === 'solo') {
        const topRow = topSoloIdStmt.get();
        isTopSolo = Boolean(topRow && Number(topRow.id) === newEntryId);
        if (isTopSolo && ghostRes && ghostRes.ok) {
          clearOldGhostFlagsStmt.run();
          deleteGhostsStmt.run();
          insertGhostStmt.run(
            newEntryId,
            name,
            score,
            stockPrice,
            safeLevel,
            skin,
            ghostRes.json,
            ghostRes.byteSize,
            createdAt
          );
          markGhostStmt.run(newEntryId);
          ghostSaved = true;
        }
      }
      pruneCategoryStmt.run(category, category, MAX_ROWS_PER_BUCKET);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch (_) {}
      throw err;
    }

    return {
      ok: true,
      isTopSolo,
      ghostSaved,
      entry: {
        id: newEntryId,
        category,
        name,
        score,
        stockPrice,
        meta,
        createdAt,
        hasGhost: ghostSaved,
        skin
      },
      ...getLeaderboards(10)
    };
  }

  function getTopSoloGhost() {
    const row = topGhostStmt.get();
    if (!row) return null;
    let replay;
    try {
      replay = JSON.parse(row.replay_json);
    } catch (_) {
      return null;
    }
    return {
      id: Number(row.id),
      entryId: row.entry_id !== null && row.entry_id !== undefined ? Number(row.entry_id) : null,
      name: row.player_name,
      score: Number(row.score),
      stockPrice: Number(row.stock_price),
      level: Number(row.level),
      skin: sanitizeSkin(row.skin, 'classic'),
      replay,
      byteSize: Number(row.byte_size),
      createdAt: Number(row.created_at)
    };
  }

  const insertDailyStmt = db.prepare(`
    INSERT INTO daily_leaderboard (date_key, name, score, run_time_ms, skin, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const topDailyStmt = db.prepare(`
    SELECT id, date_key, name, score, run_time_ms, skin, created_at
    FROM daily_leaderboard
    WHERE date_key = ?
    ORDER BY score DESC, run_time_ms ASC, created_at ASC, id ASC
    LIMIT ?
  `);

  function getDailyLeaderboard(dateKey = getViennaDateKey(), limit = 10) {
    const info = getDailySeedInfo(dateKey);
    const safeLimit = clampInt(limit, 1, 50, 10);
    return topDailyStmt.all(info.dateKey, safeLimit).map((row, idx) => ({
      rank: idx + 1,
      id: Number(row.id),
      dateKey: row.date_key,
      name: row.name,
      score: Number(row.score),
      runTimeMs: Number(row.run_time_ms),
      skin: sanitizeSkin(row.skin, 'classic'),
      createdAt: Number(row.created_at)
    }));
  }

  const pruneDailyStmt = db.prepare(`
    DELETE FROM daily_leaderboard
    WHERE date_key = ? AND id NOT IN (
      SELECT id FROM daily_leaderboard
      WHERE date_key = ?
      ORDER BY score DESC, run_time_ms ASC, created_at ASC, id ASC
      LIMIT ?
    )
  `);

  function recordDailyScore(raw = {}) {
    const todayKey = getViennaDateKey();
    const yesterdayKey = getViennaDateKey(new Date(Date.now() - 86400000));
    let requestedKey = todayKey;
    if (raw.dateKey !== undefined && raw.dateKey !== null && String(raw.dateKey).trim() !== '') {
      const candidate = String(raw.dateKey).trim();
      if (!isValidCalendarDateKey(candidate)) {
        return { ok: false, statusCode: 400, error: 'Ungültiges Tages-Datum.' };
      }
      if (candidate !== todayKey && candidate !== yesterdayKey) {
        return { ok: false, statusCode: 400, error: 'Tages-Challenge abgelaufen oder noch nicht aktiv.' };
      }
      requestedKey = candidate;
    }
    const info = getDailySeedInfo(requestedKey);
    const rawScore = Number(raw.score);
    if (!Number.isFinite(rawScore) || rawScore < 1 || rawScore > MAX_REALISTIC_SCORE) {
      return { ok: false, statusCode: 400, error: 'Ungültiger Score.' };
    }
    const rawTime = raw.runTimeMs !== undefined ? Number(raw.runTimeMs) : 0;
    if (!Number.isFinite(rawTime) || rawTime < 1000 || rawTime > 3600000) {
      return { ok: false, statusCode: 400, error: 'Ungültige Laufzeit.' };
    }
    const name = sanitizeNickname(raw.name, 'BESI-Ing');
    const score = Math.round(rawScore);
    const runTimeMs = Math.round(rawTime);
    const skin = sanitizeSkin(raw.skin, 'classic');
    const createdAt = Date.now();
    const res = insertDailyStmt.run(info.dateKey, name, score, runTimeMs, skin, createdAt);
    pruneDailyStmt.run(info.dateKey, info.dateKey, MAX_ROWS_PER_BUCKET);
    return {
      ok: true,
      ...info,
      entry: {
        id: Number(res.lastInsertRowid),
        dateKey: info.dateKey,
        name,
        score,
        runTimeMs,
        skin,
        createdAt
      },
      entries: getDailyLeaderboard(info.dateKey, 10)
    };
  }

  function ping() {
    try {
      const row = pingStmt.get();
      return Boolean(row && row.ok === 1);
    } catch (_) {
      return false;
    }
  }

  const deleteByIdStmt = db.prepare('DELETE FROM leaderboard_entries WHERE id = ?');
  function deleteEntryById(id) {
    const numId = Number.parseInt(String(id), 10);
    if (!Number.isInteger(numId) || numId <= 0) return false;
    const info = deleteByIdStmt.run(numId);
    return info.changes > 0;
  }

  function close() {
    db.close();
  }

  return {
    dbPath: resolved,
    recordScore,
    recordDailyScore,
    getCategoryTop,
    getLeaderboards,
    getDailyLeaderboard,
    getTopSoloGhost,
    deleteEntryById,
    ping,
    close
  };
}

module.exports = {
  createLeaderboardStore,
  getViennaDateKey,
  getDailySeedInfo,
  VALID_CATEGORIES
};
