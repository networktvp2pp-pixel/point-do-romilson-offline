/**
 * Minha Comanda — frontend
 */
(() => {
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  const state = {
    token: localStorage.getItem('pdr_offline_session') === '1' ? 'offline' : '',
    storeName: '',
    storeId: null,
    storeSlug: '',
    pendingOrdersCount: 0,
    knownPendingIds: [],
    unseenNewOrders: 0,
    lastNewOrderName: '',
    orderLiveToastTimer: null,
    pendingIdsBootstrapped: false,
    audioUnlocked: false,
    audioNeedsUnlock: false,
    titleFlashTimer: null,
    titleFlashBase: '',
    isPlatformAdmin: false,
    paymentProvider: 'none',
    paymentDevices: [],
    businessType: 'praia',
    appMode: 'comanda', // comanda | pdv
    view: 'comandas',
    filter: 'open',
    tabs: [],
    products: [],
    currentTab: null,
    pendingAbrirComanda: null, // deep-link from /r/:token → ?abrirComanda=
    pdvCart: {}, // productId -> qty
    pdvCartOpen: false,
    pdvProducts: [],
    categories: [],
    pdvCategoryId: null, // null = Todos
    produtosFolderId: null, // null = lista de pastas; 'all' | 'uncat' | number
    comandaCategoryId: null, // null = todos (comanda product picker strip)
    pollTimer: null,
    loginMode: 'senha',
    subscriptionStatus: 'active',
    subscriptionLocked: false,
    trialDaysLeft: 0,
    daysLeft: 0,
    annualPriceLabel: 'R$ 100,00 por ano',
  };

  const PDV_TYPES = new Set(['mercearia', 'padaria', 'acougue']); // unused for switching in PRAIA_ONLY
  const PRAIA_ONLY_MODE = true;

  function applyBusinessTypeFields(data) {
    if (!data) return;
    if (PRAIA_ONLY_MODE) {
      state.businessType = 'praia';
      state.appMode = 'comanda';
      return;
    }
    const bt = String(data.businessType || 'praia').toLowerCase();
    state.businessType = bt || 'praia';
    state.appMode = data.appMode || (PDV_TYPES.has(state.businessType) ? 'pdv' : 'comanda');
  }

  /** Category folders on Produtos (PDV supermarket + praia/lanchonete beach). */
  function usesProductFolders() {
    return state.appMode === 'pdv' || state.appMode === 'comanda';
  }

  /** Render category icon: <img> for / or http(s) paths, else emoji/text. */
  function isIconImageUrl(icon) {
    const s = String(icon || '').trim();
    return s.startsWith('/') || /^(img|uploads)\//.test(s) || /^(data:image|blob:)/i.test(s) || /^https?:\/\//i.test(s);
  }
  function iconHtml(icon, cssClass) {
    const raw = icon || '📦';
    if (isIconImageUrl(raw)) {
      const cls = cssClass ? ` class="${escapeAttr(cssClass)}"` : '';
      return `<img${cls} src="${escapeAttr(raw)}" alt="" loading="lazy" decoding="async" />`;
    }
    return escapeHtml(raw);
  }

  function productImageUrl(p) {
    const s = p && (p.image || p.imageUrl || p.image_url);
    return s && String(s).trim() ? String(s).trim() : '';
  }

  function productThumbHtml(p, cssClass) {
    const url = productImageUrl(p);
    const cls = cssClass || 'prod-thumb';
    if (url && isIconImageUrl(url)) {
      return `<img class="${escapeAttr(cls)}" src="${escapeAttr(url)}" alt="" loading="lazy" decoding="async" />`;
    }
    const letter = escapeHtml(String((p && p.name) || '?').trim().charAt(0).toUpperCase() || '•');
    return `<span class="${escapeAttr(cls)} ${escapeAttr(cls)}--fallback" aria-hidden="true">${letter}</span>`;
  }

  async function apiUpload(path, formData) {
    return window.OfflineApi.upload(formData);
  }

  function applyModeChrome() {
    if (PRAIA_ONLY_MODE) {
      state.appMode = 'comanda';
      state.businessType = 'praia';
    }
    const pdv = state.appMode === 'pdv';
    const comanda = !pdv;
    const navVender = $('#nav-vender');
    const navComandas = $('#nav-comandas');
    const navPedidos = $('#nav-pedidos');
    const btnQr = $('#btn-qr-cliente');
    const cfgQr = $('#cfg-qr-cliente');
    if (navVender) navVender.classList.toggle('hidden', !pdv);
    if (navComandas) navComandas.classList.toggle('hidden', pdv);
    if (navPedidos) navPedidos.classList.toggle('hidden', !comanda);
    const pushBtn = $('#btn-ativar-push');
    if (pushBtn) pushBtn.classList.toggle('hidden', !comanda);
    const cfgPush = $('#cfg-push-block');
    if (cfgPush) cfgPush.classList.toggle('hidden', !comanda);

    if (btnQr) btnQr.classList.toggle('hidden', !comanda);
    if (cfgQr) cfgQr.classList.toggle('hidden', !comanda);
    const clientes = $('#clientes-admin-section');
    if (clientes) clientes.classList.toggle('hidden', pdv);
    if (!pdv) {
      state.pdvCategoryId = null;
      state.comandaCategoryId = null;
    }
    syncProdutosChrome();
    if (comanda) refreshPendingOrdersBadge();
    else updatePedidosBadge(0);
  }

  function homeView() {
    if (PRAIA_ONLY_MODE) return 'comandas';
    return state.appMode === 'pdv' ? 'vender' : 'comandas';
  }


  /* ---- Product search (name OR code, case-insensitive) ---- */
  function normSearch(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function productMatchesQuery(p, q) {
    if (!q) return true;
    const nq = normSearch(q);
    if (!nq) return true;
    const name = normSearch(p.name);
    const code = normSearch(p.code);
    return name.includes(nq) || (code && code.includes(nq));
  }

  function filterProducts(list, q) {
    return (list || []).filter((p) => productMatchesQuery(p, q));
  }

  function productCodeHtml(p) {
    const c = p && p.code != null ? String(p.code).trim() : '';
    if (!c) return '';
    return `<span class="prod-code">${escapeHtml(c)}</span>`;
  }

  function wireProdSearch(inputId, clearId, onChange) {
    const input = $(inputId);
    const clearBtn = $(clearId);
    if (!input) return;
    let t = null;
    const fire = () => {
      if (clearBtn) clearBtn.classList.toggle('hidden', !input.value);
      onChange(input.value);
    };
    input.addEventListener('input', () => {
      if (t) clearTimeout(t);
      t = setTimeout(fire, 80);
    });
    input.addEventListener('search', fire);
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        fire();
        input.focus();
      });
    }
  }

  function money(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._id);
    toast._id = setTimeout(() => t.classList.add('hidden'), 2200);
  }

  // Versão offline: as chamadas vão para o "servidor" local (IndexedDB), sem rede.
  async function api(path, opts = {}) {
    try {
      return await window.OfflineApi.handle(path, opts);
    } catch (e) {
      if (e && e.status === 401 && !/^\/api\/login/.test(path)) logout(false);
      throw e;
    }
  }

  function showLogin() {
    $('#screen-login').classList.remove('hidden');
    $('#screen-app').classList.add('hidden');
    document.title = 'Minha Comanda';
    stopPoll();
  }

  function showApp() {
    $('#screen-login').classList.add('hidden');
    $('#screen-app').classList.remove('hidden');
    $('#page-title').textContent = state.storeName;
    document.title = state.storeName || 'Minha Comanda';
    try {
      bindPushUi();
      registerSellerServiceWorker().then(() => refreshPushStatusUi()).catch(() => {});
    } catch (_) {
      /* optional */
    }
    const brand = $('#drawer-brand');
    if (brand) brand.textContent = state.storeName;
    const navAdmin = $('#nav-admin');
    if (navAdmin) navAdmin.classList.add('hidden'); // PRAIA_ONLY: no Admin lojas
    if (!PRAIA_ONLY_MODE && state.subscriptionLocked) {
      showSubscriptionGate();
      stopPoll();
      return;
    }
    hideSubscriptionGate();
    updateTrialBanner();
    applyModeChrome();
    navigate(homeView());
    startPoll();
    bindAudioUnlockGestures();
    // Mobile browsers start AudioContext suspended until a tap
    try {
      const ctx = getOrderAudioCtx();
      if (ctx && ctx.state === 'suspended') {
        state.audioNeedsUnlock = true;
        state.audioUnlocked = false;
      }
    } catch (_) {
      /* ignore */
    }
    updateAudioUnlockUi();
  }

  function applySubscriptionFields(data) {
    if (!data) return;
    if (PRAIA_ONLY_MODE) {
      state.subscriptionStatus = 'active';
      state.subscriptionLocked = false;
      state.trialDaysLeft = 0;
      state.daysLeft = Number(data.daysLeft || 3650);
      return;
    }
    state.subscriptionStatus = data.subscriptionStatus || 'active';
    state.subscriptionLocked = !!data.subscriptionLocked;
    state.trialDaysLeft = Number(data.trialDaysLeft || 0);
    state.daysLeft = Number(data.daysLeft || 0);
    if (data.annualPriceLabel) state.annualPriceLabel = data.annualPriceLabel;
  }

  function updateTrialBanner() {
    const el = $('#trial-banner');
    if (!el) return;
    if (PRAIA_ONLY_MODE) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    if (state.subscriptionStatus === 'trial' && !state.subscriptionLocked) {
      const d = state.trialDaysLeft || state.daysLeft || 0;
      el.textContent = `Teste: ${d} dia${d === 1 ? '' : 's'} restante${d === 1 ? '' : 's'}`;
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
      el.textContent = '';
    }
  }

  function hideSubscriptionGate() {
    const gate = $('#screen-subscription');
    if (gate) gate.classList.add('hidden');
  }

  async function showSubscriptionGate() {
    if (PRAIA_ONLY_MODE) {
      hideSubscriptionGate();
      return;
    }
    const gate = $('#screen-subscription');
    if (!gate) return;
    gate.classList.remove('hidden');
    // Keep app shell under gate but stop poll
    stopPoll();
    const msg = $('#sub-gate-msg');
    if (msg) {
      msg.innerHTML =
        'Seu teste de 3 dias acabou. Assinatura Minha Comanda: <strong>R$ 100/ano</strong>. ' +
        'Pague no Pix abaixo e fale com o suporte.';
    }
    const waiting = $('#sub-pix-waiting');
    const qr = $('#sub-pix-qr');
    const amount = $('#sub-pix-amount');
    const payloadEl = $('#sub-pix-payload');
    const copyBtn = $('#btn-sub-copy-pix');
    try {
      const pix = await api('/api/subscription/pix');
      if (!pix.configured || !pix.payload) {
        if (waiting) waiting.classList.remove('hidden');
        if (qr) qr.classList.add('hidden');
        if (amount) amount.classList.add('hidden');
        if (payloadEl) payloadEl.classList.add('hidden');
        if (copyBtn) copyBtn.classList.add('hidden');
      } else {
        if (waiting) waiting.classList.add('hidden');
        if (qr) {
          qr.src = pix.qrDataUrl;
          qr.classList.remove('hidden');
        }
        if (amount) {
          amount.textContent = pix.amountLabel || 'R$ 100,00';
          amount.classList.remove('hidden');
        }
        if (payloadEl) {
          payloadEl.value = pix.payload;
          payloadEl.classList.remove('hidden');
        }
        if (copyBtn) {
          copyBtn.classList.remove('hidden');
          copyBtn.onclick = async () => {
            try {
              await navigator.clipboard.writeText(pix.payload);
              toast('Pix copia e cola copiado!');
            } catch {
              payloadEl.select();
              toast('Selecione e copie o código');
            }
          };
        }
      }
    } catch (ex) {
      if (waiting) {
        waiting.textContent = 'Não foi possível carregar o Pix. Fale com o suporte.';
        waiting.classList.remove('hidden');
      }
    }
  }

  async function refreshSubscriptionStatus() {
    try {
      const me = await api('/api/me');
      applySubscriptionFields(me);
      state.storeName = me.storeName || state.storeName;
      state.isPlatformAdmin = !!me.isPlatformAdmin;
      if (!state.subscriptionLocked) {
        hideSubscriptionGate();
        toast('Assinatura liberada!');
        showApp();
      } else {
        toast('Ainda aguardando liberação. Após o Pix, o suporte libera em breve.');
        showSubscriptionGate();
      }
    } catch (ex) {
      toast(ex.message || 'Falha ao verificar');
    }
  }

  function logout(callApi = true) {
    if (callApi) api('/api/logout', { method: 'POST' }).catch(() => {});
    state.token = '';
    state.isPlatformAdmin = false;
    state.storeId = null;
    state.storeSlug = '';
    state.pendingOrdersCount = 0;
    state.knownPendingIds = [];
    state.unseenNewOrders = 0;
    state.lastNewOrderName = '';
    state.pendingIdsBootstrapped = false;
    state.audioNeedsUnlock = false;
    if (state.titleFlashTimer) {
      clearInterval(state.titleFlashTimer);
      state.titleFlashTimer = null;
    }
    state.businessType = 'praia';
    state.appMode = 'comanda';
    state.pdvCart = {};
    state.categories = [];
    state.pdvCategoryId = null;
    state.produtosFolderId = null;
    state.comandaCategoryId = null;
    state.subscriptionLocked = false;
    state.subscriptionStatus = 'active';
    localStorage.removeItem('pdr_offline_session');
    hideSubscriptionGate();
    const banner = $('#trial-banner');
    if (banner) banner.classList.add('hidden');
    showLogin();
  }

  function openDrawer(open) {
    $('#drawer').classList.toggle('hidden', !open);
  }

  function setTitle(t) {
    $('#page-title').textContent = t;
  }

  function showBack(show) {
    $('#btn-back').classList.toggle('hidden', !show);
  }

  function navigate(view, opts = {}) {
    if (PRAIA_ONLY_MODE && (view === 'vender' || view === 'admin')) view = 'comandas';
    if (view === 'comandas' && state.appMode === 'pdv') view = 'vender';
    if (view === 'vender' && state.appMode !== 'pdv') view = 'comandas';
    state.view = view;
    syncPayFab(view);
    openDrawer(false);
    $$('.view').forEach((v) => v.classList.add('hidden'));
    showBack(false);

    if (view === 'vender') {
      $('#view-vender').classList.remove('hidden');
      setTitle('Vender');
      showBack(false);
      loadPdv();
    } else if (view === 'comandas') {
      $('#view-comandas').classList.remove('hidden');
      setTitle(state.storeName);
      showBack(false);
      loadTabs();
    } else if (view === 'comanda') {
      $('#view-comanda').classList.remove('hidden');
      showBack(true);
      setTitle('Comanda');
      syncPayFab('comanda');
      if (opts.tabId) loadTab(opts.tabId);
    } else if (view === 'produtos') {
      $('#view-produtos').classList.remove('hidden');
      showBack(true);
      setTitle('Produtos');
      if (usesProductFolders()) {
        state.produtosFolderId = null;
      }
      syncProdutosChrome();
      loadProductsAdmin();
    } else if (view === 'pedidos') {
      if (state.appMode !== 'comanda') {
        navigate(homeView());
        return;
      }
      $('#view-pedidos').classList.remove('hidden');
      showBack(true);
      setTitle('Pedidos');
      loadCustomerOrders();
    } else if (view === 'config') {
      $('#view-config').classList.remove('hidden');
      showBack(true);
      setTitle('Configurações');
      loadConfig();
      setTimeout(() => hardenSecretFields(), 0);
    } else if (view === 'admin') {
      if (!state.isPlatformAdmin) {
        navigate(homeView());
        return;
      }
      $('#view-admin').classList.remove('hidden');
      showBack(true);
      setTitle('Admin lojas');
      loadAdminStores();
    }
  }

  /* ---- Auth tabs / modes ---- */
  function setAuthTab(tab) {
    if (PRAIA_ONLY_MODE) tab = 'entrar';
    $$('.auth-tab').forEach((b) => b.classList.toggle('active', b.dataset.authTab === tab));
    $('#panel-entrar').classList.toggle('hidden', tab !== 'entrar');
    const panelCriar = $('#panel-criar');
    if (panelCriar) panelCriar.classList.toggle('hidden', PRAIA_ONLY_MODE || tab !== 'criar');
    $('#login-error').classList.add('hidden');
    const re = $('#register-error');
    if (re) re.classList.add('hidden');
  }
  $$('.auth-tab').forEach((btn) => {
    btn.addEventListener('click', () => setAuthTab(btn.dataset.authTab));
  });

  function setLoginMode(mode) {
    state.loginMode = mode;
    $$('[data-login-mode]').forEach((c) => c.classList.toggle('active', c.dataset.loginMode === mode));
    $('#form-login-senha').classList.toggle('hidden', mode !== 'senha');
    $('#form-login-pin').classList.toggle('hidden', mode !== 'pin');
    $('#login-error').classList.add('hidden');
  }
  $$('[data-login-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setLoginMode(btn.dataset.loginMode));
  });

  function applyAuthSuccess(data) {
    state.token = data.token;
    state.storeName = data.storeName || 'Minha Loja';
    state.storeId = data.storeId || null;
    state.storeSlug = data.storeSlug || '';
    state.isPlatformAdmin = !!data.isPlatformAdmin;
    state.paymentProvider = data.paymentProvider || 'none';
    state.paymentKeysConfigured = !!data.paymentKeysConfigured;
    state.paymentDevices = Array.isArray(data.paymentDevices) ? data.paymentDevices : [];
    applySubscriptionFields(data);
    applyBusinessTypeFields(data);
    if (PRAIA_ONLY_MODE) {
      state.appMode = 'comanda';
      state.businessType = 'praia';
      state.subscriptionLocked = false;
      state.subscriptionStatus = 'active';
      state.isPlatformAdmin = false; // hide Admin lojas even for platform email
    }
    localStorage.setItem('pdr_offline_session', '1');
    showApp();
    readAbrirComandaFromUrl();
    tryOpenPendingAbrirComanda();
  }

  /* ---- Forgot PIN (ask store email) ---- */
  function openForgotPinModal() {
    const card = $('#modal-card');
    card.innerHTML = `
      <h2>Recuperar PIN</h2>
      <p class="forgot-step-hint" id="forgot-hint">Informe o e-mail da loja. Enviaremos um código de 6 dígitos para o e-mail de recuperação.</p>
      <div id="forgot-step-request">
        <label for="forgot-email">E-mail da loja</label>
        <input id="forgot-email" class="forgot-field" name="recovery-email" type="email" autocomplete="off" placeholder="dono@email.com" style="letter-spacing:normal;text-align:left" />
        <div class="modal-actions" style="flex-direction:column">
          <button class="btn btn-primary" id="btn-send-code">Enviar código por e-mail</button>
          <button class="btn btn-ghost" data-close>Cancelar</button>
        </div>
        <p id="forgot-err" class="error hidden"></p>
        <p id="forgot-ok" class="ok hidden"></p>
      </div>
      <div id="forgot-step-reset" class="hidden">
        <label for="forgot-code">Código (6 dígitos)</label>
        <input id="forgot-code" class="forgot-field" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="••••••" />
        <label for="forgot-new-pin">Novo PIN</label>
        <input id="forgot-new-pin" class="forgot-field secret-field" name="cfg-pin-reset" type="text" inputmode="numeric" maxlength="12" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" placeholder="••••" />
        <div class="numpad" id="forgot-numpad" data-target="forgot-code">
          <button type="button" data-n="1">1</button>
          <button type="button" data-n="2">2</button>
          <button type="button" data-n="3">3</button>
          <button type="button" data-n="4">4</button>
          <button type="button" data-n="5">5</button>
          <button type="button" data-n="6">6</button>
          <button type="button" data-n="7">7</button>
          <button type="button" data-n="8">8</button>
          <button type="button" data-n="9">9</button>
          <button type="button" data-n="clear">C</button>
          <button type="button" data-n="0">0</button>
          <button type="button" data-n="del">⌫</button>
        </div>
        <p class="forgot-step-hint">Toque no campo e use o teclado numérico. Código: máx. 6 · PIN: mín. 4.</p>
        <div class="modal-actions" style="flex-direction:column">
          <button class="btn btn-success" id="btn-reset-pin">Redefinir PIN</button>
          <button class="btn btn-ghost" id="btn-forgot-back">Voltar</button>
        </div>
        <p id="forgot-reset-err" class="error hidden"></p>
      </div>
    `;
    openModal();

    const prefill =
      ($('#login-email') && $('#login-email').value) ||
      ($('#pin-email') && $('#pin-email').value) ||
      '';
    if (prefill) $('#forgot-email').value = prefill;

    const err = () => $('#forgot-err');
    const ok = () => $('#forgot-ok');
    let forgotEmail = '';

    $('#btn-send-code').onclick = async () => {
      err().classList.add('hidden');
      ok().classList.add('hidden');
      forgotEmail = ($('#forgot-email').value || '').trim();
      if (!forgotEmail || !forgotEmail.includes('@')) {
        err().textContent = 'Informe o e-mail da loja';
        err().classList.remove('hidden');
        return;
      }
      const btn = $('#btn-send-code');
      btn.disabled = true;
      btn.textContent = 'Enviando…';
      try {
        const data = await api('/api/forgot-pin', {
          method: 'POST',
          body: JSON.stringify({ email: forgotEmail }),
        });
        ok().textContent = data.message || 'Código enviado!';
        ok().classList.remove('hidden');
        $('#forgot-hint').textContent = 'Digite o código recebido e escolha um novo PIN numérico.';
        $('#forgot-step-request').classList.add('hidden');
        $('#forgot-step-reset').classList.remove('hidden');
        $('#forgot-code').focus();
      } catch (ex) {
        err().textContent = ex.message || 'Falha ao enviar';
        err().classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Enviar código por e-mail';
      }
    };

    $('#btn-forgot-back').onclick = () => {
      $('#forgot-step-reset').classList.add('hidden');
      $('#forgot-step-request').classList.remove('hidden');
    };

    let numTarget = 'forgot-code';
    $('#forgot-code').addEventListener('focus', () => { numTarget = 'forgot-code'; });
    $('#forgot-new-pin').addEventListener('focus', () => { numTarget = 'forgot-new-pin'; });
    $('#forgot-numpad').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-n]');
      if (!btn) return;
      const input = $('#' + numTarget);
      if (!input) return;
      const n = btn.dataset.n;
      const maxLen = numTarget === 'forgot-code' ? 6 : 12;
      if (n === 'clear') input.value = '';
      else if (n === 'del') input.value = input.value.slice(0, -1);
      else if (input.value.length < maxLen) input.value += n;
    });

    $('#btn-reset-pin').onclick = async () => {
      const rerr = $('#forgot-reset-err');
      rerr.classList.add('hidden');
      const code = $('#forgot-code').value.trim();
      const newPin = $('#forgot-new-pin').value;
      if (!forgotEmail) forgotEmail = ($('#forgot-email').value || '').trim();
      if (!/^\d{6}$/.test(code)) {
        rerr.textContent = 'Informe o código de 6 dígitos';
        rerr.classList.remove('hidden');
        return;
      }
      if (!/^\d{4,}$/.test(newPin)) {
        rerr.textContent = 'Novo PIN deve ter ao menos 4 dígitos numéricos';
        rerr.classList.remove('hidden');
        return;
      }
      const btn = $('#btn-reset-pin');
      btn.disabled = true;
      try {
        await api('/api/reset-pin', {
          method: 'POST',
          body: JSON.stringify({ email: forgotEmail, code, newPin }),
        });
        closeModal();
        toast('PIN redefinido! Entre com o e-mail e o novo PIN.');
        setAuthTab('entrar');
        setLoginMode('pin');
        if ($('#pin-email')) $('#pin-email').value = forgotEmail;
        if ($('#pin')) { $('#pin').value = ''; $('#pin').focus(); }
      } catch (ex) {
        rerr.textContent = ex.message || 'Falha ao redefinir';
        rerr.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    };
  }

  if ($('#btn-forgot-pin')) $('#btn-forgot-pin').addEventListener('click', () => openForgotPinModal());
  const btnForgotCfg = $('#btn-forgot-pin-cfg');
  if (btnForgotCfg) btnForgotCfg.addEventListener('click', () => openForgotPinModal());

  /* ---- Login / Register ---- */
  if ($('#form-login-senha')) $('#form-login-senha').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#login-email').value.trim();
    const password = $('#login-password').value;
    const err = $('#login-error');
    err.classList.add('hidden');
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      $('#login-password').value = '';
      applyAuthSuccess(data);
    } catch (ex) {
      err.textContent = ex.message || 'Falha ao entrar';
      err.classList.remove('hidden');
    }
  });

  $('#form-login-pin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('#pin').value;
    const err = $('#login-error');
    err.classList.add('hidden');
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      $('#pin').value = '';
      applyAuthSuccess(data);
    } catch (ex) {
      err.textContent = ex.message || 'PIN incorreto';
      err.classList.remove('hidden');
    }
  });

  const formRegister = $('#form-register');
  if (formRegister) formRegister.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (PRAIA_ONLY_MODE) {
      const err = $('#register-error');
      if (err) {
        err.textContent = 'Cadastro desativado. Este servidor é só Point do Romilson.';
        err.classList.remove('hidden');
      }
      return;
    }
    const email = $('#reg-email').value.trim();
    const password = $('#reg-password').value;
    const storeName = $('#reg-store-name').value.trim();
    const bizEl = document.querySelector('input[name="reg-business-type"]:checked');
    const businessType = (bizEl && bizEl.value) || 'praia';
    const err = $('#register-error');
    err.classList.add('hidden');
    try {
      const data = await api('/api/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, storeName, businessType }),
      });
      toast('Conta criada');
      applyAuthSuccess(data);
    } catch (ex) {
      err.textContent = ex.message || 'Falha ao criar conta';
      err.classList.remove('hidden');
    }
  });

  $('#btn-logout').addEventListener('click', () => logout(true));
  $('#btn-menu').addEventListener('click', () => openDrawer(true));
  $('#drawer-backdrop').addEventListener('click', () => openDrawer(false));
  $$('.drawer-item[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
  $('#btn-back').addEventListener('click', () => {
    if (state.view === 'produtos' && usesProductFolders() && state.produtosFolderId != null) {
      openProdutosFolder(null);
      return;
    }
    navigate(homeView());
  });

  /* ---- Tabs list ---- */
  $$('.chip[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $$('.chip[data-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.filter = chip.dataset.filter;
      loadTabs();
    });
  });

  async function loadTabs() {
    try {
      const tabs = await api(`/api/tabs?status=${state.filter}`);
      state.tabs = tabs;
      renderTabs();
    } catch (e) {
      console.error(e);
    }
  }

  function renderTabs() {
    const list = $('#lista-comandas');
    const empty = $('#comandas-empty');
    list.innerHTML = '';
    if (!state.tabs.length) {
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    for (const t of state.tabs) {
      const el = document.createElement('div');
      el.className = 'card';
      const closedActions =
        t.status === 'closed'
          ? `<button type="button" class="btn btn-ghost btn-excluir-historico" data-tab-id="${t.id}" style="margin-top:8px;color:var(--danger);font-size:0.85rem;padding:6px 10px">Excluir do histórico</button>`
          : '';
      el.innerHTML = `
        <div>
          <h3>${escapeHtml(t.client_name)}</h3>
          <p class="meta">${t.status === 'open' ? 'Aberta' : 'Fechada'} · ${fmtDate(t.opened_at)}</p>
          ${closedActions}
        </div>
        <div style="text-align:right">
          <div class="price">${money(t.total)}</div>
          ${t.status === 'open' && Number(t.paid) > 0 ? `<p class="meta" style="margin:2px 0 0">resta ${money(t.remaining != null ? t.remaining : Math.max(0, Number(t.total) - Number(t.paid)))}</p>` : ''}
          <span class="badge ${t.status === 'closed' ? 'closed' : ''}">${t.status === 'open' ? 'Aberta' : 'Fechada'}</span>
        </div>`;
      el.addEventListener('click', (ev) => {
        if (ev.target.closest('.btn-excluir-historico')) return;
        navigate('comanda', { tabId: t.id });
      });
      const delBtn = el.querySelector('.btn-excluir-historico');
      if (delBtn) {
        delBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          excluirDoHistorico(Number(delBtn.dataset.tabId), t.client_name);
        });
      }
      list.appendChild(el);
    }
  }

  $('#btn-nova-comanda').addEventListener('click', () => openNewTabModal());

  function openNewTabModal() {
    const card = $('#modal-card');
    card.innerHTML = `
      <h2>Nova comanda</h2>
      <label style="font-weight:700;display:block;margin-bottom:6px">Nome do cliente</label>
      <input id="novo-cliente-nome" name="client-display-name" type="text" placeholder="Ex: João" autocomplete="off" autocorrect="off" style="width:100%;min-height:52px;font-size:1.2rem;padding:10px;border:2px solid var(--border);border-radius:10px" autofocus />
      <div class="modal-actions">
        <button class="btn btn-ghost" data-close>Cancelar</button>
        <button class="btn btn-primary" id="confirm-nova">Abrir</button>
      </div>`;
    openModal();
    $('#confirm-nova').onclick = async () => {
      const name = $('#novo-cliente-nome').value.trim();
      if (!name) return toast('Informe o nome');
      try {
        const tab = await api('/api/tabs', {
          method: 'POST',
          body: JSON.stringify({ client_name: name }),
        });
        closeModal();
        navigate('comanda', { tabId: tab.id });
      } catch (e) {
        toast(e.message);
      }
    };
    setTimeout(() => $('#novo-cliente-nome')?.focus(), 100);
  }

  /* ---- Comanda category strip (beach folders) ---- */
  function ensureComandaCatStripDelegation() {
    const strip = $('#comanda-cat-strip');
    if (!strip || strip.dataset.catDelegBound === '1') return;
    strip.dataset.catDelegBound = '1';
    strip.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cat-id]');
      if (!chip || !strip.contains(chip)) return;
      const raw = chip.getAttribute('data-cat-id');
      state.comandaCategoryId = raw === '' || raw == null ? null : Number(raw);
      renderComandaCatStrip();
      if (state.currentTab) renderTab();
    });
  }

  function renderComandaCatStrip() {
    const strip = $('#comanda-cat-strip');
    if (!strip) return;
    ensureComandaCatStripDelegation();
    const cats = state.categories || [];
    if (!cats.length) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }
    strip.classList.remove('hidden');
    strip.innerHTML = '';
    const addChip = (id, icon, label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active =
        (id == null && state.comandaCategoryId == null) ||
        (id != null && Number(state.comandaCategoryId) === Number(id));
      btn.className = 'pdv-cat-chip' + (active ? ' active' : '');
      btn.dataset.catId = id == null ? '' : String(id);
      btn.innerHTML = `<span class="pdv-cat-icon">${iconHtml(icon, 'pdv-cat-img')}</span><span>${escapeHtml(label)}</span>`;
      strip.appendChild(btn);
    };
    addChip(null, '🏖️', 'Todos');
    for (const c of cats) {
      addChip(c.id, c.icon || '📦', c.name);
    }
  }

  /* ---- Tab detail ---- */
  async function loadTab(id) {
    try {
      const [tab, products, categories] = await Promise.all([
        api(`/api/tabs/${id}`),
        api('/api/products'),
        api('/api/categories').catch(() => state.categories || []),
      ]);
      state.currentTab = tab;
      state.products = products;
      state.categories = categories || [];
      renderComandaCatStrip();
      renderTab();
    } catch (e) {
      toast(e.message);
      navigate('comandas');
    }
  }

  function renderTab() {
    const t = state.currentTab;
    if (!t) return;
    $('#comanda-cliente').textContent = t.client_name;
    const badge = $('#comanda-status');
    badge.textContent = t.status === 'open' ? 'Aberta' : 'Fechada';
    badge.className = 'badge' + (t.status === 'closed' ? ' closed' : '');

    const itemsEl = $('#comanda-itens');
    if (!t.items || !t.items.length) {
      itemsEl.innerHTML = '<p style="color:#888;text-align:center;padding:8px">Nenhum item ainda</p>';
    } else {
      itemsEl.innerHTML = t.items
        .map((i) => {
          let label;
          if (orderItemCategory(i) || / · /.test(String(i.product_name || ''))) {
            label = orderItemLabelHtml(i);
          } else {
            const prod = (state.products || []).find((p) => Number(p.id) === Number(i.product_id));
            label = prod ? productLabelHtml(prod, { chip: true }) : escapeHtml(i.product_name);
          }
          return `
        <div class="receipt-line">
          <span class="receipt-item-label">${label}</span>
          <span class="qty">${i.qty}× ${money(i.unit_price)}</span>
          <span>${money(i.qty * i.unit_price)}</span>
        </div>`;
        })
        .join('');
    }
    const includeTip = Number(t.include_tip) === 1;
    const chk = $('#chk-include-tip');
    if (chk) {
      chk.checked = includeTip;
      chk.disabled = t.status !== 'open';
    }
    const breakdown = $('#comanda-breakdown');
    if (includeTip) {
      breakdown.classList.remove('hidden');
      $('#comanda-subtotal').textContent = money(t.subtotal != null ? t.subtotal : t.total);
      $('#comanda-tip').textContent = money(t.tip != null ? t.tip : 0);
    } else {
      breakdown.classList.add('hidden');
    }
    $('#comanda-total').textContent = money(t.total);
    const paidAmt = Number(t.paid) || 0;
    const remAmt = t.remaining != null ? Number(t.remaining) : Math.max(0, Math.round((Number(t.total) - paidAmt) * 100) / 100);
    const payProg = $('#comanda-pay-progress');
    if (payProg) {
      const showProg = paidAmt > 0 || (t.status === 'open' && remAmt < Number(t.total));
      payProg.classList.toggle('hidden', !showProg);
      const paidEl = $('#comanda-paid');
      const remEl = $('#comanda-remaining');
      if (paidEl) paidEl.textContent = money(paidAmt);
      if (remEl) remEl.textContent = money(remAmt);
    }
    syncPayProgressUI(t);

    const grid = $('#produtos-rapidos');
    grid.innerHTML = '';
    const qtyMap = {};
    (t.items || []).forEach((i) => { qtyMap[i.product_id] = i.qty; });

    const closed = t.status !== 'open';
    const q = ($('#comanda-prod-search') && $('#comanda-prod-search').value) || '';
    const byCat =
      state.comandaCategoryId == null
        ? state.products || []
        : productsInFolder(state.comandaCategoryId, state.products || []);
    const filtered = filterProducts(byCat, q);
    const searchEmpty = $('#comanda-search-empty');
    if (searchEmpty) {
      searchEmpty.classList.toggle('hidden', !(q && filtered.length === 0 && byCat.length > 0));
    }
    for (const p of filtered) {
      const qty = qtyMap[p.id] || 0;
      const row = document.createElement('div');
      row.className = 'prod-row';
      row.innerHTML = `
        <div class="prod-row-top">
          <div class="prod-row-name">
            ${productThumbHtml(p, 'prod-thumb prod-thumb--sm')}
            <strong>${(state.comandaCategoryId == null || ($('#comanda-prod-search') && $('#comanda-prod-search').value.trim())) ? productLabelHtml(p, { chip: true }) : escapeHtml(p.name)}${productCodeHtml(p)}${qty ? `<span class="prod-qty-badge">${qty}</span>` : ''}</strong>
          </div>
          <span>${money(p.price)}</span>
        </div>
        <div class="prod-btns">
          <button class="btn-minus" data-pid="${p.id}" data-d="-1" ${closed ? 'disabled' : ''}>−1</button>
          <button class="btn-plus1" data-pid="${p.id}" data-d="1" ${closed ? 'disabled' : ''}>+1</button>
          <button class="btn-plus2" data-pid="${p.id}" data-d="2" ${closed ? 'disabled' : ''}>+2</button>
        </div>`;
      grid.appendChild(row);
    }

    $$('.prod-btns button', grid).forEach((btn) => {
      btn.addEventListener('click', () => addItem(Number(btn.dataset.pid), Number(btn.dataset.d)));
    });

    if ($('#btn-marcar-pago')) {
      $('#btn-marcar-pago').disabled = closed;
      $('#btn-marcar-pago').style.opacity = closed ? '0.5' : '1';
    }
    const fecharBtn = $('#btn-fechar-comanda');
    if (fecharBtn) {
      fecharBtn.classList.toggle('hidden', closed);
    }
    const closeRow = document.querySelector('.offline-close-row');
    if (closeRow) closeRow.classList.toggle('hidden', closed);
    syncPayFab(state.view);
    const regBtn = $('#btn-register-payment');
    if (regBtn) {
      regBtn.disabled = closed;
      regBtn.style.opacity = closed ? '0.5' : '1';
    }
    const amtInput = $('#partial-pay-amount');
    if (amtInput) amtInput.disabled = closed;
    const histBtn = $('#btn-excluir-historico');
    if (histBtn) {
      histBtn.classList.toggle('hidden', !closed);
    }
    updateMachinePayBar();
  }

  async function addItem(productId, delta) {
    if (!state.currentTab || state.currentTab.status !== 'open') return;
    try {
      const tab = await api(`/api/tabs/${state.currentTab.id}/items`, {
        method: 'POST',
        body: JSON.stringify({ product_id: productId, delta }),
      });
      state.currentTab = tab;
      renderTab();
    } catch (e) {
      toast(e.message);
    }
  }

  function formatWhen(iso) {
    try {
      const d = iso ? new Date(iso) : new Date();
      return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    } catch {
      return '';
    }
  }

  function buildCupomCanvas(t) {
    const W = 360;
    const pad = 20;
    const lineH = 22;
    const items = t.items || [];
    const headerLines = 6;
    const tipLines = Number(t.include_tip) === 1 ? 2 : 0;
    const footerLines = t.status === 'paid' ? 5 : 4;
    const H = pad * 2 + (headerLines + items.length + tipLines + footerLines) * lineH + 40;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = Math.max(H, 280);
    const ctx = canvas.getContext('2d');

    // paper background
    ctx.fillStyle = '#f7f3e8';
    ctx.fillRect(0, 0, W, canvas.height);
    // subtle edge
    ctx.strokeStyle = '#d9d0b8';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, W - 2, canvas.height - 2);

    let y = pad + 8;
    ctx.fillStyle = '#1a1a1a';
    ctx.textAlign = 'center';
    ctx.font = 'bold 20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillText(state.storeName || 'Minha Loja', W / 2, y);
    y += lineH;
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = '#444';
    ctx.fillText('CUPOM DIGITAL', W / 2, y);
    y += lineH;
    ctx.fillText(formatWhen(t.updated_at || t.created_at), W / 2, y);
    y += lineH + 4;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#1a1a1a';
    ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const dash = '-'.repeat(36);
    ctx.fillText(dash, pad, y);
    y += lineH;
    ctx.font = 'bold 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillText('Cliente: ' + (t.client_name || ''), pad, y);
    y += lineH;
    ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillText(dash, pad, y);
    y += lineH;

    items.forEach((i) => {
      const left = `${i.qty}x ${i.product_name}`;
      const right = money(i.qty * i.unit_price);
      ctx.fillText(left.slice(0, 24), pad, y);
      ctx.textAlign = 'right';
      ctx.fillText(right, W - pad, y);
      ctx.textAlign = 'left';
      y += lineH;
    });

    ctx.fillText(dash, pad, y);
    y += lineH + 2;
    const includeTip = Number(t.include_tip) === 1;
    if (includeTip) {
      const sub = t.subtotal != null ? t.subtotal : Number(t.total) / 1.1;
      const tip = t.tip != null ? t.tip : Number(t.total) - sub;
      ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillText('Subtotal', pad, y);
      ctx.textAlign = 'right';
      ctx.fillText(money(sub), W - pad, y);
      ctx.textAlign = 'left';
      y += lineH;
      ctx.fillText('10% serviço', pad, y);
      ctx.textAlign = 'right';
      ctx.fillText(money(tip), W - pad, y);
      ctx.textAlign = 'left';
      y += lineH + 2;
    }
    ctx.font = 'bold 18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillText('TOTAL', pad, y);
    ctx.textAlign = 'right';
    ctx.fillText(money(t.total), W - pad, y);
    ctx.textAlign = 'left';
    y += lineH + 8;

    if (t.status === 'paid') {
      ctx.font = 'bold 16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillStyle = '#0a7a32';
      ctx.textAlign = 'center';
      ctx.fillText('*** PAGO ***', W / 2, y);
      y += lineH;
      ctx.fillStyle = '#1a1a1a';
    }

    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#555';
    ctx.fillText('Obrigado e volte sempre!', W / 2, y);
    y += lineH;
    // perforated look
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#bdb59a';
    ctx.beginPath();
    ctx.moveTo(pad, canvas.height - 12);
    ctx.lineTo(W - pad, canvas.height - 12);
    ctx.stroke();

    return canvas;
  }

  async function canvasToFile(canvas, filename) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return new File([blob], filename, { type: 'image/png' });
  }

  if ($('#btn-whatsapp')) $('#btn-whatsapp').addEventListener('click', async () => {
    const t = state.currentTab;
    if (!t) return;
    const canvas = buildCupomCanvas(t);
    const dataUrl = canvas.toDataURL('image/png');
    const fileName = `cupom-${(t.client_name || 'comanda').replace(/\s+/g, '-')}.png`;
    const card = $('#modal-card');
    card.innerHTML = `
      <h2>Cupom digital</h2>
      <div style="display:flex;justify-content:center;background:#e8e2d4;padding:12px;border-radius:12px;margin:8px 0 12px">
        <img id="cupom-preview" src="${dataUrl}" alt="Cupom" style="width:100%;max-width:280px;box-shadow:0 8px 24px rgba(0,0,0,.18);border-radius:4px;background:#f7f3e8" />
      </div>
      <div class="modal-actions" style="flex-direction:column">
        <button class="btn btn-whatsapp" id="btn-share-cupom">Compartilhar no WhatsApp</button>
        <a class="btn btn-primary" id="btn-download-cupom" download="${fileName}" href="${dataUrl}">Baixar cupom (imagem)</a>
        <button class="btn btn-ghost" data-close>Fechar</button>
      </div>
      <p class="hint">Se não tiver HTTPS, o celular baixa a imagem e abre o WhatsApp — é só anexar a foto (📎).</p>`;
    openModal();

    const canShareFile =
      window.isSecureContext &&
      navigator.canShare &&
      (() => {
        try {
          return navigator.canShare({
            files: [new File([new Blob(['x'], { type: 'image/png' })], 't.png', { type: 'image/png' })],
          });
        } catch {
          return false;
        }
      })();

    const shareBtn = $('#btn-share-cupom');
    if (!canShareFile) {
      shareBtn.textContent = 'Baixar cupom e abrir WhatsApp';
    }

    shareBtn.onclick = async () => {
      try {
        const file = await canvasToFile(canvas, fileName);
        if (canShareFile) {
          await navigator.share({
            files: [file],
            title: state.storeName || 'Cupom',
            text: `Cupom — ${t.client_name} — ${money(t.total)}`,
          });
          return;
        }
        // HTTP (sem HTTPS): navegador não deixa anexar arquivo no share
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        const waText = `Cupom ${state.storeName || ''} — ${t.client_name} — ${money(t.total)}\n(Anexe a imagem do cupom que acabou de baixar)`;
        window.open(`https://wa.me/?text=${encodeURIComponent(waText)}`, '_blank');
        toast('Cupom baixado. No WhatsApp: 📎 anexar a imagem');
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        toast('Use o botão Baixar cupom e anexe a foto no Zap');
      }
    };
  });

  if ($('#btn-pix')) $('#btn-pix').addEventListener('click', async () => {
    const t = state.currentTab;
    if (!t) return;
    try {
      const pix = await api(`/api/tabs/${t.id}/pix`);
      const card = $('#modal-card');
      card.innerHTML = `
        <h2>PIX — ${escapeHtml(t.client_name)}</h2>
        <div class="pix-box">
          <div class="pix-amount">${money(pix.amount)}</div>
          <img src="${pix.qrDataUrl}" alt="QR Code PIX" />
          <p style="margin:8px 0;color:var(--muted);font-size:0.9rem">Escaneie o QR ou copie o código</p>
          <div class="pix-code">${escapeHtml(pix.payload)}</div>
        </div>
        <div class="modal-actions" style="flex-direction:column">
          <button class="btn btn-pix" id="btn-copy-pix">Copiar código PIX</button>
          <button class="btn btn-success" id="btn-pago-modal" ${t.status !== 'open' ? 'disabled' : ''}>Marcar como pago</button>
          <button class="btn btn-ghost" data-close>Fechar</button>
        </div>
        <p class="hint">Confirme o pagamento manualmente após o cliente pagar. Webhook Mercado Pago pode ser ligado depois.</p>`;
      openModal();
      $('#btn-copy-pix').onclick = async () => {
        try {
          await navigator.clipboard.writeText(pix.payload);
          toast('Código PIX copiado!');
        } catch {
          toast('Falha ao copiar');
        }
      };
      $('#btn-pago-modal').onclick = () => marcarPago();
    } catch (e) {
      toast(e.message);
      if (/chave PIX/i.test(e.message)) navigate('config');
    }
  });

  if ($('#btn-marcar-pago')) $('#btn-marcar-pago').addEventListener('click', () => marcarPago());
  const btnExcluirHist = $('#btn-excluir-historico');
  if (btnExcluirHist) {
    btnExcluirHist.addEventListener('click', () => {
      if (!state.currentTab || state.currentTab.status !== 'closed') return;
      excluirDoHistorico(state.currentTab.id, state.currentTab.client_name);
    });
  }

  const methodChips = $('#pay-method-chips');
  if (methodChips) {
    methodChips.addEventListener('click', (e) => {
      const chip = e.target.closest('.pay-method-chip');
      if (!chip) return;
      methodChips.querySelectorAll('.pay-method-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
    });
  }
  const btnRegPay = $('#btn-register-payment');
  if (btnRegPay) {
    btnRegPay.addEventListener('click', () => registrarPagamentoParcial());
  }

  if ($('#cfg-payment-provider')) {
    $('#cfg-payment-provider').addEventListener('change', updatePaymentProviderFields);
  }
  const payFab = $('#btn-pay-fab');
  if (payFab) {
    payFab.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPaySheet();
    });
  }
  const payClose = $('#btn-pay-sheet-close');
  if (payClose) {
    payClose.addEventListener('click', (e) => {
      e.preventDefault();
      closePaySheet();
    });
  }
  const payBackdrop = $('#pay-sheet-backdrop');
  if (payBackdrop) {
    payBackdrop.addEventListener('click', () => closePaySheet());
  }

  if ($('#btn-charge-credit')) {
    $('#btn-charge-credit').addEventListener('click', () => chargeMachine('credit'));
  }
  if ($('#btn-charge-debit')) {
    $('#btn-charge-debit').addEventListener('click', () => chargeMachine('debit'));
  }
  if ($('#btn-charge-pix-machine')) {
    $('#btn-charge-pix-machine').addEventListener('click', () => chargeMachine('pix'));
  }

  /* ---- Fechar comanda (sem pagamento) ---- */
  if ($('#btn-fechar-comanda')) {
    $('#btn-fechar-comanda').addEventListener('click', async () => {
      const t = state.currentTab;
      if (!t || t.status !== 'open') return;
      if (!(await askConfirm(`Fechar a comanda de ${t.client_name}?\nTotal: ${money(t.total)}\n\nEla vai para Fechadas e o total entra no faturamento.`, {
        title: 'Fechar comanda',
        confirmLabel: 'Fechar',
        cancelLabel: 'Cancelar',
      }))) return;
      try {
        const tab = await api(`/api/tabs/${t.id}/close`, { method: 'POST', body: '{}' });
        state.currentTab = tab;
        renderTab();
        toast('Comanda fechada!');
      } catch (e) {
        toast(e.message);
      }
    });
  }

  /* ---- Backup ---- */
  if ($('#btn-backup-export')) {
    $('#btn-backup-export').addEventListener('click', async () => {
      try {
        const data = await api('/api/backup');
        const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
        const a = document.createElement('a');
        const d = new Date().toISOString().slice(0, 10);
        a.href = URL.createObjectURL(blob);
        a.download = `comanda-offline-backup-${d}.json`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
        const m = $('#backup-msg'); if (m) m.textContent = 'Backup gerado.';
      } catch (e) { toast(e.message); }
    });
  }
  if ($('#btn-backup-import')) {
    $('#btn-backup-import').addEventListener('click', () => $('#backup-file').click());
    $('#backup-file').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!(await askConfirm('Restaurar este backup? Os dados atuais deste aparelho serão substituídos.', { title: 'Restaurar backup', confirmLabel: 'Restaurar', cancelLabel: 'Cancelar', danger: true }))) return;
        await api('/api/backup', { method: 'POST', body: JSON.stringify(data) });
        toast('Backup restaurado');
        navigate('comandas');
      } catch (err) {
        toast(err.message || 'Arquivo inválido');
      }
    });
  }

  $('#chk-include-tip').addEventListener('change', async (e) => {
    const t = state.currentTab;
    if (!t || t.status !== 'open') {
      e.target.checked = Number(t?.include_tip) === 1;
      return;
    }
    const include_tip = e.target.checked;
    try {
      const tab = await api(`/api/tabs/${t.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ include_tip }),
      });
      state.currentTab = tab;
      renderTab();
      toast(include_tip ? '10% incluído' : '10% removido');
    } catch (ex) {
      e.target.checked = !include_tip;
      toast(ex.message);
    }
  });

  function tabRemaining(t) {
    if (!t) return 0;
    if (t.remaining != null) return Math.max(0, Number(t.remaining) || 0);
    const paid = Number(t.paid) || 0;
    return Math.max(0, Math.round((Number(t.total) - paid) * 100) / 100);
  }

  const PAY_METHOD_LABELS = {
    pix: 'Pix',
    cash: 'Dinheiro',
    credit: 'Crédito',
    debit: 'Débito',
    other: 'Outro',
  };

  function selectedPayMethod() {
    const active = document.querySelector('#pay-method-chips .pay-method-chip.active');
    return (active && active.dataset.method) || 'pix';
  }

  function syncPayProgressUI(t) {
    const tab = t || state.currentTab;
    if (!tab) return;
    const paid = Number(tab.paid) || 0;
    const remaining = tabRemaining(tab);
    const totalEl = $('#pay-total');
    const paidEl = $('#pay-paid');
    const remEl = $('#pay-remaining');
    if (totalEl) totalEl.textContent = money(tab.total);
    if (paidEl) paidEl.textContent = money(paid);
    if (remEl) remEl.textContent = money(remaining);
    const list = $('#pay-payments-list');
    if (list) {
      const payments = Array.isArray(tab.payments) ? tab.payments : [];
      if (!payments.length) {
        list.innerHTML = '';
        list.classList.add('hidden');
      } else {
        list.classList.remove('hidden');
        list.innerHTML = payments
          .slice(0, 8)
          .map((p) => {
            const label = PAY_METHOD_LABELS[p.method] || p.method || '—';
            let when = '';
            try {
              when = p.created_at
                ? new Date(p.created_at.includes('T') ? p.created_at : p.created_at + 'Z').toLocaleTimeString('pt-BR', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : '';
            } catch (_) {}
            return `<div class="pay-payment-line"><span>${escapeHtml(label)}${when ? ' · ' + when : ''}</span><strong>${money(p.amount)}</strong></div>`;
          })
          .join('');
      }
    }
    const amtInput = $('#partial-pay-amount');
    if (amtInput && document.activeElement !== amtInput) {
      amtInput.value = remaining > 0 ? remaining.toFixed(2) : '';
      amtInput.max = remaining > 0 ? String(remaining) : '';
    }
    const partialBox = $('#partial-pay-box');
    if (partialBox) {
      partialBox.classList.toggle('hidden', tab.status !== 'open');
    }
  }

  async function registrarPagamentoParcial() {
    const t = state.currentTab;
    if (!t || t.status !== 'open') return;
    const remaining = tabRemaining(t);
    if (!(remaining > 0)) {
      toast('Nada restante nesta comanda');
      return;
    }
    const raw = ($('#partial-pay-amount') && $('#partial-pay-amount').value) || '';
    const amount = Math.round(Number(String(raw).replace(',', '.')) * 100) / 100;
    if (!(amount > 0)) {
      toast('Informe um valor maior que zero');
      return;
    }
    if (amount > remaining + 0.009) {
      toast(`Valor acima do restante (${money(remaining)})`);
      return;
    }
    const method = selectedPayMethod();
    const label = PAY_METHOD_LABELS[method] || method;
    if (!(await askConfirm(`Registrar ${money(amount)} via ${label}?\nRestante depois: ${money(Math.max(0, Math.round((remaining - amount) * 100) / 100))}`, {
      title: 'Registrar pagamento',
      confirmLabel: 'Confirmar',
      cancelLabel: 'Cancelar',
    }))) return;
    try {
      const tab = await api(`/api/tabs/${t.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount, method }),
      });
      state.currentTab = tab;
      renderTab();
      if (tab.status !== 'open') {
        closePaySheet();
        toast('Comanda quitada!');
      } else {
        toast(`Pagamento de ${money(amount)} registrado`);
        syncPayProgressUI(tab);
      }
    } catch (e) {
      toast(e.message);
    }
  }

  async function marcarPago() {
    const t = state.currentTab;
    if (!t || t.status !== 'open') return;
    const remaining = tabRemaining(t);
    const method = selectedPayMethod();
    const label = PAY_METHOD_LABELS[method] || method;
    if (!(await askConfirm(`Confirmar pagamento de ${money(remaining)} (${label}) — ${t.client_name}?`, {
      title: 'Marcar como pago',
      confirmLabel: 'Sim',
      cancelLabel: 'Não',
    }))) return;
    try {
      const tab = await api(`/api/tabs/${t.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ method }),
      });
      state.currentTab = tab;
      closeModal();
      closePaySheet();
      renderTab();
      toast('Comanda marcada como paga!');
    } catch (e) {
      toast(e.message);
    }
  }

  /* ---- Excluir do histórico (comanda fechada) ---- */
  async function excluirDoHistorico(tabId, clientName) {
    const id = Number(tabId);
    if (!id) return;
    const label = clientName ? `"${clientName}"` : 'esta comanda';
    const ok = await askConfirm(
      `Excluir ${label} do histórico de Fechadas?\n\n• Some da lista Fechadas\n• O valor PERMANECE no faturamento do dia`,
      {
        title: 'Excluir do histórico',
        confirmLabel: 'Sim, excluir',
        cancelLabel: 'Não',
        danger: true,
      }
    );
    if (!ok) return;
    try {
      await api(`/api/tabs/${id}`, { method: 'DELETE' });
      toast('Removida do histórico');
      if (state.currentTab && Number(state.currentTab.id) === id) {
        state.currentTab = null;
        navigate('comandas');
      }
      if (state.view === 'comandas' || state.filter === 'closed') loadTabs();
      else loadTabs();
    } catch (e) {
      toast(e.message || 'Erro ao excluir');
    }
  }

  /* ---- Excluir cliente ---- */
  async function excluirCliente(clientId, clientName, hasOpenHint) {
    const id = clientId;
    const name = clientName || 'este cliente';
    if (!id) return;
    const msg = `Excluir cliente "${name}"?\n\n• Comandas abertas (não pagas) serão removidas.\n• Comandas fechadas saem de Fechadas.\n• Valores pagos PERMANECEM no faturamento.\n\nContinuar?`;
    if (!(await askConfirm(msg, {
      title: 'Excluir cliente',
      confirmLabel: 'Sim, excluir',
      cancelLabel: 'Não',
      danger: true,
    }))) return;
    try {
      await api(`/api/clients/${id}`, { method: 'DELETE' });
      toast('Cliente excluído');
      if (state.currentTab && state.currentTab.client_id === id) {
        state.currentTab = null;
        navigate('comandas');
      }
      loadClientesAdmin();
    } catch (e) {
      if (e.message && /comanda aberta/i.test(e.message)) {
        if (await askConfirm(
          e.message + '\n\nConfirmar exclusão da comanda aberta (não paga)? Fechadas saem do histórico; valores permanecem no faturamento.',
          { title: 'Excluir comanda aberta', confirmLabel: 'Sim', cancelLabel: 'Não', danger: true }
        )) {
          try {
            await api(`/api/clients/${id}?confirm_open=1`, { method: 'DELETE' });
            toast('Cliente excluído');
            if (state.currentTab && state.currentTab.client_id === id) {
              state.currentTab = null;
              navigate('comandas');
            }
            loadClientesAdmin();
          } catch (e2) {
            toast(e2.message);
          }
        }
      } else {
        toast(e.message);
      }
    }
  }

  async function loadClientesAdmin() {
    const list = $('#lista-clientes-admin');
    if (!list) return;
    try {
      const clients = await api('/api/clients');
      list.innerHTML = '';
      if (!clients.length) {
        list.innerHTML = '<p class="hint">Nenhum cliente cadastrado.</p>';
        return;
      }
      for (const c of clients) {
        const el = document.createElement('div');
        el.className = 'card prod-admin';
        el.innerHTML = `
          <div class="prod-admin-row">
            <div>
              <h3>${escapeHtml(c.name)}</h3>
              <p class="meta">${Number(c.open_tabs) > 0 ? Number(c.open_tabs) + ' comanda(s) aberta(s)' : 'Sem comanda aberta'}</p>
            </div>
          </div>
          <div class="prod-admin-actions">
            <button type="button" class="btn btn-danger btn-del-client" data-id="${c.id}" data-name="${escapeAttr(c.name)}">Excluir</button>
          </div>`;
        list.appendChild(el);
      }
      $$('.btn-del-client', list).forEach((b) => {
        b.onclick = () => excluirCliente(Number(b.dataset.id), b.dataset.name);
      });
    } catch (e) {
      list.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
    }
  }

  /* ---- Products admin ---- */
  function productCatId(p) {
    if (!p) return null;
    const v = p.categoryId != null ? p.categoryId : p.category_id;
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function folderMeta(folderId) {
    if (folderId === 'all') {
      return {
        id: 'all',
        icon: state.appMode === 'pdv' ? '🛒' : '🏖️',
        name: 'Todos',
      };
    }
    if (folderId === 'uncat') return { id: 'uncat', icon: '📂', name: 'Sem categoria' };
    const c = (state.categories || []).find((x) => Number(x.id) === Number(folderId));
    if (c) return { id: Number(c.id), icon: c.icon || '📦', name: c.name };
    return { id: folderId, icon: '📦', name: 'Pasta' };
  }

  function productsInFolder(folderId, list) {
    const rows = list || state.products || [];
    if (folderId == null || folderId === 'all') return rows;
    if (folderId === 'uncat') return rows.filter((p) => productCatId(p) == null);
    const cid = Number(folderId);
    return rows.filter((p) => productCatId(p) === cid);
  }

  function syncProdutosChrome() {
    const foldersOn = usesProductFolders();
    const inFolder = foldersOn && state.produtosFolderId != null;
    const folders = $('#produtos-folders');
    const panel = $('#produtos-panel-produtos');
    const head = $('#produtos-folder-head');
    const tabs = $('#produtos-tabs');
    const panelC = $('#produtos-panel-categorias');
    if (tabs) tabs.classList.add('hidden');
    if (panelC) panelC.classList.add('hidden');
    if (folders) folders.classList.toggle('hidden', !foldersOn || inFolder);
    if (panel) panel.classList.toggle('hidden', foldersOn && !inFolder);
    if (head) head.classList.toggle('hidden', !inFolder);
    const addBtn = $('#btn-novo-produto');
    if (addBtn) {
      addBtn.textContent =
        inFolder && state.produtosFolderId !== 'all'
          ? 'Adicionar produto nesta categoria'
          : '+ Adicionar produto';
    }
    const label = $('#pasta-atual-label');
    if (label) {
      if (inFolder) {
        const m = folderMeta(state.produtosFolderId);
        label.innerHTML = `<span class="pasta-atual-icon">${iconHtml(m.icon, 'folder-tile-img')}</span><span>${escapeHtml(m.name)}</span>`;
      } else {
        label.textContent = '';
      }
    }
    if (foldersOn && state.view === 'produtos') {
      setTitle(inFolder ? folderMeta(state.produtosFolderId).name : 'Produtos');
      showBack(true);
    }
  }

  function openProdutosFolder(id) {
    state.produtosFolderId = id;
    const search = $('#admin-prod-search');
    if (search) search.value = '';
    const clear = $('#admin-prod-search-clear');
    if (clear) clear.classList.add('hidden');
    syncProdutosChrome();
    renderProductsAdmin();
  }

  function ensureProdutosFoldersDelegation() {
    const grid = $('#lista-pastas');
    if (!grid || grid.dataset.folderDelegBound === '1') return;
    grid.dataset.folderDelegBound = '1';
    grid.addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit-cat]');
      if (edit && grid.contains(edit)) {
        e.preventDefault();
        e.stopPropagation();
        const cid = edit.getAttribute('data-edit-cat');
        if (cid != null && cid !== '') editCategory(Number(cid));
        return;
      }
      const tile = e.target.closest('[data-folder-id]');
      if (!tile || !grid.contains(tile)) return;
      const id = tile.getAttribute('data-folder-id');
      if (id == null || id === '') return;
      // Keep numeric category ids as numbers; preserve 'all' / 'uncat'
      openProdutosFolder(/^-?\d+$/.test(id) ? Number(id) : id);
    });
  }

  function renderProdutosFolders() {
    const grid = $('#lista-pastas');
    if (!grid) return;
    ensureProdutosFoldersDelegation();
    grid.innerHTML = '';
    const cats = state.categories || [];
    const addTile = (id, icon, name, count, editable, hiddenFromCustomer) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-tile' + (hiddenFromCustomer ? ' folder-tile--seller-only' : '');
      btn.dataset.folderId = String(id);
      const n = Number(count) || 0;
      btn.innerHTML = `
        <span class="folder-tile-icon">${iconHtml(icon, 'folder-tile-img')}</span>
        <span class="folder-tile-name">${escapeHtml(name)}</span>
        ${hiddenFromCustomer ? '<span class="folder-tile-badge">só painel</span>' : ''}
        <span class="folder-tile-count">${n} ${n === 1 ? 'produto' : 'produtos'}</span>
        ${editable ? `<span class="folder-tile-edit" data-edit-cat="${id}" role="button" tabindex="0" aria-label="Editar pasta">✏️</span>` : ''}`;
      grid.appendChild(btn);
    };
    addTile('all', '🛒', 'Todos', (state.products || []).length, false, false);
    addTile('uncat', '📂', 'Sem categoria', productsInFolder('uncat').length, false, false);
    for (const c of cats) {
      const hid = Number(c.hidden_from_customer) === 1 || c.hidden_from_customer === true;
      addTile(c.id, c.icon || '📦', c.name, productsInFolder(c.id).length, true, hid);
    }
  }

  async function loadProductsAdmin() {
    try {
      const tasks = [api('/api/products?all=1')];
      if (usesProductFolders()) tasks.push(api('/api/categories').catch(() => state.categories || []));
      const results = await Promise.all(tasks);
      state.products = results[0];
      if (usesProductFolders() && results[1]) state.categories = results[1] || [];
      renderProductsAdmin();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderProductsAdmin() {
    if (usesProductFolders()) {
      // Only rebuild folder grid on the folder-list view — rebuilding while
      // inside a folder remounts tiles and can steal the wrong tap on mobile.
      if (state.produtosFolderId == null) {
        renderProdutosFolders();
      }
      syncProdutosChrome();
      if (state.produtosFolderId == null) return;
    } else {
      syncProdutosChrome();
    }
    const list = $('#lista-produtos');
    if (!list) return;
    list.innerHTML = '';
    const q = ($('#admin-prod-search') && $('#admin-prod-search').value) || '';
    const source = usesProductFolders()
      ? productsInFolder(state.produtosFolderId)
      : state.products || [];
    const filtered = filterProducts(source, q);
    const searchEmpty = $('#admin-search-empty');
    const folderEmpty = $('#admin-folder-empty');
    if (searchEmpty) {
      searchEmpty.classList.toggle('hidden', !(q && filtered.length === 0 && source.length > 0));
    }
    if (folderEmpty) {
      const showFolderEmpty =
        usesProductFolders() &&
        state.produtosFolderId != null &&
        !q &&
        source.length === 0;
      folderEmpty.classList.toggle('hidden', !showFolderEmpty);
    }
    const hideCatBadge =
      usesProductFolders() && state.produtosFolderId != null && state.produtosFolderId !== 'all';
    for (const p of filtered) {
      const el = document.createElement('div');
      el.className = 'card prod-admin';
      const codeMeta = p.code ? ` · <span class="prod-code">${escapeHtml(String(p.code))}</span>` : '';
      const cat = p.category || null;
      const catBadge =
        usesProductFolders() && cat && !hideCatBadge
          ? `<div class="prod-cat-badge">${iconHtml(cat.icon || '📦', 'prod-cat-img')} ${escapeHtml(cat.name || '')}</div>`
          : '';
      el.innerHTML = `
        <div class="prod-admin-row">
          ${productThumbHtml(p, 'prod-thumb')}
          <div class="prod-admin-info">
            <h3>${escapeHtml(p.name)}${!p.active ? ' <span class="badge closed">Inativo</span>' : ''}</h3>
            <p class="meta">${money(p.price)}${codeMeta}</p>
            ${catBadge}
          </div>
        </div>
        <div class="prod-admin-actions">
          <button class="btn btn-ghost btn-edit" data-id="${p.id}">Editar</button>
          <button class="btn btn-danger btn-del" data-id="${p.id}">Excluir</button>
        </div>`;
      list.appendChild(el);
    }
    $$('.btn-edit', list).forEach((b) => {
      b.onclick = () => editProduct(Number(b.dataset.id));
    });
    $$('.btn-del', list).forEach((b) => {
      b.onclick = async () => {
        if (!(await askConfirm('Desativar este produto?', {
          title: 'Desativar produto',
          confirmLabel: 'Sim',
          cancelLabel: 'Não',
          danger: true,
        }))) return;
        await api(`/api/products/${b.dataset.id}`, { method: 'DELETE' });
        loadProductsAdmin();
        toast('Produto desativado');
      };
    });
  }

  $('#btn-novo-produto').addEventListener('click', () => {
    if (
      usesProductFolders() &&
      state.produtosFolderId != null &&
      state.produtosFolderId !== 'all'
    ) {
      editProduct(null, { categoryId: state.produtosFolderId });
    } else {
      editProduct(null);
    }
  });
  if ($('#btn-nova-pasta')) {
    $('#btn-nova-pasta').addEventListener('click', () => editCategory(null));
  }
  if ($('#btn-voltar-pastas')) {
    $('#btn-voltar-pastas').addEventListener('click', () => openProdutosFolder(null));
  }
  if ($('#btn-nova-categoria')) {
    $('#btn-nova-categoria').addEventListener('click', () => editCategory(null));
  }

  function editProduct(id, opts = {}) {
    const p = id ? state.products.find((x) => x.id === id) : null;
    const card = $('#modal-card');
    const codeVal = p && p.code != null ? escapeAttr(String(p.code)) : '';
    const foldersOn = usesProductFolders();
    let curCatId = productCatId(p);
    if (curCatId == null) curCatId = '';
    if (!p && opts.categoryId != null && opts.categoryId !== '' && opts.categoryId !== 'all') {
      curCatId = opts.categoryId === 'uncat' ? '' : Number(opts.categoryId);
      if (curCatId !== '' && !Number.isFinite(curCatId)) curCatId = '';
    }
    const fromFolder =
      !p && foldersOn && state.produtosFolderId != null && state.produtosFolderId !== 'all';
    let catSelectHtml = '';
    if (foldersOn) {
      const optsHtml = ['<option value="">Sem categoria</option>']
        .concat(
          (state.categories || []).map((c) => {
            const sel = curCatId !== '' && Number(c.id) === Number(curCatId) ? ' selected' : '';
            return `<option value="${c.id}"${sel}>${escapeHtml(isIconImageUrl(c.icon) ? '📁' : (c.icon || '📦'))} ${escapeHtml(c.name)}</option>`;
          })
        )
        .join('');
      const folderHint = fromFolder
        ? `<div class="prod-cat-locked">${iconHtml(folderMeta(state.produtosFolderId).icon, 'prod-cat-img')} ${escapeHtml(folderMeta(state.produtosFolderId).name)} <span>pasta atual</span></div>`
        : '';
      catSelectHtml = `
      <label style="font-weight:700;display:block;margin:12px 0 4px">Categoria <span style="font-weight:500;color:var(--muted)">(opcional)</span></label>
      ${folderHint}
      <select id="prod-category" style="width:100%;min-height:48px;font-size:1.05rem;padding:10px;border:2px solid var(--border);border-radius:10px;margin-top:8px">${optsHtml}</select>`;
    }
    const existingImage = p && productImageUrl(p) ? productImageUrl(p) : '';
    card.innerHTML = `
      <h2>${p ? 'Editar' : 'Novo'} produto</h2>
      <form id="form-prod-edit" autocomplete="off" onsubmit="return false">
      <label style="font-weight:700;display:block;margin:8px 0 4px">Nome</label>
      <input id="prod-name" name="prod-name" type="text" autocomplete="off" value="${p ? escapeAttr(p.name) : ''}" style="width:100%;min-height:48px;font-size:1.1rem;padding:10px;border:2px solid var(--border);border-radius:10px" />
      <label style="font-weight:700;display:block;margin:12px 0 4px">Código / SKU <span style="font-weight:500;color:var(--muted)">(opcional)</span></label>
      <input id="prod-code" name="prod-sku-code" type="text" autocomplete="off" maxlength="40" value="${codeVal}" placeholder="Ex.: SKU-001" style="width:100%;min-height:48px;font-size:1.1rem;padding:10px;border:2px solid var(--border);border-radius:10px" />
      ${catSelectHtml}
      <label style="font-weight:700;display:block;margin:12px 0 4px">Preço (R$)</label>
      <input id="prod-price" name="prod-price" type="number" step="0.01" min="0" autocomplete="off" value="${p ? p.price : ''}" style="width:100%;min-height:48px;font-size:1.1rem;padding:10px;border:2px solid var(--border);border-radius:10px" />
      <label style="font-weight:700;display:block;margin:12px 0 4px">Foto / ícone do produto <span style="font-weight:500;color:var(--muted)">(opcional)</span></label>
      <div class="prod-image-editor">
        <div id="prod-image-preview" class="prod-image-preview">${
          existingImage
            ? `<img src="${escapeAttr(existingImage)}" alt="" />`
            : `<span class="prod-thumb prod-thumb--fallback" aria-hidden="true">📷</span>`
        }</div>
        <div class="prod-image-actions">
          <input id="prod-image-file" type="file" accept="image/jpeg,image/png,image/webp" />
          <button type="button" class="btn btn-ghost" id="prod-image-clear">Remover foto</button>
          <p class="hint" style="margin:4px 0 0">JPEG, PNG ou WebP · máx. 2 MB</p>
        </div>
      </div>
      ${p ? `<label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-weight:700"><input type="checkbox" id="prod-active" ${p.active ? 'checked' : ''}/> Ativo</label>` : ''}
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="button" class="btn btn-primary" id="save-prod">Salvar</button>
      </div>
      </form>`;
    openModal();

    let imageUrl = existingImage || null; // null = none; '' means cleared
    let imageCleared = false;
    const preview = $('#prod-image-preview');
    const fileInput = $('#prod-image-file');
    const clearBtn = $('#prod-image-clear');

    function setPreview(url) {
      if (url) {
        preview.innerHTML = `<img src="${escapeAttr(url)}" alt="" />`;
      } else {
        preview.innerHTML = `<span class="prod-thumb prod-thumb--fallback" aria-hidden="true">📷</span>`;
      }
    }
    clearBtn.onclick = () => {
      imageUrl = null;
      imageCleared = true;
      if (fileInput) fileInput.value = '';
      setPreview('');
    };
    fileInput.onchange = () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      if (f.size > 2 * 1024 * 1024) {
        toast('Imagem muito grande (máx. 2 MB)');
        fileInput.value = '';
        return;
      }
      const localUrl = URL.createObjectURL(f);
      setPreview(localUrl);
      imageCleared = false;
    };

    $('#save-prod').onclick = async () => {
      const name = $('#prod-name').value.trim();
      const price = Number($('#prod-price').value);
      const code = ($('#prod-code') && $('#prod-code').value.trim()) || '';
      if (!name || Number.isNaN(price) || price < 0) return toast('Nome e preço válidos');
      const payload = { name, price, code };
      if (foldersOn) {
        const sel = $('#prod-category');
        const v = sel && sel.value ? Number(sel.value) : null;
        payload.categoryId = v && Number.isFinite(v) ? v : null;
      }
      try {
        const file = fileInput && fileInput.files && fileInput.files[0];
        if (file) {
          const fd = new FormData();
          fd.append('image', file);
          const up = await apiUpload('/api/products/image', fd);
          imageUrl = up && up.url ? up.url : null;
          imageCleared = false;
        }
        if (imageCleared) payload.image = null;
        else if (imageUrl) payload.image = imageUrl;
        // if neither cleared nor set, omit image to keep previous

        if (p) {
          payload.active = $('#prod-active')?.checked ? 1 : 0;
          await api(`/api/products/${p.id}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
        } else {
          await api('/api/products', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
        }
        closeModal();
        loadProductsAdmin();
        toast('Produto salvo');
      } catch (e) {
        toast(e.message);
      }
    };
  }


  /* ---- Payment provider (maquininhas) ---- */
  function fillPaymentConfigFields(s) {
    const hints = s.paymentCredentialHints || {};
    const setHint = (id, text) => {
      const el = $(id);
      if (el) el.textContent = text || '';
    };
    const parts = [];
    if (s.accessTokenConfigured) parts.push('Token: ' + (s.accessTokenMasked || '••••'));
    if (s.secretConfigured) parts.push('Secret: ' + (s.secretMasked || '••••'));
    if (s.merchantIdConfigured) parts.push('Merchant/Tag: ' + (s.merchantIdMasked || '••••'));
    setHint(
      '#cfg-pay-token-hint',
      (hints.accessToken || '') +
        (parts.length ? ' · Salvo: ' + parts.join(' · ') + ' — deixe em branco para manter' : ' · Nenhuma chave salva ainda')
    );
    setHint('#cfg-pay-secret-hint', hints.secret || '');
    setHint('#cfg-pay-merchant-hint', hints.merchantId || '');
    setHint('#cfg-pay-public-hint', hints.publicKey || '');
    const help = $('#cfg-pay-provider-help');
    if (help) {
      const p = s.paymentProvider || ($('#cfg-payment-provider') && $('#cfg-payment-provider').value) || 'none';
      const lines = {
        mercadopago:
          'Mercado Pago: cole o Access Token (APP_USR-…). Pix online gera QR automático; crédito/débito precisa do ID do terminal Point (TYPE__SERIAL) em Máquinas.',
        stone:
          'Stone/Pagar.me: cole a Secret Key (sk_…) no campo Secret. Pix online via API; crédito/débito envia pedido ao POS (serial da maquininha).',
        pagseguro:
          'PagBank: cole o token Bearer da API. Pix gera QR na Orders API; cartão na máquina ainda é manual/app (API exige cartão criptografado).',
        infinitepay:
          'InfinitePay: cole a InfiniteTag (handle) em Merchant ID (sem $). Gera link de checkout (Pix/cartão). Push para maquininha não existe na API pública.',
        none: '',
      };
      help.textContent = lines[p] || '';
    }
    const devices = Array.isArray(s.paymentDevices) ? s.paymentDevices : [];
    document.querySelectorAll('.cfg-dev-name').forEach((el) => {
      const i = Number(el.dataset.i);
      el.value = (devices[i] && devices[i].name) || '';
    });
    document.querySelectorAll('.cfg-dev-serial').forEach((el) => {
      const i = Number(el.dataset.i);
      el.value = (devices[i] && devices[i].serial) || '';
    });
    updateClearKeysButton(s);
  }

  function anyPaymentCredentialsSaved(s) {
    if (!s) return false;
    if (s.paymentCredentialsSaved === true) return true;
    return !!(
      s.accessTokenConfigured ||
      s.secretConfigured ||
      s.publicKeyConfigured ||
      s.merchantIdConfigured
    );
  }

  function updateClearKeysButton(s) {
    const wrap = $('#cfg-pay-clear-wrap');
    if (!wrap) return;
    wrap.classList.toggle('hidden', !anyPaymentCredentialsSaved(s));
  }

  async function clearPaymentKeys() {
    if (!(await askConfirm(
      'Apagar todas as chaves de pagamento desta loja?\n\nTokens e secrets serão removidos. O provedor volta para “Nenhum (só Pix QR)”. Nomes das máquinas permanecem; seriais são limpos.',
      { title: 'Apagar chaves', confirmLabel: 'Sim, apagar', cancelLabel: 'Não', danger: true }
    ))) {
      return;
    }
    try {
      const saved = await api('/api/settings/payment', { method: 'DELETE' });
      state.paymentProvider = (saved && saved.paymentProvider) || 'none';
      state.paymentKeysConfigured = !!(saved && saved.paymentKeysConfigured);
      state.paymentDevices = (saved && saved.paymentDevices) || [];
      if ($('#cfg-payment-provider')) $('#cfg-payment-provider').value = state.paymentProvider;
      if ($('#cfg-pay-token')) $('#cfg-pay-token').value = '';
      if ($('#cfg-pay-secret')) $('#cfg-pay-secret').value = '';
      if ($('#cfg-pay-merchant')) $('#cfg-pay-merchant').value = '';
      if ($('#cfg-pay-public')) $('#cfg-pay-public').value = '';
      if (saved) {
        fillPaymentConfigFields(saved);
        updatePaymentProviderFields();
      } else {
        updateClearKeysButton({});
      }
      updateMachinePayBar();
      toast('Chaves de pagamento apagadas');
      const msg = $('#cfg-msg');
      if (msg) {
        msg.textContent = 'Chaves apagadas. Nenhuma chave salva.';
        msg.classList.remove('hidden');
      }
    } catch (e) {
      toast(e.message || 'Falha ao apagar chaves');
    }
  }

  function collectPaymentDevices() {
    const names = [...document.querySelectorAll('.cfg-dev-name')];
    const serials = [...document.querySelectorAll('.cfg-dev-serial')];
    const out = [];
    for (let i = 0; i < 4; i++) {
      const name = names[i] ? names[i].value.trim() : '';
      const serial = serials[i] ? serials[i].value.trim() : '';
      if (name || serial) out.push({ name: name || `Máquina ${i + 1}`, serial });
    }
    return out;
  }

  function updatePaymentProviderFields() {
    const sel = $('#cfg-payment-provider');
    const fields = $('#cfg-payment-fields');
    if (!sel || !fields) return;
    const p = sel.value || 'none';
    fields.classList.toggle('hidden', p === 'none');
    const help = $('#cfg-pay-provider-help');
    if (help) {
      const lines = {
        mercadopago:
          'Mercado Pago: cole o Access Token (APP_USR-…). Pix online gera QR automático; crédito/débito precisa do ID do terminal Point (TYPE__SERIAL) em Máquinas.',
        stone:
          'Stone/Pagar.me: cole a Secret Key (sk_…) no campo Secret. Pix online via API; crédito/débito envia pedido ao POS (serial da maquininha).',
        pagseguro:
          'PagBank: cole o token Bearer da API. Pix gera QR na Orders API; cartão na máquina ainda é manual/app (API exige cartão criptografado).',
        infinitepay:
          'InfinitePay: cole a InfiniteTag (handle) em Merchant ID (sem $). Gera link de checkout (Pix/cartão). Push para maquininha não existe na API pública.',
        none: '',
      };
      help.textContent = lines[p] || '';
    }
  }

  if ($('#cfg-payment-provider')) {
    $('#cfg-payment-provider').addEventListener('change', updatePaymentProviderFields);
  }
  if ($('#btn-clear-payment-keys')) {
    $('#btn-clear-payment-keys').addEventListener('click', clearPaymentKeys);
  }



  /** Evita popup de "salvar senha do site" nos campos internos do app */
  function hardenSecretFields(root = document) {
    root.querySelectorAll('input.secret-field, input[data-lpignore="true"]').forEach((el) => {
      el.setAttribute('autocomplete', 'off');
      el.setAttribute('autocorrect', 'off');
      el.setAttribute('autocapitalize', 'off');
      el.setAttribute('spellcheck', 'false');
      if (!el.dataset.antiAutofillBound) {
        el.dataset.antiAutofillBound = '1';
        el.addEventListener('focus', () => {
          // truque comum: readonly até o foco, aí o Chrome não injeta autofill
          if (el.hasAttribute('readonly')) el.removeAttribute('readonly');
        });
        // começa readonly por um tick
        el.setAttribute('readonly', 'readonly');
        setTimeout(() => {
          if (document.activeElement !== el) el.removeAttribute('readonly');
        }, 400);
      }
    });
  }

  function openPaySheet() {
    const sheet = $('#pay-sheet');
    const fab = $('#btn-pay-fab');
    if (!sheet) return;
    sheet.classList.remove('hidden');
    sheet.setAttribute('aria-hidden', 'false');
    if (fab) fab.setAttribute('aria-expanded', 'true');
    syncPayProgressUI(state.currentTab);
    updateMachinePayBar();
  }

  function closePaySheet() {
    const sheet = $('#pay-sheet');
    const fab = $('#btn-pay-fab');
    if (!sheet) return;
    sheet.classList.add('hidden');
    sheet.setAttribute('aria-hidden', 'true');
    if (fab) fab.setAttribute('aria-expanded', 'false');
  }

  function syncPayFab(view) {
    const fab = $('#btn-pay-fab');
    if (!fab) return;
    const open = !state.currentTab || state.currentTab.status === 'open';
    const show = view === 'comanda' && open;
    fab.classList.toggle('hidden', !show);
    if (!show) closePaySheet();
  }

  function updateMachinePayBar() {
    const provider = state.paymentProvider || 'none';
    const enabled = provider && provider !== 'none';
    const keysOk = state.paymentKeysConfigured === true;
    const tabOpen = !(state.currentTab && state.currentTab.status !== 'open');
    const hint = $('#machine-pay-hint');
    // Never disable PIX / Cupom / Marcar pago based on provider — those stay independent.
    // Machine buttons: only disabled when comanda is closed (soft-fail in chargeMachine if no provider).
    const ids = ['btn-charge-credit', 'btn-charge-debit', 'btn-charge-pix-machine'];
    for (const id of ids) {
      const btn = $('#' + id);
      if (!btn) continue;
      btn.disabled = !tabOpen;
    }
    if (hint) {
      if (!enabled) {
        hint.textContent =
          'Escolha Pix QR, maquininha ou Marcar pago. Não trava outras comandas.';
      } else if (!keysOk) {
        hint.textContent = `Provedor: ${provider} — falta colar as chaves. Pix QR e Marcar pago seguem ok.`;
      } else {
        hint.textContent = `Provedor: ${provider} — maquininha pronta. Pix QR e Marcar pago também.`;
      }
    }
  }

  function devicesWithSerial() {
    return (state.paymentDevices || []).filter((d) => d && String(d.serial || '').trim());
  }

  /** Pick machine when several serials are configured (two staff / two machines). */
  function pickPaymentDevice() {
    return new Promise((resolve) => {
      const devices = devicesWithSerial();
      if (devices.length === 0) {
        resolve(undefined);
        return;
      }
      if (devices.length === 1) {
        resolve(String(devices[0].serial).trim());
        return;
      }
      const card = $('#modal-card');
      const rows = devices
        .map((d, i) => {
          const label = escapeHtml((d.name || `Máquina ${i + 1}`) + ' · ' + String(d.serial).trim());
          return `<button type="button" class="btn btn-card btn-block" data-pick-device="${i}" style="margin-bottom:8px">${label}</button>`;
        })
        .join('');
      card.innerHTML = `
        <h2>Escolher maquininha</h2>
        <p class="hint">Duas pessoas podem usar máquinas diferentes. A cobrança não trava outras comandas.</p>
        <div class="modal-actions" style="flex-direction:column">
          ${rows}
          <button type="button" class="btn btn-ghost" data-close id="btn-pick-device-cancel">Cancelar</button>
        </div>`;
      openModal();
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(val);
      };
      card.querySelectorAll('[data-pick-device]').forEach((btn) => {
        btn.onclick = () => {
          const idx = Number(btn.getAttribute('data-pick-device'));
          const d = devices[idx];
          finish(d ? String(d.serial).trim() : undefined);
        };
      });
      const cancel = $('#btn-pick-device-cancel');
      if (cancel) cancel.onclick = () => finish(null);
    });
  }

  async function chargeMachine(method) {
    const t = state.currentTab;
    if (!t) return;
    if (!state.paymentProvider || state.paymentProvider === 'none') {
      toast('Provedor não configurado — use Pix QR ou Marcar pago. Máquina opcional.');
      return;
    }
    if (state.paymentKeysConfigured !== true) {
      toast('Faltam chaves do provedor — use Pix QR ou Marcar pago enquanto isso.');
      return;
    }
    const picked = await pickPaymentDevice();
    if (picked === null) return; // user cancelled multi-device pick
    const deviceId = picked;
    try {
      toast('Enviando cobrança…');
      const result = await api(`/api/tabs/${t.id}/charge`, {
        method: 'POST',
        body: JSON.stringify({ method, deviceId }),
      });
      if (result && result.ok && result.markPaid) {
        if (result.tab) state.currentTab = result.tab;
        closeModal();
        renderTab();
        toast('Pago via ' + (result.provider || state.paymentProvider) + (result.paymentId ? ' · ' + result.paymentId : ''));
        return;
      }
      if (result && result.ok) {
        showChargeResultModal(result, true);
        return;
      }
      showChargeResultModal(result || { error: 'Falha na cobrança' }, false);
    } catch (e) {
      showChargeResultModal({ error: e.message || 'Falha na cobrança' }, false);
    }
  }

  function showChargeResultModal(result, softOk) {
    const card = $('#modal-card');
    const msg = (result && (result.error || result.message)) || (softOk ? 'Aguardando pagamento do cliente' : 'Falha');
    const extra = [];
    if (result && result.paymentId) extra.push('ID: ' + result.paymentId);
    if (result && result.paymentUrl) {
      extra.push('<a href="' + escapeAttr(result.paymentUrl) + '" target="_blank" rel="noopener">Abrir link de pagamento</a>');
    }
    if (result && result.qrCode) {
      extra.push('<span style="word-break:break-all;font-size:0.75rem">Pix: ' + escapeHtml(String(result.qrCode).slice(0, 120)) + '…</span>');
    }
    const title = softOk
      ? 'Cobrança iniciada — não trava outras comandas'
      : 'Cobrança não concluída — outras comandas livres';
    const hint = softOk
      ? 'Esta comanda continua aberta até confirmar o pagamento. Enquanto isso você pode fechar outras. Use <strong>Marcar pago</strong> após o cliente pagar, ou <strong>PIX / QR</strong> manual.'
      : 'A comanda permanece aberta. Pix QR, Pix máquina, crédito e débito são opções paralelas. Use <strong>PIX / QR</strong> ou confirme na maquininha e toque em <strong>Marcar pago</strong>.';
    card.innerHTML = `
      <h2>${title}</h2>
      <p style="margin:12px 0;line-height:1.45">${escapeHtml(msg)}</p>
      ${extra.length ? '<p class="hint">' + extra.join('<br/>') + '</p>' : ''}
      <p class="hint">${hint}</p>
      <div class="modal-actions" style="flex-direction:column">
        <button class="btn btn-primary" id="btn-continue-comandas">Continuar outras comandas</button>
        <button class="btn btn-pix" id="btn-fallback-pix">Abrir Pix QR manual</button>
        <button class="btn btn-success" id="btn-fallback-pago">Marcar pago</button>
        <button class="btn btn-ghost" data-close>Fechar</button>
      </div>`;
    openModal();
    const contBtn = $('#btn-continue-comandas');
    if (contBtn) {
      contBtn.onclick = () => {
        closeModal();
        closePaySheet();
        navigate('comandas');
      };
    }
    const pixBtn = $('#btn-fallback-pix');
    if (pixBtn) pixBtn.onclick = () => { closeModal(); $('#btn-pix').click(); };
    const pagoBtn = $('#btn-fallback-pago');
    if (pagoBtn) pagoBtn.onclick = () => marcarPago();
  }

  /* ---- Config ---- */
  async function loadConfig() {
    try {
      const s = await api('/api/settings');
      $('#cfg-store-name').value = s.storeName || '';
      if ($('#cfg-recovery-email')) $('#cfg-recovery-email').value = s.recoveryEmail || '';
      state.paymentProvider = s.paymentProvider || 'none';
      state.paymentKeysConfigured = !!s.paymentKeysConfigured;
      state.paymentDevices = Array.isArray(s.paymentDevices) ? s.paymentDevices : [];
      if ($('#cfg-payment-provider')) {
        $('#cfg-payment-provider').value = state.paymentProvider;
        fillPaymentConfigFields(s);
        updatePaymentProviderFields();
      }
      updateMachinePayBar();
      $('#cfg-pin-atual').value = '';
      $('#cfg-pin-novo').value = '';
      if ($('#cfg-pass-atual')) $('#cfg-pass-atual').value = '';
      if ($('#cfg-pass-nova')) $('#cfg-pass-nova').value = '';
      $('#cfg-msg').classList.add('hidden');
      $('#cfg-err').classList.add('hidden');
      if (s.storeSlug) state.storeSlug = s.storeSlug;
      if (typeof resetRevenueUI === 'function') resetRevenueUI();
      loadClientesAdmin();
      if (state.appMode === 'comanda') loadCustomerQrIntoConfig();
      refreshPushStatusUi();
    } catch (e) {
      toast(e.message);
    }
  }

  $('#form-config').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      storeName: $('#cfg-store-name').value.trim(),
      recoveryEmail: $('#cfg-recovery-email') ? $('#cfg-recovery-email').value.trim() : undefined,
      paymentProvider: $('#cfg-payment-provider') ? $('#cfg-payment-provider').value : 'none',
      paymentDevices: collectPaymentDevices(),
      accessToken: $('#cfg-pay-token') ? $('#cfg-pay-token').value : undefined,
      secret: $('#cfg-pay-secret') ? $('#cfg-pay-secret').value : undefined,
      merchantId: $('#cfg-pay-merchant') ? $('#cfg-pay-merchant').value : undefined,
      publicKey: $('#cfg-pay-public') ? $('#cfg-pay-public').value : undefined,
    };
    const newPin = $('#cfg-pin-novo').value;
    const pin = $('#cfg-pin-atual').value;
    if (newPin) {
      body.pin = pin;
      body.newPin = newPin;
    }
    const newPassword = $('#cfg-pass-nova') ? $('#cfg-pass-nova').value : '';
    const currentPassword = $('#cfg-pass-atual') ? $('#cfg-pass-atual').value : '';
    if (newPassword) {
      body.currentPassword = currentPassword;
      body.newPassword = newPassword;
    }
    const msg = $('#cfg-msg');
    const err = $('#cfg-err');
    msg.classList.add('hidden');
    err.classList.add('hidden');
    try {
      const saved = await api('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
      state.storeName = body.storeName || state.storeName;
      state.paymentProvider = (saved && saved.paymentProvider) || body.paymentProvider || 'none';
      state.paymentKeysConfigured = !!(saved && saved.paymentKeysConfigured);
      state.paymentDevices = (saved && saved.paymentDevices) || body.paymentDevices || [];
      const brand = $('#drawer-brand');
      if (brand) brand.textContent = state.storeName;
      if ($('#cfg-pay-token')) $('#cfg-pay-token').value = '';
      if ($('#cfg-pay-secret')) $('#cfg-pay-secret').value = '';
      if (saved) fillPaymentConfigFields(saved);
      updateMachinePayBar();
      msg.textContent = 'Configurações salvas!';
      msg.classList.remove('hidden');
      toast('Salvo');
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });

  /* ---- Faturamento ---- */
  state.revenueToken = '';
  state.revenueDate = 'hoje';

  function resetRevenueUI() {
    state.revenueToken = '';
    $('#revenue-lock').classList.remove('hidden');
    $('#revenue-panel').classList.add('hidden');
    $('#revenue-password').value = '';
    $('#revenue-err').classList.add('hidden');
    $('#rev-pass-atual').value = '';
    $('#rev-pass-nova').value = '';
    $('#rev-pass-msg').classList.add('hidden');
    $('#rev-pass-err').classList.add('hidden');
  }

  $('#btn-unlock-revenue').addEventListener('click', async () => {
    const password = $('#revenue-password').value;
    const err = $('#revenue-err');
    err.classList.add('hidden');
    if (!password) {
      err.textContent = 'Informe a senha';
      err.classList.remove('hidden');
      return;
    }
    try {
      const data = await api('/api/revenue/unlock', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      state.revenueToken = data.revenueToken;
      $('#revenue-lock').classList.add('hidden');
      $('#revenue-panel').classList.remove('hidden');
      $('#revenue-password').value = '';
      loadRevenue();
    } catch (ex) {
      err.textContent = ex.message || 'Senha incorreta';
      err.classList.remove('hidden');
    }
  });

  $$('.chip[data-rev-date]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $$('.chip[data-rev-date]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.revenueDate = chip.dataset.revDate;
      loadRevenue();
    });
  });

  async function loadRevenue() {
    if (!state.revenueToken) return;
    try {
      const data = await api(`/api/revenue?date=${encodeURIComponent(state.revenueDate)}`, {
        headers: { 'X-Revenue-Token': state.revenueToken },
      });
      const sum = $('#revenue-summary');
      const label = data.date || state.revenueDate;
      sum.innerHTML = `
        <div class="rev-stat wide">
          <div class="label">Total das comandas fechadas · ${escapeHtml(label)}</div>
          <div class="value big">${money(data.total_pago)}</div>
        </div>
        <div class="rev-stat">
          <div class="label">Comandas fechadas</div>
          <div class="value">${data.quantidade}</div>
        </div>
        <div class="rev-stat">
          <div class="label">Gorjetas (10%)</div>
          <div class="value">${money(data.gorjetas_10)}</div>
        </div>`;

      const list = $('#revenue-tabs-list');
      list.innerHTML = '';
      if (!data.tabs || !data.tabs.length) {
        list.innerHTML = '<p class="empty" style="padding:16px">Nenhuma comanda fechada neste dia.</p>';
      } else {
        for (const t of data.tabs) {
          const el = document.createElement('div');
          el.className = 'card';
          el.style.cursor = 'default';
          el.innerHTML = `
            <div>
              <h3>${escapeHtml(t.client_name)}</h3>
              <p class="meta">${fmtDate(t.paid_at)}</p>
            </div>
            <div class="price">${money(t.total)}</div>`;
          list.appendChild(el);
        }
      }

      const prod = $('#revenue-products');
      if (data.by_product && data.by_product.length) {
        prod.innerHTML = `
          <h4 style="margin-bottom:8px;color:var(--primary)">Por produto</h4>
          <table class="rev-prod-table">
            <thead><tr><th>Produto</th><th>Qtd</th><th>Subtotal</th></tr></thead>
            <tbody>
              ${data.by_product
                .map(
                  (p) =>
                    `<tr><td>${escapeHtml(p.product_name)}</td><td>${p.qty}</td><td>${money(p.subtotal)}</td></tr>`
                )
                .join('')}
            </tbody>
          </table>`;
      } else {
        prod.innerHTML = '';
      }
    } catch (ex) {
      toast(ex.message);
      if (/faturamento|expirada|Desbloqueie/i.test(ex.message || '')) {
        resetRevenueUI();
      }
    }
  }

  $('#btn-change-rev-pass').addEventListener('click', async () => {
    const password = $('#rev-pass-atual').value;
    const newPassword = $('#rev-pass-nova').value;
    const msg = $('#rev-pass-msg');
    const err = $('#rev-pass-err');
    msg.classList.add('hidden');
    err.classList.add('hidden');
    try {
      await api('/api/revenue/password', {
        method: 'PUT',
        body: JSON.stringify({ password, newPassword }),
      });
      msg.textContent = 'Senha do faturamento alterada!';
      msg.classList.remove('hidden');
      $('#rev-pass-atual').value = '';
      $('#rev-pass-nova').value = '';
      toast('Senha alterada');
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });

  /* ---- Platform admin ---- */
  function subStatusLabel(s) {
    const st = s.subscriptionStatus || (s.status === 'blocked' ? 'blocked' : 'active');
    const map = {
      trial: 'Trial',
      active: 'Ativa',
      expired: 'Expirada',
      blocked: 'Bloqueada',
    };
    return map[st] || st;
  }

  async function loadAdminStores() {
    const list = $('#admin-stores-list');
    const empty = $('#admin-empty');
    const err = $('#admin-err');
    if (err) err.classList.add('hidden');
    if (!list) return;
    list.innerHTML = '';
    try {
      const stores = await api('/api/admin/stores');
      if (!stores.length) {
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      for (const s of stores) {
        const el = document.createElement('div');
        el.className = 'card admin-store-card';
        el.style.cursor = 'default';
        el.style.flexDirection = 'column';
        el.style.alignItems = 'stretch';
        el.style.gap = '10px';
        const subSt = s.subscriptionStatus || (s.status === 'blocked' ? 'blocked' : 'active');
        const daysHint =
          subSt === 'trial'
            ? `${s.daysLeft || 0} dia(s) de teste`
            : subSt === 'active'
              ? `${s.daysLeft || 0} dia(s) pagos`
              : subSt === 'expired'
                ? 'Assinatura vencida'
                : 'Bloqueada pelo admin';
        const paidHint = s.paidUntil ? `Pago até: ${fmtDate(s.paidUntil)}` : 'Sem paid_until';
        const trialHint = s.trialEndsAt ? `Trial até: ${fmtDate(s.trialEndsAt)}` : '';
        el.innerHTML = `
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
            <div>
              <h3>${escapeHtml(s.name)}</h3>
              <p class="meta">${escapeHtml(s.ownerEmail)}</p>
              <p class="meta">Criada: ${fmtDate(s.createdAt)}</p>
              <p class="meta">${escapeHtml(daysHint)}</p>
              <p class="meta">${escapeHtml(paidHint)}${trialHint ? ' · ' + escapeHtml(trialHint) : ''}</p>
            </div>
            <span class="admin-sub-badge ${escapeAttr(subSt)}">${escapeHtml(subStatusLabel(s))}</span>
          </div>
          <div class="admin-actions" style="display:flex;flex-wrap:wrap;gap:8px">
            ${s.isSelf ? '<span class="hint">Sua loja</span>' : ''}
            <button type="button" class="btn btn-primary" data-admin-liberar="${s.id}">Liberar 1 ano</button>
            ${
              !s.isSelf && s.status !== 'blocked'
                ? `<button type="button" class="btn btn-ghost" data-admin-block="${s.id}">Bloquear</button>`
                : ''
            }
            ${
              !s.isSelf && s.status === 'blocked'
                ? `<button type="button" class="btn btn-ghost" data-admin-unblock="${s.id}">Desbloquear</button>`
                : ''
            }
            ${
              !s.isSelf
                ? `<button type="button" class="btn btn-ghost" style="color:var(--danger)" data-admin-delete="${s.id}">Excluir loja</button>`
                : ''
            }
          </div>`;
        list.appendChild(el);
      }
      list.querySelectorAll('[data-admin-liberar]').forEach((btn) => {
        btn.onclick = async () => {
          if (!(await askConfirm('Liberar esta loja por 1 ano?', {
            title: 'Liberar loja',
            confirmLabel: 'Sim',
            cancelLabel: 'Não',
          }))) return;
          try {
            await api(`/api/admin/stores/${btn.dataset.adminLiberar}/liberar`, {
              method: 'POST',
              body: '{}',
            });
            toast('Loja liberada por 1 ano');
            loadAdminStores();
          } catch (ex) {
            toast(ex.message);
          }
        };
      });
      list.querySelectorAll('[data-admin-block]').forEach((btn) => {
        btn.onclick = async () => {
          if (!(await askConfirm('Bloquear esta loja? Ela poderá entrar só na tela de Assinatura.', {
            title: 'Bloquear loja',
            confirmLabel: 'Sim',
            cancelLabel: 'Não',
            danger: true,
          }))) return;
          try {
            await api(`/api/admin/stores/${btn.dataset.adminBlock}/block`, { method: 'POST', body: '{}' });
            toast('Loja bloqueada');
            loadAdminStores();
          } catch (ex) {
            toast(ex.message);
          }
        };
      });
      list.querySelectorAll('[data-admin-unblock]').forEach((btn) => {
        btn.onclick = async () => {
          try {
            await api(`/api/admin/stores/${btn.dataset.adminUnblock}/unblock`, { method: 'POST', body: '{}' });
            toast('Loja desbloqueada (status active)');
            loadAdminStores();
          } catch (ex) {
            toast(ex.message);
          }
        };
      });
      list.querySelectorAll('[data-admin-delete]').forEach((btn) => {
        btn.onclick = async () => {
          if (!(await askConfirm('EXCLUIR esta loja e TODOS os dados dela? Não tem volta.', {
            title: 'Excluir loja',
            confirmLabel: 'Sim, excluir',
            cancelLabel: 'Não',
            danger: true,
          }))) return;
          if (!(await askConfirm('Confirma exclusão permanente dos dados desta loja?', {
            title: 'Confirmar exclusão',
            confirmLabel: 'Sim',
            cancelLabel: 'Não',
            danger: true,
          }))) return;
          try {
            await api(`/api/admin/stores/${btn.dataset.adminDelete}`, { method: 'DELETE' });
            toast('Loja excluída');
            loadAdminStores();
          } catch (ex) {
            toast(ex.message);
          }
        };
      });
    } catch (ex) {
      if (err) {
        err.textContent = ex.message;
        err.classList.remove('hidden');
      } else toast(ex.message);
    }
  }

  /* ---- Modal helpers ---- */
  /**
   * Confirmação no estilo do app (Sim/Não), sem o alerta feio do navegador
   * "minhacomandaa.online diz".
   */
  let pendingConfirmResolve = null;

  function askConfirm(message, opts = {}) {
    const confirmLabel = opts.confirmLabel || 'Sim';
    const cancelLabel = opts.cancelLabel || 'Não';
    const danger = !!opts.danger;
    const title = opts.title || 'Confirmar';
    return new Promise((resolve) => {
      if (typeof pendingConfirmResolve === 'function') {
        const prev = pendingConfirmResolve;
        pendingConfirmResolve = null;
        try { prev(false); } catch (_) {}
      }
      const card = $('#modal-card');
      if (!card) {
        resolve(false);
        return;
      }
      pendingConfirmResolve = resolve;
      const body = String(message || '')
        .split('\n')
        .map((line) => escapeHtml(line))
        .join('<br/>');
      const confirmClass = danger ? 'btn btn-danger' : 'btn btn-primary';
      card.innerHTML = `
        <h2>${escapeHtml(title)}</h2>
        <p class="confirm-msg" style="margin:14px 0;line-height:1.45">${body}</p>
        <div class="modal-actions" style="display:flex;gap:8px">
          <button type="button" class="btn btn-ghost" id="btn-ask-cancel" style="flex:1">${escapeHtml(cancelLabel)}</button>
          <button type="button" class="${confirmClass}" id="btn-ask-ok" style="flex:1">${escapeHtml(confirmLabel)}</button>
        </div>`;
      openModal();
      const finish = (val) => {
        if (pendingConfirmResolve !== resolve) return;
        pendingConfirmResolve = null;
        $('#modal').classList.add('hidden');
        $('#modal-card').innerHTML = '';
        resolve(val);
      };
      const okBtn = $('#btn-ask-ok');
      const cancelBtn = $('#btn-ask-cancel');
      if (okBtn) okBtn.onclick = () => finish(true);
      if (cancelBtn) cancelBtn.onclick = () => finish(false);
    });
  }

  function openModal() {
    $('#modal').classList.remove('hidden');
  }
  function closeModal() {
    if (typeof pendingConfirmResolve === 'function') {
      const r = pendingConfirmResolve;
      pendingConfirmResolve = null;
      try { r(false); } catch (_) {}
    }
    const modal = $('#modal');
    if (modal) modal.classList.add('hidden');
    const card = $('#modal-card');
    if (card) card.innerHTML = '';
  }
  $('#modal').addEventListener('click', (e) => {
    if (e.target.matches('[data-close], .modal-backdrop')) closeModal();
  });



  function orderItemCategory(it) {
    if (!it) return '';
    if (it.categoryName) return String(it.categoryName).trim();
    if (typeof it.category === 'string') return it.category.trim();
    if (it.category && it.category.name) return String(it.category.name).trim();
    return '';
  }

  function orderItemLabelText(it) {
    const name = String((it && (it.product_name || it.name)) || '').trim();
    const cat = orderItemCategory(it);
    if (cat && name && !name.toLowerCase().startsWith(cat.toLowerCase() + ' ·')) {
      return `${cat} · ${name}`;
    }
    return name || cat;
  }

  function orderItemLabelHtml(it) {
    let name = String((it && (it.product_name || it.name)) || '').trim();
    let cat = orderItemCategory(it);
    if (!cat && name.includes(' · ')) {
      const parts = name.split(' · ');
      cat = parts.shift().trim();
      name = parts.join(' · ').trim();
    } else if (cat && name.toLowerCase().startsWith(cat.toLowerCase() + ' · ')) {
      name = name.slice(cat.length + 3).trim();
    }
    if (cat && name) {
      return `<span class="item-cat-chip">${escapeHtml(cat)}</span><span class="item-prod-name">${escapeHtml(name)}</span>`;
    }
    return escapeHtml(name || cat);
  }

  function productCategoryName(p) {
    if (!p) return '';
    if (p.category && p.category.name) return String(p.category.name).trim();
    if (p.categoryName) return String(p.categoryName).trim();
    return '';
  }

  function productLabelHtml(p, opts = {}) {
    const name = String((p && p.name) || '').trim();
    const cat = productCategoryName(p);
    if (cat && opts.chip !== false) {
      return `<span class="item-cat-chip">${escapeHtml(cat)}</span><span class="item-prod-name">${escapeHtml(name)}</span>`;
    }
    if (cat && name) return `<strong>${escapeHtml(cat)}</strong> · ${escapeHtml(name)}`;
    return escapeHtml(name);
  }

  /* ---- Customer orders (praia/lanchonete QR) ---- */
  function updatePedidosBadge(count) {
    state.pendingOrdersCount = Math.max(0, Number(count) || 0);
    const badge = $('#nav-pedidos-badge');
    if (!badge) return;
    if (state.pendingOrdersCount > 0 && state.appMode === 'comanda') {
      badge.textContent = state.pendingOrdersCount > 99 ? '99+' : String(state.pendingOrdersCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    renderOrderLiveChip();
  }

  function getOrderAudioCtx() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!getOrderAudioCtx._ctx) getOrderAudioCtx._ctx = new Ctx();
    return getOrderAudioCtx._ctx;
  }

  function updateAudioUnlockUi() {
    const show = orderAlertUnlockVisible();
    for (const id of ['btn-ativar-alertas', 'btn-ativar-alertas-top']) {
      const el = $('#' + id);
      if (el) el.classList.toggle('hidden', !show);
    }
    // Top unlock CTA lives inside the live banner strip
    const wrap = $('#order-live-banner');
    if (show && wrap) wrap.classList.remove('hidden');
    else if (typeof renderOrderLiveChip === 'function') renderOrderLiveChip();
  }

  function unlockOrderAudio() {
    try {
      const ctx = getOrderAudioCtx();
      if (!ctx) {
        state.audioNeedsUnlock = false;
        updateAudioUnlockUi();
        return Promise.resolve(false);
      }
      return ctx
        .resume()
        .then(() => {
          try {
            const buffer = ctx.createBuffer(1, 1, 22050);
            const src = ctx.createBufferSource();
            src.buffer = buffer;
            src.connect(ctx.destination);
            src.start(0);
          } catch (_) {
            /* ignore */
          }
          const ok = ctx.state === 'running';
          state.audioUnlocked = ok;
          state.audioNeedsUnlock = !ok;
          updateAudioUnlockUi();
          return ok;
        })
        .catch(() => {
          state.audioNeedsUnlock = true;
          state.audioUnlocked = false;
          updateAudioUnlockUi();
          return false;
        });
    } catch (_) {
      state.audioNeedsUnlock = true;
      updateAudioUnlockUi();
      return Promise.resolve(false);
    }
  }

  function bindAudioUnlockGestures() {
    if (bindAudioUnlockGestures._bound) return;
    bindAudioUnlockGestures._bound = true;
    const handler = () => {
      unlockOrderAudio().then((ok) => {
        if (ok) {
          document.removeEventListener('pointerdown', handler, true);
          document.removeEventListener('touchstart', handler, true);
          document.removeEventListener('keydown', handler, true);
        }
      });
    };
    document.addEventListener('pointerdown', handler, true);
    document.addEventListener('touchstart', handler, true);
    document.addEventListener('keydown', handler, true);
  }

  function playOrderBeep() {
    try {
      const ctx = getOrderAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        state.audioNeedsUnlock = true;
        updateAudioUnlockUi();
        ctx.resume().catch(() => {});
      }
      const tone = (freq, when, dur, peak) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, when);
        gain.gain.setValueAtTime(0.0001, when);
        gain.gain.exponentialRampToValueAtTime(peak, when + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(when);
        osc.stop(when + dur + 0.03);
      };
      const now = ctx.currentTime;
      // Two short clear tones (notification-style chime)
      tone(880, now, 0.15, 0.24);
      tone(1175, now + 0.17, 0.2, 0.28);
      if (ctx.state === 'running') {
        state.audioUnlocked = true;
        state.audioNeedsUnlock = false;
        updateAudioUnlockUi();
      } else {
        state.audioNeedsUnlock = true;
        updateAudioUnlockUi();
      }
    } catch (_) {
      state.audioNeedsUnlock = true;
      updateAudioUnlockUi();
    }
  }

  function vibrateOrderAlert() {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([200, 100, 200, 100, 400]);
      }
    } catch (_) {
      /* optional */
    }
  }

  function flashDocumentTitle(name) {
    const who = String(name || 'Cliente').trim() || 'Cliente';
    const base = state.storeName || 'Minha Comanda';
    state.titleFlashBase = base;
    if (state.titleFlashTimer) clearInterval(state.titleFlashTimer);
    let tick = 0;
    document.title = `🛎️ ${who} pediu!`;
    state.titleFlashTimer = setInterval(() => {
      tick += 1;
      if (tick % 2 === 0) {
        document.title = `🛎️ Novo pedido`;
      } else {
        const n = Math.max(0, Number(state.unseenNewOrders) || 0);
        document.title = n > 0 ? `(${n}) ${base}` : base;
      }
      if (tick >= 10) {
        clearInterval(state.titleFlashTimer);
        state.titleFlashTimer = null;
        const n = Math.max(0, Number(state.unseenNewOrders) || 0);
        document.title = n > 0 ? `(${n}) ${base}` : base;
      }
    }, 700);
  }

  function restoreDocumentTitle() {
    if (state.titleFlashTimer) {
      clearInterval(state.titleFlashTimer);
      state.titleFlashTimer = null;
    }
    const base = state.storeName || 'Minha Comanda';
    const n = Math.max(0, Number(state.unseenNewOrders) || 0);
    document.title = n > 0 ? `(${n}) ${base}` : base;
  }

  function tryOrderNotification(name) {
    try {
      if (typeof window === 'undefined' || !window.isSecureContext) return;
      if (!('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;
      const who = String(name || 'Cliente').trim() || 'Cliente';
      const n = new Notification('Novo pedido', {
        body: `${who} fez um pedido`,
        tag: 'minha-comanda-order',
        silent: true,
      });
      setTimeout(() => {
        try {
          n.close();
        } catch (_) {
          /* ignore */
        }
      }, 6000);
    } catch (_) {
      /* optional — HTTP IP has no Notification */
    }
  }

  function fireNewOrderAlert(name) {
    showOrderLiveToast(name);
    vibrateOrderAlert();
    playOrderBeep();
    flashDocumentTitle(name);
    tryOrderNotification(name);
  }

  function orderAlertUnlockVisible() {
    return (
      !!state.audioNeedsUnlock &&
      !state.audioUnlocked &&
      state.appMode === 'comanda' &&
      !!state.token &&
      !state.subscriptionLocked
    );
  }

  function renderOrderLiveChip() {
    const chip = $('#order-live-chip');
    const wrap = $('#order-live-banner');
    if (!chip) return;
    const n = Math.max(0, Number(state.unseenNewOrders) || 0);
    if (n > 0 && state.appMode === 'comanda') {
      chip.textContent = n === 1 ? '1 pedido novo' : `${n} pedidos novos`;
      chip.classList.remove('hidden');
      if (wrap) wrap.classList.remove('hidden');
    } else {
      chip.classList.add('hidden');
      const toastEl = $('#order-live-toast');
      const toastHidden = !toastEl || toastEl.classList.contains('hidden');
      if (wrap && toastHidden && !orderAlertUnlockVisible()) {
        wrap.classList.add('hidden');
      } else if (wrap && orderAlertUnlockVisible()) {
        wrap.classList.remove('hidden');
      }
    }
  }

  function showOrderLiveToast(name) {
    const toastEl = $('#order-live-toast');
    const wrap = $('#order-live-banner');
    if (!toastEl || !wrap) return;
    const who = String(name || 'Cliente').trim() || 'Cliente';
    toastEl.textContent = `${who} fez um pedido`;
    wrap.classList.remove('hidden');
    toastEl.classList.remove('hidden');
    toastEl.classList.remove('order-live-toast--pulse');
    void toastEl.offsetWidth;
    toastEl.classList.add('order-live-toast--pulse');
    if (state.orderLiveToastTimer) clearTimeout(state.orderLiveToastTimer);
    state.orderLiveToastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
      toastEl.classList.remove('order-live-toast--pulse');
      renderOrderLiveChip();
      const chip = $('#order-live-chip');
      if (state.unseenNewOrders <= 0 && (!chip || chip.classList.contains('hidden'))) {
        wrap.classList.add('hidden');
      }
    }, 8000);
  }

  function markNewOrdersViewed() {
    state.unseenNewOrders = 0;
    state.lastNewOrderName = '';
    const toastEl = $('#order-live-toast');
    if (toastEl) toastEl.classList.add('hidden');
    renderOrderLiveChip();
    restoreDocumentTitle();
  }

  function processPendingPoll(data) {
    const count = data && data.count != null ? Number(data.count) : 0;
    const pending = Array.isArray(data && data.pending) ? data.pending : [];
    const ids = pending.map((p) => Number(p.id)).filter((n) => Number.isFinite(n));
    updatePedidosBadge(count);

    if (!state.pendingIdsBootstrapped) {
      state.knownPendingIds = ids.slice();
      state.pendingIdsBootstrapped = true;
      return;
    }

    const known = new Set((state.knownPendingIds || []).map(Number));
    const newcomers = pending.filter((p) => !known.has(Number(p.id)));
    state.knownPendingIds = ids.slice();

    if (!newcomers.length) return;
    state.unseenNewOrders = Math.max(0, Number(state.unseenNewOrders) || 0) + newcomers.length;
    const latest = newcomers[0];
    state.lastNewOrderName = (latest && latest.client_name) || 'Cliente';
    if (state.view !== 'pedidos') {
      fireNewOrderAlert(state.lastNewOrderName);
    } else {
      // Already on Pedidos: still vibrate + sound, skip banner spam
      vibrateOrderAlert();
      playOrderBeep();
      markNewOrdersViewed();
    }
    renderOrderLiveChip();
  }

  async function refreshPendingOrdersBadge() {
    if (state.appMode !== 'comanda' || !state.token) return;
    try {
      const data = await api('/api/customer-orders/pending-count');
      processPendingPoll(data);
    } catch (_) {
      /* ignore — PDV or locked */
    }
  }

  async function loadCustomerOrders() {
    try {
      const orders = await api('/api/customer-orders?status=pending');
      updatePedidosBadge(orders.length);
      state.knownPendingIds = orders.map((o) => Number(o.id)).filter((n) => Number.isFinite(n));
      state.pendingIdsBootstrapped = true;
      markNewOrdersViewed();
      renderCustomerOrders(orders);
    } catch (e) {
      toast(e.message);
    }
  }

  function renderCustomerOrders(orders) {
    const list = $('#lista-pedidos');
    const empty = $('#pedidos-empty');
    if (!list) return;
    list.innerHTML = '';
    if (!orders.length) {
      if (empty) empty.classList.remove('hidden');
      return;
    }
    if (empty) empty.classList.add('hidden');
    for (const o of orders) {
      const itemsHtml = (o.items || [])
        .map(
          (it) =>
            `<li class="pedido-item-line"><span class="pedido-item-qty">${Number(it.qty) || 0}×</span> ${orderItemLabelHtml(it)}</li>`
        )
        .join('');
      const el = document.createElement('div');
      el.className = 'card pedido-card';
      el.innerHTML = `
        <div style="flex:1">
          <h3>${escapeHtml(o.client_name || 'Cliente')} pediu</h3>
          <ul class="pedido-items">${itemsHtml}</ul>
          <p class="meta">${fmtDate(o.created_at)}${o.note ? ' · ' + escapeHtml(o.note) : ''}</p>
          <div class="price" style="margin-top:6px">${money(o.total)}</div>
        </div>
        <div class="pedido-actions">
          <button type="button" class="btn btn-success" data-accept="${o.id}">Aceitar</button>
          <button type="button" class="btn btn-ghost" data-reject="${o.id}">Recusar</button>
        </div>`;
      list.appendChild(el);
    }
  }

  async function acceptCustomerOrder(id) {
    try {
      await api(`/api/customer-orders/${id}/accept`, { method: 'POST', body: '{}' });
      toast('Pedido aceito — itens na comanda');
      loadCustomerOrders();
      if (state.view === 'comandas') loadTabs();
    } catch (e) {
      toast(e.message);
      loadCustomerOrders();
    }
  }

  async function rejectCustomerOrder(id) {
    const note = prompt('Motivo da recusa (opcional):') || '';
    try {
      await api(`/api/customer-orders/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      toast('Pedido recusado');
      loadCustomerOrders();
    } catch (e) {
      toast(e.message);
    }
  }

  document.addEventListener('click', (e) => {
    const acc = e.target.closest('[data-accept]');
    if (acc) {
      acceptCustomerOrder(acc.dataset.accept);
      return;
    }
    const rej = e.target.closest('[data-reject]');
    if (rej) {
      rejectCustomerOrder(rej.dataset.reject);
    }
  });

  async function fetchCustomerQr() {
    return api('/api/customer-portal/qr');
  }

  function openCustomerQrModal(data) {
    const card = $('#modal-card');
    card.innerHTML = `
      <h2>QR do cliente</h2>
      <p class="hint">Clientes escaneiam e pedem na comanda (nome = código da comanda).</p>
      <img src="${data.qrDataUrl}" alt="QR do cliente" style="display:block;margin:12px auto;width:240px;height:240px;border-radius:12px;background:#fff" />
      <input id="modal-qr-url" type="text" readonly value="${escapeAttr(data.url)}" style="width:100%;min-height:44px;padding:8px;border:1px solid var(--border);border-radius:10px;font-size:0.9rem" />
      <div class="modal-actions" style="flex-direction:column;gap:8px">
        <button type="button" class="btn btn-primary" id="btn-modal-copy-qr">Copiar link</button>
        <a class="btn btn-ghost" id="btn-modal-dl-qr" download="qr-cliente-${escapeAttr(data.slug || 'loja')}.png" href="${data.qrDataUrl}">Baixar QR</a>
        <button type="button" class="btn btn-ghost" data-close>Fechar</button>
      </div>`;
    openModal();
    $('#btn-modal-copy-qr').onclick = async () => {
      try {
        await navigator.clipboard.writeText(data.url);
        toast('Link copiado');
      } catch {
        $('#modal-qr-url').select();
        toast('Selecione e copie o link');
      }
    };
  }

  async function showCustomerQr() {
    try {
      const data = await fetchCustomerQr();
      if (data.slug) state.storeSlug = data.slug;
      openCustomerQrModal(data);
    } catch (e) {
      toast(e.message || 'Falha ao gerar QR');
    }
  }

  async function loadCustomerQrIntoConfig() {
    const wrap = $('#cfg-qr-cliente');
    if (!wrap || state.appMode !== 'comanda') return;
    wrap.classList.remove('hidden');
    try {
      const data = await fetchCustomerQr();
      if (data.slug) state.storeSlug = data.slug;
      const img = $('#cfg-qr-img');
      const url = $('#cfg-qr-url');
      if (img) {
        img.src = data.qrDataUrl;
        img.classList.remove('hidden');
      }
      if (url) url.value = data.url || '';
    } catch (e) {
      console.warn('QR config', e.message);
    }
  }


  const orderLiveToastBtn = $('#order-live-toast');
  if (orderLiveToastBtn) {
    orderLiveToastBtn.addEventListener('click', () => {
      unlockOrderAudio();
      markNewOrdersViewed();
      navigate('pedidos');
    });
  }
  const orderLiveChipBtn = $('#order-live-chip');
  if (orderLiveChipBtn) {
    orderLiveChipBtn.addEventListener('click', () => {
      unlockOrderAudio();
      markNewOrdersViewed();
      navigate('pedidos');
    });
  }

  /* ---- Web Push (background / screen off) ---- */
  function isHttpsContext() {
    try {
      return typeof window !== 'undefined' && !!window.isSecureContext && location.protocol === 'https:';
    } catch (_) {
      return false;
    }
  }

  function setPushStatus(msg) {
    for (const id of ['push-status', 'cfg-push-status']) {
      const el = $('#' + id);
      if (el) el.textContent = msg || '';
    }
  }

  async function registerSellerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
      try {
        await reg.update();
      } catch (_) {
        /* ignore */
      }
      return reg;
    } catch (e) {
      console.warn('[push] SW register failed', e);
      return null;
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (String(base64String).length % 4)) % 4);
    const base64 = (String(base64String) + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function refreshPushStatusUi() {
    if (!isHttpsContext() || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setPushStatus('Push disponível só em HTTPS (ou instale o app).');
      return;
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        setPushStatus('Notificações push ativas neste aparelho.');
      } else if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
        setPushStatus('Permissão bloqueada no navegador. Libere nas configurações do site.');
      } else {
        setPushStatus('Toque em “Ativar notificações push” para receber pedidos com a tela desligada.');
      }
    } catch (_) {
      setPushStatus('');
    }
  }

  async function activateWebPush() {
    if (!isHttpsContext()) {
      toast('Push só funciona em HTTPS');
      setPushStatus('Abra https://minhacomandaa.online para ativar.');
      return false;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      toast('Este navegador não suporta Web Push');
      setPushStatus('Navegador sem suporte a Web Push. No iPhone: Adicionar à Tela de Início (Safari).');
      return false;
    }
    try {
      let perm = Notification.permission;
      if (perm !== 'granted') {
        perm = await Notification.requestPermission();
      }
      if (perm !== 'granted') {
        toast('Permissão de notificação negada');
        setPushStatus('Permissão negada — ative nas configurações do navegador.');
        return false;
      }
      const reg = (await registerSellerServiceWorker()) || (await navigator.serviceWorker.ready);
      if (!reg) {
        toast('Não foi possível registrar o service worker');
        return false;
      }
      const vapid = await api('/api/push/vapid-public');
      const key = vapid && vapid.publicKey;
      if (!key) throw new Error('Chave VAPID indisponível');
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(key),
        });
      }
      const json = sub.toJSON();
      await api('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: json.keys,
        }),
      });
      setPushStatus('Notificações push ativas neste aparelho.');
      toast('Notificações push ativadas');
      return true;
    } catch (e) {
      console.warn('[push] activate failed', e);
      toast(e.message || 'Falha ao ativar push');
      setPushStatus(e.message || 'Falha ao ativar push');
      return false;
    }
  }

  function bindPushUi() {
    if (bindPushUi._bound) return;
    bindPushUi._bound = true;
    const btn = $('#btn-ativar-push');
    if (btn) btn.addEventListener('click', (ev) => { ev.preventDefault(); activateWebPush(); });
    const btnCfg = $('#btn-cfg-ativar-push');
    if (btnCfg) btnCfg.addEventListener('click', (ev) => { ev.preventDefault(); activateWebPush(); });
  }

  function onActivateAlertsClick(ev) {
    if (ev) ev.preventDefault();
    unlockOrderAudio().then((ok) => {
      if (ok) {
        playOrderBeep();
        vibrateOrderAlert();
        toast('Alertas de pedido ativados');
      } else {
        state.audioNeedsUnlock = true;
        updateAudioUnlockUi();
        toast('Toque de novo para liberar o som');
      }
    });
  }
  const btnAtivar = $('#btn-ativar-alertas');
  if (btnAtivar) btnAtivar.addEventListener('click', onActivateAlertsClick);
  const btnAtivarTop = $('#btn-ativar-alertas-top');
  if (btnAtivarTop) btnAtivarTop.addEventListener('click', onActivateAlertsClick);

  const btnQrCliente = $('#btn-qr-cliente');
  if (btnQrCliente) btnQrCliente.addEventListener('click', showCustomerQr);
  const btnCfgCopy = $('#btn-cfg-copy-qr-url');
  if (btnCfgCopy) {
    btnCfgCopy.addEventListener('click', async () => {
      const url = $('#cfg-qr-url') ? $('#cfg-qr-url').value : '';
      if (!url) return toast('Gere o QR primeiro');
      try {
        await navigator.clipboard.writeText(url);
        toast('Link copiado');
      } catch {
        $('#cfg-qr-url').select();
        toast('Selecione e copie');
      }
    });
  }
  const btnCfgDl = $('#btn-cfg-download-qr');
  if (btnCfgDl) {
    btnCfgDl.addEventListener('click', () => {
      const img = $('#cfg-qr-img');
      if (!img || !img.src) return toast('QR ainda não carregado');
      const a = document.createElement('a');
      a.href = img.src;
      a.download = `qr-cliente-${state.storeSlug || 'loja'}.png`;
      a.click();
    });
  }
  const btnCfgRefresh = $('#btn-cfg-refresh-qr');
  if (btnCfgRefresh) btnCfgRefresh.addEventListener('click', () => loadCustomerQrIntoConfig());


  /* ---- Polling ---- */
  function startPoll() {
    stopPoll();
    state.pollTimer = setInterval(() => {
      runOfflineDayRollover();
      return; // offline: sem pedidos de cliente; nada para sincronizar
      if (state.appMode === 'comanda') refreshPendingOrdersBadge();
      if (state.view === 'comandas') loadTabs();
      else if (state.view === 'comanda' && state.currentTab) {
        loadTab(state.currentTab.id);
      } else if (state.view === 'pedidos') {
        loadCustomerOrders();
      }
    }, 2500);
  }
  function stopPoll() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, '&#39;');
  }
  function fmtDate(iso) {
    if (!iso) return '';
    // SQLite datetime is UTC-ish; show local BR
    const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }


  /* ---- Categorias / pastas (PDV + praia/lanchonete) ---- */
  async function deleteCategoryFolder(id) {
    if (!(await askConfirm('Excluir esta pasta? Produtos ficam em Sem categoria.', {
      title: 'Excluir pasta',
      confirmLabel: 'Sim',
      cancelLabel: 'Não',
      danger: true,
    }))) return;
    try {
      await api(`/api/categories/${id}`, { method: 'DELETE' });
      if (Number(state.produtosFolderId) === Number(id)) state.produtosFolderId = null;
      await loadProductsAdmin();
      toast('Pasta excluída');
    } catch (e) {
      toast(e.message);
    }
  }

  function editCategory(id) {
    const c = id ? (state.categories || []).find((x) => Number(x.id) === Number(id)) : null;
    const card = $('#modal-card');
    const hidChecked =
      c && (Number(c.hidden_from_customer) === 1 || c.hidden_from_customer === true);
    card.innerHTML = `
      <h2>${c ? 'Editar pasta' : 'Nova pasta'}</h2>
      <form id="form-cat-edit" autocomplete="off" onsubmit="return false">
      <label style="font-weight:700;display:block;margin:8px 0 4px">Nome</label>
      <input id="cat-name" type="text" maxlength="60" autocomplete="off" value="${c ? escapeAttr(c.name) : ''}" style="width:100%;min-height:48px;font-size:1.1rem;padding:10px;border:2px solid var(--border);border-radius:10px" />
      <label style="font-weight:700;display:block;margin:12px 0 4px">Ícone (emoji)</label>
      <input id="cat-icon" type="text" maxlength="200" autocomplete="off" value="${c ? escapeAttr(c.icon || '📦') : '📦'}" placeholder="Emoji ou /img/categories/..." style="width:100%;min-height:48px;font-size:1rem;padding:10px;border:2px solid var(--border);border-radius:10px" />
      <label class="folder-hide-check" style="display:flex;align-items:flex-start;gap:10px;margin:14px 0 4px;font-weight:600;line-height:1.35">
        <input id="cat-hidden-customer" type="checkbox" ${hidChecked ? 'checked' : ''} style="width:22px;height:22px;margin-top:2px;flex-shrink:0" />
        <span>Pasta só do painel <span style="display:block;font-weight:500;color:var(--muted);font-size:0.9rem">Ex.: pasta Extra</span></span>
      </label>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="button" class="btn btn-primary" id="save-cat">Salvar</button>
      </div>
      ${c ? '<button type="button" class="btn btn-danger btn-block" id="del-cat" style="margin-top:8px">Excluir pasta</button>' : ''}
      </form>`;
    openModal();
    $('#save-cat').onclick = async () => {
      const name = ($('#cat-name') && $('#cat-name').value.trim()) || '';
      const icon = ($('#cat-icon') && $('#cat-icon').value.trim()) || '📦';
      const hiddenEl = $('#cat-hidden-customer');
      let hidden_from_customer = !!(hiddenEl && hiddenEl.checked);
      if (name.trim().toLowerCase() === 'extra') hidden_from_customer = true;
      if (!name) return toast('Informe o nome');
      try {
        if (c) {
          await api(`/api/categories/${c.id}`, {
            method: 'PUT',
            body: JSON.stringify({ name, icon, hidden_from_customer }),
          });
          closeModal();
          await loadProductsAdmin();
          toast('Pasta salva');
        } else {
          const created = await api('/api/categories', {
            method: 'POST',
            body: JSON.stringify({ name, icon, hidden_from_customer }),
          });
          closeModal();
          await loadProductsAdmin();
          if (created && created.id) openProdutosFolder(created.id);
          toast('Pasta criada');
        }
      } catch (e) {
        toast(e.message);
      }
    };
    if (c && $('#del-cat')) {
      $('#del-cat').onclick = async () => {
        closeModal();
        await deleteCategoryFolder(c.id);
      };
    }
  }

  /* ---- PDV (mercearia / padaria / açougue) ---- */
  function pdvCartEntries() {
    return Object.entries(state.pdvCart)
      .map(([id, qty]) => ({ id: Number(id), qty: Number(qty) }))
      .filter((x) => x.qty > 0);
  }

  function pdvSubtotal() {
    let sum = 0;
    const byId = {};
    for (const p of state.pdvProducts) byId[p.id] = p;
    for (const { id, qty } of pdvCartEntries()) {
      const p = byId[id];
      if (p) sum += Number(p.price) * qty;
    }
    return Math.round(sum * 100) / 100;
  }

  function pdvTotals() {
    const sub = pdvSubtotal();
    const tipOn = !!( $('#pdv-include-tip') && $('#pdv-include-tip').checked );
    const tip = tipOn ? Math.round(sub * 0.1 * 100) / 100 : 0;
    const total = Math.round((sub + tip) * 100) / 100;
    return { sub, tip, total, tipOn };
  }

  function clearPdvCart() {
    state.pdvCart = {};
    state.pdvCartOpen = false;
    const obs = $('#pdv-obs');
    if (obs) obs.value = '';
    const tip = $('#pdv-include-tip');
    if (tip) tip.checked = false;
    renderPdv();
  }

  function setPdvCartOpen(open) {
    state.pdvCartOpen = !!open;
    const cart = $('#pdv-cart');
    const backdrop = $('#pdv-cart-backdrop');
    const fab = $('#btn-pdv-cart-fab');
    if (cart) cart.dataset.open = state.pdvCartOpen ? '1' : '0';
    if (backdrop) {
      backdrop.classList.toggle('hidden', !state.pdvCartOpen);
      backdrop.setAttribute('aria-hidden', state.pdvCartOpen ? 'false' : 'true');
    }
    if (fab) {
      fab.dataset.sheetOpen = state.pdvCartOpen ? '1' : '0';
      fab.setAttribute('aria-expanded', state.pdvCartOpen ? 'true' : 'false');
      fab.setAttribute('aria-label', state.pdvCartOpen ? 'Fechar carrinho' : 'Abrir carrinho');
    }
  }

  function setPdvQty(productId, qty) {
    const q = Math.max(0, Math.floor(Number(qty) || 0));
    if (q <= 0) delete state.pdvCart[productId];
    else state.pdvCart[productId] = q;
    // Close sheet only when cart becomes empty (last item removed), never auto-open on add
    if (!pdvCartEntries().length) state.pdvCartOpen = false;
    renderPdv();
  }

  async function loadPdv() {
    try {
      const [products, categories] = await Promise.all([
        api('/api/products'),
        api('/api/categories').catch(() => []),
      ]);
      state.pdvProducts = (products || []).filter((p) => Number(p.active) !== 0);
      state.categories = categories || [];
      renderPdvCatStrip();
      renderPdv();
    } catch (e) {
      toast(e.message || 'Falha ao carregar produtos');
    }
  }

  function renderPdvCatStrip() {
    const strip = $('#pdv-cat-strip');
    if (!strip) return;
    strip.innerHTML = '';
    if (state.appMode !== 'pdv') {
      strip.classList.add('hidden');
      return;
    }
    strip.classList.remove('hidden');
    const mk = (id, icon, label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pdv-cat-chip' + ((id == null && state.pdvCategoryId == null) || (id != null && Number(state.pdvCategoryId) === Number(id)) ? ' active' : '');
      btn.setAttribute('role', 'tab');
      btn.dataset.catId = id == null ? '' : String(id);
      btn.innerHTML = `<span class="pdv-cat-icon">${iconHtml(icon, 'pdv-cat-img')}</span><span>${escapeHtml(label)}</span>`;
      btn.addEventListener('click', () => {
        state.pdvCategoryId = id == null ? null : Number(id);
        renderPdvCatStrip();
        renderPdv();
      });
      return btn;
    };
    strip.appendChild(mk(null, '🛒', 'Todos'));
    for (const c of state.categories || []) {
      strip.appendChild(mk(c.id, c.icon || '📦', c.name));
    }
  }

  function filterPdvProducts(list, q, categoryId) {
    let rows = filterProducts(list, q);
    if (categoryId != null) {
      const cid = Number(categoryId);
      rows = rows.filter((p) => {
        const pid = p.categoryId != null ? p.categoryId : p.category_id;
        return pid != null && Number(pid) === cid;
      });
    }
    return rows;
  }

  function renderPdv() {
    const grid = $('#pdv-prod-grid');
    const empty = $('#pdv-empty-products');
    const searchEmpty = $('#pdv-search-empty');
    if (!grid) return;
    grid.innerHTML = '';
    const q = ($('#pdv-prod-search') && $('#pdv-prod-search').value) || '';
    const visible = filterPdvProducts(state.pdvProducts, q, state.pdvCategoryId);
    if (!state.pdvProducts.length) {
      if (empty) empty.classList.remove('hidden');
      if (searchEmpty) searchEmpty.classList.add('hidden');
    } else {
      if (empty) empty.classList.add('hidden');
      const filteredEmpty = visible.length === 0;
      if (searchEmpty) {
        searchEmpty.classList.toggle('hidden', !filteredEmpty);
        if (filteredEmpty) {
          searchEmpty.textContent =
            q || state.pdvCategoryId != null
              ? 'Nenhum produto encontrado.'
              : 'Nenhum produto encontrado.';
        }
      }
      for (const p of visible) {
        const qty = state.pdvCart[p.id] || 0;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pdv-prod-tile';
        btn.innerHTML =
          (qty ? `<span class="pdv-in-cart">${qty}×</span>` : '') +
          `<span class="pdv-prod-main">${productThumbHtml(p, 'prod-thumb prod-thumb--pdv')}<span class="pdv-prod-text"><strong>${escapeHtml(p.name)}</strong>` +
          (p.code ? `<span class="prod-code">${escapeHtml(String(p.code))}</span>` : '') +
          `<span class="pdv-price">${money(p.price)}</span></span></span>`;
        btn.addEventListener('click', () => setPdvQty(p.id, (state.pdvCart[p.id] || 0) + 1));
        grid.appendChild(btn);
      }
    }

    const itemsEl = $('#pdv-cart-items');
    const cartEmpty = $('#pdv-cart-empty');
    const byId = {};
    for (const p of state.pdvProducts) byId[p.id] = p;
    const entries = pdvCartEntries();
    if (itemsEl) {
      itemsEl.innerHTML = '';
      for (const { id, qty } of entries) {
        const p = byId[id];
        if (!p) continue;
        const line = document.createElement('div');
        line.className = 'pdv-cart-line';
        line.innerHTML = `
          <div>
            <div class="pdv-cart-line-name">${escapeHtml(p.name)}</div>
            <div class="pdv-cart-line-meta">${money(p.price)} · ${money(p.price * qty)}</div>
          </div>
          <div class="pdv-qty-controls">
            <button type="button" class="pdv-qminus" data-pid="${id}" aria-label="Diminuir">−</button>
            <span class="pdv-qty">${qty}</span>
            <button type="button" class="pdv-qplus" data-pid="${id}" aria-label="Aumentar">+</button>
          </div>`;
        itemsEl.appendChild(line);
      }
      $$('.pdv-qminus', itemsEl).forEach((b) => {
        b.addEventListener('click', () => setPdvQty(Number(b.dataset.pid), (state.pdvCart[b.dataset.pid] || 0) - 1));
      });
      $$('.pdv-qplus', itemsEl).forEach((b) => {
        b.addEventListener('click', () => setPdvQty(Number(b.dataset.pid), (state.pdvCart[b.dataset.pid] || 0) + 1));
      });
    }
    if (cartEmpty) cartEmpty.classList.toggle('hidden', entries.length > 0);

    const { sub, tip, total, tipOn } = pdvTotals();
    const breakdown = $('#pdv-breakdown');
    if (breakdown) {
      breakdown.classList.toggle('hidden', !tipOn);
      const sEl = $('#pdv-subtotal');
      const tEl = $('#pdv-tip');
      if (sEl) sEl.textContent = money(sub);
      if (tEl) tEl.textContent = money(tip);
    }
    const totalEl = $('#pdv-total');
    if (totalEl) totalEl.textContent = money(total);

    const hasItems = entries.length > 0;
    const itemCount = entries.reduce((n, e) => n + e.qty, 0);
    const cartEl = $('#pdv-cart');
    if (cartEl) cartEl.dataset.empty = hasItems ? '0' : '1';

    const badge = $('#pdv-cart-badge');
    if (badge) {
      if (itemCount > 0) {
        badge.textContent = itemCount > 99 ? '99+' : String(itemCount);
        badge.classList.remove('hidden');
        badge.setAttribute('aria-hidden', 'false');
      } else {
        badge.textContent = '0';
        badge.classList.add('hidden');
        badge.setAttribute('aria-hidden', 'true');
      }
    }

    setPdvCartOpen(state.pdvCartOpen);

    ['btn-pdv-pix', 'btn-pdv-pagar'].forEach((id) => {
      const b = $('#' + id);
      if (b) b.disabled = !hasItems;
    });
    updatePdvMachinePayBar(hasItems);
  }

  function updatePdvMachinePayBar(hasItems) {
    const provider = state.paymentProvider || 'none';
    const enabled = provider && provider !== 'none';
    const keysOk = state.paymentKeysConfigured === true;
    const hint = $('#pdv-machine-pay-hint');
    // PIX / Marcar pago never gated by provider; machine soft-fails without keys
    const ids = ['btn-pdv-charge-credit', 'btn-pdv-charge-debit', 'btn-pdv-charge-pix-machine'];
    for (const id of ids) {
      const btn = $('#' + id);
      if (!btn) continue;
      btn.disabled = !hasItems;
    }
    if (hint) {
      if (!enabled) {
        hint.textContent =
          'Opções paralelas: Pix QR, máquina, crédito/débito. Sem provedor a máquina avisa — Pix/Marcar pago seguem ok.';
      } else if (!keysOk) {
        hint.textContent = `Provedor: ${provider} — faltam chaves. Pix QR / Marcar pago continuam ok.`;
      } else {
        hint.textContent = `Provedor: ${provider} — opções paralelas; cobrança não trava outras vendas.`;
      }
    }
  }

  async function pdvCheckoutTab() {
    const entries = pdvCartEntries();
    if (!entries.length) throw new Error('Carrinho vazio');
    const note = ($('#pdv-obs') && $('#pdv-obs').value.trim()) || '';
    const include_tip = !!( $('#pdv-include-tip') && $('#pdv-include-tip').checked );
    const tab = await api('/api/pdv/checkout', {
      method: 'POST',
      body: JSON.stringify({
        note,
        include_tip,
        items: entries.map((e) => ({ product_id: e.id, qty: e.qty })),
      }),
    });
    state.currentTab = tab;
    return tab;
  }

  async function pdvMarcarPago() {
    try {
      const { total } = pdvTotals();
      const note = ($('#pdv-obs') && $('#pdv-obs').value.trim()) || 'Balcão';
      if (!(await askConfirm(`Confirmar pagamento de ${money(total)} — ${note}?`, {
        title: 'Marcar como pago',
        confirmLabel: 'Sim',
        cancelLabel: 'Não',
      }))) return;
      const tab = await pdvCheckoutTab();
      const paid = await api(`/api/tabs/${tab.id}/pay`, { method: 'POST' });
      state.currentTab = paid;
      clearPdvCart();
      toast('Venda paga! Registrada no faturamento.');
    } catch (e) {
      toast(e.message || 'Falha na venda');
    }
  }

  async function pdvPix() {
    try {
      const tab = await pdvCheckoutTab();
      const pix = await api(`/api/tabs/${tab.id}/pix`);
      const card = $('#modal-card');
      card.innerHTML = `
        <h2>PIX — ${escapeHtml(tab.client_name)}</h2>
        <div class="pix-box">
          <div class="pix-amount">${money(pix.amount)}</div>
          <img src="${pix.qrDataUrl}" alt="QR Code PIX" />
          <p style="margin:8px 0;color:var(--muted);font-size:0.9rem">Escaneie o QR ou copie o código</p>
          <div class="pix-code">${escapeHtml(pix.payload)}</div>
        </div>
        <div class="modal-actions" style="flex-direction:column">
          <button class="btn btn-pix" id="btn-pdv-copy-pix">Copiar código PIX</button>
          <button class="btn btn-success" id="btn-pdv-pago-modal">Marcar como pago</button>
          <button class="btn btn-ghost" data-close>Fechar</button>
        </div>
        <p class="hint">Após o cliente pagar, toque em Marcar como pago. A venda entra no faturamento.</p>`;
      openModal();
      $('#btn-pdv-copy-pix').onclick = async () => {
        try {
          await navigator.clipboard.writeText(pix.payload);
          toast('Código PIX copiado!');
        } catch {
          toast('Falha ao copiar');
        }
      };
      $('#btn-pdv-pago-modal').onclick = async () => {
        try {
          const paid = await api(`/api/tabs/${tab.id}/pay`, { method: 'POST' });
          state.currentTab = paid;
          closeModal();
          clearPdvCart();
          toast('Venda paga! Registrada no faturamento.');
        } catch (ex) {
          toast(ex.message);
        }
      };
    } catch (e) {
      toast(e.message || 'Falha no Pix');
      if (/chave PIX/i.test(e.message || '')) navigate('config');
    }
  }

  async function pdvChargeMachine(method) {
    try {
      if (!state.paymentProvider || state.paymentProvider === 'none') {
        toast('Provedor não configurado — use Pix QR ou Marcar pago. Máquina opcional.');
        return;
      }
      if (state.paymentKeysConfigured !== true) {
        toast('Faltam chaves do provedor — use Pix QR ou Marcar pago enquanto isso.');
        return;
      }
      const picked = await pickPaymentDevice();
      if (picked === null) return;
      const deviceId = picked;
      const tab = await pdvCheckoutTab();
      toast('Enviando cobrança…');
      const result = await api(`/api/tabs/${tab.id}/charge`, {
        method: 'POST',
        body: JSON.stringify({ method, deviceId }),
      });
      if (result && result.ok && result.markPaid) {
        state.currentTab = result.tab || tab;
        closeModal();
        clearPdvCart();
        toast('Pago via ' + (result.provider || state.paymentProvider));
        return;
      }
      // Leave tab open for Marcar pago; clear cart so next sale is fresh
      clearPdvCart();
      state.currentTab = tab;
      showChargeResultModal(result || { error: 'Falha na cobrança' }, !!(result && result.ok));
    } catch (e) {
      showChargeResultModal({ error: e.message || 'Falha na cobrança' }, false);
    }
  }

  if ($('#btn-pdv-pagar')) $('#btn-pdv-pagar').addEventListener('click', () => pdvMarcarPago());
  if ($('#btn-pdv-pix')) $('#btn-pdv-pix').addEventListener('click', () => pdvPix());
  if ($('#btn-pdv-clear')) $('#btn-pdv-clear').addEventListener('click', () => clearPdvCart());
  if ($('#pdv-include-tip')) $('#pdv-include-tip').addEventListener('change', () => renderPdv());
  if ($('#btn-pdv-charge-credit')) $('#btn-pdv-charge-credit').addEventListener('click', () => pdvChargeMachine('credit'));
  if ($('#btn-pdv-charge-debit')) $('#btn-pdv-charge-debit').addEventListener('click', () => pdvChargeMachine('debit'));
  if ($('#btn-pdv-charge-pix-machine')) $('#btn-pdv-charge-pix-machine').addEventListener('click', () => pdvChargeMachine('pix'));
  if ($('#btn-pdv-cart-fab')) {
    $('#btn-pdv-cart-fab').addEventListener('click', () => {
      setPdvCartOpen(!state.pdvCartOpen);
    });
  }
  if ($('#btn-pdv-cart-close')) {
    $('#btn-pdv-cart-close').addEventListener('click', () => setPdvCartOpen(false));
  }
  if ($('#pdv-cart-backdrop')) {
    $('#pdv-cart-backdrop').addEventListener('click', () => setPdvCartOpen(false));
  }

  wireProdSearch('#pdv-prod-search', '#pdv-prod-search-clear', () => renderPdv());
  wireProdSearch('#admin-prod-search', '#admin-prod-search-clear', () => renderProductsAdmin());
  wireProdSearch('#comanda-prod-search', '#comanda-prod-search-clear', () => {
    if (state.currentTab) renderTab();
  });


  /* ---- Receipt deep-link (?abrirComanda=) from /r/:token ---- */
  function readAbrirComandaFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      const id = params.get('abrirComanda');
      if (id) state.pendingAbrirComanda = String(id);
    } catch (_) {
      /* ignore */
    }
  }

  function clearAbrirComandaParams() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('abrirComanda') && !url.searchParams.has('receipt')) return;
      url.searchParams.delete('abrirComanda');
      url.searchParams.delete('receipt');
      const q = url.searchParams.toString();
      history.replaceState({}, '', url.pathname + (q ? '?' + q : '') + url.hash);
    } catch (_) {
      /* ignore */
    }
  }

  async function tryOpenPendingAbrirComanda() {
    const raw = state.pendingAbrirComanda;
    if (raw == null || raw === '') return;
    state.pendingAbrirComanda = null;
    const tabId = Number(raw);
    if (!tabId) {
      clearAbrirComandaParams();
      return;
    }
    clearAbrirComandaParams();
    try {
      navigate('comanda');
      await loadTab(tabId);
      const name = (state.currentTab && state.currentTab.client_name) || 'cliente';
      toast(`Comanda de ${name} aberta pelo link`);
    } catch (e) {
      toast((e && e.message) || 'Não foi possível abrir a comanda');
      navigate('comandas');
    }
  }

  /* ---- Boot ---- */
  // Virada do dia: limpa do histórico as fechadas de dias anteriores (valor fica no faturamento)
  let lastRolloverCheck = 0;
  function runOfflineDayRollover() {
    if (Date.now() - lastRolloverCheck < 60000 || !state.token) return;
    lastRolloverCheck = Date.now();
    api('/api/tabs?status=closed').then(() => {
      if (state.view === 'comandas') loadTabs();
    }).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) runOfflineDayRollover(); });

  // Modo online opcional: quando chega algo de outro aparelho, atualiza a tela atual
  let syncRefreshTimer = null;
  window.addEventListener('pdr-sync-applied', () => {
    clearTimeout(syncRefreshTimer);
    syncRefreshTimer = setTimeout(async () => {
      if (!state.token) return;
      try {
        if (state.view === 'comandas') await loadTabs();
        else if (state.view === 'comanda' && state.currentTab) {
          const id = state.currentTab.id;
          try {
            const tab = await api(`/api/tabs/${id}`);
            state.currentTab = tab;
            renderTab();
          } catch (_) {
            toast('Esta comanda foi excluída em outro aparelho');
            navigate('comandas');
          }
        }
      } catch (_) {}
    }, 150);
  });

  // Guarda o app no aparelho para abrir sem internet
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch((e) => console.warn('SW', e));
    });
  }

  async function boot() {
    hardenSecretFields();
    readAbrirComandaFromUrl();

    if (!state.token) {
      showLogin();
      return;
    }
    try {
      const me = await api('/api/me');
      state.storeName = me.storeName || 'Minha Loja';
      state.storeId = me.storeId || null;
      state.isPlatformAdmin = !!me.isPlatformAdmin;
      state.paymentProvider = me.paymentProvider || 'none';
      state.paymentKeysConfigured = !!me.paymentKeysConfigured;
      state.paymentDevices = Array.isArray(me.paymentDevices) ? me.paymentDevices : [];
      applySubscriptionFields(me);
      applyBusinessTypeFields(me);
      if (PRAIA_ONLY_MODE) {
        state.appMode = 'comanda';
        state.businessType = 'praia';
        state.subscriptionLocked = false;
        state.subscriptionStatus = 'active';
        state.isPlatformAdmin = false;
      }
      showApp();
      await tryOpenPendingAbrirComanda();
    } catch (ex) {
      if (ex && /excluída|indisponível/i.test(ex.message || '')) {
        const err = $('#login-error');
        if (err) {
          err.textContent = ex.message;
          err.classList.remove('hidden');
        }
      }
      // If locked, /api/me still succeeds — gate handled in showApp
      if (state.subscriptionLocked && state.token) {
        showApp();
        return;
      }
      showLogin();
    }
  }

  const btnSubRefresh = $('#btn-sub-refresh');
  if (btnSubRefresh) btnSubRefresh.addEventListener('click', () => refreshSubscriptionStatus());
  const btnSubLogout = $('#btn-sub-logout');
  if (btnSubLogout) btnSubLogout.addEventListener('click', () => logout(true));

  boot();
})();
