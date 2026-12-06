/*! Cricket Live Studio — practice/demo match generator (for testing graphics without a real match) */
(function (root) {
  'use strict';
  function rng(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; var t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  var TEAM_A = ['Rahul Thakur', 'Amit Sharma', 'Vikas Rana', 'Sunny Guleria', 'Rohit Chauhan', 'Ankit Verma', 'Deepak Kumar', 'Nitin Thakur', 'Pankaj Sen', 'Mohit Kaushal', 'Ajay Negi'];
  var TEAM_B = ['Karan Pathania', 'Sahil Jamwal', 'Manish Katoch', 'Arjun Rawat', 'Ravi Bhardwaj', 'Gaurav Dogra', 'Sachin Mehta', 'Tarun Sood', 'Vivek Chandel', 'Harsh Kanwar', 'Naveen Rao'];

  function pickBowler(E, st, r) {
    var opts = E.bowlingOptions(st).filter(function (o) { return o.ok; });
    var main = opts.filter(function (o) { return st.match.teams[E.curInn(st).bowl].players.indexOf(o.name) >= 5; });
    var list = main.length ? main : opts;
    return list[Math.floor(r() * list.length)].name;
  }

  function playBall(E, st, r) {
    var inn = E.curInn(st);
    if (inn.needBowler) E.setBowler(st, pickBowler(E, st, r));
    if (inn.needBatter) E.placeBatter(st, E.yetToBat(st)[0]);
    var x = r(), d;
    if (x < 0.32) d = { bat: 0 };
    else if (x < 0.62) d = { bat: 1 };
    else if (x < 0.72) d = { bat: 2 };
    else if (x < 0.74) d = { bat: 3 };
    else if (x < 0.85) d = { bat: 4, bound: true };
    else if (x < 0.905) d = { bat: 6, bound: true };
    else if (x < 0.935) d = { ext: 'wd' };
    else if (x < 0.945) d = { ext: 'nb', bat: 1 };
    else if (x < 0.965) d = { ext: 'lb', extRuns: 1 };
    else {
      var y = r(), type = y < 0.5 ? 'caught' : y < 0.75 ? 'bowled' : y < 0.85 ? 'lbw' : y < 0.95 ? 'runout' : 'stumped';
      if (inn.freeHit && type !== 'runout') d = { bat: 1 };
      else d = { wk: { type: type, fielder: st.match.teams[inn.bowl].players[Math.floor(r() * 11)], who: 's' } };
    }
    return E.addBall(st, d);
  }

  // mode: 'first' (1st innings in progress), 'chase' (2nd innings in progress), 'done'
  function build(E, mode, seed) {
    var r = rng(seed || 6);
    var st = E.newMatch({
      title: 'Thatta Premier League 2026', venue: 'Thatta Ground, Mandi', oversLimit: 20, players: 11,
      teams: [{ name: 'Thatta Warriors', short: 'THW', color: '#1565C0', players: TEAM_A }, { name: 'Rewalsar Royals', short: 'RWR', color: '#C62828', players: TEAM_B }],
      tossWinner: 0, tossDecision: 'bat'
    });
    E.startInnings(st, TEAM_A[0], TEAM_A[1], TEAM_B[10]);
    var stopFirst = mode === 'first' ? 6 * 15 + 2 : 999;
    var guard = 0;
    while (!st.innings[0].done && E.curInn(st).balls < stopFirst && guard++ < 400) playBall(E, st, r);
    if (mode === 'first') { var i0 = E.curInn(st); if (i0.needBowler) E.setBowler(st, pickBowler(E, st, r)); if (i0.needBatter) E.placeBatter(st, E.yetToBat(st)[0]); return st; }
    if (!st.innings[0].done) E.endInnings(st, 'overs');
    E.beginSecondInnings(st);
    E.startInnings(st, TEAM_B[0], TEAM_B[1], TEAM_A[10]);
    var stop2 = mode === 'chase' ? 6 * 14 + 3 : 999;
    guard = 0;
    while (!st.innings[1].done && E.curInn(st).balls < stop2 && guard++ < 400) playBall(E, st, r);
    var inn = E.curInn(st);
    if (!inn.done) { if (inn.needBowler) E.setBowler(st, pickBowler(E, st, r)); if (inn.needBatter) E.placeBatter(st, E.yetToBat(st)[0]); }
    if (mode === 'done' && !inn.done) E.endInnings(st, 'overs');
    return st;
  }

  function points(E) {
    return [
      { a: 'Thatta Warriors', b: 'Rewalsar Royals', aRuns: 168, aBalls: 120, aAllOut: false, aQuota: 120, bRuns: 151, bBalls: 120, bAllOut: false, bQuota: 120, winner: 'Thatta Warriors' },
      { a: 'Mandi Strikers', b: 'Sundernagar Lions', aRuns: 142, aBalls: 117, aAllOut: true, aQuota: 120, bRuns: 143, bBalls: 104, bAllOut: false, bQuota: 120, winner: 'Sundernagar Lions' },
      { a: 'Rewalsar Royals', b: 'Mandi Strikers', aRuns: 177, aBalls: 120, aAllOut: false, aQuota: 120, bRuns: 160, bBalls: 120, bAllOut: false, bQuota: 120, winner: 'Rewalsar Royals' },
      { a: 'Sundernagar Lions', b: 'Thatta Warriors', aRuns: 155, aBalls: 120, aAllOut: false, aQuota: 120, bRuns: 156, bBalls: 112, bAllOut: false, bQuota: 120, winner: 'Thatta Warriors' }
    ];
  }

  root.CricketDemo = { build: build, points: points, TEAM_A: TEAM_A, TEAM_B: TEAM_B };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CricketDemo;
})(typeof window !== 'undefined' ? window : globalThis);
