/**
 * Point do Romilson — Comanda offline
 * "Servidor" local: guarda tudo no navegador (IndexedDB) e responde às mesmas
 * chamadas que o painel do vendedor fazia para o servidor online.
 * Sem pagamento, sem parte do cliente.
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
      seq: { client: 0, tab: 0, item: 0, sale: 0 },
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
    runNightlyPurgeIfDue();
    return mem;
  }
  async function save() { await idbPut(mem); }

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
      paid: 0,
      remaining: roundMoney(subtotal + tip),
      payments: [],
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
    let cands = mem.tabs.filter((t) => t.status === 'closed');
    if (Array.isArray(opts.tabIds)) cands = cands.filter((t) => opts.tabIds.includes(t.id));
    if (opts.clientId != null) cands = cands.filter((t) => t.client_id === opts.clientId);
    if (opts.beforeDateSp) cands = cands.filter((t) => t.closed_at && spDate(t.closed_at) === opts.beforeDateSp);
    for (const t of cands) {
      snapshotRevenue(t);
      mem.tab_items = mem.tab_items.filter((i) => i.tab_id !== t.id);
      mem.tabs = mem.tabs.filter((x) => x.id !== t.id);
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
      const old = mem.tabs.filter((t) => t.status === 'closed' && t.closed_at && spDate(t.closed_at) < c.date);
      for (const t of old) {
        snapshotRevenue(t);
        mem.tab_items = mem.tab_items.filter((i) => i.tab_id !== t.id);
        mem.tabs = mem.tabs.filter((x) => x.id !== t.id);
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
          mem.tabs = mem.tabs.filter((x) => x.id !== t.id);
        }
        client.deleted_at = nowUtc();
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
        let rows = mem.tabs.slice();
        if (status === 'open') rows = rows.filter((t) => t.status === 'open');
        else if (status === 'closed') rows = rows.filter((t) => t.status === 'closed');
        rows.sort((a, b) => ((a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1)) || String(b.opened_at).localeCompare(String(a.opened_at)) || b.id - a.id);
        return rows.map((t) => { const d = tabDetail(t.id); return { ...d, items: undefined }; });
      }
      if (seg.length === 1 && method === 'POST') {
        const b = body || {};
        const name = b.client_name ? String(b.client_name).trim() : '';
        if (!name) throw err(400, 'Cliente obrigatório');
        const client = { id: ++mem.seq.client, name, created_at: nowUtc(), deleted_at: null };
        mem.clients.push(client);
        const tab = { id: ++mem.seq.tab, client_id: client.id, status: 'open', total: 0, opened_at: nowUtc(), closed_at: null, include_tip: 0, client_name: name };
        mem.tabs.push(tab);
        await save();
        return tabDetail(tab.id);
      }
      const id = Number(seg[1]);
      const tab = mem.tabs.find((t) => t.id === id);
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
        const item = mem.tab_items.find((i) => i.tab_id === id && i.product_id === prod.id);
        if (!item) {
          if (d < 0) return tabDetail(id);
          mem.tab_items.push({ id: ++mem.seq.item, tab_id: id, product_id: prod.id, product_name: prod.name, unit_price: prod.price, qty: d });
        } else {
          const q = Math.max(0, Number(item.qty) + d);
          if (q <= 0) mem.tab_items = mem.tab_items.filter((i) => i.id !== item.id);
          else { item.qty = q; item.unit_price = prod.price; item.product_name = prod.name; }
        }
        recalcTab(id);
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'close' && method === 'POST') {
        if (tab.status !== 'open') throw err(400, 'Comanda já está fechada');
        recalcTab(id);
        tab.status = 'closed';
        tab.closed_at = nowUtc();
        snapshotRevenue(tab);
        await save();
        return tabDetail(id);
      }
      if (seg[2] === 'reopen' && method === 'POST') {
        if (tab.status !== 'closed') throw err(400, 'Comanda não está fechada');
        tab.status = 'open';
        tab.closed_at = null;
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
      mem.seq = mem.seq || { client: 0, tab: 0, item: 0, sale: 0 };
      await save();
      return { ok: true };
    }

    throw err(404, 'Função indisponível na versão offline');
  }

  async function handle(path, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    let body = null;
    if (opts.body) { try { body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body; } catch (_) { body = null; } }
    return route(method, String(path), body, opts.headers || {});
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

  window.OfflineApi = { handle, upload, ready: load, DEFAULT_PIN };
})();
