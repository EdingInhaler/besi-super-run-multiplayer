'use strict';

const crypto = require('crypto');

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
const VALID_THEMES = [0, 1, 2, 3];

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
    runTimeMs: msg.runTimeMs !== undefined ? clampInt(msg.runTimeMs, 0, 3600000, 0) : null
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
      return xff.split(',')[0].trim();
    }
  }
  return remote;
}

function applySecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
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

function isAllowedWsOrigin(origin, allowedSet) {
  if (!origin || typeof origin !== 'string') return true;
  const clean = origin.trim().replace(/\/+$/, '');
  if (allowedSet && allowedSet.has(clean)) return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(clean)) return true;
  return false;
}

module.exports = {
  CODE_ALPHABET,
  AVATAR_COLORS,
  VALID_MODES,
  VALID_THEMES,
  generateRoomCode,
  normalizeRoomCode,
  formatRoomCode,
  sanitizeNickname,
  sanitizeColor,
  validateStatePayload,
  TokenBucket,
  createIpCounter,
  getClientIp,
  applySecurityHeaders,
  buildAllowedOriginSet,
  isAllowedWsOrigin
};
