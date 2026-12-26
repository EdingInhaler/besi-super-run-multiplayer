(() => {
  'use strict';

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

  const NICK_STORAGE_KEY = 'besi_mp_nickname_v1';
  const COLOR_STORAGE_KEY = 'besi_mp_color_v1';
  const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

  function loadStoredNickname() {
    try {
      const val = localStorage.getItem(NICK_STORAGE_KEY);
      if (val && val.trim()) return val.trim().slice(0, 16);
    } catch (_) {}
    return 'BESI-Ing';
  }

  function saveStoredNickname(name) {
    try {
      localStorage.setItem(NICK_STORAGE_KEY, name);
    } catch (_) {}
  }

  function loadStoredColor() {
    try {
      const val = localStorage.getItem(COLOR_STORAGE_KEY);
      if (val && AVATAR_COLORS.includes(val)) return val;
    } catch (_) {}
    return AVATAR_COLORS[0];
  }

  function saveStoredColor(color) {
    try {
      localStorage.setItem(COLOR_STORAGE_KEY, color);
    } catch (_) {}
  }

  function normalizeCodeClient(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const cleaned = raw.toUpperCase().replace(/[\s\-_]+/g, '');
    let out = '';
    for (let i = 0; i < cleaned.length && out.length < 6; i++) {
      if (CODE_ALPHABET.includes(cleaned[i])) out += cleaned[i];
    }
    return out;
  }

  function formatCodeClient(code) {
    if (!code || code.length !== 6) return code || '';
    return `${code.slice(0, 3)}-${code.slice(3, 6)}`;
  }

  function fmtEuro(val) {
    return Number(val || 0).toFixed(2).replace('.', ',') + ' €';
  }

  const mp = {
    ws: null,
    connected: false,
    connecting: false,
    pendingQueue: [],
    playerId: null,
    room: null,
    nickname: loadStoredNickname(),
    color: loadStoredColor(),
    skin: window.BesiGame ? window.BesiGame.getPlayerSkin() : 'classic',
    telemetryTimer: null,
    countdownTimer: null,
    seq: 0,
    toastTimer: null
  };

  // DOM References
  const elJoinNick = document.getElementById('mpJoinNick');
  const elJoinCode = document.getElementById('mpJoinCode');
  const elJoinError = document.getElementById('mpJoinError');
  const elJoinColors = document.getElementById('mpJoinColors');
  const elJoinSkins = document.getElementById('mpJoinSkins');
  const elStartSkinPicker = document.getElementById('startSkinPicker');
  const elStartSkinHint = document.getElementById('startSkinHint');

  const elLobbyCode = document.getElementById('lobbyCodeDisplay');
  const elLobbyShareUrl = document.getElementById('lobbyShareUrl');
  const elLobbyNick = document.getElementById('lobbyNickInput');
  const elLobbyColors = document.getElementById('lobbyColorPicker');
  const elLobbySkins = document.getElementById('lobbySkinPicker');
  const elLobbyMode = document.getElementById('lobbyModeSelect');
  const elLobbyTheme = document.getElementById('lobbyThemeSelect');
  const elLobbyPublicToggle = document.getElementById('lobbyPublicToggle');
  const elLobbyVisPill = document.getElementById('lobbyVisibilityPill');
  const elLobbyPlayers = document.getElementById('lobbyPlayersList');
  const elLobbyHint = document.getElementById('lobbyStatusHint');
  const elLobbyError = document.getElementById('lobbyErrorBanner');

  const btnLobbyReady = document.getElementById('btnLobbyReady');
  const btnLobbyStart = document.getElementById('btnLobbyStart');
  const btnMpRematch = document.getElementById('btnMpRematch');

  const elLbRows = document.getElementById('leaderboardRows');
  const elLbStatus = document.getElementById('leaderboardStatusMsg');
  const btnLbRefresh = document.getElementById('btnLeaderboardRefresh');
  const btnLbClose = document.getElementById('btnLeaderboardClose');
  const tabLbMp = document.getElementById('tabLbMp');
  const tabLbSolo = document.getElementById('tabLbSolo');

  const elSoloGoNick = document.getElementById('soloGoNick');
  const btnSoloGoSubmit = document.getElementById('btnSoloGoSubmit');
  const elSoloGoStatus = document.getElementById('soloGoStatus');
  const elSoloVicNick = document.getElementById('soloVicNick');
  const btnSoloVicSubmit = document.getElementById('btnSoloVicSubmit');
  const elSoloVicStatus = document.getElementById('soloVicStatus');

  const elCountdownBanner = document.getElementById('countdownBanner');
  const elCountdownText = document.getElementById('countdownText');
  const elSpectateBanner = document.getElementById('mpSpectateBanner');
  const elLiveBoardRows = document.getElementById('mpLiveBoardRows');
  const elResultsSubtitle = document.getElementById('mpResultsSubtitle');
  const elResultsRows = document.getElementById('mpResultsRows');
  const elResultsHint = document.getElementById('mpResultsHint');
  const elToast = document.getElementById('mpToast');

  function showToast(msg) {
    if (!elToast) return;
    elToast.textContent = msg;
    elToast.classList.add('visible');
    if (mp.toastTimer) clearTimeout(mp.toastTimer);
    mp.toastTimer = setTimeout(() => {
      elToast.classList.remove('visible');
    }, 2600);
  }

  function showErrorBanner(target, msg) {
    if (!target) return;
    target.textContent = msg || '';
    target.style.display = msg ? 'block' : 'none';
  }

  function buildColorSwatches(container, selectedColor, onPick) {
    if (!container) return;
    container.textContent = '';
    for (let i = 0; i < AVATAR_COLORS.length; i++) {
      const hex = AVATAR_COLORS[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch' + (hex === selectedColor ? ' active' : '');
      btn.style.backgroundColor = hex;
      btn.setAttribute('aria-label', 'Farbe wählen');
      btn.addEventListener('click', () => onPick(hex));
      container.appendChild(btn);
    }
  }

  function formatScoreInt(val) {
    try {
      return Number(val || 0).toLocaleString('de-AT');
    } catch (_) {
      return String(val || 0);
    }
  }

  function buildSkinPicker(container, selectedSkin, onPick) {
    if (!container || !window.BesiSkins) return;
    container.textContent = '';
    const bestScore = window.BesiGame ? window.BesiGame.getBestScore() : 0;
    const unlockedSet = new Set(window.BesiGame ? window.BesiGame.getUnlockedSkins() : ['classic']);
    const skins = window.BesiSkins.SKINS;

    for (let i = 0; i < skins.length; i++) {
      const skin = skins[i];
      const unlocked = window.BesiSkins.isSkinUnlocked(skin.id, bestScore) || unlockedSet.has(skin.id);
      const isSelected = skin.id === selectedSkin;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skin-chip' + (isSelected ? ' active' : '') + (!unlocked ? ' locked' : '');
      btn.dataset.skinId = skin.id;
      btn.setAttribute('aria-pressed', String(isSelected));
      btn.title = unlocked
        ? `${skin.name}: ${skin.desc}`
        : `${skin.name} – Freischaltung ab ${formatScoreInt(skin.unlockScore)} Punkten`;

      const head = document.createElement('span');
      head.className = 'skin-chip-head';
      const swatch = document.createElement('span');
      swatch.className = 'skin-chip-swatch';
      swatch.style.backgroundColor = skin.primary;
      head.appendChild(swatch);
      head.appendChild(document.createTextNode(skin.badge));

      const nameEl = document.createElement('span');
      nameEl.className = 'skin-chip-name';
      nameEl.textContent = skin.shortName;

      const reqEl = document.createElement('span');
      reqEl.className = 'skin-chip-req';
      reqEl.textContent = unlocked
        ? (isSelected ? 'Aktiv ✓' : 'Frei')
        : `🔒 ${formatScoreInt(skin.unlockScore)}`;

      btn.appendChild(head);
      btn.appendChild(nameEl);
      btn.appendChild(reqEl);

      btn.addEventListener('click', () => {
        if (!unlocked) {
          showToast(`${skin.name} wird ab ${formatScoreInt(skin.unlockScore)} Punkten freigeschaltet!`);
          return;
        }
        onPick(skin.id);
      });

      container.appendChild(btn);
    }
  }

  function selectPlayerSkin(skinId) {
    if (!window.BesiGame || !window.BesiSkins) return;
    if (!window.BesiGame.setPlayerSkin(skinId)) return;
    mp.skin = window.BesiGame.getPlayerSkin();
    renderAllSkinPickers();
    if (mp.room && mp.room.status === 'lobby') {
      sendWs({ type: 'update_profile', skin: mp.skin });
    }
  }

  function renderAllSkinPickers() {
    if (!window.BesiSkins) return;
    if (window.BesiGame) {
      mp.skin = window.BesiGame.getPlayerSkin();
    }
    const me = mp.room && Array.isArray(mp.room.players)
      ? mp.room.players.find((p) => p.id === mp.playerId)
      : null;
    const lobbySkin = me && me.skin ? me.skin : mp.skin;

    buildSkinPicker(elStartSkinPicker, mp.skin, selectPlayerSkin);
    buildSkinPicker(elJoinSkins, mp.skin, selectPlayerSkin);
    buildSkinPicker(elLobbySkins, lobbySkin, selectPlayerSkin);

    if (elStartSkinHint && window.BesiGame) {
      const bestScore = window.BesiGame.getBestScore();
      const nextSkin = window.BesiSkins.getNextLockedSkin(bestScore);
      if (nextSkin) {
        elStartSkinHint.textContent = `Rekord: ${formatScoreInt(bestScore)} Pkt · Nächster Skin „${nextSkin.name}“ ab ${formatScoreInt(nextSkin.unlockScore)}`;
      } else {
        elStartSkinHint.textContent = `Rekord: ${formatScoreInt(bestScore)} Pkt · Alle ${window.BesiSkins.SKINS.length} Skins freigeschaltet 🏆`;
      }
    }
  }

  function copyTextFallback(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(() => {
        legacyCopy(text);
      });
    }
    legacyCopy(text);
    return Promise.resolve();
  }

  function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (_) {}
    document.body.removeChild(ta);
  }

  function stopTelemetry() {
    if (mp.telemetryTimer) {
      clearInterval(mp.telemetryTimer);
      mp.telemetryTimer = null;
    }
    if (mp.countdownTimer) {
      clearInterval(mp.countdownTimer);
      mp.countdownTimer = null;
    }
    if (elCountdownBanner) elCountdownBanner.classList.remove('active');
    if (elSpectateBanner) elSpectateBanner.classList.remove('active');
  }

  function startTelemetry() {
    stopTelemetry();
    mp.seq = 1;
    mp.telemetryTimer = setInterval(() => {
      if (!mp.room || !window.BesiGame) return;
      if (window.BesiGame.getMode() !== 'playing') return;
      const snap = window.BesiGame.getPlayerSnapshot();
      snap.seq = mp.seq++;
      sendWs({ type: 'state', ...snap });
    }, 55); // ~18 Hz
  }

  function sendWs(payload) {
    if (mp.ws && mp.ws.readyState === WebSocket.OPEN) {
      mp.ws.send(JSON.stringify(payload));
      return true;
    }
    mp.pendingQueue.push(payload);
    ensureSocket();
    return false;
  }

  const elReconnectBar = document.getElementById('mpReconnectBar');
  const btnMpReconnect = document.getElementById('btnMpReconnect');
  const elGlobalDisconnect = document.getElementById('mpGlobalDisconnectBar');
  const btnGlobalReconnect = document.getElementById('btnMpGlobalReconnect');
  const btnGlobalExit = document.getElementById('btnMpGlobalExit');

  function setReconnectBarVisible(visible) {
    if (elReconnectBar) elReconnectBar.hidden = !visible;
    if (elGlobalDisconnect) {
      const mode = window.BesiGame ? window.BesiGame.getMode() : '';
      const inMatch = mode === 'playing' || mode === 'countdown' || mode === 'mpresults';
      elGlobalDisconnect.hidden = !(visible && inMatch && mp.room);
    }
  }

  function triggerReconnect() {
    setReconnectBarVisible(false);
    showErrorBanner(elLobbyError, '');
    showErrorBanner(elJoinError, '');
    showToast('Verbinde neu …');
    if (mp.room && mp.room.code) {
      sendWs({
        type: 'join_room',
        code: mp.room.code,
        name: mp.nickname,
        color: mp.color,
        skin: mp.skin
      });
    } else {
      ensureSocket();
    }
  }

  if (btnMpReconnect) {
    btnMpReconnect.addEventListener('click', triggerReconnect);
  }
  if (btnGlobalReconnect) {
    btnGlobalReconnect.addEventListener('click', triggerReconnect);
  }
  if (btnGlobalExit) {
    btnGlobalExit.addEventListener('click', () => {
      mp.room = null;
      mp.playerId = null;
      stopTelemetry();
      setReconnectBarVisible(false);
      if (window.BesiGame) window.BesiGame.exitMultiplayerToMenu('start');
    });
  }

  function ensureSocket() {
    if (mp.ws && (mp.ws.readyState === WebSocket.OPEN || mp.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    mp.connecting = true;

    const ws = new WebSocket(url);
    mp.ws = ws;

    ws.addEventListener('open', () => {
      mp.connected = true;
      mp.connecting = false;
      setReconnectBarVisible(false);
      while (mp.pendingQueue.length > 0) {
        const next = mp.pendingQueue.shift();
        ws.send(JSON.stringify(next));
      }
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      handleServerMessage(msg);
    });

    ws.addEventListener('close', () => {
      const hadPending = mp.pendingQueue.length > 0;
      mp.connected = false;
      mp.connecting = false;
      mp.pendingQueue = [];
      if (mp.ws === ws) mp.ws = null;
      stopTelemetry();
      if (hadPending) {
        showErrorBanner(elJoinError, 'WebSocket-Verbindung zum Server fehlgeschlagen.');
        setReconnectBarVisible(true);
        showToast('WebSocket-Verbindung fehlgeschlagen.');
        return;
      }
      if (mp.room && window.BesiGame) {
        const mode = window.BesiGame.getMode();
        if (mode === 'playing' || mode === 'countdown' || mode === 'mplobby' || mode === 'mpresults') {
          showErrorBanner(elLobbyError, 'Verbindung zum Server verloren.');
          showErrorBanner(elJoinError, 'Verbindung zum Server verloren.');
          setReconnectBarVisible(true);
          showToast('Verbindung unterbrochen – bitte neu verbinden.');
        }
      }
    });
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'room_joined':
        mp.playerId = msg.playerId;
        mp.room = msg.room;
        setReconnectBarVisible(false);
        showErrorBanner(elJoinError, '');
        showErrorBanner(elLobbyError, '');
        renderLobby();
        if (window.BesiGame) {
          window.BesiGame.setAvatarColor(mp.color);
          window.BesiGame.setMode('mplobby');
        }
        break;

      case 'room_update':
        mp.room = msg.room;
        if (msg.notice) showToast(msg.notice);
        if (msg.room && msg.room.status === 'lobby') {
          stopTelemetry();
          renderLobby();
          if (window.BesiGame && window.BesiGame.getMode() !== 'mplobby') {
            window.BesiGame.setMode('mplobby');
          }
        } else if (msg.room && msg.room.status === 'results') {
          updateResultsButtons();
        }
        break;

      case 'match_countdown':
        mp.room = msg.room;
        beginCountdownSequence(msg);
        break;

      case 'match_start':
        mp.room = msg.room;
        finishCountdownAndPlay();
        break;

      case 'stock_quote':
        if (window.BesiStockTracker && msg.quote) {
          window.BesiStockTracker.applyQuote(msg.quote);
        }
        break;

      case 'world_state':
        if (window.BesiGame) {
          window.BesiGame.setGhosts(msg.players || []);
          updateLiveLeaderboard(msg.players || []);
        }
        break;

      case 'player_event':
        if (msg.event === 'eliminated') {
          showToast(`${msg.name} wurde eliminiert!`);
        } else if (msg.event === 'finished') {
          showToast(`${msg.name} erreicht Ziel (#${msg.place})!`);
        }
        break;

      case 'finish_grace':
        showToast('Erster Runner im Ziel – Endspurt (5s)!');
        break;

      case 'match_results':
        mp.room = msg.room;
        stopTelemetry();
        renderMatchResults(msg);
        if (window.BesiGame) {
          window.BesiGame.setMode('mpresults');
        }
        break;

      case 'left_room':
        mp.room = null;
        mp.playerId = null;
        stopTelemetry();
        if (window.BesiGame) {
          window.BesiGame.exitMultiplayerToMenu('start');
        }
        break;

      case 'error':
        if (typeof msg.error === 'string' && /Raum nicht gefunden|bereits beendet/i.test(msg.error)) {
          mp.room = null;
          mp.playerId = null;
          stopTelemetry();
        }
        showErrorBanner(elJoinError, msg.error);
        showErrorBanner(elLobbyError, msg.error);
        showToast(msg.error || 'Fehler');
        break;
    }
  }

  function renderLobby() {
    if (!mp.room) return;
    const r = mp.room;
    const isHost = r.hostId === mp.playerId;
    const me = r.players.find((p) => p.id === mp.playerId);

    if (elLobbyCode) elLobbyCode.textContent = r.displayCode || formatCodeClient(r.code);
    const inviteUrl = `${window.location.origin}/?room=${r.code}`;
    if (elLobbyShareUrl) elLobbyShareUrl.textContent = inviteUrl;

    if (elLobbyNick && me && document.activeElement !== elLobbyNick) {
      elLobbyNick.value = me.name;
    }

    buildColorSwatches(elLobbyColors, me ? me.color : mp.color, (hex) => {
      mp.color = hex;
      saveStoredColor(hex);
      if (window.BesiGame) window.BesiGame.setAvatarColor(hex);
      sendWs({ type: 'update_profile', color: hex });
    });

    buildSkinPicker(elLobbySkins, me && me.skin ? me.skin : mp.skin, selectPlayerSkin);

    if (elLobbyMode) {
      elLobbyMode.value = r.mode;
      elLobbyMode.disabled = !isHost;
    }
    if (elLobbyTheme) {
      elLobbyTheme.value = String(r.theme);
      elLobbyTheme.disabled = !isHost;
    }
    if (elLobbyPublicToggle) {
      elLobbyPublicToggle.checked = Boolean(r.isPublic);
      elLobbyPublicToggle.disabled = !isHost;
    }
    if (elLobbyVisPill) {
      elLobbyVisPill.textContent = r.isPublic ? 'Öffentlich (Quick Match)' : 'Privat (Code)';
      elLobbyVisPill.className = 'lobby-vis-pill' + (r.isPublic ? ' public' : '');
    }

    if (elLobbyPlayers) {
      elLobbyPlayers.textContent = '';
      for (let i = 0; i < r.players.length; i++) {
        const p = r.players[i];
        const row = document.createElement('div');
        row.className = 'lobby-player-row';

        const left = document.createElement('div');
        left.className = 'lobby-player-left';

        const dot = document.createElement('span');
        dot.className = 'lobby-color-dot';
        dot.style.backgroundColor = p.color || '#0ea5e9';
        left.appendChild(dot);

        const nameSpan = document.createElement('span');
        nameSpan.className = 'lobby-player-name';
        nameSpan.textContent = p.name;
        left.appendChild(nameSpan);

        if (window.BesiSkins) {
          const skinObj = window.BesiSkins.getSkinById(p.skin || 'classic');
          const skinBadge = document.createElement('span');
          skinBadge.className = 'lobby-skin-badge';
          skinBadge.textContent = `${skinObj.badge} ${skinObj.shortName}`;
          left.appendChild(skinBadge);
        }

        if (p.isHost) {
          const hostBadge = document.createElement('span');
          hostBadge.className = 'lobby-badge host';
          hostBadge.textContent = 'HOST';
          left.appendChild(hostBadge);
        }
        if (p.id === mp.playerId) {
          const meBadge = document.createElement('span');
          meBadge.className = 'lobby-badge me';
          meBadge.textContent = 'DU';
          left.appendChild(meBadge);
        }

        const right = document.createElement('span');
        right.className = 'lobby-ready-pill ' + (p.ready ? 'ready' : 'waiting');
        right.textContent = p.ready ? 'Bereit ✓' : 'Wartet…';

        row.appendChild(left);
        row.appendChild(right);
        elLobbyPlayers.appendChild(row);
      }
    }

    const notReadyGuests = r.players.filter((p) => !p.isHost && !p.ready);
    if (btnLobbyReady && me) {
      btnLobbyReady.textContent = me.ready ? 'Bereit aufheben' : 'Bereit melden!';
      btnLobbyReady.className = me.ready ? 'btn btn-secondary' : 'btn btn-success';
    }

    if (btnLobbyStart) {
      btnLobbyStart.style.display = isHost ? '' : 'none';
      const canStart = r.players.length >= (r.minPlayers || 2) && notReadyGuests.length === 0;
      btnLobbyStart.disabled = !canStart;
    }

    if (elLobbyHint) {
      if (r.players.length < (r.minPlayers || 2)) {
        elLobbyHint.textContent = 'Teile den Code oder Link – mindestens 2 Spieler benötigt.';
      } else if (notReadyGuests.length > 0) {
        elLobbyHint.textContent = `Warte auf „Bereit“ von: ${notReadyGuests.map((p) => p.name).join(', ')}`;
      } else if (isHost) {
        elLobbyHint.textContent = 'Alle sind bereit! Du kannst das Rennen starten.';
      } else {
        elLobbyHint.textContent = 'Alle bereit – warte auf Start durch den Host…';
      }
    }
  }

  function beginCountdownSequence(msg) {
    stopTelemetry();
    const me = mp.room && mp.room.players.find((p) => p.id === mp.playerId);
    const myColor = me ? me.color : mp.color;
    const mySkin = me && me.skin ? me.skin : mp.skin;

    if (window.BesiGame) {
      window.BesiGame.loadSeededMatch({
        seed: msg.seed,
        themeIndex: msg.theme,
        mode: msg.mode,
        playerId: mp.playerId,
        avatarColor: myColor,
        skin: mySkin,
        stockQuote: msg.stockQuote || null
      });
    }

    const totalMs = Math.max(300, Number(msg.countdownMs) || 3000);
    const startTime = Date.now();
    let lastBeepStep = -1;

    function updateCountdownDisplay() {
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(0, totalMs - elapsed);
      const step = Math.ceil((remaining / totalMs) * 3);
      if (elCountdownBanner && elCountdownText) {
        elCountdownBanner.classList.add('active');
        if (step >= 1) {
          elCountdownText.textContent = String(step);
          if (step !== lastBeepStep) {
            lastBeepStep = step;
            if (window.BesiGame) window.BesiGame.playCountdownBeep(false);
          }
        } else {
          elCountdownText.textContent = 'GO!';
        }
      }
    }

    updateCountdownDisplay();
    mp.countdownTimer = setInterval(updateCountdownDisplay, 100);
  }

  function finishCountdownAndPlay() {
    if (mp.countdownTimer) {
      clearInterval(mp.countdownTimer);
      mp.countdownTimer = null;
    }
    if (elCountdownBanner && elCountdownText) {
      elCountdownText.textContent = 'GO!';
      elCountdownBanner.classList.add('active');
      setTimeout(() => {
        if (elCountdownBanner) elCountdownBanner.classList.remove('active');
      }, 650);
    }
    if (window.BesiGame) {
      window.BesiGame.playCountdownBeep(true);
      window.BesiGame.releaseCountdown();
    }
    startTelemetry();
  }

  function updateLiveLeaderboard(players) {
    if (!elLiveBoardRows || !mp.room) return;
    const isLastStanding = mp.room.mode === 'last_standing';
    const sorted = [...players].sort((a, b) => {
      if (isLastStanding) {
        const aA = a.alive && !a.eliminated ? 1 : 0;
        const bA = b.alive && !b.eliminated ? 1 : 0;
        if (aA !== bA) return bA - aA;
        if (a.finished !== b.finished) return a.finished ? -1 : 1;
        return (b.progress || 0) - (a.progress || 0);
      }
      if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
      return (b.progress || 0) - (a.progress || 0);
    });

    elLiveBoardRows.textContent = '';
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i];
      const row = document.createElement('div');
      row.className = 'mp-board-row' + (p.id === mp.playerId ? ' self' : '') + (p.eliminated ? ' out' : '');

      const left = document.createElement('span');
      left.className = 'mp-board-name';
      const dot = document.createElement('span');
      dot.className = 'mp-board-dot';
      dot.style.backgroundColor = p.color || '#38bdf8';
      left.appendChild(dot);
      const txt = document.createTextNode(`${i + 1}. ${p.name}`);
      left.appendChild(txt);

      const right = document.createElement('span');
      right.className = 'mp-board-stat';
      if (p.finished) {
        right.textContent = 'ZIEL ✓';
      } else if (p.eliminated) {
        right.textContent = 'OUT';
      } else if (isLastStanding) {
        right.textContent = `${Math.round((p.progress || 0) * 100)}% · ♥${p.lives}`;
      } else {
        right.textContent = `${p.score || 0} Pkt`;
      }

      row.appendChild(left);
      row.appendChild(right);
      elLiveBoardRows.appendChild(row);
    }

    const me = players.find((p) => p.id === mp.playerId);
    if (elSpectateBanner && me) {
      if (me.eliminated) {
        elSpectateBanner.textContent = 'ELIMINIERT – Du schaust dem Führenden zu…';
        elSpectateBanner.classList.add('active');
      } else if (me.finished) {
        elSpectateBanner.textContent = 'ZIEL ERREICHT! Warte auf restliche Runner…';
        elSpectateBanner.classList.add('active');
      } else {
        elSpectateBanner.classList.remove('active');
      }
    }
  }

  function updateResultsButtons() {
    if (!mp.room) return;
    const isHost = mp.room.hostId === mp.playerId;
    if (btnMpRematch) btnMpRematch.style.display = isHost ? '' : 'none';
    if (elResultsHint) {
      elResultsHint.textContent = isHost
        ? 'Als Host kannst du sofort die nächste Runde starten.'
        : 'Warte auf den Host für „Nochmal spielen“…';
    }
  }

  function renderMatchResults(msg) {
    const board = Array.isArray(msg.leaderboard) ? msg.leaderboard : [];
    const reasonMap = {
      last_runner_standing: 'Last Runner Standing – Überlebender gewinnt!',
      all_finished: 'Alle Runner haben das Werkstor erreicht!',
      finish_grace_expired: 'Endspurt-Timer abgelaufen – Endabrechnung!',
      opponent_disconnected: 'Gegner hat das Spiel verlassen – Sieg!',
      timeout: 'Zeitlimit erreicht – Endstand!',
      all_eliminated: 'Alle Runner ausgeschieden!'
    };
    if (elResultsSubtitle) {
      elResultsSubtitle.textContent = reasonMap[msg.reason] || 'Rennen abgeschlossen!';
    }

    if (elResultsRows) {
      elResultsRows.textContent = '';
      for (let i = 0; i < board.length; i++) {
        const entry = board[i];
        const tr = document.createElement('tr');
        if (entry.id === mp.playerId) tr.className = 'self-row';

        const tdRank = document.createElement('td');
        tdRank.textContent = i === 0 ? `🏆 #${entry.rank}` : `#${entry.rank}`;

        const tdName = document.createElement('td');
        const dot = document.createElement('span');
        dot.className = 'lobby-color-dot';
        dot.style.backgroundColor = entry.color || '#38bdf8';
        tdName.appendChild(dot);
        tdName.appendChild(document.createTextNode(' ' + entry.name));
        if (window.BesiSkins) {
          const skinObj = window.BesiSkins.getSkinById(entry.skin || 'classic');
          const badge = document.createElement('span');
          badge.className = 'lobby-skin-badge';
          badge.style.marginLeft = '6px';
          badge.textContent = `${skinObj.badge} ${skinObj.shortName}`;
          tdName.appendChild(badge);
        }

        const tdStatus = document.createElement('td');
        if (entry.finished) {
          const secs = ((entry.finishedAt || 0) / 1000).toFixed(1).replace('.', ',');
          tdStatus.textContent = `Ziel (${secs}s)`;
        } else if (entry.eliminated) {
          tdStatus.textContent = `Aus (${Math.round((entry.progress || 0) * 100)}%)`;
        } else {
          tdStatus.textContent = `Aktiv (${Math.round((entry.progress || 0) * 100)}%)`;
        }

        const tdScore = document.createElement('td');
        tdScore.textContent = String(entry.score || 0);

        const tdPrice = document.createElement('td');
        tdPrice.textContent = fmtEuro(entry.stockPrice || 50);

        tr.appendChild(tdRank);
        tr.appendChild(tdName);
        tr.appendChild(tdStatus);
        tr.appendChild(tdScore);
        tr.appendChild(tdPrice);
        elResultsRows.appendChild(tr);
      }
    }

    const myEntry = board.find((e) => e.id === mp.playerId);
    if (myEntry && window.BesiGame && window.BesiGame.recordExternalScore) {
      window.BesiGame.recordExternalScore(myEntry.score);
    }

    updateResultsButtons();
  }

  // Register Game Engine Multiplayer Hooks
  if (window.BesiGame) {
    window.BesiGame.onMpEvent({
      onFinish(snap) {
        sendWs({ type: 'finish', ...snap });
      },
      onEliminated(snap) {
        sendWs({ type: 'eliminated', ...snap });
      }
    });
  }

  let lbState = { solo: [], multiplayer: [], tab: 'multiplayer' };
  let soloSubmittedThisEnd = false;

  function renderLeaderboardRows() {
    if (!elLbRows) return;
    const rows = lbState.tab === 'solo' ? lbState.solo : lbState.multiplayer;
    elLbRows.textContent = '';

    if (!Array.isArray(rows) || rows.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.textContent = 'Noch keine Einträge in dieser Kategorie.';
      tr.appendChild(td);
      elLbRows.appendChild(tr);
      return;
    }

    for (let i = 0; i < rows.length; i++) {
      const item = rows[i];
      const tr = document.createElement('tr');
      if (item.name === mp.nickname) tr.className = 'self-row';

      const tdRank = document.createElement('td');
      tdRank.textContent = i === 0 ? `🏆 #${item.rank}` : `#${item.rank}`;

      const tdName = document.createElement('td');
      tdName.textContent = item.name;
      if (item.hasGhost) {
        const ghostBadge = document.createElement('span');
        ghostBadge.className = 'lobby-skin-badge';
        ghostBadge.style.marginLeft = '6px';
        ghostBadge.title = 'Mit gespeichertem #1 Ghost-Replay';
        ghostBadge.textContent = '👻 Ghost';
        tdName.appendChild(ghostBadge);
      }

      const tdMeta = document.createElement('td');
      tdMeta.textContent = item.meta || '-';

      const tdScore = document.createElement('td');
      tdScore.textContent = String(item.score || 0);

      const tdPrice = document.createElement('td');
      tdPrice.textContent = fmtEuro(item.stockPrice || 50);

      tr.appendChild(tdRank);
      tr.appendChild(tdName);
      tr.appendChild(tdMeta);
      tr.appendChild(tdScore);
      tr.appendChild(tdPrice);
      elLbRows.appendChild(tr);
    }
  }

  function setLeaderboardTab(nextTab) {
    lbState.tab = nextTab === 'solo' ? 'solo' : 'multiplayer';
    if (tabLbMp) {
      tabLbMp.classList.toggle('active', lbState.tab === 'multiplayer');
      tabLbMp.setAttribute('aria-selected', String(lbState.tab === 'multiplayer'));
    }
    if (tabLbSolo) {
      tabLbSolo.classList.toggle('active', lbState.tab === 'solo');
      tabLbSolo.setAttribute('aria-selected', String(lbState.tab === 'solo'));
    }
    renderLeaderboardRows();
  }

  async function refreshLeaderboard() {
    if (elLbStatus) elLbStatus.textContent = 'Lade Top-10-Bestenliste …';
    try {
      const res = await fetch('/api/leaderboard');
      if (!res.ok) throw new Error('Fehler beim Laden');
      const data = await res.json();
      lbState.solo = Array.isArray(data.solo) ? data.solo : [];
      lbState.multiplayer = Array.isArray(data.multiplayer) ? data.multiplayer : [];
      if (elLbStatus) elLbStatus.textContent = 'Live vom Server (SQLite-Speicher).';
      renderLeaderboardRows();
    } catch (_) {
      if (elLbStatus) elLbStatus.textContent = 'Bestenliste konnte gerade nicht geladen werden.';
    }
  }

  async function submitSoloLeaderboard(nickInput, statusEl, submitBtn) {
    if (soloSubmittedThisEnd || !window.BesiGame) return;
    const resObj = window.BesiGame.getLastSoloResult();
    if (!resObj || resObj.score <= 0) {
      if (statusEl) statusEl.textContent = 'Mindestens 1 Punkt nötig für einen Eintrag.';
      return;
    }
    const rawNick = (nickInput ? nickInput.value : mp.nickname).trim().slice(0, 16) || 'BESI-Ing';
    mp.nickname = rawNick;
    saveStoredNickname(rawNick);
    if (elSoloGoNick) elSoloGoNick.value = rawNick;
    if (elSoloVicNick) elSoloVicNick.value = rawNick;

    if (submitBtn) submitBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Speichere Score …';
    try {
      const payload = {
        name: rawNick,
        score: resObj.score,
        stockPrice: resObj.stockPrice,
        level: resObj.level,
        victory: resObj.victory,
        skin: resObj.skin || mp.skin
      };
      if (resObj.ghost) {
        payload.ghost = resObj.ghost;
      }

      const resp = await fetch('/api/leaderboard/solo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || 'Speichern fehlgeschlagen');
      }
      soloSubmittedThisEnd = true;
      if (json.ghostSaved) {
        if (statusEl) statusEl.textContent = 'Neuer #1-Rekord inkl. Ghost gespeichert 🏆👻';
        showToast('Neuer #1-Solo-Rekord + Ghost gespeichert!');
        if (window.BesiGame && window.BesiGame.reloadSoloGhost) {
          window.BesiGame.reloadSoloGhost();
        }
      } else {
        if (statusEl) statusEl.textContent = 'In Solo-Top-10 gespeichert ✓';
        showToast('Solo-Highscore gespeichert!');
      }
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      if (statusEl) statusEl.textContent = err && err.message ? err.message : 'Fehler beim Speichern.';
    }
  }

  window.addEventListener('besigame:soloend', () => {
    soloSubmittedThisEnd = false;
    if (elSoloGoNick) elSoloGoNick.value = mp.nickname;
    if (elSoloVicNick) elSoloVicNick.value = mp.nickname;
    if (btnSoloGoSubmit) btnSoloGoSubmit.disabled = false;
    if (btnSoloVicSubmit) btnSoloVicSubmit.disabled = false;
    if (elSoloGoStatus) elSoloGoStatus.textContent = '';
    if (elSoloVicStatus) elSoloVicStatus.textContent = '';
    renderAllSkinPickers();
  });

  window.addEventListener('besigame:skinsupdated', (ev) => {
    renderAllSkinPickers();
    const newlyUnlocked = ev && ev.detail && Array.isArray(ev.detail.newlyUnlocked) ? ev.detail.newlyUnlocked : [];
    if (newlyUnlocked.length > 0 && window.BesiSkins) {
      const latest = window.BesiSkins.getSkinById(newlyUnlocked[newlyUnlocked.length - 1]);
      showToast(`Neuer Skin freigeschaltet: ${latest.badge} ${latest.name}!`);
    }
  });

  // UI Wire-up
  const btnLeaderboard = document.getElementById('btnLeaderboard');
  if (btnLeaderboard) {
    btnLeaderboard.addEventListener('click', () => {
      if (window.BesiGame) window.BesiGame.setMode('leaderboard');
      refreshLeaderboard();
    });
  }
  if (tabLbMp) tabLbMp.addEventListener('click', () => setLeaderboardTab('multiplayer'));
  if (tabLbSolo) tabLbSolo.addEventListener('click', () => setLeaderboardTab('solo'));
  if (btnLbRefresh) btnLbRefresh.addEventListener('click', refreshLeaderboard);
  if (btnLbClose) {
    btnLbClose.addEventListener('click', () => {
      if (window.BesiGame) window.BesiGame.setMode('start');
    });
  }
  if (btnSoloGoSubmit) {
    btnSoloGoSubmit.addEventListener('click', () => submitSoloLeaderboard(elSoloGoNick, elSoloGoStatus, btnSoloGoSubmit));
  }
  if (btnSoloVicSubmit) {
    btnSoloVicSubmit.addEventListener('click', () => submitSoloLeaderboard(elSoloVicNick, elSoloVicStatus, btnSoloVicSubmit));
  }

  const btnOpenQuickMatch = document.getElementById('btnMpQuickMatch');
  if (btnOpenQuickMatch) {
    btnOpenQuickMatch.addEventListener('click', () => {
      showErrorBanner(elJoinError, '');
      sendWs({
        type: 'quick_match',
        name: mp.nickname,
        color: mp.color,
        skin: mp.skin,
        mode: 'last_standing',
        theme: 0
      });
    });
  }

  const btnOpenCreate = document.getElementById('btnMpCreate');
  if (btnOpenCreate) {
    btnOpenCreate.addEventListener('click', () => {
      showErrorBanner(elJoinError, '');
      sendWs({
        type: 'create_room',
        name: mp.nickname,
        color: mp.color,
        skin: mp.skin,
        mode: 'last_standing',
        theme: 0
      });
    });
  }

  const btnOpenJoin = document.getElementById('btnMpJoin');
  if (btnOpenJoin) {
    btnOpenJoin.addEventListener('click', () => {
      showErrorBanner(elJoinError, '');
      if (elJoinNick) elJoinNick.value = mp.nickname;
      renderJoinSwatches();
      renderAllSkinPickers();
      if (window.BesiGame) window.BesiGame.setMode('mpjoin');
      if (elJoinCode) elJoinCode.focus();
    });
  }

  const btnJoinSubmit = document.getElementById('btnJoinSubmit');
  if (btnJoinSubmit) {
    btnJoinSubmit.addEventListener('click', () => {
      const nick = (elJoinNick ? elJoinNick.value : mp.nickname).trim().slice(0, 16) || 'BESI-Ing';
      const code = normalizeCodeClient(elJoinCode ? elJoinCode.value : '');
      mp.nickname = nick;
      saveStoredNickname(nick);

      if (code.length !== 6) {
        showErrorBanner(elJoinError, 'Bitte gib einen 6-stelligen Code ein (z. B. K7P-4M9).');
        return;
      }
      showErrorBanner(elJoinError, '');
      sendWs({ type: 'join_room', code, name: mp.nickname, color: mp.color, skin: mp.skin });
    });
  }

  const btnJoinBack = document.getElementById('btnJoinBack');
  if (btnJoinBack) {
    btnJoinBack.addEventListener('click', () => {
      if (window.BesiGame) window.BesiGame.setMode('start');
    });
  }

  if (elJoinCode) {
    elJoinCode.addEventListener('input', () => {
      const clean = normalizeCodeClient(elJoinCode.value);
      elJoinCode.value = clean.length > 3 ? `${clean.slice(0, 3)}-${clean.slice(3)}` : clean;
    });
    elJoinCode.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && btnJoinSubmit) btnJoinSubmit.click();
    });
  }

  if (elJoinNick) {
    elJoinNick.addEventListener('change', () => {
      const v = elJoinNick.value.trim().slice(0, 16);
      if (v) {
        mp.nickname = v;
        saveStoredNickname(v);
      }
    });
  }

  if (elLobbyNick) {
    const commitLobbyNick = () => {
      const v = elLobbyNick.value.trim().slice(0, 16) || 'BESI-Ing';
      mp.nickname = v;
      saveStoredNickname(v);
      if (mp.room) {
        sendWs({ type: 'update_profile', name: v });
      }
    };
    elLobbyNick.addEventListener('change', commitLobbyNick);
    elLobbyNick.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        commitLobbyNick();
        elLobbyNick.blur();
      }
    });
  }

  if (elLobbyMode) {
    elLobbyMode.addEventListener('change', () => {
      sendWs({ type: 'update_settings', mode: elLobbyMode.value });
    });
  }

  if (elLobbyTheme) {
    elLobbyTheme.addEventListener('change', () => {
      sendWs({ type: 'update_settings', theme: Number(elLobbyTheme.value) });
    });
  }

  if (elLobbyPublicToggle) {
    elLobbyPublicToggle.addEventListener('change', () => {
      sendWs({ type: 'update_settings', isPublic: elLobbyPublicToggle.checked });
    });
  }

  if (btnLobbyReady) {
    btnLobbyReady.addEventListener('click', () => {
      if (!mp.room) return;
      const me = mp.room.players.find((p) => p.id === mp.playerId);
      sendWs({ type: 'set_ready', ready: !(me && me.ready) });
    });
  }

  if (btnLobbyStart) {
    btnLobbyStart.addEventListener('click', () => {
      showErrorBanner(elLobbyError, '');
      sendWs({ type: 'start_match' });
    });
  }

  const btnLobbyLeave = document.getElementById('btnLobbyLeave');
  if (btnLobbyLeave) {
    btnLobbyLeave.addEventListener('click', () => {
      sendWs({ type: 'leave_room' });
    });
  }

  const btnCopyCode = document.getElementById('btnCopyCode');
  if (btnCopyCode) {
    btnCopyCode.addEventListener('click', () => {
      if (!mp.room) return;
      const text = mp.room.displayCode || formatCodeClient(mp.room.code);
      copyTextFallback(text).then(() => showToast(`Code ${text} kopiert!`));
    });
  }

  const btnShareLink = document.getElementById('btnShareLink');
  if (btnShareLink) {
    btnShareLink.addEventListener('click', () => {
      if (!mp.room) return;
      const url = `${window.location.origin}/?room=${mp.room.code}`;
      if (navigator.share) {
        navigator
          .share({
            title: 'BESI Super Run – Einladung',
            text: `Spiel mit mir BESI Super Run! Raumcode: ${mp.room.displayCode}`,
            url
          })
          .catch(() => {
            copyTextFallback(url).then(() => showToast('Einladungslink kopiert!'));
          });
      } else {
        copyTextFallback(url).then(() => showToast('Einladungslink kopiert!'));
      }
    });
  }

  if (btnMpRematch) {
    btnMpRematch.addEventListener('click', () => {
      sendWs({ type: 'rematch' });
    });
  }

  const btnMpResultsLeave = document.getElementById('btnMpResultsLeave');
  if (btnMpResultsLeave) {
    btnMpResultsLeave.addEventListener('click', () => {
      sendWs({ type: 'leave_room' });
    });
  }

  // Deep-link ?room=K7P4M9 auto-open handler
  const params = new URLSearchParams(window.location.search);
  const urlRoom = normalizeCodeClient(params.get('room') || '');
  if (urlRoom.length === 6) {
    if (elJoinNick) elJoinNick.value = mp.nickname;
    if (elJoinCode) elJoinCode.value = formatCodeClient(urlRoom);
    buildColorSwatches(elJoinColors, mp.color, (hex) => {
      mp.color = hex;
      saveStoredColor(hex);
      renderJoinSwatches();
    });
    if (window.BesiGame) window.BesiGame.setMode('mpjoin');
  }

  function renderJoinSwatches() {
    buildColorSwatches(elJoinColors, mp.color, (hex) => {
      mp.color = hex;
      saveStoredColor(hex);
      renderJoinSwatches();
    });
  }
  renderJoinSwatches();
  renderAllSkinPickers();
})();
