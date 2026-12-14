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

  function recordScore(payload = {}) {
    const category = VALID_CATEGORIES.includes(payload.category) ? payload.category : 'solo';
    if (typeof payload.score !== 'number' || !Number.isFinite(payload.score) || payload.score <= 0) {
      return { ok: false, error: 'Ungültige Punktzahl (> 0 erforderlich).' };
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

    const score = clampInt(payload.score, 1, 9999999, 1);
    const stockPrice = clampFinite2(payload.stockPrice, 0, 99999, 50);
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

  function ping() {
    try {
      const row = pingStmt.get();
      return Boolean(row && row.ok === 1);
    } catch (_) {
      return false;
    }
  }

  function close() {
    db.close();
  }

  return {
    dbPath: resolved,
    recordScore,
    getCategoryTop,
    getLeaderboards,
    getTopSoloGhost,
    ping,
    close
  };
}

module.exports = {
  createLeaderboardStore,
  VALID_CATEGORIES
};
