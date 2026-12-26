(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.BesiDaily = api;
  if (typeof document !== 'undefined') {
    api.initBrowser();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'besi_daily_streak_v1';
  var NICK_STORAGE_KEY = 'besi_mp_nickname_v1';

  function parseDateKeyUtcDay(key) {
    var m = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return null;
    return Math.floor(Date.UTC(y, mo - 1, d) / 86400000);
  }

  function computeNextDailyStreak(prev, run) {
    var p = prev && typeof prev === 'object' ? prev : {};
    var r = run && typeof run === 'object' ? run : {};
    var prevStreak = Math.max(0, Math.round(Number(p.streak) || 0));
    var prevBest = Math.max(0, Math.round(Number(p.bestScore) || 0));
    var prevDateKey = typeof p.lastDateKey === 'string' ? p.lastDateKey : '';
    var prevTodayScore = Math.max(0, Math.round(Number(p.todayScore) || 0));

    var dateKey = typeof r.dateKey === 'string' ? r.dateKey : '';
    var score = Math.max(0, Math.round(Number(r.score) || 0));
    var prevDay = parseDateKeyUtcDay(prevDateKey);
    var curDay = parseDateKeyUtcDay(dateKey);

    var nextStreak = prevStreak;
    var nextTodayScore = score;
    if (curDay !== null && prevDay !== null) {
      if (curDay === prevDay) {
        nextStreak = Math.max(1, prevStreak);
        nextTodayScore = Math.max(prevTodayScore, score);
      } else if (curDay - prevDay === 1) {
        nextStreak = prevStreak + 1;
      } else if (curDay > prevDay) {
        nextStreak = 1;
      } else {
        nextStreak = Math.max(1, prevStreak);
      }
    } else if (curDay !== null) {
      nextStreak = 1;
    }

    return {
      streak: nextStreak,
      lastDateKey: curDay !== null ? dateKey : prevDateKey,
      bestScore: Math.max(prevBest, score),
      todayScore: nextTodayScore
    };
  }

  function initBrowser() {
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
    var goResultEl = document.getElementById('dailyGoResult');
    var vicResultEl = document.getElementById('dailyVicResult');

    var latestInfo = null;

    function readStreak() {
      try {
        var raw = localStorage.getItem(STORAGE_KEY);
        var obj = raw ? JSON.parse(raw) : {};
        return {
          streak: Math.max(0, Number(obj.streak) || 0),
          lastDateKey: typeof obj.lastDateKey === 'string' ? obj.lastDateKey : '',
          bestScore: Math.max(0, Number(obj.bestScore) || 0),
          todayScore: Math.max(0, Number(obj.todayScore) || 0)
        };
      } catch (_) {
        return { streak: 0, lastDateKey: '', bestScore: 0, todayScore: 0 };
      }
    }

    function writeStreak(next) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch (_) {}
    }

    function readNickname() {
      try {
        var n = localStorage.getItem(NICK_STORAGE_KEY);
        if (n && n.trim()) return n.trim().slice(0, 16);
      } catch (_) {}
      return 'BESI-Ing';
    }

    function setEndResultText(victory, text) {
      var target = victory ? vicResultEl : goResultEl;
      var other = victory ? goResultEl : vicResultEl;
      if (other) {
        other.textContent = '';
        other.classList.remove('active');
      }
      if (target) {
        target.textContent = text;
        target.classList.toggle('active', Boolean(text));
      }
    }

    function setSoloSubmitVisible(visible) {
      var boxes = document.querySelectorAll('.solo-submit-box');
      for (var i = 0; i < boxes.length; i++) {
        boxes[i].hidden = !visible;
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
        tdRank.textContent = String(entry.rank || idx + 1);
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
      var todayPart = s.lastDateKey && latestInfo && s.lastDateKey === latestInfo.dateKey
        ? ' · Heute: ' + s.todayScore + ' Pkt.'
        : '';
      streakEl.textContent = 'Deine Daily-Serie: ' + s.streak + ' · Bestwert: ' + s.bestScore + ' Pkt.' + todayPart;
    }

    function loadDaily() {
      if (statusEl) statusEl.textContent = 'Lade Tages-Challenge …';
      return fetch('/api/daily-leaderboard', { cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (data) {
          latestInfo = data;
          if (subtitle) {
            var reg = data.regime ? ' · ' + String(data.regime).toUpperCase() : '';
            subtitle.textContent = 'Daily #' + data.dailyNumber + ' · ' + data.dateKey + ' · Seed ' + data.seedLabel + reg;
          }
          renderRows(data.entries || []);
          if (statusEl) statusEl.textContent = '';
          updateStreakLine();
          return data;
        })
        .catch(function () {
          if (statusEl) statusEl.textContent = 'Tages-Challenge konnte gerade nicht geladen werden.';
          return null;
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

    function launchDailyRun(info) {
      if (!info || !window.BesiGame || typeof window.BesiGame.startDailyChallenge !== 'function') {
        if (statusEl) statusEl.textContent = 'Daily-Challenge konnte nicht gestartet werden.';
        return;
      }
      closeDaily();
      window.BesiGame.startDailyChallenge(info);
    }

    if (btnOpen) btnOpen.addEventListener('click', openDaily);
    if (btnClose) btnClose.addEventListener('click', closeDaily);
    if (btnRefresh) btnRefresh.addEventListener('click', loadDaily);
    if (overlay) {
      overlay.addEventListener('click', function (ev) {
        if (ev.target === overlay) closeDaily();
      });
    }
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && overlay && overlay.classList.contains('active')) {
        closeDaily();
      }
    });

    if (btnPlay) {
      btnPlay.addEventListener('click', function () {
        if (latestInfo && latestInfo.seed) {
          launchDailyRun(latestInfo);
          return;
        }
        btnPlay.disabled = true;
        loadDaily().then(function (data) {
          btnPlay.disabled = false;
          if (data && data.seed) {
            launchDailyRun(data);
          }
        });
      });
    }

    if (btnShare) {
      btnShare.addEventListener('click', function () {
        var num = latestInfo ? latestInfo.dailyNumber : 1;
        var s = readStreak();
        var txt = '🏃 BESI Super Run Daily #' + num + ' · Bestwert ' + s.bestScore + ' Pkt. · Serie ' + s.streak + '\nhttps://besirunner.terfens.me';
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

    window.addEventListener('besigame:dailyend', function (ev) {
      var detail = ev && ev.detail ? ev.detail : null;
      if (!detail || !detail.dateKey) return;

      setSoloSubmitVisible(false);
      var nextStreak = computeNextDailyStreak(readStreak(), {
        dateKey: detail.dateKey,
        score: detail.score
      });
      writeStreak(nextStreak);
      updateStreakLine();

      var num = Number(detail.dailyNumber) || 1;
      var score = Math.max(0, Math.round(Number(detail.score) || 0));
      var baseMsg = 'Daily #' + num + ': ' + score + ' Pkt. · Serie: ' + nextStreak.streak;

      if (score <= 0) {
        setEndResultText(Boolean(detail.victory), baseMsg + ' (mind. 1 Punkt für die Rangliste)');
        return;
      }

      setEndResultText(Boolean(detail.victory), baseMsg + ' · Übertrage in Tages-Rangliste …');
      fetch('/api/daily-score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dateKey: detail.dateKey,
          name: readNickname(),
          score: score,
          runTimeMs: Math.max(0, Math.round(Number(detail.runTimeMs) || 0)),
          skin: detail.skin || 'classic'
        })
      })
        .then(function (r) {
          return r.json().then(function (j) {
            return { ok: r.ok && j && j.ok, data: j };
          });
        })
        .then(function (res) {
          if (!res.ok) {
            throw new Error((res.data && res.data.error) || 'Fehler');
          }
          latestInfo = res.data;
          var entries = Array.isArray(res.data.entries) ? res.data.entries : [];
          renderRows(entries);
          var myId = res.data.entry && res.data.entry.id;
          var found = null;
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].id === myId) {
              found = entries[i];
              break;
            }
          }
          var rankTxt = found ? ' · Rang #' + found.rank : ' · Gespeichert';
          setEndResultText(Boolean(detail.victory), 'Daily #' + num + rankTxt + ' · ' + score + ' Pkt. · Serie: ' + nextStreak.streak);
        })
        .catch(function () {
          setEndResultText(Boolean(detail.victory), baseMsg + ' (Speichern fehlgeschlagen)');
        });
    });

    window.addEventListener('besigame:soloend', function () {
      setSoloSubmitVisible(true);
      setEndResultText(false, '');
      setEndResultText(true, '');
    });
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    computeNextDailyStreak: computeNextDailyStreak,
    initBrowser: initBrowser
  };
});
