'use strict';

const DEFAULT_ENDPOINTS = [
  'https://query1.finance.yahoo.com/v8/finance/chart/BESI.AS?interval=5m&range=1d',
  'https://query2.finance.yahoo.com/v8/finance/chart/BESI.AS?interval=5m&range=1d'
];

function computeMarketRegime(changePercent) {
  const pct = typeof changePercent === 'number' && Number.isFinite(changePercent) ? changePercent : 0;
  if (pct >= 1.5) {
    return {
      id: 'bull',
      label: 'BULLENMARKT',
      summary: '+15% Kurs-Boost · +6% Tempo · -10% Dip',
      gainMultiplier: 1.15,
      dipMultiplier: 0.90,
      scoreMultiplier: 1.05,
      speedMultiplier: 1.06,
      enemySpeedMultiplier: 1.00
    };
  }
  if (pct >= 0.15) {
    return {
      id: 'mild_bull',
      label: 'AUFWÄRTSTREND',
      summary: '+8% Kurs-Boost · +3% Tempo · -5% Dip',
      gainMultiplier: 1.08,
      dipMultiplier: 0.95,
      scoreMultiplier: 1.00,
      speedMultiplier: 1.03,
      enemySpeedMultiplier: 1.00
    };
  }
  if (pct > -0.15) {
    return {
      id: 'neutral',
      label: 'SEITWÄRTSMARKT',
      summary: 'Normale Marktbedingungen (1,0×)',
      gainMultiplier: 1.00,
      dipMultiplier: 1.00,
      scoreMultiplier: 1.00,
      speedMultiplier: 1.00,
      enemySpeedMultiplier: 1.00
    };
  }
  if (pct > -1.5) {
    return {
      id: 'mild_bear',
      label: 'KORREKTUR',
      summary: '+10% Dip-Risiko · +10% Buy-the-Dip-Punkte',
      gainMultiplier: 0.96,
      dipMultiplier: 1.10,
      scoreMultiplier: 1.10,
      speedMultiplier: 1.00,
      enemySpeedMultiplier: 1.03
    };
  }
  return {
    id: 'bear',
    label: 'BÄRENMARKT',
    summary: '+20% Dip-Risiko · Gegner schneller · +25% Punkte',
    gainMultiplier: 0.92,
    dipMultiplier: 1.20,
    scoreMultiplier: 1.25,
    speedMultiplier: 1.00,
    enemySpeedMultiplier: 1.08
  };
}

