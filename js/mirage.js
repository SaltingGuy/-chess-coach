/*
 * mirage.js — Mirage, the deceptive bot.
 *
 * Mirage plays sound chess first and tricks second. Among moves that are nearly as good as the best one,
 * it picks the move whose natural-looking replies are mistakes.
 *
 *   score(m) = W(m) + k × Σ P(r | m) × max(0, W(m, r) − W(m))     only if  W(best) − W(m) ≤ L
 *
 *   W        Mirage's winning chance (0–100) from the deep engine search
 *   P(r | m) how likely the opponent is to reply r: the opponent model is a SHALLOW search of the same
 *            engine (what looks good at a glance), softened into probabilities, with a small extra pull
 *            toward captures and checks (the moves people look at first)
 *   k, L     trick weight and soundness limit, set by Mirage's mood:
 *              Mirage       (winning chance 30–75%)  set traps, keep tension
 *              Executioner  (above 75%)              k = 0: stop tricking, take the simplest win
 *              Swindler     (below 30%)              bigger limit, k = 1.5: never give an easy move
 *
 * Openings: Mirage plays your repertoire (Vienna / Scotch / Alapin-Advance as White, Caro-Kann and the
 * …d5/…Nf6 setup as Black) and, where it has a choice, steers toward lines with more known opponent mistakes.
 *
 * Every move returns notes (traps set, mood changes) so the game can be "revealed" afterwards.
 * The engine adapter works with Stockfish (preferred) or the built-in Trainer Engine (fallback, labelled).
 */
