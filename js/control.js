/*! Cricket Live Studio — Control Panel logic */
(function () {
  'use strict';
  var E = window.CricketEngine, D = window.CricketDemo;
  // Android scorer app (WebView with AndroidBridge) — no OBS; score goes to the camera phone (Larix) instead
  var AB = window.AndroidBridge || null;
  var ANDROID = !!AB || /[?&]android=1/.test(location.search);
  if (ANDROID) document.body.classList.add('android');

  // ================= storage =================
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('save failed', e); } }
  };

  var S = LS.get('cls_state', null);           // current match (undoable)
  var UNDO = LS.get('cls_undo', []);
  var UI = Object.assign({ bug: true, showTitle: true, title: '', subtitle: '', sponsor: '', card: null, cardInn: null, events: [], replay: false, replayText: 'ACTION REPLAY', replaySub: 'SLOW MOTION', showLastWkt: false }, LS.get('cls_ui', {}));
  UI.replay = false;
  var PTS = Object.assign({ matches: [], title: '' }, LS.get('cls_points', {}));
  var CFG = Object.assign({
    host: 'localhost', port: 4455, password: '', autoConnect: true,
    autoReplay: true, rpFour: true, rpSix: true, rpWicket: true, slowPct: 50, replayLen: 8, gfxDelay: 3.5,
    replayScene: 'REPLAY', replayInput: 'Replay Clip', overlayInput: 'Cricket Overlay', breakScene: 'BREAK',
    camCount: 3, camScenes: ['CAM 1 - Main', 'CAM 2 - Side', 'CAM 3 - Wide', 'CAM 4 - Extra'], camLinks: ['', '', '', ''],
    gfxFour: true, gfxSix: true, gfxWicket: true, gfxMilestone: true, gfxFreeHit: true, gfxMaiden: false, autoCards: true, cardAutoHide: 0,
    overlayPath: '', lastLive: '',
    relayOn: false, relayTopic: '', pagesBase: '', ovFit: 'contain', ovZoom: '1', ovDebug: false
  }, LS.get('cls_cfg', {}));
  if (!CFG.relayTopic) CFG.relayTopic = 'cls' + Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 8);
  if (!CFG.pagesBase && window.CLS_PAGES_BASE) CFG.pagesBase = window.CLS_PAGES_BASE;

  function saveAll() { LS.set('cls_state', S); LS.set('cls_undo', UNDO.slice(-150)); LS.set('cls_ui', UI); LS.set('cls_points', PTS); LS.set('cls_cfg', CFG); }

  // ================= helpers =================
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function toast(msg, kind) {
    var t = document.createElement('div'); t.className = 'toast ' + (kind || ''); t.textContent = msg;
    $('toasts').appendChild(t); setTimeout(function () { t.remove(); }, kind === 'err' ? 5000 : 3000);
  }
  function inn() { return S ? E.curInn(S) : null; }
  function teamOf(i) { return S.match.teams[i]; }
  function detectOverlayPath() {
    try {
      if (location.protocol === 'file:') {
        var p = decodeURIComponent(location.pathname);
        if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
        return p.replace(/control\.html$/i, 'overlay.html');
      }
    } catch (e) { }
    return '';
  }
  // overlay path follows the app's install folder automatically unless the user typed their own
  (function () { var det = detectOverlayPath(); if (det && (CFG.overlayPathAuto !== false || !CFG.overlayPath)) { CFG.overlayPath = det; CFG.overlayPathAuto = true; } })();

  // ================= state change wrapper =================
  function act(fn, opts) {
    opts = opts || {};
    if (!S) { toast('Pehle Match Setup me match banao', 'err'); return false; }
    var snap = JSON.stringify(S);
    var ev;
    try { ev = fn(S) || []; }
    catch (e) { S = JSON.parse(snap); toast(e.message, 'err'); renderAll(); return false; }
    if (opts.undo !== false) { UNDO.push(snap); if (UNDO.length > 300) UNDO.shift(); }
    afterChange(ev, opts);
    return true;
  }

  function pushEvent(type, data) {
    UI.events.push({ id: E.uid(), type: type, ts: Date.now(), data: data || {} });
    if (UI.events.length > 12) UI.events = UI.events.slice(-12);
  }

  var cardTimer = null;
  function setCard(c, innIdx) {
    UI.card = c || null;
    if (innIdx !== undefined) UI.cardInn = innIdx;
    clearTimeout(cardTimer);
    if (c && +CFG.cardAutoHide > 0) cardTimer = setTimeout(function () { UI.card = null; saveAll(); renderGfx(); broadcast(); }, +CFG.cardAutoHide * 1000);
  }

  function afterChange(events, opts) {
    var replayWanted = false;
    (events || []).forEach(function (e) {
      switch (e.type) {
        case 'four': if (CFG.gfxFour) pushEvent('four', e); if (CFG.rpFour) replayWanted = true; break;
        case 'six': if (CFG.gfxSix) pushEvent('six', e); if (CFG.rpSix) replayWanted = true; break;
        case 'wicket': if (CFG.gfxWicket) pushEvent('wicket', e); if (CFG.rpWicket && e.wkType) replayWanted = true; break;
        case 'retired': if (CFG.gfxWicket) pushEvent('retired', e); break;
        case 'fifty': if (CFG.gfxMilestone) pushEvent('fifty', e); break;
        case 'hundred': if (CFG.gfxMilestone) pushEvent('hundred', e); break;
        case 'freehit': if (CFG.gfxFreeHit) pushEvent('freehit', e); break;
        case 'maiden': if (CFG.gfxMaiden) pushEvent('maiden', e); break;
        case 'inningsEnd':
          if (S.cur === 0 && S.innings[1]) {
            pushEvent('innings', { line: teamOf(S.innings[0].bat).short + ' ' + e.runs + '-' + e.wkts + ' (' + e.overs + ' ov)', line2: teamOf(S.innings[1].bat).name + ' need ' + S.innings[1].target + ' to win' });
            if (CFG.autoCards) setTimeout(function () { setCard('target'); saveAll(); renderAll(); broadcast(); }, 4500);
          }
          break;
        case 'matchEnd':
          pushEvent('result', { short: e.winner >= 0 ? teamOf(e.winner).short : 'MATCH', line: e.result });
          if (S.match.toPoints) addCurrentToPoints(true);
          if (CFG.autoCards) setTimeout(function () { setCard('summary'); saveAll(); renderAll(); broadcast(); }, 5500);
          break;
      }
    });
    saveAll();
    renderAll();
    broadcast();
    if (replayWanted && CFG.autoReplay && OBSS.connected) runReplay(true);
    if (!opts || !opts.noPrompt) setTimeout(promptNext, 60);
  }

  function undo() {
    if (!UNDO.length) { toast('Undo ke liye kuch nahi'); return; }
    S = JSON.parse(UNDO.pop());
    saveAll(); renderAll(); broadcast();
    toast('Undo ho gaya', 'ok');
  }

  // ================= OBS =================
  var obs = new OBSLink.OBSClient();
  var OBSS = { connected: false, scenes: [], program: '', replayActive: null, streaming: false, recording: false, vendorOk: null, version: '' };
  var reconnTimer = null, replayBusy = false, manualDisconnect = false;

  function connectOBS(silent) {
    clearTimeout(reconnTimer);
    manualDisconnect = false;
    return obs.connect({ host: CFG.host, port: +CFG.port || 4455, password: CFG.password })
      .then(function (info) { OBSS.version = info && info.obsWebSocketVersion; if (!silent) toast('OBS connected ✔', 'ok'); })
      .catch(function (e) {
        OBSS.connected = false; renderHeader(); renderObsTab(e.message);
        if (!silent) toast(e.message, 'err');
        if (CFG.autoConnect && !manualDisconnect) reconnTimer = setTimeout(function () { connectOBS(true); }, 5000);
      });
  }
  obs.on('connected', function (info) { OBSS.connected = true; OBSS.vendorOk = null; OBSS.version = (info && info.obsWebSocketVersion) || OBSS.version; refreshOBS(); broadcast(); });
  obs.on('disconnected', function () {
    OBSS.connected = false; renderHeader(); renderObsTab(); renderScenes();
    if (CFG.autoConnect && !manualDisconnect) reconnTimer = setTimeout(function () { connectOBS(true); }, 3000);
  });
  obs.on('CurrentProgramSceneChanged', function (d) { OBSS.program = d.sceneName; if (d.sceneName !== CFG.replayScene) { CFG.lastLive = d.sceneName; saveAll(); } renderScenes(); renderHeader(); });
  obs.on('SceneListChanged', function () { refreshScenes(); });
  obs.on('SceneCreated', function () { refreshScenes(); });
  obs.on('SceneRemoved', function () { refreshScenes(); });
  obs.on('SceneNameChanged', function () { refreshScenes(); });
  obs.on('ReplayBufferStateChanged', function (d) { OBSS.replayActive = !!d.outputActive; renderHeader(); renderCams(); });
  obs.on('StreamStateChanged', function (d) { OBSS.streaming = !!d.outputActive; renderHeader(); });
  obs.on('RecordStateChanged', function (d) { OBSS.recording = !!d.outputActive; renderHeader(); });

  function refreshScenes() {
    if (!OBSS.connected) return Promise.resolve();
    return obs.req('GetSceneList').then(function (r) {
      OBSS.scenes = (r.scenes || []).slice().sort(function (a, b) { return b.sceneIndex - a.sceneIndex; }).map(function (s) { return s.sceneName; });
      OBSS.program = r.currentProgramSceneName || r.currentProgramSceneUuid || OBSS.program;
      if (OBSS.program && OBSS.program !== CFG.replayScene) CFG.lastLive = OBSS.program;
      renderScenes(); renderHeader();
    }).catch(function () { });
  }
  function refreshOBS() {
    refreshScenes();
    obs.req('GetReplayBufferStatus').then(function (r) { OBSS.replayActive = !!r.outputActive; }).catch(function () { OBSS.replayActive = null; }).then(function () { renderHeader(); renderCams(); });
    obs.req('GetStreamStatus').then(function (r) { OBSS.streaming = !!r.outputActive; renderHeader(); }).catch(function () { });
    obs.req('GetRecordStatus').then(function (r) { OBSS.recording = !!r.outputActive; renderHeader(); }).catch(function () { });
    // check that OBS browser sources can receive our events (obs-browser "emit_event")
    obs.req('CallVendorRequest', { vendorName: 'obs-browser', requestType: 'emit_event', requestData: { event_name: 'cricket-studio', event_data: { ping: 1 } } })
      .then(function () { OBSS.vendorOk = true; }).catch(function () { OBSS.vendorOk = false; }).then(function () { renderObsTab(); });
    renderObsTab();
  }

  function switchScene(name) {
    if (!OBSS.connected) { toast('OBS connected nahi hai', 'err'); return; }
    obs.req('SetCurrentProgramScene', { sceneName: name }).catch(function (e) { toast(e.message, 'err'); });
  }

  function setReplayFlag(on) { UI.replay = on; saveAll(); broadcast(); }

  // Instant replay: save replay buffer → (after graphic) play last N sec in slow motion on REPLAY scene → back to live
  function runReplay(auto) {
    if (replayBusy) return;
    if (!OBSS.connected) { toast('Replay ke liye OBS connect karo', 'err'); return; }
    replayBusy = true;
    var t0 = Date.now(), prevScene = null, input = CFG.replayInput, slow = Math.max(10, Math.min(200, +CFG.slowPct || 50));
    var lenMs = Math.max(2, +CFG.replayLen || 8) * 1000;
    (async function () {
      try {
        var st = await obs.req('GetReplayBufferStatus').catch(function () { return { outputActive: false }; });
        if (!st.outputActive) {
          if (!auto) toast('Replay Buffer band hai — "Start Replay Buffer" dabao (OBS Settings → Output me Replay Buffer ON hona chahiye)', 'err');
          return;
        }
        var savedP = obs.waitFor('ReplayBufferSaved', 8000);
        await obs.req('SaveReplayBuffer');
        var path = null;
        try { path = (await savedP).savedReplayPath; } catch (e) { }
        if (!path) { try { path = (await obs.req('GetLastReplayBufferReplay')).savedReplayPath; } catch (e) { } }
        if (!path) throw new Error('Replay file nahi mili');
        var wait = (auto ? (+CFG.gfxDelay || 0) * 1000 : 300) - (Date.now() - t0);
        if (wait > 0) await sleep(wait);
        var cur = await obs.req('GetCurrentProgramScene').catch(function () { return {}; });
        prevScene = cur.currentProgramSceneName || cur.sceneName || CFG.lastLive;
        if (prevScene === CFG.replayScene) prevScene = CFG.lastLive;
        await obs.req('SetInputSettings', { inputName: input, overlay: true, inputSettings: { is_local_file: true, local_file: path, speed_percent: slow, looping: false, restart_on_activate: true, close_when_inactive: true, clear_on_media_end: false } });
        setReplayFlag(true);
        await obs.req('SetCurrentProgramScene', { sceneName: CFG.replayScene });
        await sleep(120);
        await obs.req('TriggerMediaInputAction', { inputName: input, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' }).catch(function () { });
        var playMs = lenMs * 100 / slow;
        await sleep(450);
        try {
          var ms = await obs.req('GetMediaInputStatus', { inputName: input });
          if (ms.mediaDuration && ms.mediaDuration > lenMs + 300) await obs.req('SetMediaInputCursor', { inputName: input, mediaCursor: Math.round(ms.mediaDuration - lenMs) });
          else if (ms.mediaDuration) playMs = ms.mediaDuration * 100 / slow;
        } catch (e) { }
        var ended = obs.waitFor('MediaInputPlaybackEnded', playMs + 6000, function (d) { return d.inputName === input; }).catch(function () { });
        await Promise.race([ended, sleep(playMs + 300)]);
      } catch (e) {
        toast('Replay: ' + e.message, 'err');
      } finally {
        if (prevScene && OBSS.connected) {
          await obs.req('SetCurrentProgramScene', { sceneName: prevScene }).catch(function () { });
        }
        setReplayFlag(false);
        replayBusy = false;
      }
    })();
  }

  function backToLive() {
    var target = CFG.lastLive || OBSS.scenes.filter(function (s) { return s !== CFG.replayScene && s !== CFG.breakScene; })[0];
    if (target) switchScene(target);
    setReplayFlag(false);
  }

  async function autoSetup() {
    var logEl = $('setupLog');
    function log(m) { logEl.textContent += '\n' + m; logEl.scrollTop = 1e9; }
    logEl.textContent = 'Auto setup shuru…';
    if (!OBSS.connected) { log('✖ OBS connected nahi hai. "OBS & Help" tab se connect karo.'); return; }
    try {
      var vs = await obs.req('GetVideoSettings');
      var W = vs.baseWidth || 1920, H = vs.baseHeight || 1080;
      log('Canvas: ' + W + '×' + H);
      var sl = await obs.req('GetSceneList');
      var sceneNames = {}; (sl.scenes || []).forEach(function (s) { sceneNames[s.sceneName] = 1; });
      var il = await obs.req('GetInputList');
      var inputNames = {}; (il.inputs || []).forEach(function (i) { inputNames[i.inputName] = 1; });
      var fit = function (scene, id) {
        return obs.req('SetSceneItemTransform', { sceneName: scene, sceneItemId: id, sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, boundsType: 'OBS_BOUNDS_STRETCH', boundsAlignment: 0, boundsWidth: W, boundsHeight: H } }).catch(function () { });
      };
      var ensureScene = async function (n) { if (!sceneNames[n]) { await obs.req('CreateScene', { sceneName: n }); sceneNames[n] = 1; log('✔ Scene bana: ' + n); } else log('• Scene pehle se hai: ' + n); };
      var addSource = async function (scene, name, kind, settings) {
        if (inputNames[name]) {
          var items = (await obs.req('GetSceneItemList', { sceneName: scene })).sceneItems || [];
          if (items.some(function (i) { return i.sourceName === name; })) { log('  • ' + name + ' already in ' + scene); return; }
          var r1 = await obs.req('CreateSceneItem', { sceneName: scene, sourceName: name, sceneItemEnabled: true });
          await fit(scene, r1.sceneItemId); log('  ✔ ' + name + ' → ' + scene); return;
        }
        var r = await obs.req('CreateInput', { sceneName: scene, inputName: name, inputKind: kind, inputSettings: settings, sceneItemEnabled: true });
        inputNames[name] = 1; await fit(scene, r.sceneItemId); log('  ✔ ' + name + ' banaya (' + scene + ')');
      };
      var n = +CFG.camCount || 1, scenesForOverlay = [];
      for (var i = 0; i < n; i++) {
        var sn = (CFG.camScenes[i] || ('CAM ' + (i + 1))).trim();
        await ensureScene(sn);
        var link = (CFG.camLinks[i] || '').trim();
        if (link) await addSource(sn, sn + ' Feed', 'browser_source', { url: link, width: 1920, height: 1080, reroute_audio: true, shutdown: false });
        scenesForOverlay.push(sn);
      }
      await ensureScene(CFG.replayScene);
      await addSource(CFG.replayScene, CFG.replayInput, 'ffmpeg_source', { is_local_file: true, local_file: '', speed_percent: +CFG.slowPct || 50, looping: false, restart_on_activate: true, close_when_inactive: true });
      scenesForOverlay.push(CFG.replayScene);
      await ensureScene(CFG.breakScene);
      await addSource(CFG.breakScene, 'Break Background', 'color_source_v3', { color: 4279897867, width: W, height: H });
      scenesForOverlay.push(CFG.breakScene);
      var op = (CFG.overlayPath || detectOverlayPath()).replace(/\\/g, '/');
      if (!op) log('✖ Overlay path khaali hai — upar field me overlay.html ka poora path daalo');
      for (var j = 0; j < scenesForOverlay.length; j++) {
        await addSource(scenesForOverlay[j], CFG.overlayInput, 'browser_source', { is_local_file: true, local_file: op, width: 1920, height: 1080, shutdown: false, restart_when_active: false });
      }
      try { var rb = await obs.req('GetReplayBufferStatus'); log(rb.outputActive ? '✔ Replay Buffer chal raha hai' : '• Replay Buffer band hai → "Start Replay Buffer" dabao'); }
      catch (e) { log('✖ Replay Buffer OBS me ON nahi hai: Settings → Output → Replay Buffer ✔ Enable (max 15 sec)'); }
      await obs.req('SetCurrentProgramScene', { sceneName: scenesForOverlay[0] }).catch(function () { });
      log('\n✅ Setup complete! Scenes: ' + scenesForOverlay.join(', '));
      refreshScenes(); broadcast();
    } catch (e) { log('✖ Error: ' + e.message); }
  }

  // ================= broadcast to overlay =================
  var bc = null; try { bc = new BroadcastChannel('cricket-live-studio'); } catch (e) { }
  function payload() {
    var st = Object.assign({}, S, { innings: S.innings.map(function (i) { return i ? Object.assign({}, i, { log: undefined }) : i; }) });
    var ui = Object.assign({}, UI, { pointsTitle: PTS.title });
    return { t: Date.now(), state: st, ui: ui, points: E.pointsTable(PTS.matches) };
  }
  function broadcast() {
    if (!S) return;
    var p = payload();
    try { localStorage.setItem('cls_live', JSON.stringify(p)); } catch (e) { }
    try { if (bc) bc.postMessage(p); } catch (e) { }
    var fr = $('pvFrame'); try { if (fr && fr.contentWindow) fr.contentWindow.postMessage({ __cls: 1, payload: p }, '*'); } catch (e) { }
    if (ANDROID) androidPush(p);
    if (OBSS.connected) {
      obs.req('CallVendorRequest', { vendorName: 'obs-browser', requestType: 'emit_event', requestData: { event_name: 'cricket-studio', event_data: p } })
        .then(function () { if (OBSS.vendorOk !== true) { OBSS.vendorOk = true; renderObsTab(); } })
        .catch(function () { if (OBSS.vendorOk !== false) { OBSS.vendorOk = false; renderObsTab(); } });
      obs.req('BroadcastCustomEvent', { eventData: { cls: p } }).catch(function () { });
    }
  }
  setInterval(broadcast, 3000);

  // ---- Android: send to the local overlay server (Larix on camera phone) + optional online relay ----
  var lastRelayKey = '';
  function androidPush(p) {
    if (!AB) return;
    try { AB.pushState(JSON.stringify(p)); } catch (e) { }
    if (!CFG.relayOn || !CFG.relayTopic) return;
    var lite = litePayload(p, 0);
    var key = JSON.stringify([lite.state, lite.ui, lite.points]);
    if (key === lastRelayKey) return;
    lastRelayKey = key;
    compressPayload(p, 0, function (b64) { try { AB.relay(b64); } catch (e) { } });
  }
  function litePayload(p, level) {
    var st = JSON.parse(JSON.stringify(p.state));
    st.innings.forEach(function (i) { if (!i) return; delete i.log; i.overs = (i.overs || []).slice(-1); if (level >= 1) i.fow = (i.fow || []).slice(-1); });
    if (level >= 1) st.match.teams.forEach(function (t) { t.players = []; });
    var ui = Object.assign({}, p.ui, { events: (p.ui.events || []).slice(level >= 1 ? -2 : -4) });
    return { t: p.t, state: st, ui: ui, points: level >= 2 ? [] : p.points };
  }
  function compressPayload(p, level, cb) {
    var json = JSON.stringify(litePayload(p, level));
    var done = function (b64) { if (b64.length > 3900 && level < 2) compressPayload(p, level + 1, cb); else cb(b64); };
    if (typeof CompressionStream === 'undefined') { done(btoa(unescape(encodeURIComponent(json)))); return; }
    new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf), s = '';
      for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
      done(btoa(s));
    }).catch(function () { done(btoa(unescape(encodeURIComponent(json)))); });
  }
  function ovParams() {
    var q = [];
    if (CFG.ovFit && CFG.ovFit !== 'contain') q.push('fit=' + CFG.ovFit);
    if (CFG.ovZoom && +CFG.ovZoom !== 1) q.push('zoom=' + CFG.ovZoom);
    if (CFG.ovDebug) q.push('debug=1');
    return q;
  }
  function relayLink() { var base = (CFG.pagesBase || '').trim(); if (!base) return ''; if (!/\/$/.test(base)) base += '/'; return base + 'overlay.html?' + ['relay=' + encodeURIComponent(CFG.relayTopic)].concat(ovParams()).join('&'); }
  function renderLive() {
    if (!ANDROID) return;
    var st = {}, net = { ips: [], port: 8080 };
    try { st = JSON.parse(AB.status()); } catch (e) { }
    try { net = JSON.parse(AB.netInfo()); } catch (e) { }
    $('liveStatus').innerHTML = (st.running ? '✅ Score server chal raha hai' : '❌ Server band hai — "Server restart" dabao') +
      '<br>' + (st.clients > 0 ? '✅ <b>Camera phone juda hai</b> (' + st.clients + ')' : '⏳ Camera phone abhi juda nahi (Larix me link lagao)') +
      (st.version ? '<br><small>App v' + esc(st.version) + '</small>' : '');
    var ips = (net.ips || []).filter(function (x) { return !/^(rmnet|ccmni|dummy|v4-)/.test(x.name); });
    $('liveLinks').innerHTML = ips.length ? ips.map(function (x, i) {
      var qp = ovParams();
      var url = 'http://' + x.ip + ':' + (net.port || 8080) + '/overlay.html' + (qp.length ? '?' + qp.join('&') : '');
      return '<div class="linkrow"><small>Local link' + (ips.length > 1 ? ' (' + esc(x.name) + ')' : '') + '</small><code>' + esc(url) + '</code>' +
        '<div class="row gap"><button class="btn sm" data-copy="' + esc(url) + '">📋 Copy</button><button class="btn sm" data-share="' + esc(url) + '">📤 Share</button></div></div>';
    }).join('') : '<div class="note">⚠️ Phone kisi WiFi / hotspot se juda nahi hai. Camera phone ka hotspot ON karke is phone ko usse jodo.</div>';
    var rl = relayLink();
    $('relayBox').innerHTML = !CFG.relayOn ? '<div class="note">Band hai. Local link na chale tabhi ON karo.</div>' :
      (rl ? '<div class="linkrow"><small>Online link (Larix web widget me ye daalo)</small><code>' + esc(rl) + '</code><div class="row gap"><button class="btn sm" data-copy="' + esc(rl) + '">📋 Copy</button><button class="btn sm" data-share="' + esc(rl) + '">📤 Share</button></div></div>' : '<div class="note">Upar GitHub Pages address daalo.</div>') +
      '<div class="note">Bheje gaye updates: <b>' + (st.relaySent || 0) + '</b>' + (st.relayError ? ' • ⚠️ ' + esc(st.relayError) : '') + '</div>';
    Array.prototype.forEach.call(document.querySelectorAll('#tab-live [data-copy]'), function (b) { b.onclick = function () { AB.copyText(b.dataset.copy); }; });
    Array.prototype.forEach.call(document.querySelectorAll('#tab-live [data-share]'), function (b) { b.onclick = function () { AB.shareText('Cricket overlay link', b.dataset.share); }; });
  }
  if (ANDROID) {
    setInterval(function () { if (currentTab === 'live') renderLive(); }, 3000);
    if (AB) { try { AB.setRelayTopic(CFG.relayOn ? CFG.relayTopic : ''); } catch (e) { } }
  }

  // ================= modals =================
  var modalOpen = false, modalConfirm = null;
  function openModal(html, onConfirm) {
    $('mbox').innerHTML = html; $('modal').classList.remove('hide'); modalOpen = true; modalConfirm = onConfirm || null;
    var f = $('mbox').querySelector('[autofocus]'); if (f) setTimeout(function () { f.focus(); }, 30);
  }
  function closeModal() { $('modal').classList.add('hide'); $('mbox').innerHTML = ''; modalOpen = false; modalConfirm = null; }
  $('modal').addEventListener('mousedown', function (e) { if (e.target === $('modal')) closeModal(); });

  function promptNext() {
    if (!S || modalOpen) return;
    var I = inn();
    if (S.match.status === 'done') return;
    if (S.match.status === 'break') { openBreak(); return; }
    if (!I.started) { openStartInnings(); return; }
    if (I.needBatter) { openBatter(); return; }
    if (I.needBowler) { openBowler(); return; }
  }

  function dl(id, list) { return '<datalist id="' + id + '">' + list.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>'; }

  function openStartInnings() {
    var I = inn(), bt = teamOf(I.bat), bw = teamOf(I.bowl);
    var p = bt.players, q = bw.players;
    openModal('<h2>' + (S.cur + 1) + (S.cur ? 'nd' : 'st') + ' innings shuru <small>' + esc(bt.name) + ' batting</small></h2>' +
      '<div class="form">' +
      '<label>Striker (pehli ball khelega)<input id="si_s" list="dlBat" value="' + esc(p[0] || '') + '" autofocus></label>' +
      '<label>Non-striker<input id="si_ns" list="dlBat" value="' + esc(p[1] || '') + '"></label>' +
      '<label>Opening bowler (' + esc(bw.name) + ')<input id="si_b" list="dlBowl" value="' + esc(q[q.length - 1] || '') + '"></label>' +
      '</div>' + dl('dlBat', p) + dl('dlBowl', q) +
      '<div class="mfoot"><button class="btn" id="m_cancel">Baad me</button><button class="btn big gold" id="m_ok">▶ Start</button></div>',
      function () {
        var s = $('si_s').value, ns = $('si_ns').value, b = $('si_b').value;
        if (act(function (st) { E.startInnings(st, s, ns, b); }, { noPrompt: true })) { setCard(null); closeModal(); saveAll(); renderAll(); broadcast(); }
      });
    $('m_cancel').onclick = closeModal; $('m_ok').onclick = function () { modalConfirm(); };
  }

  function openBreak() {
    var i0 = S.innings[0], i1 = S.innings[1];
    openModal('<h2>Innings complete</h2><div class="preview" style="font-size:18px">' + esc(teamOf(i0.bat).name) + ' — ' + i0.runs + '/' + i0.wkts + ' (' + E.oversStr(i0.balls) + ' ov)<br>' +
      esc(teamOf(i1.bat).name) + ' ko jeetne ke liye <b>' + i1.target + '</b> runs chahiye (' + i1.oversLimit + ' overs)</div>' +
      '<div class="row gap mt wrap"><button class="btn" id="b_bat">📋 Batting card dikhao</button><button class="btn" id="b_bowl">📋 Bowling card</button><button class="btn" id="b_tgt">🎯 Target card</button></div>' +
      '<div class="mfoot"><button class="btn" id="m_cancel">Baad me</button><button class="btn big gold" id="m_ok">▶ 2nd innings shuru</button></div>',
      function () { if (act(function (st) { E.beginSecondInnings(st); }, { noPrompt: true })) { closeModal(); openStartInnings(); } });
    $('b_bat').onclick = function () { setCard('batting', 0); saveAll(); broadcast(); renderGfx(); toast('Batting card ON (Graphics tab se hatao)'); };
    $('b_bowl').onclick = function () { setCard('bowling', 0); saveAll(); broadcast(); renderGfx(); toast('Bowling card ON'); };
    $('b_tgt').onclick = function () { setCard('target'); saveAll(); broadcast(); renderGfx(); toast('Target card ON'); };
    $('m_cancel').onclick = closeModal; $('m_ok').onclick = function () { modalConfirm(); };
  }

  function openBowler() {
    var I = inn();
    if (!I || !I.started || I.done) return;
    var opts = E.bowlingOptions(S);
    var mid = I.balls % 6 !== 0 || I.thisOver.length > 0;
    openModal('<h2>' + (I.needBowler ? 'Agle over ka bowler' : 'Bowler badlo') + ' <small>Over ' + (Math.floor(I.balls / 6) + 1) + (mid && !I.needBowler ? ' (beech over me)' : '') + '</small></h2>' +
      '<div class="plist">' + opts.map(function (o, i) {
        return '<button data-i="' + i + '" class="' + (o.ok ? '' : (o.hard ? 'dis' : 'warn')) + '"' + (o.hard ? ' disabled' : '') + '><span>' + esc(o.name) + '</span><small>' + esc(o.ok ? (o.fig || 'new') : o.reason) + '</small></button>';
      }).join('') + '</div>' +
      '<div class="row gap mt"><input id="bw_new" placeholder="Naya bowler naam" list="dlBowl2" autofocus style="flex:1"><button class="btn gold" id="bw_add">Set</button></div>' + dl('dlBowl2', teamOf(I.bowl).players) +
      '<div class="mfoot"><button class="btn" id="m_cancel">Band karo</button><span class="note">O-M-R-W figures. Pichle over wala bowler disabled hai.</span></div>',
      function () { var v = $('bw_new').value; if (v) pick(v); });
    function pick(name, force) {
      var c = E.canBowl(S, name);
      if (!c.ok && !c.hard && !force) { if (!confirm(name + ': ' + c.reason + '. Phir bhi chalana hai?')) return; force = true; }
      if (act(function (st) { E.setBowler(st, name, force); }, { noPrompt: true })) { closeModal(); setTimeout(promptNext, 50); }
    }
    Array.prototype.forEach.call($('mbox').querySelectorAll('.plist button'), function (b) { b.onclick = function () { pick(opts[+b.dataset.i].name); }; });
    $('bw_add').onclick = function () { modalConfirm(); };
    $('m_cancel').onclick = closeModal;
  }

  function openBatter() {
    var I = inn();
    if (!I || !I.needBatter) return;
    var list = E.yetToBat(S);
    var end = I.s === -1 ? 'striker end (strike pe)' : 'non-striker end';
    openModal('<h2>Naya batter <small>' + end + '</small></h2>' +
      '<div class="plist">' + list.map(function (n, i) { return '<button data-i="' + i + '"><span>' + esc(n) + '</span><small>' + (I.batters.some(function (b) { return E.same(b.name, n) && b.retired; }) ? 'retired hurt' : '') + '</small></button>'; }).join('') + '</div>' +
      '<div class="row gap mt"><input id="bt_new" placeholder="Batter ka naam" autofocus style="flex:1"><button class="btn gold" id="bt_add">Set</button></div>' +
      '<div class="mfoot"><button class="btn" id="m_cancel">Band karo</button><button class="btn" id="bt_swap">⇄ Strike ulta karo</button></div>',
      function () { var v = $('bt_new').value; if (v) pick(v); });
    function pick(name) { if (act(function (st) { E.placeBatter(st, name); }, { noPrompt: true })) { closeModal(); setTimeout(promptNext, 50); } }
    Array.prototype.forEach.call($('mbox').querySelectorAll('.plist button'), function (b) { b.onclick = function () { pick(list[+b.dataset.i]); }; });
    $('bt_add').onclick = function () { modalConfirm(); };
    $('bt_swap').onclick = function () { act(function (st) { var x = E.curInn(st); var t = x.s; x.s = x.ns; x.ns = t; }, { noPrompt: true }); closeModal(); openBatter(); };
    $('m_cancel').onclick = closeModal;
  }

  // Generic delivery dialog: extras, runs, boundary, wicket
  function openDelivery(preset) {
    var I = inn();
    if (!canScore(true)) return;
    var dm = Object.assign({ ext: null, nbType: 'bat', runs: 0, bound: false, wk: false, wkType: 'caught', who: 's', fielder: '', newBat: '' }, preset || {});
    var batList = E.yetToBat(S), bowlTeam = teamOf(I.bowl);
    var striker = I.batters[I.s], non = I.batters[I.ns];

    function validTypes() {
      return Object.keys(E.WK).filter(function (k) {
        var T = E.WK[k];
        if ((dm.ext === 'nb' || I.freeHit) && !T.onNb) return false;
        if (dm.ext === 'wd' && !T.onWd) return false;
        return true;
      });
    }
    function willAllOut() { return I.wkts + 1 >= S.match.players - 1; }
    function preview() {
      var M = S.match, pen = dm.ext === 'wd' ? M.wideRuns : dm.ext === 'nb' ? M.noBallRuns : 0;
      var bat0 = dm.wk && E.WK[dm.wkType] && E.WK[dm.wkType].bat0;
      var r = bat0 ? 0 : dm.runs;
      var parts = [];
      if (dm.ext === 'wd') parts.push((pen + r) + ' wide' + (pen + r > 1 ? 's' : ''));
      else if (dm.ext === 'nb') { parts.push(pen + ' no-ball'); if (r) parts.push(r + (dm.nbType === 'bat' ? ' bat se' : dm.nbType === 'b' ? ' byes' : ' leg byes')); }
      else if (dm.ext === 'b') parts.push(r + ' byes');
      else if (dm.ext === 'lb') parts.push(r + ' leg byes');
      else parts.push(r + ' run' + (r === 1 ? '' : 's') + ' bat se');
      var tot = pen + r;
      var s = 'Total <b>+' + tot + '</b> • ' + parts.join(' + ') + (dm.bound && !bat0 ? ' (boundary)' : '');
      if (dm.wk) s += ' • <b style="color:#ff8a80">WICKET: ' + esc((dm.who === 'ns' && E.WK[dm.wkType].either ? (non && non.name) : (striker && striker.name)) || '') + ' ' + esc(E.WK[dm.wkType].label) + '</b>';
      if (dm.ext === 'nb' || dm.ext === 'wd') s += ' • ball count nahi hogi';
      return s;
    }
    function batCtx() { return !dm.ext || (dm.ext === 'nb' && dm.nbType === 'bat'); }
    function autoBound() { dm.bound = dm.runs === 4 || (dm.runs === 6 && batCtx()); }
    function draw() {
      // keep what the user typed before re-drawing
      if ($('d_f')) dm.fielder = $('d_f').value;
      if ($('d_nb')) dm.newBat = $('d_nb').value;
      var types = validTypes();
      if (dm.wk && types.indexOf(dm.wkType) < 0) dm.wkType = types[0];
      var T = E.WK[dm.wkType] || {};
      var bat0 = dm.wk && T.bat0;
      var maxRun = dm.ext === 'wd' || dm.ext === 'b' || dm.ext === 'lb' || (dm.ext === 'nb' && dm.nbType !== 'bat') ? 6 : 7;
      var html = '<h2>Delivery details <small>Over ' + Math.floor(I.balls / 6) + '.' + (I.balls % 6 + 1) + (I.freeHit ? ' • FREE HIT' : '') + '</small></h2>' +
        '<div class="mlbl">Ball type</div><div class="seg" id="d_ext">' +
        [[null, 'Normal'], ['wd', 'Wide'], ['nb', 'No ball'], ['b', 'Bye'], ['lb', 'Leg bye']].map(function (x) { return '<button data-v="' + (x[0] || '') + '" class="' + (dm.ext === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div>' +
        (dm.ext === 'nb' ? '<div class="mlbl">No-ball pe runs kaise aaye?</div><div class="seg" id="d_nbt">' + [['bat', 'Bat se'], ['b', 'Byes'], ['lb', 'Leg byes']].map(function (x) { return '<button data-v="' + x[0] + '" class="' + (dm.nbType === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div>' : '') +
        '<div class="mlbl">' + (dm.ext === 'wd' ? 'Wide ke upar extra runs (bhaage / overthrow)' : dm.ext === 'b' || dm.ext === 'lb' || (dm.ext === 'nb' && dm.nbType !== 'bat') ? 'Kitne byes / leg byes' : 'Bat se runs') + '</div>' +
        '<div class="seg runs" id="d_runs">' + Array.apply(null, Array(maxRun + 1)).map(function (_, r) { return '<button data-v="' + r + '" class="' + (dm.runs === r ? 'on' : '') + '"' + (bat0 ? ' disabled' : '') + '>' + r + '</button>'; }).join('') + '</div>' +
        '<div class="row gap mt"><label class="chk"><input type="checkbox" id="d_bound"' + (dm.bound ? ' checked' : '') + (bat0 ? ' disabled' : '') + '> Boundary (rope pe — strike nahi badlegi)</label></div>' +
        '<div class="row gap mt"><label class="chk" style="color:#ff8a80;font-weight:700"><input type="checkbox" id="d_wk"' + (dm.wk ? ' checked' : '') + '> WICKET gira</label></div>' +
        (dm.wk ? '<div class="wkbox"><div class="seg" id="d_wkt">' + types.map(function (k) { return '<button data-v="' + k + '" class="' + (dm.wkType === k ? 'on' : '') + '">' + E.WK[k].label + '</button>'; }).join('') + '</div>' +
          (T.either ? '<div class="mlbl">Kaun out hua?</div><div class="seg" id="d_who"><button data-v="s" class="' + (dm.who === 's' ? 'on' : '') + '">' + esc(striker ? striker.name : 'Striker') + ' (striker)</button><button data-v="ns" class="' + (dm.who === 'ns' ? 'on' : '') + '">' + esc(non ? non.name : 'Non-striker') + ' (non-striker)</button></div>' : '') +
          '<div class="row gap mt">' + (T.fielder ? '<label>' + (dm.wkType === 'stumped' ? 'Wicket-keeper' : 'Fielder') + '<input id="d_f" list="dlF" value="' + esc(dm.fielder) + '" placeholder="naam (optional)"></label>' : '') +
          (!willAllOut() ? '<label>Naya batter<input id="d_nb" list="dlNB" value="' + esc(dm.newBat) + '" placeholder="baad me bhi chun sakte ho"></label>' : '<span class="note">Ye last wicket hai — innings khatam.</span>') + '</div>' +
          (bat0 ? '<div class="note mt">' + esc(T.label) + ' pe bat se run nahi hote' + (dm.ext === 'wd' ? ' (wide ka penalty run milega)' : '') + '.</div>' : '') +
          '</div>' + dl('dlF', bowlTeam.players) + dl('dlNB', batList) : '') +
        '<div class="preview" id="d_prev">' + preview() + '</div>' +
        '<div class="mfoot"><button class="btn" id="m_cancel">Cancel (Esc)</button><button class="btn big gold" id="m_ok">✔ Confirm (Enter)</button></div>';
      $('mbox').innerHTML = html;
      bindSeg('d_ext', function (v) { dm.ext = v || null; if (dm.ext !== 'nb') dm.nbType = 'bat'; if (dm.runs > 6 && dm.ext) dm.runs = 6; autoBound(); draw(); });
      bindSeg('d_nbt', function (v) { dm.nbType = v; autoBound(); draw(); });
      bindSeg('d_runs', function (v) { dm.runs = +v; autoBound(); draw(); });
      bindSeg('d_wkt', function (v) { dm.wkType = v; draw(); });
      bindSeg('d_who', function (v) { dm.who = v; draw(); });
      $('d_bound') && ($('d_bound').onchange = function () { dm.bound = this.checked; $('d_prev').innerHTML = preview(); });
      $('d_wk').onchange = function () { dm.wk = this.checked; draw(); };
      $('m_cancel').onclick = closeModal;
      $('m_ok').onclick = function () { modalConfirm(); };
    }
    function bindSeg(id, fn) { var el = $(id); if (!el) return; Array.prototype.forEach.call(el.querySelectorAll('button'), function (b) { b.onclick = function () { fn(b.dataset.v); }; }); }
    openModal('', function () {
      if ($('d_f')) dm.fielder = $('d_f').value;
      if ($('d_nb')) dm.newBat = $('d_nb').value;
      var d = { ext: dm.ext, bound: dm.bound };
      if (!dm.ext || (dm.ext === 'nb' && dm.nbType === 'bat')) d.bat = dm.runs; else d.extRuns = dm.runs;
      if (dm.ext === 'nb') d.nbType = dm.nbType;
      if (dm.wk) d.wk = { type: dm.wkType, who: dm.who, fielder: dm.fielder };
      var nb = (dm.newBat || '').trim();
      var ok = act(function (st) {
        var ev = E.addBall(st, d);
        if (nb && E.curInn(st).needBatter) E.placeBatter(st, nb);
        return ev;
      }, { noPrompt: true });
      if (ok) { closeModal(); setTimeout(promptNext, 60); }
    });
    draw();
  }

  function openRetire() {
    var I = inn();
    if (!canScore(true)) return;
    var s = I.batters[I.s], n = I.batters[I.ns];
    var who = 's', type = 'retiredhurt';
    function draw() {
      $('mbox').innerHTML = '<h2>Batter retire / timed out</h2>' +
        '<div class="mlbl">Kaun?</div><div class="seg" id="r_who"><button data-v="s" class="' + (who === 's' ? 'on' : '') + '">' + esc(s.name) + '</button><button data-v="ns" class="' + (who === 'ns' ? 'on' : '') + '">' + esc(n.name) + '</button></div>' +
        '<div class="mlbl">Type</div><div class="seg" id="r_t">' + Object.keys(E.RETIRE).map(function (k) { return '<button data-v="' + k + '" class="' + (type === k ? 'on' : '') + '">' + E.RETIRE[k].label + '</button>'; }).join('') + '</div>' +
        '<div class="note mt">Retired hurt = wicket nahi ginta, batter baad me wapas aa sakta hai. Retired out / timed out = wicket.</div>' +
        '<div class="mfoot"><button class="btn" id="m_cancel">Cancel</button><button class="btn big gold" id="m_ok">✔ Confirm</button></div>';
      Array.prototype.forEach.call($('r_who').querySelectorAll('button'), function (b) { b.onclick = function () { who = b.dataset.v; draw(); }; });
      Array.prototype.forEach.call($('r_t').querySelectorAll('button'), function (b) { b.onclick = function () { type = b.dataset.v; draw(); }; });
      $('m_cancel').onclick = closeModal; $('m_ok').onclick = function () { modalConfirm(); };
    }
    openModal('', function () { if (act(function (st) { return E.retire(st, who, type); }, { noPrompt: true })) { closeModal(); setTimeout(promptNext, 60); } });
    draw();
  }

  // ================= scoring actions =================
  function canScore(showMsg) {
    var I = inn();
    var msg = !S ? 'Pehle match banao (Match Setup)' : S.match.status === 'done' ? 'Match khatam ho chuka hai' : S.match.status === 'break' ? 'Innings break — 2nd innings shuru karo' :
      !I.started ? 'Innings shuru karo' : I.needBatter ? 'Pehle naya batter chuno' : I.needBowler ? 'Pehle bowler chuno' : '';
    if (msg) { if (showMsg) { toast(msg, 'err'); promptNext(); } return false; }
    return true;
  }
  function quick(runs) {
    if (!canScore(true)) return;
    var d = { bat: runs, bound: runs === 4 || runs === 6 };
    act(function (st) { return E.addBall(st, d); });
  }
  function quickWide() { if (!canScore(true)) return; act(function (st) { return E.addBall(st, { ext: 'wd' }); }); }
  function swapStrike() { if (!canScore(true)) return; act(function (st) { E.swapStrike(st); }, { noPrompt: true }); }

  // ================= rendering =================
  function renderAll() { renderHeader(); renderScore(); renderCams(); renderGfx(); renderPoints(); }

  function renderHeader() {
    var h = $('hdrScore');
    if (S && inn() && inn().started) {
      var v = E.view(S);
      h.innerHTML = '<span class="sc num">' + esc(v.bat.short) + ' ' + v.runs + '/' + v.wkts + '</span><span class="gold num">' + v.overs + '</span><span class="tag">' +
        (S.match.status === 'done' ? esc(S.match.result) : v.target ? esc(v.equation || 'Target ' + v.target) : 'CRR ' + v.crr) + '</span>';
    } else h.innerHTML = '<span class="tag">' + (S ? 'Innings shuru nahi hui' : 'Koi match nahi — Match Setup se shuru karo') + '</span>';
    var o = $('hdrObs'); o.className = 'chip-st ' + (OBSS.connected ? 'ok' : 'bad'); o.querySelector('span').textContent = OBSS.connected ? 'OBS connected' : 'OBS off';
    var r = $('hdrRb'); r.className = 'chip-st ' + (OBSS.replayActive ? 'ok' : OBSS.replayActive === false ? 'warn' : 'bad');
    r.querySelector('span').textContent = UI.replay ? 'REPLAY ON AIR' : OBSS.replayActive ? 'Replay ready' : 'Replay off';
    if (UI.replay) r.className = 'chip-st live';
    var sc = $('hdrScene'); sc.className = 'chip-st ' + (OBSS.program ? 'live' : ''); sc.querySelector('span').textContent = OBSS.program || '—';
    var lb = $('btnLive'); lb.textContent = OBSS.streaming ? '■ STOP LIVE' : 'GO LIVE'; lb.classList.toggle('on', OBSS.streaming);
    var rb = $('btnRec'); rb.textContent = OBSS.recording ? '■ STOP REC' : '● REC'; rb.classList.toggle('on', OBSS.recording);
  }

  function ballChips(list) { return list.map(function (c) { return '<span class="ball ' + c.c + '">' + esc(c.l) + '</span>'; }).join(''); }

  function renderScore() {
    var lb = $('liveBox'), pb = $('padBox'), sb = $('scBox');
    if (!S) {
      lb.innerHTML = '<div class="cta"><h3>Koi match nahi chal raha</h3><p>Match Setup tab me teams aur overs daal kar match shuru karo,<br>ya practice ke liye demo match load karo.</p><div class="row gap"><button class="btn gold" id="cta_setup">📝 Match Setup</button><button class="btn" id="cta_demo">🧪 Demo match</button></div></div>';
      pb.innerHTML = ''; sb.innerHTML = '<p class="note">Scorecard yahan dikhega.</p>';
      $('cta_setup').onclick = function () { showTab('setup'); };
      $('cta_demo').onclick = loadDemo;
      return;
    }
    var I = inn(), v = E.view(S), M = S.match;
    // live box
    var info = [];
    if (v.started) {
      if (v.freeHit) info.push('<span class="fh">FREE HIT</span>');
      info.push('<span>CRR <b>' + v.crr + '</b></span>');
      if (v.target) { info.push('<span>Target <b>' + v.target + '</b></span>'); if (v.need > 0 && !v.done) info.push('<span>Need <b>' + v.need + '</b> from <b>' + v.ballsLeft + '</b></span><span>RRR <b>' + v.rrr + '</b></span>'); }
      else info.push('<span>Projected <b>' + v.projected + '</b></span>');
      info.push('<span>Extras <b>' + v.extras + '</b></span>');
      info.push('<span>P\'ship <b>' + v.pship.runs + '</b> (' + v.pship.balls + ')</span>');
    }
    if (M.status === 'done') info.unshift('<span class="res">' + esc(M.result) + '</span>');
    if (M.status === 'break') info.unshift('<span class="res">Innings break — ' + esc(teamOf(S.innings[1].bat).short) + ' need ' + S.innings[1].target + '</span>');
    var bats = [[I.s, true], [I.ns, false]].map(function (x) {
      var b = x[0] >= 0 ? I.batters[x[0]] : null;
      if (!b) return '<tr><td class="nm" style="color:var(--mute)">— naya batter —</td><td></td><td></td><td></td><td></td><td></td></tr>';
      return '<tr class="' + (x[1] ? 'on' : '') + '"><td class="nm">' + esc(b.name) + '</td><td><b>' + b.runs + '</b></td><td>' + b.balls + '</td><td>' + b.f4 + '</td><td>' + b.f6 + '</td><td>' + E.f1(E.sr(b.runs, b.balls)) + '</td></tr>';
    }).join('');
    var bw = v.bowler;
    lb.innerHTML = (v.started ?
      '<div class="live-top"><span class="team" style="background:' + esc(v.bat.color) + '">' + esc(v.bat.short) + '</span><span class="sc num">' + v.runs + '/' + v.wkts + '</span><span class="ov num">' + v.overs + ' <small>/ ' + v.oversLimit + ' ov</small></span>' +
      (v.first ? '<span class="note" style="margin-left:auto">' + esc(v.first.team.short) + ' ' + v.first.runs + '/' + v.first.wkts + ' (' + v.first.overs + ')</span>' : '') + '</div>' : '<h3>' + esc(v.bat.name) + ' batting — innings shuru nahi hui</h3>') +
      '<div class="live-info">' + info.join('') + '</div>' +
      (v.started ? '<table class="bat-tbl"><tr><th>Batter</th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr>' + bats +
        '<tr><td class="nm" style="color:var(--cyan)">🎯 ' + (bw ? esc(bw.name) : '— bowler chuno —') + '</td><td colspan="5">' + (bw ? E.oversStr(bw.balls) + '-' + bw.maidens + '-' + bw.runs + '-' + bw.wkts + ' &nbsp; Econ ' + E.f2(E.rate(bw.runs, bw.balls)) : '') + '</td></tr></table>' +
        '<div class="over-row"><span class="lab">THIS OVER</span>' + (ballChips(I.thisOver) || '<span class="note" style="padding:2px 8px">—</span>') + '</div>' : '');

    // pad
    var blocked = !canScore(false);
    var cta = '';
    if (blocked) {
      var btn = M.status === 'done' ? '<button class="btn gold" id="pc_new">📝 Naya match</button><button class="btn" id="pc_sum">📺 Summary card</button>' :
        M.status === 'break' ? '<button class="btn gold" id="pc_go">▶ 2nd innings shuru</button>' :
          !I.started ? '<button class="btn gold" id="pc_go">▶ Innings shuru karo</button>' :
            I.needBatter ? '<button class="btn gold" id="pc_go">🏏 Naya batter chuno</button>' : '<button class="btn gold" id="pc_go">🎯 Bowler chuno</button>';
      cta = '<div class="cta">' + btn + '</div>';
    }
    pb.innerHTML = cta +
      '<div class="pad"' + (blocked ? ' style="opacity:.35;pointer-events:none"' : '') + '>' +
      '<button class="k" data-q="0">0<small>0</small></button><button class="k" data-q="1">1<small>1</small></button><button class="k" data-q="2">2<small>2</small></button><button class="k" data-q="3">3<small>3</small></button>' +
      '<button class="k f" data-q="4">4<small>4</small></button><button class="k s" data-q="6">6<small>6</small></button>' +
      '<button class="k x" data-a="wd">WIDE<small>D</small></button><button class="k x" data-a="nb">NO BALL<small>N</small></button><button class="k y" data-a="b">BYE<small>B</small></button><button class="k y" data-a="lb">LEG BYE<small>L</small></button>' +
      '<button class="k" data-q="5">5<small>5</small></button><button class="k m" data-a="more">MORE<small>M</small></button>' +
      '<button class="k w" data-a="out">OUT<small>W</small></button><button class="k u" data-a="wdplus">WIDE +<small>⇧D</small></button><button class="k u" data-a="swap">⇄ STRIKE<small>S</small></button><button class="k u" data-a="undo">↶ UNDO<small>Z</small></button><button class="k u" data-a="replay" style="background:linear-gradient(180deg,#7f1d1d,#450a0a)">⟲ REPLAY<small>R</small></button>' +
      '</div>' +
      '<div class="pad-x"><button class="btn sm" data-a="bowler">🎯 Bowler badlo</button><button class="btn sm" data-a="retire">🚑 Retire / timed out</button><button class="btn sm" data-a="pen">+5 Penalty runs</button><button class="btn sm" data-a="endinn">⏹ Innings end karo</button>' +
      '<button class="btn sm" data-a="psh">🤝 Partnership graphic</button><button class="btn sm" data-a="hidecard">✖ Graphic hatao</button></div>';
    if (blocked) {
      var go = $('pc_go'); if (go) go.onclick = function () { promptNext(); };
      var nw = $('pc_new'); if (nw) nw.onclick = function () { showTab('setup'); };
      var sm = $('pc_sum'); if (sm) sm.onclick = function () { setCard('summary'); saveAll(); broadcast(); renderGfx(); };
    }
    Array.prototype.forEach.call(pb.querySelectorAll('[data-q]'), function (b) { b.onclick = function () { quick(+b.dataset.q); }; });
    Array.prototype.forEach.call(pb.querySelectorAll('[data-a]'), function (b) { b.onclick = function () { padAction(b.dataset.a); }; });

    // scorecard
    var showIdx = scView === null ? S.cur : scView;
    if (!S.innings[showIdx]) showIdx = S.cur;
    var J = S.innings[showIdx];
    var tabsH = '<div class="inn-tabs">' + S.innings.map(function (x, i) { return x ? '<button class="btn sm ' + (i === showIdx ? 'on' : '') + '" data-inn="' + i + '">' + esc(teamOf(x.bat).short) + ' ' + (i + 1) + (i ? 'nd' : 'st') + ' inn</button>' : ''; }).join('') + '</div>';
    var batR = J.batters.map(function (b, i) {
      var live = !J.done && (i === J.s || i === J.ns);
      return '<tr class="' + (live ? 'live' : '') + '"><td>' + esc(b.name) + (live ? '*' : '') + '</td><td class="how">' + esc(b.out ? b.how : b.retired ? 'retired hurt' : 'not out') + '</td><td><b>' + b.runs + '</b></td><td>' + b.balls + '</td><td>' + b.f4 + '</td><td>' + b.f6 + '</td><td>' + E.f1(E.sr(b.runs, b.balls)) + '</td></tr>';
    }).join('');
    var bowR = J.bowlers.map(function (b, i) {
      return '<tr class="' + (!J.done && i === J.bw ? 'live' : '') + '"><td>' + esc(b.name) + '</td><td>' + E.oversStr(b.balls) + '</td><td>' + b.maidens + '</td><td>' + b.runs + '</td><td><b>' + b.wkts + '</b></td><td>' + E.f2(E.rate(b.runs, b.balls)) + '</td><td>' + b.dots + '</td><td>' + b.wd + '</td><td>' + b.nb + '</td></tr>';
    }).join('');
    var e = J.extras;
    var overs = J.overs.slice().reverse().slice(0, 12).map(function (o, k) { var no = J.overs.length - k; return '<div><b>Ov ' + no + '</b>' + ballChips(o.balls) + '<span style="margin-left:auto">' + o.runs + ' runs • ' + esc(o.bowler) + ' • ' + o.score + '</span></div>'; }).join('');
    sb.innerHTML = tabsH +
      '<div class="sc-sum"><span><b>' + esc(teamOf(J.bat).name) + '</b> ' + J.runs + '/' + J.wkts + ' (' + E.oversStr(J.balls) + ' ov)</span><span>Extras <b>' + E.extrasTotal(J) + '</b> (wd ' + e.wd + ', nb ' + e.nb + ', b ' + e.b + ', lb ' + e.lb + (e.pen ? ', pen ' + e.pen : '') + ')</span>' + (J.target ? '<span>Target <b>' + J.target + '</b></span>' : '') + '</div>' +
      '<table class="sc-tbl"><tr><th>Batter</th><th></th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr>' + (batR || '<tr><td colspan="7" class="how">—</td></tr>') + '</table>' +
      (J.fow.length ? '<div class="sc-sum"><span>FOW: ' + J.fow.map(function (f) { return '<b>' + f.runs + '-' + f.w + '</b> (' + esc(f.name) + ', ' + f.ov + ')'; }).join(' • ') + '</span></div>' : '') +
      '<table class="sc-tbl mt"><tr><th>Bowler</th><th>O</th><th>M</th><th>R</th><th>W</th><th>Econ</th><th>0s</th><th>Wd</th><th>Nb</th></tr>' + (bowR || '<tr><td colspan="9" class="how">—</td></tr>') + '</table>' +
      (overs ? '<h3 class="mt">Over by over</h3><div class="overs-list">' + overs + '</div>' : '');
    Array.prototype.forEach.call(sb.querySelectorAll('[data-inn]'), function (b) { b.onclick = function () { scView = +b.dataset.inn; renderScore(); }; });
  }
  var scView = null;

  function padAction(a) {
    switch (a) {
      case 'wd': quickWide(); break;
      case 'wdplus': openDelivery({ ext: 'wd' }); break;
      case 'nb': openDelivery({ ext: 'nb' }); break;
      case 'b': openDelivery({ ext: 'b', runs: 1 }); break;
      case 'lb': openDelivery({ ext: 'lb', runs: 1 }); break;
      case 'more': openDelivery({}); break;
      case 'out': openDelivery({ wk: true, wkType: inn() && inn().freeHit ? 'runout' : 'caught' }); break;
      case 'swap': swapStrike(); break;
      case 'undo': undo(); break;
      case 'replay': runReplay(false); break;
      case 'bowler': if (S && inn().started && !inn().done) openBowler(); break;
      case 'retire': openRetire(); break;
      case 'pen': if (canScore(true) && confirm('Batting team ko 5 penalty runs dene hain?')) act(function (st) { return E.addPenalty(st, 5); }); break;
      case 'endinn': if (S && inn().started && !inn().done && confirm('Innings abhi khatam karni hai? (declare / rain / time)')) act(function (st) { return E.endInnings(st, 'declared'); }); break;
      case 'psh': setCard(UI.card === 'partnership' ? null : 'partnership'); saveAll(); broadcast(); renderGfx(); break;
      case 'hidecard': setCard(null); saveAll(); broadcast(); renderGfx(); break;
    }
  }

  function renderScenes() {
    var g = $('sceneGrid');
    if (!OBSS.connected) { g.innerHTML = '<p class="note">OBS connect karo — scenes yahan dikhenge.</p>'; return; }
    if (!OBSS.scenes.length) { g.innerHTML = '<p class="note">Koi scene nahi. Neeche "Auto Setup" chalao.</p>'; return; }
    g.innerHTML = OBSS.scenes.map(function (s, i) { return '<button data-s="' + esc(s) + '" class="' + (s === OBSS.program ? 'pgm' : '') + '">' + (i < 8 ? '<small>F' + (i + 1) + '</small>' : '') + esc(s) + '</button>'; }).join('');
    Array.prototype.forEach.call(g.querySelectorAll('button'), function (b) { b.onclick = function () { switchScene(b.dataset.s); }; });
  }

  function renderCams() {
    renderScenes();
    $('rbStatus').innerHTML = !OBSS.connected ? 'OBS connected nahi' : OBSS.replayActive ? '✅ Replay Buffer chal raha hai' : OBSS.replayActive === false ? '⚠️ Replay Buffer band hai' : '⚠️ Replay Buffer OBS settings me ON nahi';
    var rows = '';
    for (var i = 0; i < (+CFG.camCount || 1); i++) {
      rows += '<div class="cam-row"><label>Scene ' + (i + 1) + '<input data-cs="' + i + '" value="' + esc(CFG.camScenes[i] || '') + '"></label><label>VDO.Ninja view link (optional)<input data-cl="' + i + '" value="' + esc(CFG.camLinks[i] || '') + '" placeholder="https://vdo.ninja/?view=xxxx"></label></div>';
    }
    var cr = $('camRows');
    if (cr.dataset.n !== String(CFG.camCount)) {
      cr.innerHTML = rows; cr.dataset.n = String(CFG.camCount);
      Array.prototype.forEach.call(cr.querySelectorAll('[data-cs]'), function (el) { el.oninput = function () { CFG.camScenes[+el.dataset.cs] = el.value; saveAll(); }; });
      Array.prototype.forEach.call(cr.querySelectorAll('[data-cl]'), function (el) { el.oninput = function () { CFG.camLinks[+el.dataset.cl] = el.value.trim(); saveAll(); }; });
    }
  }

  var CARDS = [['batting', '📋 Batting card'], ['bowling', '🎯 Bowling card'], ['summary', '📊 Match summary'], ['target', '🎯 Target / Equation'], ['partnership', '🤝 Partnership'], ['points', '🏆 Points table']];
  function renderGfx() {
    $('cardBtns').innerHTML = CARDS.map(function (c) { return '<button class="btn ' + (UI.card === c[0] ? 'on gold' : '') + '" data-c="' + c[0] + '">' + c[1] + '</button>'; }).join('') + '<button class="btn red" data-c="">✖ Sab hatao</button>';
    Array.prototype.forEach.call($('cardBtns').querySelectorAll('button'), function (b) {
      b.onclick = function () { var c = b.dataset.c || null; var iv = $('cardInn').value; setCard(UI.card === c ? null : c, iv === '' ? null : +iv); saveAll(); broadcast(); renderGfx(); };
    });
    ['bug', 'showTitle', 'showLastWkt'].forEach(function (k) { $('ui_' + k).checked = UI[k] !== false && (k !== 'showLastWkt' || !!UI[k]); });
  }

  function renderPoints() {
    var rows = E.pointsTable(PTS.matches);
    $('ptsTable').innerHTML = '<table class="pts-tbl"><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>L</th><th>T</th><th>NR</th><th>Pts</th><th>NRR</th><th>For</th><th>Against</th></tr>' +
      (rows.map(function (r, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(r.team) + '</td><td>' + r.p + '</td><td>' + r.w + '</td><td>' + r.l + '</td><td>' + r.t + '</td><td>' + r.nr + '</td><td class="p">' + r.pts + '</td><td>' + r.nrr + '</td><td>' + r.forStr + '</td><td>' + r.agStr + '</td></tr>'; }).join('') || '<tr><td colspan="11" style="text-align:center;color:var(--mute)">Abhi koi match nahi</td></tr>') + '</table>';
    $('ptsMatches').innerHTML = PTS.matches.map(function (m, i) {
      return '<div class="mrow"><span><b>' + esc(m.a) + '</b> ' + m.aRuns + '/' + (m.aWkts !== undefined ? m.aWkts : '') + ' (' + E.oversStr(m.aBalls) + ') v <b>' + esc(m.b) + '</b> ' + m.bRuns + '/' + (m.bWkts !== undefined ? m.bWkts : '') + ' (' + E.oversStr(m.bBalls) + ')<br><small>' + esc(m.winner === 'nr' ? 'No result' : m.winner === 'tie' ? 'Tie' : m.winner + ' won') + (m.date ? ' • ' + m.date : '') + '</small></span><button class="btn sm red" data-del="' + i + '">✖</button></div>';
    }).join('') || '<p class="note">Match khatam hote hi result yahan apne-aap jud jayega (agar setup me ON hai).</p>';
    Array.prototype.forEach.call($('ptsMatches').querySelectorAll('[data-del]'), function (b) { b.onclick = function () { if (confirm('Ye match points table se hatana hai?')) { PTS.matches.splice(+b.dataset.del, 1); saveAll(); renderPoints(); broadcast(); } }; });
    var teams = {}; PTS.matches.forEach(function (m) { teams[m.a] = 1; teams[m.b] = 1; }); if (S) S.match.teams.forEach(function (t) { teams[t.name] = 1; });
    $('dlTeams').innerHTML = Object.keys(teams).map(function (t) { return '<option value="' + esc(t) + '">'; }).join('');
    if (document.activeElement !== $('pts_title')) $('pts_title').value = PTS.title || '';
  }

  function renderObsTab(err) {
    var el = $('obsInfo');
    if (!el) return;
    if (OBSS.connected) {
      el.innerHTML = '✅ <b>Connected</b> (obs-websocket ' + esc(OBSS.version || '') + ')<br>' +
        (OBSS.vendorOk === true ? '✅ Overlay link: OBS browser source ko score mil raha hai' : OBSS.vendorOk === false ? '⚠️ OBS browser-event link nahi chala. Plan B: overlay source ka URL <b>overlay.html?ws=1&amp;pw=PASSWORD</b> rakho (guide dekho).' : '… overlay link check ho raha hai');
    } else el.innerHTML = '❌ Connected nahi' + (err ? ' — ' + esc(err) : '') + '<br>OBS khula hona chahiye aur <b>Tools → WebSocket Server Settings → Enable</b> ON.';
  }

  // ================= setup tab =================
  function teamCardHTML(t, data) {
    return '<h3>Team ' + (t ? 'B' : 'A') + '</h3><div class="form">' +
      '<div class="row gap"><label>Team naam<input id="t' + t + '_name" value="' + esc(data.name) + '"></label><label style="flex:.45">Short (3-4)<input id="t' + t + '_short" maxlength="4" value="' + esc(data.short) + '"></label><label style="flex:none">Colour<input type="color" id="t' + t + '_color" value="' + esc(data.color) + '"></label></div>' +
      '<label>Players (ek line me ek naam — batting order me)<textarea class="players" id="t' + t + '_players" placeholder="Rahul Thakur&#10;Amit Sharma&#10;…">' + esc((data.players || []).join('\n')) + '</textarea></label></div>';
  }
  function fillSetup() {
    var M = S ? S.match : null;
    var td = M ? M.teams : [{ name: 'Team A', short: 'TMA', color: '#1565C0', players: [] }, { name: 'Team B', short: 'TMB', color: '#C62828', players: [] }];
    Array.prototype.forEach.call(document.querySelectorAll('.team-card'), function (c) { var t = +c.dataset.t; c.innerHTML = teamCardHTML(t, td[t]); });
    if (M) {
      $('m_title').value = M.title; $('m_venue').value = M.venue; $('m_overs').value = M.oversLimit; $('m_players').value = M.players;
      $('m_wdr').value = M.wideRuns; $('m_nbr').value = M.noBallRuns; $('m_freehit').checked = M.freeHit; $('m_topoints').checked = M.toPoints;
      $('m_toss').value = M.tossWinner; $('m_dec').value = M.tossDecision;
    }
    updateTossNames();
    ['t0_name', 't1_name'].forEach(function (id) { $(id).oninput = updateTossNames; });
  }
  function updateTossNames() { var o = $('m_toss').options; o[0].textContent = $('t0_name').value || 'Team A'; o[1].textContent = $('t1_name').value || 'Team B'; }
  function readTeams() {
    return [0, 1].map(function (t) {
      return { name: $('t' + t + '_name').value, short: $('t' + t + '_short').value, color: $('t' + t + '_color').value, players: $('t' + t + '_players').value.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean) };
    });
  }
  function newMatch() {
    if (S && S.match.status !== 'done' && S.match.status !== 'ready' && !confirm('Ek match chal raha hai. Naya match shuru karna hai? (purana data hat jayega — pehle "Match save" kar lo)')) return;
    var teams = readTeams();
    if (E.same(teams[0].name, teams[1].name)) { toast('Dono teams ke naam alag hone chahiye', 'err'); return; }
    S = E.newMatch({
      title: $('m_title').value, venue: $('m_venue').value, oversLimit: $('m_overs').value, players: $('m_players').value, maxBowlerOvers: $('m_maxbo').value,
      wideRuns: $('m_wdr').value, noBallRuns: $('m_nbr').value, freeHit: $('m_freehit').checked, toPoints: $('m_topoints').checked,
      teams: teams, tossWinner: +$('m_toss').value, tossDecision: $('m_dec').value
    });
    UNDO = []; UI.events = []; UI.card = null; scView = null;
    saveAll(); renderAll(); broadcast(); showTab('score');
    toast(teamOf(S.match.tossWinner).name + ' ne toss jeeta, ' + (S.match.tossDecision === 'bat' ? 'batting' : 'bowling') + ' chuni', 'ok');
    setTimeout(openStartInnings, 200);
  }
  function saveTeams() {
    if (!S) { toast('Pehle match shuru karo', 'err'); return; }
    var teams = readTeams();
    act(function (st) {
      teams.forEach(function (t, i) { var T = st.match.teams[i]; T.name = E.norm(t.name) || T.name; T.short = (E.norm(t.short) || T.short).toUpperCase().slice(0, 4); T.color = t.color; T.players = t.players; });
      st.match.title = E.norm($('m_title').value); st.match.venue = E.norm($('m_venue').value);
      st.match.freeHit = $('m_freehit').checked; st.match.toPoints = $('m_topoints').checked;
    }, { noPrompt: true });
    toast('Update ho gaya', 'ok');
  }
  function loadDemo() {
    if (S && S.match.status === 'live' && !confirm('Chal raha match hata kar demo load karein?')) return;
    S = D.build(E, 'first'); UNDO = []; UI.events = []; UI.card = null; scView = null;
    if (!PTS.matches.length) PTS.matches = D.points(E).map(function (m) { m.demo = true; return m; });
    saveAll(); fillSetup(); renderAll(); broadcast(); showTab('score');
    toast('Demo match load hua — practice karo!', 'ok');
  }
  function exportMatch() {
    var nm = S ? (S.match.teams[0].short + '-vs-' + S.match.teams[1].short + '-' + new Date().toISOString().slice(0, 10)) : 'cricket-data';
    if (AB) { AB.saveFile(nm + '.json', JSON.stringify({ app: 'cricket-live-studio', v: 1, state: S, points: PTS, ui: UI })); return; }
    var blob = new Blob([JSON.stringify({ app: 'cricket-live-studio', v: 1, state: S, points: PTS, ui: UI }, null, 1)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nm + '.json'; document.body.appendChild(a); a.click(); a.remove();
  }
  function importMatch(file) {
    var r = new FileReader();
    r.onload = function () {
      try {
        var d = JSON.parse(r.result);
        if (!d.state && !d.points) throw new Error('Ye Cricket Live Studio file nahi hai');
        if (d.state) S = d.state; if (d.points) PTS = d.points; UNDO = [];
        saveAll(); fillSetup(); renderAll(); broadcast(); toast('Load ho gaya', 'ok');
      } catch (e) { toast('File load nahi hui: ' + e.message, 'err'); }
    };
    r.readAsText(file);
  }
  function addCurrentToPoints(silent) {
    if (!S || S.match.status !== 'done') { if (!silent) toast('Match abhi khatam nahi hua', 'err'); return; }
    var rec = E.matchRecord(S);
    if (PTS.matches.some(function (m) { return m.id === rec.id; })) { if (!silent) toast('Ye match pehle se jud chuka hai'); return; }
    PTS.matches = PTS.matches.filter(function (m) { return !m.demo; });
    PTS.matches.push(rec); saveAll(); renderPoints(); if (!silent) { toast('Points table me jud gaya', 'ok'); broadcast(); }
  }
  function parseOvers(s, quota) {
    s = String(s || '').trim(); if (!s) return quota * 6;
    var p = s.split('.'); var o = parseInt(p[0], 10) || 0, b = parseInt(p[1] || '0', 10) || 0;
    return o * 6 + Math.min(5, b);
  }
  function addManualMatch() {
    var q = +$('pm_q').value || 20;
    var m = {
      id: E.uid(), date: new Date().toISOString().slice(0, 10), a: E.norm($('pm_a').value), b: E.norm($('pm_b').value),
      aRuns: +$('pm_ar').value || 0, aBalls: parseOvers($('pm_ao').value, q), aAllOut: $('pm_aao').checked, aQuota: q * 6,
      bRuns: +$('pm_br').value || 0, bBalls: parseOvers($('pm_bo').value, q), bAllOut: $('pm_bao').checked, bQuota: q * 6
    };
    if (!m.a || !m.b || E.same(m.a, m.b)) { toast('Dono teams ke sahi naam daalo', 'err'); return; }
    m.winner = $('pm_res').value === 'nr' ? 'nr' : m.bRuns > m.aRuns ? m.b : m.aRuns > m.bRuns ? m.a : 'tie';
    PTS.matches = PTS.matches.filter(function (x) { return !x.demo; });
    PTS.matches.push(m); saveAll(); renderPoints(); broadcast(); toast('Match jud gaya', 'ok');
    ['pm_a', 'pm_ar', 'pm_ao', 'pm_b', 'pm_br', 'pm_bo'].forEach(function (id) { $(id).value = ''; }); $('pm_aao').checked = $('pm_bao').checked = false;
  }

  function scorecardText() {
    if (!S) return '';
    var M = S.match, out = ['🏏 ' + (M.title || (M.teams[0].name + ' v ' + M.teams[1].name)) + (M.venue ? ' — ' + M.venue : '')];
    S.innings.forEach(function (J, k) {
      if (!J || !J.started) return;
      out.push('\n*' + M.teams[J.bat].name + ' ' + J.runs + '/' + J.wkts + ' (' + E.oversStr(J.balls) + ' ov)*');
      J.batters.forEach(function (b) { out.push(b.name + ' ' + b.runs + ' (' + b.balls + ') ' + (b.out ? b.how : 'not out')); });
      out.push('Extras ' + E.extrasTotal(J));
      out.push('_Bowling_: ' + J.bowlers.map(function (b) { return b.name + ' ' + E.oversStr(b.balls) + '-' + b.maidens + '-' + b.runs + '-' + b.wkts; }).join(', '));
    });
    if (M.result) out.push('\n🏆 ' + M.result);
    return out.join('\n');
  }

  // ================= tabs & bindings =================
  function showTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) { b.classList.toggle('on', b.dataset.tab === name); });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.classList.toggle('on', t.id === 'tab-' + name); });
    if (name === 'setup') fillSetup();
    if (name === 'gfx') { fitPreview(); broadcast(); }
    if (name === 'live') renderLive();
    currentTab = name;
  }
  var currentTab = 'score';
  Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) { b.onclick = function () { showTab(b.dataset.tab); }; });

  function fitPreview() { var box = document.querySelector('.pv'); var fr = $('pvFrame'); if (box && fr) fr.style.transform = 'scale(' + (box.clientWidth / 1920) + ')'; }
  window.addEventListener('resize', fitPreview);
  $('pvFrame').addEventListener('load', function () { fitPreview(); broadcast(); });

  // bind CFG inputs
  function bindCfg(key, type) {
    var el = $('cfg_' + key); if (!el) return;
    if (el.type === 'checkbox') el.checked = !!CFG[key]; else el.value = CFG[key];
    var show = $('v_' + key); if (show) show.textContent = CFG[key];
    el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', function () {
      CFG[key] = el.type === 'checkbox' ? el.checked : (type === 'num' ? +el.value : el.value);
      if (show) show.textContent = CFG[key];
      saveAll();
      if (key === 'camCount') renderCams();
    });
  }
  ['autoReplay', 'rpFour', 'rpSix', 'rpWicket', 'gfxFour', 'gfxSix', 'gfxWicket', 'gfxMilestone', 'gfxFreeHit', 'gfxMaiden', 'autoCards', 'autoConnect'].forEach(function (k) { bindCfg(k); });
  ['slowPct', 'replayLen', 'gfxDelay', 'camCount', 'port', 'cardAutoHide'].forEach(function (k) { bindCfg(k, 'num'); });
  ['replayScene', 'replayInput', 'breakScene', 'overlayPath', 'host', 'password'].forEach(function (k) { bindCfg(k); });
  $('cfg_overlayPath').addEventListener('input', function () { CFG.overlayPathAuto = !this.value.trim(); saveAll(); });

  // don't lose a live match by closing the window by mistake
  window.addEventListener('beforeunload', function (e) { saveAll(); if (S && S.match.status === 'live') { e.preventDefault(); e.returnValue = ''; return ''; } });

  // UI inputs
  ['bug', 'showTitle', 'showLastWkt'].forEach(function (k) { $('ui_' + k).onchange = function () { UI[k] = this.checked; saveAll(); broadcast(); }; });
  ['title', 'subtitle', 'sponsor'].forEach(function (k) { var el = $('ui_' + k); el.value = UI[k] || ''; el.oninput = function () { UI[k] = el.value; saveAll(); broadcast(); }; });
  $('pts_title').oninput = function () { PTS.title = this.value; saveAll(); broadcast(); };

  $('testBtns').innerHTML = [['four', 'FOUR'], ['six', 'SIX'], ['wicket', 'WICKET'], ['fifty', 'FIFTY'], ['hundred', '100'], ['freehit', 'FREE HIT'], ['maiden', 'MAIDEN']].map(function (x) { return '<button class="btn sm" data-t="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '<button class="btn sm red" data-t="replay">REPLAY ribbon 4s</button>';
  Array.prototype.forEach.call($('testBtns').querySelectorAll('button'), function (b) {
    b.onclick = function () {
      if (!S) { toast('Pehle match ya demo load karo', 'err'); return; }
      var I = inn(), s = (I && I.batters[I.s >= 0 ? I.s : 0]) || { name: 'Batter', runs: 0, balls: 0, f4: 0, f6: 0 }, bw = (I && I.bowlers[I.bw >= 0 ? I.bw : 0]) || { name: 'Bowler' };
      var t = b.dataset.t;
      if (t === 'replay') { setReplayFlag(true); setTimeout(function () { setReplayFlag(false); }, 4000); return; }
      var data = { name: s.name, runs: s.runs, balls: s.balls, f4: s.f4, f6: s.f6, bowler: bw.name, how: 'c Fielder b ' + bw.name, fow: (I ? I.runs : 0) + '-' + (I ? I.wkts + 1 : 1), ov: I ? E.oversStr(I.balls) : '0.0' };
      if (t === 'fifty') { data.runs = Math.max(50, data.runs); } if (t === 'hundred') data.runs = Math.max(100, data.runs);
      pushEvent(t, data); saveAll(); broadcast();
    };
  });

  $('cardInn').onchange = function () { if (UI.card) { UI.cardInn = this.value === '' ? null : +this.value; saveAll(); broadcast(); } };
  $('btnRefreshScenes').onclick = refreshScenes;
  $('btnBackLive').onclick = backToLive;
  $('btnReplayNow').onclick = function () { runReplay(false); };
  $('btnStartRb').onclick = function () { if (!OBSS.connected) return toast('OBS connect karo', 'err'); obs.req('StartReplayBuffer').then(function () { toast('Replay Buffer start', 'ok'); OBSS.replayActive = true; renderHeader(); renderCams(); }).catch(function (e) { toast(/active/i.test(e.message) ? 'Pehle se chal raha hai' : 'OBS Settings → Output → Replay Buffer ON karo (' + e.message + ')', 'err'); }); };
  $('btnAutoSetup').onclick = autoSetup;
  $('btnConnect').onclick = function () { connectOBS(false); };
  $('btnDisconnect').onclick = function () { manualDisconnect = true; clearTimeout(reconnTimer); obs.disconnect(); OBSS.connected = false; renderHeader(); renderObsTab(); renderScenes(); };
  $('btnLive').onclick = function () {
    if (!OBSS.connected) return toast('OBS connect karo', 'err');
    if (OBSS.streaming) { if (confirm('Live stream BAND karna hai?')) obs.req('StopStream').catch(function (e) { toast(e.message, 'err'); }); }
    else obs.req('StartStream').then(function () { toast('Stream shuru ho raha hai…', 'ok'); }).catch(function (e) { toast('Stream start nahi hua: ' + e.message + ' (OBS Settings → Stream me key daali?)', 'err'); });
  };
  $('btnRec').onclick = function () { if (!OBSS.connected) return toast('OBS connect karo', 'err'); obs.req('ToggleRecord').catch(function (e) { toast(e.message, 'err'); }); };
  $('btnNewMatch').onclick = newMatch;
  $('btnSaveTeams').onclick = saveTeams;
  $('btnDemo').onclick = loadDemo;
  $('btnExport').onclick = exportMatch;
  $('fileImport').onchange = function () { if (this.files[0]) importMatch(this.files[0]); this.value = ''; };
  $('btnRevise').onclick = function () {
    if (!S || !inn().started) return toast('Innings chal nahi rahi', 'err');
    var o = $('rv_overs').value, t = $('rv_target').value;
    act(function (st) { E.reviseInnings(st, o, t); var I = E.curInn(st); var ev = []; if (I.target && I.runs >= I.target) ev = E.endInnings(st, 'target'); else if (I.balls >= I.oversLimit * 6) ev = E.endInnings(st, 'overs'); return ev; });
    toast('Update ho gaya', 'ok');
  };
  $('btnShowPts').onclick = function () { setCard('points'); saveAll(); broadcast(); renderGfx(); toast('Points table stream pe'); };
  $('btnAddCur').onclick = function () { addCurrentToPoints(false); };
  $('btnAddMatch').onclick = addManualMatch;
  $('btnCopyScore').onclick = function () {
    var txt = scorecardText(); if (!txt) return toast('Koi match nahi', 'err');
    (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function () { toast('Copy ho gaya — WhatsApp me paste karo', 'ok'); })
      .catch(function () { openModal('<h2>Scorecard</h2><textarea style="width:100%;height:300px" class="players">' + esc(txt) + '</textarea><div class="mfoot"><span></span><button class="btn" id="m_cancel">Band</button></div>'); $('m_cancel').onclick = closeModal; });
  };
  $('btnReset').onclick = function () {
    if (!confirm('Saara data (match, points table, settings) delete karna hai?')) return;
    ['cls_state', 'cls_undo', 'cls_ui', 'cls_points', 'cls_live'].forEach(function (k) { localStorage.removeItem(k); });
    location.reload();
  };

  // ================= Android Live tab bindings =================
  if (ANDROID) {
    $('cfg_relayOn').checked = !!CFG.relayOn;
    $('cfg_relayOn').onchange = function () { CFG.relayOn = this.checked; saveAll(); lastRelayKey = ''; if (AB) AB.setRelayTopic(CFG.relayOn ? CFG.relayTopic : ''); broadcast(); renderLive(); };
    $('cfg_pagesBase').value = CFG.pagesBase || '';
    $('cfg_ovFit').value = CFG.ovFit || 'contain';
    $('cfg_ovZoom').value = String(CFG.ovZoom || '1');
    $('cfg_ovDebug').checked = !!CFG.ovDebug;
    $('cfg_ovFit').onchange = function () { CFG.ovFit = this.value; saveAll(); renderLive(); };
    $('cfg_ovZoom').onchange = function () { CFG.ovZoom = this.value; saveAll(); renderLive(); };
    $('cfg_ovDebug').onchange = function () { CFG.ovDebug = this.checked; saveAll(); renderLive(); };
    $('cfg_pagesBase').oninput = function () { CFG.pagesBase = this.value.trim(); saveAll(); renderLive(); };
    $('btnNewTopic').onclick = function () {
      if (!confirm('Naya secret code banane se purana online link band ho jayega. Aage badhein?')) return;
      CFG.relayTopic = 'cls' + Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 8);
      saveAll(); lastRelayKey = ''; if (AB) AB.setRelayTopic(CFG.relayOn ? CFG.relayTopic : ''); broadcast(); renderLive();
    };
    $('btnRestartSrv').onclick = function () { if (AB) { AB.restartServer(); toast('Server restart', 'ok'); setTimeout(renderLive, 800); } };
    $('btnLivePreview').onclick = function () { showTab('gfx'); };
    $('btnShareScore').onclick = function () { var t = scorecardText(); if (!t) return toast('Koi match nahi', 'err'); if (AB) AB.shareText('Scorecard', t); };
    $('btnReset2').onclick = function () { $('btnReset').onclick(); };
  }

  // ================= keyboard =================
  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase();
    var typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (modalOpen) {
      if (e.key === 'Escape') { closeModal(); e.preventDefault(); }
      else if (e.key === 'Enter' && modalConfirm && tag !== 'textarea') { e.preventDefault(); modalConfirm(); }
      else if (!typing && /^[0-7]$/.test(e.key)) { var b = $('mbox').querySelector('#d_runs button[data-v="' + e.key + '"]'); if (b && !b.disabled) { b.click(); e.preventDefault(); } }
      return;
    }
    if (/^F[1-8]$/.test(e.key) && OBSS.connected) { var sc = OBSS.scenes[+e.key.slice(1) - 1]; if (sc) { switchScene(sc); e.preventDefault(); } return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey || currentTab !== 'score') {
      if (e.ctrlKey && (e.key === 'z' || e.key === 'Z') && !typing && currentTab === 'score') { undo(); e.preventDefault(); }
      return;
    }
    var k = e.key;
    if (/^[0-6]$/.test(k)) { quick(+k); e.preventDefault(); return; }
    switch (k.toLowerCase()) {
      case 'w': padAction('out'); break;
      case 'd': padAction(e.shiftKey ? 'wdplus' : 'wd'); break;
      case 'n': padAction('nb'); break;
      case 'b': padAction('b'); break;
      case 'l': padAction('lb'); break;
      case 'm': padAction('more'); break;
      case 's': padAction('swap'); break;
      case 'z': case 'backspace': padAction('undo'); break;
      case 'r': padAction('replay'); break;
      default: return;
    }
    e.preventDefault();
  });

  // ================= boot =================
  fillSetup();
  renderAll();
  renderObsTab();
  broadcast();
  if (CFG.autoConnect && !ANDROID) connectOBS(true);
  setTimeout(function () { if (S && currentTab === 'score') promptNext(); }, 400);
  window.__cls = { get S() { return S; }, get UI() { return UI; }, get CFG() { return CFG; }, get OBSS() { return OBSS; }, quick: quick, padAction: padAction, loadDemo: loadDemo, runReplay: runReplay, showTab: showTab, act: act, E: E };
})();