function computeMarketEvent(changePercent) {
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

const FALLBACK_QUOTE = {
  symbol: 'BESI.AS',
  name: 'BE Semiconductor Industries N.V.',
  exchange: 'AMS',
  currency: 'EUR',
  price: 136.20,
  previousClose: 134.70,
  change: 1.50,
  changePercent: 1.11,
  dayHigh: 136.35,
  dayLow: 129.85,
  fiftyTwoWeekHigh: 328.40,
  fiftyTwoWeekLow: 128.45,
  volume: 450962,
  marketTime: 1797007061000,
  fetchedAt: Date.now(),
  marketOpen: false,
  stale: true,
  source: 'fallback',
  intraday: [131.40, 132.10, 133.25, 134.10, 134.70, 135.40, 135.95, 136.20],
  regime: computeMarketRegime(1.11),
  liveEvent: computeMarketEvent(1.11)
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

function downsampleCloses(closes, maxPoints = 40) {
  const clean = [];
  for (let i = 0; i < closes.length; i++) {
    const val = closes[i];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      clean.push(round2(val));
    }
  }
  if (clean.length <= maxPoints) return clean;

  const sampled = [clean[0]];
  const interiorTarget = maxPoints - 2;
  const span = clean.length - 2;
  for (let i = 1; i <= interiorTarget; i++) {
    const idx = Math.round((i / (interiorTarget + 1)) * span) + 1;
    sampled.push(clean[Math.min(clean.length - 2, Math.max(1, idx))]);
  }
  sampled.push(clean[clean.length - 1]);
  return sampled;
}

function parseYahooChartResponse(json) {
  if (!json || typeof json !== 'object') {
    throw new Error('Invalid Yahoo Finance payload');
  }
  const result = json.chart && Array.isArray(json.chart.result) && json.chart.result[0];
  if (!result || !result.meta) {
    throw new Error('Missing chart.result[0].meta');
  }
  const meta = result.meta;
  if (typeof meta.regularMarketPrice !== 'number' || !Number.isFinite(meta.regularMarketPrice)) {
    throw new Error('Missing finite regularMarketPrice');
  }

  const price = round2(meta.regularMarketPrice);
  const rawPrev =
    typeof meta.chartPreviousClose === 'number' && Number.isFinite(meta.chartPreviousClose)
      ? meta.chartPreviousClose
      : typeof meta.previousClose === 'number' && Number.isFinite(meta.previousClose)
        ? meta.previousClose
        : price;
  const previousClose = round2(rawPrev);
  const change = round2(price - previousClose);
  const changePercent = previousClose > 0 ? round2(((price - previousClose) / previousClose) * 100) : 0;

  const dayHigh =
    typeof meta.regularMarketDayHigh === 'number' && Number.isFinite(meta.regularMarketDayHigh)
      ? round2(meta.regularMarketDayHigh)
      : price;
  const dayLow =
    typeof meta.regularMarketDayLow === 'number' && Number.isFinite(meta.regularMarketDayLow)
      ? round2(meta.regularMarketDayLow)
      : price;
  const fiftyTwoWeekHigh =
    typeof meta.fiftyTwoWeekHigh === 'number' && Number.isFinite(meta.fiftyTwoWeekHigh)
      ? round2(meta.fiftyTwoWeekHigh)
      : dayHigh;
  const fiftyTwoWeekLow =
    typeof meta.fiftyTwoWeekLow === 'number' && Number.isFinite(meta.fiftyTwoWeekLow)
      ? round2(meta.fiftyTwoWeekLow)
      : dayLow;
  const volume =
    typeof meta.regularMarketVolume === 'number' && Number.isFinite(meta.regularMarketVolume)
      ? Math.round(meta.regularMarketVolume)
      : 0;

  const marketTime =
    typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime)
      ? Math.round(meta.regularMarketTime * 1000)
      : Date.now();

  let marketOpen = false;
  const regPeriod = meta.currentTradingPeriod && meta.currentTradingPeriod.regular;
  if (
    regPeriod &&
    typeof regPeriod.start === 'number' &&
    typeof regPeriod.end === 'number'
  ) {
    const nowSec = Date.now() / 1000;
    marketOpen = nowSec >= regPeriod.start && nowSec <= regPeriod.end;
  }

  const rawCloses =
    result.indicators &&
    Array.isArray(result.indicators.quote) &&
    result.indicators.quote[0] &&
    Array.isArray(result.indicators.quote[0].close)
      ? result.indicators.quote[0].close
      : [price];

  let intraday = downsampleCloses(rawCloses, 40);
  if (intraday.length === 0) intraday = [price];

  return {
    symbol: typeof meta.symbol === 'string' && meta.symbol ? meta.symbol : 'BESI.AS',
    name: typeof meta.longName === 'string' && meta.longName ? meta.longName : 'BE Semiconductor Industries N.V.',
    exchange: typeof meta.exchangeName === 'string' && meta.exchangeName ? meta.exchangeName : 'AMS',
    currency: typeof meta.currency === 'string' && meta.currency ? meta.currency : 'EUR',
    price,
    previousClose,
    change,
    changePercent,
    dayHigh,
    dayLow,
    fiftyTwoWeekHigh,
    fiftyTwoWeekLow,
    volume,
    marketTime,
    fetchedAt: Date.now(),
    marketOpen,
    stale: false,
    source: 'live',
    intraday,
    regime: computeMarketRegime(changePercent),
    liveEvent: computeMarketEvent(changePercent)
  };
}

