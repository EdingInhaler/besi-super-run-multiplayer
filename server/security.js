'use strict';

const crypto = require('crypto');
const { VALID_SKIN_IDS, sanitizeSkin } = require('../public/skins');

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const AVATAR_COLORS = [
  '#0ea5e9',
  '#ef4444',
  '#22c55e',
  '#f59e0b',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#f97316'
];
const VALID_MODES = ['last_standing', 'points_race'];
const VALID_THEMES = [0, 1, 2, 3, 4];
const VALID_SKINS = VALID_SKIN_IDS;
const MAX_GHOST_BYTES = 32 * 1024;
const MIN_GHOST_POINTS = 2;
const MAX_GHOST_POINTS = 1500;
const VALID_GHOST_LEVEL_KEYS = ['1', '2', '3', '4'];

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

function normalizeRoomCode(input) {
  if (typeof input !== 'string') return null;
  const cleaned = input.toUpperCase().replace(/[\s\-_]+/g, '');
  if (cleaned.length !== 6) return null;
  for (let i = 0; i < cleaned.length; i++) {
    if (!CODE_ALPHABET.includes(cleaned[i])) return null;
  }
  return cleaned;
}

function formatRoomCode(code) {
  const normalized = normalizeRoomCode(code);
  if (!normalized) return '';
  return `${normalized.slice(0, 3)}-${normalized.slice(3, 6)}`;
}

