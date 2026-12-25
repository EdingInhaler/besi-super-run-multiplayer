(function () {
  'use strict';

  var STORAGE_KEY = 'besi_daily_streak_v1';
  var btnOpen = document.getElementById('daily-challenge-btn');
  var overlay = document.getElementById('overlayDaily');
  var btnClose = document.getElementById('btnDailyClose');
  var btnRefresh = document.getElementById('btnDailyRefresh');
  var btnShare = document.getElementById('btnDailyShare');
  var btnPlay = document.getElementById('btnDailyPlay');
  var subtitle = document.getElementById('dailySubtitle');
  var streakEl = document.getElementById('dailyStreakText');
  var statusEl = document.getElementById('dailyStatusMsg');
  var rowsEl = document.getElementById('dailyRows');

  var latestInfo = null;

  function readStreak() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var obj = raw ? JSON.parse(raw) : {};
      return {
        streak: Number(obj.streak) || 0,
        lastDateKey: typeof obj.lastDateKey === 'string' ? obj.lastDateKey : '',
        bestScore: Number(obj.bestScore) || 0
      };
    } catch (_) {
      return { streak: 0, lastDateKey: '', bestScore: 0 };
    }
  }

  function renderRows(entries) {
    if (!rowsEl) return;
    rowsEl.textContent = '';
    if (!Array.isArray(entries) || entries.length === 0) {
      var tr = document.createElement('tr');
      var td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = 'Heute noch keine Einträge – sei der Erste!';
      tr.appendChild(td);
      rowsEl.appendChild(tr);
      return;
    }
    entries.forEach(function (entry, idx) {
      var tr = document.createElement('tr');
      var tdRank = document.createElement('td');
      tdRank.textContent = String(idx + 1);
      var tdName = document.createElement('td');
      tdName.textContent = String(entry.name || 'BESI-Ing');
      var tdScore = document.createElement('td');
      tdScore.textContent = String(Number(entry.score) || 0);
      var tdTime = document.createElement('td');
      var secs = (Number(entry.runTimeMs) || 0) / 1000;
      tdTime.textContent = secs > 0 ? secs.toFixed(1).replace('.', ',') + ' s' : '–';
      tr.appendChild(tdRank);
      tr.appendChild(tdName);
      tr.appendChild(tdScore);
      tr.appendChild(tdTime);
      rowsEl.appendChild(tr);
    });
  }

  function updateStreakLine() {
    if (!streakEl) return;
    var s = readStreak();
    streakEl.textContent = 'Deine Daily-Serie: ' + s.streak + ' · Bestwert: ' + s.bestScore + ' Pkt.';
  }

  function loadDaily() {
    if (statusEl) statusEl.textContent = 'Lade Tages-Challenge …';
    fetch('/api/daily-leaderboard', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        latestInfo = data;
        if (subtitle) {
          subtitle.textContent = 'Daily #' + data.dailyNumber + ' · ' + data.dateKey + ' · Seed ' + data.seedLabel;
        }
        renderRows(data.entries || []);
        if (statusEl) statusEl.textContent = '';
        updateStreakLine();
      })
      .catch(function () {
        if (statusEl) statusEl.textContent = 'Tages-Challenge konnte gerade nicht geladen werden.';
      });
  }

  function openDaily() {
    if (!overlay) return;
    overlay.classList.add('active');
    loadDaily();
  }

  function closeDaily() {
    if (!overlay) return;
    overlay.classList.remove('active');
  }

  if (btnOpen) btnOpen.addEventListener('click', openDaily);
  if (btnClose) btnClose.addEventListener('click', closeDaily);
  if (btnRefresh) btnRefresh.addEventListener('click', loadDaily);
  if (btnPlay) {
    btnPlay.addEventListener('click', function () {
      closeDaily();
      var startBtn = document.getElementById('btnStartGame');
      if (startBtn) startBtn.click();
    });
  }
  if (btnShare) {
    btnShare.addEventListener('click', function () {
      var num = latestInfo ? latestInfo.dailyNumber : 1;
      var s = readStreak();
      var txt = '🏃 BESI Super Run Daily #' + num + ' · ' + s.bestScore + ' Pkt.\nhttps://besirunner.terfens.me';
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(txt).then(function () {
          if (statusEl) statusEl.textContent = 'Teilen-Text kopiert!';
        }).catch(function () {
          if (statusEl) statusEl.textContent = txt;
        });
      } else if (statusEl) {
        statusEl.textContent = txt;
      }
    });
  }
})();