function createStockTracker(options = {}) {
  const endpoints = Array.isArray(options.endpoints) && options.endpoints.length > 0
    ? options.endpoints
    : DEFAULT_ENDPOINTS;
  const pollIntervalMs = options.pollIntervalMs !== undefined ? Number(options.pollIntervalMs) : 60000;
  const minRefreshMs = options.minRefreshMs !== undefined ? Number(options.minRefreshMs) : 10000;
  const autoStart = options.autoStart !== false;
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};

  const fetcher =
    typeof options.fetcher === 'function'
      ? options.fetcher
      : async (url) => {
          const res = await fetch(url, {
            signal: AbortSignal.timeout(5000),
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; BesiSuperRun/1.0)',
              Accept: 'application/json'
            }
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status} from ${url}`);
          }
          return res.json();
        };

  let snapshot = {
    ...FALLBACK_QUOTE,
    intraday: [...FALLBACK_QUOTE.intraday],
    regime: { ...FALLBACK_QUOTE.regime },
    liveEvent: { ...FALLBACK_QUOTE.liveEvent },
    fetchedAt: Date.now()
  };
  let lastLiveSnapshot = null;
  let lastAttemptAt = 0;
  let inFlight = null;
  let pollTimer = null;

  function cloneSnapshot(s) {
    return {
      ...s,
      intraday: Array.isArray(s.intraday) ? [...s.intraday] : [s.price],
      regime: s.regime ? { ...s.regime } : computeMarketRegime(s.changePercent),
      liveEvent: s.liveEvent ? { ...s.liveEvent } : computeMarketEvent(s.changePercent)
    };
  }

  async function refresh(force = false) {
    if (inFlight) return inFlight;

    const now = Date.now();
    if (!force && lastAttemptAt > 0 && now - lastAttemptAt < minRefreshMs) {
      return cloneSnapshot(snapshot);
    }

    lastAttemptAt = now;
    inFlight = (async () => {
      let nextQuote = null;
      for (let i = 0; i < endpoints.length; i++) {
        try {
          const raw = await fetcher(endpoints[i]);
          nextQuote = parseYahooChartResponse(raw);
          break;
        } catch (_) {
          // try failover endpoint
        }
      }

      const prevKey = snapshot
        ? `${snapshot.price}|${snapshot.changePercent}|${snapshot.marketOpen}|${snapshot.stale}|${snapshot.source}|${snapshot.liveEvent?.id || ''}`
        : '';
      if (nextQuote) {
        lastLiveSnapshot = nextQuote;
        snapshot = nextQuote;
      } else if (lastLiveSnapshot) {
        snapshot = {
          ...lastLiveSnapshot,
          fetchedAt: Date.now(),
          stale: true
        };
      } else {
        snapshot = {
          ...FALLBACK_QUOTE,
          intraday: [...FALLBACK_QUOTE.intraday],
          regime: { ...FALLBACK_QUOTE.regime },
          liveEvent: { ...FALLBACK_QUOTE.liveEvent },
          fetchedAt: Date.now(),
          stale: true,
          source: 'fallback'
        };
      }

      const out = cloneSnapshot(snapshot);
      const nextKey = `${out.price}|${out.changePercent}|${out.marketOpen}|${out.stale}|${out.source}|${out.liveEvent?.id || ''}`;
      if (nextKey !== prevKey) {
        try {
          onUpdate(out);
        } catch (_) {}
      }
      return out;
    })().finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  function start() {
    if (pollTimer) return;
    refresh(true).catch(() => {});
    if (pollIntervalMs > 0) {
      pollTimer = setInterval(() => {
        refresh(true).catch(() => {});
      }, pollIntervalMs);
      if (typeof pollTimer.unref === 'function') {
        pollTimer.unref();
      }
    }
  }

  function stop() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function getSnapshot() {
    return cloneSnapshot(snapshot);
  }

  if (autoStart) {
    start();
  }

  return {
    start,
    stop,
    refresh,
    getSnapshot
  };
}

module.exports = {
  createStockTracker,
  computeMarketRegime,
  computeMarketEvent,
  parseYahooChartResponse,
  FALLBACK_QUOTE
};