function sanitizeNickname(input, fallback = 'BESI-Ing') {
  if (typeof input !== 'string') return fallback;
  const cleaned = input
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[<>&"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned).slice(0, 16).join('').trim();
  return chars.length > 0 ? chars : fallback;
}

function sanitizeColor(input, fallbackIndex = 0) {
  const safeFallback = AVATAR_COLORS[Math.abs(fallbackIndex | 0) % AVATAR_COLORS.length];
  if (typeof input !== 'string') return safeFallback;
  const lower = input.trim().toLowerCase();
  return AVATAR_COLORS.includes(lower) ? lower : safeFallback;
}

function clampFinite(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

function clampInt(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const rounded = Math.round(val);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function validateStatePayload(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (typeof msg.x !== 'number' || !Number.isFinite(msg.x)) return null;
  if (typeof msg.y !== 'number' || !Number.isFinite(msg.y)) return null;

  return {
    x: clampFinite(msg.x, 0, 10000, 0),
    y: clampFinite(msg.y, -400, 1200, 0),
    vx: clampFinite(msg.vx, -1200, 1200, 0),
    vy: clampFinite(msg.vy, -1500, 1500, 0),
    facing: msg.facing === -1 ? -1 : 1,
    suit: Boolean(msg.suit),
    boost: Boolean(msg.boost),
    crouching: Boolean(msg.crouching),
    onGround: Boolean(msg.onGround),
    alive: msg.alive !== false,
    finished: Boolean(msg.finished),
    lives: clampInt(msg.lives, 0, 99, 3),
    score: clampInt(msg.score, 0, 9999999, 0),
    items: clampInt(msg.items, 0, 9999, 0),
    stockPrice: Math.round(clampFinite(msg.stockPrice, 0, 99999, 50) * 100) / 100,
    progress: Math.round(clampFinite(msg.progress, 0, 1, 0) * 10000) / 10000,
    seq: clampInt(msg.seq, 0, 1000000000, 0),
    runTimeMs: msg.runTimeMs !== undefined ? clampInt(msg.runTimeMs, 0, 3600000, 0) : null,
    skin: typeof msg.skin === 'string' ? sanitizeSkin(msg.skin, null) : null
  };
}

function validateGhostReplay(rawGhost, fallbackLevel = 1) {
  if (!rawGhost || typeof rawGhost !== 'object' || Array.isArray(rawGhost)) {
    return { ok: false, code: 'INVALID_FORMAT', error: 'Ghost-Replay muss ein gültiges Objekt sein.' };
  }

  let rawJson;
  try {
    rawJson = JSON.stringify(rawGhost);
  } catch (_) {
    return { ok: false, code: 'INVALID_FORMAT', error: 'Ghost-Replay konnte nicht serialisiert werden.' };
  }

  if (typeof rawJson !== 'string' || Buffer.byteLength(rawJson, 'utf8') > MAX_GHOST_BYTES) {
    return { ok: false, code: 'TOO_LARGE', error: 'Ghost-Replay überschreitet das 32-KB-Limit.' };
  }

  if (rawGhost.v !== undefined && rawGhost.v !== 1) {
    return { ok: false, code: 'INVALID_FORMAT', error: 'Nicht unterstützte Ghost-Replay-Version.' };
  }

  let sourceLevels = null;
  if (rawGhost.levels !== undefined) {
    if (!rawGhost.levels || typeof rawGhost.levels !== 'object' || Array.isArray(rawGhost.levels)) {
      return { ok: false, code: 'INVALID_FORMAT', error: 'Ghost-Replay levels muss ein Objekt sein.' };
    }
    sourceLevels = rawGhost.levels;
  } else if (Array.isArray(rawGhost.points)) {
    let lvlNum = fallbackLevel;
    if (rawGhost.level !== undefined) {
      if (typeof rawGhost.level !== 'number' || !Number.isInteger(rawGhost.level) || rawGhost.level < 1 || rawGhost.level > 4) {
        return { ok: false, code: 'INVALID_FORMAT', error: 'Ungültiges Ghost-Level (1–4 erforderlich).' };
      }
      lvlNum = rawGhost.level;
    } else {
      lvlNum = clampInt(fallbackLevel, 1, 4, 1);
    }
    sourceLevels = { [String(lvlNum)]: rawGhost.points };
  } else {
    return { ok: false, code: 'INVALID_FORMAT', error: 'Ghost-Replay benötigt levels oder points.' };
  }

  const keys = Object.keys(sourceLevels);
  if (keys.length === 0) {
    return { ok: false, code: 'TOO_FEW_POINTS', error: 'Ghost-Replay enthält keine Level-Daten.' };
  }

  const normalizedLevels = {};
  let totalPoints = 0;

  for (const key of keys) {
    if (!VALID_GHOST_LEVEL_KEYS.includes(key)) {
      return { ok: false, code: 'INVALID_LEVEL', error: `Ungültiger Ghost-Level-Schlüssel: ${key}` };
    }
    const pts = sourceLevels[key];
    if (!Array.isArray(pts)) {
      return { ok: false, code: 'INVALID_FORMAT', error: `Ghost-Punkte für Level ${key} müssen ein Array sein.` };
    }
    if (pts.length === 1) {
      return { ok: false, code: 'TOO_FEW_POINTS', error: 'Ghost-Level benötigt mindestens 2 Punkte.' };
    }
    if (pts.length === 0) {
      continue;
    }

    const cleanPts = [];
    let prevT = -1;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      let t;
      let x;
      let y;
      if (Array.isArray(pt) && pt.length === 3) {
        t = pt[0];
        x = pt[1];
        y = pt[2];
      } else if (pt && typeof pt === 'object' && !Array.isArray(pt)) {
        t = pt.t;
        x = pt.x;
        y = pt.y;
      } else {
        return { ok: false, code: 'INVALID_POINT', error: 'Ungültiges Ghost-Punktformat.' };
      }

      if (
        typeof t !== 'number' || !Number.isFinite(t) ||
        typeof x !== 'number' || !Number.isFinite(x) ||
        typeof y !== 'number' || !Number.isFinite(y)
      ) {
        return { ok: false, code: 'INVALID_POINT', error: 'Ghost-Koordinaten müssen endliche Zahlen sein.' };
      }

      if (t < 0 || t > 3600000 || x < 0 || x > 6000 || y < -200 || y > 700) {
        return { ok: false, code: 'OUT_OF_RANGE', error: 'Ghost-Koordinaten außerhalb des gültigen Bereichs.' };
      }

      const nt = Math.round(t);
      const nx = Math.round(x);
      const ny = Math.round(y);

      if (nt < prevT) {
        return { ok: false, code: 'NON_MONOTONIC', error: 'Ghost-Zeitstempel müssen aufsteigend sein.' };
      }
      prevT = nt;
      cleanPts.push([nt, nx, ny]);
      totalPoints += 1;

      if (totalPoints > MAX_GHOST_POINTS) {
        return { ok: false, code: 'TOO_MANY_POINTS', error: `Ghost-Replay überschreitet ${MAX_GHOST_POINTS} Punkte.` };
      }
    }

    normalizedLevels[key] = cleanPts;
  }

  if (totalPoints < MIN_GHOST_POINTS) {
    return { ok: false, code: 'TOO_FEW_POINTS', error: 'Ghost-Replay benötigt mindestens 2 gültige Punkte.' };
  }

  const replay = { v: 1, levels: normalizedLevels };
  const json = JSON.stringify(replay);
  const byteSize = Buffer.byteLength(json, 'utf8');
  if (byteSize > MAX_GHOST_BYTES) {
    return { ok: false, code: 'TOO_LARGE', error: 'Ghost-Replay überschreitet das 32-KB-Limit.' };
  }

  return {
    ok: true,
    replay,
    json,
    byteSize,
    pointCount: totalPoints
  };
}

class TokenBucket {
  constructor(capacity, refillPerSec) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }

  consume(cost = 1) {
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - this.lastRefill) / 1000);
    this.lastRefill = now;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }
}

