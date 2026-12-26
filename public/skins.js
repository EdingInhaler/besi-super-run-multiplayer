(function (root) {
  'use strict';

  var DEFAULT_SKIN_ID = 'classic';

  var SKINS = [
    {
      id: 'classic',
      name: 'BESI Ingenieur',
      shortName: 'Ingenieur',
      unlockScore: 0,
      badge: '👷',
      primary: '#0ea5e9',
      secondary: '#1d4ed8',
      desc: 'Klassischer BESI-Techniker mit Werkskappe.'
    },
    {
      id: 'cleanroom_pro',
      name: 'Reinraum-Elite',
      shortName: 'ISO-1',
      unlockScore: 1500,
      badge: '🧪',
      primary: '#e0f2fe',
      secondary: '#06b6d4',
      desc: 'ISO-Klasse-1 Vollvisier-Helm & Cyan-Kern.'
    },
    {
      id: 'gold_bull',
      name: 'Börsen-Bulle',
      shortName: 'Bulle',
      unlockScore: 4000,
      badge: '🐂',
      primary: '#facc15',
      secondary: '#b45309',
      desc: 'Goldene Bullen-Hörner & Wall-Street-Anzug.'
    },
    {
      id: 'cyber_wafer',
      name: 'Cyber-Bonding',
      shortName: 'Cyber',
      unlockScore: 8000,
      badge: '⚡',
      primary: '#22d3ee',
      secondary: '#c026d3',
      desc: 'Obsidian-Exo mit Neon-Visier & Schaltkreisen.'
    },
    {
      id: 'bear_hunter',
      name: 'ATH-Legende',
      shortName: 'Legende',
      unlockScore: 15000,
      badge: '👑',
      primary: '#fde047',
      secondary: '#16a34a',
      desc: 'Goldkrone, Smaragd-Cape & Diamant-Emblem.'
    },
    {
      id: 'alpen_laser',
      name: 'Alpen-Laser',
      shortName: 'Alpen',
      unlockScore: 22000,
      badge: '🏔️',
      primary: '#10b981',
      secondary: '#064e3b',
      desc: 'Tiroler Karwendel-Anzug mit Smaragd-Laservisier.'
    },
    {
      id: 'karwendel_gold',
      name: 'Karwendel-Titan',
      shortName: 'Titan',
      unlockScore: 30000,
      badge: '⚡',
      primary: '#f59e0b',
      secondary: '#78350f',
      desc: 'Vergoldete Titan-Rüstung mit Sonnen-Kamm & Energie-Umhang.'
    },
    {
      id: 'wafer_neon',
      name: 'Wafer-Photon',
      shortName: 'Photon',
      unlockScore: 40000,
      badge: '💎',
      primary: '#38bdf8',
      secondary: '#0c4a6e',
      desc: 'Holografischer EUV-Reinraum-Anzug mit Photonen-Aura.'
    }
  ];

  var VALID_SKIN_IDS = SKINS.map(function (s) {
    return s.id;
  });

  function sanitizeSkin(input, fallback) {
    var fb = fallback === undefined ? DEFAULT_SKIN_ID : fallback;
    if (typeof input !== 'string') return fb;
    var clean = input.trim().toLowerCase();
    return VALID_SKIN_IDS.indexOf(clean) !== -1 ? clean : fb;
  }

  function getSkinById(id) {
    var clean = sanitizeSkin(id, DEFAULT_SKIN_ID);
    for (var i = 0; i < SKINS.length; i++) {
      if (SKINS[i].id === clean) return SKINS[i];
    }
    return SKINS[0];
  }

  function isSkinUnlocked(skinId, bestScore) {
    var skin = getSkinById(skinId);
    var score = Number(bestScore || 0);
    if (!Number.isFinite(score)) score = 0;
    return score >= skin.unlockScore;
  }

  function getUnlockedSkinIds(bestScore) {
    var score = Number(bestScore || 0);
    if (!Number.isFinite(score)) score = 0;
    var list = [];
    for (var i = 0; i < SKINS.length; i++) {
      if (score >= SKINS[i].unlockScore) {
        list.push(SKINS[i].id);
      }
    }
    return list;
  }

  function getNextLockedSkin(bestScore) {
    var score = Number(bestScore || 0);
    if (!Number.isFinite(score)) score = 0;
    for (var i = 0; i < SKINS.length; i++) {
      if (score < SKINS[i].unlockScore) {
        return SKINS[i];
      }
    }
    return null;
  }

  var api = {
    SKINS: SKINS,
    VALID_SKIN_IDS: VALID_SKIN_IDS,
    DEFAULT_SKIN_ID: DEFAULT_SKIN_ID,
    getSkinById: getSkinById,
    sanitizeSkin: sanitizeSkin,
    isSkinUnlocked: isSkinUnlocked,
    getUnlockedSkinIds: getUnlockedSkinIds,
    getNextLockedSkin: getNextLockedSkin
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BesiSkins = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
