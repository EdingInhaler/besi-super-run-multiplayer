(() => {
  'use strict';

  const LIVE_SYNC_STORAGE_KEY = 'besi_live_sync_v1';
  const subscribers = new Set();

  let liveSyncEnabled = (() => {
    try {
      const val = localStorage.getItem(LIVE_SYNC_STORAGE_KEY);
      if (val === 'false' || val === '0') return false;
    } catch (_) {}
    return true;
  })();

  let currentQuote = null;
  let pollTimer = null;

  const elDot = document.getElementById('liveDot');
  const elLabel = document.getElementById('liveMarketLabel');
  const elPrice = document.getElementById('liveMarketPrice');
  const elChange = document.getElementById('liveMarketChange');
  const elRange = document.getElementById('liveMarketRange');
  const elRegime = document.getElementById('liveMarketRegime');
  const elTime = document.getElementById('liveMarketTime');
  const elSyncBtn = document.getElementById('btnLiveSyncToggle');
  const elRefreshBtn = document.getElementById('btnLiveRefresh');
  const sparkCanvas = document.getElementById('liveMarketSpark');
  const sparkCtx = sparkCanvas ? sparkCanvas.getContext('2d') : null;

  function fmtEuro(val) {
    return Number(val || 0).toFixed(2).replace('.', ',') + ' €';
  }

  function fmtSignedEuro(val) {
    const num = Number(val || 0);
    const sign = num > 0 ? '+' : num < 0 ? '-' : '';
    return `${sign}${Math.abs(num).toFixed(2).replace('.', ',')} €`;
  }

  function fmtPct(val) {
    const num = Number(val || 0);
    const sign = num > 0 ? '+' : num < 0 ? '-' : '';
    return `${sign}${Math.abs(num).toFixed(2).replace('.', ',')}%`;
  }

  function fmtClock(ms) {
    if (!ms) return '--:--';
    try {
      return new Date(ms).toLocaleTimeString('de-AT', {
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (_) {
      return '--:--';
    }
  }

  function drawIntradaySpark(series, isUp) {
    if (!sparkCtx || !sparkCanvas) return;
    const w = sparkCanvas.width;
    const h = sparkCanvas.height;
    sparkCtx.clearRect(0, 0, w, h);

    if (!Array.isArray(series) || series.length < 2) return;
    let min = Math.min(...series);
    let max = Math.max(...series);
    if (max - min < 0.2) {
      min -= 0.25;
      max += 0.25;
    }

    const stroke = isUp ? '#4ade80' : '#f87171';
    sparkCtx.beginPath();
    for (let i = 0; i < series.length; i++) {
      const px = (i / (series.length - 1)) * (w - 4) + 2;
      const py = h - 3 - ((series[i] - min) / (max - min)) * (h - 6);
      if (i === 0) sparkCtx.moveTo(px, py);
      else sparkCtx.lineTo(px, py);
    }
    sparkCtx.strokeStyle = stroke;
    sparkCtx.lineWidth = 1.8;
    sparkCtx.stroke();

    sparkCtx.lineTo(w - 2, h);
    sparkCtx.lineTo(2, h);
    sparkCtx.closePath();
    sparkCtx.fillStyle = isUp ? 'rgba(74, 222, 128, 0.16)' : 'rgba(248, 113, 113, 0.16)';
    sparkCtx.fill();
  }

  function computeClientMarketEvent(changePercent) {
    const pct = typeof changePercent === 'number' && Number.isFinite(changePercent) ? changePercent : 0;
    if (pct >= 1.5) {
      return {
        id: 'bullrun',
        name: 'Bullrun-Modus',
        badge: 'BULLRUN-MODUS',
        summary: '+50% Gold-Bonus · +15% Kurs-Boost · +6% Tempo',
        threshold: '+1.5%',
        goldBonusMultiplier: 1.5,
        scoreMultiplier: 1.0,
        riskMultiplier: 0.9,
        gainMultiplier: 1.15,
        dipMultiplier: 0.9,
        speedMultiplier: 1.06,
        enemySpeedMultiplier: 1.0,
        hazardSpeedMultiplier: 1.0
      };
    }
    if (pct <= -1.5) {
      return {
        id: 'crash',
        name: 'Crash-Challenge',
        badge: 'CRASH-CHALLENGE',
        summary: 'Höheres Risiko (+25% Dip & schneller) · 1,5× Punkte',
        threshold: '-1.5%',
        goldBonusMultiplier: 1.0,
        scoreMultiplier: 1.5,
        riskMultiplier: 1.25,
        gainMultiplier: 0.92,
        dipMultiplier: 1.25,
        speedMultiplier: 1.0,
        enemySpeedMultiplier: 1.16,
        hazardSpeedMultiplier: 1.18
      };
    }
    return {
      id: 'sideways',
      name: 'Seitwärtsmarkt',
      badge: 'SEITWÄRTSMARKT',
      summary: 'Normaler Marktmodus (1,0×)',
      threshold: '±1.5%',
      goldBonusMultiplier: 1.0,
      scoreMultiplier: 1.0,
      riskMultiplier: 1.0,
      gainMultiplier: 1.0,
      dipMultiplier: 1.0,
      speedMultiplier: 1.0,
      enemySpeedMultiplier: 1.0,
      hazardSpeedMultiplier: 1.0
    };
  }

  function getMarketEvent() {
    if (!liveSyncEnabled || !currentQuote) {
      return computeClientMarketEvent(0);
    }
    return currentQuote.liveEvent || computeClientMarketEvent(currentQuote.changePercent);
  }

  function renderLiveBar() {
    if (elSyncBtn) {
      elSyncBtn.textContent = liveSyncEnabled ? 'Live-Sync: AN' : 'Live-Sync: AUS';
      elSyncBtn.classList.toggle('active', liveSyncEnabled);
    }

    const q = currentQuote;
    if (!q) return;

    if (elDot) {
      elDot.className = 'live-dot ' + (q.source === 'fallback' ? 'offline' : q.stale ? 'closed' : q.marketOpen ? 'live' : 'closed');
    }

    if (elLabel) {
      if (q.source === 'fallback') {
        elLabel.textContent = 'BASIS · BESI.AS (OFFLINE)';
      } else if (q.stale) {
        elLabel.textContent = 'VERZÖGERT · BESI.AS';
      } else if (q.marketOpen) {
        elLabel.textContent = 'LIVE · BESI.AS (AMS)';
      } else {
        elLabel.textContent = 'SCHLUSSKURS · BESI.AS';
      }
    }

    if (elPrice) {
      elPrice.textContent = fmtEuro(q.price);
    }

    const pct = Number(q.changePercent || 0);
    if (elChange) {
      const arrow = pct > 0.01 ? '▲ ' : pct < -0.01 ? '▼ ' : '';
      elChange.textContent = `${arrow}${fmtSignedEuro(q.change)} (${fmtPct(pct)})`;
      elChange.className = 'live-change ' + (pct > 0.01 ? 'up' : pct < -0.01 ? 'down' : 'flat');
    }

    if (elRange) {
      elRange.textContent = `T: ${fmtEuro(q.dayLow)}–${fmtEuro(q.dayHigh)}`;
    }

    if (elRegime) {
      const ev = getMarketEvent();
      if (!liveSyncEnabled) {
        elRegime.textContent = '📊 SEITWÄRTSMARKT · Live-Sync AUS';
        elRegime.className = 'live-regime-pill sideways';
        elRegime.title = 'Live-Sync deaktiviert – normaler Seitwärtsmarkt';
      } else if (ev.id === 'bullrun') {
        elRegime.textContent = '🐂 BULLRUN-MODUS · 1,5× Gold-Bonus';
        elRegime.className = 'live-regime-pill bullrun';
        elRegime.title = ev.summary || '';
      } else if (ev.id === 'crash') {
        elRegime.textContent = '📉 CRASH-CHALLENGE · 1,5× Punkte · Risiko↑';
        elRegime.className = 'live-regime-pill crash';
        elRegime.title = ev.summary || '';
      } else {
        elRegime.textContent = '📊 SEITWÄRTSMARKT · Normal (1,0×)';
        elRegime.className = 'live-regime-pill sideways';
        elRegime.title = ev.summary || '';
      }
    }

    if (elTime) {
      elTime.textContent = fmtClock(q.marketTime || q.fetchedAt);
    }

    drawIntradaySpark(q.intraday, pct >= 0);
  }

  function notifySubscribers() {
    subscribers.forEach((cb) => {
      try {
        cb(currentQuote, liveSyncEnabled);
      } catch (_) {}
    });
  }

  function applyQuote(quote) {
    if (!quote || typeof quote !== 'object' || typeof quote.price !== 'number') return;
    currentQuote = quote.liveEvent
      ? quote
      : { ...quote, liveEvent: computeClientMarketEvent(quote.changePercent) };
    renderLiveBar();
    notifySubscribers();
  }

  async function refreshNow(manual = false) {
    if (elRefreshBtn && manual) {
      elRefreshBtn.disabled = true;
    }
    try {
      const url = manual ? `/api/besi-stock?refresh=1&_t=${Date.now()}` : `/api/besi-stock?_t=${Date.now()}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        applyQuote(data);
      }
    } catch (_) {
      // keep existing quote cleanly
    } finally {
      if (elRefreshBtn && manual) {
        setTimeout(() => {
          elRefreshBtn.disabled = false;
        }, 600);
      }
    }
  }

  function setLiveSyncEnabled(enabled) {
    liveSyncEnabled = Boolean(enabled);
    try {
      localStorage.setItem(LIVE_SYNC_STORAGE_KEY, liveSyncEnabled ? 'true' : 'false');
    } catch (_) {}
    renderLiveBar();
    notifySubscribers();
  }

  if (elSyncBtn) {
    elSyncBtn.addEventListener('click', () => {
      setLiveSyncEnabled(!liveSyncEnabled);
    });
  }

  if (elRefreshBtn) {
    elRefreshBtn.addEventListener('click', () => {
      refreshNow(true);
    });
  }

  window.BesiStockTracker = {
    getQuote() {
      return currentQuote;
    },
    getMarketEvent,
    isLiveSyncEnabled() {
      return liveSyncEnabled;
    },
    setLiveSyncEnabled,
    applyQuote,
    subscribe(cb) {
      if (typeof cb === 'function') {
        subscribers.add(cb);
        if (currentQuote) {
          try {
            cb(currentQuote, liveSyncEnabled);
          } catch (_) {}
        }
      }
      return () => subscribers.delete(cb);
    },
    refreshNow
  };

  renderLiveBar();
  refreshNow(false);
  pollTimer = setInterval(() => refreshNow(false), 60000);
  if (typeof pollTimer === 'object' && pollTimer && typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }
})();
