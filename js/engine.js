/*!
 * Cricket Live Studio — Scoring Engine
 * Limited-overs scoring as per the Laws of Cricket (MCC) and common ICC playing conditions:
 * wides, no-balls (+free hit), byes, leg byes, penalty runs, all dismissal types,
 * strike rotation, over/bowler limits, innings end, target, result, CRR/RRR, NRR points table.
 */
(function (root) {
  'use strict';

  // ---------- Dismissal types ----------
  // credit: bowler gets the wicket | bat0: no runs can be scored off the bat (and no running)
  // onWd / onNb: possible on a wide / on a no-ball or free hit | either: striker OR non-striker can be out
  var WK = {
    bowled:    { label: 'Bowled',                credit: true,  fielder: false, bat0: true },
    caught:    { label: 'Caught',                credit: true,  fielder: true,  bat0: true },
    lbw:       { label: 'LBW',                   credit: true,  fielder: false, bat0: true },
    stumped:   { label: 'Stumped',               credit: true,  fielder: true,  bat0: true, onWd: true },
    hitwicket: { label: 'Hit wicket',            credit: true,  fielder: false, bat0: true, onWd: true },
    runout:    { label: 'Run out',               credit: false, fielder: true,  onWd: true, onNb: true, either: true },
    obstruct:  { label: 'Obstructing the field', credit: false, fielder: false, onWd: true, onNb: true, either: true }
  };
  // Dismissals / retirements that happen without a delivery
  var RETIRE = {
    retiredhurt: { label: 'Retired hurt', wicket: false },
    retiredout:  { label: 'Retired out',  wicket: true },
    timedout:    { label: 'Timed out',    wicket: true }
  };

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function norm(s) { return String(s || '').trim().replace(/\s+/g, ' '); }
  function same(a, b) { return norm(a).toLowerCase() === norm(b).toLowerCase(); }

  // ---------- Formatting / rates ----------
  function oversStr(balls) { balls = balls || 0; return Math.floor(balls / 6) + '.' + (balls % 6); }
  function oversNum(balls) { return (balls || 0) / 6; }
  function rate(runs, balls) { return balls ? (runs * 6) / balls : 0; }
  function sr(runs, balls) { return balls ? (runs * 100) / balls : 0; }
  function f2(n) { return (Math.round(n * 100) / 100).toFixed(2); }
  function f1(n) { return (Math.round(n * 10) / 10).toFixed(1); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  // ---------- Match / innings creation ----------
  function newPship() { return { runs: 0, balls: 0, parts: {} }; }

  function newInnings(bat, target, oversLimit) {
    return {
      bat: bat, bowl: 1 - bat, runs: 0, wkts: 0, balls: 0, oversLimit: oversLimit, target: target || null,
      extras: { wd: 0, nb: 0, b: 0, lb: 0, pen: 0 },
      batters: [], bowlers: [], s: -1, ns: -1, bw: -1, lastBw: -1,
      overRuns: 0, overTotal: 0, thisOver: [], overs: [], fow: [], pship: newPship(),
      freeHit: false, started: false, done: false, endReason: '', needBowler: false, needBatter: false, log: []
    };
  }

  function newMatch(cfg) {
    cfg = cfg || {};
    var M = {
      id: uid(), created: Date.now(),
      title: norm(cfg.title), venue: norm(cfg.venue),
      oversLimit: Math.max(1, parseInt(cfg.oversLimit, 10) || 20),
      players: Math.max(2, parseInt(cfg.players, 10) || 11),
      maxBowlerOvers: parseInt(cfg.maxBowlerOvers, 10) || 0,
      wideRuns: cfg.wideRuns === undefined ? 1 : parseInt(cfg.wideRuns, 10),
      noBallRuns: cfg.noBallRuns === undefined ? 1 : parseInt(cfg.noBallRuns, 10),
      freeHit: cfg.freeHit === undefined ? true : !!cfg.freeHit,
      toPoints: cfg.toPoints === undefined ? true : !!cfg.toPoints,
      teams: [0, 1].map(function (i) {
        var t = (cfg.teams && cfg.teams[i]) || {};
        var name = norm(t.name) || (i ? 'Team B' : 'Team A');
        return {
          name: name,
          short: (norm(t.short) || name.replace(/[^A-Za-z]/g, '').slice(0, 3) || (i ? 'TMB' : 'TMA')).toUpperCase().slice(0, 4),
          color: t.color || (i ? '#E53935' : '#1E88E5'),
          players: (t.players || []).map(norm).filter(Boolean)
        };
      }),
      tossWinner: cfg.tossWinner ? 1 : 0,
      tossDecision: cfg.tossDecision === 'bowl' ? 'bowl' : 'bat',
      status: 'ready', result: '', winner: null
    };
    if (!M.maxBowlerOvers) M.maxBowlerOvers = Math.ceil(M.oversLimit / 5);
    M.battingFirst = M.tossDecision === 'bat' ? M.tossWinner : 1 - M.tossWinner;
    return { v: 1, match: M, innings: [newInnings(M.battingFirst, null, M.oversLimit)], cur: 0 };
  }

  function curInn(st) { return st && st.innings[st.cur]; }

  // ---------- Players ----------
  function newBatter(name) { return { name: norm(name), runs: 0, balls: 0, f4: 0, f6: 0, out: false, how: '', retired: false, dots: 0 }; }
  function newBowler(name) { return { name: norm(name), balls: 0, runs: 0, wkts: 0, maidens: 0, wd: 0, nb: 0, dots: 0, f4: 0, f6: 0 }; }

  function findBowler(inn, name) {
    for (var i = 0; i < inn.bowlers.length; i++) if (same(inn.bowlers[i].name, name)) return i;
    return -1;
  }
  function findBatter(inn, name) {
    for (var i = 0; i < inn.batters.length; i++) if (same(inn.batters[i].name, name)) return i;
    return -1;
  }

  function swap(inn) { var t = inn.s; inn.s = inn.ns; inn.ns = t; }

  function startInnings(st, striker, nonStriker, bowler) {
    var inn = curInn(st);
    if (!inn) throw new Error('Innings nahi mili');
    if (inn.started) throw new Error('Innings pehle se shuru hai');
    striker = norm(striker); nonStriker = norm(nonStriker); bowler = norm(bowler);
    if (!striker || !nonStriker) throw new Error('Dono opening batters ke naam daalo');
    if (same(striker, nonStriker)) throw new Error('Dono batters alag hone chahiye');
    if (!bowler) throw new Error('Opening bowler ka naam daalo');
    inn.batters = [newBatter(striker), newBatter(nonStriker)];
    inn.s = 0; inn.ns = 1;
    inn.pship = newPship();
    inn.bowlers = [newBowler(bowler)];
    inn.bw = 0; inn.lastBw = -1; inn.started = true; inn.needBowler = false; inn.needBatter = false;
    st.match.status = 'live';
    return inn;
  }

  // Returns {ok, reason}
  function canBowl(st, name) {
    var inn = curInn(st), M = st.match;
    var i = findBowler(inn, name);
    if (i >= 0 && i === inn.lastBw) return { ok: false, hard: true, reason: 'Pichla over isi ne daala' };
    if (i >= 0 && inn.bowlers[i].balls >= M.maxBowlerOvers * 6) return { ok: false, hard: false, reason: 'Overs quota poora (' + M.maxBowlerOvers + ')' };
    return { ok: true };
  }

  function setBowler(st, name, force) {
    var inn = curInn(st);
    name = norm(name);
    if (!name) throw new Error('Bowler ka naam daalo');
    if (!inn.started || inn.done) throw new Error('Innings chal nahi rahi');
    var c = canBowl(st, name);
    if (!c.ok && (c.hard || !force)) throw new Error(c.reason);
    var i = findBowler(inn, name);
    if (i < 0) { inn.bowlers.push(newBowler(name)); i = inn.bowlers.length - 1; }
    inn.bw = i; inn.needBowler = false;
    return i;
  }

  function placeBatter(st, name) {
    var inn = curInn(st);
    name = norm(name);
    if (!name) throw new Error('Batter ka naam daalo');
    if (!inn.needBatter) throw new Error('Abhi naye batter ki zarurat nahi');
    var i = findBatter(inn, name);
    if (i >= 0) {
      var b = inn.batters[i];
      if (b.out) throw new Error(b.name + ' pehle hi out ho chuka hai');
      if (i === inn.s || i === inn.ns) throw new Error(b.name + ' pehle se crease pe hai');
      if (b.retired) { b.retired = false; b.how = ''; } // retired hurt batter returns
    } else {
      inn.batters.push(newBatter(name)); i = inn.batters.length - 1;
    }
    if (inn.s === -1) inn.s = i; else inn.ns = i;
    inn.needBatter = false;
    return i;
  }

  function howOutText(type, bowler, fielder) {
    fielder = norm(fielder);
    switch (type) {
      case 'bowled': return 'b ' + bowler;
      case 'caught': return (fielder && same(fielder, bowler)) ? 'c & b ' + bowler : 'c ' + (fielder || 'sub') + ' b ' + bowler;
      case 'lbw': return 'lbw b ' + bowler;
      case 'stumped': return 'st ' + (fielder || 'wk') + ' b ' + bowler;
      case 'hitwicket': return 'hit wicket b ' + bowler;
      case 'runout': return 'run out' + (fielder ? ' (' + fielder + ')' : '');
      case 'obstruct': return 'obstructing the field';
      case 'retiredhurt': return 'retired hurt';
      case 'retiredout': return 'retired out';
      case 'timedout': return 'timed out';
    }
    return type;
  }

  function pshipAdd(inn, idx, runs, faced) {
    var p = inn.pship.parts[idx] || (inn.pship.parts[idx] = { r: 0, b: 0 });
    p.r += runs; if (faced) p.b++;
  }

  function wicketsToAllOut(st) { return st.match.players - 1; }

  function isAllOut(st, inn) {
    if (inn.wkts >= wicketsToAllOut(st)) return true;
    return false;
  }

  /**
   * Record one delivery.
   * d = { bat: runs off bat, ext: null|'wd'|'nb'|'b'|'lb', extRuns: runs taken as wides/byes/leg byes
   *       (beyond the wide/no-ball penalty), nbType: 'bat'|'b'|'lb' (how runs came off a no-ball),
   *       bound: boundary (no running), wk: null|{type, who:'s'|'ns', fielder, newBatter} }
   * returns array of events
   */
  function addBall(st, d) {
    var M = st.match, inn = curInn(st);
    if (!inn || !inn.started) throw new Error('Pehle innings shuru karo');
    if (inn.done) throw new Error('Innings khatam ho chuki hai');
    if (inn.needBowler) throw new Error('Pehle bowler chuno');
    if (inn.needBatter) throw new Error('Pehle naya batter chuno');

    d = {
      bat: Math.max(0, parseInt(d.bat, 10) || 0),
      ext: d.ext || null,
      extRuns: Math.max(0, parseInt(d.extRuns, 10) || 0),
      nbType: d.nbType || 'bat',
      bound: !!d.bound,
      wk: d.wk || null
    };
    var isWd = d.ext === 'wd', isNb = d.ext === 'nb', isB = d.ext === 'b', isLb = d.ext === 'lb';
    var legal = !isWd && !isNb;
    var wasFreeHit = inn.freeHit;
    var T = null;

    if (d.wk) {
      T = WK[d.wk.type];
      if (!T) throw new Error('Wicket type galat hai');
      if ((isNb || wasFreeHit) && !T.onNb) throw new Error((isNb ? 'No-ball' : 'Free hit') + ' pe ' + T.label + ' out nahi hota');
      if (isWd && !T.onWd) throw new Error('Wide pe ' + T.label + ' out nahi hota');
      // bowled/caught/lbw/stumped/hit wicket: no runs off the bat and no running (wide penalty still counts)
      if (T.bat0) { d.bat = 0; d.bound = false; d.extRuns = 0; }
    }

    var events = [];
    var pen = isWd ? M.wideRuns : (isNb ? M.noBallRuns : 0);
    var batRuns = (d.ext === null || (isNb && d.nbType === 'bat')) ? d.bat : 0;
    var extraRuns = (isWd || isB || isLb || (isNb && d.nbType !== 'bat')) ? d.extRuns : 0;
    var total = batRuns + pen + extraRuns;
    var bowlerRuns = isWd ? pen + extraRuns : isNb ? pen + batRuns : (isB || isLb) ? 0 : batRuns;

    var sIdx = inn.s, nsIdx = inn.ns;
    var striker = inn.batters[sIdx];
    var bowler = inn.bowlers[inn.bw];
    var ballNo = Math.floor(inn.balls / 6) + '.' + ((inn.balls % 6) + 1);

    // --- team total & extras ---
    inn.runs += total;
    if (isWd) inn.extras.wd += pen + extraRuns;
    if (isNb) {
      inn.extras.nb += pen;
      if (d.nbType === 'b') inn.extras.b += extraRuns;
      if (d.nbType === 'lb') inn.extras.lb += extraRuns;
    }
    if (isB) inn.extras.b += extraRuns;
    if (isLb) inn.extras.lb += extraRuns;

    // --- batter ---
    var prevRuns = striker.runs;
    if (!isWd) striker.balls++;
    striker.runs += batRuns;
    if (!isWd && batRuns === 0 && legal) striker.dots++;
    var isFour = batRuns === 4 && d.bound, isSix = batRuns === 6 && d.bound;
    if (isFour) striker.f4++;
    if (isSix) striker.f6++;

    // --- bowler ---
    bowler.runs += bowlerRuns;
    if (isWd) bowler.wd++;
    if (isNb) bowler.nb++;
    if (isFour) bowler.f4++;
    if (isSix) bowler.f6++;
    if (legal) { bowler.balls++; inn.balls++; if (bowlerRuns === 0) bowler.dots++; }
    inn.overRuns += bowlerRuns;
    inn.overTotal += total;

    // --- partnership ---
    inn.pship.runs += total;
    if (legal) inn.pship.balls++;
    pshipAdd(inn, sIdx, batRuns, !isWd);

    // --- ball label for "this over" ---
    var lbl, cls;
    if (isWd) { lbl = (pen + extraRuns > 1 ? (pen + extraRuns) : '') + 'Wd'; cls = 'ext'; }
    else if (isNb) { lbl = 'Nb' + (batRuns ? '+' + batRuns : '') + (extraRuns ? '+' + extraRuns + (d.nbType === 'lb' ? 'lb' : 'b') : ''); cls = 'ext'; }
    else if (isB) { lbl = extraRuns + 'B'; cls = 'ext'; }
    else if (isLb) { lbl = extraRuns + 'Lb'; cls = 'ext'; }
    else if (batRuns === 0) { lbl = '0'; cls = 'dot'; }
    else { lbl = String(batRuns); cls = isSix ? 'six' : isFour ? 'four' : 'run'; }

    // --- running between wickets ---
    var ran = d.bound ? 0 : (batRuns + extraRuns);
    if (ran % 2 === 1) swap(inn);

    if (isFour) events.push({ type: 'four', name: striker.name, runs: striker.runs, balls: striker.balls, bowler: bowler.name });
    if (isSix) events.push({ type: 'six', name: striker.name, runs: striker.runs, balls: striker.balls, bowler: bowler.name });
    if (prevRuns < 50 && striker.runs >= 50 && striker.runs < 100) events.push({ type: 'fifty', name: striker.name, runs: striker.runs, balls: striker.balls, f4: striker.f4, f6: striker.f6 });
    if (prevRuns < 100 && striker.runs >= 100) events.push({ type: 'hundred', name: striker.name, runs: striker.runs, balls: striker.balls, f4: striker.f4, f6: striker.f6 });
    if (isWd) events.push({ type: 'wide', runs: pen + extraRuns });
    if (isNb) events.push({ type: 'noball', runs: total });

    // --- wicket ---
    if (d.wk) {
      var outIdx = (T.either && d.wk.who === 'ns') ? nsIdx : sIdx;
      var outB = inn.batters[outIdx];
      outB.out = true;
      outB.how = howOutText(d.wk.type, bowler.name, d.wk.fielder);
      outB.wkType = d.wk.type;
      if (T.credit) bowler.wkts++;
      inn.wkts++;
      lbl = (lbl === '0' ? '' : lbl + '+') + 'W'; cls = 'wk';
      inn.fow.push({ w: inn.wkts, runs: inn.runs, ov: oversStr(inn.balls), name: outB.name, bat: outB.runs });
      events.push({
        type: 'wicket', name: outB.name, how: outB.how, wkType: d.wk.type, runs: outB.runs, balls: outB.balls,
        f4: outB.f4, f6: outB.f6, bowler: bowler.name, fow: inn.runs + '-' + inn.wkts, ov: oversStr(inn.balls),
        pship: inn.pship.runs
      });
      inn.pship = newPship();
      // vacate the dismissed batter's end
      if (inn.s === outIdx) inn.s = -1; else if (inn.ns === outIdx) inn.ns = -1;
      if (!isAllOut(st, inn)) inn.needBatter = true;
    }

    inn.thisOver.push({ l: lbl, c: cls });
    inn.log.push({ no: ballNo, bowler: bowler.name, batter: striker.name, l: lbl, runs: total, legal: legal });

    // --- free hit for next delivery ---
    inn.freeHit = !!M.freeHit && (isNb || (wasFreeHit && isWd));
    if (isNb && M.freeHit) events.push({ type: 'freehit' });

    // --- over complete ---
    var overDone = legal && inn.balls % 6 === 0;
    if (overDone) {
      // maiden = no runs charged to the bowler in the over (byes/leg byes don't spoil it; wides/no-balls do)
      if (inn.overRuns === 0) { bowler.maidens++; events.push({ type: 'maiden', bowler: bowler.name }); }
      inn.overs.push({ bowler: bowler.name, balls: inn.thisOver, runs: inn.overTotal, score: inn.runs + '-' + inn.wkts });
      inn.thisOver = []; inn.overRuns = 0; inn.overTotal = 0;
      swap(inn);
      inn.lastBw = inn.bw;
      events.push({ type: 'overEnd', over: inn.balls / 6, bowler: bowler.name });
    }

    // --- innings end ---
    var reason = '';
    if (inn.target && inn.runs >= inn.target) reason = 'target';
    else if (isAllOut(st, inn)) reason = 'allout';
    else if (inn.balls >= inn.oversLimit * 6) reason = 'overs';
    if (reason) {
      events = events.concat(endInnings(st, reason));
    } else if (overDone) {
      inn.bw = -1; inn.needBowler = true;
    }
    return events;
  }

  function swapStrike(st) {
    var inn = curInn(st);
    if (!inn || !inn.started || inn.done) throw new Error('Innings chal nahi rahi');
    swap(inn);
  }

  function addPenalty(st, runs) {
    var inn = curInn(st);
    if (!inn || !inn.started || inn.done) throw new Error('Innings chal nahi rahi');
    runs = parseInt(runs, 10) || 5;
    inn.runs += runs; inn.extras.pen += runs; inn.pship.runs += runs;
    inn.log.push({ no: oversStr(inn.balls), l: '+' + runs + 'P', runs: runs, legal: false });
    if (inn.target && inn.runs >= inn.target) return endInnings(st, 'target');
    return [];
  }

  // Non-delivery dismissal / retirement
  function retire(st, who, type) {
    var inn = curInn(st), R = RETIRE[type];
    if (!R) throw new Error('Type galat hai');
    if (!inn || !inn.started || inn.done) throw new Error('Innings chal nahi rahi');
    if (inn.needBatter) throw new Error('Pehle naya batter chuno');
    var idx = who === 'ns' ? inn.ns : inn.s;
    var b = inn.batters[idx];
    b.how = howOutText(type);
    if (R.wicket) {
      b.out = true; inn.wkts++;
      inn.fow.push({ w: inn.wkts, runs: inn.runs, ov: oversStr(inn.balls), name: b.name, bat: b.runs });
      inn.pship = newPship();
    } else {
      b.retired = true;
    }
    if (who === 'ns') inn.ns = -1; else inn.s = -1;
    var ev = [{ type: R.wicket ? 'wicket' : 'retired', name: b.name, how: b.how, runs: b.runs, balls: b.balls, f4: b.f4, f6: b.f6, fow: inn.runs + '-' + inn.wkts, ov: oversStr(inn.balls) }];
    if (isAllOut(st, inn)) return ev.concat(endInnings(st, 'allout'));
    inn.needBatter = true;
    return ev;
  }

  function endInnings(st, reason) {
    var M = st.match, inn = curInn(st);
    if (inn.done) return [];
    inn.done = true; inn.endReason = reason || 'declared';
    inn.needBowler = false; inn.needBatter = false; inn.freeHit = false;
    if (inn.thisOver.length) {
      inn.overs.push({ bowler: (inn.bowlers[inn.bw] || {}).name || '', balls: inn.thisOver, runs: inn.overTotal, score: inn.runs + '-' + inn.wkts, partial: true });
      inn.thisOver = []; inn.overRuns = 0; inn.overTotal = 0;
    }
    var ev = [{ type: 'inningsEnd', reason: inn.endReason, team: M.teams[inn.bat].name, runs: inn.runs, wkts: inn.wkts, overs: oversStr(inn.balls) }];
    if (st.cur === 0) {
      M.status = 'break';
      var ol = M.oversLimit2 || M.oversLimit;
      st.innings[1] = newInnings(1 - inn.bat, inn.runs + 1, ol);
    } else {
      computeResult(st);
      ev.push({ type: 'matchEnd', result: M.result, winner: M.winner });
    }
    return ev;
  }

  function beginSecondInnings(st) {
    if (st.cur !== 0 || !st.innings[0].done || !st.innings[1]) throw new Error('Pehli innings abhi khatam nahi hui');
    st.cur = 1;
    st.match.status = 'live';
  }

  function computeResult(st) {
    var M = st.match, a = st.innings[0], b = st.innings[1];
    var tA = M.teams[a.bat], tB = M.teams[b.bat];
    if (b.runs >= b.target) {
      var w = wicketsToAllOut(st) - b.wkts;
      var left = b.oversLimit * 6 - b.balls;
      M.winner = b.bat;
      M.result = tB.name + ' won by ' + plural(w, 'wicket') + (left > 0 ? ' (' + plural(left, 'ball') + ' left)' : '');
    } else if (b.runs === b.target - 1) {
      M.winner = -1; M.result = 'Match tied';
    } else {
      var r = b.target - 1 - b.runs;
      M.winner = a.bat; M.result = tA.name + ' won by ' + plural(r, 'run');
    }
    M.status = 'done';
  }

  // Change overs / target mid-match (rain reduced games — enter revised target manually)
  function reviseInnings(st, oversLimit, target) {
    var inn = curInn(st);
    if (oversLimit) inn.oversLimit = Math.max(1, parseInt(oversLimit, 10));
    if (target && st.cur === 1) inn.target = Math.max(1, parseInt(target, 10));
  }

  // ---------- Derived view ----------
  function extrasTotal(inn) { var e = inn.extras; return e.wd + e.nb + e.b + e.lb + e.pen; }

  function yetToBat(st, innIdx) {
    var inn = st.innings[innIdx === undefined ? st.cur : innIdx];
    var team = st.match.teams[inn.bat];
    var res = [];
    team.players.forEach(function (p) {
      var i = findBatter(inn, p);
      if (i < 0) res.push(p);
    });
    inn.batters.forEach(function (b, i) { if (b.retired && !b.out && i !== inn.s && i !== inn.ns) res.push(b.name); });
    return res;
  }

  function bowlingOptions(st) {
    var inn = curInn(st), team = st.match.teams[inn.bowl];
    var names = team.players.slice();
    inn.bowlers.forEach(function (b) { if (!names.some(function (n) { return same(n, b.name); })) names.push(b.name); });
    return names.map(function (n) {
      var i = findBowler(inn, n), b = i >= 0 ? inn.bowlers[i] : null;
      var c = canBowl(st, n);
      return { name: n, fig: b ? (oversStr(b.balls) + '-' + b.maidens + '-' + b.runs + '-' + b.wkts) : '', ok: c.ok, hard: c.hard, reason: c.reason || '' };
    });
  }

  function view(st) {
    var M = st.match, inn = curInn(st);
    if (!inn) return null;
    var bat = M.teams[inn.bat], bowl = M.teams[inn.bowl];
    var v = {
      title: M.title, venue: M.venue, status: M.status, result: M.result, inningsNo: st.cur + 1,
      bat: bat, bowl: bowl, runs: inn.runs, wkts: inn.wkts, overs: oversStr(inn.balls), balls: inn.balls,
      oversLimit: inn.oversLimit, crr: f2(rate(inn.runs, inn.balls)), extras: extrasTotal(inn),
      striker: inn.s >= 0 ? inn.batters[inn.s] : null, nonStriker: inn.ns >= 0 ? inn.batters[inn.ns] : null,
      bowler: inn.bw >= 0 ? inn.bowlers[inn.bw] : null,
      thisOver: inn.thisOver, lastOver: inn.overs.length ? inn.overs[inn.overs.length - 1] : null,
      freeHit: inn.freeHit, pship: inn.pship, started: inn.started, done: inn.done,
      target: inn.target, lastWkt: inn.fow.length ? inn.fow[inn.fow.length - 1] : null
    };
    v.ballsLeft = Math.max(0, inn.oversLimit * 6 - inn.balls);
    if (inn.target) {
      v.need = Math.max(0, inn.target - inn.runs);
      v.rrr = v.ballsLeft ? f2((v.need * 6) / v.ballsLeft) : '-';
      v.equation = v.need > 0 ? (bat.short + ' need ' + plural(v.need, 'run') + ' from ' + plural(v.ballsLeft, 'ball')) : '';
    } else {
      v.projected = Math.round(rate(inn.runs, inn.balls) * inn.oversLimit);
    }
    if (st.cur === 1) v.first = { team: M.teams[st.innings[0].bat], runs: st.innings[0].runs, wkts: st.innings[0].wkts, overs: oversStr(st.innings[0].balls) };
    // pship contributions
    var parts = [];
    [inn.s, inn.ns].forEach(function (i) { if (i >= 0) { var p = inn.pship.parts[i] || { r: 0, b: 0 }; parts.push({ name: inn.batters[i].name, r: p.r, b: p.b }); } });
    v.pshipParts = parts;
    return v;
  }

  // ---------- Points table / NRR ----------
  function matchRecord(st) {
    var M = st.match, a = st.innings[0], b = st.innings[1];
    if (!a || !b || M.status !== 'done') return null;
    var out = wicketsToAllOut(st);
    return {
      id: M.id, date: new Date().toISOString().slice(0, 10), title: M.title,
      a: M.teams[a.bat].name, b: M.teams[b.bat].name,
      aRuns: a.runs, aBalls: a.balls, aAllOut: a.wkts >= out, aQuota: a.oversLimit * 6, aWkts: a.wkts,
      bRuns: b.runs, bBalls: b.balls, bAllOut: b.wkts >= out, bQuota: b.oversLimit * 6, bWkts: b.wkts,
      winner: M.winner === -1 ? 'tie' : M.teams[M.winner].name, result: M.result
    };
  }

  // NRR = (runs scored / overs faced) - (runs conceded / overs bowled).
  // If a team is bowled out, its overs faced = full quota of overs (standard ICC method).
  function pointsTable(matches, ptsWin, ptsTie) {
    ptsWin = ptsWin === undefined ? 2 : ptsWin; ptsTie = ptsTie === undefined ? 1 : ptsTie;
    var T = {};
    function row(n) { return T[n] || (T[n] = { team: n, p: 0, w: 0, l: 0, t: 0, nr: 0, pts: 0, rf: 0, bf: 0, ra: 0, bb: 0 }); }
    (matches || []).forEach(function (m) {
      var A = row(m.a), B = row(m.b);
      A.p++; B.p++;
      if (m.winner === 'nr') { A.nr++; B.nr++; A.pts += ptsTie; B.pts += ptsTie; return; }
      if (m.winner === 'tie') { A.t++; B.t++; A.pts += ptsTie; B.pts += ptsTie; }
      else if (same(m.winner, m.a)) { A.w++; B.l++; A.pts += ptsWin; }
      else { B.w++; A.l++; B.pts += ptsWin; }
      var aF = m.aAllOut ? m.aQuota : m.aBalls, bF = m.bAllOut ? m.bQuota : m.bBalls;
      A.rf += m.aRuns; A.bf += aF; A.ra += m.bRuns; A.bb += bF;
      B.rf += m.bRuns; B.bf += bF; B.ra += m.aRuns; B.bb += aF;
    });
    var rows = Object.keys(T).map(function (k) {
      var r = T[k];
      r.nrrVal = (r.bf ? r.rf / (r.bf / 6) : 0) - (r.bb ? r.ra / (r.bb / 6) : 0);
      r.nrr = (r.nrrVal >= 0 ? '+' : '') + r.nrrVal.toFixed(3);
      r.forStr = r.rf + '/' + oversStr(r.bf); r.agStr = r.ra + '/' + oversStr(r.bb);
      return r;
    });
    rows.sort(function (x, y) { return (y.pts - x.pts) || (y.nrrVal - x.nrrVal) || (y.w - x.w); });
    return rows;
  }

  var api = {
    WK: WK, RETIRE: RETIRE, uid: uid, clone: clone, norm: norm, same: same,
    oversStr: oversStr, oversNum: oversNum, rate: rate, sr: sr, f1: f1, f2: f2, plural: plural,
    newMatch: newMatch, curInn: curInn, startInnings: startInnings, setBowler: setBowler, canBowl: canBowl,
    placeBatter: placeBatter, addBall: addBall, swapStrike: swapStrike, addPenalty: addPenalty, retire: retire,
    endInnings: endInnings, beginSecondInnings: beginSecondInnings, computeResult: computeResult,
    reviseInnings: reviseInnings, extrasTotal: extrasTotal, yetToBat: yetToBat, bowlingOptions: bowlingOptions,
    view: view, matchRecord: matchRecord, pointsTable: pointsTable, howOutText: howOutText
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CricketEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
