/**
 * Point do Romilson — Comanda offline
 * "Servidor" local: guarda tudo no navegador (IndexedDB) e responde às mesmas
 * chamadas que o painel do vendedor fazia para o servidor online.
 * Sem parte do cliente. Pagamento parcial registrado pelo vendedor (sem cobrança online).
 */
(function () {
  const DB_NAME = 'pdr_offline';
  const STORE = 'kv';
  const KEY = 'db';
  const DEFAULT_PIN = '1234';
  const DEFAULT_REVENUE_PIN = '1234';

  let mem = null;
  let idb = null;
  let revenueUnlockedUntil = 0;

  function openIdb() {
    return new Promise((resolve) => {
      if (!('indexedDB' in window)) return resolve(null);
      let req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (_) { return resolve(null); }
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }
  function idbGet() {
    return new Promise((resolve) => {
      if (!idb) return resolve(null);
      try {
        const tx = idb.transaction(STORE, 'readonly');
        const r = tx.objectStore(STORE).get(KEY);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  function idbPut(value) {
    return new Promise((resolve) => {
      if (!idb) {
        try { localStorage.setItem('pdr_offline_db', JSON.stringify(value)); } catch (_) {}
        return resolve();
      }
      try {
        const tx = idb.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch (_) { resolve(); }
    });
  }

  async function sha256(text) {
    const s = 'pdr-offline:' + String(text);
    if (window.crypto && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // Fallback simples (navegadores sem crypto.subtle)
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'fb' + h.toString(16);
  }

  function nowUtc() {
    return new Date().toISOString().slice(0, 19).replace('T', ' ');
  }
  function roundMoney(v) { return Math.round(Number(v || 0) * 100) / 100; }
  function spDate(utcStr, offsetDays = 0) {
    const base = utcStr ? new Date(utcStr.replace(' ', 'T') + 'Z') : new Date();
    const sp = new Date(base.getTime() - 3 * 3600 * 1000 + offsetDays * 86400000);
    return sp.toISOString().slice(0, 10);
  }
  function spClock() {
    const sp = new Date(Date.now() - 3 * 3600 * 1000);
    return { date: sp.toISOString().slice(0, 10), hour: sp.getUTCHours(), minute: sp.getUTCMinutes() };
  }
  function err(status, message) { const e = new Error(message); e.status = status; return e; }
  function nextId(list) { return list.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1; }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function freshDb() {
    const seed = window.OFFLINE_SEED || { categories: [], products: [] };
    return {
      version: 1,
      settings: { store_name: 'Point do Romilson', history_purge_last_date: '' },
      pinHash: null,
      revenuePinHash: null,
      categories: clone(seed.categories || []),
      products: clone(seed.products || []),
      clients: [],
      tabs: [],
      tab_items: [],
      revenue_sales: [],
      tab_payments: [],
      seq: { client: 0, tab: 0, item: 0, sale: 0, payment: 0 },
    };
  }

  async function load() {
    if (mem) return mem;
    idb = await openIdb();
    let saved = await idbGet();
    if (!saved) {
      try { saved = JSON.parse(localStorage.getItem('pdr_offline_db') || 'null'); } catch (_) { saved = null; }
    }
    if (saved && saved.version === 1) {
      mem = saved;
    } else {
      mem = freshDb();
      mem.pinHash = await sha256(DEFAULT_PIN);
      mem.revenuePinHash = await sha256(DEFAULT_REVENUE_PIN);
      await idbPut(mem);
    }
    if (!mem.pinHash) mem.pinHash = await sha256(DEFAULT_PIN);
    if (!mem.revenuePinHash) mem.revenuePinHash = await sha256(DEFAULT_REVENUE_PIN);
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (_) {}
    ensureSyncMeta();
    runNightlyPurgeIfDue();
    return mem;
  }
  async function save() { await idbPut(mem); }


  /* ---------- modo online opcional: metadados de sincronização ---------- */
  // Cada comanda/cliente tem um uid global. A quantidade de cada item é a soma
  // das contribuições de cada aparelho (contador CRDT), assim dois aparelhos
  // lançando ao mesmo tempo não perdem lançamentos um do outro.
  const syncListeners = [];
  function newUid() {
    const a = new Uint8Array(10);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  function revNext(v) { return (Number(v) || 0) + 1; }
  function syncDeviceId() {
    let id = null;
    try { id = localStorage.getItem('pdr_sync_device'); } catch (_) {}
    if (!id) {
      id = 'ap' + newUid().slice(0, 10);
      try { localStorage.setItem('pdr_sync_device', id); } catch (_) {}
    }
    return id;
  }
  // item.c[aparelho] = [contribuição, versão]. A versão sobe a cada mudança feita
  // pelo próprio aparelho, então uma cópia antiga que chegue atrasada não desfaz nada.
  function ensureContrib(item) {
    if (!item.c || typeof item.c !== 'object') {
      item.c = {};
      if (Number(item.qty)) item.c[syncDeviceId()] = [Number(item.qty) || 0, 1];
      return item.c;
    }
    for (const k of Object.keys(item.c)) {
      if (!Array.isArray(item.c[k])) item.c[k] = [Number(item.c[k]) || 0, 1];
    }
    return item.c;
  }
  function addContribution(item, d) {
    const c = ensureContrib(item);
    const dev = syncDeviceId();
    const cur = c[dev] || [0, 0];
    c[dev] = [(Number(cur[0]) || 0) + d, (Number(cur[1]) || 0) + 1];
  }
  function itemTotal(item) {
    const c = ensureContrib(item);
    return Object.keys(c).reduce((s, k) => s + (Number(Array.isArray(c[k]) ? c[k][0] : c[k]) || 0), 0);
  }
  function itemKey(item) {
    // Mesmo produto lançado em dois aparelhos precisa cair na mesma linha.
    return 'p' + String(item.product_id);
  }
  function ensureSyncMeta() {
    if (!mem) return;
    if (!Array.isArray(mem.tab_payments)) mem.tab_payments = [];
    if (!mem.seq) mem.seq = { client: 0, tab: 0, item: 0, sale: 0, payment: 0 };
    if (mem.seq.payment == null) mem.seq.payment = mem.tab_payments.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
    const dev = syncDeviceId();
    for (const c of mem.clients) {
      if (!c.uid) c.uid = newUid();
      if (c.del_rev == null) c.del_rev = c.deleted_at ? 1 : 0;
    }
    for (const t of mem.tabs) {
      if (!t.uid) t.uid = newUid();
      if (!t.client_uid) {
        const c = mem.clients.find((x) => x.id === t.client_id);
        if (c) t.client_uid = c.uid;
      }
      if (t.tip_rev == null) t.tip_rev = 0;
      if (t.st_rev == null) t.st_rev = 0;
      if (t.del_rev == null) t.del_rev = t.deleted ? 1 : 0;
    }
    for (const i of mem.tab_items) {
      const t = mem.tabs.find((x) => x.id === i.tab_id);
      if (!i.tab_uid && t) i.tab_uid = t.uid;
      ensureContrib(i);
    }
    for (const p of mem.tab_payments) {
      if (!p.uid) p.uid = newUid();
      if (!p.tab_uid) {
        const t = mem.tabs.find((x) => x.id === p.tab_id);
        if (t) p.tab_uid = t.uid;
      }
    }
  }
  function notifyLocalChange() {
    for (const fn of syncListeners) { try { fn(); } catch (_) {} }
  }

  function exportSyncState() {
    ensureSyncMeta();
    const clients = mem.clients.map((c) => ({
      uid: c.uid, name: c.name, created_at: c.created_at || null,
      deleted_at: c.deleted_at || null, del_rev: Number(c.del_rev) || 0,
    }));
    const tabs = mem.tabs.map((t) => ({
      uid: t.uid, client_uid: t.client_uid || null, client_name: clientName(t),
      status: t.status, opened_at: t.opened_at || null, closed_at: t.closed_at || null,
      include_tip: Number(t.include_tip) === 1 ? 1 : 0,
      tip_rev: Number(t.tip_rev) || 0, st_rev: Number(t.st_rev) || 0,
      deleted: t.deleted ? 1 : 0, del_rev: Number(t.del_rev) || 0,
    }));
    const payments = mem.tab_payments.filter((p) => p.uid && p.tab_uid).map((p) => ({
      uid: p.uid, tab_uid: p.tab_uid, amount: roundMoney(p.amount), method: p.method || 'pix',
      note: p.note || null, created_at: p.created_at || null,
    }));
    const items = mem.tab_items.filter((i) => i.tab_uid).map((i) => ({
      tab_uid: i.tab_uid, key: itemKey(i), product_id: i.product_id,
      product_name: i.product_name, unit_price: Number(i.unit_price) || 0,
      c: { ...ensureContrib(i) },
    }));
    return { clients, tabs, items, payments };
  }

  function mergeSyncState(remote) {
    if (!remote || !Array.isArray(remote.tabs)) return false;
    ensureSyncMeta();
    let changed = false;
    const clientByUid = () => new Map(mem.clients.map((c) => [c.uid, c]));

    for (const rc of remote.clients || []) {
      if (!rc || !rc.uid) continue;
      const lc = clientByUid().get(rc.uid);
      if (!lc) {
        mem.clients.push({ id: ++mem.seq.client, uid: rc.uid, name: rc.name || 'Cliente', created_at: rc.created_at || nowUtc(), deleted_at: rc.deleted_at || null, del_rev: Number(rc.del_rev) || 0 });
        changed = true;
      } else if ((Number(rc.del_rev) || 0) > (Number(lc.del_rev) || 0)) {
        lc.del_rev = Number(rc.del_rev) || 0;
        lc.deleted_at = rc.deleted_at || lc.deleted_at || nowUtc();
        changed = true;
      }
    }

    for (const rt of remote.tabs) {
      if (!rt || !rt.uid) continue;
      let lt = mem.tabs.find((t) => t.uid === rt.uid);
      if (!lt) {
        let client = rt.client_uid ? mem.clients.find((c) => c.uid === rt.client_uid) : null;
        if (!client) {
          client = { id: ++mem.seq.client, uid: rt.client_uid || newUid(), name: rt.client_name || 'Cliente', created_at: rt.opened_at || nowUtc(), deleted_at: null, del_rev: 0 };
          mem.clients.push(client);
        }
        lt = {
          id: ++mem.seq.tab, uid: rt.uid, client_id: client.id, client_uid: client.uid,
          status: rt.status === 'closed' ? 'closed' : 'open', total: 0,
          opened_at: rt.opened_at || nowUtc(), closed_at: rt.closed_at || null,
          include_tip: Number(rt.include_tip) === 1 ? 1 : 0, client_name: rt.client_name || client.name,
          tip_rev: Number(rt.tip_rev) || 0, st_rev: Number(rt.st_rev) || 0,
          deleted: rt.deleted ? 1 : 0, del_rev: Number(rt.del_rev) || 0,
        };
        mem.tabs.push(lt);
        if (lt.status === 'closed' && !lt.deleted) snapshotRevenue(lt);
        changed = true;
        continue;
      }
      if ((Number(rt.del_rev) || 0) > (Number(lt.del_rev) || 0) && rt.deleted) {
        if (!lt.deleted) {
          if (lt.status === 'closed') snapshotRevenue(lt);
          lt.deleted = 1;
          lt.deleted_at = nowUtc();
          mem.tab_items = mem.tab_items.filter((i) => i.tab_id !== lt.id);
        }
        lt.del_rev = Number(rt.del_rev) || 0;
        changed = true;
      }
      if (lt.deleted) continue;
      if ((Number(rt.tip_rev) || 0) > (Number(lt.tip_rev) || 0)) {
        lt.include_tip = Number(rt.include_tip) === 1 ? 1 : 0;
        lt.tip_rev = Number(rt.tip_rev) || 0;
        changed = true;
      }
      if ((Number(rt.st_rev) || 0) > (Number(lt.st_rev) || 0)) {
        const was = lt.status;
        lt.status = rt.status === 'closed' ? 'closed' : 'open';
        lt.closed_at = lt.status === 'closed' ? (rt.closed_at || lt.closed_at || nowUtc()) : null;
        lt.st_rev = Number(rt.st_rev) || 0;
        if (was !== 'closed' && lt.status === 'closed') snapshotRevenue(lt);
        if (was === 'closed' && lt.status === 'open') mem.revenue_sales = mem.revenue_sales.filter((x) => x.tab_id !== lt.id);
        changed = true;
      }
    }

    for (const ri of remote.items || []) {
      if (!ri || !ri.tab_uid || !ri.key || !ri.c) continue;
      const lt = mem.tabs.find((t) => t.uid === ri.tab_uid);
      if (!lt || lt.deleted) continue;
      let li = mem.tab_items.find((i) => i.tab_id === lt.id && itemKey(i) === ri.key);
      if (!li) {
        // produto local com mesmo id e mesmo nome; senão procura pelo nome; senão fica sem vínculo
        let pid = null;
        const byId = mem.products.find((p) => p.id === Number(ri.product_id));
        if (byId && String(byId.name) === String(ri.product_name)) pid = byId.id;
        else {
          const byName = mem.products.find((p) => String(p.name) === String(ri.product_name));
          if (byName) pid = byName.id;
        }
        li = { id: ++mem.seq.item, tab_id: lt.id, tab_uid: lt.uid, product_id: pid != null ? pid : Number(ri.product_id), product_name: ri.product_name || 'Item', unit_price: Number(ri.unit_price) || 0, qty: 0, c: {} };
        mem.tab_items.push(li);
        changed = true;
      }
      const c = ensureContrib(li);
      const dev = syncDeviceId();
      for (const k of Object.keys(ri.c)) {
        // A contribuição do próprio aparelho é autoridade local.
        if (k === dev) continue;
        const rv = Array.isArray(ri.c[k]) ? ri.c[k] : [Number(ri.c[k]) || 0, 1];
        const rn = Number(rv[0]) || 0;
        const rs = Number(rv[1]) || 0;
        const cur = c[k];
        if (!cur || rs > (Number(cur[1]) || 0)) {
          c[k] = [rn, rs];
          changed = true;
        }
      }
      const q = Math.max(0, itemTotal(li));
      if (Number(li.qty) !== q) { li.qty = q; changed = true; }
      if (q > 0 && ri.unit_price != null && Number(li.unit_price) !== Number(ri.unit_price) && String(li.product_name) === String(ri.product_name)) {
        // preço fica o registrado no lançamento; não sobrescreve
      }
    }

    for (const rp of remote.payments || []) {
      if (!rp || !rp.uid || !rp.tab_uid) continue;
      if (mem.tab_payments.some((p) => p.uid === rp.uid)) continue;
      const lt = mem.tabs.find((t) => t.uid === rp.tab_uid);
      if (!lt) continue;
      const amt = roundMoney(rp.amount);
      if (!(amt > 0)) continue;
      mem.tab_payments.push({
        id: ++mem.seq.payment,
        uid: rp.uid,
        tab_id: lt.id,
        tab_uid: lt.uid,
        amount: amt,
        method: PAY_METHODS.has(String(rp.method || '').toLowerCase()) ? String(rp.method).toLowerCase() : 'pix',
        note: rp.note || null,
        created_at: rp.created_at || nowUtc(),
      });
      changed = true;
    }

    for (const t of mem.tabs) if (!t.deleted) recalcTab(t.id);
    for (const t of mem.tabs) if (settleIfPaid(t)) changed = true;
    // receita de comanda fechada que recebeu itens depois: atualiza o registro
    for (const s of mem.revenue_sales) {
      const t = mem.tabs.find((x) => x.id === s.tab_id);
      if (!t || t.deleted || t.status !== 'closed') continue;
      const items = mem.tab_items.filter((i) => i.tab_id === t.id && Number(i.qty) > 0);
      const sub = itemsSubtotal(t.id);
      const tip = Number(t.include_tip) === 1 ? Math.round(sub * 0.1 * 100) / 100 : 0;
      const total = roundMoney(sub + tip);
      if (Number(s.total) !== total || (s.items || []).length !== items.length) {
        s.total = total; s.tip = tip;
        s.items = items.map((it) => ({ product_name: it.product_name || 'Item', qty: Number(it.qty) || 0, subtotal: roundMoney(Number(it.qty) * Number(it.unit_price || 0)) }));
        changed = true;
      }
    }
    return changed;
  }

  /* ---------- helpers de comanda ---------- */
  function itemsSubtotal(tabId) {
    return mem.tab_items
      .filter((i) => i.tab_id === tabId && Number(i.qty) > 0)
      .reduce((s, i) => s + Number(i.qty) * Number(i.unit_price), 0);
  }
  function recalcTab(tabId) {
    const tab = mem.tabs.find((t) => t.id === tabId);
    if (!tab) return 0;
    const sub = itemsSubtotal(tabId);
    const tip = Number(tab.include_tip) === 1 ? Math.round(sub * 0.1 * 100) / 100 : 0;
    tab.total = roundMoney(sub + tip);
    return tab.total;
  }
  function clientName(tab) {
    if (tab.client_name) return tab.client_name;
    const c = mem.clients.find((x) => x.id === tab.client_id);
    return (c && c.name) || 'Cliente removido';
  }
  const PAY_EPS = 0.009;
  const PAY_METHODS = new Set(['pix', 'cash', 'credit', 'debit', 'other']);
  function paymentsOf(tab) {
    if (!mem.tab_payments) mem.tab_payments = [];
    return mem.tab_payments.filter((p) => p.tab_id === tab.id || (tab.uid && p.tab_uid === tab.uid));
  }
  function paidOf(tab) {
    return roundMoney(paymentsOf(tab).reduce((s, p) => s + (Number(p.amount) || 0), 0));
  }
  function closeTabLocal(tab) {
    if (tab.status === 'closed') return;
    recalcTab(tab.id);
    tab.status = 'closed';
    tab.closed_at = nowUtc();
    tab.st_rev = revNext(tab.st_rev);
    snapshotRevenue(tab);
  }
  function addPayment(tab, amount, method, note) {
    if (!mem.tab_payments) mem.tab_payments = [];
    if (!mem.seq) mem.seq = {};
    if (mem.seq.payment == null) mem.seq.payment = 0;
    if (!tab.uid) tab.uid = newUid();
    const rec = {
      id: ++mem.seq.payment,
      uid: newUid(),
      tab_id: tab.id,
      tab_uid: tab.uid,
      amount: roundMoney(amount),
      method: PAY_METHODS.has(String(method || '').toLowerCase()) ? String(method).toLowerCase() : 'pix',
      note: note != null && String(note).trim() ? String(note).trim().slice(0, 200) : null,
      created_at: nowUtc(),
    };
    mem.tab_payments.push(rec);
    return rec;
  }
  function settleIfPaid(tab) {
    if (!tab || tab.deleted || tab.status !== 'open') return false;
    const total = recalcTab(tab.id);
    const paid = paidOf(tab);
    if (paid > 0 && total > 0 && paid + PAY_EPS >= total) {
      closeTabLocal(tab);
      return true;
    }
    return false;
  }

  function tabDetail(tabId) {
    const tab = mem.tabs.find((t) => t.id === tabId);
    if (!tab) return null;
    const items = mem.tab_items.filter((i) => i.tab_id === tabId && Number(i.qty) > 0).sort((a, b) => a.id - b.id);
    const subtotal = roundMoney(itemsSubtotal(tabId));
    const includeTip = Number(tab.include_tip) === 1;
    const tip = includeTip ? Math.round(subtotal * 0.1 * 100) / 100 : 0;
    return {
      ...clone(tab),
      client_name: clientName(tab),
      include_tip: includeTip ? 1 : 0,
      subtotal,
      tip,
      service_fee: tip,
      total: roundMoney(subtotal + tip),
      paid: paidOf(tab),
      remaining: Math.max(0, roundMoney(roundMoney(subtotal + tip) - paidOf(tab))),
      payments: paymentsOf(tab).slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || (b.id - a.id)).slice(0, 10).map((p) => ({
        id: p.id, uid: p.uid, amount: roundMoney(p.amount), method: p.method, note: p.note || null, created_at: p.created_at,
      })),
      items: clone(items),
    };
  }
  function snapshotRevenue(tab) {
    if (mem.revenue_sales.some((s) => s.tab_id === tab.id)) return;
    const items = mem.tab_items.filter((i) => i.tab_id === tab.id && Number(i.qty) > 0).sort((a, b) => a.id - b.id);
    const sub = itemsSubtotal(tab.id);
    const tip = Number(tab.include_tip) === 1 ? Math.round(sub * 0.1 * 100) / 100 : 0;
    const total = tab.total != null && Number(tab.total) > 0 ? roundMoney(tab.total) : roundMoney(sub + tip);
    mem.revenue_sales.push({
      id: ++mem.seq.sale,
      tab_id: tab.id,
      client_name: clientName(tab) || 'Cliente',
      total,
      tip,
      paid_at: tab.closed_at || nowUtc(),
      items: items.map((it) => ({ product_name: it.product_name || 'Item', qty: Number(it.qty) || 0, subtotal: roundMoney(Number(it.qty) * Number(it.unit_price || 0)) })),
    });
  }
  function purgeClosed(opts = {}) {
    let cands = mem.tabs.filter((t) => t.status === 'closed' && !t.deleted);
    if (Array.isArray(opts.tabIds)) cands = cands.filter((t) => opts.tabIds.includes(t.id));
    if (opts.clientId != null) cands = cands.filter((t) => t.client_id === opts.clientId);
    if (opts.beforeDateSp) cands = cands.filter((t) => t.closed_at && spDate(t.closed_at) === opts.beforeDateSp);
    for (const t of cands) {
      snapshotRevenue(t);
      mem.tab_items = mem.tab_items.filter((i) => i.tab_id !== t.id);
      // Mantém um marcador (lápide) para o modo online não trazer a comanda de volta
      t.deleted = 1;
      t.deleted_at = nowUtc();
      t.del_rev = revNext(t.del_rev);
    }
    return cands.length;
  }
  function runNightlyPurgeIfDue() {
    // Igual ao online: às 23:59 (horário de Brasília) as fechadas do dia saem do histórico;
    // o valor continua no faturamento. Aqui roda na próxima abertura se passou da hora.
    const c = spClock();
    const yesterday = spDate(null, -1);
    const last = mem.settings.history_purge_last_date || '';
    if (c.hour === 23 && c.minute === 59 && last !== c.date) {
      purgeClosed({ beforeDateSp: c.date });
      mem.settings.history_purge_last_date = c.date;
      save();
    } else if (last !== yesterday && last !== c.date) {
      // limpa fechadas de dias anteriores
      const before = mem.tabs.length;
      const old = mem.tabs.filter((t) => !t.deleted && t.status === 'closed' && t.closed_at && spDate(t.closed_at) < c.date);
      for (const t of old) {
        snapshotRevenue(t);
        mem.tab_items = mem.tab_items.filter((i) => i.tab_id !== t.id);
        t.deleted = 1;
        t.deleted_at = nowUtc();
        t.del_rev = revNext(t.del_rev);
      }
      mem.settings.history_purge_last_date = yesterday;
      if (old.length || before) save();
    }
  }

  function productOut(p) {
    const c = p.category_id != null ? mem.categories.find((x) => x.id === p.category_id) : null;
    return {
      ...clone(p),
      categoryId: c ? c.id : null,
      category: c ? { id: c.id, name: c.name, icon: c.icon } : null,
    };
  }
  function resolveCat(v) {
    if (v === undefined) return undefined;
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!mem.categories.some((c) => c.id === n)) throw err(400, 'Categoria inválida');
    return n;
  }
  function normImage(v, prev) {
    if (v === undefined) return prev == null ? null : prev;
    if (v == null || v === '') return null;
    const s = String(v);
    if (s.startsWith('data:image/')) return s;
    if (/^\/?uploads\/products\//.test(s) || /^\/?img\//.test(s)) return s.replace(/^\//, '');
    return prev == null ? null : prev;
  }
  const bySortName = (a, b) => (Number(a.sort_order) - Number(b.sort_order)) || String(a.name).localeCompare(String(b.name), 'pt-BR');

  function mePayload() {
    return {
      storeName: mem.settings.store_name || 'Point do Romilson',
      storeId: 1,
      storeSlug: 'point-do-romilson',
      isPlatformAdmin: false,
      businessType: 'praia',
      appMode: 'comanda',
      subscriptionStatus: 'active',
      subscriptionLocked: false,
    };
  }

  /* ---------- roteador ---------- */
  async function route(method, path, body, headers) {
    await load();
    const [pathname, qs] = path.split('?');
    const query = new URLSearchParams(qs || '');
    const seg = pathname.replace(/^\/?api\//, '').split('/');
    const logged = localStorage.getItem('pdr_offline_session') === '1';
    const needAuth = !(seg[0] === 'login');
    if (needAuth && !logged) throw err(401, 'Não autenticado');

    // auth
    if (seg[0] === 'login' && method === 'POST') {
      const pin = body && (body.pin != null ? body.pin : body.password);
      if (!pin || (await sha256(String(pin).trim())) !== mem.pinHash) throw err(401, 'PIN incorreto');
      localStorage.setItem('pdr_offline_session', '1');
      return { token: 'offline', ...mePayload() };
    }
    if (seg[0] === 'logout') { localStorage.removeItem('pdr_offline_session'); return { ok: true }; }
    if (seg[0] === 'me') return mePayload();

    // settings
    if (seg[0] === 'settings' && seg.length === 1) {
      if (method === 'GET') {
        return { storeName: mem.settings.store_name, storeSlug: 'point-do-romilson', isPlatformAdmin: false, businessType: 'praia', appMode: 'comanda' };
      }
      if (method === 'PUT') {
        const b = body || {};
        if (b.storeName != null) mem.settings.store_name = String(b.storeName).slice(0, 60) || mem.settings.store_name;
        if (b.newPin) {
          if (!b.pin || (await sha256(String(b.pin))) !== mem.pinHash) throw err(400, 'PIN atual incorreto');
          if (String(b.newPin).length < 4) throw err(400, 'Novo PIN deve ter ao menos 4 caracteres');
          if (!/^\d+$/.test(String(b.newPin))) throw err(400, 'PIN deve ser numérico');
          mem.pinHash = await sha256(String(b.newPin));
        }
        await save();
        return { ok: true };
      }
    }

    // categories
    if (seg[0] === 'categories') {
      if (seg.length === 1 && method === 'GET') {
        return clone(mem.categories).sort((a, b) => (Number(a.sort_order) - Number(b.sort_order)) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
      }
      if (seg.length === 1 && method === 'POST') {
        const b = body || {};
        if (!b.name || !String(b.name).trim()) throw err(400, 'Nome da categoria é obrigatório');
        const name = String(b.name).trim().slice(0, 60);
        const icon = b.icon != null && String(b.icon).trim() !== '' ? String(b.icon).trim().slice(0, 200) : '📦';
        let ord = b.sort_order != null ? Number(b.sort_order) : NaN;
        if (!Number.isFinite(ord)) ord = mem.categories.reduce((m, c) => Math.max(m, Number(c.sort_order) || 0), 0) + 1;
        let hidden = b.hidden_from_customer ? 1 : 0;
        if (name.toLowerCase() === 'extra') hidden = 1;
        const c = { id: nextId(mem.categories), name, icon, sort_order: ord, hidden_from_customer: hidden };
        mem.categories.push(c);
        await save();
        return clone(c);
      }
      const id = Number(seg[1]);
      const cat = mem.categories.find((c) => c.id === id);
      if (!cat) throw err(404, 'Categoria não encontrada');
      if (method === 'PUT') {
        const b = body || {};
        if (b.name != null && String(b.name).trim() !== '') cat.name = String(b.name).trim().slice(0, 60);
        if (b.icon !== undefined && b.icon != null && String(b.icon).trim() !== '') cat.icon = String(b.icon).trim().slice(0, 200);
        if (b.sort_order != null && Number.isFinite(Number(b.sort_order))) cat.sort_order = Number(b.sort_order);
        if (b.hidden_from_customer !== undefined) cat.hidden_from_customer = b.hidden_from_customer ? 1 : 0;
        if (String(cat.name).toLowerCase() === 'extra') cat.hidden_from_customer = 1;
        await save();
        return clone(cat);
      }
      if (method === 'DELETE') {
        mem.products.forEach((p) => { if (p.category_id === id) p.category_id = null; });
        mem.categories = mem.categories.filter((c) => c.id !== id);
        await save();
        return { ok: true };
      }
    }

    // products
    if (seg[0] === 'products') {
      if (seg.length === 1 && method === 'GET') {
        const all = query.get('all') === '1';
        return mem.products.filter((p) => all || Number(p.active) === 1).sort(bySortName).map(productOut);
      }
      if (seg.length === 1 && method === 'POST') {
        const b = body || {};
        if (!b.name || b.price == null || Number(b.price) < 0 || Number.isNaN(Number(b.price))) throw err(400, 'Nome e preço válidos são obrigatórios');
        const catId = resolveCat(b.categoryId !== undefined ? b.categoryId : b.category_id);
        const p = {
          id: nextId(mem.products),
          name: String(b.name).trim(),
          price: Number(b.price),
          active: 1,
          sort_order: mem.products.reduce((m, x) => Math.max(m, Number(x.sort_order) || 0), 0) + 1,
          code: b.code != null && String(b.code).trim() !== '' ? String(b.code).trim().slice(0, 40) : null,
          category_id: catId === undefined ? null : catId,
          image: normImage(b.image, null),
        };
        mem.products.push(p);
        await save();
        return productOut(p);
      }
      const id = Number(seg[1]);
      const p = mem.products.find((x) => x.id === id);
      if (method === 'DELETE') {
        if (p) p.active = 0;
        await save();
        return { ok: true };
      }
      if (!p) throw err(404, 'Produto não encontrado');
      if (method === 'PUT') {
        const b = body || {};
        if (b.name != null) p.name = String(b.name).trim();
        if (b.price != null) p.price = Number(b.price);
        if (b.active != null) p.active = b.active ? 1 : 0;
        if (b.sort_order != null) p.sort_order = Number(b.sort_order);
        if (b.code !== undefined) p.code = b.code != null && String(b.code).trim() !== '' ? String(b.code).trim().slice(0, 40) : null;
        const cv = b.categoryId !== undefined ? b.categoryId : b.category_id;
        if (b.categoryId !== undefined || b.category_id !== undefined) p.category_id = resolveCat(cv);
        p.image = normImage(b.image, p.image);
        await save();
        return productOut(p);
      }
    }

    // clients
    if (seg[0] === 'clients') {
      if (seg.length === 1 && method === 'GET') {
        return mem.clients
          .filter((c) => !c.deleted_at)
          .sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', { sensitivity: 'base' }))
          .map((c) => ({ ...clone(c), open_tabs: mem.tabs.filter((t) => t.client_id === c.id && t.status === 'open').length }));
      }
      const id = Number(seg[1]);
      const client = mem.clients.find((c) => c.id === id && !c.deleted_at);
      if (!client) throw err(404, 'Cliente não encontrado');
      if (method === 'DELETE') {
        const openTabs = mem.tabs.filter((t) => t.client_id === id && t.status === 'open');
        const confirmOpen = query.get('confirm_open') === '1';
        if (openTabs.length && !confirmOpen) {
          const e = err(409, 'Cliente tem comanda aberta. Confirme para excluir também a comanda aberta. Fechadas saem do histórico; valores permanecem no faturamento.');
          throw e;
        }
        mem.tabs.forEach((t) => { if (t.client_id === id && !t.client_name) t.client_name = client.name; });
        for (const t of openTabs) {
          mem.tab_items = mem.tab_items.filter((i) => i.tab_id !== t.id);
          t.deleted = 1;
          t.deleted_at = nowUtc();
          t.del_rev = revNext(t.del_rev);
        }
        client.deleted_at = nowUtc();
        client.del_rev = revNext(client.del_rev);
        const purged = purgeClosed({ clientId: id });
        await save();
        return { ok: true, soft_deleted: true, deleted_open_tabs: openTabs.length, closed_tabs_purged: purged };
      }
    }

    // revenue
    if (seg[0] === 'revenue') {
      if (seg[1] === 'unlock' && method === 'POST') {
        const pw = body && body.password;
        if (!pw || (await sha256(String(pw))) !== mem.revenuePinHash) throw err(401, 'Senha de faturamento incorreta');
        revenueUnlockedUntil = Date.now() + 30 * 60 * 1000;
        return { ok: true, revenueToken: 'offline-rev' };
      }
      if (seg[1] === 'password' && method === 'PUT') {
        const b = body || {};
        if (!b.password || (await sha256(String(b.password))) !== mem.revenuePinHash) throw err(400, 'Senha atual de faturamento incorreta');
        if (!b.newPassword || String(b.newPassword).length < 4) throw err(400, 'Nova senha deve ter ao menos 4 caracteres');
        mem.revenuePinHash = await sha256(String(b.newPassword));
        await save();
        return { ok: true };
      }
      if (seg.length === 1 && method === 'GET') {
        if (Date.now() > revenueUnlockedUntil) throw err(403, 'Desbloqueie o faturamento com a senha');
        let d = query.get('date');
        if (!d || d === 'hoje') d = spDate(null, 0);
        else if (d === 'ontem') d = spDate(null, -1);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw err(400, 'Data inválida');
        const sales = mem.revenue_sales.filter((s) => s.paid_at && spDate(s.paid_at) === d).sort((a, b) => String(b.paid_at).localeCompare(String(a.paid_at)));
        let total = 0, tips = 0;
        sales.forEach((s) => { total += Number(s.total) || 0; tips += Number(s.tip) || 0; });
        const byProd = new Map();
        sales.forEach((s) => (s.items || []).forEach((it) => {
          if (!(Number(it.qty) > 0)) return;
          const cur = byProd.get(it.product_name) || { product_name: it.product_name, qty: 0, subtotal: 0 };
          cur.qty += Number(it.qty); cur.subtotal = roundMoney(cur.subtotal + Number(it.subtotal));
          byProd.set(it.product_name, cur);
        }));
        return {
          date: d,
          total_pago: roundMoney(total),
          quantidade: sales.length,
          gorjetas_10: roundMoney(tips),
          tabs: sales.map((s) => ({ id: s.tab_id, client_name: s.client_name, total: s.total, include_tip: Number(s.tip) > 0 ? 1 : 0, paid_at: s.paid_at })),
          by_product: [...byProd.values()].sort((a, b) => b.subtotal - a.subtotal),
        };
      }
    }

    // tabs
    if (seg[0] === 'tabs') {
      if (seg.length === 1 && method === 'GET') {
        runNightlyPurgeIfDue();
        const status = query.get('status');
        let rows = mem.tabs.filter((t) => !t.deleted);
        if (status === 'open') rows = rows.filter((t) => t.status === 'open');
        else if (status === 'closed') rows = rows.filter((t) => t.status === 'closed');
        rows.sort((a, b) => ((a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1)) || String(b.opened_at).localeCompare(String(a.opened_at)) || b.id - a.id);
        return rows.map((t) => { const d = tabDetail(t.id); return { ...d, items: undefined }; });
      }
      if (seg.length === 1 && method === 'POST') {
        const b = body || {};
        const name = b.client_name ? String(b.client_name).trim() : '';
        if (!name) throw err(400, 'Cliente obrigatório');
        const client = { id: ++mem.seq.client, name, created_at: nowUtc(), deleted_at: null, uid: newUid(), del_rev: 0 };
        mem.clients.push(client);
        const tab = { id: ++mem.seq.tab, client_id: client.id, status: 'open', total: 0, opened_at: nowUtc(), closed_at: null, include_tip: 0, client_name: name, uid: newUid(), client_uid: client.uid, tip_rev: 0, st_rev: 0, del_rev: 0 };
        mem.tabs.push(tab);
        await save();
        return tabDetail(tab.id);
      }
      const id = Number(seg[1]);
      const tab = mem.tabs.find((t) => t.id === id && !t.deleted);
      if (!tab) throw err(404, 'Comanda não encontrada');
      if (seg.length === 2 && method === 'GET') return tabDetail(id);
      if (seg.length === 2 && method === 'DELETE') {
        if (tab.status !== 'closed') throw err(400, 'Só é possível excluir do histórico comandas fechadas');
        const n = purgeClosed({ tabIds: [id] });
        await save();
        return { ok: true, purged: n };
      }
      if (seg.length === 2 && method === 'PATCH') {
        if (tab.status !== 'open') throw err(400, 'Comanda fechada');
        const b = body || {};
        if (b.include_tip != null || b.service_fee != null) {
          const raw = b.include_tip != null ? b.include_tip : b.service_fee;
          tab.include_tip = raw === true || raw === 1 || raw === '1' || raw === 'true' ? 1 : 0;
          tab.tip_rev = revNext(tab.tip_rev);
          recalcTab(id);
        }
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'items' && method === 'POST') {
        if (tab.status !== 'open') throw err(400, 'Comanda fechada');
        const b = body || {};
        const d = Number(b.delta);
        if (!b.product_id || !d || !Number.isInteger(d)) throw err(400, 'product_id e delta (+1/+2/-1) obrigatórios');
        const prod = mem.products.find((p) => p.id === Number(b.product_id) && Number(p.active) === 1);
        if (!prod) throw err(404, 'Produto não encontrado');
        if (!tab.uid) tab.uid = newUid();
        const item = mem.tab_items.find((i) => i.tab_id === id && i.product_id === prod.id);
        if (!item) {
          if (d < 0) return tabDetail(id);
          const ni = { id: ++mem.seq.item, tab_id: id, product_id: prod.id, product_name: prod.name, unit_price: prod.price, qty: d, tab_uid: tab.uid, c: {} };
          addContribution(ni, d);
          mem.tab_items.push(ni);
        } else {
          ensureContrib(item);
          addContribution(item, d);
          // Mantém a linha mesmo com quantidade 0: as contribuições por aparelho
          // precisam continuar existindo para o modo online somar certo.
          const q = Math.max(0, itemTotal(item));
          item.qty = q;
          if (q > 0) { item.unit_price = prod.price; item.product_name = prod.name; }
        }
        recalcTab(id);
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'payments' && method === 'POST') {
        if (tab.status !== 'open') throw err(400, 'Já fechada');
        const b = body || {};
        recalcTab(id);
        const total = roundMoney(tab.total);
        const remaining = Math.max(0, roundMoney(total - paidOf(tab)));
        let amt = roundMoney(Number(String(b.amount == null ? '' : b.amount).replace(',', '.')));
        if (!(amt > 0)) throw err(400, 'Informe um valor maior que zero');
        if (amt > remaining + PAY_EPS) {
          throw err(400, remaining <= 0 ? 'Comanda já está quitada' : 'Valor acima do restante (restam R$ ' + remaining.toFixed(2).replace('.', ',') + ')');
        }
        if (amt > remaining) amt = remaining;
        addPayment(tab, amt, b.method, b.note);
        const after = Math.max(0, roundMoney(total - paidOf(tab)));
        if (after <= PAY_EPS) closeTabLocal(tab);
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'pay' && method === 'POST') {
        if (tab.status !== 'open') throw err(400, 'Comanda fechada');
        const b = body || {};
        recalcTab(id);
        const total = roundMoney(tab.total);
        const remaining = Math.max(0, roundMoney(total - paidOf(tab)));
        if (remaining > PAY_EPS) addPayment(tab, remaining, b.method != null ? b.method : 'cash', b.note);
        closeTabLocal(tab);
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'close' && method === 'POST') {
        if (tab.status !== 'open') throw err(400, 'Comanda já está fechada');
        recalcTab(id);
        tab.status = 'closed';
        tab.closed_at = nowUtc();
        tab.st_rev = revNext(tab.st_rev);
        snapshotRevenue(tab);
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'reopen' && method === 'POST') {
        if (tab.status !== 'closed') throw err(400, 'Comanda não está fechada');
        tab.status = 'open';
        tab.closed_at = null;
        tab.st_rev = revNext(tab.st_rev);
        mem.revenue_sales = mem.revenue_sales.filter((s) => s.tab_id !== id);
        await save();
        return tabDetail(id);
      }
    }

    // backup
    if (seg[0] === 'backup' && method === 'GET') {
      return { app: 'point-do-romilson-offline', exported_at: nowUtc(), db: clone(mem) };
    }
    if (seg[0] === 'backup' && method === 'POST') {
      const db = body && body.db;
      if (!db || db.version !== 1 || !Array.isArray(db.products) || !Array.isArray(db.tabs)) throw err(400, 'Arquivo de backup inválido');
      mem = db;
      mem.seq = mem.seq || { client: 0, tab: 0, item: 0, sale: 0, payment: 0 };
      if (!Array.isArray(mem.tab_payments)) mem.tab_payments = [];
      ensureSyncMeta();
      await save();
      notifyLocalChange();
      return { ok: true };
    }

    throw err(404, 'Função indisponível na versão offline');
  }

  async function handle(path, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    let body = null;
    if (opts.body) { try { body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body; } catch (_) { body = null; } }
    const out = await route(method, String(path), body, opts.headers || {});
    if (method !== 'GET' && !/^\/?api\/(login|logout)/.test(String(path))) notifyLocalChange();
    return out;
  }

  function fileToDataUrl(file, maxSide = 400) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          let out = c.toDataURL('image/webp', 0.82);
          if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', 0.85);
          URL.revokeObjectURL(url);
          resolve(out);
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não foi possível processar a imagem')); };
      img.src = url;
    });
  }

  async function upload(formData) {
    await load();
    if (localStorage.getItem('pdr_offline_session') !== '1') throw err(401, 'Não autenticado');
    const file = formData && formData.get('image');
    if (!file) throw err(400, 'Arquivo de imagem obrigatório (campo image)');
    if (file.size > 2 * 1024 * 1024) throw err(400, 'Imagem muito grande (máx. 2 MB)');
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type || '')) throw err(400, 'Envie JPEG, PNG ou WebP');
    return { url: await fileToDataUrl(file) };
  }

  window.OfflineApi = {
    handle, upload, ready: load, DEFAULT_PIN,
    sync: {
      deviceId: syncDeviceId,
      exportState: async () => { await load(); return exportSyncState(); },
      mergeState: async (remote) => {
        await load();
        const changed = mergeSyncState(remote);
        if (changed) await save();
        return changed;
      },
      onLocalChange: (fn) => { syncListeners.push(fn); },
    },
  };
})();