(function (root) {
  'use strict';
  var CT = root.CT;
  var MATE = 10000;

  /* ---------------- settings ---------------- */
  var MOODS = {
    mirage: { name: 'Mirage', k: 1, line: 'sets traps and keeps the tension' },
    executioner: { name: 'Executioner', k: 0, line: 'stops tricking and takes the simplest win' },
    swindler: { name: 'Swindler', k: 1.5, line: 'is losing, so it makes every move hard for you' }
  };
  // Soundness limit L (winning-chance points) per level, for each mood. Lower levels are weaker and trickier.
  var LIMIT = {
    mirage: [0, 16, 14, 12, 10, 8, 7, 6, 5],
    executioner: [0, 6, 5, 4, 3, 2, 2, 2, 2],
    swindler: [0, 20, 18, 16, 15, 15, 15, 15, 15]
  };
  // At levels 1–3 Mirage sometimes "gets greedy" for a trick (a human-like slip), never below these limits.
  var SLIP_LIMIT = [0, 35, 26, 20, 0, 0, 0, 0, 0];
  var POOL = [0, 4, 4, 4, 4, 4, 3, 3, 3];          // candidates checked for tricks per move
  var EXEC_AT = 75, SWINDLE_AT = 30;              // mood thresholds (Mirage's winning chance)
  var TRAP_GAIN = 12, TRAP_P = 0.12;              // a reply is reported as a trap if it gains ≥ 12 points and is ≥ 12% likely

  function level(n) { return Math.max(1, Math.min(8, n || 4)); }
  function deepDepth(lv) { var L = CT.Opponent && CT.Opponent.LEVELS ? CT.Opponent.LEVELS[lv] : null; return L ? L.depth + (lv >= 6 ? 2 : 0) : 6 + lv; }
  function replyDepth(lv) { return Math.max(5, deepDepth(lv) - 2); }
  /** How deep the opponent "looks" at a glance, from their rating. */
  function shallowDepthFor(rating) { rating = rating || 450; return rating < 800 ? 2 : rating < 1400 ? 4 : rating < 2000 ? 6 : 8; }
  /** How spread out the opponent's choices are (centipawns), from their rating: weaker = more random. */
  function temperatureFor(rating) { rating = rating || 450; return rating < 800 ? 120 : rating < 1400 ? 80 : rating < 2000 ? 50 : 30; }

  /** Lichess-style winning chance (0–100) for a centipawn score from the mover's point of view. */
  function winChance(cp) {
    if (cp >= MATE - 1000) return 100;
    if (cp <= -MATE + 1000) return 0;
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  }
  function moodFor(w) { return w > EXEC_AT ? 'executioner' : w < SWINDLE_AT ? 'swindler' : 'mirage'; }

  /* ---------------- engine adapter ---------------- */
  function normCp(line) {
    if (line.mate != null) return line.mate > 0 ? MATE - line.mate * 10 : -MATE - line.mate * 10;
    return line.cp || 0;
  }
  function useStockfish(opts) { return opts.useStockfish !== false && CT.Stockfish && CT.Stockfish.status().state === 'ready'; }

  /**
   * Score moves in a position for the side to move: [{san, uci, cp, pv:[san…]}], best first.
   * o: {depth, multipv, searchmoves:[uci]}
   */
  function scoreMoves(fen, o, sf) {
    if (sf) {
      return CT.Stockfish.analyse(fen, { depth: o.depth, multipv: o.multipv || 1, searchmoves: o.searchmoves }).then(function (r) {
        var out = [];
        Object.keys(r.lines || {}).forEach(function (k) {
          var l = r.lines[k];
          if (!l.pv || !l.pv.length) return;
          var san = CT.Analyzer.uciToSan(fen, l.pv[0]);
          if (san) out.push({ san: san, uci: l.pv[0], cp: normCp(l), pv: CT.Analyzer.pvToSan(fen, l.pv, 3) });
        });
        out.sort(function (a, b) { return b.cp - a.cp; });
        return out;
      });
    }
    // Built-in Trainer Engine: score many root moves, then keep the requested ones.
    var g = new CT.Chess(fen), ms = (o.depth || 4) <= 2 ? 120 : 250 + (o.depth || 4) * 60;
    var think = CT.EngineWorker ? CT.EngineWorker.think(fen, { timeMs: ms, maxDepth: o.depth, multipv: 60 }) :
      Promise.resolve(CT.EnginePlay.think(g, { timeMs: ms, maxDepth: o.depth, multipv: 60 }));
    return think.then(function (th) {
      var out = th.moves.map(function (m) {
        var v = new CT.Chess(fen).move(m.san);
        var cp = m.mate != null ? (m.mate > 0 ? MATE - m.mate * 10 : -MATE - m.mate * 10) : m.score;
        return { san: m.san, uci: v.from + v.to + (v.promotion || ''), cp: cp, pv: [m.san] };
      });
      if (o.searchmoves) out = out.filter(function (m) { return o.searchmoves.indexOf(m.uci) >= 0; });
      out.sort(function (a, b) { return b.cp - a.cp; });
      return out.slice(0, o.multipv || 1);
    });
  }

  /* ---------------- opening book: your repertoire, steered toward traps ---------------- */
  var WHITE_REPS = [{ id: 'vienna', w: 1 }, { id: 'white-e4', w: 1 }, { id: 'scotch', w: 0.5 }];
  var BLACK_REPS = [{ id: 'caro', w: 1 }, { id: 'vs-d4', w: 1 }];

  /** Number of known opponent mistakes reachable below a tree node (how "trappy" a branch is). */
  function trapsBelow(tree, path) {
    var n = 0;
    Object.keys(tree.nodes).forEach(function (p) {
      if (path && p !== path && p.indexOf(path + ' ') !== 0) return;
      var node = tree.nodes[p];
      Object.keys(node.children).forEach(function (k) { if (node.children[k].mistake) n++; });
    });
    return n;
  }

  /** Mirage's book move, or null. Pure apart from `rand`. */
  function bookMove(history, color, rand) {
    if (!CT.OpeningTree || !CT.Data || !CT.Data.repertoires) return null;
    rand = rand || Math.random;
    var path = history.join(' '), opts = [];
    (color === 'w' ? WHITE_REPS : BLACK_REPS).forEach(function (rep) {
      if (!CT.Data.repertoires.some(function (r) { return r.id === rep.id; })) return;
      var tree = CT.OpeningTree.build(rep.id);
      CT.OpeningTree.childList(tree, path).forEach(function (c) {
        if (c.mistake) return; // a known mistake is never Mirage's own move
        var child = path ? path + ' ' + c.san : c.san;
        opts.push({ san: c.san, rep: rep.id, weight: rep.w * (1 + 2 * trapsBelow(tree, child)), lines: c.lines });
      });
    });
    if (!opts.length) return null;
    // The same move can come from two repertoires (1.e4 is in all three White ones): add up their weights.
    var byMove = {};
    opts.forEach(function (o) { if (byMove[o.san]) byMove[o.san].weight += o.weight; else byMove[o.san] = o; });
    var list = Object.keys(byMove).map(function (k) { return byMove[k]; });
    var total = list.reduce(function (a, o) { return a + o.weight; }, 0), r = rand() * total;
    for (var i = 0; i < list.length; i++) { r -= list[i].weight; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }

  /** Was the opponent's last move a known mistake in Mirage's repertoire? (Then Mirage's book move punishes it.) */
  function punishedMistake(history, color) {
    if (!history.length || !CT.OpeningTree) return null;
    var prev = history.slice(0, -1).join(' '), last = history[history.length - 1], found = null;
    (color === 'w' ? WHITE_REPS : BLACK_REPS).forEach(function (rep) {
      if (found || !CT.Data.repertoires.some(function (r) { return r.id === rep.id; })) return;
      var tree = CT.OpeningTree.build(rep.id), kids = CT.OpeningTree.childList(tree, prev);
      kids.forEach(function (k) { if (k.san === last && k.mistake) found = { rep: rep.id, lines: k.lines }; });
    });
    return found;
  }

  /* ---------------- style tie-breaks (small: they only separate near-equal moves) ---------------- */
  function styleBonus(mood, f, trick) {
    if (!f) return 0;
    var s = 0;
    if (mood === 'mirage') {
      if (f.trade) s -= 1.5;                                   // keep the tension
      s += 0.3 * (f.kingZone || 0);                            // pieces pointed at the king
      if (trick > 0 && !f.check && !f.capture) s += 0.5;       // a quiet move that hides a threat
      if (trick > 0 && f.retreat) s += 0.5;                    // backward moves are the hardest to see
    } else if (mood === 'executioner') {
      if (f.trade) s += 1.5;                                   // trade down when ahead
      if (f.capture) s += 0.5;
    } else {
      if (f.check) s += 1;                                     // swindler: keep asking questions
      s += 0.5 * (f.attack || 0);
      if (f.trade) s -= 2;
    }
    return s;
  }

  /* ---------------- the opponent model ---------------- */
  /** Turn shallow scores into reply probabilities. replies: [{san, cp (opponent's view), capture, check}] */
  function replyProbs(replies, temp) {
    if (!replies.length) return [];
    var top = replies[0].cp, ws = replies.map(function (r) {
      var w = Math.exp(Math.max(-30, (r.cp - top) / temp));
      if (r.capture) w *= 1.6;   // captures are the first moves people look at
      if (r.check) w *= 1.3;
      return w;
    });
    var sum = ws.reduce(function (a, b) { return a + b; }, 0);
    return replies.map(function (r, i) { return Object.assign({}, r, { p: ws[i] / sum }); });
  }

  function moveFlags(fen, san) {
    var g = new CT.Chess(fen), m = g.move(san);
    return m ? { capture: !!m.captured, check: g.inCheck() } : { capture: false, check: false };
  }

  /**
   * Trick value of one candidate move: the expected winning chance Mirage gains from the opponent's
   * likely replies, beyond what the best defence gives. Resolves {trick, replies:[{san, p, gain, punish}]}.
   */
  function trickValue(fen, cand, ctx) {
    var g = new CT.Chess(fen), m = g.move(cand.san);
    if (!m || g.isGameOver()) return Promise.resolve({ trick: 0, replies: [] });
    var after = g.fen();
    var wm = winChance(cand.cp);
    return scoreMoves(after, { depth: ctx.shallow, multipv: 6 }, ctx.sf).then(function (shallow) {
      if (!shallow.length) return { trick: 0, replies: [] };
      var probs = replyProbs(shallow.map(function (r) { return Object.assign({ san: r.san, uci: r.uci, cp: r.cp }, moveFlags(after, r.san)); }), ctx.temp);
      return scoreMoves(after, { depth: ctx.replyDepth, multipv: probs.length, searchmoves: probs.map(function (r) { return r.uci; }) }, ctx.sf).then(function (deep) {
        var byUci = {};
        deep.forEach(function (d) { byUci[d.uci] = d; });
        var trick = 0, out = [];
        probs.forEach(function (r) {
          var d = byUci[r.uci];
          if (!d) return;
          var wAfter = winChance(-d.cp), gain = Math.max(0, wAfter - wm);
          trick += r.p * gain;
          out.push({ san: r.san, p: r.p, gain: gain, punish: d.pv && d.pv[1] ? d.pv[1] : null, loss: Math.round((cand.cp + d.cp) / 10) / 10 });
        });
        out.sort(function (a, b) { return b.p * b.gain - a.p * a.gain; });
        return { trick: trick, replies: out };
      });
    });
  }

  /* ---------------- choosing ---------------- */
  /**
   * Pure choice among scored candidates. cands: [{san, cp, f, trick}], best first by cp.
   * ctx: {level, rand}. Returns {cand, mood, limit, slip, score}.
   */
  function choose(cands, ctx) {
    var rand = ctx.rand || Math.random, lv = level(ctx.level);
    var wBest = winChance(cands[0].cp), mood = moodFor(wBest), M = MOODS[mood];
    var limit = LIMIT[mood][lv], slip = false;
    if (mood === 'mirage' && SLIP_LIMIT[lv] && rand() < (CT.Opponent ? CT.Opponent.LEVELS[lv].slip : 0.1)) { limit = Math.max(limit, SLIP_LIMIT[lv]); slip = true; }
    var top = null, topS = -Infinity;
    cands.forEach(function (c) {
      var w = winChance(c.cp);
      if (c !== cands[0] && wBest - w > limit) return;
      var s = w + M.k * (c.trick || 0) + styleBonus(mood, c.f, c.trick || 0) + (lv <= 4 ? (rand() - 0.5) * 0.6 : 0);
      if (s > topS) { topS = s; top = c; }
    });
    return { cand: top || cands[0], mood: mood, limit: limit, slip: slip, score: topS };
  }

  /**
   * Mirage's move. opts: {fen, history:[san], color, level, opponentRating, useStockfish, prevMood}
   * Resolves {san, engine, notes:[…], mood, eval}.
   */
  function move(opts) {
    var lv = level(opts.level), fen = opts.fen, hist = opts.history || [], notes = [];
    var fromStart = (opts.startFen || CT.Chess.DEFAULT_FEN) === CT.Chess.DEFAULT_FEN;
    // 1) Opening book (only from the normal starting position).
    if (fromStart) {
      var bm = bookMove(hist, opts.color, opts.rand);
      if (bm) {
        var pm = punishedMistake(hist, opts.color);
        if (pm) notes.push({ kind: 'mirage-punish', ply: hist.length, san: bm.san, mistake: hist[hist.length - 1], line: pm.lines[0] });
        return Promise.resolve({ san: bm.san, engine: 'book', notes: notes, mood: 'mirage', rep: bm.rep });
      }
    }
    var sf = useStockfish(opts);
    var ctx = { sf: sf, shallow: shallowDepthFor(opts.opponentRating), temp: temperatureFor(opts.opponentRating), replyDepth: replyDepth(lv) };
    if (!sf) { ctx.shallow = Math.min(ctx.shallow, 3); ctx.replyDepth = Math.min(ctx.replyDepth, 6); }
    return scoreMoves(fen, { depth: sf ? deepDepth(lv) : Math.min(deepDepth(lv), 7), multipv: 8 }, sf).then(function (cands) {
      if (!cands.length) throw new Error('No legal moves');
      var wBest = winChance(cands[0].cp), mood = moodFor(wBest);
      cands.forEach(function (c) { c.f = CT.Opponent ? CT.Opponent.features(fen, c.san) : null; });
      // Only candidates that could pass the soundness limit (with a possible slip) are worth a trick check.
      var maxLimit = Math.max(LIMIT[mood][lv], mood === 'mirage' ? SLIP_LIMIT[lv] : 0);
      var pool = cands.filter(function (c) { return wBest - winChance(c.cp) <= maxLimit; }).slice(0, POOL[lv]);
      var checks = MOODS[mood].k > 0 ? pool.map(function (c) {
        return trickValue(fen, c, ctx).then(function (t) { c.trick = t.trick; c.replies = t.replies; }, function () { c.trick = 0; });
      }) : [];
      return Promise.all(checks).then(function () {
        var res = choose(cands, { level: lv, rand: opts.rand });
        var ch = res.cand;
        if (opts.prevMood && opts.prevMood !== res.mood) notes.push({ kind: 'mirage-mood', ply: hist.length, mood: res.mood, from: opts.prevMood, eval: Math.round(winChance(cands[0].cp)) });
        var trap = (ch.replies || []).find(function (r) { return r.gain >= TRAP_GAIN && r.p >= TRAP_P; });
        if (trap) notes.push({ kind: 'mirage-trap', ply: hist.length, san: ch.san, bait: trap.san, chance: Math.round(trap.p * 100), punish: trap.punish, loss: trap.loss, gain: Math.round(trap.gain), quick: !sf });
        var cost = Math.round((winChance(cands[0].cp) - winChance(ch.cp)) * 10) / 10;
        if (ch !== cands[0] && cost >= 3) notes.push({ kind: 'mirage-cost', ply: hist.length, san: ch.san, best: cands[0].san, cost: cost, slip: res.slip });
        return { san: ch.san, engine: sf ? 'stockfish' : 'builtin', notes: notes, mood: res.mood, eval: ch.cp };
      });
    });
  }

  CT.Mirage = {
    MOODS: MOODS, LIMIT: LIMIT, move: move, choose: choose, bookMove: bookMove, punishedMistake: punishedMistake,
    winChance: winChance, moodFor: moodFor, replyProbs: replyProbs, trickValue: trickValue, scoreMoves: scoreMoves,
    shallowDepthFor: shallowDepthFor, temperatureFor: temperatureFor, trapsBelow: trapsBelow
  };
})(typeof window !== 'undefined' ? window : globalThis);
