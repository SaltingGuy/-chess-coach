/* Mirage on Lichess (#/lichess): token, one-time BOT upgrade, settings, start/stop, live log, online bots, results. */
(function (root) {
  'use strict';
  var CT = root.CT, UI = CT.UI, esc = UI.esc;

  function fmtClock(ms) {
    if (ms == null) return '–:––';
    ms = Math.max(0, ms); var t = Math.ceil(ms / 1000), m = Math.floor(t / 60), sec = t % 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function view(outer) {
    var L = CT.Lichess, acct = null, acctErr = '', bots = null, botsErr = '', busy = false;
    outer.innerHTML = '<section class="card lb-watch" hidden><div class="row-between wrap"><h2 class="lb-title">Live game</h2><a class="small lb-link" target="_blank" rel="noopener">open on Lichess ↗</a></div>' +
      '<div class="lb-clock lb-top"></div><div class="board-host lb-board"></div><div class="lb-clock lb-bottom"></div><p class="small lb-state"></p>' +
      '<p class="small muted">Watch-only: this board never moves pieces. Stay on this page while Mirage plays — if you switch apps or tabs, your phone may pause it and its clock runs down.</p></section><div class="lb-body"></div>';
    var v = outer.querySelector('.lb-body'), watch = outer.querySelector('.lb-watch'), board = null, boardFor = null, shownPly = -1;

    /** The live (or last finished) game on a read-only board, with ticking clocks. */
    function renderBoard() {
      var st = L.status(), g = st.current || st.last;
      if (!g || !g.fen || !g.color) { watch.hidden = true; return; }
      watch.hidden = false;
      if (!board || boardFor !== g.id) {
        board = new CT.Board(watch.querySelector('.board-host'), { orientation: g.color, canMove: function () { return false; }, onMove: function () { return false; } });
        boardFor = g.id; shownPly = -1;
      }
      if (shownPly !== g.uci.length) {
        board.setGame(L.replay(g.uci).game, { lastMove: g.lastMove });
        shownPly = g.uci.length;
      }
      var live = st.current === g, c = g.clock || {}, el = live ? Date.now() - (c.at || Date.now()) : 0;
      var ms = function (col) { var v0 = c[col]; return v0 == null ? null : v0 - (live && c.turn === col ? el : 0); };
      var opp = g.color === 'w' ? 'b' : 'w';
      watch.querySelector('.lb-title').textContent = live ? 'Live: Mirage vs ' + (g.opp || '…') : 'Last game: vs ' + (g.opp || '?');
      watch.querySelector('.lb-link').href = 'https://lichess.org/' + g.id;
      watch.querySelector('.lb-top').innerHTML = '<span>' + esc(g.opp || 'Opponent') + (g.oppRating ? ' (' + g.oppRating + ')' : '') + '</span><strong class="' + (live && c.turn === opp ? 'ticking' : '') + '">' + fmtClock(ms(opp)) + '</strong>';
      watch.querySelector('.lb-bottom').innerHTML = '<span>🎭 Mirage' + (g.mood ? ' · ' + ({ mirage: 'setting traps', executioner: 'converting the win', swindler: 'swindling' })[g.mood] : '') + '</span><strong class="' + (live && c.turn === g.color ? 'ticking' : '') + '">' + fmtClock(ms(g.color)) + '</strong>';
      watch.querySelector('.lb-state').textContent = !live ? ('Game over: ' + (g.result || '') + (g.status ? ' (' + g.status + ')' : '')) :
        g.thinking ? 'Mirage is thinking…' : c.turn === g.color ? 'Mirage to move…' : 'Waiting for ' + (g.opp || 'the opponent') + '…';
    }
    var tick = setInterval(function () { var st = L.status(); if (st.current) renderBoard(); }, 1000);

    function render() {
      var st = L.status(), s = L.settings(), tok = L.getToken(), a = acct || st.me;
      var gs = L.games(), done = gs.filter(function (g) { return g.result === 'win' || g.result === 'loss' || g.result === 'draw'; });
      var w = done.filter(function (g) { return g.result === 'win'; }).length, d = done.filter(function (g) { return g.result === 'draw'; }).length;
      var tSet = gs.reduce(function (n, g) { return n + (g.trapsSet || 0); }, 0), tFell = gs.reduce(function (n, g) { return n + (g.trapsFell || 0); }, 0);
      var upgraded = a && L.isBot(a);

      var html = '<header class="page-head"><div><h1>🎭 Mirage on Lichess</h1><p class="muted">Mirage plays other bots on Lichess from this page, using your bot account. Keep this page open while it plays (the screen is kept awake where the browser allows).</p></div></header>' +
        '<p class="small warnbox">Rules: Mirage plays <strong>bots</strong> on Lichess (people only if you switch that on below). Never use Mirage or any engine help in your own games against people, on Lichess or chess.com. On chess.com it is only allowed in games against chess.com\'s own bots.</p>';

      // Step 1: token
      html += '<section class="card"><h2>1. Your bot\'s token</h2>' +
        (tok ? '<p>✓ A token is saved on this device' + (a ? ' for <strong>' + esc(a.username) + '</strong>' + (upgraded ? ' <span class="tag ok">BOT</span>' : ' <span class="tag bad">not a bot yet</span>') : '') + '.</p>' +
          '<div class="btn-row"><button class="btn" data-act="check">Check account</button><button class="btn" data-act="forget">Forget token</button></div>'
          : '<p class="small">Paste the token (it starts with <code>lip_</code>) from your <strong>bot</strong> account. It is stored only on this device — never in backups or sync. Don\'t paste it anywhere else.</p>' +
            '<label class="field">Token<input type="password" class="tok" autocomplete="off" placeholder="lip_…"></label><div class="btn-row"><button class="btn primary" data-act="save">Save and check</button></div>') +
        (acctErr ? '<p class="bad small">' + esc(acctErr) + '</p>' : '') +
        (a && !upgraded && a.count && a.count.all ? '<p class="bad small">This account has played ' + a.count.all + ' game(s), so Lichess will not let it become a bot. Use a fresh account.</p>' : '') + '</section>';

      // Step 2: upgrade
      if (a && !upgraded) {
        html += '<section class="card"><h2>2. Turn the account into a BOT (one time)</h2>' +
          '<p class="small">This is <strong>permanent</strong>: <strong>' + esc(a.username) + '</strong> will only ever play as a bot, and you can\'t play your own games on it. It only works on an account that has never played a game.</p>' +
          '<label class="field">Type the account name to confirm<input class="confirm" autocomplete="off" placeholder="' + esc(a.username) + '"></label>' +
          '<div class="btn-row"><button class="btn primary" data-act="upgrade"' + (busy ? ' disabled' : '') + '>Upgrade to BOT</button></div></section>';
      }

      // Step 3: settings + start
      if (upgraded) {
        html += '<section class="card"><h2>' + (st.running ? '🟢 Mirage is online' : '3. Settings') + '</h2><div class="settings-grid">' +
          '<label class="field">Mirage\'s strength<select data-set="level">' + [4, 5, 6, 7, 8].map(function (n) { return '<option value="' + n + '"' + (n === s.level ? ' selected' : '') + '>Level ' + n + (n === 8 ? ' (strongest)' : '') + '</option>'; }).join('') + '</select></label>' +
          '<label class="field">Accept challenges from<select data-set="acceptHumans"><option value="0"' + (s.acceptHumans ? '' : ' selected') + '>Bots only</option><option value="1"' + (s.acceptHumans ? ' selected' : '') + '>Bots and people</option></select></label>' +
          '<label class="field">Games<select data-set="rated"><option value="0"' + (s.rated ? '' : ' selected') + '>Casual only</option><option value="1"' + (s.rated ? ' selected' : '') + '>Casual and rated</option></select></label>' +
          '<label class="field">Shortest clock it accepts<select data-set="minLimit">' + [[180, '3 minutes'], [300, '5 minutes'], [600, '10 minutes']].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === s.minLimit ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
          '</div>' +
          '<p class="small">Speeds: ' + ['blitz', 'rapid', 'classical'].map(function (k) { return '<label class="chk"><input type="checkbox" data-speed="' + k + '"' + (s.speeds[k] ? ' checked' : '') + '> ' + k + '</label>'; }).join(' ') + '</p>' +
          '<p class="small"><label class="chk"><input type="checkbox" data-set="auto"' + (s.auto ? ' checked' : '') + '> <strong>Find opponents automatically</strong></label>: challenge an online bot rated ' +
            '<input class="num" type="number" step="100" data-set="autoMin" value="' + s.autoMin + '"> to <input class="num" type="number" step="100" data-set="autoMax" value="' + s.autoMax + '">, clock ' +
            '<select data-set="autoClock">' + [['300+3', '5+3'], ['600+5', '10+5'], ['900+10', '15+10']].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === s.autoLimit + '+' + s.autoInc ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
            ', about one game at a time with a minute\'s break.</p>' +
          '<div class="btn-row">' + (st.running ? '<button class="btn" data-act="stop">Stop Mirage</button>' : '<button class="btn primary" data-act="start"' + (busy ? ' disabled' : '') + '>Start Mirage</button>') + '</div>' +
          (st.current ? '<p>♟ Playing <strong>' + esc(st.current.opp || '…') + '</strong>' + (st.current.oppRating ? ' (' + st.current.oppRating + ')' : '') + ' as ' + (st.current.color === 'w' ? 'White' : 'Black') + ' · mood: <strong>' + esc(st.current.mood ? CT.Mirage.MOODS[st.current.mood].name : 'opening') + '</strong> · <a href="https://lichess.org/' + esc(st.current.id) + '" target="_blank" rel="noopener">watch on Lichess ↗</a></p>' : '') +
          (st.pausedFor ? '<p class="small bad">Lichess asked for a pause: about ' + Math.ceil(st.pausedFor / 1000) + ' s.</p>' : '') +
          '<pre class="lichess-log">' + (st.log.length ? esc(st.log.slice(-25).join('\n')) : 'Nothing yet.') + '</pre></section>';

        html += '<section class="card"><h2>Challenge a bot</h2><p class="small muted">Good first opponents: the human-like <strong>Maia</strong> bots (maia1 ≈ 1100, maia5 ≈ 1500, maia9 ≈ 1900). Very strong engines will rarely fall for traps.</p>' +
          '<div class="btn-row"><button class="btn" data-act="bots">Show online bots</button><button class="btn" data-act="maia">Challenge maia1</button></div>' +
          (botsErr ? '<p class="bad small">' + esc(botsErr) + '</p>' : '') +
          (bots ? '<table class="nb-table"><thead><tr><th>Bot</th><th>Blitz</th><th>Rapid</th><th></th></tr></thead><tbody>' + bots.slice(0, 40).map(function (b) {
            var bl = b.perfs && b.perfs.blitz ? b.perfs.blitz.rating : '—', ra = b.perfs && b.perfs.rapid ? b.perfs.rapid.rating : '—';
            return '<tr><td>' + esc(b.username || b.id) + '</td><td>' + bl + '</td><td>' + ra + '</td><td><button class="btn small" data-ch="' + esc(b.username || b.id) + '">Challenge</button></td></tr>';
          }).join('') + '</tbody></table>' : '') + '</section>';
      }

      html += '<section class="card"><h2>Results</h2>' + (gs.length ?
        '<div class="stat-row"><div><strong>' + done.length + '</strong><small>games</small></div><div><strong>' + w + ' / ' + d + ' / ' + (done.length - w - d) + '</strong><small>won / drawn / lost</small></div><div><strong>' + tFell + ' of ' + tSet + '</strong><small>traps landed</small></div></div>' +
        '<table class="nb-table"><thead><tr><th>Date</th><th>Opponent</th><th>Result</th><th>Traps</th></tr></thead><tbody>' + gs.slice(-15).reverse().map(function (g) {
          return '<tr><td>' + esc(g.date) + '</td><td><a href="https://lichess.org/' + esc(g.id) + '" target="_blank" rel="noopener">' + esc(g.opp) + '</a>' + (g.oppRating ? ' (' + g.oppRating + ')' : '') + '</td><td>' + esc(g.result) + '</td><td>' + g.trapsFell + '/' + g.trapsSet + '</td></tr>';
        }).join('') + '</tbody></table>' : '<p class="muted small">No games yet.</p>') + '</section>';

      v.innerHTML = html;
    }

    function check() {
      busy = true; acctErr = ''; render();
      L.account().then(function (a) { acct = a; }, function (e) { acctErr = e.message; }).then(function () { busy = false; render(); });
    }

    v.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act],[data-ch]');
      if (!b) return;
      var act = b.dataset.act;
      if ((b.dataset.ch || act === 'maia') && !L.status().running) { UI.toast('Start Mirage first, so it is online to play when the challenge is accepted.'); return; }
      if (b.dataset.ch) { L.challenge(b.dataset.ch).then(function () { UI.toast('Challenge sent to ' + b.dataset.ch + '. Mirage plays as soon as it is accepted.'); }, function (er) { UI.toast(er.message); }); return; }
      if (act === 'save') { var t = (v.querySelector('.tok').value || '').trim(); if (t.length < 10 || /\s/.test(t)) { acctErr = 'That doesn\'t look like a Lichess token (it should start with lip_ and have no spaces).'; render(); return; } L.setToken(t); check(); }
      if (act === 'check') check();
      if (act === 'forget') { if (L.status().running) L.stop(); L.setToken(''); acct = null; render(); }
      if (act === 'upgrade') {
        var a = acct || L.status().me, typed = (v.querySelector('.confirm').value || '').trim();
        if (!a || typed.toLowerCase() !== a.username.toLowerCase()) { UI.toast('Type the account name exactly to confirm.'); return; }
        busy = true; render();
        L.upgrade().then(function (x) { acct = x; UI.toast('Upgraded: ' + x.username + ' is now a BOT account.'); }, function (er) { acctErr = er.message; }).then(function () { busy = false; render(); });
      }
      if (act === 'start') { busy = true; render(); L.start().then(function () { busy = false; render(); }, function (er) { busy = false; acctErr = er.message; render(); }); }
      if (act === 'stop') L.stop();
      if (act === 'bots') { botsErr = ''; L.onlineBots(100).then(function (l) { bots = l.sort(function (x, y) { return ((x.perfs && x.perfs.blitz && x.perfs.blitz.rating) || 0) - ((y.perfs && y.perfs.blitz && y.perfs.blitz.rating) || 0); }); render(); }, function (er) { botsErr = er.message; render(); }); }
      if (act === 'maia') L.challenge('maia1').then(function () { UI.toast('Challenge sent to maia1.'); }, function (er) { UI.toast(er.message); });
    });
    v.addEventListener('change', function (e) {
      var el = e.target;
      if (el.dataset.speed) { var sp = L.settings().speeds; sp[el.dataset.speed] = el.checked; L.saveSettings({ speeds: sp }); return; }
      var k = el.dataset.set; if (!k) return;
      if (k === 'auto') L.saveSettings({ auto: el.checked });
      else if (k === 'acceptHumans' || k === 'rated') { var bo = {}; bo[k] = el.value === '1'; L.saveSettings(bo); }
      else if (k === 'autoClock') { var p = el.value.split('+'); L.saveSettings({ autoLimit: +p[0], autoInc: +p[1] }); }
      else { var o = {}; o[k] = +el.value; L.saveSettings(o); }
    });

    var off = L.on(function () { renderBoard(); if (!v.contains(document.activeElement) || !/INPUT|SELECT/.test(document.activeElement.tagName)) render(); });
    render(); renderBoard();
    if (L.getToken() && !L.status().me) check();
    return function () { off(); clearInterval(tick); };
  }

  CT.Views = CT.Views || {};
  CT.Views.lichess = view;
})(window);
