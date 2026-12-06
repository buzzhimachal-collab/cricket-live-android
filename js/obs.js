/*!
 * Cricket Live Studio — OBS WebSocket v5 client (OBS Studio 28+ has it built in)
 * No external libraries. Includes a pure-JS SHA-256 so auth works even in OBS browser sources.
 */
(function (root) {
  'use strict';

  // ---------- SHA-256 (pure JS) ----------
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [], s = unescape(encodeURIComponent(str));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return new Uint8Array(out);
  }
  function sha256(bytes) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length, bitLen = l * 8;
    var padLen = ((l + 9 + 63) >> 6) << 6;
    var m = new Uint8Array(padLen);
    m.set(bytes); m[l] = 0x80;
    var dv = new DataView(m.buffer);
    dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000));
    dv.setUint32(padLen - 4, bitLen >>> 0);
    var W = new Uint32Array(64);
    for (var off = 0; off < padLen; off += 64) {
      for (var i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var a = W[i - 15], b = W[i - 2];
        var s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        var s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      var A = H[0], B = H[1], C = H[2], D = H[3], E = H[4], F = H[5], G = H[6], Hh = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((E >>> 6) | (E << 26)) ^ ((E >>> 11) | (E << 21)) ^ ((E >>> 25) | (E << 7));
        var ch = (E & F) ^ (~E & G);
        var t1 = (Hh + S1 + ch + K[i] + W[i]) >>> 0;
        var S0 = ((A >>> 2) | (A << 30)) ^ ((A >>> 13) | (A << 19)) ^ ((A >>> 22) | (A << 10));
        var mj = (A & B) ^ (A & C) ^ (B & C);
        var t2 = (S0 + mj) >>> 0;
        Hh = G; G = F; F = E; E = (D + t1) >>> 0; D = C; C = B; B = A; A = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + A) >>> 0; H[1] = (H[1] + B) >>> 0; H[2] = (H[2] + C) >>> 0; H[3] = (H[3] + D) >>> 0;
      H[4] = (H[4] + E) >>> 0; H[5] = (H[5] + F) >>> 0; H[6] = (H[6] + G) >>> 0; H[7] = (H[7] + Hh) >>> 0;
    }
    var out = new Uint8Array(32), odv = new DataView(out.buffer);
    for (i = 0; i < 8; i++) odv.setUint32(i * 4, H[i]);
    return out;
  }
  function b64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return typeof btoa !== 'undefined' ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
  }
  // obs-websocket v5: secret = b64(sha256(password + salt)); auth = b64(sha256(secret + challenge))
  function obsAuth(password, salt, challenge) {
    var secret = b64(sha256(utf8(password + salt)));
    return b64(sha256(utf8(secret + challenge)));
  }

  // Event subscription bits
  var SUB = { General: 1, Config: 2, Scenes: 4, Inputs: 8, Transitions: 16, Filters: 32, Outputs: 64, SceneItems: 128, MediaInputs: 256, Vendors: 512, Ui: 1024 };

  function OBSClient() {
    this.ws = null; this.connected = false; this.pending = {}; this.handlers = {}; this.seq = 0;
    this.info = null;
  }
  OBSClient.prototype.on = function (ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); return this; };
  OBSClient.prototype.off = function (ev, fn) { var h = this.handlers[ev]; if (h) this.handlers[ev] = h.filter(function (x) { return x !== fn; }); };
  OBSClient.prototype.emit = function (ev, data) { (this.handlers[ev] || []).slice().forEach(function (fn) { try { fn(data); } catch (e) { console.error(e); } }); };

  OBSClient.prototype.connect = function (opts) {
    var self = this;
    opts = opts || {};
    var host = opts.host || 'localhost', port = opts.port || 4455, password = opts.password || '';
    var subs = opts.subs === undefined ? (SUB.General | SUB.Scenes | SUB.Outputs | SUB.MediaInputs) : opts.subs;
    this.disconnect(true);
    return new Promise(function (resolve, reject) {
      var done = false, ws;
      try { ws = new WebSocket('ws://' + host + ':' + port, 'obswebsocket.json'); }
      catch (e) { reject(e); return; }
      self.ws = ws;
      var timer = setTimeout(function () { if (!done) { done = true; reject(new Error('OBS se connect nahi hua (timeout). OBS khula hai? WebSocket ON hai?')); try { ws.close(); } catch (e) { } } }, 7000);
      ws.onmessage = function (ev) {
        var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
        var d = msg.d || {};
        if (msg.op === 0) { // Hello
          var ident = { rpcVersion: 1, eventSubscriptions: subs };
          if (d.authentication) {
            if (!password) { done = true; clearTimeout(timer); reject(new Error('OBS password maang raha hai — password daalo')); ws.close(); return; }
            ident.authentication = obsAuth(password, d.authentication.salt, d.authentication.challenge);
          }
          self.info = { obsWebSocketVersion: d.obsWebSocketVersion };
          ws.send(JSON.stringify({ op: 1, d: ident }));
        } else if (msg.op === 2) { // Identified
          self.connected = true;
          if (!done) { done = true; clearTimeout(timer); resolve(self.info); }
          self.emit('connected', self.info);
        } else if (msg.op === 5) { // Event
          self.emit('event', d);
          self.emit(d.eventType, d.eventData || {});
        } else if (msg.op === 7) { // RequestResponse
          var p = self.pending[d.requestId];
          if (p) {
            delete self.pending[d.requestId]; clearTimeout(p.t);
            if (d.requestStatus && d.requestStatus.result) p.resolve(d.responseData || {});
            else { var err = new Error(d.requestType + ': ' + ((d.requestStatus && (d.requestStatus.comment || d.requestStatus.code)) || 'failed')); err.code = d.requestStatus && d.requestStatus.code; p.reject(err); }
          }
        }
      };
      ws.onerror = function () { };
      ws.onclose = function (e) {
        var wasConnected = self.connected;
        self.connected = false;
        Object.keys(self.pending).forEach(function (k) { clearTimeout(self.pending[k].t); self.pending[k].reject(new Error('OBS disconnect ho gaya')); });
        self.pending = {};
        if (!done) {
          done = true; clearTimeout(timer);
          var reason = e.code === 4009 ? 'Galat OBS password' : e.code === 1006 ? 'OBS nahi mila — OBS khula hai? Tools → WebSocket Server Settings me "Enable" on hai?' : ('Connection band (' + e.code + ')');
          reject(new Error(reason));
        }
        if (self.ws === ws) self.ws = null;
        if (wasConnected) self.emit('disconnected', { code: e.code });
      };
    });
  };

  OBSClient.prototype.disconnect = function (silent) {
    if (this.ws) { try { this.ws.onclose = null; this.ws.close(); } catch (e) { } }
    var was = this.connected;
    this.ws = null; this.connected = false;
    if (was && !silent) this.emit('disconnected', { code: 1000 });
  };

  OBSClient.prototype.req = function (type, data, timeoutMs) {
    var self = this;
    return new Promise(function (resolve, reject) {
      if (!self.connected || !self.ws) { reject(new Error('OBS connected nahi hai')); return; }
      var id = 'r' + (++self.seq) + '_' + Date.now();
      var t = setTimeout(function () { if (self.pending[id]) { delete self.pending[id]; reject(new Error(type + ': timeout')); } }, timeoutMs || 8000);
      self.pending[id] = { resolve: resolve, reject: reject, t: t };
      self.ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: id, requestData: data || {} } }));
    });
  };

  // Wait for one event (optionally matching a filter). Register BEFORE triggering the action.
  OBSClient.prototype.waitFor = function (eventType, timeoutMs, filter) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { self.off(eventType, fn); reject(new Error(eventType + ' timeout')); }, timeoutMs || 5000);
      function fn(data) { if (filter && !filter(data)) return; clearTimeout(t); self.off(eventType, fn); resolve(data); }
      self.on(eventType, fn);
    });
  };

  var api = { OBSClient: OBSClient, sha256: sha256, b64: b64, utf8: utf8, obsAuth: obsAuth, SUB: SUB };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.OBSLink = api;
})(typeof window !== 'undefined' ? window : globalThis);
