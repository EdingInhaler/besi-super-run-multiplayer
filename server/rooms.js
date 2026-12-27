'use strict';

const crypto = require('crypto');
const {
  AVATAR_COLORS,
  VALID_MODES,
  VALID_THEMES,
  generateRoomCode,
  normalizeRoomCode,
  formatRoomCode,
  sanitizeNickname,
  sanitizeColor,
  sanitizeSkin,
  validateStatePayload
} = require('./security');

class RoomManager {
  constructor(options = {}) {
    this.maxPlayers = options.maxPlayers || 8;
    this.minPlayers = options.minPlayers || 2;
    this.maxRooms = options.maxRooms !== undefined ? Number(options.maxRooms) : Number(process.env.MAX_ROOMS || 100);
    this.countdownMs = options.countdownMs !== undefined ? options.countdownMs : 3000;
    this.broadcastIntervalMs = options.broadcastIntervalMs !== undefined ? options.broadcastIntervalMs : 50;
    this.finishGraceMs = options.finishGraceMs !== undefined ? options.finishGraceMs : 5000;
    this.maxMatchMs = options.maxMatchMs !== undefined ? options.maxMatchMs : 300000;
    this.roomTtlMs = options.roomTtlMs !== undefined ? options.roomTtlMs : 30 * 60 * 1000;

    this.rooms = new Map();
    this.clientToRoom = new Map();
    this.nextPlayerSeq = 1;
    this.onSend = typeof options.onSend === 'function' ? options.onSend : () => {};
    this.getStockQuote = typeof options.getStockQuote === 'function' ? options.getStockQuote : null;
    this.onMatchFinished = typeof options.onMatchFinished === 'function' ? options.onMatchFinished : null;

    this.cleanupTimer = setInterval(() => {
      this.cleanup();
    }, options.cleanupIntervalMs || 60000);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  _send(player, payload) {
    if (!player || !player.socket) return;
    this.onSend(player.socket, payload);
  }

  _broadcast(room, payload, excludePlayerId = null) {
    for (const player of room.players.values()) {
      if (excludePlayerId && player.id === excludePlayerId) continue;
      this._send(player, payload);
    }
  }

  _allocateCode() {
    for (let attempt = 0; attempt < 32; attempt++) {
      const code = generateRoomCode();
      if (!this.rooms.has(code)) return code;
    }
    return null;
  }

  _pickDefaultColor(room) {
    const used = new Set(Array.from(room.players.values()).map((p) => p.color));
    for (const color of AVATAR_COLORS) {
      if (!used.has(color)) return color;
    }
    return AVATAR_COLORS[room.players.size % AVATAR_COLORS.length];
  }

  _createPlayer(socket, name, color, skin) {
    const id = `p${this.nextPlayerSeq++}_${crypto.randomBytes(3).toString('hex')}`;
    const initialQuote = this.getStockQuote ? this.getStockQuote() : null;
    const startPrice = initialQuote && typeof initialQuote.price === 'number' ? initialQuote.price : 50;
    return {
      id,
      socket,
      name: sanitizeNickname(name, `Runner-${id.slice(1, 3).toUpperCase()}`),
      color,
      skin: sanitizeSkin(skin, 'classic'),
      ready: false,
      joinedAt: Date.now(),
      x: 72,
      y: 360,
      vx: 0,
      vy: 0,
      facing: 1,
      suit: false,
      boost: false,
      crouching: false,
      onGround: true,
      alive: true,
      eliminated: false,
      eliminatedAt: null,
      finished: false,
      finishedAt: null,
      lives: 3,
      score: 0,
      items: 0,
      stockPrice: startPrice,
      progress: 0,
      seq: 0
    };
  }

  _clearRoomTimers(room) {
    if (room.countdownTimer) {
      clearTimeout(room.countdownTimer);
      room.countdownTimer = null;
    }
    if (room.broadcastTimer) {
      clearInterval(room.broadcastTimer);
      room.broadcastTimer = null;
    }
    if (room.finishGraceTimer) {
      clearTimeout(room.finishGraceTimer);
      room.finishGraceTimer = null;
    }
    if (room.maxMatchTimer) {
      clearTimeout(room.maxMatchTimer);
      room.maxMatchTimer = null;
    }
  }

  serializeRoom(room) {
    const players = Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      skin: p.skin,
      ready: p.ready,
      isHost: p.id === room.hostId,
      alive: p.alive,
      eliminated: p.eliminated,
      finished: p.finished,
      lives: p.lives,
      score: p.score,
      items: p.items,
      stockPrice: p.stockPrice,
      progress: p.progress
    }));

    return {
      code: room.code,
      displayCode: formatRoomCode(room.code),
      hostId: room.hostId,
      status: room.status,
      mode: room.mode,
      theme: room.theme,
      isPublic: Boolean(room.isPublic),
      seed: room.seed,
      maxPlayers: this.maxPlayers,
      minPlayers: this.minPlayers,
      players
    };
  }

  createRoom(socket, { name, color, skin, mode, theme, isPublic } = {}) {
    this.removeSocket(socket, 'switched_room');

    if (this.rooms.size >= this.maxRooms) {
      return { ok: false, error: 'Server-Raumlimit erreicht – bitte später erneut versuchen.' };
    }

    const code = this._allocateCode();
    if (!code) {
      return { ok: false, error: 'Konnte keinen freien Raumcode erzeugen.' };
    }

    const safeMode = VALID_MODES.includes(mode) ? mode : 'last_standing';
    const safeTheme = VALID_THEMES.includes(Number(theme)) ? Number(theme) : 0;

    const room = {
      code,
      hostId: null,
      status: 'lobby',
      mode: safeMode,
      theme: safeTheme,
      isPublic: Boolean(isPublic),
      seed: null,
      matchStartedAt: 0,
      lastActivity: Date.now(),
      players: new Map(),
      countdownTimer: null,
      broadcastTimer: null,
      finishGraceTimer: null,
      maxMatchTimer: null
    };

    const playerColor = sanitizeColor(color, 0);
    const host = this._createPlayer(socket, name, playerColor, skin);
    host.ready = true;

    room.hostId = host.id;
    room.players.set(host.id, host);
    this.rooms.set(code, room);
    this.clientToRoom.set(socket, { code, playerId: host.id });

    const payload = {
      type: 'room_joined',
      playerId: host.id,
      room: this.serializeRoom(room)
    };
    this._send(host, payload);
    return { ok: true, code, playerId: host.id, room };
  }

  joinRoom(socket, { code, name, color, skin } = {}) {
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      return { ok: false, error: 'Ungültiger Freundschaftscode (z. B. K7P-4M9).' };
    }

    const existing = this._getMembership(socket);
    if (existing && existing.room.code === normalized) {
      this._send(existing.player, {
        type: 'room_joined',
        playerId: existing.player.id,
        room: this.serializeRoom(existing.room)
      });
      return { ok: true, code: existing.room.code, playerId: existing.player.id, room: existing.room };
    }

    const room = this.rooms.get(normalized);
    if (!room) {
      return { ok: false, error: 'Raum nicht gefunden oder bereits beendet.' };
    }

    if (room.status !== 'lobby') {
      return { ok: false, error: 'Rennen läuft bereits – bitte warte auf die nächste Runde.' };
    }

    if (room.players.size >= this.maxPlayers) {
      return { ok: false, error: `Raum ist voll (max. ${this.maxPlayers} Spieler).` };
    }

    this.removeSocket(socket, 'switched_room');
    const activeRoom = this.rooms.get(normalized);
    if (!activeRoom || activeRoom.status !== 'lobby' || activeRoom.players.size >= this.maxPlayers) {
      return { ok: false, error: 'Raum nicht gefunden oder bereits beendet.' };
    }

    const chosenColor = color ? sanitizeColor(color, activeRoom.players.size) : this._pickDefaultColor(activeRoom);
    const player = this._createPlayer(socket, name, chosenColor, skin);
    player.ready = false;

    activeRoom.players.set(player.id, player);
    activeRoom.lastActivity = Date.now();
    this.clientToRoom.set(socket, { code: activeRoom.code, playerId: player.id });

    const serialized = this.serializeRoom(activeRoom);
    this._send(player, {
      type: 'room_joined',
      playerId: player.id,
      room: serialized
    });
    this._broadcast(
      activeRoom,
      {
        type: 'room_update',
        room: serialized,
        notice: `${player.name} ist dem Raum beigetreten.`
      },
      player.id
    );

    return { ok: true, code: activeRoom.code, playerId: player.id, room: activeRoom };
  }

  quickMatch(socket, { name, color, skin, mode, theme } = {}) {
    const current = this._getMembership(socket);
    const currentCode = current ? current.room.code : null;

    for (const room of this.rooms.values()) {
      if (room.code === currentCode) continue;
      if (room.isPublic && room.status === 'lobby' && room.players.size < this.maxPlayers) {
        return this.joinRoom(socket, { code: room.code, name, color, skin });
      }
    }

    const created = this.createRoom(socket, {
      name,
      color,
      skin,
      mode,
      theme,
      isPublic: true
    });
    if (created.ok) {
      this._send(created.room.players.get(created.playerId), {
        type: 'room_update',
        room: this.serializeRoom(created.room),
        notice: 'Öffentliche Quick-Match-Lobby erstellt – warte auf Mitspieler!'
      });
    }
    return created;
  }

  listPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.status !== 'lobby') continue;
      const host = room.players.get(room.hostId);
      list.push({
        code: room.code,
        displayCode: formatRoomCode(room.code),
        hostName: host ? host.name : 'Host',
        playersCount: room.players.size,
        maxPlayers: this.maxPlayers,
        mode: room.mode,
        theme: room.theme
      });
    }
    return list;
  }

  _getMembership(socket) {
    const info = this.clientToRoom.get(socket);
    if (!info) return null;
    const room = this.rooms.get(info.code);
    if (!room) {
      this.clientToRoom.delete(socket);
      return null;
    }
    const player = room.players.get(info.playerId);
    if (!player) {
      this.clientToRoom.delete(socket);
      return null;
    }
    return { room, player };
  }

  updateProfile(socket, { name, color, skin } = {}) {
    const mem = this._getMembership(socket);
    if (!mem) return { ok: false, error: 'Nicht in einem Raum.' };
    const { room, player } = mem;
    if (room.status !== 'lobby') {
      return { ok: false, error: 'Profil kann nur in der Lobby geändert werden.' };
    }

    if (typeof name === 'string') {
      player.name = sanitizeNickname(name, player.name);
    }
    if (typeof color === 'string') {
      player.color = sanitizeColor(color, 0);
    }
    if (typeof skin === 'string') {
      player.skin = sanitizeSkin(skin, player.skin);
    }
    room.lastActivity = Date.now();

    this._broadcast(room, {
      type: 'room_update',
      room: this.serializeRoom(room)
    });
    return { ok: true };
  }

  updateSettings(socket, { mode, theme, isPublic } = {}) {
    const mem = this._getMembership(socket);
    if (!mem) return { ok: false, error: 'Nicht in einem Raum.' };
    const { room, player } = mem;

    if (player.id !== room.hostId) {
      return { ok: false, error: 'Nur der Host darf die Einstellungen ändern.' };
    }
    if (room.status !== 'lobby') {
      return { ok: false, error: 'Einstellungen können nur in der Lobby geändert werden.' };
    }

    if (VALID_MODES.includes(mode)) {
      room.mode = mode;
    }
    if (theme !== undefined && VALID_THEMES.includes(Number(theme))) {
      room.theme = Number(theme);
    }
    if (isPublic !== undefined) {
      room.isPublic = Boolean(isPublic);
    }
    room.lastActivity = Date.now();

    this._broadcast(room, {
      type: 'room_update',
      room: this.serializeRoom(room)
    });
    return { ok: true };
  }

  setReady(socket, ready) {
    const mem = this._getMembership(socket);
    if (!mem) return { ok: false, error: 'Nicht in einem Raum.' };
    const { room, player } = mem;
    if (room.status !== 'lobby') {
      return { ok: false, error: 'Bereit-Status nur in der Lobby.' };
    }

    player.ready = Boolean(ready);
    room.lastActivity = Date.now();

    this._broadcast(room, {
      type: 'room_update',
      room: this.serializeRoom(room)
    });
    return { ok: true };
  }

  startMatch(socket) {
    const mem = this._getMembership(socket);
    if (!mem) return { ok: false, error: 'Nicht in einem Raum.' };
    const { room, player } = mem;

    if (player.id !== room.hostId) {
      return { ok: false, error: 'Nur der Host kann das Rennen starten.' };
    }
    if (room.status !== 'lobby') {
      return { ok: false, error: 'Das Rennen läuft bereits.' };
    }
    if (room.players.size < this.minPlayers) {
      return {
        ok: false,
        error: `Mindestens ${this.minPlayers} Spieler nötig, um zu starten.`
      };
    }

    for (const p of room.players.values()) {
      if (p.id !== room.hostId && !p.ready) {
        return { ok: false, error: `Noch nicht alle Spieler sind bereit (${p.name}).` };
      }
    }

    player.ready = true;
    this._clearRoomTimers(room);
    room.status = 'countdown';
    room.seed = crypto.randomInt(100000, 999999999);
    room.lastActivity = Date.now();
    const stockQuote = this.getStockQuote ? this.getStockQuote() : null;
    room.stockQuote = stockQuote;
    const startPrice = stockQuote && typeof stockQuote.price === 'number' ? stockQuote.price : 50;

    const startLives = room.mode === 'last_standing' ? 3 : 99;
    for (const p of room.players.values()) {
      p.x = 72;
      p.y = 360;
      p.vx = 0;
      p.vy = 0;
      p.facing = 1;
      p.suit = false;
      p.boost = false;
      p.crouching = false;
      p.onGround = true;
      p.alive = true;
      p.eliminated = false;
      p.eliminatedAt = null;
      p.finished = false;
      p.finishedAt = null;
      p.lives = startLives;
      p.score = 0;
      p.items = 0;
      p.stockPrice = startPrice;
      p.progress = 0;
      p.seq = 0;
    }

    const startAt = Date.now() + this.countdownMs;
    this._broadcast(room, {
      type: 'match_countdown',
      seed: room.seed,
      mode: room.mode,
      theme: room.theme,
      countdownMs: this.countdownMs,
      startAt,
      stockQuote: room.stockQuote,
      room: this.serializeRoom(room)
    });

    room.countdownTimer = setTimeout(() => {
      if (!this.rooms.has(room.code) || room.status !== 'countdown') return;
      this._beginPlaying(room);
    }, this.countdownMs);

    return { ok: true, seed: room.seed };
  }

  _beginPlaying(room) {
    room.countdownTimer = null;
    room.status = 'playing';
    room.matchStartedAt = Date.now();
    room.lastActivity = Date.now();

    this._broadcast(room, {
      type: 'match_start',
      seed: room.seed,
      mode: room.mode,
      theme: room.theme,
      startTime: room.matchStartedAt,
      stockQuote: room.stockQuote || null,
      room: this.serializeRoom(room)
    });

    this._emitWorldState(room);
    room.broadcastTimer = setInterval(() => {
      if (!this.rooms.has(room.code) || room.status !== 'playing') return;
      this._emitWorldState(room);
    }, this.broadcastIntervalMs);

    room.maxMatchTimer = setTimeout(() => {
      if (!this.rooms.has(room.code) || room.status !== 'playing') return;
      this._finishMatch(room, 'timeout');
    }, this.maxMatchMs);
  }

  _emitWorldState(room) {
    const players = Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      skin: p.skin,
      x: p.x,
      y: p.y,
      vx: p.vx,
      vy: p.vy,
      facing: p.facing,
      suit: p.suit,
      boost: p.boost,
      crouching: p.crouching,
      onGround: p.onGround,
      alive: p.alive,
      eliminated: p.eliminated,
      finished: p.finished,
      finishedAt: p.finishedAt,
      lives: p.lives,
      score: p.score,
      items: p.items,
      stockPrice: p.stockPrice,
      progress: p.progress
    }));

    this._broadcast(room, {
      type: 'world_state',
      t: Math.max(0, Date.now() - room.matchStartedAt),
      players
    });
  }

  handleState(socket, msg) {
    const mem = this._getMembership(socket);
    if (!mem) return;
    const { room, player } = mem;
    if (room.status !== 'playing') return;
    if (player.eliminated || player.finished) return;

    const valid = validateStatePayload(msg);
    if (!valid) return;
    if (player.seq > 0 && valid.seq <= player.seq && !valid.finished && valid.alive) {
      return;
    }

    player.seq = Math.max(player.seq, valid.seq);
    player.x = valid.x;
    player.y = valid.y;
    player.vx = valid.vx;
    player.vy = valid.vy;
    player.facing = valid.facing;
    player.suit = valid.suit;
    player.boost = valid.boost;
    player.crouching = valid.crouching;
    player.onGround = valid.onGround;
    player.items = valid.items;
    player.stockPrice = Math.min(5000, valid.stockPrice);
    player.score = Math.max(player.score, Math.min(250000, valid.score));
    player.progress = Math.max(player.progress, valid.progress);
    if (valid.skin) {
      player.skin = valid.skin;
    }
    room.lastActivity = Date.now();

    if (room.mode === 'last_standing') {
      player.lives = Math.min(player.lives, valid.lives);
      if (!player.eliminated && (!valid.alive || player.lives <= 0)) {
        this._markEliminated(room, player);
      }
    }

    if (!player.finished && !player.eliminated && valid.finished && player.progress >= 0.85) {
      this._markFinished(room, player, valid.runTimeMs);
    }
  }

  handleFinish(socket, msg = {}) {
    const mem = this._getMembership(socket);
    if (!mem) return;
    const { room, player } = mem;
    if (room.status !== 'playing') return;
    if (player.finished || player.eliminated) return;

    if (typeof msg.score === 'number' && Number.isFinite(msg.score)) {
      player.score = Math.max(player.score, Math.min(250000, Math.round(msg.score)));
    }
    if (typeof msg.items === 'number' && Number.isFinite(msg.items)) {
      player.items = Math.max(player.items, Math.min(9999, Math.round(msg.items)));
    }
    if (typeof msg.stockPrice === 'number' && Number.isFinite(msg.stockPrice)) {
      player.stockPrice = Math.round(Math.max(0, Math.min(5000, msg.stockPrice)) * 100) / 100;
    }

    const reportedProgress =
      typeof msg.progress === 'number' && Number.isFinite(msg.progress) ? msg.progress : player.progress;
    if (reportedProgress < 0.85) return;

    this._markFinished(room, player, msg.runTimeMs);
  }

  handleEliminated(socket, msg = {}) {
    const mem = this._getMembership(socket);
    if (!mem) return;
    const { room, player } = mem;
    if (room.status !== 'playing') return;
    if (room.mode !== 'last_standing' || player.eliminated || player.finished) return;

    if (typeof msg.score === 'number' && Number.isFinite(msg.score)) {
      player.score = Math.max(player.score, Math.min(250000, Math.round(msg.score)));
    }
    if (typeof msg.stockPrice === 'number' && Number.isFinite(msg.stockPrice)) {
      player.stockPrice = Math.round(Math.max(0, Math.min(5000, msg.stockPrice)) * 100) / 100;
    }
    if (typeof msg.progress === 'number' && Number.isFinite(msg.progress)) {
      player.progress = Math.max(player.progress, Math.max(0, Math.min(1, msg.progress)));
    }

    this._markEliminated(room, player);
  }

  _markEliminated(room, player) {
    player.alive = false;
    player.eliminated = true;
    player.lives = 0;
    player.eliminatedAt = Date.now() - room.matchStartedAt;

    this._broadcast(room, {
      type: 'player_event',
      event: 'eliminated',
      playerId: player.id,
      name: player.name
    });

    this._checkMatchEnd(room);
  }

  _markFinished(room, player, runTimeMs) {
    const finishedCountBefore = Array.from(room.players.values()).filter((p) => p.finished).length;
    const placementBonuses = [1500, 1000, 600, 300];
    const bonus = placementBonuses[finishedCountBefore] || 150;

    player.finished = true;
    player.alive = true;
    player.progress = 1;
    player.score += bonus;
    player.finishedAt =
      typeof runTimeMs === 'number' && Number.isFinite(runTimeMs) && runTimeMs > 0
        ? Math.min(3600000, Math.round(runTimeMs))
        : Math.max(1, Date.now() - room.matchStartedAt);

    this._broadcast(room, {
      type: 'player_event',
      event: 'finished',
      playerId: player.id,
      name: player.name,
      place: finishedCountBefore + 1,
      bonus
    });

    this._checkMatchEnd(room);
  }

  _checkMatchEnd(room) {
    if (room.status !== 'playing') return;
    const players = Array.from(room.players.values());

    if (room.mode === 'last_standing') {
      const alivePlayers = players.filter((p) => p.alive && !p.eliminated);
      const finishedPlayers = players.filter((p) => p.finished);

      if (alivePlayers.length === 0) {
        this._finishMatch(room, 'all_eliminated');
        return;
      }
      if (players.length >= 2 && alivePlayers.length === 1 && players.some((p) => p.eliminated)) {
        this._finishMatch(room, 'last_runner_standing');
        return;
      }
      if (alivePlayers.length > 0 && alivePlayers.every((p) => p.finished)) {
        this._finishMatch(room, 'all_finished');
        return;
      }
      if (finishedPlayers.length > 0 && !room.finishGraceTimer) {
        this._startFinishGrace(room);
      }
      return;
    }

    // points_race
    const finishedCount = players.filter((p) => p.finished).length;
    if (players.length > 0 && finishedCount === players.length) {
      this._finishMatch(room, 'all_finished');
      return;
    }
    if (finishedCount > 0 && !room.finishGraceTimer) {
      this._startFinishGrace(room);
    }
  }

  _startFinishGrace(room) {
    this._broadcast(room, {
      type: 'finish_grace',
      graceMs: this.finishGraceMs
    });
    room.finishGraceTimer = setTimeout(() => {
      if (!this.rooms.has(room.code) || room.status !== 'playing') return;
      this._finishMatch(room, 'finish_grace_expired');
    }, this.finishGraceMs);
  }

  _buildLeaderboard(room) {
    const players = Array.from(room.players.values());

    players.sort((a, b) => {
      if (room.mode === 'last_standing') {
        const aAlive = a.alive && !a.eliminated ? 1 : 0;
        const bAlive = b.alive && !b.eliminated ? 1 : 0;
        if (aAlive !== bAlive) return bAlive - aAlive;

        if (a.finished !== b.finished) return a.finished ? -1 : 1;
        if (a.finished && b.finished && a.finishedAt !== b.finishedAt) {
          return a.finishedAt - b.finishedAt;
        }

        if (a.eliminated && b.eliminated && a.eliminatedAt !== b.eliminatedAt) {
          return b.eliminatedAt - a.eliminatedAt;
        }
        if (Math.abs(b.progress - a.progress) > 0.001) return b.progress - a.progress;
        return b.score - a.score;
      }

      // points_race
      if (b.score !== a.score) return b.score - a.score;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished && b.finished && a.finishedAt !== b.finishedAt) {
        return a.finishedAt - b.finishedAt;
      }
      return b.progress - a.progress;
    });

    return players.map((p, index) => ({
      rank: index + 1,
      id: p.id,
      name: p.name,
      color: p.color,
      skin: p.skin,
      alive: p.alive,
      eliminated: p.eliminated,
      finished: p.finished,
      finishedAt: p.finishedAt,
      eliminatedAt: p.eliminatedAt,
      lives: p.lives,
      score: p.score,
      items: p.items,
      stockPrice: p.stockPrice,
      progress: p.progress
    }));
  }

  _finishMatch(room, reason) {
    if (room.status !== 'playing') return;
    this._clearRoomTimers(room);
    room.status = 'results';
    room.lastActivity = Date.now();

    const leaderboard = this._buildLeaderboard(room);
    if (this.onMatchFinished) {
      try {
        this.onMatchFinished(leaderboard, room);
      } catch (_) {}
    }
    this._broadcast(room, {
      type: 'match_results',
      reason,
      mode: room.mode,
      theme: room.theme,
      seed: room.seed,
      leaderboard,
      room: this.serializeRoom(room)
    });
  }

  rematch(socket) {
    const mem = this._getMembership(socket);
    if (!mem) return { ok: false, error: 'Nicht in einem Raum.' };
    const { room, player } = mem;

    if (player.id !== room.hostId) {
      return { ok: false, error: 'Nur der Host kann eine neue Runde starten.' };
    }
    if (room.status !== 'results') {
      return { ok: false, error: 'Rematch erst nach Rundenende möglich.' };
    }

    this._clearRoomTimers(room);
    room.status = 'lobby';
    room.seed = null;
    room.lastActivity = Date.now();

    const resetPrice = this.getStockQuote ? this.getStockQuote().price : 50;
    for (const p of room.players.values()) {
      p.ready = p.id === room.hostId;
      p.alive = true;
      p.eliminated = false;
      p.eliminatedAt = null;
      p.finished = false;
      p.finishedAt = null;
      p.score = 0;
      p.items = 0;
      p.stockPrice = resetPrice;
      p.progress = 0;
      p.lives = room.mode === 'last_standing' ? 3 : 99;
      p.seq = 0;
    }

    this._broadcast(room, {
      type: 'room_update',
      room: this.serializeRoom(room),
      notice: 'Neue Runde vorbereitet – alle wieder in der Lobby!'
    });
    return { ok: true };
  }

  removeSocket(socket, reason = 'disconnect') {
    const mem = this._getMembership(socket);
    if (!mem) return;

    const { room, player } = mem;
    this.clientToRoom.delete(socket);
    room.players.delete(player.id);
    room.lastActivity = Date.now();

    if (room.players.size === 0) {
      this._clearRoomTimers(room);
      this.rooms.delete(room.code);
      return;
    }

    let notice = `${player.name} hat den Raum verlassen.`;
    if (room.hostId === player.id) {
      const nextHost = room.players.values().next().value;
      if (nextHost) {
        room.hostId = nextHost.id;
        if (room.status === 'lobby') {
          nextHost.ready = true;
        }
        notice = `${player.name} hat verlassen – ${nextHost.name} ist neuer Host.`;
      }
    }

    if (room.status === 'countdown' && room.players.size < this.minPlayers) {
      this._clearRoomTimers(room);
      room.status = 'lobby';
      room.seed = null;
      this._broadcast(room, {
        type: 'room_update',
        room: this.serializeRoom(room),
        notice: `${notice} Countdown abgebrochen.`
      });
      return;
    }

    if (room.status === 'playing') {
      if (room.players.size === 1) {
        this._finishMatch(room, 'opponent_disconnected');
        return;
      }
      this._broadcast(room, {
        type: 'room_update',
        room: this.serializeRoom(room),
        notice
      });
      this._checkMatchEnd(room);
      return;
    }

    this._broadcast(room, {
      type: 'room_update',
      room: this.serializeRoom(room),
      notice: reason === 'leave' ? notice : notice
    });
  }

  cleanup() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      if (room.players.size === 0 || now - room.lastActivity > this.roomTtlMs) {
        this._clearRoomTimers(room);
        for (const p of room.players.values()) {
          this._send(p, { type: 'left_room', reason: 'room_expired' });
          this.clientToRoom.delete(p.socket);
        }
        this.rooms.delete(code);
      }
    }
  }

  forceCloseRoom(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = this.rooms.get(code);
    if (!room) return false;
    this._clearRoomTimers(room);
    for (const p of room.players.values()) {
      this._send(p, { type: 'error', message: 'Raum wurde von der Moderation geschlossen.' });
      this._send(p, { type: 'left_room', reason: 'admin_closed' });
      this.clientToRoom.delete(p.socket);
    }
    this.rooms.delete(code);
    return true;
  }

  getStats() {
    let players = 0;
    for (const room of this.rooms.values()) {
      players += room.players.size;
    }
    return {
      rooms: this.rooms.size,
      players
    };
  }

  shutdown() {
    clearInterval(this.cleanupTimer);
    for (const room of this.rooms.values()) {
      this._clearRoomTimers(room);
    }
    this.rooms.clear();
    this.clientToRoom.clear();
  }
}

module.exports = { RoomManager };
