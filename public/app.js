(function () {
  'use strict';

  // In-memory auth token only (never persisted in localStorage/sessionStorage)
  let authToken = '';
  let authState = { configured: true, mode: 'env', authenticated: false };
  let latestStatus = null;
  let latestSessions = [];
  let pendingDeleteId = null;
  let activeSheet = null;
  let memorySamples = [];
  let toastTimer = null;

  const MAX_MEMORY_SAMPLES = 12;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, function (char) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[char];
    });
  }

  function formatUptime(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return h + 'j ' + m + 'm aktif';
    if (m > 0) return m + 'm ' + sec + 'd aktif';
    return sec + 'd aktif';
  }

  function formatShortTime(date) {
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  }

  function parseMemoryMb(status) {
    if (status && status.system && Number.isFinite(status.system.memoryBytes)) {
      return Math.round(status.system.memoryBytes / 1024 / 1024);
    }
    const raw = status && status.system ? String(status.system.memory || '0') : '0';
    return parseInt(raw.replace(/[^0-9]/g, ''), 10) || 0;
  }

  function showToast(message) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('is-visible');
    }, 2400);
  }

  function showCreateFeedback(message, type) {
    const el = document.getElementById('create-feedback');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden', 'is-error', 'is-success');
    if (type === 'error') el.classList.add('is-error');
    if (type === 'success') el.classList.add('is-success');
  }

  function clearCreateFeedback() {
    const el = document.getElementById('create-feedback');
    if (!el) return;
    el.textContent = '';
    el.classList.add('hidden');
  }

  async function apiFetch(url, options) {
    const opts = options ? Object.assign({}, options) : {};
    const headers = new Headers(opts.headers || {});
    if (authToken) {
      headers.set('Authorization', 'Bearer ' + authToken);
    }
    opts.headers = headers;
    return fetch(url, opts);
  }

  function statusDeltaClass(status) {
    if (status === 'ONLINE') return 'delta-green';
    if (status === 'PAIRING') return 'delta-blue';
    if (status === 'CONNECTING' || status === 'RECONNECTING') return 'delta-amber';
    return 'delta-neutral';
  }

  function renderCategoryBars(containerId, categoryCounts, isLarge) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const entries = Object.entries(categoryCounts || {});
    if (entries.length === 0) {
      el.innerHTML = '';
      return;
    }
    const maxVal = Math.max(1, ...entries.map(function (item) { return Number(item[1]) || 0; }));
    const displayEntries = entries.slice(0, 4);

    const labelMap = {
      grup: 'GRUP',
      main: 'MAIN',
      owner: 'OWNER',
      tools: 'TOOLS',
      onln: 'ONLINE',
      pair: 'PAIR',
      offl: 'OFFLINE',
      sisa: 'SISA'
    };

    el.innerHTML = displayEntries.map(function (entry) {
      const cat = String(entry[0] || '');
      const val = Number(entry[1]) || 0;
      const pct = Math.max(16, Math.round((val / maxVal) * 100));
      const isPeak = val === maxVal && val > 0;
      const shortLabel = labelMap[cat.toLowerCase()] || cat.slice(0, 6).toUpperCase();
      if (isLarge) {
        return (
          '<div class="sheet-bar-col">' +
            '<span class="sheet-bar-val tabular">' + val + '</span>' +
            '<div class="sheet-bar-rect' + (isPeak ? ' is-peak' : '') + '" style="height:' + pct + '%;"></div>' +
            '<span class="sheet-bar-lbl">' + escapeHtml(shortLabel) + '</span>' +
          '</div>'
        );
      }
      return (
        '<div class="mini-bar-col">' +
          '<span class="mini-bar-num tabular">' + val + '</span>' +
          '<div class="mini-bar' + (isPeak ? ' is-peak' : '') + '" style="height:' + Math.round(pct * 0.52) + 'px;"></div>' +
          '<span class="mini-bar-label">' + escapeHtml(shortLabel) + '</span>' +
        '</div>'
      );
    }).join('');
  }

  function renderSplineChart(svgId, values, width, height, showLabels) {
    const svg = document.getElementById(svgId);
    if (!svg) return;
    const series = values.length >= 2 ? values : [values[0] || 1, values[0] || 1];
    const min = Math.min.apply(null, series);
    const max = Math.max.apply(null, series);
    const pad = Math.max(8, (max - min) * 0.25);
    const lo = Math.max(0, min - pad);
    const hi = max + pad;
    const range = Math.max(1, hi - lo);
    const leftPad = showLabels ? 14 : 4;
    const rightPad = showLabels ? 14 : 6;
    const topPad = showLabels ? 22 : 10;
    const bottomPad = showLabels ? 22 : 6;
    const plotW = width - leftPad - rightPad;
    const plotH = height - topPad - bottomPad;

    const pts = series.map(function (v, idx) {
      const x = leftPad + (series.length === 1 ? plotW / 2 : (idx / (series.length - 1)) * plotW);
      const y = topPad + plotH - ((v - lo) / range) * plotH;
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), v: v };
    });

    let lineD = 'M ' + pts[0].x + ' ' + pts[0].y;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const cx = Number(((prev.x + curr.x) / 2).toFixed(1));
      lineD += ' C ' + cx + ' ' + prev.y + ', ' + cx + ' ' + curr.y + ', ' + curr.x + ' ' + curr.y;
    }

    const baseLine = topPad + plotH;
    const areaD = lineD + ' L ' + pts[pts.length - 1].x + ' ' + baseLine + ' L ' + pts[0].x + ' ' + baseLine + ' Z';
    const lastPt = pts[pts.length - 1];
    const gradId = svgId + '-grad';

    let labelsMarkup = '';
    if (showLabels) {
      labelsMarkup =
        '<text x="' + pts[0].x + '" y="' + (height - 6) + '" fill="#6e6e73" font-size="10" font-family="Plus Jakarta Sans, sans-serif">' + pts[0].v + ' MB</text>' +
        '<text x="' + lastPt.x + '" y="' + (lastPt.y - 10) + '" text-anchor="end" fill="#f5f5f7" font-size="11" font-weight="600" font-family="Outfit, sans-serif">' + lastPt.v + ' MB</text>' +
        '<text x="' + lastPt.x + '" y="' + (height - 6) + '" text-anchor="end" fill="#6e6e73" font-size="10" font-family="Plus Jakarta Sans, sans-serif">Sekarang</text>';
    }

    svg.innerHTML =
      '<defs>' +
        '<linearGradient id="' + gradId + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.32"/>' +
          '<stop offset="100%" stop-color="#ffffff" stop-opacity="0.01"/>' +
        '</linearGradient>' +
      '</defs>' +
      '<path d="' + areaD + '" fill="url(#' + gradId + ')"/>' +
      '<path d="' + lineD + '" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="2" stroke-linecap="round"/>' +
      '<circle cx="' + lastPt.x + '" cy="' + lastPt.y + '" r="3.5" fill="#ffffff"/>' +
      labelsMarkup;
  }

  function renderSlotMatrix() {
    const matrix = document.getElementById('slot-matrix');
    if (!matrix) return;
    const total = latestStatus && latestStatus.sessions ? latestStatus.sessions.total : 0;
    const online = latestStatus && latestStatus.sessions ? latestStatus.sessions.online : 0;
    const pairing = latestStatus && latestStatus.sessions ? latestStatus.sessions.pairing : 0;
    const maxSlots = latestStatus && latestStatus.sessions && latestStatus.sessions.max ? latestStatus.sessions.max : 100;

    const goalText = document.getElementById('slots-goal-text');
    if (goalText) {
      goalText.textContent = 'Batas ' + maxSlots + ' · ' + online + ' online';
    }

    const cells = [];
    for (let i = 0; i < 30; i++) {
      let cls = 'slot-pill';
      if (i < online) cls += ' is-online';
      else if (i < online + pairing) cls += ' is-pairing';
      else if (i < total) cls += ' is-filled';
      else if (i === total && total < 30) cls += ' is-current';
      cells.push('<span class="' + cls + '"></span>');
    }
    matrix.innerHTML = cells.join('');
  }

  function renderPluginsView() {
    const list = document.getElementById('plugins-list-container');
    const subtitle = document.getElementById('plugins-view-subtitle');
    if (!list || !latestStatus || !latestStatus.plugins) return;
    const summary = latestStatus.plugins.summary || [];
    if (subtitle) {
      subtitle.textContent = latestStatus.plugins.total + ' plugin aktif · ' + latestStatus.plugins.commands + ' perintah';
    }
    if (summary.length === 0) {
      list.innerHTML = '<div class="empty-state">Tidak ada plugin yang dimuat.</div>';
      return;
    }
    list.innerHTML = summary.map(function (p) {
      return (
        '<div class="plugin-item">' +
          '<div>' +
            '<div class="plugin-name">' + escapeHtml(p.name) + '</div>' +
            '<div class="plugin-desc">' + escapeHtml(p.description || 'Perintah bot WhatsApp') + '</div>' +
          '</div>' +
          '<div class="plugin-meta tabular">' + escapeHtml(p.category) + ' · ' + Number(p.commandCount || 0) + ' cmd</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderAuthGate() {
    const container = document.getElementById('auth-gate-container');
    if (!container) return;

    if (authState.authenticated) {
      container.classList.remove('hidden');
      container.innerHTML =
        '<div class="auth-bar-unlocked">' +
          '<span>Akses Web Dashboard aktif</span>' +
          '<button type="button" class="text-link-btn" id="btn-auth-logout">Kunci Sesi</button>' +
        '</div>';
      const logoutBtn = document.getElementById('btn-auth-logout');
      if (logoutBtn) {
        logoutBtn.addEventListener('click', handleLogout);
      }
      return;
    }

    container.classList.remove('hidden');
    if (authState.mode === 'unconfigured') {
      container.innerHTML =
        '<form class="auth-panel" id="form-auth-setup" autocomplete="off">' +
          '<div class="auth-panel-head">' +
            '<h3 class="auth-panel-title">Atur Sandi Web Dashboard</h3>' +
            '<span class="delta-badge delta-amber">Setup Awal</span>' +
          '</div>' +
          '<p class="auth-panel-copy">Buat sandi admin pertama kali (minimal 8 karakter) untuk mengaktifkan login dan kelola sesi dari Web Dashboard.</p>' +
          '<input type="password" id="input-auth-setup-password" class="input-dark" placeholder="Sandi admin baru (min. 8 karakter)" minlength="8" required>' +
          '<button type="submit" class="btn-dark" style="width:100%;height:42px;">Simpan &amp; Buka Akses</button>' +
          '<div id="auth-gate-feedback" class="form-feedback hidden" role="status"></div>' +
        '</form>';
      const setupForm = document.getElementById('form-auth-setup');
      if (setupForm) setupForm.addEventListener('submit', handleSetupSubmit);
      return;
    }

    const label = authState.mode === 'env' ? 'Token Admin (API_ADMIN_TOKEN)' : 'Sandi Admin Dashboard';
    const placeholder = authState.mode === 'env' ? 'Masukkan API_ADMIN_TOKEN' : 'Masukkan sandi admin';
    container.innerHTML =
      '<form class="auth-panel" id="form-auth-login" autocomplete="off">' +
        '<div class="auth-panel-head">' +
          '<h3 class="auth-panel-title">Buka Kunci Sesi Web</h3>' +
          '<span class="delta-badge delta-neutral">Terkunci</span>' +
        '</div>' +
        '<p class="auth-panel-copy">' + escapeHtml(label) + ' diperlukan untuk membuat pairing code dan mengelola nomor WhatsApp.</p>' +
        '<input type="password" id="input-auth-secret" class="input-dark" placeholder="' + escapeHtml(placeholder) + '" required>' +
        '<button type="submit" class="btn-dark" style="width:100%;height:42px;">Masuk Dashboard</button>' +
        '<div id="auth-gate-feedback" class="form-feedback hidden" role="status"></div>' +
      '</form>';
    const loginForm = document.getElementById('form-auth-login');
    if (loginForm) loginForm.addEventListener('submit', handleLoginSubmit);
  }

  function showAuthFeedback(msg, isError) {
    const el = document.getElementById('auth-gate-feedback');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden', 'is-error', 'is-success');
    el.classList.add(isError ? 'is-error' : 'is-success');
  }

  async function handleSetupSubmit(event) {
    event.preventDefault();
    const input = document.getElementById('input-auth-setup-password');
    const password = (input && input.value || '').trim();
    if (password.length < 8) {
      showAuthFeedback('Sandi admin minimal 8 karakter.', true);
      return;
    }
    try {
      const res = await apiFetch('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        showAuthFeedback(data.error || 'Gagal menyimpan sandi admin.', true);
        return;
      }
      authToken = data.token || '';
      authState = { configured: true, mode: data.mode || 'claimed', authenticated: true };
      renderAuthGate();
      showToast('Akses Web Dashboard aktif');
      await loadSessions();
    } catch (err) {
      showAuthFeedback('Gagal menghubungi server: ' + err.message, true);
    }
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    const input = document.getElementById('input-auth-secret');
    const secret = (input && input.value || '').trim();
    if (!secret) return;
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: secret })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        showAuthFeedback(data.error || 'Autentikasi gagal.', true);
        return;
      }
      authToken = data.token || '';
      authState.authenticated = true;
      renderAuthGate();
      showToast('Dashboard terbuka');
      await loadSessions();
    } catch (err) {
      showAuthFeedback('Gagal menghubungi server: ' + err.message, true);
    }
  }

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    authToken = '';
    authState.authenticated = false;
    latestSessions = [];
    renderAuthGate();
    renderSessionsList();
    showToast('Sesi Web dikunci');
  }

  function renderSessionsList() {
    const container = document.getElementById('sessions-list-container');
    const countLabel = document.getElementById('sessions-badge-count');
    const onlinePill = document.getElementById('sessions-online-pill');
    if (!container) return;

    if (!authState.authenticated) {
      if (countLabel) countLabel.textContent = (latestStatus && latestStatus.sessions ? latestStatus.sessions.total : 0) + ' sesi terdaftar';
      container.innerHTML =
        '<div class="empty-state">' +
          (authState.mode === 'unconfigured'
            ? 'Atur sandi admin pada panel di atas untuk melihat dan mengelola sesi WhatsApp.'
            : 'Masuk dengan sandi atau token admin untuk melihat daftar dan kontrol sesi WhatsApp.') +
        '</div>';
      return;
    }

    const sessions = latestSessions || [];
    const onlineCount = sessions.filter(function (s) { return s.status === 'ONLINE'; }).length;
    if (countLabel) countLabel.textContent = sessions.length + ' sesi terdaftar';
    if (onlinePill) {
      onlinePill.textContent = onlineCount + ' online';
      onlinePill.className = 'delta-badge tabular ' + (onlineCount > 0 ? 'delta-green' : 'delta-neutral');
    }

    if (sessions.length === 0) {
      container.innerHTML =
        '<div class="empty-state">Belum ada nomor WhatsApp terhubung. Masukkan nomor di panel Jalur Login atau lewat @walogin1_bot.</div>';
      return;
    }

    container.innerHTML = sessions.map(function (sess) {
      const sid = escapeHtml(sess.sessionId);
      const phone = escapeHtml(sess.phoneNumber || 'Belum diatur');
      const status = escapeHtml(sess.status || 'OFFLINE');
      const isOnline = sess.status === 'ONLINE';
      const confirmDelete = pendingDeleteId === sess.sessionId;

      return (
        '<div class="session-item">' +
          '<div class="session-item-top">' +
            '<div>' +
              '<div class="session-phone">' + phone + '</div>' +
              '<div class="session-id">' + sid + '</div>' +
            '</div>' +
            '<span class="delta-badge ' + statusDeltaClass(sess.status) + '">' + status + '</span>' +
          '</div>' +
          (confirmDelete ? (
            '<div class="confirm-bar">' +
              '<span>Hapus sesi ini secara permanen?</span>' +
              '<div class="session-actions">' +
                '<button type="button" class="btn-dark" data-cancel-delete="' + sid + '">Batal</button>' +
                '<button type="button" class="btn-dark btn-danger" data-confirm-delete="' + sid + '">Ya, Hapus</button>' +
              '</div>' +
            '</div>'
          ) : (
            '<div class="session-actions">' +
              (isOnline
                ? '<button type="button" class="btn-dark" data-action="disconnect" data-sid="' + sid + '">Putuskan</button>'
                : '<button type="button" class="btn-dark" data-action="connect" data-sid="' + sid + '">Sambungkan</button>' +
                  '<button type="button" class="btn-dark" data-action="pair" data-sid="' + sid + '">Pairing</button>') +
              '<button type="button" class="btn-dark" data-action="reset" data-sid="' + sid + '">Reset</button>' +
              '<button type="button" class="btn-dark btn-danger" data-ask-delete="' + sid + '">Hapus</button>' +
            '</div>'
          )) +
        '</div>'
      );
    }).join('');
  }

  async function loadAuthStatus() {
    try {
      const res = await apiFetch('/api/auth/status');
      if (!res.ok) return;
      const data = await res.json();
      authState = {
        configured: Boolean(data.configured),
        mode: data.mode || 'env',
        authenticated: Boolean(data.authenticated)
      };
      renderAuthGate();
    } catch (_) {}
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/status');
      if (!res.ok) return;
      const data = await res.json();
      latestStatus = data;

      const memMb = parseMemoryMb(data);
      memorySamples.push(memMb);
      if (memorySamples.length > MAX_MEMORY_SAMPLES) {
        memorySamples = memorySamples.slice(-MAX_MEMORY_SAMPLES);
      }

      const sessions = data.sessions || { total: 0, online: 0, max: 100 };
      const plugs = data.plugins || { total: 0, commands: 0, categories: [], categoryCounts: {} };

      const setTxt = function (id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
      };

      setTxt('hero-uptime-meta', formatUptime(data.system && data.system.uptime));
      setTxt('hero-plugins-meta', plugs.total + ' plugin');
      setTxt('hero-server-version', data.version || 'v1.0');

      setTxt('metric-total-sessions', sessions.total);
      setTxt('kpi-sessions-badge', sessions.total + '/' + (sessions.max || 100));
      setTxt('metric-total-commands', plugs.commands);
      setTxt('kpi-commands-badge', '+' + (plugs.categories ? plugs.categories.length : 0) + ' kat');
      setTxt('metric-memory', memMb);
      setTxt('kpi-online-badge', sessions.online + ' aktif');

      setTxt('chart-memory-val', memMb);
      setTxt('chart-commands-val', plugs.commands);
      setTxt('chart-plugins-badge', plugs.total + ' file');

      const onlinePill = document.getElementById('sessions-online-pill');
      if (onlinePill && !authState.authenticated) {
        onlinePill.textContent = sessions.online + ' online';
        onlinePill.className = 'delta-badge tabular ' + (sessions.online > 0 ? 'delta-green' : 'delta-neutral');
      }

      // Telegram status inside Telegram tab
      const tg = data.telegram || {};
      const tgText = document.getElementById('tg-status-text');
      const tgBadge = document.getElementById('tg-status-badge');
      if (tgText && tgBadge) {
        if (tg.polling) {
          tgText.textContent = 'Bot Telegram sedang aktif menerima pesan';
          tgBadge.textContent = 'Online';
          tgBadge.className = 'delta-badge delta-green';
        } else if (tg.configured) {
          tgText.textContent = 'Token terkonfigurasi · siap polling';
          tgBadge.textContent = 'Siap';
          tgBadge.className = 'delta-badge delta-blue';
        } else {
          tgText.textContent = 'TELEGRAM_BOT_TOKEN belum diatur di server';
          tgBadge.textContent = 'Nonaktif';
          tgBadge.className = 'delta-badge delta-neutral';
        }
      }

      renderSlotMatrix();
      renderSplineChart('mini-spline-svg', memorySamples, 180, 62, false);
      renderCategoryBars('mini-bar-chart', plugs.categoryCounts || {}, false);
      renderPluginsView();

      if (activeSheet) {
        renderSheetContent(activeSheet);
      }
    } catch (_) {}
  }

  async function loadSessions() {
    if (!authState.authenticated) {
      renderSessionsList();
      return;
    }
    try {
      const res = await apiFetch('/api/sessions');
      if (res.status === 401 || res.status === 503) {
        authState.authenticated = false;
        authToken = '';
        renderAuthGate();
        renderSessionsList();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      latestSessions = Array.isArray(data.sessions) ? data.sessions : [];
      renderSessionsList();
    } catch (_) {}
  }

  function showPairingResult(code, phone) {
    const box = document.getElementById('pairing-code-result');
    const codeEl = document.getElementById('display-pairing-code');
    const phoneEl = document.getElementById('pairing-code-phone');
    if (box && codeEl) {
      codeEl.textContent = code;
      if (phoneEl) phoneEl.textContent = phone || '';
      box.classList.remove('hidden');
    }
  }

  async function handleSessionAction(sessionId, action) {
    let endpoint = '';
    let method = 'POST';
    if (action === 'disconnect') endpoint = '/api/sessions/' + encodeURIComponent(sessionId) + '/disconnect';
    else if (action === 'connect') endpoint = '/api/sessions/' + encodeURIComponent(sessionId) + '/connect';
    else if (action === 'pair') endpoint = '/api/sessions/' + encodeURIComponent(sessionId) + '/pair';
    else if (action === 'reset') endpoint = '/api/sessions/' + encodeURIComponent(sessionId) + '/reset';
    else if (action === 'delete') {
      endpoint = '/api/sessions/' + encodeURIComponent(sessionId);
      method = 'DELETE';
    } else {
      return;
    }

    try {
      const res = await apiFetch(endpoint, { method: method });
      const data = await res.json();
      if (!res.ok || !data.success) {
        showToast(data.error || 'Aksi gagal');
        return;
      }
      if (data.pairingCode) {
        showPairingResult(data.pairingCode, data.phoneNumber || sessionId);
        switchLoginTab('web');
        showToast('Pairing code siap digunakan');
      } else if (action === 'delete') {
        pendingDeleteId = null;
        showToast('Sesi berhasil dihapus');
      } else if (action === 'disconnect') {
        showToast('Sesi diputuskan');
      } else if (action === 'connect') {
        showToast('Menyambungkan sesi...');
      } else if (action === 'reset') {
        showToast('Autentikasi sesi direset');
      }
      await loadSessions();
      await loadStatus();
    } catch (err) {
      showToast('Gagal: ' + err.message);
    }
  }

  function switchLoginTab(tab) {
    const isWeb = tab === 'web';
    const webBtn = document.getElementById('tab-path-web');
    const tgBtn = document.getElementById('tab-path-telegram');
    const webPanel = document.getElementById('panel-path-web');
    const tgPanel = document.getElementById('panel-path-telegram');
    if (webBtn) {
      webBtn.classList.toggle('is-active', isWeb);
      webBtn.setAttribute('aria-selected', String(isWeb));
    }
    if (tgBtn) {
      tgBtn.classList.toggle('is-active', !isWeb);
      tgBtn.setAttribute('aria-selected', String(!isWeb));
    }
    if (webPanel) webPanel.classList.toggle('hidden', !isWeb);
    if (tgPanel) tgPanel.classList.toggle('hidden', isWeb);
  }

  function setActiveNav(nav) {
    const overviewEl = document.getElementById('view-overview');
    const pluginsEl = document.getElementById('view-plugins');

    document.querySelectorAll('[data-nav]').forEach(function (btn) {
      if (btn.classList.contains('top-nav-link') || btn.classList.contains('dock-btn')) {
        btn.classList.toggle('is-active', btn.getAttribute('data-nav') === nav);
      }
    });

    if (nav === 'plugins') {
      if (overviewEl) overviewEl.classList.add('hidden');
      if (pluginsEl) pluginsEl.classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (overviewEl) overviewEl.classList.remove('hidden');
    if (pluginsEl) pluginsEl.classList.add('hidden');

    if (nav === 'connect') {
      const target = document.getElementById('connect-panel');
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const phoneInput = document.getElementById('input-phone-number');
        if (phoneInput && authState.authenticated) setTimeout(function () { phoneInput.focus(); }, 280);
      }
    } else if (nav === 'sessions') {
      const target = document.getElementById('sessions-card');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function renderSheetContent(kind) {
    const kicker = document.getElementById('sheet-kicker');
    const body = document.getElementById('sheet-body');
    const timeEl = document.getElementById('sheet-footer-time');
    if (!kicker || !body) return;
    if (timeEl) timeEl.textContent = formatShortTime(new Date());

    const status = latestStatus || { sessions: { total: 0, online: 0, pairing: 0, offline: 0, max: 100 }, plugins: { total: 13, commands: 25, categoryCounts: {} }, system: { memory: '0 MB', uptime: 0, heapUsedMb: 0 } };
    const s = status.sessions || {};
    const p = status.plugins || {};

    if (kind === 'commands') {
      kicker.textContent = 'Distribusi Plugin';
      body.innerHTML =
        '<div class="sheet-big-row">' +
          '<span class="sheet-big-num tabular" id="sheet-title">' + Number(p.commands || 0) + '</span>' +
          '<span class="delta-badge delta-green tabular">' + Number(p.total || 0) + ' file</span>' +
        '</div>' +
        '<p class="sheet-subtitle">perintah siap pakai</p>' +
        '<p class="sheet-desc">Tersebar dalam ' + (p.categories ? p.categories.length : 0) + ' kategori plugin yang dimuat otomatis tanpa restart server.</p>' +
        '<div class="sheet-chart-card">' +
          '<div class="sheet-chart-head">' +
            '<div><p class="sheet-chart-title">Jumlah perintah per kategori</p><p class="sheet-chart-sub">Sinkron langsung dari registry plugin</p></div>' +
          '</div>' +
          '<div class="sheet-bar-grid" id="sheet-bar-chart"></div>' +
        '</div>';
      renderCategoryBars('sheet-bar-chart', p.categoryCounts || {}, true);
      return;
    }

    if (kind === 'memory') {
      const memMb = parseMemoryMb(status);
      kicker.textContent = 'Performa Server';
      body.innerHTML =
        '<div class="sheet-big-row">' +
          '<span class="sheet-big-num tabular" id="sheet-title">' + memMb + ' MB</span>' +
          '<span class="delta-badge delta-green tabular">' + escapeHtml(status.system && status.system.nodeVersion || 'Node') + '</span>' +
        '</div>' +
        '<p class="sheet-subtitle">memori RSS aktif</p>' +
        '<p class="sheet-desc">Heap terpakai sekitar ' + Number(status.system && status.system.heapUsedMb || 0) + ' MB · uptime ' + escapeHtml(formatUptime(status.system && status.system.uptime)) + '.</p>' +
        '<div class="sheet-chart-card">' +
          '<div class="sheet-chart-head">' +
            '<div><p class="sheet-chart-title">Memori RSS</p><p class="sheet-chart-sub">Sampel langsung sesi browser</p></div>' +
          '</div>' +
          '<svg class="sheet-spline-svg" id="sheet-spline-svg" viewBox="0 0 360 160" preserveAspectRatio="none"></svg>' +
        '</div>';
      renderSplineChart('sheet-spline-svg', memorySamples.length ? memorySamples : [memMb, memMb], 360, 160, true);
      return;
    }

    const total = Number(s.total || 0);
    const online = Number(s.online || 0);
    const pairing = Number(s.pairing || 0);
    const offline = Number(s.offline || 0);
    const max = Number(s.max || 100);
    kicker.textContent = 'Status Multi-Session';
    body.innerHTML =
      '<div class="sheet-big-row">' +
        '<span class="sheet-big-num tabular" id="sheet-title">' + total + '</span>' +
        '<span class="delta-badge ' + (online > 0 ? 'delta-green' : 'delta-neutral') + ' tabular">' + online + ' online</span>' +
      '</div>' +
      '<p class="sheet-subtitle">dari kapasitas ' + max + ' nomor</p>' +
      '<p class="sheet-desc">Sesi WhatsApp dapat ditautkan melalui Web Dashboard maupun Bot Telegram secara paralel dan terisolasi.</p>' +
      '<div class="sheet-chart-card">' +
        '<div class="sheet-chart-head">' +
          '<div><p class="sheet-chart-title">Ringkasan status koneksi</p><p class="sheet-chart-sub">Snapshot saat ini</p></div>' +
        '</div>' +
        '<div class="sheet-bar-grid" id="sheet-session-bars"></div>' +
      '</div>';
    renderCategoryBars('sheet-session-bars', {
      ONLN: online,
      PAIR: pairing,
      OFFL: offline,
      SISA: Math.max(0, max - total)
    }, true);
  }

  function openSheet(kind) {
    activeSheet = kind;
    renderSheetContent(kind);
    const backdrop = document.getElementById('detail-sheet');
    if (backdrop) {
      backdrop.classList.add('is-open');
      backdrop.setAttribute('aria-hidden', 'false');
    }
  }

  function closeSheet() {
    activeSheet = null;
    const backdrop = document.getElementById('detail-sheet');
    if (backdrop) {
      backdrop.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
    }
  }

  // Event bindings
  document.querySelectorAll('[data-nav]').forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      setActiveNav(btn.getAttribute('data-nav'));
    });
  });

  document.querySelectorAll('[data-login-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchLoginTab(btn.getAttribute('data-login-tab'));
    });
  });

  document.querySelectorAll('[data-sheet]').forEach(function (trigger) {
    trigger.addEventListener('click', function () {
      openSheet(trigger.getAttribute('data-sheet'));
    });
  });

  const heroWebBtn = document.getElementById('btn-hero-web-login');
  if (heroWebBtn) {
    heroWebBtn.addEventListener('click', function () {
      switchLoginTab('web');
      setActiveNav('connect');
    });
  }

  const closeSheetBtn = document.getElementById('btn-close-sheet');
  if (closeSheetBtn) closeSheetBtn.addEventListener('click', closeSheet);

  const sheetBackdrop = document.getElementById('detail-sheet');
  if (sheetBackdrop) {
    sheetBackdrop.addEventListener('click', function (e) {
      if (e.target === sheetBackdrop) closeSheet();
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && activeSheet) closeSheet();
  });

  const copyBtn = document.getElementById('btn-copy-pairing-code');
  if (copyBtn) {
    copyBtn.addEventListener('click', async function () {
      const code = (document.getElementById('display-pairing-code') || {}).textContent || '';
      if (!code || code === '----') return;
      try {
        await navigator.clipboard.writeText(code);
        showToast('Pairing code disalin');
      } catch (_) {
        showToast('Salin kode secara manual: ' + code);
      }
    });
  }

  const createForm = document.getElementById('form-create-session');
  if (createForm) {
    createForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      clearCreateFeedback();
      const input = document.getElementById('input-phone-number');
      const submitBtn = document.getElementById('btn-create-session');
      const phone = ((input && input.value) || '').replace(/[^0-9]/g, '');

      if (!authState.authenticated) {
        showCreateFeedback(
          authState.mode === 'unconfigured'
            ? 'Buat sandi admin terlebih dahulu pada panel di atas.'
            : 'Buka kunci akses admin terlebih dahulu pada panel di atas.',
          'error'
        );
        return;
      }

      if (phone.length < 8 || phone.length > 15) {
        showCreateFeedback('Masukkan nomor WhatsApp lengkap dengan kode negara (8–15 digit).', 'error');
        return;
      }

      submitBtn.disabled = true;
      const prevText = submitBtn.innerHTML;
      submitBtn.textContent = 'Menyiapkan pairing...';

      try {
        const res = await apiFetch('/api/sessions/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: 'web_dashboard', phoneNumber: phone })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          showCreateFeedback(data.error || 'Gagal membuat sesi WhatsApp.', 'error');
          return;
        }
        if (data.pairingCode) {
          showPairingResult(data.pairingCode, data.phoneNumber || phone);
          showCreateFeedback('Pairing code berhasil dibuat. Masukkan di WhatsApp HP Anda.', 'success');
        } else {
          showCreateFeedback('Sesi dibuat. Klik tombol Pairing pada daftar sesi jika kode belum muncul.', 'success');
        }
        if (input) input.value = '';
        await loadSessions();
        await loadStatus();
      } catch (err) {
        showCreateFeedback('Terjadi kesalahan: ' + err.message, 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = prevText;
      }
    });
  }

  const sessionsContainer = document.getElementById('sessions-list-container');
  if (sessionsContainer) {
    sessionsContainer.addEventListener('click', function (e) {
      const btn = e.target.closest('button');
      if (!btn) return;
      const askDel = btn.getAttribute('data-ask-delete');
      const cancelDel = btn.getAttribute('data-cancel-delete');
      const confirmDel = btn.getAttribute('data-confirm-delete');
      const action = btn.getAttribute('data-action');
      const sid = btn.getAttribute('data-sid');

      if (askDel) {
        pendingDeleteId = askDel;
        renderSessionsList();
      } else if (cancelDel) {
        pendingDeleteId = null;
        renderSessionsList();
      } else if (confirmDel) {
        handleSessionAction(confirmDel, 'delete');
      } else if (action && sid) {
        handleSessionAction(sid, action);
      }
    });
  }

  const refreshBtn = document.getElementById('btn-refresh-dashboard');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async function () {
      await loadAuthStatus();
      await loadStatus();
      await loadSessions();
      showToast('Data diperbarui');
    });
  }

  // Initial boot + polling
  (async function init() {
    renderSlotMatrix();
    await loadAuthStatus();
    await loadStatus();
    await loadSessions();
    setInterval(loadStatus, 6000);
    setInterval(function () {
      if (authState.authenticated) loadSessions();
    }, 6000);
  })();
})();
