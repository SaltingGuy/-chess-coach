/*
 * lichess.js — Mirage on Lichess (a Lichess BOT account driven from this page).
 *
 * Uses the official Lichess Bot API (lichess.org/api, CORS-enabled for /api/ with a Bearer token):
 *   GET  /api/account                         who the token belongs to (title "BOT" once upgraded)
 *   POST /api/bot/account/upgrade             one-time, irreversible upgrade (account must have no games)
 *   GET  /api/stream/event                    ndjson: challenge, gameStart, gameFinish, challengeDeclined…
 *   POST /api/challenge/{id}/accept|decline   answer a challenge
 *   GET  /api/bot/game/stream/{id}            ndjson: gameFull, then gameState lines
 *   POST /api/bot/game/{id}/move/{uci}        play a move
 *   POST /api/bot/game/{id}/chat              say hello
 *   GET  /api/bot/online                      ndjson list of online bots
 *   POST /api/challenge/{username}            challenge a bot
 *
 * The token is kept only on this device (its own localStorage key; never in progress, backups or sync).
 * One game at a time. Lichess asks for one request at a time and a full minute's pause after HTTP 429.
 * The runner keeps going while you use other screens of the app (it stops if the page is closed).
 */
(function (root) {
  'use strict';
  var CT = root.CT;
  var TOKEN_KEY = 'ct-lichess-token', SETTINGS_KEY = 'ct-lichess-settings', GAMES_KEY = 'ct-lichess-games';
  var base = 'https://lichess.org', fetchFn = function () { return root.fetch.apply(root, arguments); };

  var DEFAULTS = {
    level: 8, acceptHumans: false, rated: false, speeds: { blitz: true, rapid: true, classical: true },
    minLimit: 180, auto: false, autoMin: 1000, autoMax: 2000, autoLimit: 600, autoInc: 5, greet: true
  };

  /* ---------------- storage (device only) ---------------- */
  function ls() { try { return root.localStorage; } catch (e) { return null; } }
  function getToken() { var s = ls(); return (s && s.getItem(TOKEN_KEY)) || ''; }
  function setToken(t) { var s = ls(); if (!s) return; if (t) s.setItem(TOKEN_KEY, String(t).trim()); else s.removeItem(TOKEN_KEY); }
  function settings() {
    var s = ls(), v = {};
    try { v = JSON.parse((s && s.getItem(SETTINGS_KEY)) || '{}') || {}; } catch (e) { v = {}; }
    var out = Object.assign({}, DEFAULTS, v);
    out.speeds = Object.assign({}, DEFAULTS.speeds, v.speeds || {});
    return out;
  }
  function saveSettings(patch) { var s = ls(), cur = settings(); Object.assign(cur, patch); if (s) s.setItem(SETTINGS_KEY, JSON.stringify(cur)); emit(); return cur; }
  function games() { var s = ls(); try { return JSON.parse((s && s.getItem(GAMES_KEY)) || '[]') || []; } catch (e) { return []; } }
  function saveGame(g) { var s = ls(), list = games().filter(function (x) { return x.id !== g.id; }); list.push(g); if (s) s.setItem(GAMES_KEY, JSON.stringify(list.slice(-200))); }

  /* ---------------- HTTP ---------------- */
  function request(method, path, body) {
    var tok = getToken();
    if (!tok) return Promise.reject(new Error('No Lichess token saved yet.'));
    var opts = { method: method, headers: { Authorization: 'Bearer ' + tok } };
    if (body) { opts.headers['Content-Type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(body).toString(); }
    return fetchFn(base + path, opts).then(function (r) {
      if (r.status === 429) { pauseUntil = Date.now() + 61000; throw httpErr(r, 'Lichess says: too many requests. Waiting a minute.'); }
      if (r.status === 401) throw httpErr(r, 'Lichess refused the token (401). Check that it is correct and has not been deleted.');
      if (!r.ok) return r.text().then(function (t) { var msg = t; try { var j = JSON.parse(t); msg = j.error || j.message || t; } catch (e) { /* plain text */ } throw httpErr(r, 'Lichess error ' + r.status + ': ' + String(msg).slice(0, 200)); });
      return r;
    });
  }
  function httpErr(r, msg) { var e = new Error(msg); e.status = r.status; return e; }
  function json(method, path, body) { return request(method, path, body).then(function (r) { return r.json(); }); }

  /** Read an ndjson stream line by line. Resolves when the stream ends. */
  function stream(path, onObj, signal) {
    var tok = getToken();
    return fetchFn(base + path, { headers: { Authorization: 'Bearer ' + tok }, signal: signal }).then(function (r) {
      if (r.status === 429) { pauseUntil = Date.now() + 61000; throw httpErr(r, 'Lichess says: too many requests. Waiting a minute.'); }
      if (!r.ok) throw httpErr(r, 'Lichess stream error ' + r.status);
      var reader = r.body.getReader(), dec = new TextDecoder(), buf = '';
      function pump() {
        return reader.read().then(function (x) {
          if (x.done) { if (buf.trim()) handle(buf); return; }
          buf += dec.decode(x.value, { stream: true });
          var lines = buf.split('\n'); buf = lines.pop();
          lines.forEach(handle);
          return pump();
        });
      }
      function handle(line) { line = line.trim(); if (!line) return; var o; try { o = JSON.parse(line); } catch (e) { return; } try { onObj(o); } catch (e) { log('⚠ ' + e.message); } }
      return pump();
    });
  }
  function ndjsonList(path) {
    var out = [];
    return stream(path, function (o) { out.push(o); }).then(function () { return out; });
  }

  /* ---------------- account ---------------- */
  var me = null;
  function account() { return json('GET', '/api/account').then(function (a) { me = a; emit(); return a; }); }
  function isBot(a) { return !!a && a.title === 'BOT'; }
  function upgrade() {
    return request('POST', '/api/bot/account/upgrade').then(function () { log('✓ Account upgraded to a BOT account.'); return account(); });
  }
  function onlineBots(nb) { return ndjsonList('/api/bot/online?nb=' + (nb || 50)); }
  function challenge(username, o) {
    o = o || {};
    var s = settings();
    return json('POST', '/api/challenge/' + encodeURIComponent(username), {
      rated: String(o.rated != null ? o.rated : s.rated), 'clock.limit': String(o.limit || s.autoLimit), 'clock.increment': String(o.inc != null ? o.inc : s.autoInc),
      color: 'random', variant: 'standard'
    }).then(function (r) { log('→ Challenged ' + username + ' (' + Math.round((o.limit || s.autoLimit) / 60) + '+' + (o.inc != null ? o.inc : s.autoInc) + ').'); lastChallenged[username.toLowerCase()] = Date.now(); return r; });
  }

  /* ---------------- decisions (pure, tested) ---------------- */
  /** Should Mirage accept this challenge? Returns {ok} or {ok:false, reason (a Lichess decline reason), why}. */
  function decide(c, s, busy) {
    if (busy) return { ok: false, reason: 'later', why: 'already playing a game' };
    if (!c.variant || c.variant.key !== 'standard') return { ok: false, reason: 'standard', why: 'only standard chess' };
    var tc = c.timeControl || {};
    if (tc.type !== 'clock') return { ok: false, reason: 'timeControl', why: 'only games with a clock' };
    if ((tc.limit || 0) < s.minLimit) return { ok: false, reason: 'tooFast', why: 'too fast for Mirage to think' };
    if (!s.speeds[c.speed]) return { ok: false, reason: c.speed === 'classical' || c.speed === 'correspondence' ? 'tooSlow' : 'tooFast', why: c.speed + ' games are switched off' };
    var bot = c.challenger && c.challenger.title === 'BOT';
    if (!bot && !s.acceptHumans) return { ok: false, reason: 'onlyBot', why: 'only bots (people are switched off)' };
    if (c.rated && !s.rated) return { ok: false, reason: 'casual', why: 'casual games only' };
    return { ok: true };
  }

  /** Lower Mirage's level when its clock runs low, so it never loses on time. */
  function clockLevel(level, myMs, incMs) {
    var t = (myMs || 0) + 20 * (incMs || 0);
    if (t < 20000) return 1;
    if (t < 60000) return Math.min(level, 3);
    if (t < 150000) return Math.min(level, 5);
    return level;
  }

  /** Rebuild the game from Lichess's UCI move list. Returns {game, sans} or throws. */
  function replay(uciMoves) {
    var g = new CT.Chess(), sans = [];
    uciMoves.forEach(function (u) {
      var m = g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      if (!m) throw new Error('Could not follow the move list at ' + u);
      sans.push(m.san);
    });
    return { game: g, sans: sans };
  }

  /* ---------------- the runner ---------------- */
  var lastGame = null;
  var running = false, abort = null, current = null, pauseUntil = 0, listeners = [], logLines = [], lastChallenged = {}, autoTimer = null, wakeLock = null;
  var stats = { accepted: 0, declined: 0 };

  function log(msg) {
    var t = new Date(), hh = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
    logLines.push(hh + '  ' + msg); if (logLines.length > 80) logLines.shift(); emit();
  }
  function on(fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; }
  function emit() { listeners.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } }); }
  function status() { return { running: running, me: me, current: current, last: lastGame, log: logLines.slice(), pausedFor: Math.max(0, pauseUntil - Date.now()), stats: stats }; }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function start() {
    if (running) return Promise.resolve();
    if (!getToken()) return Promise.reject(new Error('Save your Lichess token first.'));
    running = true; emit();
    return account().then(function (a) {
      if (!isBot(a)) { running = false; emit(); throw new Error('This account is not a BOT account yet. Upgrade it first (step 2).'); }
      log('▶ Mirage is online as ' + a.username + '.');
      keepAwake(true);
      var sf = CT.Stockfish ? Promise.race([CT.Stockfish.init(), wait(15000).then(function () { return false; })]) : Promise.resolve(false);
      return sf.then(function (ok) {
        log(ok ? '✓ Stockfish ready.' : '⚠ Stockfish could not load: Mirage will use the much weaker built-in engine.');
        listen();
        if (settings().auto) scheduleAuto(3000);
      });
    }, function (e) { running = false; emit(); throw e; });
  }

  function stop() {
    running = false;
    if (abort) { try { abort.abort(); } catch (e) { /* ignore */ } abort = null; }
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    keepAwake(false);
    log('■ Mirage stopped' + (current ? ' (the current game continues on Lichess without moves — it will lose on time unless you start again)' : '') + '.');
  }

  function listen() {
    if (!running) return;
    abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    stream('/api/stream/event', onEvent, abort && abort.signal).then(function () { reconnect('event stream closed'); }, function (e) {
      if (!running) return;
      log('⚠ ' + e.message); reconnect('');
    });
  }
  function reconnect(why) {
    if (!running) return;
    var delay = Math.max(5000, pauseUntil - Date.now());
    if (why) log('… ' + why + ', reconnecting in ' + Math.round(delay / 1000) + ' s.');
    setTimeout(listen, delay);
  }

  function onEvent(ev) {
    if (ev.type === 'challenge') {
      var c = ev.challenge;
      if (me && c.challenger && c.challenger.id === me.id) return; // our own outgoing challenge
      var d = decide(c, settings(), !!current);
      var who = (c.challenger && c.challenger.name) || '?';
      if (d.ok) { stats.accepted++; request('POST', '/api/challenge/' + c.id + '/accept').then(function () { log('✓ Accepted ' + who + ' (' + c.speed + (c.rated ? ', rated' : '') + ').'); }, function (e) { log('⚠ ' + e.message); }); }
      else { stats.declined++; request('POST', '/api/challenge/' + c.id + '/decline', { reason: d.reason }).then(function () { log('✗ Declined ' + who + ': ' + d.why + '.'); }, function () {}); }
    } else if (ev.type === 'gameStart') {
      var id = (ev.game && (ev.game.gameId || ev.game.id));
      if (id && (!current || current.id !== id)) playGame(id);
    } else if (ev.type === 'gameFinish') {
      if (settings().auto) scheduleAuto(60000);
    } else if (ev.type === 'challengeDeclined') {
      var ch = ev.challenge || {};
      log('✗ ' + ((ch.destUser && ch.destUser.name) || 'The bot') + ' declined' + (ch.declineReason ? ': ' + ch.declineReason : '') + '.');
      if (settings().auto) scheduleAuto(30000);
    }
  }

  function playGame(id) {
    var g = { id: id, color: null, opp: null, oppRating: null, mood: null, notes: [], thinkingPly: -1, sent: {}, greeted: false, sans: [] };
    current = g; emit();
    log('♟ Game started: lichess.org/' + id);
    stream('/api/bot/game/stream/' + id, function (o) {
      if (o.type === 'gameFull') {
        var mine = me && o.white && o.white.id === me.id;
        g.color = mine ? 'w' : 'b';
        var opp = mine ? o.black : o.white;
        g.opp = (opp && (opp.name || opp.id)) || (o.black && o.black.aiLevel ? 'Lichess AI' : '?');
        g.oppTitle = opp && opp.title; g.oppRating = (opp && opp.rating) || 1500; g.speed = o.speed; g.rated = !!o.rated;
        if (o.initialFen && o.initialFen !== 'startpos') { log('⚠ Custom starting position: Mirage only plays from the normal start. Resigning.'); request('POST', '/api/bot/game/' + id + '/resign').catch(function () {}); return; }
        if (settings().greet && !g.greeted) { g.greeted = true; request('POST', '/api/bot/game/' + id + '/chat', { room: 'player', text: 'Mirage here: sound traps only. Good luck!' }).catch(function () {}); }
        onState(g, o.state);
      } else if (o.type === 'gameState') onState(g, o);
    }).then(function () { endGame(g, null); }, function (e) { log('⚠ Game stream: ' + e.message); endGame(g, null); });
  }

  function onState(g, s) {
    var uci = (s.moves || '').split(' ').filter(Boolean), rp;
    try { rp = replay(uci); } catch (e) { log('⚠ ' + e.message); return; }
    g.sans = rp.sans; g.uci = uci; g.fen = rp.game.fen();
    g.lastMove = uci.length ? { from: uci[uci.length - 1].slice(0, 2), to: uci[uci.length - 1].slice(2, 4) } : null;
    g.clock = { w: s.wtime, b: s.btime, at: Date.now(), turn: uci.length % 2 === 0 ? 'w' : 'b' };
    scoreTraps(g);
    emit();
    if (s.status && s.status !== 'started' && s.status !== 'created') { endGame(g, s); return; }
    var turn = uci.length % 2 === 0 ? 'w' : 'b';
    if (turn !== g.color || g.thinkingPly === uci.length || g.sent[uci.length]) return;
    if (!running) return;
    g.thinkingPly = uci.length; g.thinking = true; emit();
    var myMs = g.color === 'w' ? s.wtime : s.btime;
    var lv = clockLevel(settings().level, myMs, g.color === 'w' ? s.winc : s.binc);
    // If the last move took too long for this clock (more than a 30th of the time left), think less.
    if (g.lastThink && g.lastThink > (myMs || 0) / 30) lv = Math.max(1, lv - 2);
    var t0 = Date.now();
    var useSF = !!(CT.Stockfish && CT.Stockfish.status().state === 'ready');
    CT.Mirage.move({ fen: rp.game.fen(), history: rp.sans.slice(), color: g.color, level: lv, opponentRating: g.oppRating, useStockfish: useSF, prevMood: g.mood }).then(function (r) {
      g.lastThink = Date.now() - t0; g.thinking = false; g.level = lv;
      if (current !== g) return;
      var m = new CT.Chess(rp.game.fen()).move(r.san);
      if (!m) throw new Error('Mirage chose an illegal move (' + r.san + ')');
      var u = m.from + m.to + (m.promotion || '');
      g.sent[uci.length] = u;
      log('♟ ' + (Math.floor(uci.length / 2) + 1) + (uci.length % 2 ? '…' : '.') + ' ' + r.san + '  (' + (g.lastThink / 1000).toFixed(1) + ' s, level ' + lv + ')');
      (r.notes || []).forEach(function (n) { g.notes.push(n); if (n.kind === 'mirage-trap') log('🎭 Trap set with ' + n.san + ': ' + n.bait + ' would lose (about ' + n.chance + '% likely).'); if (n.kind === 'mirage-mood') log('🎭 Mood: ' + CT.Mirage.MOODS[n.mood].name + '.'); });
      if (r.mood) g.mood = r.mood;
      return request('POST', '/api/bot/game/' + g.id + '/move/' + u).then(function () { emit(); });
    }).catch(function (e) {
      log('⚠ Move failed: ' + e.message);
      g.thinking = false; g.thinkingPly = -1; // allow a retry on the next state update
    });
  }

  /** Count traps that were set and the ones the opponent walked into. */
  function scoreTraps(g) {
    g.notes.forEach(function (n) {
      if (n.kind !== 'mirage-trap' || n.scored) return;
      var reply = g.sans[n.ply + 1];
      if (reply === undefined) return;
      n.scored = true; n.fell = reply === n.bait;
      if (n.fell) log('🎯 ' + g.opp + ' fell for it: ' + n.bait + '.');
    });
  }

  function endGame(g, s) {
    if (g.ended) return;
    g.ended = true;
    if (current === g) current = null;
    lastGame = g; g.result = null;
    var res = 'unfinished';
    if (s && s.winner) res = s.winner === (g.color === 'w' ? 'white' : 'black') ? 'win' : 'loss';
    else if (s && /draw|stalemate|timeout|outoftime/.test(s.status) && !s.winner) res = 'draw';
    else if (s && s.status === 'aborted') res = 'aborted';
    var traps = g.notes.filter(function (n) { return n.kind === 'mirage-trap' && n.scored; });
    var rec = { id: g.id, date: new Date().toISOString().slice(0, 10), opp: g.opp, oppTitle: g.oppTitle || '', oppRating: g.oppRating, color: g.color, result: res, status: s ? s.status : '', moves: g.sans.length,
      trapsSet: traps.length, trapsFell: traps.filter(function (n) { return n.fell; }).length, rated: g.rated, speed: g.speed };
    g.result = res; g.status = s ? s.status : '';
    if (res !== 'aborted' && g.sans.length) saveGame(rec);
    log((res === 'win' ? '🏆 Won' : res === 'loss' ? '✗ Lost' : res === 'draw' ? '½ Draw' : '■ Game over') + ' vs ' + g.opp + ' (' + (s ? s.status : 'stream closed') + '). Traps: ' + rec.trapsFell + ' of ' + rec.trapsSet + ' landed.');
    emit();
  }

  /* ---------------- auto-challenge ---------------- */
  function scheduleAuto(ms) {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = setTimeout(autoChallenge, Math.max(ms, pauseUntil - Date.now()));
  }
  function pickBot(list, s, myId, now) {
    now = now || Date.now();
    var speed = speedOf(s.autoLimit, s.autoInc);
    var ok = list.filter(function (u) {
      if (!u || u.id === myId || u.disabled || u.tosViolation) return false;
      var p = u.perfs && (u.perfs[speed] || u.perfs.blitz), r = p && p.rating;
      if (!r || r < s.autoMin || r > s.autoMax) return false;
      return !(lastChallenged[u.id] && now - lastChallenged[u.id] < 20 * 60000);
    });
    return ok.length ? ok[Math.floor(Math.random() * ok.length)] : null;
  }
  function speedOf(limit, inc) { var t = limit + 40 * inc; return t < 180 ? 'bullet' : t < 480 ? 'blitz' : t < 1500 ? 'rapid' : 'classical'; }
  function autoChallenge() {
    autoTimer = null;
    if (!running || current || !settings().auto) return;
    var s = settings();
    onlineBots(100).then(function (list) {
      var b = pickBot(list, s, me && me.id);
      if (!b) { log('… No online bot rated ' + s.autoMin + '–' + s.autoMax + ' right now. Trying again in 5 minutes.'); scheduleAuto(300000); return; }
      return challenge(b.username || b.id).then(function () { scheduleAuto(90000); }); // if nothing starts within 90 s, try another
    }).catch(function (e) { log('⚠ ' + e.message); scheduleAuto(120000); });
  }

  /* ---------------- keep the screen awake while running ---------------- */
  function keepAwake(on) {
    try {
      if (on && root.navigator && navigator.wakeLock && !wakeLock) navigator.wakeLock.request('screen').then(function (l) { wakeLock = l; }, function () {});
      if (!on && wakeLock) { wakeLock.release(); wakeLock = null; }
    } catch (e) { /* not supported */ }
  }

  CT.Lichess = {
    getToken: getToken, setToken: setToken, settings: settings, saveSettings: saveSettings, games: games,
    account: account, isBot: isBot, upgrade: upgrade, onlineBots: onlineBots, challenge: challenge,
    start: start, stop: stop, status: status, on: on,
    decide: decide, clockLevel: clockLevel, replay: replay, pickBot: pickBot, speedOf: speedOf,
    _setBase: function (b) { base = b; }, _setFetch: function (f) { fetchFn = f; }, _reset: function () { running = false; current = null; lastGame = null; me = null; logLines = []; lastChallenged = {}; pauseUntil = 0; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
