(() => {
  'use strict';

  /* =========================================================
     CONSTANTS & FORMATTERS
  ========================================================= */
  const CANVAS_W = 960;
  const CANVAS_H = 540;
  const TILE = 36;
  const ROWS = 15; // 15 * 36 = 540
  const FIXED_DT = 1 / 60;
  const START_PRICE = 50.00;
  const MIN_PRICE = 15.00;
  const STORAGE_KEY = 'besi_super_run_records_v1';
  const SKIN_STORAGE_KEY = 'besi_player_skin_v1';
  const GHOST_TOGGLE_STORAGE_KEY = 'besi_solo_ghost_enabled_v1';
  const MAX_GHOST_JSON_BYTES = 30000;
  const MAX_GHOST_POINTS_TOTAL = 1400;
  const GHOST_SAMPLE_INTERVAL_MS = 150;

  const GRAVITY = 1550;
  const MAX_FALL = 820;
  const MOVE_ACCEL = 1600;
  const AIR_ACCEL = 1180;
  const FRICTION = 1480;
  const MAX_SPEED = 258;
  const BOOST_SPEED = 335;
  const JUMP_VEL = -605;

  const fmtEuro = (v) => v.toFixed(2).replace('.', ',') + ' €';
  const fmtSignedEuro = (v) => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2).replace('.', ',') + ' €';
  const fmtPct = (v) => (v >= 0 ? '+' : '') + v.toFixed(1).replace('.', ',') + '%';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /* =========================================================
     WEB AUDIO 8-BIT SYNTHESIZER
  ========================================================= */
  const SFX = (() => {
    let ctx = null;
    let muted = false;

    function ensureCtx() {
      if (muted) return null;
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        try {
          ctx = new AudioCtx();
        } catch (_) {
          return null;
        }
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    }

    function tone(freqStart, freqEnd, dur, type = 'square', gainVal = 0.11, delay = 0) {
      const c = ensureCtx();
      if (!c) return;
      const now = c.currentTime + delay;
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(40, freqStart), now);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + dur);
      }
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(gainVal, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(c.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    return {
      unlock() { ensureCtx(); },
      setMuted(m) { muted = m; },
      isMuted() { return muted; },
      jump() { tone(240, 560, 0.14, 'square', 0.09); },
      stomp() { tone(360, 140, 0.10, 'triangle', 0.13); tone(520, 740, 0.09, 'square', 0.08, 0.04); },
      collect() { tone(660, 660, 0.06, 'square', 0.08); tone(990, 990, 0.10, 'square', 0.08, 0.055); },
      patent() {
        [523, 659, 784, 1046].forEach((f, i) => tone(f, f, 0.09, 'square', 0.09, i * 0.055));
      },
      bump() { tone(160, 110, 0.08, 'triangle', 0.11); },
      powerup() {
        [330, 392, 494, 587, 784, 988].forEach((f, i) => tone(f, f, 0.08, 'square', 0.09, i * 0.05));
      },
      boostChime() {
        [523, 659, 784, 1046, 1318, 1568].forEach((f, i) => tone(f, f * 1.02, 0.09, 'triangle', 0.10, i * 0.045));
      },
      damage() {
        tone(320, 110, 0.22, 'sawtooth', 0.12);
        tone(220, 85, 0.22, 'square', 0.09, 0.05);
      },
      checkpoint() {
        [440, 554, 659, 880].forEach((f, i) => tone(f, f, 0.11, 'triangle', 0.11, i * 0.06));
      },
      bossHit() {
        tone(180, 90, 0.18, 'sawtooth', 0.14);
        tone(680, 960, 0.14, 'square', 0.10, 0.06);
      },
      candleTick(step) {
        const f = 420 + step * 75;
        tone(f, f * 1.05, 0.08, 'triangle', 0.09);
      },
      levelClear() {
        const notes = [523, 659, 784, 659, 784, 1046];
        notes.forEach((f, i) => tone(f, f, i === 5 ? 0.28 : 0.10, 'square', 0.10, i * 0.09));
      },
      exchangeBell() {
        [880, 1174, 1318, 1760].forEach((f, i) => {
          tone(f, f * 0.99, 0.45, 'triangle', 0.13, i * 0.11);
          tone(f * 2, f * 1.98, 0.30, 'sine', 0.06, i * 0.11);
        });
      },
      gameOver() {
        [392, 349, 311, 261].forEach((f, i) => tone(f, f * 0.92, 0.22, 'sawtooth', 0.10, i * 0.18));
      },
      countdownBeep(isGo) {
        if (isGo) {
          tone(880, 1046, 0.18, 'square', 0.11);
        } else {
          tone(440, 440, 0.10, 'square', 0.08);
        }
      }
    };
  })();

  /* =========================================================
     LEVEL DEFINITIONS (4 HANDCRAFTED BESI VALUE-CHAIN STAGES)
  ========================================================= */
  const LEVEL_CONFIGS = [
    {
      id: 1,
      shortName: 'ROHSTOFFABBAU',
      title: 'Level 1 – Rohstoffabbau (Mine & Tagebau)',
      theme: 'mine',
      width: 114,
      parTime: 95,
      milestoneBonus: 22.0,
      reportTitle: 'Q1 BERICHT: ROHSTOFFE GESICHERT!',
      reportSubtitle: 'Silizium, Kupfer & hochreiner Stahl für die BESI-Werke gesichert.',
      checkpointCol: 56,
      goalCol: 109,
      // 15 rows, built cleanly via helper generator below
      build() {
        const g = makeGrid(114);
        // Solid ground with fair <= 3-tile pits (and moving bridge over 5-tile pit)
        fillGround(g, 0, 113, [
          [20, 22], // 3-tile pit
          [38, 40], // 3-tile pit
          [52, 53], // 2-tile pit before checkpoint
          [68, 72], // 5-tile pit WITH moving platform!
          [88, 90]  // 3-tile pit
        ]);

        // Elevated mine ledges & ? boxes (max +2 tiles step up)
        // Intro tutorial area
        setRow(g, 9, 10, 12, 'B?B');
        setRow(g, 9, 15, 15, '*'); // Hybrid Bonding Boost teaser box!

        // Step up over miner patrol
        setRow(g, 10, 25, 31, '=======');
        setRow(g, 7, 27, 29, 'B?B');

        // Conveyor ore bridge
        setRow(g, 10, 34, 37, '>>>>');
        setRow(g, 10, 41, 45, '=====');
        setRow(g, 8, 46, 48, 'B?B');

        // Underground shaft platforms
        setRow(g, 10, 59, 64, '======');
        setRow(g, 7, 61, 62, '?B');

        // Post-moving-platform ore quarry
        setRow(g, 10, 74, 80, '=======');
        setRow(g, 8, 76, 78, 'B?B');
        setRow(g, 10, 83, 86, '<<<<'); // backward conveyor for fun

        // Final climb & descent to mine gate
        setRow(g, 10, 93, 98, '======');
        setRow(g, 8, 95, 96, '?*');
        setRow(g, 10, 101, 104, '====');
        // Stone staircase at goal approach
        setCol(g, 104, 11, 11, '#');
        setCol(g, 105, 10, 11, '#');

        const platforms = [
          { x: 68 * TILE, y: 11 * TILE, w: 3 * TILE, h: 16, minX: 67.5 * TILE, maxX: 72.5 * TILE, vx: 68, vy: 0, kind: 'mineCart' }
        ];

        const enemies = [
          { type: 'miner', col: 16, row: 11 },
          { type: 'miner', col: 28, row: 11 },
          { type: 'cart',  col: 27, row: 9 },
          { type: 'miner', col: 43, row: 9 },
          { type: 'cart',  col: 48, row: 11 },
          { type: 'miner', col: 61, row: 9 },
          { type: 'miner', col: 77, row: 9 },
          { type: 'cart',  col: 84, row: 11 },
          { type: 'miner', col: 96, row: 9 },
          { type: 'cart',  col: 100, row: 11 }
        ];

        const hazards = [
          { type: 'rock', col: 33, row: 2, triggerDist: 135 },
          { type: 'rock', col: 65, row: 2, triggerDist: 135 },
          { type: 'rock', col: 82, row: 2, triggerDist: 135 },
          { type: 'rock', col: 99, row: 2, triggerDist: 135 }
        ];

        const items = [
          ...coinArc(5, 11, 3, 'wafer'),
          ...coinArc(10, 8, 3, 'wafer'),
          ...coinArc(20, 9, 3, 'gear'),
          ...coinArc(26, 9, 5, 'wafer'),
          ...coinArc(38, 9, 3, 'wafer'),
          { type: 'star', col: 28, row: 5 },
          ...coinArc(60, 9, 4, 'gear'),
          ...coinArc(69, 8, 3, 'wafer'),
          ...coinArc(75, 9, 5, 'wafer'),
          { type: 'star', col: 77, row: 6 },
          ...coinArc(88, 9, 3, 'gear'),
          ...coinArc(94, 9, 4, 'wafer'),
          ...coinArc(101, 8, 3, 'wafer')
        ];

        return { grid: g, platforms, enemies, hazards, items };
      }
    },
    {
      id: 2,
      shortName: 'PRÄZISIONSFERTIGUNG',
      title: 'Level 2 – Präzisionsfertigung (Fabrik & CNC-Werk)',
      theme: 'factory',
      width: 118,
      parTime: 105,
      milestoneBonus: 28.0,
      reportTitle: 'Q2 BERICHT: PRÄZISIONSFERTIGUNG HOCHGEFAHREN!',
      reportSubtitle: 'CNC-Fräsen & Roboterfertigung liefern Mikrometer-Präzision.',
      checkpointCol: 58,
      goalCol: 113,
      build() {
        const g = makeGrid(118);
        fillGround(g, 0, 117, [
          [17, 19],
          [32, 36], // 5-tile molten pit bridged by crane
          [49, 51],
          [66, 70], // 5-tile pit bridged by crane
          [85, 87],
          [99, 101]
        ]);

        // Factory girders & CNC workstations
        setRow(g, 9, 9, 12, 'B?B?');
        setRow(g, 10, 13, 16, '>>>>');
        setRow(g, 10, 22, 27, '======');
        setRow(g, 7, 24, 26, 'B*B');
        setRow(g, 10, 29, 31, '===');
        setRow(g, 10, 37, 43, '=======');
        setRow(g, 8, 39, 41, 'B?B');

        // Conveyor & Steam section
        setRow(g, 10, 45, 48, '<<<<');
        setRow(g, 10, 53, 56, '====');
        setRow(g, 9, 61, 64, 'B?B?');
        setRow(g, 10, 71, 78, '========');
        setRow(g, 7, 73, 75, 'B?B');
        setRow(g, 10, 81, 84, '>>>>');
        setRow(g, 10, 89, 96, '========');
        setRow(g, 8, 91, 93, 'B*B');
        setRow(g, 10, 103, 107, '=====');
        setCol(g, 108, 11, 11, '#');
        setCol(g, 109, 10, 11, '#');

        const platforms = [
          { x: 32 * TILE, y: 10.5 * TILE, w: 3 * TILE, h: 16, minX: 31.5 * TILE, maxX: 36.5 * TILE, vx: 76, vy: 0, kind: 'crane' },
          { x: 66 * TILE, y: 10.2 * TILE, w: 3 * TILE, h: 16, minX: 65.5 * TILE, maxX: 70.5 * TILE, vx: 84, vy: 0, kind: 'crane' },
          { x: 98.5 * TILE, y: 9.5 * TILE, w: 2.5 * TILE, h: 16, minY: 8.5 * TILE, maxY: 11.5 * TILE, vx: 0, vy: 58, kind: 'crane' }
        ];

        const enemies = [
          { type: 'gear',   col: 12, row: 11 },
          { type: 'welder', col: 25, row: 9 },
          { type: 'gear',   col: 40, row: 9 },
          { type: 'welder', col: 46, row: 11 },
          { type: 'gear',   col: 54, row: 9 },
          { type: 'welder', col: 74, row: 9 },
          { type: 'gear',   col: 77, row: 11 },
          { type: 'welder', col: 92, row: 9 },
          { type: 'gear',   col: 95, row: 11 },
          { type: 'welder', col: 105, row: 9 }
        ];

        const hazards = [
          { type: 'steam', col: 21, row: 12, phase: 0.0 },
          { type: 'steam', col: 44, row: 12, phase: 1.1 },
          { type: 'steam', col: 63, row: 12, phase: 0.4 },
          { type: 'steam', col: 80, row: 12, phase: 1.5 },
          { type: 'steam', col: 97, row: 12, phase: 0.8 }
        ];

        const items = [
          ...coinArc(10, 8, 3, 'gear'),
          ...coinArc(17, 9, 3, 'wafer'),
          ...coinArc(23, 9, 4, 'gear'),
          { type: 'star', col: 25, row: 5 },
          ...coinArc(33, 8, 3, 'wafer'),
          ...coinArc(38, 9, 5, 'gear'),
          ...coinArc(49, 9, 3, 'wafer'),
          ...coinArc(61, 8, 4, 'gear'),
          ...coinArc(67, 8, 3, 'wafer'),
          { type: 'star', col: 74, row: 5 },
          ...coinArc(72, 9, 5, 'gear'),
          ...coinArc(85, 9, 3, 'wafer'),
          ...coinArc(90, 9, 5, 'wafer'),
          ...coinArc(104, 9, 4, 'gear')
        ];

        return { grid: g, platforms, enemies, hazards, items };
      }
    },
    {
      id: 3,
      shortName: 'REINRAUM & MONTAGE',
      title: 'Level 3 – Reinraum & Hybrid-Bonding-Montage',
      theme: 'cleanroom',
      width: 120,
      parTime: 110,
      milestoneBonus: 34.0,
      reportTitle: 'Q3 BERICHT: GROSSAUFTRAG FÜR HYBRID-BONDING!',
      reportSubtitle: 'Erste BESI Hybrid-Bonder im Reinraum fehlerfrei im Sub-Mikrometer-Bereich montiert.',
      checkpointCol: 59,
      goalCol: 115,
      build() {
        const g = makeGrid(120);
        fillGround(g, 0, 119, [
          [19, 21],
          [34, 38], // bridged by cleanroom shuttle
          [51, 53],
          [69, 73], // bridged by cleanroom shuttle
          [87, 89],
          [102, 104]
        ]);

        // Cleanroom glass walkways & laser bays
        setRow(g, 9, 9, 13, 'B?B?B');
        setRow(g, 10, 15, 18, '====');
        setRow(g, 10, 23, 30, '========');
        setRow(g, 7, 25, 27, 'B?B');
        setRow(g, 10, 39, 46, '========');
        setRow(g, 8, 41, 43, 'B*B');
        setRow(g, 10, 48, 50, '>>>');
        setRow(g, 10, 54, 57, '====');

        setRow(g, 9, 62, 66, 'B?B?B');
        setRow(g, 10, 74, 82, '=========');
        setRow(g, 7, 76, 78, 'B?B');
        setRow(g, 10, 84, 86, '<<<');
        setRow(g, 10, 91, 98, '========');
        setRow(g, 8, 93, 95, 'B*B');
        setRow(g, 10, 105, 110, '======');
        setCol(g, 110, 11, 11, '#');
        setCol(g, 111, 10, 11, '#');

        const platforms = [
          { x: 34 * TILE, y: 10.5 * TILE, w: 3 * TILE, h: 14, minX: 33.5 * TILE, maxX: 38.5 * TILE, vx: 82, vy: 0, kind: 'shuttle' },
          { x: 69 * TILE, y: 10.3 * TILE, w: 3 * TILE, h: 14, minX: 68.5 * TILE, maxX: 73.5 * TILE, vx: 90, vy: 0, kind: 'shuttle' }
        ];

        const enemies = [
          { type: 'dust', col: 14, row: 11 },
          { type: 'esd',  col: 26, row: 9 },
          { type: 'dust', col: 32, row: 11 },
          { type: 'dust', col: 42, row: 9 },
          { type: 'esd',  col: 49, row: 11 },
          { type: 'dust', col: 65, row: 11 },
          { type: 'esd',  col: 77, row: 9 },
          { type: 'dust', col: 81, row: 11 },
          { type: 'esd',  col: 94, row: 9 },
          { type: 'dust', col: 107, row: 9 }
        ];

        const hazards = [
          { type: 'arm',   col: 29, row: 10, phase: 0.0 },
          { type: 'laser', col: 45, row: 10, heightTiles: 3, phase: 0.2 },
          { type: 'arm',   col: 63, row: 12, phase: 1.3 },
          { type: 'laser', col: 79, row: 10, heightTiles: 3, phase: 1.0 },
          { type: 'arm',   col: 97, row: 10, phase: 0.7 },
          { type: 'laser', col: 100, row: 12, heightTiles: 3, phase: 0.4 }
        ];

        const items = [
          ...coinArc(10, 8, 4, 'wafer'),
          ...coinArc(19, 9, 3, 'wafer'),
          ...coinArc(24, 9, 5, 'wafer'),
          { type: 'star', col: 26, row: 5 },
          ...coinArc(35, 8, 3, 'gear'),
          ...coinArc(40, 9, 4, 'wafer'),
          ...coinArc(51, 9, 3, 'wafer'),
          ...coinArc(62, 8, 5, 'wafer'),
          ...coinArc(70, 8, 3, 'gear'),
          { type: 'star', col: 77, row: 5 },
          ...coinArc(75, 9, 5, 'wafer'),
          ...coinArc(87, 9, 3, 'wafer'),
          ...coinArc(92, 9, 5, 'wafer'),
          ...coinArc(106, 9, 4, 'gear')
        ];

        return { grid: g, platforms, enemies, hazards, items };
      }
    },
    {
      id: 4,
      shortName: 'WELTMARKT & BÖRSE',
      title: 'Level 4 – Qualitätsprüfung, Weltmarkt & Börsen-Finale',
      theme: 'exchange',
      width: 126,
      parTime: 125,
      milestoneBonus: 42.0,
      reportTitle: 'JAHRESABSCHLUSS: WELTMARKT EROBERT!',
      reportSubtitle: 'BESI schlägt den Bärenmarkt-Boss und läutet die Börsenglocke am Allzeithoch!',
      checkpointCol: 94,
      goalCol: 121,
      bossArenaStartCol: 98,
      bossCol: 115,
      build() {
        const g = makeGrid(126);
        fillGround(g, 0, 125, [
          [18, 20],
          [34, 38], // bridged by logistics lift
          [52, 54],
          [70, 74], // bridged by skyline platform
          [87, 89]
          // 92..125 solid trading floor for checkpoint + Boss Arena!
        ]);

        // Logistics & Chip Fab Skyline
        setRow(g, 9, 9, 13, 'B?B*B');
        setRow(g, 10, 15, 17, '>>>');
        setRow(g, 10, 22, 28, '=======');
        setRow(g, 7, 24, 26, 'B?B');
        setRow(g, 10, 30, 32, '===');
        setRow(g, 10, 39, 46, '========');
        setRow(g, 8, 41, 43, 'B?B');
        setRow(g, 10, 48, 51, '<<<<');
        setRow(g, 10, 56, 63, '========');
        setRow(g, 7, 58, 60, 'B*B');
        setRow(g, 10, 65, 68, '>>>>');
        setRow(g, 10, 75, 82, '========');
        setRow(g, 8, 77, 79, 'B?B');
        setRow(g, 10, 84, 86, '===');

        // Boss Arena (cols 98..125): two helpful platforms + regenerating ? block
        setRow(g, 10, 103, 106, '====');
        setRow(g, 10, 114, 117, '====');
        setRow(g, 7, 109, 111, 'B?B');
        // Arena side pillars to make arena feel grand
        setCol(g, 125, 1, 11, '#');

        const platforms = [
          { x: 34 * TILE, y: 10.5 * TILE, w: 3 * TILE, h: 16, minX: 33.5 * TILE, maxX: 38.5 * TILE, vx: 88, vy: 0, kind: 'exchange' },
          { x: 70 * TILE, y: 10.3 * TILE, w: 3 * TILE, h: 16, minX: 69.5 * TILE, maxX: 74.5 * TILE, vx: 94, vy: 0, kind: 'exchange' }
        ];

        const enemies = [
          { type: 'bottleneck', col: 14, row: 11 },
          { type: 'bug',        col: 25, row: 9 },
          { type: 'bottleneck', col: 31, row: 11 },
          { type: 'bug',        col: 42, row: 9 },
          { type: 'bottleneck', col: 49, row: 11 },
          { type: 'bug',        col: 59, row: 9 },
          { type: 'bottleneck', col: 66, row: 11 },
          { type: 'bug',        col: 78, row: 9 },
          { type: 'bottleneck', col: 82, row: 11 },
          { type: 'bug',        col: 91, row: 11 }
        ];

        const hazards = [
          { type: 'laser', col: 28, row: 10, heightTiles: 3, phase: 0.0 },
          { type: 'steam', col: 46, row: 12, phase: 0.5 },
          { type: 'laser', col: 62, row: 10, heightTiles: 3, phase: 1.1 },
          { type: 'steam', col: 80, row: 12, phase: 0.3 }
        ];

        const items = [
          ...coinArc(10, 8, 4, 'wafer'),
          ...coinArc(18, 9, 3, 'gear'),
          ...coinArc(23, 9, 4, 'wafer'),
          { type: 'star', col: 25, row: 5 },
          ...coinArc(35, 8, 3, 'wafer'),
          ...coinArc(40, 9, 5, 'gear'),
          ...coinArc(52, 9, 3, 'wafer'),
          ...coinArc(57, 9, 5, 'wafer'),
          { type: 'star', col: 59, row: 5 },
          ...coinArc(71, 8, 3, 'gear'),
          ...coinArc(76, 9, 5, 'wafer'),
          ...coinArc(87, 9, 3, 'wafer'),
          ...coinArc(103, 9, 4, 'wafer'),
          ...coinArc(114, 9, 4, 'wafer')
        ];

        return { grid: g, platforms, enemies, hazards, items };
      }
    }
  ];

  // Grid builder helpers
  function makeGrid(width) {
    const grid = [];
    for (let r = 0; r < ROWS; r++) {
      grid.push(new Array(width).fill('.'));
    }
    return grid;
  }

  function fillGround(grid, startCol, endCol, gaps) {
    const gapSet = new Set();
    for (const [a, b] of gaps) {
      for (let c = a; c <= b; c++) gapSet.add(c);
    }
    for (let c = startCol; c <= endCol; c++) {
      if (!gapSet.has(c)) {
        grid[12][c] = '#';
        grid[13][c] = '#';
        grid[14][c] = '#';
      }
    }
  }

  function setRow(grid, row, startCol, endCol, pattern) {
    for (let c = startCol; c <= endCol; c++) {
      const ch = pattern[(c - startCol) % pattern.length];
      grid[row][c] = ch;
    }
  }

  function setCol(grid, col, r1, r2, ch) {
    for (let r = r1; r <= r2; r++) grid[r][col] = ch;
  }

  function coinArc(startCol, row, count, type) {
    const list = [];
    for (let i = 0; i < count; i++) {
      list.push({ type, col: startCol + i, row });
    }
    return list;
  }

  /* =========================================================
     GAME STATE
  ========================================================= */
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  const sparkCanvas = document.getElementById('sparklineCanvas');
  const sparkCtx = sparkCanvas.getContext('2d');
  const reportCanvas = document.getElementById('reportChartCanvas');
  const reportCtx = reportCanvas.getContext('2d');
  const victoryCanvas = document.getElementById('victoryChartCanvas');
  const victoryCtx = victoryCanvas.getContext('2d');

  const keys = { left: false, right: false, jump: false, jumpPressed: false };
  const touchKeys = { left: false, right: false, jump: false };

  let records = loadRecords();

  const game = {
    mode: 'start', // 'start' | 'playing' | 'paused' | 'report' | 'gameover' | 'victory'
    levelIndex: 0,
    lives: 3,
    score: 0,
    itemsCollected: 0,
    enemiesDefeated: 0,
    levelItems: 0,
    levelKills: 0,
    levelStartScore: 0,
    levelStartItems: 0,
    levelStartKills: 0,
    respawnTimer: null,
    lastLivesSig: '',
    runStartPrice: START_PRICE,
    liveStock: null,
    lastAppliedLivePrice: null,
    stockPrice: START_PRICE,
    peakPrice: START_PRICE,
    sparkHistory: [START_PRICE, START_PRICE, START_PRICE],
    candles: [], // { o, h, l, c, label }
    levelStartPrice: START_PRICE,
    levelTime: 0,
    timeTickAccum: 0,
    cameraX: 0,
    hitStop: 0,
    shakeTimer: 0,
    shakeMag: 0,
    collectStreak: 0,
    collectStreakTimer: 0,
    bellSpawned: false,
    bellRung: false,
    victoryDelay: 0,
    levelClearedFlag: false,
    clearAnimTimer: 0,
    world: null,
    player: null,
    playerSkin: loadStoredSkin(),
    soloGhostEnabled: loadSoloGhostEnabled(),
    soloTopGhost: null,
    soloGhostRec: { levels: {}, lastSampleMs: -999 },
    soloGhostReplayCache: null,
    boss: null,
    particles: [],
    popups: [],
    projectiles: [],
    powerups: [],
    confetti: [],
    bumpBlocks: [],
    bossArenaLocked: false,
    arenaBoxTimer: 0,
    daily: {
      active: false,
      dateKey: '',
      dailyNumber: 0,
      seed: 0,
      seedLabel: '',
      regime: 'sideways'
    },
    mp: {
      active: false,
      mode: 'last_standing',
      themeIndex: 0,
      seed: 0,
      playerId: null,
      avatarColor: '#0ea5e9',
      stockQuote: null,
      finished: false,
      eliminated: false,
      ghosts: [],
      spectateName: '',
      handlers: {}
    }
  };

  function syncDailyHudBadge() {
    const el = document.getElementById('hudDailyBadge');
    if (!el) return;
    if (game.daily.active) {
      const mLabel = game.daily.mutator && game.daily.mutator.id !== 'classic' ? ` · ${game.daily.mutator.label}` : '';
      el.textContent = `📅 DAILY #${game.daily.dailyNumber}${mLabel}`;
      el.title = `Tages-Challenge ${game.daily.dateKey} · Seed ${game.daily.seedLabel}`;
      el.classList.add('active');
    } else {
      el.textContent = '';
      el.removeAttribute('title');
      el.classList.remove('active');
    }
  }

  const SIDEWAYS_EVENT = {
    id: 'sideways',
    name: 'Seitwärtsmarkt',
    badge: 'SEITWÄRTSMARKT',
    summary: 'Normaler Marktmodus (1,0×)',
    goldBonusMultiplier: 1.0,
    scoreMultiplier: 1.0,
    riskMultiplier: 1.0,
    gainMultiplier: 1.0,
    dipMultiplier: 1.0,
    speedMultiplier: 1.0,
    enemySpeedMultiplier: 1.0,
    hazardSpeedMultiplier: 1.0
  };

  const BULLRUN_EVENT = {
    id: 'bullrun',
    name: 'Bullrun-Modus',
    badge: 'BULLRUN-MODUS',
    summary: '+50% Gold-Bonus · +15% Kurs-Boost · +6% Tempo',
    goldBonusMultiplier: 1.5,
    scoreMultiplier: 1.0,
    riskMultiplier: 0.9,
    gainMultiplier: 1.15,
    dipMultiplier: 0.9,
    speedMultiplier: 1.06,
    enemySpeedMultiplier: 1.0,
    hazardSpeedMultiplier: 1.0
  };

  const CRASH_EVENT = {
    id: 'crash',
    name: 'Crash-Challenge',
    badge: 'CRASH-CHALLENGE',
    summary: 'Höheres Risiko (+25% Dip & schneller) · 1,5× Punkte',
    goldBonusMultiplier: 1.0,
    scoreMultiplier: 1.5,
    riskMultiplier: 1.25,
    gainMultiplier: 0.92,
    dipMultiplier: 1.25,
    speedMultiplier: 1.0,
    enemySpeedMultiplier: 1.16,
    hazardSpeedMultiplier: 1.18
  };

  function isLiveSyncOn() {
    return window.BesiStockTracker ? window.BesiStockTracker.isLiveSyncEnabled() : true;
  }

  function getActiveMarketEvent() {
    if (game.daily.active) {
      const reg = String(game.daily.regime || '').toLowerCase();
      if (reg === 'bullrun' || reg === 'bull' || reg === 'mild_bull') return BULLRUN_EVENT;
      if (reg === 'crash' || reg === 'bear' || reg === 'mild_bear') return CRASH_EVENT;
      return SIDEWAYS_EVENT;
    }
    if (!isLiveSyncOn()) return SIDEWAYS_EVENT;
    const q = game.mp.active && game.mp.stockQuote ? game.mp.stockQuote : game.liveStock;
    if (q && q.liveEvent) return q.liveEvent;
    const pct = q && typeof q.changePercent === 'number' && Number.isFinite(q.changePercent) ? q.changePercent : 0;
    if (pct >= 1.5) return BULLRUN_EVENT;
    if (pct <= -1.5) return CRASH_EVENT;
    return SIDEWAYS_EVENT;
  }

  function getDynamicStartPrice(explicitQuote) {
    if (!isLiveSyncOn()) return START_PRICE;
    const q = explicitQuote || (game.mp.active && game.mp.stockQuote ? game.mp.stockQuote : game.liveStock);
    if (q && typeof q.price === 'number' && Number.isFinite(q.price) && q.price > 0) {
      return Number(q.price.toFixed(2));
    }
    return START_PRICE;
  }

  function getMinPrice() {
    const base = game.runStartPrice || START_PRICE;
    return Math.max(10.0, Number((base * 0.25).toFixed(2)));
  }

  function addScore(basePoints, opts) {
    const ev = getActiveMarketEvent();
    const scoreMul = ev.scoreMultiplier || 1.0;
    const goldMul = opts && opts.gold ? (ev.goldBonusMultiplier || 1.0) : 1.0;
    const dailyMul = game.daily && game.daily.active && game.daily.mutator && game.daily.mutator.id === 'double_coins' ? 2.0 : 1.0;
    game.score += Math.round(basePoints * scoreMul * goldMul * dailyMul);
    checkSkinUnlocks(game.score);
  }

  function applyLiveStockUpdate(quote) {
    if (quote && typeof quote === 'object' && typeof quote.price === 'number') {
      game.liveStock = quote;
    }
    const syncOn = isLiveSyncOn();
    const q = game.liveStock;

    if ((game.mode === 'start' || game.mode === 'mpjoin' || game.mode === 'mplobby') && !game.mp.active) {
      const targetStart = syncOn && q ? Number(q.price.toFixed(2)) : START_PRICE;
      game.runStartPrice = targetStart;
      game.stockPrice = targetStart;
      game.peakPrice = targetStart;
      game.lastAppliedLivePrice = syncOn && q ? q.price : null;
      game.sparkHistory =
        syncOn && q && Array.isArray(q.intraday) && q.intraday.length >= 2
          ? q.intraday.slice(-18)
          : [targetStart, targetStart, targetStart];
      drawSparkline();
      updateHUD();
      return;
    }

    if (game.mode === 'playing' && syncOn && q && typeof q.price === 'number') {
      if (game.lastAppliedLivePrice === null) {
        game.lastAppliedLivePrice = q.price;
        return;
      }
      const rawDiff = q.price - game.lastAppliedLivePrice;
      const tickDelta = Math.round(clamp(rawDiff, -15, 15) * 100) / 100;
      game.lastAppliedLivePrice = q.price;
      if (Math.abs(tickDelta) >= 0.01) {
        const px = game.player ? game.player.x + game.player.w / 2 : undefined;
        const py = game.player ? game.player.y - 26 : undefined;
        adjustStock(tickDelta, px, py, 'ECHTKURS', { raw: true });
        const tickerCard = document.getElementById('hudTickerCard');
        if (tickerCard) {
          tickerCard.classList.add('live-pulse');
          setTimeout(() => tickerCard.classList.remove('live-pulse'), 1100);
        }
      }
    }
  }

  function loadRecords() {
    let base = { bestPrice: START_PRICE, bestScore: 0, unlockedSkins: ['classic'] };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          base.bestPrice = Number(parsed.bestPrice) || START_PRICE;
          base.bestScore = Number(parsed.bestScore) || 0;
          if (Array.isArray(parsed.unlockedSkins)) {
            base.unlockedSkins = parsed.unlockedSkins;
          }
        }
      }
    } catch (_) {}
    if (window.BesiSkins) {
      const earned = window.BesiSkins.getUnlockedSkinIds(base.bestScore);
      const merged = new Set([...base.unlockedSkins, ...earned]);
      base.unlockedSkins = window.BesiSkins.VALID_SKIN_IDS.filter((id) => merged.has(id));
    }
    return base;
  }

  function loadStoredSkin() {
    let candidate = 'classic';
    try {
      const raw = localStorage.getItem(SKIN_STORAGE_KEY);
      if (raw) candidate = raw;
    } catch (_) {}
    if (!window.BesiSkins) return 'classic';
    const clean = window.BesiSkins.sanitizeSkin(candidate, 'classic');
    return window.BesiSkins.isSkinUnlocked(clean, records.bestScore) ? clean : 'classic';
  }

  function loadSoloGhostEnabled() {
    try {
      const raw = localStorage.getItem(GHOST_TOGGLE_STORAGE_KEY);
      if (raw === 'false' || raw === '0') return false;
    } catch (_) {}
    return true;
  }

  function setSoloGhostEnabled(enabled) {
    game.soloGhostEnabled = Boolean(enabled);
    try {
      localStorage.setItem(GHOST_TOGGLE_STORAGE_KEY, game.soloGhostEnabled ? 'true' : 'false');
    } catch (_) {}
    updateHUD();
  }

  function checkSkinUnlocks(scoreCandidate) {
    const val = Math.max(0, Math.round(Number(scoreCandidate) || 0));
    let changed = false;
    const newlyUnlocked = [];
    if (val > (records.bestScore || 0)) {
      records.bestScore = val;
      changed = true;
    }
    if (window.BesiSkins) {
      const existing = new Set(Array.isArray(records.unlockedSkins) ? records.unlockedSkins : ['classic']);
      const earned = window.BesiSkins.getUnlockedSkinIds(records.bestScore);
      for (let i = 0; i < earned.length; i++) {
        if (!existing.has(earned[i])) {
          existing.add(earned[i]);
          newlyUnlocked.push(earned[i]);
          changed = true;
        }
      }
      records.unlockedSkins = window.BesiSkins.VALID_SKIN_IDS.filter((id) => existing.has(id));
    }
    if (changed) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(records)); } catch (_) {}
      window.dispatchEvent(new CustomEvent('besigame:skinsupdated', {
        detail: {
          bestScore: records.bestScore,
          unlockedSkins: records.unlockedSkins,
          newlyUnlocked,
          selectedSkin: game.playerSkin
        }
      }));
    }
    return newlyUnlocked;
  }

  function setPlayerSkin(skinId) {
    if (!window.BesiSkins) return false;
    const clean = window.BesiSkins.sanitizeSkin(skinId, 'classic');
    const unlocked = new Set(records.unlockedSkins || ['classic']);
    if (!window.BesiSkins.isSkinUnlocked(clean, records.bestScore) && !unlocked.has(clean)) {
      return false;
    }
    game.playerSkin = clean;
    try {
      localStorage.setItem(SKIN_STORAGE_KEY, clean);
    } catch (_) {}
    window.dispatchEvent(new CustomEvent('besigame:skinsupdated', {
      detail: {
        bestScore: records.bestScore,
        unlockedSkins: records.unlockedSkins,
        newlyUnlocked: [],
        selectedSkin: game.playerSkin
      }
    }));
    return true;
  }

  function saveRecords() {
    let changed = false;
    if (game.stockPrice > records.bestPrice) {
      records.bestPrice = Number(game.stockPrice.toFixed(2));
      changed = true;
    }
    if (game.score > records.bestScore) {
      records.bestScore = game.score;
      changed = true;
    }
    if (changed) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(records)); } catch (_) {}
    }
    checkSkinUnlocks(game.score);
    updateRecordDisplays();
  }

  function updateRecordDisplays() {
    document.getElementById('hudHigh').textContent = fmtEuro(records.bestPrice);
    document.getElementById('startAthChip').textContent = 'Allzeithoch: ' + fmtEuro(records.bestPrice);
  }

  /* =========================================================
     STOCK MECHANICS & CANDLESTICKS
  ========================================================= */
  function adjustStock(delta, worldX, worldY, label, opts) {
    let effective = Number(delta) || 0;
    if (!(opts && opts.raw)) {
      const ev = getActiveMarketEvent();
      if (effective >= 0) {
        effective *= (opts && opts.gold) ? (ev.goldBonusMultiplier || 1.0) : (ev.gainMultiplier || 1.0);
      } else {
        effective *= (ev.dipMultiplier || 1.0);
      }
    }
    effective = Math.round(effective * 100) / 100;

    const prev = game.stockPrice;
    const minP = getMinPrice();
    game.stockPrice = Math.max(minP, Number((game.stockPrice + effective).toFixed(2)));
    if (game.stockPrice > game.peakPrice) game.peakPrice = game.stockPrice;
    game.sparkHistory.push(game.stockPrice);
    if (game.sparkHistory.length > 48) game.sparkHistory.shift();

    if (worldX !== undefined && worldY !== undefined) {
      const col = effective >= 0 ? '#4ade80' : '#f87171';
      const text = label ? `${fmtSignedEuro(effective)} ${label}` : fmtSignedEuro(effective);
      spawnPopup(worldX, worldY, text, col);
    }
    if (game.stockPrice > records.bestPrice) {
      records.bestPrice = game.stockPrice;
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(records)); } catch (_) {}
      document.getElementById('hudHigh').textContent = fmtEuro(records.bestPrice);
    }
    drawSparkline();
    updateHUD();
    return game.stockPrice - prev;
  }

  function drawSparkline() {
    const w = sparkCanvas.width;
    const h = sparkCanvas.height;
    sparkCtx.clearRect(0, 0, w, h);

    const hist = game.sparkHistory;
    if (hist.length < 2) return;

    let min = Math.min(...hist);
    let max = Math.max(...hist);
    if (max - min < 2) {
      min -= 1;
      max += 1;
    }

    const up = hist[hist.length - 1] >= hist[0];
    const stroke = up ? '#22c55e' : '#ef4444';

    sparkCtx.beginPath();
    for (let i = 0; i < hist.length; i++) {
      const px = (i / (hist.length - 1)) * (w - 4) + 2;
      const py = h - 3 - ((hist[i] - min) / (max - min)) * (h - 6);
      if (i === 0) sparkCtx.moveTo(px, py);
      else sparkCtx.lineTo(px, py);
    }
    sparkCtx.strokeStyle = stroke;
    sparkCtx.lineWidth = 2;
    sparkCtx.stroke();

    // subtle area fill
    sparkCtx.lineTo(w - 2, h);
    sparkCtx.lineTo(2, h);
    sparkCtx.closePath();
    sparkCtx.fillStyle = up ? 'rgba(34, 197, 94, 0.16)' : 'rgba(239, 68, 68, 0.16)';
    sparkCtx.fill();
  }

  /* =========================================================
     LEVEL INITIALIZATION & RESET
  ========================================================= */
  function resetSoloGhostRecording() {
    game.soloGhostRec = { levels: {}, lastSampleMs: -999 };
    game.soloGhostReplayCache = null;
  }

  function startLevelGhostRecording(levelNumber) {
    if (game.mp.active || game.daily.active) return;
    const key = String(Math.max(1, Math.min(4, Math.round(Number(levelNumber) || 1))));
    game.soloGhostRec.levels[key] = [];
    game.soloGhostRec.lastSampleMs = -999;
  }

  function recordSoloGhostSample(force = false) {
    if (game.mp.active || game.daily.active || !game.player || !game.world) return;
    const lvlKey = String((Number(game.levelIndex) || 0) + 1);
    if (!game.soloGhostRec.levels[lvlKey]) {
      game.soloGhostRec.levels[lvlKey] = [];
    }
    const arr = game.soloGhostRec.levels[lvlKey];
    const tMs = clamp(Math.round(game.levelTime * 1000), 0, 3600000);
    if (!force && arr.length > 0 && tMs - game.soloGhostRec.lastSampleMs < GHOST_SAMPLE_INTERVAL_MS) {
      return;
    }

    const nx = clamp(Math.round(game.player.x), 0, 6000);
    const ny = clamp(Math.round(game.player.y), -200, 700);

    if (arr.length > 0) {
      const last = arr[arr.length - 1];
      if (tMs < last[0]) return;
      if (!force && Math.abs(nx - last[1]) < 2 && Math.abs(ny - last[2]) < 2 && tMs - last[0] < 600) {
        return;
      }
      if (tMs === last[0] && nx === last[1] && ny === last[2]) {
        return;
      }
    }

    arr.push([tMs, nx, ny]);
    game.soloGhostRec.lastSampleMs = tMs;

    if (arr.length > 650) {
      const thinned = [arr[0]];
      for (let i = 1; i < arr.length - 1; i += 2) {
        thinned.push(arr[i]);
      }
      thinned.push(arr[arr.length - 1]);
      game.soloGhostRec.levels[lvlKey] = thinned;
    }
  }

  function downsamplePointsArray(pts, targetLen) {
    if (!Array.isArray(pts) || pts.length <= targetLen) return pts;
    if (targetLen < 2) return pts.slice(0, 2);
    const out = [pts[0]];
    const innerTarget = targetLen - 2;
    const span = pts.length - 2;
    let lastIdx = 0;
    for (let i = 1; i <= innerTarget; i++) {
      let idx = Math.round((i / (innerTarget + 1)) * span) + 1;
      if (idx <= lastIdx) idx = lastIdx + 1;
      if (idx >= pts.length - 1) break;
      out.push(pts[idx]);
      lastIdx = idx;
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function buildCompactSoloGhostReplay() {
    const rawLevels = (game.soloGhostRec && game.soloGhostRec.levels) || {};
    const levels = {};
    let totalPts = 0;

    for (const k of ['1', '2', '3', '4']) {
      const pts = rawLevels[k];
      if (Array.isArray(pts) && pts.length >= 2) {
        levels[k] = pts.map((p) => [p[0], p[1], p[2]]);
        totalPts += pts.length;
      }
    }

    if (totalPts < 2) return null;

    if (totalPts > MAX_GHOST_POINTS_TOTAL) {
      const ratio = MAX_GHOST_POINTS_TOTAL / totalPts;
      for (const k of Object.keys(levels)) {
        const target = Math.max(2, Math.floor(levels[k].length * ratio));
        levels[k] = downsamplePointsArray(levels[k], target);
      }
    }

    let payload = { v: 1, levels };
    let serialized = JSON.stringify(payload);
    let guard = 0;
    while (serialized.length > MAX_GHOST_JSON_BYTES && guard < 8) {
      guard += 1;
      let shrunk = false;
      for (const k of Object.keys(levels)) {
        if (levels[k].length > 4) {
          levels[k] = downsamplePointsArray(levels[k], Math.max(2, Math.floor(levels[k].length * 0.72)));
          shrunk = true;
        }
      }
      if (!shrunk) break;
      payload = { v: 1, levels };
      serialized = JSON.stringify(payload);
    }

    if (serialized.length > MAX_GHOST_JSON_BYTES) return null;
    return payload;
  }

  async function fetchTopSoloGhost() {
    try {
      const res = await fetch(`/api/ghost/solo?_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      game.soloTopGhost = data && data.ok && data.ghost ? data.ghost : null;
      updateHUD();
      return game.soloTopGhost;
    } catch (_) {
      return null;
    }
  }

  function sampleSoloGhostPosition(points, tMs) {
    if (!Array.isArray(points) || points.length === 0) return null;
    if (points.length === 1 || tMs <= points[0][0]) {
      return { x: points[0][1], y: points[0][2], vx: 0, facing: 1, onGround: true, finished: false };
    }
    const last = points[points.length - 1];
    if (tMs >= last[0]) {
      const prev = points[points.length - 2];
      const dxLast = last[1] - prev[1];
      return {
        x: last[1],
        y: last[2],
        vx: 0,
        facing: dxLast < 0 ? -1 : 1,
        onGround: true,
        finished: true
      };
    }

    let lo = 0;
    let hi = points.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid][0] <= tMs) lo = mid;
      else hi = mid;
    }
    const p0 = points[lo];
    const p1 = points[lo + 1];
    const span = Math.max(1, p1[0] - p0[0]);
    const alpha = clamp((tMs - p0[0]) / span, 0, 1);
    const x = p0[1] + (p1[1] - p0[1]) * alpha;
    const y = p0[2] + (p1[2] - p0[2]) * alpha;
    const dx = p1[1] - p0[1];
    const dy = p1[2] - p0[2];
    const vx = (dx / span) * 1000;
    return {
      x,
      y,
      vx,
      facing: dx < -0.5 ? -1 : 1,
      onGround: Math.abs(dy) < 2,
      finished: false
    };
  }

  function startNewCampaign(startLvl = 0) {
    game.mp.active = false;
    game.mp.stockQuote = null;
    game.mp.finished = false;
    game.mp.eliminated = false;
    game.mp.ghosts = [];
    game.daily.active = false;
    syncDailyHudBadge();
    resetSoloGhostRecording();
    game.levelIndex = startLvl;
    game.lives = 3;
    game.score = 0;
    game.itemsCollected = 0;
    game.enemiesDefeated = 0;

    const baseStart = getDynamicStartPrice();
    const syncOn = isLiveSyncOn();
    const q = game.liveStock;
    game.runStartPrice = baseStart;
    game.lastAppliedLivePrice = syncOn && q ? q.price : null;
    game.stockPrice = baseStart + startLvl * 28.0; // Fair starting price if jumping directly to lvl 2-4
    game.peakPrice = game.stockPrice;
    game.sparkHistory =
      syncOn && q && Array.isArray(q.intraday) && q.intraday.length >= 2 && startLvl === 0
        ? q.intraday.slice(-18)
        : [baseStart, game.stockPrice, game.stockPrice];

    const firstOpen = syncOn && q && typeof q.previousClose === 'number' ? q.previousClose : Math.max(10, baseStart - 2);
    game.candles = [
      {
        o: firstOpen,
        h: Math.max(firstOpen, baseStart) + 2,
        l: Math.max(getMinPrice(), Math.min(firstOpen, baseStart) - 2),
        c: baseStart,
        label: syncOn && q ? 'BESI' : 'IPO'
      }
    ];
    for (let i = 0; i < startLvl; i++) {
      const base = baseStart + i * 28;
      game.candles.push({ o: base, h: base + 30, l: base - 2, c: base + 28, label: `Q${i + 1}` });
    }
    loadLevel(startLvl, false);
    setMode('playing');
  }

  function initWorldFromBuilt(cfg, built, hadSuit, withBoss) {
    const blocks = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < cfg.width; c++) {
        const ch = built.grid[r][c];
        if (ch === '?' || ch === '*') {
          blocks.push({
            col: c,
            row: r,
            kind: ch,
            used: false,
            bumpY: 0,
            isArenaRespawn: withBoss && r === 7 && c === 110
          });
        }
      }
    }

    game.world = {
      cfg,
      widthPx: cfg.width * TILE,
      grid: built.grid,
      blocks,
      platforms: built.platforms.map((p) => ({ ...p, prevX: p.x, prevY: p.y })),
      enemies: built.enemies.map((e, i) => createEnemy(e, i)),
      hazards: built.hazards.map((h) => createHazard(h)),
      items: built.items.map((it) => ({
        type: it.type,
        x: it.col * TILE + TILE / 2,
        y: it.row * TILE + TILE / 2,
        collected: false,
        bobOffset: ((it.col * 0.7 + it.row) % (Math.PI * 2))
      })),
      checkpoint: {
        col: cfg.checkpointCol,
        x: cfg.checkpointCol * TILE,
        y: 12 * TILE,
        activated: false
      },
      goal: {
        col: cfg.goalCol,
        x: cfg.goalCol * TILE,
        y: 12 * TILE
      },
      spawnX: 2 * TILE,
      spawnY: 12 * TILE - 34
    };

    game.player = createPlayer(game.world.spawnX, game.world.spawnY, hadSuit);
    game.boss = withBoss ? createBoss(cfg.bossCol * TILE, 12 * TILE - 64) : null;
    game.bossArenaLocked = false;
    game.arenaBoxTimer = 0;
    game.bellSpawned = false;
    game.bellRung = false;
    game.victoryDelay = 0;
    game.levelClearedFlag = false;
    game.clearAnimTimer = 0;
    game.levelStartPrice = game.stockPrice;
    game.levelTime = 0;
    game.levelItems = 0;
    game.levelKills = 0;
    game.cameraX = 0;
    game.hitStop = 0;
    game.shakeTimer = 0;
    game.collectStreak = 0;
    game.collectStreakTimer = 0;
    game.particles = [];
    game.popups = [];
    game.projectiles = [];
    game.powerups = [];
    game.confetti = [];

    if (!game.mp.active) {
      startLevelGhostRecording(cfg.id || (game.levelIndex + 1));
    }

    document.getElementById('bossBarStrip').classList.remove('active');
    drawSparkline();
    updateHUD();
  }

  function loadLevel(idx, keepSuit = true, { resetToSnapshot = false } = {}) {
    if (game.respawnTimer) {
      clearTimeout(game.respawnTimer);
      game.respawnTimer = null;
    }
    if (resetToSnapshot) {
      game.score = game.levelStartScore;
      game.itemsCollected = game.levelStartItems;
      game.enemiesDefeated = game.levelStartKills;
    } else {
      game.levelStartScore = game.score;
      game.levelStartItems = game.itemsCollected;
      game.levelStartKills = game.enemiesDefeated;
    }
    const cfg = LEVEL_CONFIGS[idx];
    const built = cfg.build();
    const hadSuit = keepSuit && game.player ? game.player.hasSuit : false;
    initWorldFromBuilt(cfg, built, hadSuit, idx === 3);
  }

  function createPlayer(x, y, hasSuit) {
    const h = hasSuit ? 44 : 32;
    return {
      x,
      y: y - (hasSuit ? 12 : 0),
      w: 24,
      h,
      vx: 0,
      vy: 0,
      facing: 1,
      onGround: false,
      coyoteTimer: 0,
      jumpBuffer: 0,
      hasSuit,
      boostTimer: 0,
      invulnTimer: 0,
      stompCombo: 0,
      animTime: 0,
      dead: false
    };
  }

  function createEnemy(e, id) {
    const x = e.col * TILE;
    const base = {
      id,
      type: e.type,
      x,
      y: e.row * TILE,
      w: 28,
      h: 30,
      vx: -72,
      vy: 0,
      dir: -1,
      alive: true,
      squishTimer: 0,
      timer: (id * 0.45) % 2.5,
      baseY: e.row * TILE,
      stompable: true
    };
    if (e.type === 'cart') {
      base.w = 34;
      base.h = 26;
      base.y = e.row * TILE + 10;
      base.vx = -112;
    } else if (e.type === 'welder') {
      base.w = 30;
      base.h = 34;
      base.y = e.row * TILE + 2;
      base.vx = -60;
    } else if (e.type === 'gear') {
      base.w = 28;
      base.h = 28;
      base.y = e.row * TILE + 8;
      base.vx = -88;
    } else if (e.type === 'dust') {
      base.w = 30;
      base.h = 28;
      base.y = e.row * TILE - 18;
      base.baseY = base.y;
      base.vx = -64;
    } else if (e.type === 'esd') {
      base.w = 26;
      base.h = 26;
      base.y = e.row * TILE + 8;
      base.vx = -95;
      base.stompable = false;
    } else if (e.type === 'bottleneck') {
      base.w = 32;
      base.h = 30;
      base.y = e.row * TILE + 6;
      base.vx = -76;
    } else if (e.type === 'bug') {
      base.w = 28;
      base.h = 22;
      base.y = e.row * TILE + 14;
      base.vx = -108;
    }
    return base;
  }

  function createHazard(h) {
    if (h.type === 'rock') {
      return {
        type: 'rock',
        x: h.col * TILE + 2,
        y: h.row * TILE,
        w: 32,
        h: 32,
        state: 'hanging', // 'hanging' | 'shaking' | 'falling' | 'broken'
        timer: 0,
        vy: 0,
        triggerDist: h.triggerDist || 135
      };
    }
    if (h.type === 'steam') {
      return {
        type: 'steam',
        x: h.col * TILE + 4,
        y: h.row * TILE,
        w: 28,
        timer: h.phase || 0,
        // cycle: 0..1.4 safe, 1.4..2.0 telegraph, 2.0..3.0 active
        activeHeight: 92
      };
    }
    if (h.type === 'arm') {
      return {
        type: 'arm',
        pivotX: h.col * TILE + TILE / 2,
        pivotY: h.row * TILE,
        length: 66,
        angle: 0,
        timer: h.phase || 0
      };
    }
    if (h.type === 'laser') {
      return {
        type: 'laser',
        x: h.col * TILE + 13,
        y: (h.row - (h.heightTiles || 3)) * TILE,
        w: 10,
        h: (h.heightTiles || 3) * TILE,
        timer: h.phase || 0
      };
    }
    return h;
  }

  function createBoss(x, y) {
    return {
      x,
      y,
      w: 56,
      h: 64,
      vx: -95,
      vy: 0,
      hp: 5,
      maxHp: 5,
      active: false,
      alive: true,
      invuln: 0,
      throwTimer: 1.5,
      jumpTimer: 2.6,
      candleRainTimer: 3.0,
      facing: -1,
      animTime: 0
    };
  }

  /* =========================================================
     COLLISION & TILE HELPERS
  ========================================================= */
  function tileAt(col, row) {
    if (!game.world) return '.';
    if (col < 0 || col >= game.world.cfg.width) return '#';
    if (row < 0) return '.';
    if (row >= ROWS) return '.';
    return game.world.grid[row][col];
  }

  function isSolidTile(ch) {
    return ch === '#' || ch === 'B' || ch === '?' || ch === '*' || ch === '=' || ch === '>' || ch === '<';
  }

  function rectOverlap(ax, ay, aw, ah, bx, by, bw, bh) {
    return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
  }

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  function spawnParticles(x, y, color, count = 10, speed = 150) {
    const finalCount = prefersReducedMotion() ? Math.min(count, 3) : count;
    for (let i = 0; i < finalCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.3 + Math.random() * 0.7) * speed;
      game.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 45,
        size: 3 + Math.random() * 4,
        color,
        life: 0.35 + Math.random() * 0.35,
        maxLife: 0.7
      });
    }
  }

  function spawnPopup(x, y, text, color) {
    game.popups.push({
      x,
      y,
      text,
      color,
      life: 1.15,
      maxLife: 1.15
    });
  }

  function spawnConfetti(x, y, count = 65) {
    const finalCount = prefersReducedMotion() ? Math.min(count, 16) : count;
    const colors = ['#22c55e', '#38bdf8', '#facc15', '#f97316', '#f43f5e', '#ffffff'];
    for (let i = 0; i < finalCount; i++) {
      game.confetti.push({
        x: x + (Math.random() - 0.5) * 160,
        y: y - Math.random() * 140,
        vx: (Math.random() - 0.5) * 260,
        vy: -120 - Math.random() * 240,
        w: 6 + Math.random() * 5,
        h: 4 + Math.random() * 4,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 10,
        color: colors[i % colors.length],
        life: 3.2
      });
    }
  }

  /* =========================================================
     PHYSICS & GAMEPLAY UPDATE (FIXED TIMESTEP)
  ========================================================= */
  function updateGhosts(dt) {
    if (!game.mp.active || !game.mp.ghosts) return;
    const lerp = Math.min(1, dt * 16);
    for (let i = 0; i < game.mp.ghosts.length; i++) {
      const g = game.mp.ghosts[i];
      if (g.renderX === undefined) {
        g.renderX = g.x;
        g.renderY = g.y;
      } else {
        const dx = g.x - g.renderX;
        const dy = g.y - g.renderY;
        if (Math.abs(dx) > 180 || Math.abs(dy) > 180) {
          g.renderX = g.x;
          g.renderY = g.y;
        } else {
          g.renderX += dx * lerp;
          g.renderY += dy * lerp;
        }
      }
      if (Math.abs(g.vx) > 15 && g.onGround) {
        g.animTime = (g.animTime || 0) + dt * (Math.abs(g.vx) / 140);
      } else if (!g.onGround) {
        g.animTime = (g.animTime || 0) + dt * 2;
      }
    }
  }

  function updateFixed(dt) {
    if (game.mp.active) {
      updateGhosts(dt);
    }
    if (game.mode !== 'playing') return;

    if (game.hitStop > 0) {
      game.hitStop -= dt;
      return;
    }

    if (game.shakeTimer > 0) game.shakeTimer = Math.max(0, game.shakeTimer - dt);
    if (game.collectStreakTimer > 0) {
      game.collectStreakTimer = Math.max(0, game.collectStreakTimer - dt);
      if (game.collectStreakTimer === 0) game.collectStreak = 0;
    }

    // Clear animation before opening quarterly report (or victory for Daily Challenge)
    if (game.levelClearedFlag) {
      game.clearAnimTimer -= dt;
      updateParticlesAndPopups(dt);
      if (game.clearAnimTimer <= 0) {
        if (game.daily.active) {
          openVictoryScreen();
        } else {
          openQuarterlyReport();
        }
      }
      return;
    }

    // Victory delay after ringing Exchange Bell
    if (game.bellRung) {
      game.victoryDelay -= dt;
      updateParticlesAndPopups(dt);
      updateConfetti(dt);
      if (game.victoryDelay <= 0) {
        openVictoryScreen();
      }
      return;
    }

    game.levelTime += dt;

    // 1) Update moving platforms first & carry player if standing on them
    updatePlatforms(dt);

    // 2) Player movement, physics, tile collision (skip when spectating in MP)
    if (!(game.mp.active && (game.mp.eliminated || game.mp.finished))) {
      updatePlayer(dt);
      if (!game.mp.active) {
        recordSoloGhostSample(false);
      }
    }

    // 3) Bump blocks animation
    for (let i = game.bumpBlocks.length - 1; i >= 0; i--) {
      const bb = game.bumpBlocks[i];
      bb.timer += dt;
      if (bb.timer >= 0.16) game.bumpBlocks.splice(i, 1);
    }

    // 4) Arena respawning ?-box in Level 4
    if (game.boss && game.boss.active && game.boss.alive) {
      const arenaBox = game.world.blocks.find((b) => b.isArenaRespawn);
      if (arenaBox && arenaBox.used && !game.player.hasSuit) {
        game.arenaBoxTimer += dt;
        if (game.arenaBoxTimer >= 8.5) {
          arenaBox.used = false;
          game.arenaBoxTimer = 0;
          spawnParticles(arenaBox.col * TILE + 18, arenaBox.row * TILE + 18, '#38bdf8', 10, 120);
        }
      }
    }

    // 5) Power-ups & Collectibles
    updatePowerups(dt);
    updateItems(dt);

    // 6) Enemies, Hazards, Projectiles & Boss
    updateEnemies(dt);
    updateHazards(dt);
    updateProjectiles(dt);
    if (game.boss) updateBoss(dt);

    // 7) Checkpoint, Goal Flag or Exchange Bell
    checkObjectives(dt);

    // 8) Visual FX & Camera
    updateParticlesAndPopups(dt);
    updateConfetti(dt);
    updateCamera(dt);
  }

  function updatePlatforms(dt) {
    const p = game.player;
    for (const plat of game.world.platforms) {
      plat.prevX = plat.x;
      plat.prevY = plat.y;

      if (plat.vx) {
        plat.x += plat.vx * dt;
        if (plat.x < plat.minX) { plat.x = plat.minX; plat.vx = Math.abs(plat.vx); }
        if (plat.x + plat.w > plat.maxX) { plat.x = plat.maxX - plat.w; plat.vx = -Math.abs(plat.vx); }
      }
      if (plat.vy) {
        plat.y += plat.vy * dt;
        if (plat.y < plat.minY) { plat.y = plat.minY; plat.vy = Math.abs(plat.vy); }
        if (plat.y > plat.maxY) { plat.y = plat.maxY; plat.vy = -Math.abs(plat.vy); }
      }

      const dx = plat.x - plat.prevX;
      const dy = plat.y - plat.prevY;

      // Carry player if standing directly on top of platform
      if (!p.dead && p.vy >= 0) {
        const feetY = p.y + p.h;
        const onHoriz = p.x + p.w > plat.x + 2 && p.x < plat.x + plat.w - 2;
        if (onHoriz && Math.abs(feetY - plat.prevY) <= 5) {
          p.x += dx;
          p.y = plat.y - p.h;
          p.onGround = true;
        }
      }
    }
  }

  function updatePlayer(dt) {
    const p = game.player;
    if (p.dead) return;

    const moveLeft = keys.left || touchKeys.left;
    const moveRight = keys.right || touchKeys.right;
    const jumpHeld = keys.jump || touchKeys.jump;

    if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);
    if (p.boostTimer > 0) {
      p.boostTimer = Math.max(0, p.boostTimer - dt);
      if (Math.random() < 0.45) {
        spawnParticles(p.x + p.w / 2, p.y + p.h / 2, Math.random() < 0.5 ? '#fde047' : '#38bdf8', 1, 70);
      }
      updateHUD();
    }

    // Conveyor push when grounded
    let conveyorPush = 0;
    if (p.onGround) {
      const footRow = Math.floor((p.y + p.h + 2) / TILE);
      const midCol = Math.floor((p.x + p.w / 2) / TILE);
      const under = tileAt(midCol, footRow);
      if (under === '>') conveyorPush = 92;
      if (under === '<') conveyorPush = -92;
    }

    const baseMaxSpd = p.boostTimer > 0 ? BOOST_SPEED : MAX_SPEED;
    const dailyTurbo = game.daily && game.daily.active && game.daily.mutator && game.daily.mutator.id === 'turbo' ? 1.18 : 1.0;
    const maxSpd = baseMaxSpd * (getActiveMarketEvent().speedMultiplier || 1.0) * dailyTurbo;
    const accel = p.onGround ? MOVE_ACCEL : AIR_ACCEL;

    if (moveLeft && !moveRight) {
      if (p.vx > 60 && p.onGround && Math.random() < 0.45) {
        spawnParticles(p.x + p.w / 2, p.y + p.h - 2, '#cbd5e1', 1, 45);
      }
      p.vx -= accel * dt;
      p.facing = -1;
    } else if (moveRight && !moveLeft) {
      if (p.vx < -60 && p.onGround && Math.random() < 0.45) {
        spawnParticles(p.x + p.w / 2, p.y + p.h - 2, '#cbd5e1', 1, 45);
      }
      p.vx += accel * dt;
      p.facing = 1;
    } else {
      // Friction
      const decel = (p.onGround ? FRICTION : FRICTION * 0.35) * dt;
      if (Math.abs(p.vx) <= decel) p.vx = 0;
      else p.vx -= Math.sign(p.vx) * decel;
    }

    p.vx = clamp(p.vx, -maxSpd, maxSpd);

    // Coyote & Jump Buffer
    if (p.onGround) p.coyoteTimer = 0.10;
    else p.coyoteTimer = Math.max(0, p.coyoteTimer - dt);

    if (keys.jumpPressed) {
      p.jumpBuffer = 0.11;
      keys.jumpPressed = false;
    } else {
      p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);
    }

    if (p.jumpBuffer > 0 && p.coyoteTimer > 0) {
      p.vy = JUMP_VEL;
      p.onGround = false;
      p.coyoteTimer = 0;
      p.jumpBuffer = 0;
      p.stompCombo = 0;
      SFX.jump();
      spawnParticles(p.x + p.w / 2, p.y + p.h, '#e2e8f0', 5, 75);
    }

    // Variable jump height cut
    if (!jumpHeld && p.vy < -210) {
      p.vy *= 0.84;
    }

    // Gravity
    const dailyGrav = game.daily && game.daily.active && game.daily.mutator && game.daily.mutator.id === 'low_gravity' ? 0.78 : 1.0;
    p.vy = Math.min(MAX_FALL, p.vy + GRAVITY * dailyGrav * dt);

    // Move X + Solid Tile Collision
    const totalVx = p.vx + conveyorPush;
    const moveDx = totalVx * dt;
    p.x += moveDx;

    // Arena lock bounds in Level 4
    const minBoundX = game.bossArenaLocked ? game.world.cfg.bossArenaStartCol * TILE : 0;
    const maxBoundX = game.world.widthPx - TILE - p.w;
    if (p.x < minBoundX) { p.x = minBoundX; if (p.vx < 0) p.vx = 0; }
    if (p.x > maxBoundX) { p.x = maxBoundX; if (p.vx > 0) p.vx = 0; }

    resolveHorizontalTiles(p, moveDx);

    // Move Y + Solid Tile & Platform Collision
    const prevBottom = p.y + p.h;
    p.y += p.vy * dt;
    p.onGround = false;

    resolveVerticalTiles(p, prevBottom);
    resolveVerticalPlatforms(p, prevBottom);

    if (p.onGround) p.stompCombo = 0;

    // Animation timer
    if (Math.abs(p.vx) > 15 && p.onGround) {
      p.animTime += dt * (Math.abs(p.vx) / 140);
    } else if (!p.onGround) {
      p.animTime += dt * 2;
    }

    // Fall into pit
    if (p.y > CANVAS_H + 54) {
      loseLife();
    }
  }

  function resolveHorizontalTiles(ent, moveDx) {
    const leftCol = Math.floor(ent.x / TILE);
    const rightCol = Math.floor((ent.x + ent.w - 0.01) / TILE);
    const topRow = Math.floor((ent.y + 2) / TILE);
    const botRow = Math.floor((ent.y + ent.h - 2) / TILE);

    for (let r = topRow; r <= botRow; r++) {
      for (let c = leftCol; c <= rightCol; c++) {
        if (isSolidTile(tileAt(c, r))) {
          if (moveDx > 0) {
            ent.x = c * TILE - ent.w;
          } else if (moveDx < 0) {
            ent.x = (c + 1) * TILE;
          } else if (ent.x + ent.w / 2 < c * TILE + TILE / 2) {
            ent.x = c * TILE - ent.w;
          } else {
            ent.x = (c + 1) * TILE;
          }
          ent.vx = 0;
        }
      }
    }
  }

  function resolveVerticalTiles(ent, prevBottom) {
    const leftCol = Math.floor((ent.x + 2) / TILE);
    const rightCol = Math.floor((ent.x + ent.w - 2) / TILE);
    const topRow = Math.floor(ent.y / TILE);
    const botRow = Math.floor((ent.y + ent.h - 0.01) / TILE);

    if (ent.vy >= 0) {
      for (let c = leftCol; c <= rightCol; c++) {
        if (isSolidTile(tileAt(c, botRow))) {
          const tileTop = botRow * TILE;
          if (prevBottom <= tileTop + 14) {
            ent.y = tileTop - ent.h;
            ent.vy = 0;
            ent.onGround = true;
            return;
          }
        }
      }
    } else {
      let bestCol = -1;
      let bestOverlap = -1;
      for (let c = leftCol; c <= rightCol; c++) {
        if (isSolidTile(tileAt(c, topRow))) {
          const overlap = Math.min(ent.x + ent.w, (c + 1) * TILE) - Math.max(ent.x, c * TILE);
          if (overlap > bestOverlap) {
            bestOverlap = overlap;
            bestCol = c;
          }
        }
      }
      if (bestCol !== -1) {
        const tileBot = (topRow + 1) * TILE;
        ent.y = tileBot;
        ent.vy = 0;
        if (ent === game.player) {
          hitBlockFromBelow(bestCol, topRow);
        }
      }
    }
  }

  function resolveVerticalPlatforms(p, prevBottom) {
    if (p.vy < 0) return;
    for (const plat of game.world.platforms) {
      const horiz = p.x + p.w > plat.x + 2 && p.x < plat.x + plat.w - 2;
      if (horiz && prevBottom <= plat.y + 12 && p.y + p.h >= plat.y) {
        p.y = plat.y - p.h;
        p.vy = 0;
        p.onGround = true;
      }
    }
  }

  function hitBlockFromBelow(col, row) {
    const ch = tileAt(col, row);
    const bx = col * TILE + TILE / 2;
    const by = row * TILE;

    if (ch === 'B') {
      SFX.bump();
      game.bumpBlocks.push({ col, row, timer: 0 });
      spawnParticles(bx, by + 16, '#94a3b8', 4, 70);
      return;
    }

    const blk = game.world.blocks.find((b) => b.col === col && b.row === row);
    if (!blk || blk.used) {
      SFX.bump();
      return;
    }

    blk.used = true;
    game.bumpBlocks.push({ col, row, timer: 0 });

    if (blk.kind === '*') {
      SFX.powerup();
      game.powerups.push({
        type: 'boost',
        x: col * TILE + 5,
        y: row * TILE - 28,
        w: 26,
        h: 26,
        vx: 88,
        vy: -190
      });
    } else if (blk.kind === '?') {
      if (!game.player.hasSuit) {
        SFX.powerup();
        game.powerups.push({
          type: 'suit',
          x: col * TILE + 5,
          y: row * TILE - 28,
          w: 26,
          h: 26,
          vx: 72,
          vy: -175
        });
      } else if (!game.player.hasShield) {
        SFX.powerup();
        game.powerups.push({
          type: 'shield',
          x: col * TILE + 5,
          y: row * TILE - 28,
          w: 26,
          h: 26,
          vx: 64,
          vy: -170
        });
      } else {
        // Already has Reinraum-Anzug & Schutzschild: award Patent Star + Stock jump!
        SFX.patent();
        addScore(350, { gold: true });
        game.itemsCollected += 1;
        game.levelItems += 1;
        adjustStock(3.50, bx, by - 14, 'PATENT!', { gold: true });
        spawnParticles(bx, by - 10, '#fde047', 12, 140);
      }
    }
  }

  function updatePowerups(dt) {
    const p = game.player;
    for (let i = game.powerups.length - 1; i >= 0; i--) {
      const pu = game.powerups[i];
      pu.vy = Math.min(MAX_FALL, pu.vy + GRAVITY * 0.85 * dt);
      pu.x += pu.vx * dt;

      // Wall bounce
      const leftC = Math.floor(pu.x / TILE);
      const rightC = Math.floor((pu.x + pu.w) / TILE);
      const midR = Math.floor((pu.y + pu.h / 2) / TILE);
      if (pu.vx > 0 && isSolidTile(tileAt(rightC, midR))) {
        pu.x = rightC * TILE - pu.w;
        pu.vx = -Math.abs(pu.vx);
      } else if (pu.vx < 0 && isSolidTile(tileAt(leftC, midR))) {
        pu.x = (leftC + 1) * TILE;
        pu.vx = Math.abs(pu.vx);
      }

      const prevB = pu.y + pu.h;
      pu.y += pu.vy * dt;
      const botR = Math.floor((pu.y + pu.h) / TILE);
      const lc = Math.floor((pu.x + 2) / TILE);
      const rc = Math.floor((pu.x + pu.w - 2) / TILE);
      if (pu.vy >= 0 && (isSolidTile(tileAt(lc, botR)) || isSolidTile(tileAt(rc, botR)))) {
        if (prevB <= botR * TILE + 12) {
          pu.y = botR * TILE - pu.h;
          pu.vy = pu.type === 'boost' ? -270 : 0;
        }
      }

      if (pu.y > CANVAS_H + 60) {
        game.powerups.splice(i, 1);
        continue;
      }

      if (rectOverlap(p.x, p.y, p.w, p.h, pu.x, pu.y, pu.w, pu.h)) {
        if (pu.type === 'suit') {
          if (!p.hasSuit) {
            const oldBottom = p.y + p.h;
            p.hasSuit = true;
            p.h = 44;
            p.y = oldBottom - p.h;
          }
          addScore(300);
          adjustStock(2.50, pu.x, pu.y, 'REINRAUM-ANZUG!');
          SFX.powerup();
          spawnParticles(p.x + p.w / 2, p.y + p.h / 2, '#38bdf8', 14, 150);
        } else if (pu.type === 'shield') {
          p.hasShield = true;
          addScore(250);
          adjustStock(2.00, pu.x, pu.y, 'SCHUTZSCHILD!');
          SFX.powerup();
          spawnParticles(p.x + p.w / 2, p.y + p.h / 2, '#22d3ee', 16, 150);
        } else if (pu.type === 'boost') {
          p.boostTimer = 9.0;
          addScore(500);
          adjustStock(4.00, pu.x, pu.y, 'HYBRID BOOST!');
          SFX.boostChime();
          spawnParticles(p.x + p.w / 2, p.y + p.h / 2, '#fde047', 18, 170);
        }
        game.powerups.splice(i, 1);
        updateHUD();
      }
    }
  }

  function updateItems(dt) {
    const p = game.player;
    const isBullrun = getActiveMarketEvent().id === 'bullrun';
    for (const it of game.world.items) {
      if (it.collected) continue;
      it.bobOffset += dt * 3.5;
      if (rectOverlap(p.x, p.y, p.w, p.h, it.x - 11, it.y - 11, 22, 22)) {
        it.collected = true;
        game.itemsCollected += 1;
        game.levelItems += 1;
        game.collectStreak = game.collectStreakTimer > 0 ? game.collectStreak + 1 : 1;
        game.collectStreakTimer = 1.8;
        if (it.type === 'wafer' || it.type === 'silicon') {
          addScore(100, { gold: true });
          adjustStock(0.40, it.x, it.y - 10, isBullrun ? 'BULL!' : undefined, { gold: true });
          SFX.collect();
          spawnParticles(it.x, it.y, isBullrun ? '#fde047' : '#38bdf8', isBullrun ? 10 : 7, 95);
        } else if (it.type === 'gear') {
          addScore(150, { gold: true });
          adjustStock(0.60, it.x, it.y - 10, isBullrun ? 'BULL!' : undefined, { gold: true });
          SFX.collect();
          spawnParticles(it.x, it.y, isBullrun ? '#fde047' : '#fb923c', isBullrun ? 10 : 7, 95);
        } else if (it.type === 'star') {
          addScore(400, { gold: true });
          adjustStock(3.50, it.x, it.y - 12, 'PATENT!', { gold: true });
          SFX.patent();
          spawnParticles(it.x, it.y, '#fde047', isBullrun ? 18 : 14, 140);
        }
        if (game.collectStreak >= 3) {
          spawnPopup(it.x, it.y - 26, `SERIE ×${game.collectStreak}!`, game.collectStreak >= 6 ? '#facc15' : '#38bdf8');
          spawnParticles(it.x, it.y, '#fde047', Math.min(10, 4 + game.collectStreak), 125);
        }
      }
    }
  }

  function updateEnemies(dt) {
    const p = game.player;
    const prevPlayerBottom = p.y + p.h - p.vy * dt;
    const enemySpeedMul = getActiveMarketEvent().enemySpeedMultiplier || 1.0;

    for (const e of game.world.enemies) {
      if (!e.alive) {
        if (e.squishTimer > 0) e.squishTimer -= dt;
        continue;
      }

      // Only activate enemies reasonably close to camera
      if (Math.abs(e.x - p.x) > CANVAS_W * 1.35) continue;

      e.timer += dt;

      if (e.type === 'dust') {
        e.x += e.vx * enemySpeedMul * dt;
        e.y = e.baseY + Math.sin(e.timer * 3.2) * 18;
        const aheadCol = Math.floor((e.vx > 0 ? e.x + e.w + 2 : e.x - 2) / TILE);
        const midR = Math.floor((e.y + e.h / 2) / TILE);
        if (isSolidTile(tileAt(aheadCol, midR)) || e.x < TILE || e.x > game.world.widthPx - 2 * TILE) {
          e.vx = -e.vx;
        }
      } else {
        // Grounded patrol enemies
        e.vy = Math.min(MAX_FALL, e.vy + GRAVITY * dt);
        e.x += e.vx * enemySpeedMul * dt;

        // Horizontal wall check
        const leftC = Math.floor(e.x / TILE);
        const rightC = Math.floor((e.x + e.w) / TILE);
        const midR = Math.floor((e.y + e.h * 0.5) / TILE);
        if (e.vx < 0 && isSolidTile(tileAt(leftC, midR))) {
          e.x = (leftC + 1) * TILE;
          e.vx = Math.abs(e.vx);
        } else if (e.vx > 0 && isSolidTile(tileAt(rightC, midR))) {
          e.x = rightC * TILE - e.w;
          e.vx = -Math.abs(e.vx);
        }

        // Ledge check: turn around before walking into pit
        const probeX = e.vx < 0 ? e.x - 2 : e.x + e.w + 2;
        const probeCol = Math.floor(probeX / TILE);
        const underRow = Math.floor((e.y + e.h + 4) / TILE);
        if (!isSolidTile(tileAt(probeCol, underRow))) {
          e.vx = -e.vx;
        }

        // Vertical floor collision
        e.y += e.vy * dt;
        const botR = Math.floor((e.y + e.h) / TILE);
        const lc = Math.floor((e.x + 3) / TILE);
        const rc = Math.floor((e.x + e.w - 3) / TILE);
        if (e.vy >= 0 && (isSolidTile(tileAt(lc, botR)) || isSolidTile(tileAt(rc, botR)))) {
          e.y = botR * TILE - e.h;
          e.vy = e.type === 'gear' ? -210 : 0; // Gears bounce rhythmically!
        }

        // Welder periodic spark projectile
        if (e.type === 'welder') {
          const cycle = e.timer % 2.8;
          if (cycle > 2.25 && cycle - dt <= 2.25 && Math.abs(e.x - p.x) < 420) {
            const dir = Math.sign(e.vx) || -1;
            game.projectiles.push({
              type: 'spark',
              x: e.x + (dir > 0 ? e.w : -8),
              y: e.y + 12,
              w: 10,
              h: 8,
              vx: dir * 210,
              vy: 0,
              life: 0.65
            });
          }
        }
      }

      e.dir = Math.sign(e.vx) || e.dir;

      // Player interaction
      if (!p.dead && rectOverlap(p.x + 2, p.y + 2, p.w - 4, p.h - 4, e.x, e.y, e.w, e.h)) {
        if (p.boostTimer > 0) {
          defeatEnemy(e, true);
        } else if (e.stompable && p.vy > 0 && prevPlayerBottom <= e.y + e.h * 0.65) {
          defeatEnemy(e, false);
          const jumpHeld = keys.jump || touchKeys.jump;
          p.vy = jumpHeld ? -510 : -365;
          p.onGround = false;
        } else {
          damagePlayer();
        }
      }
    }
  }

  function defeatEnemy(e, byBoost) {
    e.alive = false;
    e.squishTimer = byBoost ? 0 : 0.35;
    game.enemiesDefeated += 1;
    game.levelKills += 1;
    if (!byBoost) game.player.stompCombo += 1;
    const mult = byBoost ? 1 : Math.min(3, game.player.stompCombo);
    const gain = Number((1.25 * mult).toFixed(2));
    addScore(200 * mult);
    game.hitStop = 0.032;
    SFX.stomp();
    const label = mult > 1 ? `${mult}x!` : '';
    adjustStock(gain, e.x + e.w / 2, e.y - 6, label);
    spawnParticles(e.x + e.w / 2, e.y + e.h / 2, '#f97316', 12, 140);
  }

  function updateHazards(dt) {
    const p = game.player;
    const hazMul = getActiveMarketEvent().hazardSpeedMultiplier || 1.0;
    const hdt = dt * hazMul;
    for (const h of game.world.hazards) {
      if (h.type === 'rock') {
        if (h.state === 'hanging') {
          if (Math.abs((p.x + p.w / 2) - (h.x + h.w / 2)) < h.triggerDist && p.x < h.x + 120) {
            h.state = 'shaking';
            h.timer = 0.52;
          }
        } else if (h.state === 'shaking') {
          h.timer -= hdt;
          if (Math.random() < 0.35) spawnParticles(h.x + h.w / 2, h.y + h.h, '#94a3b8', 1, 40);
          if (h.timer <= 0) {
            h.state = 'falling';
            h.vy = 40;
          }
        } else if (h.state === 'falling') {
          h.vy = Math.min(620, h.vy + 1150 * hdt);
          h.y += h.vy * hdt;
          if (!p.dead && p.boostTimer <= 0 && rectOverlap(p.x + 3, p.y + 3, p.w - 6, p.h - 6, h.x + 2, h.y + 2, h.w - 4, h.h - 4)) {
            damagePlayer();
            h.state = 'broken';
            spawnParticles(h.x + h.w / 2, h.y + h.h / 2, '#64748b', 12, 140);
            continue;
          }
          const botR = Math.floor((h.y + h.h) / TILE);
          const midC = Math.floor((h.x + h.w / 2) / TILE);
          if (isSolidTile(tileAt(midC, botR)) || h.y > CANVAS_H) {
            h.state = 'broken';
            spawnParticles(h.x + h.w / 2, h.y + h.h, '#64748b', 12, 130);
          }
        }
      } else if (h.type === 'steam') {
        h.timer = (h.timer + hdt) % 3.0;
        const active = h.timer >= 2.0;
        if (active && !p.dead && p.boostTimer <= 0) {
          if (rectOverlap(p.x + 3, p.y + 3, p.w - 6, p.h - 6, h.x + 4, h.y - h.activeHeight, h.w - 8, h.activeHeight)) {
            damagePlayer();
          }
        }
      } else if (h.type === 'arm') {
        h.timer += hdt;
        h.angle = Math.sin(h.timer * 2.1) * 1.15;
        const tipX = h.pivotX + Math.sin(h.angle) * h.length;
        const tipY = h.pivotY - Math.cos(h.angle) * h.length;
        if (!p.dead && p.boostTimer <= 0) {
          if (rectOverlap(p.x + 3, p.y + 3, p.w - 6, p.h - 6, tipX - 11, tipY - 11, 22, 22)) {
            damagePlayer();
          }
        }
      } else if (h.type === 'laser') {
        h.timer = (h.timer + hdt) % 3.0;
        const active = h.timer >= 1.95;
        if (active && !p.dead && p.boostTimer <= 0) {
          if (rectOverlap(p.x + 3, p.y + 3, p.w - 6, p.h - 6, h.x, h.y, h.w, h.h)) {
            damagePlayer();
          }
        }
      }
    }
  }

  function updateProjectiles(dt) {
    const p = game.player;
    for (let i = game.projectiles.length - 1; i >= 0; i--) {
      const pr = game.projectiles[i];
      pr.life -= dt;
      if (pr.type === 'rainWarn') {
        if (pr.life <= 0) {
          game.projectiles.push({
            type: 'redCandle',
            x: pr.x - 7,
            y: 12,
            w: 14,
            h: 26,
            vx: 0,
            vy: 340,
            life: 2.5
          });
          game.projectiles.splice(i, 1);
        }
        continue;
      }

      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;

      if (pr.life <= 0 || pr.y > CANVAS_H + 20) {
        game.projectiles.splice(i, 1);
        continue;
      }

      if (!p.dead && p.boostTimer <= 0 && rectOverlap(p.x + 2, p.y + 2, p.w - 4, p.h - 4, pr.x, pr.y, pr.w, pr.h)) {
        damagePlayer();
        spawnParticles(pr.x + pr.w / 2, pr.y + pr.h / 2, '#ef4444', 8, 120);
        game.projectiles.splice(i, 1);
      }
    }
  }

  function updateBoss(dt) {
    const b = game.boss;
    const p = game.player;
    if (!b || !b.alive) return;

    const arenaMinX = game.world.cfg.bossArenaStartCol * TILE;
    const arenaMaxX = game.world.widthPx - TILE - b.w;

    if (!b.active) {
      if (p.x >= (game.world.cfg.bossArenaStartCol + 1.2) * TILE) {
        b.active = true;
        game.bossArenaLocked = true;
        document.getElementById('bossBarStrip').classList.add('active');
        updateBossBar();
        spawnPopup(b.x, b.y - 18, 'BÄRENMARKT-BOSS!', '#f87171');
      }
      return;
    }

    if (b.invuln > 0) b.invuln = Math.max(0, b.invuln - dt);
    b.animTime += dt;
    const ev = getActiveMarketEvent();
    const riskMul = ev.riskMultiplier > 1 ? ev.riskMultiplier : 1.0;

    const enraged = b.hp <= 2;
    const targetSpeed = (enraged ? 135 : 95) * (ev.enemySpeedMultiplier || 1.0);
    if (Math.abs(b.vx) !== targetSpeed) {
      b.vx = (Math.sign(b.vx) || -1) * targetSpeed;
    }

    b.vy = Math.min(MAX_FALL, b.vy + GRAVITY * dt);
    b.x += b.vx * dt;
    if (b.x < arenaMinX + TILE) { b.x = arenaMinX + TILE; b.vx = Math.abs(b.vx); }
    if (b.x > arenaMaxX - 10) { b.x = arenaMaxX - 10; b.vx = -Math.abs(b.vx); }
    b.facing = p.x < b.x ? -1 : 1;

    b.y += b.vy * dt;
    const floorY = 12 * TILE - b.h;
    if (b.y >= floorY) {
      b.y = floorY;
      b.vy = 0;
    }

    // Jump attack
    b.jumpTimer -= dt * riskMul;
    if (b.jumpTimer <= 0 && b.y >= floorY - 1) {
      b.vy = enraged ? -520 : -440;
      b.jumpTimer = enraged ? 1.85 : 2.7;
    }

    // Throw red short-candle toward player
    b.throwTimer -= dt * riskMul;
    if (b.throwTimer <= 0) {
      b.throwTimer = enraged ? 1.55 : 2.15;
      const dir = p.x < b.x ? -1 : 1;
      game.projectiles.push({
        type: 'redCandle',
        x: b.x + (dir > 0 ? b.w : -14),
        y: b.y + 22,
        w: 22,
        h: 12,
        vx: dir * (enraged ? 245 : 200) * riskMul,
        vy: 0,
        life: 3.0
      });
    }

    // Phase 2: falling short candles with warning arrows
    if (enraged) {
      b.candleRainTimer -= dt * riskMul;
      if (b.candleRainTimer <= 0) {
        b.candleRainTimer = 2.6;
        for (let k = 0; k < 2; k++) {
          const rx = arenaMinX + TILE * 2 + Math.random() * (arenaMaxX - arenaMinX - TILE * 3);
          game.projectiles.push({
            type: 'rainWarn',
            x: rx,
            y: 26,
            w: 16,
            h: 16,
            vx: 0,
            vy: 0,
            life: 0.72
          });
        }
      }
    }

    // Player vs Boss collision
    const prevPlayerBottom = p.y + p.h - p.vy * dt;
    if (!p.dead && rectOverlap(p.x + 2, p.y + 2, p.w - 4, p.h - 4, b.x + 4, b.y + 4, b.w - 8, b.h - 8)) {
      if (b.invuln <= 0 && ((p.vy > 0 && prevPlayerBottom <= b.y + b.h * 0.55) || p.boostTimer > 0)) {
        b.hp -= 1;
        b.invuln = 0.85;
        p.vy = -470;
        p.onGround = false;
        game.hitStop = 0.055;
        game.shakeTimer = 0.25;
        game.shakeMag = 6;
        SFX.bossHit();
        addScore(800);
        adjustStock(8.00, b.x + b.w / 2, b.y - 10, 'SHORT SQUEEZE!');
        spawnParticles(b.x + b.w / 2, b.y + 12, '#4ade80', 18, 180);
        updateBossBar();

        if (b.hp <= 0) {
          b.alive = false;
          game.enemiesDefeated += 1;
          game.levelKills += 1;
          document.getElementById('bossBarStrip').classList.remove('active');
          game.bellSpawned = true;
          game.projectiles = [];
          spawnParticles(b.x + b.w / 2, b.y + b.h / 2, '#22c55e', 35, 240);
          spawnPopup(b.x + b.w / 2, b.y - 24, 'BÄRENMARKT BESIEGT!', '#fde047');
        }
      } else if (b.invuln <= 0 && p.boostTimer <= 0) {
        damagePlayer();
      }
    }
  }

  function updateBossBar() {
    if (!game.boss) return;
    const pct = Math.max(0, (game.boss.hp / game.boss.maxHp) * 100);
    document.getElementById('bossHpFill').style.width = pct + '%';
    document.getElementById('bossHpText').textContent = `${Math.max(0, game.boss.hp)} / ${game.boss.maxHp} HP`;
  }

  function checkObjectives() {
    const p = game.player;
    if (p.dead) return;

    // Checkpoint
    const cp = game.world.checkpoint;
    if (!cp.activated && p.x + p.w > cp.x && p.x < cp.x + TILE) {
      cp.activated = true;
      SFX.checkpoint();
      addScore(300);
      adjustStock(3.00, cp.x + 18, cp.y - 68, 'CHECKPOINT!');
      spawnParticles(cp.x + 18, cp.y - 40, '#22c55e', 16, 140);
    }

    if (game.mp.active) {
      const g = game.world.goal;
      if (!game.mp.finished && !game.mp.eliminated && p.x + p.w >= g.x + 6) {
        game.mp.finished = true;
        p.vx = 0;
        SFX.levelClear();
        adjustStock(15.0, g.x, g.y - 90, 'ZIEL! +15,00 €');
        spawnConfetti(g.x, g.y - 120, 65);
        if (typeof game.mp.handlers.onFinish === 'function') {
          game.mp.handlers.onFinish(getPlayerSnapshot());
        }
      }
      return;
    }

    // Daily Challenge: seeded track always finishes at the flagpole goal
    if (game.daily.active) {
      const g = game.world.goal;
      if (g && p.x + p.w >= g.x + 6 && !game.levelClearedFlag) {
        game.levelClearedFlag = true;
        game.clearAnimTimer = 1.05;
        const timeBonus = Math.max(0, Math.round((game.world.cfg.parTime - game.levelTime) * 25));
        addScore(1500 + timeBonus);
        adjustStock(15.0, g.x, g.y - 90, 'DAILY ZIEL!');
        SFX.levelClear();
        spawnConfetti(g.x, g.y - 120, 75);
      }
      return;
    }

    // Levels 1-3: Goal Flagpole
    if (game.levelIndex < 3) {
      const g = game.world.goal;
      if (p.x + p.w >= g.x + 6) {
        recordSoloGhostSample(true);
        game.levelClearedFlag = true;
        game.clearAnimTimer = 1.05;
        SFX.levelClear();
        spawnConfetti(g.x, g.y - 120, 45);
      }
    } else if (game.bellSpawned && !game.bellRung) {
      // Level 4: Golden Exchange Bell at center-right of arena
      const bellX = 111 * TILE;
      const bellY = 12 * TILE - 76;
      if (rectOverlap(p.x, p.y, p.w, p.h, bellX - 24, bellY - 24, 48, 56)) {
        recordSoloGhostSample(true);
        game.bellRung = true;
        game.victoryDelay = 1.65;
        SFX.exchangeBell();
        const timeBonus = Math.max(4, Math.round((game.world.cfg.parTime - game.levelTime) * 0.25));
        const totalRally = game.world.cfg.milestoneBonus + timeBonus;
        addScore(2500 + timeBonus * 40);
        adjustStock(totalRally, bellX, bellY - 20, 'ALLZEITHOCH!');
        game.candles.push({
          o: game.levelStartPrice,
          h: game.stockPrice + 6,
          l: Math.max(getMinPrice(), game.levelStartPrice - 3),
          c: game.stockPrice,
          label: 'Q4 ATH'
        });
        saveRecords();
        spawnConfetti(bellX, bellY, 90);
      }
    }
  }

  function damagePlayer() {
    const p = game.player;
    if (p.invulnTimer > 0 || p.boostTimer > 0 || p.dead) return;

    SFX.damage();
    game.shakeTimer = 0.22;
    game.shakeMag = 5;
    game.hitStop = 0.045;

    if (p.hasShield) {
      p.hasShield = false;
      p.invulnTimer = 1.6;
      p.vy = -240;
      spawnParticles(p.x + p.w / 2, p.y + p.h / 2, '#22d3ee', 18, 150);
      adjustStock(0, p.x + p.w / 2, p.y - 12, 'SCHILD ABGEWEHRT!');
      updateHUD();
    } else if (p.hasSuit) {
      p.hasSuit = false;
      const oldBottom = p.y + p.h;
      p.h = 32;
      p.y = oldBottom - p.h;
      p.invulnTimer = 1.8;
      p.vy = -280;
      adjustStock(-4.50, p.x + p.w / 2, p.y - 10, 'DIP!');
      spawnParticles(p.x + p.w / 2, p.y + p.h / 2, '#38bdf8', 12, 130);
      updateHUD();
    } else {
      loseLife();
    }
  }

  function loseLife() {
    const p = game.player;
    if (p.dead) return;
    if (game.respawnTimer) {
      clearTimeout(game.respawnTimer);
      game.respawnTimer = null;
    }
    if (!game.mp.active) {
      recordSoloGhostSample(true);
    }
    p.dead = true;
    SFX.damage();

    if (game.mp.active) {
      if (game.mp.mode === 'points_race') {
        game.lives = 99;
        game.score = Math.max(0, game.score - 100);
        adjustStock(-4.00, p.x + p.w / 2, Math.min(CANVAS_H - 40, p.y), 'DIP! RESPAWN');
        updateHUD();
        game.respawnTimer = setTimeout(() => {
          game.respawnTimer = null;
          if (game.mode !== 'playing' || !game.mp.active) return;
          const cp = game.world.checkpoint;
          const rx = cp.activated ? cp.x : game.world.spawnX;
          const ry = cp.activated ? cp.y - 40 : game.world.spawnY;
          game.player = createPlayer(rx, ry, false);
          game.player.invulnTimer = 1.8;
          updateHUD();
        }, 480);
        return;
      }

      game.lives -= 1;
      adjustStock(-8.00, p.x + p.w / 2, Math.min(CANVAS_H - 40, p.y), 'KURS-DIP!');
      updateHUD();
      if (game.lives <= 0) {
        game.mp.eliminated = true;
        spawnPopup(p.x + p.w / 2, Math.min(CANVAS_H - 60, p.y), 'ELIMINIERT!', '#f87171');
        if (typeof game.mp.handlers.onEliminated === 'function') {
          game.mp.handlers.onEliminated(getPlayerSnapshot());
        }
      } else {
        game.respawnTimer = setTimeout(() => {
          game.respawnTimer = null;
          if (game.mode !== 'playing' || !game.mp.active || game.mp.eliminated) return;
          const cp = game.world.checkpoint;
          const rx = cp.activated ? cp.x : game.world.spawnX;
          const ry = cp.activated ? cp.y - 40 : game.world.spawnY;
          game.player = createPlayer(rx, ry, false);
          game.player.invulnTimer = 1.8;
          updateHUD();
        }, 520);
      }
      return;
    }

    game.lives -= 1;
    adjustStock(-8.00, p.x + p.w / 2, Math.min(CANVAS_H - 40, p.y), 'KURS-DIP!');
    updateHUD();

    if (game.lives <= 0) {
      game.respawnTimer = setTimeout(() => {
        game.respawnTimer = null;
        if (game.mode === 'playing') openGameOver();
      }, 450);
    } else {
      game.respawnTimer = setTimeout(() => {
        game.respawnTimer = null;
        if (game.mode !== 'playing') return;
        const cp = game.world.checkpoint;
        const rx = cp.activated ? cp.x : game.world.spawnX;
        const ry = cp.activated ? cp.y - 40 : game.world.spawnY;
        game.player = createPlayer(rx, ry, false);
        game.player.invulnTimer = 1.8;
        // Reset boss slightly if died in arena
        if (game.boss && game.boss.active && game.boss.alive) {
          game.boss.x = game.world.cfg.bossCol * TILE;
          game.boss.y = 12 * TILE - game.boss.h;
          game.projectiles = [];
        }
        updateHUD();
      }, 520);
    }
  }

  function updateParticlesAndPopups(dt) {
    for (let i = game.particles.length - 1; i >= 0; i--) {
      const pt = game.particles[i];
      pt.vy += 420 * dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.life -= dt;
      if (pt.life <= 0) game.particles.splice(i, 1);
    }
    for (let i = game.popups.length - 1; i >= 0; i--) {
      const pp = game.popups[i];
      pp.y -= 34 * dt;
      pp.life -= dt;
      if (pp.life <= 0) game.popups.splice(i, 1);
    }
  }

  function updateConfetti(dt) {
    for (let i = game.confetti.length - 1; i >= 0; i--) {
      const cf = game.confetti[i];
      cf.vy += 320 * dt;
      cf.x += cf.vx * dt;
      cf.y += cf.vy * dt;
      cf.rot += cf.vrot * dt;
      cf.life -= dt;
      if (cf.life <= 0 || cf.y > CANVAS_H + 30) game.confetti.splice(i, 1);
    }
  }

  function updateCamera(dt) {
    if (game.bossArenaLocked) {
      const target = (game.world.cfg.bossArenaStartCol - 0.3) * TILE;
      game.cameraX += (target - game.cameraX) * Math.min(1, dt * 6);
      return;
    }
    let focusX = game.player ? game.player.x : 0;
    if (game.mp.active && (game.mp.eliminated || game.mp.finished)) {
      const candidates = game.mp.ghosts
        .filter((g) => g.alive && !g.eliminated)
        .sort((a, b) => (b.renderX || b.x) - (a.renderX || a.x));
      if (candidates.length > 0) {
        focusX = candidates[0].renderX !== undefined ? candidates[0].renderX : candidates[0].x;
        game.mp.spectateName = candidates[0].name;
      }
    }
    const target = clamp(focusX - CANVAS_W * 0.36, 0, game.world.widthPx - CANVAS_W);
    game.cameraX += (target - game.cameraX) * Math.min(1, dt * 8);
  }

  /* =========================================================
     OVERLAYS & CANDLESTICK CHARTS
  ========================================================= */
  function setMode(newMode) {
    game.mode = newMode;
    const map = {
      start: 'overlayStart',
      leaderboard: 'overlayLeaderboard',
      paused: 'overlayPause',
      report: 'overlayReport',
      gameover: 'overlayGameOver',
      victory: 'overlayVictory',
      mpjoin: 'overlayMpJoin',
      mplobby: 'overlayLobby',
      mpresults: 'overlayMpResults'
    };
    document.querySelectorAll('.overlay').forEach((el) => el.classList.remove('active'));
    if (map[newMode]) {
      const targetEl = document.getElementById(map[newMode]);
      if (targetEl) targetEl.classList.add('active');
    }
    const liveBoard = document.getElementById('mpLiveBoard');
    if (liveBoard) {
      liveBoard.classList.toggle('active', Boolean(game.mp.active && (newMode === 'playing' || newMode === 'countdown')));
    }
    updateHUD();
  }

  function openQuarterlyReport() {
    const cfg = game.world.cfg;
    const prev = game.stockPrice;
    const timeBonus = Math.max(2, Number(((cfg.parTime - game.levelTime) * 0.16).toFixed(2)));
    const mile = cfg.milestoneBonus;
    const rallyTotal = Number((mile + timeBonus).toFixed(2));
    addScore(1000 + Math.round(timeBonus * 50));

    adjustStock(rallyTotal);
    const nextPrice = game.stockPrice;
    const basePrice = game.runStartPrice || START_PRICE;
    const totalPct = ((nextPrice - basePrice) / basePrice) * 100;

    // Push 3 sub-candles for dramatic animated candlestick chart
    const step1 = Number((prev + rallyTotal * 0.32).toFixed(2));
    const step2 = Number((prev + rallyTotal * 0.68).toFixed(2));
    const newCandles = [
      { o: prev, h: step1 + 2.4, l: Math.max(getMinPrice(), prev - 1.5), c: step1, label: `Q${cfg.id}a` },
      { o: step1, h: step2 + 2.8, l: step1 - 1.2, c: step2, label: `Q${cfg.id}b` },
      { o: step2, h: nextPrice + 3.2, l: step2 - 1.0, c: nextPrice, label: `Q${cfg.id}` }
    ];
    const baseCandles = [...game.candles];
    game.candles.push(...newCandles);
    saveRecords();

    document.getElementById('reportTitle').textContent = cfg.reportTitle;
    document.getElementById('reportSubtitle').textContent = cfg.reportSubtitle;
    document.getElementById('reportBadge').textContent = fmtPct(totalPct) + ' im Lauf';
    document.getElementById('repPrev').textContent = fmtEuro(prev);
    document.getElementById('repMile').textContent = fmtSignedEuro(mile);
    document.getElementById('repTime').textContent = fmtSignedEuro(timeBonus);
    document.getElementById('repItems').textContent = String(game.levelItems);
    document.getElementById('repKills').textContent = String(game.levelKills);
    document.getElementById('repNew').textContent = fmtEuro(nextPrice);
    document.getElementById('reportChartPrice').textContent = fmtEuro(nextPrice);

    setMode('report');
    animateCandlestickChart(reportCtx, reportCanvas, baseCandles, newCandles, true);
  }

  function openGameOver() {
    const wasDaily = game.daily.active;
    const dailyDetail = wasDaily
      ? {
          dateKey: game.daily.dateKey,
          dailyNumber: game.daily.dailyNumber,
          seedLabel: game.daily.seedLabel,
          score: game.score,
          runTimeMs: Math.round(game.levelTime * 1000),
          victory: false,
          skin: game.playerSkin
        }
      : null;
    if (!wasDaily) {
      recordSoloGhostSample(true);
      game.soloGhostReplayCache = buildCompactSoloGhostReplay();
    }
    SFX.gameOver();
    saveRecords();
    document.getElementById('goLevel').textContent = wasDaily
      ? `Daily #${game.daily.dailyNumber} · ${game.daily.dateKey}`
      : `Level ${game.levelIndex + 1} · ${LEVEL_CONFIGS[game.levelIndex].shortName}`;
    document.getElementById('goPeak').textContent = fmtEuro(game.peakPrice);
    document.getElementById('goScore').textContent = String(game.score);
    if (wasDaily) {
      game.daily.active = false;
      syncDailyHudBadge();
    }
    setMode('gameover');
    if (wasDaily) {
      window.dispatchEvent(new CustomEvent('besigame:dailyend', { detail: dailyDetail }));
    } else {
      window.dispatchEvent(new CustomEvent('besigame:soloend', {
        detail: {
          score: game.score,
          stockPrice: game.stockPrice,
          level: game.levelIndex + 1,
          victory: false,
          skin: game.playerSkin
        }
      }));
    }
  }

  function openVictoryScreen() {
    const wasDaily = game.daily.active;
    const dailyDetail = wasDaily
      ? {
          dateKey: game.daily.dateKey,
          dailyNumber: game.daily.dailyNumber,
          seedLabel: game.daily.seedLabel,
          score: game.score,
          runTimeMs: Math.round(game.levelTime * 1000),
          victory: true,
          skin: game.playerSkin
        }
      : null;
    if (!wasDaily) {
      recordSoloGhostSample(true);
      game.soloGhostReplayCache = buildCompactSoloGhostReplay();
    }
    saveRecords();
    const basePrice = game.runStartPrice || START_PRICE;
    const totalPct = ((game.stockPrice - basePrice) / basePrice) * 100;
    const gain = game.stockPrice - basePrice;
    let grade = 'B';
    let verdict = 'Solider Börsenaufstieg – BESI etabliert sich im Markt.';
    if (gain >= 160 && game.lives >= 2) {
      grade = 'S';
      verdict = 'Herausragende Performance – Institutionelle Anleger stürmen die BESI-Aktie!';
    } else if (gain >= 125) {
      grade = 'A';
      verdict = 'Starke Quartalszahlen – Analysten heben das Kursziel massiv an!';
    } else if (gain < 90) {
      grade = 'C';
      verdict = 'Geschafft trotz Turbulenzen – nächste Runde noch mehr Wafer einsammeln!';
    }

    document.getElementById('vicGrade').textContent = grade;
    document.getElementById('vicAthLabel').textContent = wasDaily
      ? `DAILY #${game.daily.dailyNumber}`
      : 'ATH ' + fmtEuro(game.stockPrice);
    const vicStartEl = document.getElementById('vicStartPrice');
    if (vicStartEl) vicStartEl.textContent = fmtEuro(basePrice);
    document.getElementById('vicFinalPrice').textContent = fmtEuro(game.stockPrice);
    document.getElementById('vicReturn').textContent = fmtPct(totalPct);
    document.getElementById('vicScore').textContent = String(game.score);
    document.getElementById('vicTotals').textContent = `${game.itemsCollected} / ${game.enemiesDefeated}`;
    document.getElementById('vicVerdict').textContent = wasDaily
      ? `Tages-Challenge abgeschlossen in ${game.levelTime.toFixed(1).replace('.', ',')} s!`
      : verdict;

    if (wasDaily) {
      if (game.candles.length === 0) {
        game.candles.push({
          o: basePrice,
          h: Math.max(basePrice, game.peakPrice || game.stockPrice),
          l: Math.max(getMinPrice(), Math.min(basePrice, game.stockPrice) - 2),
          c: game.stockPrice,
          label: `D#${game.daily.dailyNumber}`
        });
      }
      game.daily.active = false;
      syncDailyHudBadge();
    }
    setMode('victory');
    if (wasDaily) {
      window.dispatchEvent(new CustomEvent('besigame:dailyend', { detail: dailyDetail }));
    } else {
      window.dispatchEvent(new CustomEvent('besigame:soloend', {
        detail: {
          score: game.score,
          stockPrice: game.stockPrice,
          level: game.levelIndex + 1,
          victory: true,
          skin: game.playerSkin
        }
      }));
    }
    animateCandlestickChart(victoryCtx, victoryCanvas, [], game.candles, false);
  }

  function animateCandlestickChart(cctx, ccanvas, existing, incoming, withSounds) {
    const all = [...existing, ...incoming];
    let step = existing.length;
    drawCandles(cctx, ccanvas, all, step);

    const interval = setInterval(() => {
      if ((withSounds && game.mode !== 'report') || (!withSounds && game.mode !== 'victory')) {
        clearInterval(interval);
        return;
      }
      step += 1;
      if (withSounds && step <= all.length) SFX.candleTick(step - existing.length);
      drawCandles(cctx, ccanvas, all, step);
      if (step >= all.length) clearInterval(interval);
    }, 240);
  }

  function drawCandles(cctx, ccanvas, candles, visibleCount) {
    const w = ccanvas.width;
    const h = ccanvas.height;
    cctx.clearRect(0, 0, w, h);

    // Subtle background grid
    cctx.fillStyle = '#070d1b';
    cctx.fillRect(0, 0, w, h);
    cctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    cctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const gy = (i / 5) * (h - 24) + 8;
      cctx.beginPath();
      cctx.moveTo(42, gy);
      cctx.lineTo(w - 10, gy);
      cctx.stroke();
    }

    if (candles.length === 0) return;
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
    }
    minP = Math.max(0, minP - 6);
    maxP += 8;
    const range = Math.max(10, maxP - minP);

    const toY = (val) => h - 24 - ((val - minP) / range) * (h - 38);

    // Y-axis labels
    cctx.fillStyle = '#94a3b8';
    cctx.font = '11px ui-monospace, monospace';
    cctx.fillText(Math.round(maxP) + '€', 4, 16);
    cctx.fillText(Math.round((minP + maxP) / 2) + '€', 4, h / 2);
    cctx.fillText(Math.round(minP) + '€', 4, h - 22);

    const plotW = w - 58;
    const slotW = plotW / Math.max(1, candles.length);
    const candleW = Math.min(26, Math.max(10, slotW * 0.56));

    const limit = Math.min(visibleCount, candles.length);
    for (let i = 0; i < limit; i++) {
      const c = candles[i];
      const cx = 48 + i * slotW + slotW / 2;
      const isUp = c.c >= c.o;
      const col = isUp ? '#22c55e' : '#ef4444';

      const yH = toY(c.h);
      const yL = toY(c.l);
      const yO = toY(c.o);
      const yC = toY(c.c);

      // Wick
      cctx.strokeStyle = col;
      cctx.lineWidth = 2;
      cctx.beginPath();
      cctx.moveTo(cx, yH);
      cctx.lineTo(cx, yL);
      cctx.stroke();

      // Body
      const bodyTop = Math.min(yO, yC);
      const bodyH = Math.max(4, Math.abs(yC - yO));
      cctx.fillStyle = col;
      cctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyH);

      if (c.label) {
        cctx.fillStyle = '#cbd5e1';
        cctx.font = '10px ui-monospace, monospace';
        cctx.textAlign = 'center';
        cctx.fillText(c.label, cx, h - 6);
        cctx.textAlign = 'left';
      }
    }
  }

  /* =========================================================
     HUD UPDATE
  ========================================================= */
  function updateHUD() {
    const cfg = game.world ? game.world.cfg : LEVEL_CONFIGS[game.levelIndex];
    const lvlEl = document.getElementById('hudLevel');
    if (game.mp.active) {
      lvlEl.textContent = `MP · ${cfg.shortName}`;
    } else if (game.daily.active) {
      lvlEl.textContent = `DAILY #${game.daily.dailyNumber} · ${cfg.shortName}`;
    } else {
      lvlEl.textContent = `LVL ${cfg.id}/4 · ${cfg.shortName}`;
    }

    const pauseBtn = document.getElementById('btnPause');
    const restartBtn = document.getElementById('btnRestart');
    const ghostBtn = document.getElementById('btnGhostToggle');
    if (pauseBtn) pauseBtn.style.display = game.mp.active ? 'none' : '';
    if (restartBtn) restartBtn.style.display = game.mp.active ? 'none' : '';
    if (ghostBtn) {
      ghostBtn.style.display = game.mp.active || game.daily.active ? 'none' : '';
      ghostBtn.classList.toggle('active', game.soloGhostEnabled);
      ghostBtn.setAttribute('aria-pressed', String(game.soloGhostEnabled));
      const topG = game.soloTopGhost;
      ghostBtn.title = topG
        ? `#1 Solo-Ghost (${topG.name} · ${topG.score} Pkt) ${game.soloGhostEnabled ? 'ausblenden' : 'einblenden'} (G)`
        : `Solo-Ghost ${game.soloGhostEnabled ? 'aktiv' : 'aus'} (noch kein #1 Ghost gespeichert) (G)`;
    }

    const marketBadge = document.getElementById('badgeMarketEvent');
    if (marketBadge) {
      const ev = getActiveMarketEvent();
      marketBadge.className = 'badge-market ' + ev.id;
      if (!game.daily.active && !isLiveSyncOn()) {
        marketBadge.textContent = '📊 SEITWÄRTS (AUS)';
        marketBadge.title = 'Live-Sync deaktiviert – Seitwärtsmarkt (1,0×)';
      } else if (ev.id === 'bullrun') {
        marketBadge.textContent = '🐂 BULLRUN · 1,5× GOLD';
        marketBadge.title = ev.summary || 'Bullrun-Modus';
      } else if (ev.id === 'crash') {
        marketBadge.textContent = '📉 CRASH · 1,5× PKT · RISIKO↑';
        marketBadge.title = ev.summary || 'Crash-Challenge';
      } else {
        marketBadge.textContent = '📊 SEITWÄRTS · 1,0×';
        marketBadge.title = ev.summary || 'Seitwärtsmarkt';
      }
    }

    // Lives hearts SVG (only rebuild DOM when value/mode changes)
    const livesBox = document.getElementById('hudLives');
    const livesSig = game.mp.active && game.mp.mode === 'points_race' ? 'inf' : `l:${game.lives}`;
    if (livesSig !== game.lastLivesSig) {
      game.lastLivesSig = livesSig;
      if (livesSig === 'inf') {
        livesBox.innerHTML = '<span style="font-size:12px;font-weight:800;color:#4ade80;">∞ PUNKTE-RENNEN</span>';
      } else {
        let heartsHtml = '';
        for (let i = 0; i < 3; i++) {
          const lost = i >= game.lives ? ' lost' : '';
          heartsHtml += `<svg class="heart${lost}" viewBox="0 0 16 15" fill="#ef4444"><path d="M8 14s-6.5-4.3-6.5-8.6C1.5 2.9 3.4 1.2 5.4 1.2c1.2 0 2.2.7 2.6 1.6.4-.9 1.4-1.6 2.6-1.6 2 0 3.9 1.7 3.9 4.2C14.5 9.7 8 14 8 14z"/></svg>`;
        }
        livesBox.innerHTML = heartsHtml;
      }
    }

    const p = game.player;
    const suitEl = document.getElementById('badgeSuit');
    const boostEl = document.getElementById('badgeBoost');
    if (p) {
      suitEl.classList.toggle('active', p.hasSuit);
      boostEl.classList.toggle('active', p.boostTimer > 0);
      if (p.boostTimer > 0) {
        document.getElementById('boostBarFill').style.width = `${(p.boostTimer / 9.0) * 100}%`;
      }
    }

    document.getElementById('hudItems').textContent = String(game.itemsCollected);
    document.getElementById('hudScore').textContent = String(game.score);
    document.getElementById('hudPrice').textContent = fmtEuro(game.stockPrice);

    const basePrice = game.runStartPrice || START_PRICE;
    const pct = ((game.stockPrice - basePrice) / basePrice) * 100;
    const pctEl = document.getElementById('hudPct');
    pctEl.textContent = (pct > 0 ? '▲ ' : pct < 0 ? '▼ ' : '') + fmtPct(pct);
    pctEl.className = 'ticker-pct ' + (pct > 0.05 ? 'up' : pct < -0.05 ? 'down' : 'flat');
  }

  /* =========================================================
     CANVAS PIXEL-ART RENDERING
  ========================================================= */
  function render(nowSec) {
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    if (!game.world) return;

    const theme = game.world.cfg.theme;
    drawParallaxBackground(theme, game.cameraX, nowSec);

    ctx.save();
    let shakeX = 0;
    let shakeY = 0;
    if (game.shakeTimer > 0 && !prefersReducedMotion()) {
      shakeX = (Math.random() - 0.5) * game.shakeMag * 2;
      shakeY = (Math.random() - 0.5) * game.shakeMag * 2;
    }
    ctx.translate(Math.round(-game.cameraX + shakeX), Math.round(shakeY));

    drawTiles(theme, nowSec);
    drawPlatforms(theme);
    drawCheckpoint();
    drawGoalOrBell(nowSec);
    drawItems(nowSec);
    drawPowerups(nowSec);
    drawHazards(nowSec);
    drawEnemies(nowSec);
    drawProjectiles(nowSec);
    if (game.boss) drawBoss(nowSec);
    drawSoloGhost(nowSec);
    drawGhosts(nowSec);
    drawPlayer(nowSec);
    drawParticlesAndPopups();
    drawConfetti();

    ctx.restore();
  }

  function drawParallaxBackground(theme, camX, now) {
    if (theme === 'mine') {
      const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
      grad.addColorStop(0, '#11131e');
      grad.addColorStop(1, '#1e1b29');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Far cave ridges
      ctx.fillStyle = '#191c2b';
      for (let i = -1; i < 8; i++) {
        const rx = i * 180 - ((camX * 0.2) % 180);
        ctx.beginPath();
        ctx.moveTo(rx, 540);
        ctx.lineTo(rx + 60, 170 + ((i % 2) * 35));
        ctx.lineTo(rx + 180, 540);
        ctx.fill();
      }
      // Glowing quartz & copper veins + mine lanterns
      for (let i = -1; i < 7; i++) {
        const lx = i * 210 - ((camX * 0.45) % 210) + 90;
        // Timber beam
        ctx.fillStyle = '#3b281c';
        ctx.fillRect(lx - 8, 0, 16, 432);
        // Hanging lantern
        ctx.fillStyle = 'rgba(251, 191, 36, 0.16)';
        ctx.beginPath();
        ctx.arc(lx, 120, 42 + Math.sin(now * 4 + i) * 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(lx - 5, 114, 10, 12);
        // Quartz crystal cluster
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(lx + 45, 250, 8, 16);
        ctx.fillRect(lx + 54, 258, 6, 10);
      }
    } else if (theme === 'factory') {
      const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
      grad.addColorStop(0, '#0c182c');
      grad.addColorStop(1, '#17253e');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Distant glowing smelting furnaces
      for (let i = -1; i < 6; i++) {
        const fx = i * 240 - ((camX * 0.25) % 240) + 60;
        ctx.fillStyle = '#1e2f4d';
        ctx.fillRect(fx, 140, 110, 300);
        // Glowing furnace window
        const glow = 0.65 + Math.sin(now * 5 + i) * 0.2;
        ctx.fillStyle = `rgba(251, 146, 60, ${glow})`;
        ctx.fillRect(fx + 22, 240, 66, 38);
        ctx.fillStyle = '#fde047';
        ctx.fillRect(fx + 32, 254, 46, 14);
      }
      // Steel trusses
      ctx.fillStyle = '#213554';
      for (let i = -1; i < 8; i++) {
        const tx = i * 170 - ((camX * 0.5) % 170);
        ctx.fillRect(tx, 0, 14, 432);
        ctx.fillRect(tx, 48, 170, 10);
      }
    } else if (theme === 'cleanroom') {
      const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
      grad.addColorStop(0, '#0f283d');
      grad.addColorStop(1, '#163b57');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // HEPA filter ceiling panels
      for (let i = -1; i < 9; i++) {
        const hx = i * 140 - ((camX * 0.35) % 140);
        ctx.fillStyle = 'rgba(224, 242, 254, 0.16)';
        ctx.fillRect(hx + 10, 14, 118, 22);
        ctx.fillStyle = '#bae6fd';
        ctx.fillRect(hx + 18, 20, 102, 6);
      }
      // Cleanroom glass bays & wafer pods
      for (let i = -1; i < 6; i++) {
        const bx = i * 230 - ((camX * 0.48) % 230) + 30;
        ctx.fillStyle = 'rgba(186, 230, 253, 0.10)';
        ctx.fillRect(bx, 95, 160, 320);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.32)';
        ctx.lineWidth = 2;
        ctx.strokeRect(bx, 95, 160, 320);
        // BESI label on bay
        ctx.fillStyle = 'rgba(125, 211, 252, 0.45)';
        ctx.font = 'bold 13px ui-monospace, monospace';
        ctx.fillText('ISO CLASS 1 · BESI', bx + 14, 120);
        // Wafer circles inside rack
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.beginPath();
        ctx.arc(bx + 80, 220, 28, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (theme === 'exchange') {
      // Exchange & World Market
      const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
      grad.addColorStop(0, '#0b1024');
      grad.addColorStop(1, '#182447');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Chip-fab & Candlestick skyline
      for (let i = -1; i < 9; i++) {
        const sx = i * 145 - ((camX * 0.25) % 145);
        const bh = 160 + ((i * 53) % 130);
        ctx.fillStyle = '#101a36';
        ctx.fillRect(sx, 432 - bh, 96, bh);
        // Glowing green/cyan windows
        ctx.fillStyle = i % 2 === 0 ? 'rgba(34, 197, 94, 0.32)' : 'rgba(56, 189, 248, 0.32)';
        for (let wy = 432 - bh + 18; wy < 405; wy += 24) {
          ctx.fillRect(sx + 14, wy, 26, 10);
          ctx.fillRect(sx + 54, wy, 26, 10);
        }
      }

      // Golden stock ticker banner in background
      ctx.fillStyle = 'rgba(250, 204, 21, 0.12)';
      ctx.fillRect(0, 62, CANVAS_W, 24);
      ctx.fillStyle = 'rgba(253, 224, 71, 0.65)';
      ctx.font = 'bold 12px ui-monospace, monospace';
      const offset = Math.floor((now * 50) % 280);
      for (let tx = -offset; tx < CANVAS_W + 200; tx += 280) {
        ctx.fillText(`▲ BESI ${fmtEuro(game.stockPrice)}   ▲ HYBRID BONDING   ★ ATH`, tx, 78);
      }
    } else {
      // Karwendel-Nacht
      const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
      grad.addColorStop(0, '#04091a');
      grad.addColorStop(0.55, '#0b1d36');
      grad.addColorStop(1, '#102f3f');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Twinkling alpine stars
      for (let i = 0; i < 42; i++) {
        const sx = ((i * 97 - camX * 0.05) % CANVAS_W + CANVAS_W) % CANVAS_W;
        const sy = 18 + ((i * 53) % 210);
        const alpha = 0.35 + 0.45 * Math.abs(Math.sin(now * 1.4 + i));
        ctx.fillStyle = `rgba(224, 242, 254, ${alpha.toFixed(2)})`;
        ctx.fillRect(sx, sy, i % 5 === 0 ? 3 : 2, i % 5 === 0 ? 3 : 2);
      }

      // Crescent moon glow
      ctx.fillStyle = 'rgba(186, 230, 253, 0.12)';
      ctx.beginPath();
      ctx.arc(CANVAS_W - 140, 88, 52, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e0f2fe';
      ctx.beginPath();
      ctx.arc(CANVAS_W - 140, 88, 22, 0, Math.PI * 2);
      ctx.fill();

      // Karwendel alpine ridges
      ctx.fillStyle = '#0f2942';
      ctx.beginPath();
      ctx.moveTo(0, CANVAS_H);
      for (let i = -1; i <= 7; i++) {
        const px = i * 180 - ((camX * 0.14) % 180);
        ctx.lineTo(px + 90, 195 + ((i * 37) % 60));
        ctx.lineTo(px + 180, 320);
      }
      ctx.lineTo(CANVAS_W, CANVAS_H);
      ctx.closePath();
      ctx.fill();

      // Snow-tipped closer peaks
      ctx.fillStyle = '#153a54';
      ctx.beginPath();
      ctx.moveTo(0, CANVAS_H);
      for (let i = -1; i <= 9; i++) {
        const px = i * 140 - ((camX * 0.28) % 140);
        ctx.lineTo(px + 70, 275 + ((i * 29) % 45));
        ctx.lineTo(px + 140, 390);
      }
      ctx.lineTo(CANVAS_W, CANVAS_H);
      ctx.closePath();
      ctx.fill();
    }
  }

  function drawTiles(theme, now) {
    const startCol = Math.max(0, Math.floor(game.cameraX / TILE) - 1);
    const endCol = Math.min(game.world.cfg.width - 1, Math.ceil((game.cameraX + CANVAS_W) / TILE) + 1);

    const palettes = {
      mine:      { top: '#64748b', body: '#334155', accent: '#475569', plat: '#92400e', platTop: '#d97706' },
      factory:   { top: '#475569', body: '#1e293b', accent: '#334155', plat: '#334155', platTop: '#38bdf8' },
      cleanroom: { top: '#7dd3fc', body: '#1e3a5f', accent: '#38bdf8', plat: '#1e40af', platTop: '#e0f2fe' },
      exchange:  { top: '#eab308', body: '#1e293b', accent: '#334155', plat: '#1e3a8a', platTop: '#facc15' },
      karwendel: { top: '#67e8f9', body: '#0f2537', accent: '#1e3a5f', plat: '#155e75', platTop: '#a5f3fc' }
    };
    const pal = palettes[theme] || palettes.karwendel;

    for (let r = 0; r < ROWS; r++) {
      for (let c = startCol; c <= endCol; c++) {
        const ch = game.world.grid[r][c];
        if (ch === '.') continue;

        let x = c * TILE;
        let y = r * TILE;

        // Apply bump offset if just hit
        const bump = game.bumpBlocks.find((b) => b.col === c && b.row === r);
        if (bump) {
          y -= Math.sin((bump.timer / 0.16) * Math.PI) * 9;
        }

        if (ch === '#') {
          ctx.fillStyle = pal.body;
          ctx.fillRect(x, y, TILE, TILE);
          if (!isSolidTile(tileAt(c, r - 1))) {
            ctx.fillStyle = pal.top;
            ctx.fillRect(x, y, TILE, 7);
          }
          ctx.fillStyle = pal.accent;
          ctx.fillRect(x + 4, y + 14, 10, 6);
          ctx.fillRect(x + 20, y + 24, 10, 6);
        } else if (ch === '=') {
          ctx.fillStyle = pal.plat;
          ctx.fillRect(x, y, TILE, 14);
          ctx.fillStyle = pal.platTop;
          ctx.fillRect(x, y, TILE, 5);
        } else if (ch === '>' || ch === '<') {
          ctx.fillStyle = '#1e293b';
          ctx.fillRect(x, y, TILE, 16);
          ctx.fillStyle = '#475569';
          ctx.fillRect(x, y, TILE, 4);
          const dir = ch === '>' ? 1 : -1;
          const shift = ((now * 45 * dir) % 12 + 12) % 12;
          ctx.fillStyle = '#facc15';
          for (let ox = shift - 12; ox < TILE; ox += 12) {
            if (ox >= 0 && ox <= TILE - 5) {
              ctx.fillRect(x + ox, y + 7, 5, 4);
            }
          }
        } else if (ch === 'B') {
          ctx.fillStyle = '#475569';
          ctx.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
          ctx.strokeStyle = '#94a3b8';
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 2, y + 2, TILE - 4, TILE - 4);
          ctx.fillStyle = '#334155';
          ctx.fillRect(x + 8, y + 8, TILE - 16, TILE - 16);
        } else if (ch === '?' || ch === '*') {
          const blk = game.world.blocks.find((b) => b.col === c && b.row === r);
          const used = blk && blk.used;
          if (used) {
            ctx.fillStyle = '#334155';
            ctx.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
            ctx.strokeStyle = '#475569';
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 2, y + 2, TILE - 4, TILE - 4);
          } else {
            const pulse = 0.85 + Math.sin(now * 6) * 0.15;
            ctx.fillStyle = ch === '*' ? '#0284c7' : '#d97706';
            ctx.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
            ctx.fillStyle = ch === '*' ? `rgba(56, 189, 248, ${pulse})` : `rgba(250, 204, 21, ${pulse})`;
            ctx.fillRect(x + 4, y + 4, TILE - 8, TILE - 8);
            ctx.fillStyle = '#0f172a';
            ctx.font = '900 20px ui-monospace, monospace';
            ctx.textAlign = 'center';
            ctx.fillText(ch === '*' ? '★' : '?', x + TILE / 2, y + 25);
            ctx.textAlign = 'left';
          }
        }
      }
    }
  }

  function drawPlatforms(theme) {
    for (const plat of game.world.platforms) {
      ctx.fillStyle = theme === 'cleanroom' ? '#38bdf8' : theme === 'exchange' ? '#facc15' : '#f97316';
      ctx.fillRect(plat.x, plat.y, plat.w, plat.h);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(plat.x + 4, plat.y + 4, plat.w - 8, plat.h - 8);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(plat.x + 8, plat.y + 6, plat.w - 16, 3);
    }
  }

  function drawCheckpoint() {
    const cp = game.world.checkpoint;
    const x = cp.x + 12;
    const y = cp.y - 60;
    // Pole
    ctx.fillStyle = '#64748b';
    ctx.fillRect(x + 4, y + 14, 6, 46);
    // Terminal head
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x - 6, y, 26, 20);
    ctx.strokeStyle = cp.activated ? '#22c55e' : '#94a3b8';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 6, y, 26, 20);
    // LED screen
    ctx.fillStyle = cp.activated ? '#22c55e' : '#ef4444';
    ctx.fillRect(x - 1, y + 5, 16, 10);
  }

  function drawGoalOrBell(now) {
    if (game.mp.active || game.daily.active || game.levelIndex < 3) {
      const g = game.world.goal;
      // Factory gate arch
      ctx.fillStyle = '#334155';
      ctx.fillRect(g.x + 24, g.y - 108, 48, 108);
      ctx.fillStyle = '#0ea5e9';
      ctx.fillRect(g.x + 30, g.y - 98, 36, 16);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(g.x + 34, g.y - 68, 28, 68);
      // Flagpole
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(g.x + 8, g.y - 144, 5, 144);
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(g.x + 10.5, g.y - 146, 6, 0, Math.PI * 2);
      ctx.fill();
      // BESI Flag
      const flagY = (game.levelClearedFlag || game.mp.finished) ? g.y - 44 : g.y - 138;
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(g.x + 13, flagY, 36, 22);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.fillText('BESI', g.x + 17, flagY + 15);
    } else if (game.bellSpawned) {
      // Golden Stock Exchange Bell
      const bx = 111 * TILE;
      const by = 12 * TILE - 76 + Math.sin(now * 4) * 5;
      // Pedestal
      ctx.fillStyle = '#334155';
      ctx.fillRect(bx - 18, 12 * TILE - 22, 36, 22);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(bx - 22, 12 * TILE - 26, 44, 5);
      // Glow halo
      ctx.fillStyle = 'rgba(250, 204, 21, 0.24)';
      ctx.beginPath();
      ctx.arc(bx, by, 34 + Math.sin(now * 6) * 4, 0, Math.PI * 2);
      ctx.fill();
      // Bell silhouette
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(bx, by - 4, 15, Math.PI, 0);
      ctx.lineTo(bx + 20, by + 16);
      ctx.lineTo(bx - 20, by + 16);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(bx, by + 18, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('BÖRSENGLOCKE!', bx, by - 26);
      ctx.textAlign = 'left';
    }
  }

  function drawItems(now) {
    const isBullrun = getActiveMarketEvent().id === 'bullrun';
    for (const it of game.world.items) {
      if (it.collected) continue;
      const y = it.y + Math.sin(it.bobOffset) * 3.5;
      const x = it.x;
      if (isBullrun) {
        ctx.fillStyle = `rgba(250, 204, 21, ${0.22 + Math.sin(now * 6 + it.bobOffset) * 0.08})`;
        ctx.beginPath();
        ctx.arc(x, y, 15, 0, Math.PI * 2);
        ctx.fill();
      }
      if (it.type === 'wafer') {
        // Shining Silicon Wafer
        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(x - 5, y - 5, 4, 4);
        ctx.fillRect(x + 1, y - 5, 4, 4);
        ctx.fillRect(x - 5, y + 1, 4, 4);
        ctx.fillRect(x + 1, y + 1, 4, 4);
      } else if (it.type === 'gear') {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(now * 2.2);
        ctx.fillStyle = '#f97316';
        ctx.fillRect(-9, -3, 18, 6);
        ctx.fillRect(-3, -9, 6, 18);
        ctx.beginPath();
        ctx.arc(0, 0, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.arc(0, 0, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (it.type === 'star') {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.sin(now * 3) * 0.25);
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        for (let k = 0; k < 5; k++) {
          const a1 = (k * 2 * Math.PI) / 5 - Math.PI / 2;
          const a2 = a1 + Math.PI / 5;
          ctx.lineTo(Math.cos(a1) * 12, Math.sin(a1) * 12);
          ctx.lineTo(Math.cos(a2) * 5, Math.sin(a2) * 5);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function drawPowerups(now) {
    for (const pu of game.powerups) {
      if (pu.type === 'suit') {
        // White/Cyan Cleanroom Suit Box
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(pu.x + 2, pu.y + 4, 22, 20);
        ctx.fillStyle = '#0ea5e9';
        ctx.fillRect(pu.x + 6, pu.y + 7, 14, 7); // visor
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(pu.x + 9, pu.y + 16, 8, 8);
        ctx.strokeStyle = '#0284c7';
        ctx.lineWidth = 2;
        ctx.strokeRect(pu.x + 2, pu.y + 4, 22, 20);
      } else if (pu.type === 'shield') {
        const pulse = 0.72 + 0.28 * Math.sin(now * 6);
        const cx = pu.x + pu.w / 2;
        const cy = pu.y + pu.h / 2;
        ctx.fillStyle = `rgba(34, 211, 238, ${(0.28 * pulse).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0891b2';
        ctx.strokeStyle = '#a5f3fc';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx, pu.y + 3);
        ctx.lineTo(pu.x + pu.w - 3, pu.y + 8);
        ctx.lineTo(pu.x + pu.w - 5, pu.y + 17);
        ctx.lineTo(cx, pu.y + pu.h - 2);
        ctx.lineTo(pu.x + 5, pu.y + 17);
        ctx.lineTo(pu.x + 3, pu.y + 8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        // Hybrid-Bonding-Boost Chip
        const hue = Math.floor((now * 240) % 360);
        ctx.fillStyle = `hsl(${hue}, 90%, 60%)`;
        ctx.fillRect(pu.x + 2, pu.y + 2, 22, 22);
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(pu.x + 6, pu.y + 6, 14, 14);
        ctx.fillStyle = '#fde047';
        ctx.fillRect(pu.x + 10, pu.y + 10, 6, 6);
      }
    }
  }

  function drawHazards(now) {
    for (const h of game.world.hazards) {
      if (h.type === 'rock' && h.state !== 'broken') {
        const jx = h.state === 'shaking' ? (Math.random() - 0.5) * 5 : 0;
        ctx.fillStyle = '#64748b';
        ctx.beginPath();
        ctx.moveTo(h.x + jx, h.y);
        ctx.lineTo(h.x + h.w + jx, h.y);
        ctx.lineTo(h.x + h.w * 0.72 + jx, h.y + h.h);
        ctx.lineTo(h.x + h.w * 0.25 + jx, h.y + h.h - 4);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(h.x + 6 + jx, h.y + 5, 10, 8);
      } else if (h.type === 'steam') {
        // Floor steam valve
        ctx.fillStyle = '#475569';
        ctx.fillRect(h.x, h.y - 6, h.w, 8);
        ctx.fillStyle = h.timer >= 1.4 && h.timer < 2.0 ? '#facc15' : h.timer >= 2.0 ? '#ef4444' : '#22c55e';
        ctx.fillRect(h.x + 10, h.y - 4, 8, 4);

        if (h.timer >= 1.4 && h.timer < 2.0) {
          // Telegraph bubbles
          ctx.fillStyle = 'rgba(241, 245, 249, 0.55)';
          ctx.beginPath();
          ctx.arc(h.x + h.w / 2, h.y - 16 - ((now * 40) % 18), 5, 0, Math.PI * 2);
          ctx.fill();
        } else if (h.timer >= 2.0) {
          // Active Steam Column
          ctx.fillStyle = 'rgba(241, 245, 249, 0.80)';
          ctx.fillRect(h.x + 5, h.y - h.activeHeight, h.w - 10, h.activeHeight - 6);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          for (let s = 0; s < 4; s++) {
            const sy = h.y - 14 - s * 22;
            ctx.beginPath();
            ctx.arc(h.x + h.w / 2 + Math.sin(now * 16 + s) * 4, sy, 9, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (h.type === 'arm') {
        const tipX = h.pivotX + Math.sin(h.angle) * h.length;
        const tipY = h.pivotY - Math.cos(h.angle) * h.length;
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(h.pivotX, h.pivotY);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
        // Base
        ctx.fillStyle = '#334155';
        ctx.fillRect(h.pivotX - 10, h.pivotY - 8, 20, 10);
        // Defective sparking claw
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(tipX, tipY, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(tipX, tipY, 5, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'laser') {
        // Emitter caps
        ctx.fillStyle = '#334155';
        ctx.fillRect(h.x - 4, h.y, h.w + 8, 8);
        ctx.fillRect(h.x - 4, h.y + h.h - 8, h.w + 8, 8);

        if (h.timer >= 1.3 && h.timer < 1.95) {
          // Dashed warning line
          if (Math.floor(now * 14) % 2 === 0) {
            ctx.strokeStyle = 'rgba(248, 113, 113, 0.75)';
            ctx.setLineDash([6, 6]);
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(h.x + h.w / 2, h.y + 8);
            ctx.lineTo(h.x + h.w / 2, h.y + h.h - 8);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        } else if (h.timer >= 1.95) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.35)';
          ctx.fillRect(h.x - 3, h.y + 8, h.w + 6, h.h - 16);
          ctx.fillStyle = '#ef4444';
          ctx.fillRect(h.x + 2, h.y + 8, h.w - 4, h.h - 16);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(h.x + 4, h.y + 8, 2, h.h - 16);
        }
      }
    }
  }

  function drawEnemies(now) {
    for (const e of game.world.enemies) {
      if (!e.alive) {
        if (e.squishTimer > 0) {
          ctx.fillStyle = '#94a3b8';
          ctx.fillRect(e.x, e.y + e.h - 8, e.w, 8);
        }
        continue;
      }

      const x = Math.round(e.x);
      const y = Math.round(e.y);
      const step = Math.sin(e.timer * 10) > 0 ? 2 : -2;

      if (e.type === 'miner') {
        // Kohlearbeiter mit Grubenlampe & Spitzhacke
        ctx.fillStyle = '#334155'; // soot-stained overalls
        ctx.fillRect(x + 5, y + 12, 18, 14);
        ctx.fillStyle = '#1e293b'; // boots
        ctx.fillRect(x + 5, y + 26, 7, 4 + (step > 0 ? 0 : -2));
        ctx.fillRect(x + 16, y + 26, 7, 4 + (step > 0 ? -2 : 0));
        // Face
        ctx.fillStyle = '#f5cfa0';
        ctx.fillRect(x + 7, y + 5, 14, 8);
        // Helmet & Lamp
        ctx.fillStyle = '#eab308';
        ctx.fillRect(x + 4, y + 1, 20, 6);
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(e.dir > 0 ? x + 19 : x + 4, y + 2, 5, 4);
        // Pickaxe
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(e.dir > 0 ? x + 22 : x - 2, y + 11 + step, 8, 3);
      } else if (e.type === 'cart') {
        // Rollende Lore voller Kohle
        ctx.fillStyle = '#475569';
        ctx.fillRect(x + 2, y + 6, e.w - 4, 14);
        ctx.fillStyle = '#1e293b'; // coal heap
        ctx.fillRect(x + 6, y, 22, 7);
        ctx.fillStyle = '#0f172a'; // wheels
        ctx.beginPath();
        ctx.arc(x + 8, y + 22, 4, 0, Math.PI * 2);
        ctx.arc(x + e.w - 8, y + 22, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.type === 'welder') {
        // Schweißroboter
        const charging = (e.timer % 2.8) > 1.7;
        ctx.fillStyle = '#3b82f6';
        ctx.fillRect(x + 4, y + 6, 22, 22);
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x + 7, y + 10, 16, 7);
        ctx.fillStyle = charging ? '#fb923c' : '#38bdf8';
        ctx.fillRect(x + 10, y + 12, 10, 3);
        ctx.fillStyle = '#475569';
        ctx.fillRect(x + 6, y + 28, 7, 6);
        ctx.fillRect(x + 17, y + 28, 7, 6);
        // Welding torch tip
        ctx.fillStyle = charging ? '#fde047' : '#94a3b8';
        ctx.fillRect(e.dir > 0 ? x + 24 : x - 4, y + 16, 8, 5);
      } else if (e.type === 'gear') {
        ctx.save();
        ctx.translate(x + e.w / 2, y + e.h / 2);
        ctx.rotate(now * 6 * e.dir);
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(-13, -4, 26, 8);
        ctx.fillRect(-4, -13, 8, 26);
        ctx.fillStyle = '#991b1b';
        ctx.beginPath();
        ctx.arc(0, 0, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (e.type === 'dust') {
        // Staubpartikel-Monster
        ctx.fillStyle = '#a855f7';
        ctx.beginPath();
        ctx.arc(x + 15, y + 14, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#7e22ce';
        ctx.fillRect(x + 3, y + 10, 4, 8);
        ctx.fillRect(x + 23, y + 10, 4, 8);
        // Angry eyes
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x + 8, y + 9, 5, 5);
        ctx.fillRect(x + 17, y + 9, 5, 5);
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x + 10, y + 11, 2, 2);
        ctx.fillRect(x + 19, y + 11, 2, 2);
      } else if (e.type === 'esd') {
        // Elektrostatischer Funke (ESD) - NOT stompable!
        ctx.fillStyle = 'rgba(250, 204, 21, 0.35)';
        ctx.beginPath();
        ctx.arc(x + 13, y + 13, 15 + Math.sin(now * 20) * 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(x + 13, y + 13, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, y + 13);
        ctx.lineTo(x + 8, y + 4);
        ctx.lineTo(x + 18, y + 22);
        ctx.lineTo(x + 26, y + 10);
        ctx.stroke();
      } else if (e.type === 'bottleneck') {
        // Lieferketten-Engpass Container Bot
        ctx.fillStyle = '#dc2626';
        ctx.fillRect(x + 2, y + 4, 28, 20);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x + 6, y + 8, 6, 12);
        ctx.fillRect(x + 18, y + 8, 6, 12);
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x + 6, y + 24, 7, 6);
        ctx.fillRect(x + 19, y + 24, 7, 6);
      } else if (e.type === 'bug') {
        // Qualitäts-Bug
        ctx.fillStyle = '#22c55e';
        ctx.beginPath();
        ctx.ellipse(x + 14, y + 12, 13, 8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ec4899';
        ctx.fillRect(x + 8, y + 7, 4, 4);
        ctx.fillRect(x + 16, y + 7, 4, 4);
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x + 4, y + 18, 4, 4);
        ctx.fillRect(x + 12, y + 18, 4, 4);
        ctx.fillRect(x + 20, y + 18, 4, 4);
      }
    }
  }

  function drawProjectiles(now) {
    for (const pr of game.projectiles) {
      if (pr.type === 'spark') {
        ctx.fillStyle = '#fb923c';
        ctx.fillRect(pr.x, pr.y, pr.w, pr.h);
        ctx.fillStyle = '#fde047';
        ctx.fillRect(pr.x + 2, pr.y + 2, pr.w - 4, pr.h - 4);
      } else if (pr.type === 'redCandle') {
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(pr.x, pr.y, pr.w, pr.h);
        ctx.fillStyle = '#fca5a5';
        ctx.fillRect(pr.x + 2, pr.y + 2, Math.max(2, pr.w - 4), Math.max(2, pr.h - 4));
      } else if (pr.type === 'rainWarn') {
        if (Math.floor(now * 16) % 2 === 0) {
          ctx.fillStyle = '#ef4444';
          ctx.beginPath();
          ctx.moveTo(pr.x, pr.y + 14);
          ctx.lineTo(pr.x - 8, pr.y);
          ctx.lineTo(pr.x + 8, pr.y);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }

  function drawBoss(now) {
    const b = game.boss;
    if (!b || !b.alive) return;
    if (b.invuln > 0 && Math.floor(now * 20) % 2 === 0) return;

    const x = Math.round(b.x);
    const y = Math.round(b.y);
    const enraged = b.hp <= 2;

    // Bear ears
    ctx.fillStyle = enraged ? '#991b1b' : '#7f1d1d';
    ctx.beginPath();
    ctx.arc(x + 12, y + 8, 9, 0, Math.PI * 2);
    ctx.arc(x + b.w - 12, y + 8, 9, 0, Math.PI * 2);
    ctx.fill();

    // Pinstripe Suit Body
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x + 6, y + 26, b.w - 12, 32);
    ctx.fillStyle = '#475569';
    ctx.fillRect(x + 14, y + 28, 2, 28);
    ctx.fillRect(x + 40, y + 28, 2, 28);

    // Bear Head
    ctx.fillStyle = enraged ? '#dc2626' : '#991b1b';
    ctx.fillRect(x + 10, y + 6, b.w - 20, 22);

    // Sunglasses
    ctx.fillStyle = '#020617';
    ctx.fillRect(x + 13, y + 12, 13, 7);
    ctx.fillRect(x + 30, y + 12, 13, 7);
    ctx.fillRect(x + 25, y + 14, 6, 2);

    // Red downward tie
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(x + 25, y + 28, 6, 18);
    ctx.beginPath();
    ctx.moveTo(x + 22, y + 46);
    ctx.lineTo(x + 34, y + 46);
    ctx.lineTo(x + 28, y + 54);
    ctx.closePath();
    ctx.fill();

    // Boots
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(x + 10, y + 58, 14, 6);
    ctx.fillRect(x + b.w - 24, y + 58, 14, 6);
  }

  function drawEngineerSprite(x, y, w, h, facing, big, boostActive, onGround, vx, animTime, accentColor, soloDefault, now, skinId = 'classic') {
    const skin = window.BesiSkins ? window.BesiSkins.sanitizeSkin(skinId, 'classic') : 'classic';
    if (boostActive) {
      const hue = Math.floor((now * 360) % 360);
      ctx.fillStyle = `hsla(${hue}, 95%, 60%, 0.34)`;
      ctx.beginPath();
      ctx.arc(x + w / 2, y + h / 2, big ? 30 : 23, 0, Math.PI * 2);
      ctx.fill();
    }

    const legShift = onGround && Math.abs(vx) > 20 ? Math.sin(animTime * 14) * 3 : 0;
    const teamColor = soloDefault ? '#0ea5e9' : accentColor;

    // Flowing cape / photon ribbon accents
    if (skin === 'bear_hunter') {
      const flutter = Math.sin(now * 9 + animTime * 4) * 2.5;
      const capeStart = facing > 0 ? x + 3 : x + w - 3;
      const capeBack = facing > 0 ? x - 7 : x + w + 7;
      ctx.fillStyle = '#16a34a';
      ctx.beginPath();
      ctx.moveTo(capeStart, y + (big ? 16 : 14));
      ctx.lineTo(capeBack, y + h - 5 + flutter);
      ctx.lineTo(capeStart, y + h - 4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fde047';
      ctx.fillRect(facing > 0 ? capeBack : capeBack - 3, y + h - 7 + flutter, 3, 3);
    } else if (skin === 'karwendel_gold') {
      const flutter = Math.sin(now * 10 + animTime * 5) * 3;
      const capeStart = facing > 0 ? x + 3 : x + w - 3;
      const capeBack = facing > 0 ? x - 8 : x + w + 8;
      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.moveTo(capeStart, y + (big ? 15 : 14));
      ctx.lineTo(capeBack, y + h - 4 + flutter);
      ctx.lineTo(capeStart, y + h - 3);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(facing > 0 ? capeBack : capeBack - 4, y + h - 7 + flutter, 4, 3);
    } else if (skin === 'wafer_neon') {
      const wave = Math.sin(now * 12 + animTime * 6) * 2.5;
      const startX = facing > 0 ? x + 2 : x + w - 2;
      const backX = facing > 0 ? x - 9 : x + w + 9;
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(startX, y + (big ? 14 : 12));
      ctx.lineTo(backX, y + h - 9 + wave);
      ctx.lineTo(startX, y + h - 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    if (big) {
      // Reinraum-Anzug (24 x 44) styled per skin
      const bodyCol = skin === 'cyber_wafer'
        ? '#0f172a'
        : skin === 'gold_bull'
          ? '#fef9c3'
          : skin === 'bear_hunter'
            ? '#ecfdf5'
            : skin === 'alpen_laser'
              ? '#064e3b'
              : skin === 'karwendel_gold'
                ? '#fffbeb'
                : skin === 'wafer_neon'
                  ? '#082f49'
                  : '#f8fafc';
      const stripeCol = skin === 'cleanroom_pro'
        ? (soloDefault ? '#06b6d4' : accentColor)
        : skin === 'gold_bull'
          ? (soloDefault ? '#eab308' : accentColor)
          : skin === 'cyber_wafer'
            ? '#c026d3'
            : skin === 'bear_hunter'
              ? (soloDefault ? '#16a34a' : accentColor)
              : skin === 'alpen_laser'
                ? (soloDefault ? '#10b981' : accentColor)
                : skin === 'karwendel_gold'
                  ? (soloDefault ? '#f59e0b' : accentColor)
                  : skin === 'wafer_neon'
                    ? '#38bdf8'
                    : (soloDefault ? '#0284c7' : accentColor);
      const bootCol = skin === 'cyber_wafer'
        ? '#22d3ee'
        : skin === 'gold_bull'
          ? '#b45309'
          : skin === 'alpen_laser'
            ? '#34d399'
            : skin === 'karwendel_gold'
              ? '#b45309'
              : skin === 'wafer_neon'
                ? '#7dd3fc'
                : (soloDefault ? '#0ea5e9' : accentColor);

      ctx.fillStyle = bodyCol;
      ctx.fillRect(x + 3, y + 16, 18, 20);
      ctx.fillStyle = stripeCol;
      ctx.fillRect(x + 4, y + 20, 16, 6);
      if (skin === 'cyber_wafer') {
        ctx.fillStyle = '#22d3ee';
        ctx.fillRect(x + 5, y + 17, 14, 2);
        ctx.fillRect(x + 11, y + 18, 2, 14);
      } else if (skin === 'bear_hunter') {
        ctx.fillStyle = '#fde047';
        ctx.fillRect(x + 9, y + 20, 6, 6);
      } else if (skin === 'alpen_laser') {
        ctx.fillStyle = '#ecfdf5';
        ctx.fillRect(x + 7, y + 21, 10, 4);
        ctx.fillStyle = '#10b981';
        ctx.fillRect(x + 10, y + 18, 4, 10);
      } else if (skin === 'karwendel_gold') {
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(x + 6, y + 17, 12, 2);
        ctx.fillRect(x + 9, y + 20, 6, 6);
      } else if (skin === 'wafer_neon') {
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(x + 6, y + 18, 12, 2);
        ctx.fillStyle = '#a5f3fc';
        ctx.fillRect(x + 9, y + 20, 6, 6);
      }

      ctx.fillStyle = bootCol;
      ctx.fillRect(x + 3, y + 36, 8, 8 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 36, 8, 8 + (legShift > 0 ? -2 : 0));

      ctx.fillStyle = bodyCol;
      ctx.fillRect(x + 2, y, 20, 16);
      ctx.fillStyle = skin === 'cyber_wafer'
        ? '#22d3ee'
        : skin === 'gold_bull' || skin === 'karwendel_gold'
          ? '#f59e0b'
          : skin === 'alpen_laser'
            ? '#34d399'
            : skin === 'wafer_neon'
              ? '#7dd3fc'
              : '#38bdf8';
      ctx.fillRect(facing > 0 ? x + 8 : x + 3, y + 4, 13, 8);
      ctx.fillStyle = skin === 'cyber_wafer' ? '#f0abfc' : skin === 'alpen_laser' ? '#d1fae5' : skin === 'karwendel_gold' ? '#fef08a' : '#bae6fd';
      ctx.fillRect(facing > 0 ? x + 10 : x + 5, y + 5, 6, 3);

      // Headgear accessories in suit mode
      if (skin === 'gold_bull') {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(x + 1, y - 5, 4, 6);
        ctx.fillRect(x + 19, y - 5, 4, 6);
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(x, y - 7, 3, 3);
        ctx.fillRect(x + 21, y - 7, 3, 3);
      } else if (skin === 'bear_hunter') {
        ctx.fillStyle = '#fde047';
        ctx.fillRect(x + 4, y - 5, 16, 5);
        ctx.fillRect(x + 4, y - 8, 3, 3);
        ctx.fillRect(x + 10, y - 9, 4, 4);
        ctx.fillRect(x + 17, y - 8, 3, 3);
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(x + 11, y - 5, 2, 3);
      } else if (skin === 'cleanroom_pro') {
        ctx.fillStyle = '#22d3ee';
        ctx.fillRect(x + 4, y - 1, 16, 2);
      } else if (skin === 'alpen_laser') {
        // Karwendel emerald mountain crest
        ctx.fillStyle = '#10b981';
        ctx.beginPath();
        ctx.moveTo(x + 4, y);
        ctx.lineTo(x + 10, y - 8);
        ctx.lineTo(x + 15, y - 3);
        ctx.lineTo(x + 19, y - 6);
        ctx.lineTo(x + 21, y);
        ctx.closePath();
        ctx.fill();
      } else if (skin === 'karwendel_gold') {
        // Sunburst titan crest
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(x + 3, y - 4, 18, 4);
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(x + 10, y - 10, 4, 6);
        ctx.fillRect(x + 4, y - 7, 3, 3);
        ctx.fillRect(x + 17, y - 7, 3, 3);
      } else if (skin === 'wafer_neon') {
        // Floating holographic photon halo
        const bob = Math.sin(now * 8) * 1.2;
        ctx.fillStyle = '#7dd3fc';
        ctx.fillRect(x + 4, y - 6 + bob, 16, 2);
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(x + 11, y - 9 + bob, 2, 3);
      }
      if (!soloDefault && skin !== 'classic') {
        ctx.fillStyle = teamColor;
        ctx.fillRect(x + 4, y + 14, 16, 2);
      }
      return;
    }

    // Normal size (24 x 32) per skin
    if (skin === 'cleanroom_pro') {
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = soloDefault ? '#06b6d4' : accentColor;
      ctx.fillRect(x + 4, y + 18, 16, 4);
      ctx.fillRect(x + 10, y + 16, 4, 8);
      ctx.fillStyle = '#0e7490';
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      // Full-visor ISO-1 helmet
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(x + 3, y + 1, 18, 14);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(facing > 0 ? x + 8 : x + 4, y + 5, 12, 6);
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(facing > 0 ? x + 10 : x + 5, y + 6, 9, 3);
    } else if (skin === 'gold_bull') {
      // Dark trader blazer + gold tie
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(x + 9, y + 15, 6, 4);
      ctx.fillStyle = soloDefault ? '#facc15' : accentColor;
      ctx.fillRect(x + 11, y + 17, 2, 7);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(x + 4, y + 24, 16, 2);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      // Face + golden horns
      ctx.fillStyle = '#fde68a';
      ctx.fillRect(x + 5, y + 6, 14, 9);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(facing > 0 ? x + 15 : x + 7, y + 9, 3, 3);
      ctx.fillStyle = soloDefault ? '#d97706' : accentColor;
      ctx.fillRect(x + 4, y + 2, 16, 5);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(x + 1, y - 4, 4, 7);
      ctx.fillRect(x + 19, y - 4, 4, 7);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(x, y - 6, 3, 3);
      ctx.fillRect(x + 21, y - 6, 3, 3);
    } else if (skin === 'cyber_wafer') {
      // Obsidian exo-armor + neon circuit lines
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = '#c026d3';
      ctx.fillRect(x + 3, y + 15, 4, 5);
      ctx.fillRect(x + 17, y + 15, 4, 5);
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(x + 8, y + 18, 8, 2);
      ctx.fillRect(x + 11, y + 16, 2, 8);
      // Glowing cyan hover boots
      ctx.fillStyle = '#1e1b4b';
      ctx.fillRect(x + 4, y + 26, 7, 5 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 5 + (legShift > 0 ? -2 : 0));
      ctx.fillStyle = soloDefault ? '#22d3ee' : accentColor;
      ctx.fillRect(x + 4, y + 30, 7, 2);
      ctx.fillRect(x + 13, y + 30, 7, 2);
      // Neon visor helmet
      ctx.fillStyle = '#1e1b4b';
      ctx.fillRect(x + 4, y + 1, 16, 14);
      ctx.fillStyle = Math.floor(now * 6) % 2 === 0 ? '#22d3ee' : '#e879f9';
      ctx.fillRect(facing > 0 ? x + 9 : x + 4, y + 7, 11, 4);
      ctx.fillStyle = '#c026d3';
      ctx.fillRect(x + 6, y, 12, 2);
    } else if (skin === 'bear_hunter') {
      // Emerald armor + diamond emblem + gold crown
      ctx.fillStyle = '#064e3b';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = '#fde047';
      ctx.fillRect(x + 9, y + 18, 6, 5);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(x + 11, y + 19, 2, 3);
      ctx.fillStyle = soloDefault ? '#16a34a' : accentColor;
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      ctx.fillStyle = '#fcd5b5';
      ctx.fillRect(x + 5, y + 6, 14, 9);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(facing > 0 ? x + 15 : x + 7, y + 9, 3, 3);
      // 3-prong gold crown
      ctx.fillStyle = '#fde047';
      ctx.fillRect(x + 4, y + 1, 16, 5);
      ctx.fillRect(x + 4, y - 3, 3, 4);
      ctx.fillRect(x + 10, y - 4, 4, 5);
      ctx.fillRect(x + 17, y - 3, 3, 4);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(x + 11, y + 1, 2, 3);
    } else if (skin === 'alpen_laser') {
      // Tiroler Karwendel suit + emerald laser visor + mountain crest
      ctx.fillStyle = '#064e3b';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = soloDefault ? '#10b981' : accentColor;
      ctx.fillRect(x + 4, y + 19, 16, 3);
      ctx.fillStyle = '#d1fae5';
      ctx.fillRect(x + 10, y + 16, 4, 8);
      ctx.fillStyle = '#065f46';
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      ctx.fillStyle = '#022c22';
      ctx.fillRect(x + 3, y + 1, 18, 14);
      ctx.fillStyle = '#34d399';
      ctx.fillRect(facing > 0 ? x + 8 : x + 4, y + 6, 12, 4);
      ctx.fillStyle = '#10b981';
      ctx.beginPath();
      ctx.moveTo(x + 4, y + 1);
      ctx.lineTo(x + 10, y - 6);
      ctx.lineTo(x + 15, y - 2);
      ctx.lineTo(x + 19, y - 5);
      ctx.lineTo(x + 21, y + 1);
      ctx.closePath();
      ctx.fill();
    } else if (skin === 'karwendel_gold') {
      // Gilded titan armor + sunburst crest
      ctx.fillStyle = '#78350f';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = soloDefault ? '#f59e0b' : accentColor;
      ctx.fillRect(x + 4, y + 17, 16, 5);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(x + 10, y + 18, 4, 6);
      ctx.fillStyle = '#92400e';
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      ctx.fillStyle = '#fde68a';
      ctx.fillRect(x + 5, y + 6, 14, 9);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(facing > 0 ? x + 15 : x + 7, y + 9, 3, 3);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(x + 3, y + 1, 18, 5);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(x + 10, y - 6, 4, 7);
      ctx.fillRect(x + 4, y - 3, 3, 4);
      ctx.fillRect(x + 17, y - 3, 3, 4);
    } else if (skin === 'wafer_neon') {
      // Holographic EUV cleanroom suit + photon halo
      const bob = Math.sin(now * 8) * 1.1;
      ctx.fillStyle = '#0c4a6e';
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = soloDefault ? '#38bdf8' : accentColor;
      ctx.fillRect(x + 4, y + 18, 16, 3);
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(x + 10, y + 16, 4, 8);
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      ctx.fillStyle = '#082f49';
      ctx.fillRect(x + 3, y + 1, 18, 14);
      ctx.fillStyle = Math.floor(now * 7) % 2 === 0 ? '#7dd3fc' : '#e0f2fe';
      ctx.fillRect(facing > 0 ? x + 8 : x + 4, y + 6, 12, 4);
      ctx.fillStyle = '#7dd3fc';
      ctx.fillRect(x + 5, y - 4 + bob, 14, 2);
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(x + 11, y - 7 + bob, 2, 3);
    } else {
      // Classic BESI Engineer (24 x 32)
      const overallCol = soloDefault ? '#1d4ed8' : accentColor;
      const capCol = soloDefault ? '#0ea5e9' : accentColor;
      ctx.fillStyle = overallCol;
      ctx.fillRect(x + 4, y + 15, 16, 11);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(x + 4, y + 26, 7, 6 + (legShift > 0 ? 0 : -2));
      ctx.fillRect(x + 13, y + 26, 7, 6 + (legShift > 0 ? -2 : 0));
      ctx.fillStyle = '#fcd5b5';
      ctx.fillRect(x + 5, y + 6, 14, 9);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(facing > 0 ? x + 15 : x + 7, y + 9, 3, 3);
      ctx.fillStyle = capCol;
      ctx.fillRect(x + 3, y, 18, 7);
      ctx.fillRect(facing > 0 ? x + 12 : x, y + 4, 12, 3);
    }
  }

  function drawSoloGhost(now) {
    if (game.mp.active || game.daily.active || !game.soloGhostEnabled) return;
    const tg = game.soloTopGhost;
    if (!tg || !tg.replay || !tg.replay.levels) return;
    const lvlKey = String((Number(game.levelIndex) || 0) + 1);
    const pts = tg.replay.levels[lvlKey];
    if (!Array.isArray(pts) || pts.length < 2) return;

    const tMs = Math.max(0, Math.round(game.levelTime * 1000));
    const pose = sampleSoloGhostPosition(pts, tMs);
    if (!pose) return;

    const x = Math.round(pose.x);
    const y = Math.round(pose.y);

    ctx.save();
    ctx.globalAlpha = pose.finished ? 0.28 : 0.48;
    ctx.fillStyle = 'rgba(250, 204, 21, 0.22)';
    ctx.beginPath();
    ctx.arc(x + 12, y + 16, 18 + Math.sin(now * 5) * 1.5, 0, Math.PI * 2);
    ctx.fill();
    drawEngineerSprite(
      x,
      y,
      24,
      32,
      pose.facing,
      false,
      false,
      pose.onGround,
      pose.vx,
      now * 3,
      '#fde047',
      false,
      now,
      tg.skin || 'classic'
    );
    ctx.restore();

    const tagText = `👻 #1 ${tg.name || 'Ghost'}`;
    ctx.save();
    ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    const tagW = Math.min(130, Math.max(54, ctx.measureText(tagText).width + 12));
    const tagX = x + 12;
    const tagY = y - 10;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
    ctx.fillRect(tagX - tagW / 2, tagY - 12, tagW, 15);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1;
    ctx.strokeRect(tagX - tagW / 2, tagY - 12, tagW, 15);
    ctx.fillStyle = '#fde047';
    ctx.fillText(tagText, tagX, tagY - 1);
    ctx.restore();
  }

  function drawGhosts(now) {
    if (!game.mp.active || !game.mp.ghosts || game.mp.ghosts.length === 0) return;

    ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';

    for (let i = 0; i < game.mp.ghosts.length; i++) {
      const g = game.mp.ghosts[i];
      if (!g.alive && g.eliminated) continue;

      const x = Math.round(g.renderX !== undefined ? g.renderX : g.x);
      const y = Math.round(g.renderY !== undefined ? g.renderY : g.y);
      const h = g.suit ? 44 : 32;

      ctx.save();
      ctx.globalAlpha = g.finished ? 0.42 : 0.62;
      drawEngineerSprite(
        x,
        y,
        24,
        h,
        g.facing,
        g.suit,
        g.boost,
        g.onGround,
        g.vx,
        g.animTime || now * 2,
        g.color || '#38bdf8',
        false,
        now,
        g.skin || 'classic'
      );
      ctx.restore();

      // Nametag above ghost
      const tagText = g.finished ? `${g.name} ✓` : g.name;
      const tagW = Math.min(110, Math.max(38, ctx.measureText(tagText).width + 12));
      const tagX = x + 12;
      const tagY = y - 10;

      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
      ctx.fillRect(tagX - tagW / 2, tagY - 12, tagW, 15);
      ctx.strokeStyle = g.color || '#38bdf8';
      ctx.lineWidth = 1;
      ctx.strokeRect(tagX - tagW / 2, tagY - 12, tagW, 15);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(tagText, tagX, tagY - 1);
      ctx.restore();
    }
    ctx.textAlign = 'left';
  }

  function drawPlayer(now) {
    const p = game.player;
    if (!p || p.dead) return;
    if (p.invulnTimer > 0 && Math.floor(now * 20) % 2 === 0) return;

    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const useSoloPalette = !game.mp.active;
    const accentColor = game.mp.active ? (game.mp.avatarColor || '#0ea5e9') : '#0ea5e9';

    drawEngineerSprite(
      x,
      y,
      p.w,
      p.h,
      p.facing,
      p.hasSuit,
      p.boostTimer > 0,
      p.onGround,
      p.vx,
      p.animTime,
      accentColor,
      useSoloPalette,
      now,
      game.playerSkin || 'classic'
    );

    if (game.mp.active) {
      ctx.save();
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.moveTo(x + p.w / 2, y - 4);
      ctx.lineTo(x + p.w / 2 - 5, y - 11);
      ctx.lineTo(x + p.w / 2 + 5, y - 11);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function drawParticlesAndPopups() {
    for (const pt of game.particles) {
      ctx.globalAlpha = clamp(pt.life / 0.35, 0, 1);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x - pt.size / 2, pt.y - pt.size / 2, pt.size, pt.size);
    }
    ctx.globalAlpha = 1;

    ctx.font = '900 13px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    for (const pp of game.popups) {
      ctx.globalAlpha = clamp(pp.life / 0.4, 0, 1);
      ctx.fillStyle = '#020617';
      ctx.fillText(pp.text, pp.x + 1, pp.y + 1);
      ctx.fillStyle = pp.color;
      ctx.fillText(pp.text, pp.x, pp.y);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }

  function drawConfetti() {
    for (const cf of game.confetti) {
      ctx.save();
      ctx.translate(cf.x, cf.y);
      ctx.rotate(cf.rot);
      ctx.fillStyle = cf.color;
      ctx.fillRect(-cf.w / 2, -cf.h / 2, cf.w, cf.h);
      ctx.restore();
    }
  }

  /* =========================================================
     INPUT HANDLING & UI BINDINGS
  ========================================================= */
  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
      return;
    }
    SFX.unlock();
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = true;
    if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = true;
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      if (!keys.jump) keys.jumpPressed = true;
      keys.jump = true;
      if (game.mode === 'report' && !game.mp.active) {
        proceedNextLevel();
      }
    }
    if (e.code === 'Enter' && game.mode === 'report' && !game.mp.active) {
      proceedNextLevel();
    }
    if ((e.code === 'KeyP' || e.code === 'Escape') && !game.mp.active) {
      if (game.mode === 'playing') setMode('paused');
      else if (game.mode === 'paused') setMode('playing');
    }
    if (e.code === 'KeyR' && !game.mp.active && (game.mode === 'playing' || game.mode === 'paused')) {
      if (game.daily.active) {
        startDailyChallenge({ ...game.daily });
      } else {
        loadLevel(game.levelIndex, false, { resetToSnapshot: true });
        setMode('playing');
      }
    }
    if (e.code === 'KeyM') {
      toggleMute();
    }
    if (e.code === 'KeyG' && !game.mp.active) {
      setSoloGhostEnabled(!game.soloGhostEnabled);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = false;
    if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = false;
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') keys.jump = false;
  });

  function resetAllInputs() {
    keys.left = false;
    keys.right = false;
    keys.jump = false;
    keys.jumpPressed = false;
    touchKeys.left = false;
    touchKeys.right = false;
    touchKeys.jump = false;
    document.querySelectorAll('.touch-btn.pressed').forEach((b) => b.classList.remove('pressed'));
  }
  window.addEventListener('blur', resetAllInputs);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) resetAllInputs();
  });
  document.addEventListener('pointerdown', () => SFX.unlock(), { once: true, passive: true });
  document.addEventListener('keydown', () => SFX.unlock(), { once: true, passive: true });

  function bindTouchBtn(el, keyName) {
    if (!el) return;
    let activePointerId = null;
    const down = (ev) => {
      ev.preventDefault();
      SFX.unlock();
      activePointerId = ev.pointerId;
      try { el.setPointerCapture(ev.pointerId); } catch (_) {}
      if (keyName === 'jump' && !touchKeys.jump) keys.jumpPressed = true;
      touchKeys[keyName] = true;
      el.classList.add('pressed');
    };
    const up = (ev) => {
      if (activePointerId !== null && ev.pointerId !== undefined && ev.pointerId !== activePointerId) return;
      ev.preventDefault();
      activePointerId = null;
      touchKeys[keyName] = false;
      el.classList.remove('pressed');
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }

  bindTouchBtn(document.getElementById('touchLeft'), 'left');
  bindTouchBtn(document.getElementById('touchRight'), 'right');
  bindTouchBtn(document.getElementById('touchJump'), 'jump');

  // Direct Canvas Touch & Swipe Controls for Mobile
  (() => {
    let movePointerId = null;
    let swipeStartX = 0;
    let swipeStartY = 0;
    let jumpPointerId = null;

    canvas.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse' || game.mode !== 'playing') return;
      ev.preventDefault();
      SFX.unlock();
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
      const rect = canvas.getBoundingClientRect();
      const relX = (ev.clientX - rect.left) / Math.max(1, rect.width);

      if (relX < 0.55 && movePointerId === null) {
        movePointerId = ev.pointerId;
        swipeStartX = ev.clientX;
        swipeStartY = ev.clientY;
        touchKeys.right = true; // Natural runner direction on touch press
        touchKeys.left = false;
      } else if (jumpPointerId === null) {
        jumpPointerId = ev.pointerId;
        if (!touchKeys.jump) keys.jumpPressed = true;
        touchKeys.jump = true;
      }
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (ev.pointerId === movePointerId) {
        ev.preventDefault();
        const dx = ev.clientX - swipeStartX;
        const dy = ev.clientY - swipeStartY;
        if (dx < -18) {
          touchKeys.left = true;
          touchKeys.right = false;
        } else if (dx > 12) {
          touchKeys.right = true;
          touchKeys.left = false;
        }
        if (dy < -28) {
          if (!touchKeys.jump) keys.jumpPressed = true;
          touchKeys.jump = true;
        }
      }
    });

    const releasePointer = (ev) => {
      if (ev.pointerId === movePointerId) {
        movePointerId = null;
        touchKeys.left = false;
        touchKeys.right = false;
        if (jumpPointerId === null) touchKeys.jump = false;
      }
      if (ev.pointerId === jumpPointerId) {
        jumpPointerId = null;
        touchKeys.jump = false;
      }
    };

    canvas.addEventListener('pointerup', releasePointer);
    canvas.addEventListener('pointercancel', releasePointer);
    canvas.addEventListener('lostpointercapture', releasePointer);
  })();

  function toggleMute() {
    SFX.setMuted(!SFX.isMuted());
    document.getElementById('btnMute').textContent = SFX.isMuted() ? '🔇' : '🔊';
  }

  function proceedNextLevel() {
    if (game.mp.active) return;
    if (game.levelIndex < LEVEL_CONFIGS.length - 1) {
      game.levelIndex += 1;
      loadLevel(game.levelIndex, true);
      setMode('playing');
    } else {
      openVictoryScreen();
    }
  }

  document.getElementById('btnStartGame').addEventListener('click', () => {
    SFX.unlock();
    startNewCampaign(0);
  });

  document.querySelectorAll('#levelSelectGrid .lvl-card').forEach((card) => {
    card.addEventListener('click', () => {
      SFX.unlock();
      startNewCampaign(Number(card.dataset.level));
    });
  });

  document.getElementById('btnPause').addEventListener('click', () => {
    if (game.mp.active) return;
    if (game.mode === 'playing') setMode('paused');
    else if (game.mode === 'paused') setMode('playing');
  });
  document.getElementById('btnResume').addEventListener('click', () => setMode('playing'));
  document.getElementById('btnRestart').addEventListener('click', () => {
    if (game.mp.active) return;
    if (game.mode === 'playing' || game.mode === 'paused') {
      if (game.daily.active) {
        startDailyChallenge({ ...game.daily });
      } else {
        loadLevel(game.levelIndex, false, { resetToSnapshot: true });
        setMode('playing');
      }
    }
  });
  document.getElementById('btnPauseRestart').addEventListener('click', () => {
    if (game.mp.active) return;
    if (game.daily.active) {
      startDailyChallenge({ ...game.daily });
    } else {
      loadLevel(game.levelIndex, false, { resetToSnapshot: true });
      setMode('playing');
    }
  });
  document.getElementById('btnPauseMenu').addEventListener('click', () => {
    if (game.mp.active) exitMultiplayerToMenu();
    else setMode('start');
  });
  document.getElementById('btnMute').addEventListener('click', toggleMute);
  const ghostToggleEl = document.getElementById('btnGhostToggle');
  if (ghostToggleEl) {
    ghostToggleEl.addEventListener('click', () => {
      if (game.mp.active) return;
      setSoloGhostEnabled(!game.soloGhostEnabled);
    });
  }
  document.getElementById('btnTouchToggle').addEventListener('click', () => {
    const tc = document.getElementById('touchControls');
    const btn = document.getElementById('btnTouchToggle');
    const isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const currentlyShown = isCoarse
      ? !tc.classList.contains('force-hidden')
      : tc.classList.contains('visible');
    if (currentlyShown) {
      tc.classList.remove('visible');
      tc.classList.add('force-hidden');
      btn.classList.remove('active');
    } else {
      tc.classList.remove('force-hidden');
      tc.classList.add('visible');
      btn.classList.add('active');
    }
  });
  document.getElementById('btnNextLevel').addEventListener('click', proceedNextLevel);
  document.getElementById('btnRetryLevel').addEventListener('click', () => {
    if (game.daily.active) {
      startDailyChallenge({ ...game.daily });
      return;
    }
    game.lives = 3;
    game.stockPrice = Math.max(game.runStartPrice || START_PRICE, game.levelStartPrice);
    loadLevel(game.levelIndex, false, { resetToSnapshot: true });
    setMode('playing');
  });
  document.getElementById('btnNewCampaign').addEventListener('click', () => startNewCampaign(0));
  document.getElementById('btnPlayAgain').addEventListener('click', () => startNewCampaign(0));
  document.getElementById('btnVicMenu').addEventListener('click', () => setMode('start'));

  /* =========================================================
     MULTIPLAYER INTEGRATION API
  ========================================================= */
  function loadSeededMatch(opts) {
    const o = opts || {};
    const seed = Number(o.seed) || 123456;
    const themeIdx = Math.max(0, Math.min(4, Number(o.themeIndex) || 0));
    const mpMode = o.mode === 'points_race' ? 'points_race' : 'last_standing';
    const built = window.BesiSeededTrack.buildSeededLevel(seed, themeIdx);

    if (game.respawnTimer) {
      clearTimeout(game.respawnTimer);
      game.respawnTimer = null;
    }
    game.daily.active = false;
    syncDailyHudBadge();
    game.mp.active = true;
    game.mp.mode = mpMode;
    game.mp.themeIndex = themeIdx;
    game.mp.seed = seed;
    game.mp.playerId = o.playerId || null;
    game.mp.avatarColor = o.avatarColor || '#0ea5e9';
    if (o.skin) {
      setPlayerSkin(o.skin);
    }
    game.mp.stockQuote = o.stockQuote || null;
    if (o.stockQuote && window.BesiStockTracker) {
      window.BesiStockTracker.applyQuote(o.stockQuote);
    }
    game.mp.finished = false;
    game.mp.eliminated = false;
    game.mp.ghosts = [];
    game.mp.spectateName = '';

    const activeQuote = game.mp.stockQuote || game.liveStock;
    const startP = getDynamicStartPrice(activeQuote);

    game.levelIndex = themeIdx;
    game.lives = mpMode === 'last_standing' ? 3 : 99;
    game.score = 0;
    game.itemsCollected = 0;
    game.enemiesDefeated = 0;
    game.runStartPrice = startP;
    game.lastAppliedLivePrice = activeQuote && isLiveSyncOn() ? activeQuote.price : null;
    game.stockPrice = startP;
    game.peakPrice = startP;
    game.sparkHistory =
      isLiveSyncOn() && activeQuote && Array.isArray(activeQuote.intraday) && activeQuote.intraday.length >= 2
        ? activeQuote.intraday.slice(-16)
        : [startP, startP, startP];
    game.candles = [];

    initWorldFromBuilt(built.cfg, built, false, false);
    setMode('countdown');
  }

  function releaseCountdown() {
    if (!game.mp.active) return;
    game.levelTime = 0;
    setMode('playing');
    if (game.player) {
      spawnPopup(game.player.x + 12, game.player.y - 24, 'GO! RENNEN!', '#4ade80');
    }
  }

  function exitMultiplayerToMenu(nextMode) {
    if (game.respawnTimer) {
      clearTimeout(game.respawnTimer);
      game.respawnTimer = null;
    }
    game.mp.active = false;
    game.daily.active = false;
    syncDailyHudBadge();
    game.mp.stockQuote = null;
    game.mp.finished = false;
    game.mp.eliminated = false;
    game.mp.ghosts = [];
    game.mp.spectateName = '';
    resetAllInputs();
    const baseP = getDynamicStartPrice();
    game.runStartPrice = baseP;
    game.stockPrice = baseP;
    game.peakPrice = baseP;
    loadLevel(0, false);
    setMode(nextMode || 'start');
  }

  function startDailyChallenge(dailyInfo) {
    if (game.respawnTimer) {
      clearTimeout(game.respawnTimer);
      game.respawnTimer = null;
    }
    const info = dailyInfo && typeof dailyInfo === 'object' ? dailyInfo : {};
    const seed = Number(info.seed) || 123456;
    const themeIdx = Number.isInteger(info.themeIndex) ? Math.max(0, Math.min(4, info.themeIndex)) : (Math.abs(Math.round(seed)) % 4);
    const built = window.BesiSeededTrack.buildSeededLevel(seed, themeIdx);

    game.mp.active = false;
    game.mp.ghosts = [];
    game.daily = {
      active: true,
      dateKey: String(info.dateKey || ''),
      dailyNumber: Math.max(1, Number(info.dailyNumber) || 1),
      seed,
      seedLabel: String(info.seedLabel || `daily-${seed}`),
      regime: String(info.regime || 'sideways'),
      mutator: info.mutator && typeof info.mutator === 'object' ? info.mutator : null
    };

    game.levelIndex = themeIdx;
    game.lives = 3;
    game.score = 0;
    game.itemsCollected = 0;
    game.enemiesDefeated = 0;
    game.runStartPrice = START_PRICE;
    game.lastAppliedLivePrice = null;
    game.stockPrice = START_PRICE;
    game.peakPrice = START_PRICE;
    game.sparkHistory = [START_PRICE, START_PRICE, START_PRICE];
    game.candles = [];

    initWorldFromBuilt(built.cfg, built, false, false);
    syncDailyHudBadge();
    setMode('playing');
    if (game.player) {
      spawnPopup(game.player.x + 12, game.player.y - 24, `DAILY #${game.daily.dailyNumber}!`, '#facc15');
    }
  }

  function setGhosts(players) {
    if (!game.mp.active || !Array.isArray(players)) return;
    const prevById = new Map(game.mp.ghosts.map((g) => [g.id, g]));
    const nextGhosts = [];
    for (let i = 0; i < players.length; i++) {
      const rp = players[i];
      if (!rp || rp.id === game.mp.playerId) continue;
      const old = prevById.get(rp.id);
      nextGhosts.push({
        id: rp.id,
        name: rp.name || 'Runner',
        color: rp.color || '#38bdf8',
        skin: window.BesiSkins ? window.BesiSkins.sanitizeSkin(rp.skin, 'classic') : 'classic',
        x: rp.x,
        y: rp.y,
        renderX: old ? old.renderX : rp.x,
        renderY: old ? old.renderY : rp.y,
        vx: rp.vx || 0,
        vy: rp.vy || 0,
        facing: rp.facing === -1 ? -1 : 1,
        suit: Boolean(rp.suit),
        boost: Boolean(rp.boost),
        onGround: Boolean(rp.onGround),
        alive: rp.alive !== false,
        eliminated: Boolean(rp.eliminated),
        finished: Boolean(rp.finished),
        progress: Number(rp.progress) || 0,
        animTime: old ? old.animTime : 0
      });
    }
    game.mp.ghosts = nextGhosts;
  }

  function getPlayerSnapshot() {
    const p = game.player;
    const widthPx = game.world ? Math.max(1, (game.world.goal ? game.world.goal.x : game.world.widthPx)) : 1;
    const progress = p ? clamp(p.x / widthPx, 0, 1) : 0;
    return {
      x: p ? Math.round(p.x * 10) / 10 : 0,
      y: p ? Math.round(p.y * 10) / 10 : 0,
      vx: p ? Math.round(p.vx * 10) / 10 : 0,
      vy: p ? Math.round(p.vy * 10) / 10 : 0,
      facing: p ? p.facing : 1,
      suit: Boolean(p && p.hasSuit),
      boost: Boolean(p && p.boostTimer > 0),
      crouching: false,
      onGround: Boolean(p && p.onGround),
      alive: game.mp.active ? !game.mp.eliminated : !(p && p.dead),
      finished: Boolean(game.mp.finished),
      lives: game.lives,
      score: game.score,
      items: game.itemsCollected,
      stockPrice: game.stockPrice,
      progress: game.mp.finished ? 1 : progress,
      runTimeMs: Math.round(game.levelTime * 1000),
      skin: game.playerSkin || 'classic'
    };
  }

  window.BesiGame = {
    loadSeededMatch,
    releaseCountdown,
    exitMultiplayerToMenu,
    setGhosts,
    getPlayerSnapshot,
    setLiveStock: applyLiveStockUpdate,
    getActiveMarketEvent,
    onMpEvent(handlers) {
      game.mp.handlers = handlers || {};
    },
    setAvatarColor(color) {
      if (color) game.mp.avatarColor = color;
    },
    getPlayerSkin() {
      return game.playerSkin || 'classic';
    },
    setPlayerSkin,
    getBestScore() {
      return Number(records.bestScore) || 0;
    },
    getUnlockedSkins() {
      return Array.isArray(records.unlockedSkins) ? [...records.unlockedSkins] : ['classic'];
    },
    recordExternalScore(scoreVal) {
      return checkSkinUnlocks(scoreVal);
    },
    reloadSoloGhost() {
      return fetchTopSoloGhost();
    },
    isSoloGhostEnabled() {
      return Boolean(game.soloGhostEnabled);
    },
    setSoloGhostEnabled,
    playCountdownBeep(isGo) {
      SFX.unlock();
      SFX.countdownBeep(Boolean(isGo));
    },
    setMode,
    getMode() {
      return game.mode;
    },
    getLastSoloResult() {
      return {
        score: Number(game.score) || 0,
        stockPrice: Number(game.stockPrice) || START_PRICE,
        level: (Number(game.levelIndex) || 0) + 1,
        victory: game.mode === 'victory',
        skin: game.playerSkin || 'classic',
        ghost: game.soloGhostReplayCache || buildCompactSoloGhostReplay()
      };
    },
    startSolo(levelIdx) {
      game.mp.active = false;
      game.daily.active = false;
      syncDailyHudBadge();
      startNewCampaign(levelIdx || 0);
    },
    startDailyChallenge,
    isDailyActive() {
      return Boolean(game.daily.active);
    }
  };

  /* =========================================================
     MAIN LOOP (FIXED TIMESTEP ACCUMULATOR)
  ========================================================= */
  let lastTs = performance.now();
  let accum = 0;

  function frame(ts) {
    const delta = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    accum += delta;

    while (accum >= FIXED_DT) {
      updateFixed(FIXED_DT);
      accum -= FIXED_DT;
    }
    render(ts / 1000);
    requestAnimationFrame(frame);
  }

  // Initial background preview setup
  updateRecordDisplays();
  loadLevel(0, false);
  setMode('start');
  fetchTopSoloGhost();
  if (window.BesiStockTracker) {
    window.BesiStockTracker.subscribe((quote) => {
      applyLiveStockUpdate(quote);
    });
  }
  requestAnimationFrame(frame);
})();
