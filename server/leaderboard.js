'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { sanitizeNickname } = require('./security');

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

  const insertStmt = db.prepare(`
    INSERT INTO leaderboard_entries (category, name, score, stock_price, meta, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const topByCategoryStmt = db.prepare(`
    SELECT id, category, name, score, stock_price, meta, created_at
    FROM leaderboard_entries
    WHERE category = ?
    ORDER BY score DESC, stock_price DESC, created_at ASC, id ASC
    LIMIT ?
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
      createdAt: Number(row.created_at)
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
    const score = clampInt(payload.score, 1, 9999999, 1);
    const stockPrice = clampFinite2(payload.stockPrice, 0, 99999, 50);
    const name = sanitizeNickname(payload.name, 'BESI-Ing');
    const metaRaw = typeof payload.meta === 'string' ? payload.meta.replace(/[<>&"'`]/g, '').trim() : '';
    const meta = metaRaw.slice(0, 40) || (category === 'multiplayer' ? 'Multiplayer' : 'Solo');
    const createdAt = Date.now();

    const info = insertStmt.run(category, name, score, stockPrice, meta, createdAt);
    return {
      ok: true,
      entry: {
        id: Number(info.lastInsertRowid),
        category,
        name,
        score,
        stockPrice,
        meta,
        createdAt
      },
      ...getLeaderboards(10)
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
    ping,
    close
  };
}

module.exports = {
  createLeaderboardStore,
  VALID_CATEGORIES
};
