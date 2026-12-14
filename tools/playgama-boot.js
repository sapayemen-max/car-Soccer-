// playgama-boot.js (copied to playgama/boot.js by tools/build-playgama.mjs): starts the Playgama Bridge before anything
// of the game loads, reads the saved data from Bridge storage, then imports the game (game.js) and tells the platform
// when it can be played. The game reaches the Bridge only through window.PG.
(function () {
  'use strict';
  var KEYS = ['carsoccer.loadout', 'carsoccer.design', 'carsoccer.settings', 'carsoccer.name', 'carsoccer.muted'];
  var B = window.bridge, ok = false;
  var data = {}, dirty = {}, saveTimer = 0;
  var sound = null, userMuted = false, platformAudio = true, why = {};

  function flush() {
    saveTimer = 0; var keys = Object.keys(dirty); if (!keys.length || !ok) return;
    var vals = keys.map(function (k) { return data[k]; }); dirty = {};
    try { B.storage.set(keys, vals).catch(function () { }); } catch (e) { }
  }
  // the same calls the game made to localStorage, kept in memory and written in one batch a moment after a change
  var store = {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) && data[k] != null ? String(data[k]) : null; },
    setItem: function (k, v) { v = String(v); if (data[k] === v) return; data[k] = v; dirty[k] = 1; if (!saveTimer) saveTimer = setTimeout(flush, 800); },
    removeItem: function (k) { delete data[k]; try { if (ok) B.storage.delete([k]).catch(function () { }); } catch (e) { } },
  };

  function applyAudio() {
    var paused = PG.paused, muted = userMuted || !platformAudio;
    if (sound) {
      sound.setMuted(muted);
      if (sound.ctx) { try { if (paused || muted) sound.ctx.suspend(); else if (sound.ok) sound.ctx.resume(); } catch (e) { } }
    }
    var b = document.getElementById('pgMute');
    if (b) { b.setAttribute('aria-pressed', String(muted)); b.setAttribute('aria-label', muted ? 'Sound on' : 'Sound off'); }
  }
  function setPaused(reason, on) {
    if (on) why[reason] = 1; else delete why[reason];
    var p = Object.keys(why).length > 0;
    if (p !== PG.paused) { PG.paused = p; if (p) flush(); }
    applyAudio();
  }
  function msg(m) { try { if (ok) B.platform.sendMessage(m); } catch (e) { } }

  var PG = window.PG = {
    store: store, paused: false, redraw: false, touch: false, lowMem: false, mapFile: 'meridian-dome.glb', language: 'en',
    offline: Promise.resolve(),
    progress: function (p) { try { if (ok) B.setGameLoadingProgress(p); } catch (e) { } },
    attachSound: function (s) {
      sound = s;
      var unlock = s.unlock.bind(s);
      s.unlock = function () { var r = unlock(); applyAudio(); return r; }; // a key press never wakes the sound while paused or muted
      applyAudio();
    },
    ready: function () {
      document.documentElement.classList.remove('pg-boot');
      PG.progress(100); msg('game_ready');
    },
    levelStarted: function () { msg('level_started'); },
    matchEnded: function (r, mine) {
      msg(r && r.winner === mine ? 'level_completed' : 'level_failed');
      PG.ad('match_end');
    },
    ad: function (placement) {
      try { if (ok && B.advertisement.isInterstitialSupported) B.advertisement.showInterstitial(placement); } catch (e) { }
    },
  };

  function start() {
    if (ok) {
      try { PG.language = B.platform.language || 'en'; } catch (e) { } // the game is in English, the fallback for every language
      // an iPad's Safari presents itself as a Mac, and the Bridge then reports a desktop: its OS check still says iOS
      try { PG.touch = B.device.type === 'mobile' || B.device.type === 'tablet' || B.device.os === 'ios' || B.device.os === 'android'; } catch (e) { }
      try { platformAudio = B.platform.isAudioEnabled !== false; } catch (e) { }
      try {
        B.platform.on(B.EVENT_NAME.AUDIO_STATE_CHANGED, function (on) { platformAudio = !!on; applyAudio(); });
        B.platform.on(B.EVENT_NAME.PAUSE_STATE_CHANGED, function (p) { setPaused('platform', !!p); });
        B.advertisement.on(B.EVENT_NAME.INTERSTITIAL_STATE_CHANGED, function (st) { setPaused('ad', st === 'opened'); });
        if (B.advertisement.interstitialState === 'opened') setPaused('ad', true);
      } catch (e) { }
    }
    // phones and tablets (iOS above all) give a tab far less graphics memory: a smaller map and lighter graphics
    var iosLike = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!ok && iosLike) PG.touch = true;
    PG.lowMem = PG.touch || iosLike;
    // a phone (a small screen) gets the lightest map, a tablet the half-size one, a computer the original
    var small = Math.min(screen.width, screen.height) < 600;
    PG.mapFile = !PG.lowMem ? 'meridian-dome.glb' : small ? 'meridian-dome-phone.glb' : 'meridian-dome-tablet.glb';
    if (PG.touch) document.documentElement.classList.add('pg-touch');
    document.addEventListener('visibilitychange', function () { setPaused('hidden', document.hidden); PG.redraw = true; });
    addEventListener('resize', function () { PG.redraw = true; });
    // an ad covers the page: if the player can click or press keys in the game, no ad is open any more, even if
    // its closing was never reported, so the game does not stay frozen
    var unstick = function () { if (!document.hidden && (why.ad || why.platform)) { delete why.ad; delete why.platform; setPaused('ad', false); } };
    addEventListener('pointerdown', unstick, true); addEventListener('keydown', unstick, true);
    addEventListener('pagehide', flush);
    userMuted = store.getItem('carsoccer.muted') === '1';
    var mb = document.getElementById('pgMute');
    if (mb) mb.addEventListener('click', function () {
      userMuted = !userMuted; store.setItem('carsoccer.muted', userMuted ? '1' : '0');
      if (sound && !userMuted) sound.unlock();
      applyAudio(); mb.blur();
    });
    applyAudio();
    PG.progress(30);
    import('./game.js').catch(function (e) {
      document.documentElement.classList.remove('pg-boot');
      var el = document.getElementById('err'); if (el) { el.textContent = 'The game could not start: ' + (e && e.message ? e.message : e); el.style.display = 'block'; }
    });
  }

  // the Bridge gets 10 seconds to start; past that the game starts without it rather than staying on a blank page
  var init = B && B.initialize ? Promise.race([B.initialize(), new Promise(function (r, j) { setTimeout(function () { j(new Error('bridge timeout')); }, 10000); })]) : Promise.reject(new Error('no bridge'));
  init.then(function () { ok = true; PG.progress(10); return B.storage.get(KEYS); })
    .then(function (vals) { if (vals) KEYS.forEach(function (k, i) { if (vals[i] != null) data[k] = typeof vals[i] === 'string' ? vals[i] : JSON.stringify(vals[i]); }); })
    .catch(function () { })
    .then(start);
})();
