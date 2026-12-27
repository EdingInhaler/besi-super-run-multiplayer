(function (root) {
  'use strict';

  var TILE = 36;
  var ROWS = 15;
  var TRACK_WIDTH = 148;
  var CHECKPOINT_COL = 74;
  var GOAL_COL = 142;

  var THEME_PRESETS = [
    {
      id: 1,
      shortName: 'TAGEBAU & MINE',
      title: 'Online-Rennen · Rohstoffabbau (Mine & Tagebau)',
      theme: 'mine',
      platKind: 'lift',
      enemyTypes: ['miner', 'cart'],
      hazardType: 'rock',
      itemTypes: ['wafer', 'gear'],
      milestoneBonus: 20.0
    },
    {
      id: 2,
      shortName: 'CNC-PRÄZISION',
      title: 'Online-Rennen · Präzisionsfertigung (CNC-Werk)',
      theme: 'factory',
      platKind: 'crane',
      enemyTypes: ['welder', 'gear'],
      hazardType: 'steam',
      itemTypes: ['gear', 'wafer'],
      milestoneBonus: 26.0
    },
    {
      id: 3,
      shortName: 'REINRAUM',
      title: 'Online-Rennen · Reinraum & Hybrid Bonding',
      theme: 'cleanroom',
      platKind: 'shuttle',
      enemyTypes: ['dust', 'esd'],
      hazardType: 'laser',
      itemTypes: ['wafer', 'gear'],
      milestoneBonus: 34.0
    },
    {
      id: 4,
      shortName: 'WELTMARKT',
      title: 'Online-Rennen · Weltmarkt & Börsen-Sprint',
      theme: 'exchange',
      platKind: 'crane',
      enemyTypes: ['bottleneck', 'bug'],
      hazardType: 'laser',
      itemTypes: ['wafer', 'gear'],
      milestoneBonus: 42.0
    },
    {
      id: 5,
      shortName: 'KARWENDEL-NACHT',
      title: 'Online-Rennen · Karwendel-Nacht (Alpin)',
      theme: 'karwendel',
      platKind: 'shuttle',
      enemyTypes: ['dust', 'esd'],
      hazardType: 'laser',
      itemTypes: ['wafer', 'gear'],
      milestoneBonus: 50.0
    }
  ];

  function mulberry32(seed) {
    var t = (Number(seed) >>> 0) || 1;
    return function () {
      t = (t + 0x6d2b79f5) >>> 0;
      var x = Math.imul(t ^ (t >>> 15), 1 | t);
      x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeGrid(width) {
    var grid = [];
    for (var r = 0; r < ROWS; r++) {
      var row = [];
      for (var c = 0; c < width; c++) row.push('.');
      grid.push(row);
    }
    return grid;
  }

  function fillGround(grid, startCol, endCol, gaps) {
    var gapSet = new Set();
    for (var i = 0; i < gaps.length; i++) {
      for (var c = gaps[i][0]; c <= gaps[i][1]; c++) {
        gapSet.add(c);
      }
    }
    for (var col = startCol; col <= endCol; col++) {
      if (!gapSet.has(col)) {
        grid[12][col] = '#';
        grid[13][col] = '#';
        grid[14][col] = '#';
      }
    }
  }

  function setRow(grid, row, startCol, endCol, pattern) {
    for (var c = startCol; c <= endCol; c++) {
      if (c >= 0 && c < grid[0].length) {
        grid[row][c] = pattern[(c - startCol) % pattern.length];
      }
    }
  }

  function setCol(grid, col, r1, r2, ch) {
    for (var r = r1; r <= r2; r++) {
      grid[r][col] = ch;
    }
  }

  function buildSeededLevel(seed, themeIndex) {
    var idx = Math.max(0, Math.min(THEME_PRESETS.length - 1, Number(themeIndex) || 0));
    var preset = THEME_PRESETS[idx];
    var rng = mulberry32(seed);

    function randInt(min, max) {
      return Math.floor(rng() * (max - min + 1)) + min;
    }

    function pick(arr) {
      return arr[randInt(0, arr.length - 1)];
    }

    var grid = makeGrid(TRACK_WIDTH);
    var gaps = [];
    var platforms = [];
    var enemies = [];
    var hazards = [];
    var items = [];
    var starCount = 0;

    // Opening starter question block trio
    setRow(grid, 9, 8, 10, 'B?B');
    for (var i = 0; i < 3; i++) {
      items.push({ type: preset.itemTypes[i % preset.itemTypes.length], col: 8 + i, row: 7 });
    }

    // Generate deterministic chunks across two halves: [15..67] and [79..135]
    function generateSpan(startCol, endCol) {
      var c = startCol;
      while (c < endCol - 6) {
        var roll = rng();

        if (roll < 0.24 && c + 7 <= endCol) {
          // Wide pit (4 tiles) ALWAYS bridged by moving platform
          var pitLen = 4;
          var gapStart = c + 1;
          var gapEnd = gapStart + pitLen - 1;
          gaps.push([gapStart, gapEnd]);
          platforms.push({
            x: gapStart * TILE,
            y: (10 + (rng() < 0.5 ? 0.3 : -0.2)) * TILE,
            w: 3 * TILE,
            h: 16,
            minX: (gapStart - 0.5) * TILE,
            maxX: (gapEnd + 1.5) * TILE,
            vx: 72 + randInt(0, 26),
            vy: 0,
            kind: preset.platKind
          });
          var arcType = pick(preset.itemTypes);
          for (var a = 0; a < 3; a++) {
            items.push({ type: arcType, col: gapStart + a, row: 8 });
          }
          c = gapEnd + randInt(4, 5);
        } else if (roll < 0.44 && c + 5 <= endCol) {
          // Compact jump pit (2 or 3 tiles)
          var smallLen = randInt(2, 3);
          var sgStart = c + 1;
          var sgEnd = sgStart + smallLen - 1;
          gaps.push([sgStart, sgEnd]);
          var sType = pick(preset.itemTypes);
          for (var b = 0; b < smallLen; b++) {
            items.push({ type: sType, col: sgStart + b, row: 9 });
          }
          if (rng() < 0.5 && c + 6 < endCol) {
            enemies.push({ type: pick(preset.enemyTypes), col: sgEnd + 2, row: 11 });
          }
          c = sgEnd + randInt(3, 5);
        } else if (roll < 0.72 && c + 8 <= endCol) {
          // Elevated platform / conveyor + upper bonus blocks
          var platStart = c + 1;
          var platLen = randInt(4, 6);
          var useConveyor = preset.theme !== 'cleanroom' && rng() < 0.45;
          var pat = useConveyor ? (rng() < 0.5 ? '>' : '<') : '=';
          setRow(grid, 10, platStart, platStart + platLen - 1, pat.repeat(platLen));

          if (platLen >= 5 && rng() < 0.7) {
            var blockStart = platStart + 1;
            var giveStar = starCount < 2 && rng() < 0.35;
            if (giveStar) starCount++;
            setRow(grid, 7, blockStart, blockStart + 2, giveStar ? 'B*B' : 'B?B');
          }

          enemies.push({
            type: pick(preset.enemyTypes),
            col: platStart + Math.floor(platLen / 2),
            row: 9
          });
          if (rng() < 0.65) {
            enemies.push({
              type: pick(preset.enemyTypes),
              col: platStart + 1,
              row: 11
            });
          }

          var rowItemType = pick(preset.itemTypes);
          for (var m = 0; m < 3; m++) {
            items.push({ type: rowItemType, col: platStart + 1 + m, row: 8 });
          }
          c = platStart + platLen + randInt(3, 4);
        } else if (roll < 0.88 && c + 7 <= endCol) {
          // Stepped barricade / terrain + hazard
          var stCol = c + 1;
          setCol(grid, stCol, 11, 11, '#');
          setCol(grid, stCol + 1, 10, 11, '#');
          if (preset.hazardType === 'rock') {
            hazards.push({ type: 'rock', col: stCol + 4, row: 2, triggerDist: 135 });
          } else if (preset.hazardType === 'steam') {
            hazards.push({ type: 'steam', col: stCol + 4, row: 12, phase: Number((rng() * 1.8).toFixed(2)) });
          } else {
            hazards.push({ type: 'laser', col: stCol + 4, row: 10, heightTiles: 3, phase: Number((rng() * 1.4).toFixed(2)) });
          }
          items.push({ type: 'wafer', col: stCol + 1, row: 8 });
          items.push({ type: 'gear', col: stCol + 2, row: 8 });
          c = stCol + randInt(6, 7);
        } else {
          // Fast sprint stretch with low block trio & enemy
          var bCol = c + 2;
          var blk = starCount < 2 && rng() < 0.3 ? 'B*B' : '?B?';
          if (blk.indexOf('*') !== -1) starCount++;
          setRow(grid, 9, bCol, bCol + 2, blk);
          enemies.push({ type: pick(preset.enemyTypes), col: bCol + 3, row: 11 });
          var itemT = pick(preset.itemTypes);
          for (var j = 0; j < 3; j++) {
            items.push({ type: itemT, col: bCol + j, row: 8 });
          }
          c = bCol + randInt(5, 7);
        }
      }
    }

    generateSpan(15, 68);

    // Checkpoint safe hub around col 74
    setRow(grid, 9, CHECKPOINT_COL - 2, CHECKPOINT_COL, 'B?B');
    items.push({ type: 'star', col: CHECKPOINT_COL, row: 7 });

    generateSpan(79, 136);

    // Final sprint stairs & goal line at 142
    setCol(grid, 138, 11, 11, '#');
    setCol(grid, 139, 10, 11, '#');
    items.push({ type: 'wafer', col: 138, row: 9 });
    items.push({ type: 'wafer', col: 139, row: 8 });
    items.push({ type: 'star', col: 140, row: 8 });

    fillGround(grid, 0, TRACK_WIDTH - 1, gaps);

    var cfg = {
      id: preset.id,
      shortName: preset.shortName,
      title: preset.title,
      theme: preset.theme,
      width: TRACK_WIDTH,
      parTime: 95,
      milestoneBonus: preset.milestoneBonus,
      checkpointCol: CHECKPOINT_COL,
      goalCol: GOAL_COL
    };

    return {
      cfg: cfg,
      grid: grid,
      platforms: platforms,
      enemies: enemies,
      hazards: hazards,
      items: items
    };
  }

  var api = {
    TILE: TILE,
    ROWS: ROWS,
    TRACK_WIDTH: TRACK_WIDTH,
    CHECKPOINT_COL: CHECKPOINT_COL,
    GOAL_COL: GOAL_COL,
    THEME_PRESETS: THEME_PRESETS,
    mulberry32: mulberry32,
    buildSeededLevel: buildSeededLevel
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BesiSeededTrack = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