function createIpCounter(maxPerIp = 20) {
  const counts = new Map();
  return {
    getCount(ip) {
      return counts.get(ip) || 0;
    },
    canAdd(ip) {
      return (counts.get(ip) || 0) < maxPerIp;
    },
    add(ip) {
      const current = counts.get(ip) || 0;
      if (current >= maxPerIp) return false;
      counts.set(ip, current + 1);
      return true;
    },
    remove(ip) {
      const current = counts.get(ip) || 0;
      if (current <= 1) {
        counts.delete(ip);
      } else {
        counts.set(ip, current - 1);
      }
    }
  };
}

function isTrustedProxyIp(remote) {
  if (!remote || typeof remote !== 'string') return false;
  const ip = remote.startsWith('::ffff:') ? remote.slice(7) : remote;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (String(process.env.TRUST_PROXY || '').toLowerCase() === 'loopback') {
    return false;
  }
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function getClientIp(req) {
  const remote = (req.socket && req.socket.remoteAddress) || 'unknown';
  if (isTrustedProxyIp(remote)) {
    const cfIp = req.headers['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) {
      return cfIp.trim();
    }
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return remote;
}

function applySecurityHeaders(res, req) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  const proto = req && req.headers && req.headers['x-forwarded-proto'];
  const isHttps = Boolean(
    (req && req.socket && req.socket.encrypted) ||
    (typeof proto === 'string' && proto.split(',')[0].trim() === 'https')
  );
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function buildAllowedOriginSet(extraCsv = process.env.ALLOWED_ORIGINS || '') {
  const defaults = [
    'https://besirunner.terfens.me',
    'https://www.besirunner.terfens.me'
  ];
  const set = new Set(defaults);
  for (const raw of String(extraCsv).split(',')) {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (trimmed) set.add(trimmed);
  }
  return set;
}

function isAllowedWsOrigin(origin, allowedSet, { allowLocalhost = process.env.NODE_ENV !== 'production' } = {}) {
  if (!origin || typeof origin !== 'string') return true;
  const clean = origin.trim().replace(/\/+$/, '');
  if (allowedSet && allowedSet.has(clean)) return true;
  if (allowLocalhost && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(clean)) return true;
  return false;
}

module.exports = {
  CODE_ALPHABET,
  AVATAR_COLORS,
  VALID_MODES,
  VALID_THEMES,
  VALID_SKINS,
  MAX_GHOST_BYTES,
  MIN_GHOST_POINTS,
  MAX_GHOST_POINTS,
  generateRoomCode,
  normalizeRoomCode,
  formatRoomCode,
  sanitizeNickname,
  sanitizeColor,
  sanitizeSkin,
  validateStatePayload,
  validateGhostReplay,
  TokenBucket,
  createIpCounter,
  getClientIp,
  applySecurityHeaders,
  buildAllowedOriginSet,
  isAllowedWsOrigin
};
