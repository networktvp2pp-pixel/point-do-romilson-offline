/**
 * Point do Romilson — Comanda offline
 * Modo online OPCIONAL: compartilha as comandas entre aparelhos que ligaram
 * o modo online e usam o mesmo código do grupo.
 *
 * Transporte: broker MQTT público (HiveMQ), via WebSocket seguro. Sem conta.
 * Tudo o que sai do aparelho é criptografado (AES-GCM) com chave derivada do
 * código do grupo; o nome do tópico também é derivado do código.
 * Desligado por padrão. Desligado = nenhuma conexão, nenhum envio.
 */
(function () {
  const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
  const LS_ON = 'pdr_sync_on';
  const LS_CODE = 'pdr_sync_code';
  const HEARTBEAT_MS = 3000;
  const PEER_TIMEOUT_MS = 11000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const st = {
    on: false,
    code: '',
    ws: null,
    connected: false,
    brokerIdx: 0,
    key: null,
    topicBase: '',
    device: '',
    peers: new Map(), // deviceId -> { lastLive, online, pending: [] }
    hbTimer: null,
    checkTimer: null,
    reconnectTimer: null,
    publishTimer: null,
    lastPublished: '',
    status: 'off',
    statusText: 'Desligado',
    lastSyncAt: 0,
    rxBuf: new Uint8Array(0),
    packetId: 1,
    applying: false,
    connectStartedAt: 0,
  };

  const listeners = [];
  function emit() { for (const fn of listeners) { try { fn(getStatus()); } catch (_) {} } }

  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }

  function normalizeCode(c) {
    return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  function prettyCode(c) {
    const n = normalizeCode(c);
    return n.length > 4 ? n.slice(0, 4) + '-' + n.slice(4) : n;
  }
  function generateCode() {
    const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const a = new Uint8Array(8);
    crypto.getRandomValues(a);
    let s = '';
    for (let i = 0; i < 8; i++) s += alpha[a[i] % alpha.length];
    return prettyCode(s);
  }

  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function deriveKey(code) {
    const base = await crypto.subtle.importKey('raw', enc.encode(normalizeCode(code)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: enc.encode('pdr-offline-sync-salt-v1'), iterations: 150000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }
  function b64(bytes) {
    let s = '';
    const b = new Uint8Array(bytes);
    for (let i = 0; i < b.length; i += 0x2000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x2000));
    return btoa(s);
  }
  function unb64(s) {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function seal(obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, st.key, enc.encode(JSON.stringify(obj)));
    const all = new Uint8Array(iv.length + ct.byteLength);
    all.set(iv, 0); all.set(new Uint8Array(ct), iv.length);
    return b64(all);
  }
  async function open(text) {
    try {
      const all = unb64(String(text).trim());
      const iv = all.subarray(0, 12);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, st.key, all.subarray(12));
      return JSON.parse(dec.decode(pt));
    } catch (_) { return null; }
  }

  /* ---------------- MQTT 3.1.1 mínimo sobre WebSocket ---------------- */
  function mqttStr(s) {
    const b = enc.encode(s);
    const out = new Uint8Array(2 + b.length);
    out[0] = b.length >> 8; out[1] = b.length & 255; out.set(b, 2);
    return out;
  }
  function rlBytes(n) {
    const o = [];
    do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0);
    return o;
  }
  function packet(header, parts) {
    let len = 0; parts.forEach((p) => { len += p.length; });
    const rl = rlBytes(len);
    const out = new Uint8Array(1 + rl.length + len);
    out[0] = header; out.set(rl, 1);
    let off = 1 + rl.length;
    parts.forEach((p) => { out.set(p, off); off += p.length; });
    return out;
  }
  function concat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; }
  function pktConnect(clientId) {
    const vh = concat(mqttStr('MQTT'), new Uint8Array([4, 2, 0, 30]));
    return packet(0x10, [vh, mqttStr(clientId)]);
  }
  function pktSubscribe(topic) {
    const pid = st.packetId++ & 0xffff || 1;
    return packet(0x82, [new Uint8Array([pid >> 8, pid & 255]), mqttStr(topic), new Uint8Array([0])]);
  }
  function pktPublish(topic, payload, retain) {
    return packet(retain ? 0x31 : 0x30, [mqttStr(topic), typeof payload === 'string' ? enc.encode(payload) : payload]);
  }
  const PING = new Uint8Array([0xc0, 0x00]);

  function parsePackets(buf) {
    const out = [];
    let off = 0;
    while (off < buf.length) {
      const start = off;
      const h = buf[off];
      let mult = 1, len = 0, i = off + 1, b, ok = false;
      do {
        if (i >= buf.length) break;
        b = buf[i++];
        len += (b & 127) * mult;
        mult *= 128;
        if ((b & 128) === 0) { ok = true; break; }
      } while (mult < 128 * 128 * 128 * 128);
      if (!ok) break;
      if (i + len > buf.length) break;
      out.push({ header: h, body: buf.subarray(i, i + len) });
      off = i + len;
      if (off === start) break;
    }
    return { packets: out, rest: buf.subarray(off) };
  }

  function wsSend(p) {
    if (st.ws && st.ws.readyState === 1) { try { st.ws.send(p); return true; } catch (_) {} }
    return false;
  }

  /* ---------------- conexão ---------------- */
  function setStatus(s, text) { st.status = s; st.statusText = text; emit(); }

  function activePeers() {
    const now = Date.now();
    const out = [];
    for (const [id, p] of st.peers) if (p.online && now - p.lastLive < PEER_TIMEOUT_MS) out.push(id);
    return out;
  }

  function refreshStatus() {
    if (!st.on) return setStatus('off', 'Desligado — só neste aparelho');
    if (!st.code) return setStatus('nocode', 'Ligado, mas falta o código do grupo');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return setStatus('nonet', 'Sem internet — continua funcionando só neste aparelho');
    if (!st.connected) return setStatus('connecting', 'Conectando…');
    const n = activePeers().length;
    if (!n) return setStatus('waiting', 'Ligado — esperando outro aparelho ligar o modo online com o mesmo código');
    return setStatus('sharing', 'Compartilhando com ' + n + (n === 1 ? ' outro aparelho' : ' outros aparelhos'));
  }

  async function connect() {
    if (!st.on || !st.code) return;
    if (st.ws && (st.ws.readyState === 0 || st.ws.readyState === 1)) return;
    if (!st.key) {
      st.key = await deriveKey(st.code);
      st.topicBase = 'pdrcomanda/v1/' + (await sha256Hex('pdr-topic-v1:' + normalizeCode(st.code))).slice(0, 32);
    }
    if (!st.on) return;
    const url = BROKERS[st.brokerIdx % BROKERS.length];
    let ws;
    try { ws = new WebSocket(url, 'mqtt'); } catch (_) { scheduleReconnect(); return; }
    ws.binaryType = 'arraybuffer';
    st.ws = ws;
    st.rxBuf = new Uint8Array(0);
    st.connectStartedAt = Date.now();
    refreshStatus();
    ws.onopen = () => {
      if (st.ws !== ws) return;
      wsSend(pktConnect('pdrc' + st.device + Math.random().toString(16).slice(2, 8)));
    };
    ws.onmessage = (e) => {
      if (st.ws !== ws) return;
      const data = new Uint8Array(e.data);
      st.rxBuf = concat(st.rxBuf, data);
      const { packets, rest } = parsePackets(st.rxBuf);
      st.rxBuf = rest;
      for (const p of packets) onPacket(p, ws);
    };
    ws.onclose = () => {
      if (st.ws !== ws) return;
      st.ws = null;
      st.connected = false;
      if (!st.connected && Date.now() - st.connectStartedAt < 1500) st.brokerIdx++;
      refreshStatus();
      scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }

  function scheduleReconnect() {
    if (!st.on || st.reconnectTimer) return;
    st.reconnectTimer = setTimeout(() => { st.reconnectTimer = null; connect(); }, 3000);
  }

  function onPacket(p, ws) {
    const type = p.header >> 4;
    if (type === 2) { // CONNACK
      if (p.body[1] !== 0) { try { ws.close(); } catch (_) {} return; }
      st.connected = true;
      wsSend(pktSubscribe(st.topicBase + '/s/+'));
      wsSend(pktSubscribe(st.topicBase + '/p/+'));
      refreshStatus();
      publishPresence(true);
      schedulePublish(50, true);
      return;
    }
    if (type === 3) { // PUBLISH
      const tl = (p.body[0] << 8) | p.body[1];
      const topic = dec.decode(p.body.subarray(2, 2 + tl));
      let off = 2 + tl;
      const qos = (p.header >> 1) & 3;
      if (qos > 0) off += 2;
      const retained = (p.header & 1) === 1;
      const payload = dec.decode(p.body.subarray(off));
      onMessage(topic, payload, retained).catch(() => {});
    }
  }

  function peer(id) {
    let p = st.peers.get(id);
    if (!p) { p = { lastLive: 0, online: false, pending: [] }; st.peers.set(id, p); }
    return p;
  }
  function isActive(p) { return p.online && Date.now() - p.lastLive < PEER_TIMEOUT_MS; }

  async function onMessage(topic, payload, retained) {
    if (!st.on) return;
    const parts = topic.split('/');
    const kind = parts[3];
    const from = parts[4];
    if (!from || from === st.device) return;
    if (kind === 'p') {
      if (retained) return; // presença só vale ao vivo
      const msg = await open(payload);
      if (!msg || msg.d !== from) return;
      const p = peer(from);
      if (msg.on) {
        const was = isActive(p);
        p.online = true;
        p.lastLive = Date.now();
        if (!was) {
          // acabou de aparecer: pede o estado atual e manda o nosso
          const pend = p.pending; p.pending = [];
          for (const s of pend) await applyRemote(s);
          schedulePublish(30, true);
        }
      } else {
        p.online = false;
        p.pending = [];
      }
      refreshStatus();
      return;
    }
    if (kind === 's') {
      if (!payload) return; // estado apagado
      const msg = await open(payload);
      if (!msg || msg.d !== from || !msg.state) return;
      const p = peer(from);
      if (isActive(p)) {
        await applyRemote(msg.state);
      } else {
        // guarda só o mais recente até o aparelho mostrar que está online agora
        p.pending = [msg.state];
      }
    }
  }

  async function applyRemote(state) {
    if (!st.on) return;
    try {
      st.applying = true;
      const changed = await window.OfflineApi.sync.mergeState(state);
      st.lastSyncAt = Date.now();
      if (changed) {
        window.dispatchEvent(new CustomEvent('pdr-sync-applied'));
        schedulePublish(200, false); // repassa o que juntou (3+ aparelhos)
      }
    } catch (_) {} finally { st.applying = false; }
  }

  async function publishPresence(on) {
    if (!st.connected) return;
    const payload = await seal({ d: st.device, on: !!on, t: Date.now() });
    wsSend(pktPublish(st.topicBase + '/p/' + st.device, payload, false));
  }

  async function publishState(force) {
    if (!st.on || !st.connected) return;
    const state = await window.OfflineApi.sync.exportState();
    const json = JSON.stringify(state);
    if (!force && json === st.lastPublished) return;
    const payload = await seal({ d: st.device, t: Date.now(), state });
    if (wsSend(pktPublish(st.topicBase + '/s/' + st.device, payload, true))) st.lastPublished = json;
  }
  function schedulePublish(ms, force) {
    if (!st.on) return;
    if (st.publishTimer && !force) return;
    clearTimeout(st.publishTimer);
    st.publishTimer = setTimeout(() => { st.publishTimer = null; publishState(force).catch(() => {}); }, ms || 250);
  }

  function startTimers() {
    stopTimers();
    st.hbTimer = setInterval(() => {
      if (!st.on) return;
      if (st.connected) publishPresence(true);
      else connect();
      // republica de vez em quando para quem acabou de chegar
      schedulePublish(10, false);
    }, HEARTBEAT_MS);
    st.checkTimer = setInterval(() => {
      const before = activePeers().length;
      for (const [, p] of st.peers) if (p.online && Date.now() - p.lastLive >= PEER_TIMEOUT_MS) { p.online = false; p.pending = []; }
      if (activePeers().length !== before) refreshStatus();
      else if (st.on) refreshStatus();
    }, 2000);
  }
  function stopTimers() {
    clearInterval(st.hbTimer); clearInterval(st.checkTimer);
    clearTimeout(st.publishTimer); clearTimeout(st.reconnectTimer);
    st.hbTimer = st.checkTimer = st.publishTimer = st.reconnectTimer = null;
  }

  async function enable() {
    st.on = true;
    lsSet(LS_ON, '1');
    st.key = null;
    if (st.code) { connect(); startTimers(); }
    refreshStatus();
  }

  async function disable() {
    const ws = st.ws;
    if (ws && st.connected) {
      try {
        await publishPresence(false);
        // apaga o estado guardado no broker
        wsSend(pktPublish(st.topicBase + '/s/' + st.device, new Uint8Array(0), true));
      } catch (_) {}
    }
    st.on = false;
    lsSet(LS_ON, '0');
    stopTimers();
    st.peers.clear();
    st.connected = false;
    st.lastPublished = '';
    setTimeout(() => { try { if (ws) ws.close(); } catch (_) {} }, 300);
    if (st.ws === ws) st.ws = null;
    refreshStatus();
  }

  async function setCode(code) {
    const n = normalizeCode(code);
    if (n.length < 6) throw new Error('O código precisa ter pelo menos 6 letras ou números');
    const pretty = prettyCode(n);
    if (pretty === st.code) return pretty;
    if (st.on) await disable();
    st.code = pretty;
    lsSet(LS_CODE, pretty);
    st.key = null;
    st.peers.clear();
    refreshStatus();
    return pretty;
  }

  function getStatus() {
    return {
      on: st.on,
      code: st.code,
      status: st.status,
      text: st.statusText,
      peers: activePeers().length,
      connected: st.connected,
      lastSyncAt: st.lastSyncAt,
      device: st.device,
    };
  }

  /* ---------------- interface ---------------- */
  function $(s) { return document.querySelector(s); }
  function renderUi() {
    const s = getStatus();
    const tg = $('#sync-toggle');
    if (tg) tg.checked = s.on;
    const codeEl = $('#sync-code');
    if (codeEl && document.activeElement !== codeEl && !codeEl.dataset.dirty) codeEl.value = s.code || '';
    const box = $('#sync-code-box');
    if (box) box.classList.toggle('hidden', !s.on && !s.code);
    const stat = $('#sync-status');
    if (stat) {
      stat.textContent = s.text;
      stat.dataset.status = s.status;
    }
    const pill = $('#sync-pill');
    if (pill) {
      pill.classList.toggle('hidden', !s.on);
      pill.textContent = s.status === 'sharing' ? '🟢 Online · ' + s.peers : (s.status === 'waiting' ? '🟡 Online · esperando' : '🟠 Online · ' + (s.status === 'nonet' ? 'sem internet' : 'conectando'));
    }
  }

  function bindUi() {
    const tg = $('#sync-toggle');
    if (!tg) return;
    tg.addEventListener('change', async () => {
      if (tg.checked) {
        if (!st.code) {
          const c = generateCode();
          await setCode(c);
          const codeEl = $('#sync-code'); if (codeEl) codeEl.value = c;
        }
        await enable();
      } else {
        await disable();
      }
      renderUi();
    });
    const codeEl = $('#sync-code');
    if (codeEl) codeEl.addEventListener('input', () => { codeEl.dataset.dirty = '1'; });
    const save = $('#sync-code-save');
    if (save) save.addEventListener('click', async () => {
      const msg = $('#sync-msg');
      try {
        const wasOn = st.on;
        const c = await setCode(codeEl.value);
        delete codeEl.dataset.dirty;
        codeEl.value = c;
        if (wasOn) await enable();
        if (msg) msg.textContent = 'Código salvo: ' + c;
      } catch (e) { if (msg) msg.textContent = e.message; }
      renderUi();
    });
    const gen = $('#sync-code-new');
    if (gen) gen.addEventListener('click', async () => {
      const msg = $('#sync-msg');
      const wasOn = st.on;
      const c = generateCode();
      await setCode(c);
      delete codeEl.dataset.dirty;
      codeEl.value = c;
      if (wasOn) await enable();
      if (msg) msg.textContent = 'Novo código: ' + c + '. Digite o mesmo código nos outros aparelhos.';
      renderUi();
    });
    const copy = $('#sync-code-copy');
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(st.code); $('#sync-msg').textContent = 'Código copiado'; }
      catch (_) { codeEl.select(); }
    });
    listeners.push(renderUi);
    renderUi();
  }

  async function init() {
    st.device = window.OfflineApi.sync.deviceId();
    st.code = lsGet(LS_CODE) || '';
    window.OfflineApi.sync.onLocalChange(() => { if (st.on && !st.applying) schedulePublish(250, false); });
    bindUi();
    window.addEventListener('online', () => { if (st.on) { connect(); refreshStatus(); } });
    window.addEventListener('offline', () => refreshStatus());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && st.on) { if (!st.connected) connect(); else { publishPresence(true); schedulePublish(50, true); } }
    });
    if (lsGet(LS_ON) === '1') await enable();
    refreshStatus();
  }

  window.ComandaSync = { getStatus, enable, disable, setCode, generateCode, _st: st };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
