// Sidebar drawer + collapsible + socket.io realtime
(function () {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  const burger = document.getElementById('burgerBtn');
  function openSb() { sidebar?.classList.remove('-translate-x-full'); overlay?.classList.remove('hidden'); }
  function closeSb() { if (window.innerWidth < 1024) { sidebar?.classList.add('-translate-x-full'); overlay?.classList.add('hidden'); } }
  burger?.addEventListener('click', () => (sidebar.classList.contains('-translate-x-full') ? openSb() : closeSb()));
  overlay?.addEventListener('click', closeSb);

  const tgl = document.getElementById('masterToggle');
  const sub = document.getElementById('masterSub');
  const chev = document.getElementById('masterChevron');
  function syncChev() { chev?.classList.toggle('rotate-180', !!sub && !sub.classList.contains('hidden')); }
  tgl?.addEventListener('click', () => { sub?.classList.toggle('hidden'); syncChev(); });
  syncChev();

  // bunyi beep via WebAudio (tanpa file mp3)
  let actx = null;
  function beep(freq = 880, dur = 0.12, when = 0) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, actx.currentTime + when);
      g.gain.exponentialRampToValueAtTime(0.25, actx.currentTime + when + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + when + dur);
      o.connect(g); g.connect(actx.destination);
      o.start(actx.currentTime + when); o.stop(actx.currentTime + when + dur + 0.05);
    } catch (e) { /* abaikan */ }
  }
  window.toast = function (title, msg, kind) {
    const w = document.getElementById('toastWrap');
    if (!w) return;
    const d = document.createElement('div');
    d.className = 'toast' + (kind === 'err' ? ' err' : '');
    const t = document.createElement('p'); t.className = 'font-bold text-sm'; t.textContent = title;
    const m = document.createElement('p'); m.className = 'text-xs opacity-90 mt-0.5'; m.textContent = msg;
    d.appendChild(t); d.appendChild(m); w.appendChild(d);
    setTimeout(() => d.remove(), 6000);
  };

  const isAddProductPage = !!document.getElementById('f_gtin');
  let scanArmed = false;
  let lastStatus = { online: false, connected: false, lastScan: null };

  function renderScanBadge() {
    const badge = document.getElementById('scanLiveBadge');
    if (!badge) return;
    const base = 'text-xs font-semibold rounded-lg px-3 py-2 text-center ';
    if (!lastStatus.connected) {
      badge.className = base + 'bg-stone-100 text-stone-500';
      badge.textContent = 'Web belum terhubung ke broker';
    } else if (!lastStatus.online) {
      badge.className = base + 'bg-rose-50 text-rose-700';
      badge.textContent = 'ESP32 offline';
    } else if (scanArmed) {
      badge.className = base + 'bg-emerald-50 text-emerald-800';
      badge.textContent = 'Siap menerima scan';
    } else {
      badge.className = base + 'bg-amber-50 text-amber-800';
      badge.textContent = 'Menyiapkan halaman…';
    }
  }

  function renderDeviceStatus(s) {
    lastStatus = { ...lastStatus, ...(s || {}) };
    const broker = !!lastStatus.connected;
    const online = broker && !!lastStatus.online;

    const dot = document.getElementById('deviceDot');
    const txt = document.getElementById('deviceText');
    if (dot && txt) {
      dot.className = 'dot ' + (online ? 'bg-emerald-500 animate-pulse' : broker ? 'bg-amber-400' : 'bg-stone-300');
      txt.textContent = online ? 'ESP32 online' : broker ? 'ESP32 offline' : 'MQTT offline';
    }

    const badge = document.getElementById('deviceBadgePage');
    if (badge) {
      badge.className = 'mt-2.5 text-xs font-semibold rounded-lg px-3 py-2 ' + (online ? 'bg-emerald-50 text-emerald-800' : broker ? 'bg-rose-50 text-rose-700' : 'bg-stone-100 text-stone-500');
      badge.textContent = online
        ? 'ESP32 online — buka halaman Add Product untuk mulai scan'
        : broker
          ? 'ESP32 offline — periksa listrik dan koneksi WiFi alat'
          : 'Web belum terhubung ke broker MQTT';
    }

    const mini = document.getElementById('mqttMini');
    if (mini) {
      mini.textContent = !broker
        ? 'Web belum terhubung ke broker'
        : lastStatus.lastScan
          ? 'Scan terakhir: ' + lastStatus.lastScan.gtin
          : online
            ? 'ESP32 online — belum ada scan'
            : 'MQTT siap — ESP32 offline';
    }

    const stateText = document.getElementById('deviceStateText');
    const stateDot = document.getElementById('deviceStateDot');
    if (stateText) {
      stateText.textContent = online ? 'Online' : broker ? 'Offline' : 'Broker web offline';
      stateText.className = 'text-xs font-bold ' + (online ? 'text-emerald-700' : broker ? 'text-rose-700' : 'text-stone-500');
    }
    if (stateDot) stateDot.className = 'dot ' + (online ? 'bg-emerald-500 animate-pulse' : broker ? 'bg-rose-400' : 'bg-stone-300');

    if (lastStatus.state) renderDeviceState(lastStatus.state);
    renderScanBadge();
  }

  function renderDeviceState(state) {
    if (!state || typeof state !== 'object') return;

    const setText = (id, value) => {
      const el = document.getElementById(id);
      if (el && value !== undefined && value !== null && value !== '') el.textContent = String(value);
    };
    setText('deviceIdText', state.device);
    setText('deviceFwText', state.fw);
    setText('deviceIpText', state.ip);
    setText('deviceRssiText', state.rssi !== undefined && state.rssi !== null ? state.rssi + ' dBm' : '');
    const scannerLabel = state.scanning !== undefined
      ? (state.scanning ? 'SCAN' : 'STOP')
      : (state.mode ? String(state.mode).toUpperCase() : '');
    setText('deviceModeNow', scannerLabel);

    const setValue = (id, value) => {
      const el = document.getElementById(id);
      if (!el || value === undefined || value === null) return;
      if (document.activeElement === el) return; // jangan ganggu yang sedang diedit
      if (el.type === 'checkbox') el.checked = !!value;
      else el.value = value;
    };
    setValue('cfg_ean13', state.ean13Only);
    setValue('cfg_read', state.readMs);
    setValue('cfg_gap', state.gapMs);

    if (window.__deviceConfigPending) {
      window.__deviceConfigPending = false;
      const note = document.getElementById('deviceConfigNote');
      if (note) {
        note.textContent = 'Alat sudah mengonfirmasi konfigurasi baru.';
        note.className = 'text-xs font-semibold text-emerald-700';
      }
    }
  }

  // ---------- Product knowledge autofill (Add Product) ----------
  const addForm = document.querySelector('form[data-knowledge-autofill]');
  const knowledgeAutofill = !addForm || addForm.dataset.knowledgeAutofill !== '0';
  const gtinInput = document.getElementById('f_gtin');
  const nameInput = document.getElementById('f_name');
  const brandInput = document.getElementById('f_brand');
  const knowledgeHint = document.getElementById('knowledgeHint');
  let autoName = nameInput ? nameInput.value : '';
  let autoBrand = brandInput ? brandInput.value : '';
  let lookupToken = 0;
  let lastLookupGtin = '';
  let lastRequested = '';

  function setKnowledgeHint(text, kind) {
    if (!knowledgeHint) return;
    knowledgeHint.textContent = text;
    knowledgeHint.className = 'text-xs mt-1.5 font-semibold ' + (
      kind === 'ok' ? 'text-emerald-700'
        : kind === 'new' ? 'text-amber-700'
          : kind === 'err' ? 'text-rose-700' : 'text-stone-400'
    );
  }

  async function fillKnowledge(rawGtin, opts) {
    if (!isAddProductPage || !gtinInput) return null;
    const g = String(rawGtin || '').trim();
    if (!g) return null;
    const token = ++lookupToken;
    try {
      const res = await fetch('/api/knowledge/' + encodeURIComponent(g), { headers: { Accept: 'application/json' } });
      const data = await res.json().catch(() => ({}));
      if (token !== lookupToken) return null;
      if (!res.ok) {
        setKnowledgeHint(data.error || 'GTIN belum valid. Lengkapi 8/13 digit.', 'err');
        return null;
      }
      if (data.found) {
        const canName = !nameInput.value || nameInput.value === autoName;
        const canBrand = !brandInput.value || brandInput.value === autoBrand;
        if (knowledgeAutofill) {
          if (canName) { nameInput.value = data.name; autoName = data.name; }
          if (canBrand) { brandInput.value = data.brand || ''; autoBrand = data.brand || ''; }
        }
        const resolved = data.gtin || g;
        const rewritten = resolved !== g;
        lastLookupGtin = resolved;
        lastRequested = resolved;
        if (rewritten && gtinInput) {
          gtinInput.value = resolved;
          gtinInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const prefix = rewritten ? 'GTIN dipulihkan ke ' + resolved + '. ' : '';
        if (knowledgeAutofill) {
          setKnowledgeHint(prefix + 'Produk dikenal: ' + data.name + (data.brand ? ' · ' + data.brand : '') + (data.verified ? ' (terverifikasi)' : ''), 'ok');
          if (opts && opts.toast) toast('Produk ditemukan', rewritten ? 'GTIN dipulihkan ke ' + resolved + '. Nama dan brand terisi otomatis.' : 'Nama dan brand terisi otomatis.', 'ok');
        } else {
          setKnowledgeHint(prefix + 'Autofill nama & brand dimatikan di Setting.', 'muted');
        }
        return data;
      }
      if (knowledgeAutofill) {
        const canName = !nameInput.value || nameInput.value === autoName;
        const canBrand = !brandInput.value || brandInput.value === autoBrand;
        if (canName) { nameInput.value = ''; autoName = ''; }
        if (canBrand) { brandInput.value = ''; autoBrand = ''; }
      }
      const resolved = data.gtin || g;
      const rewritten = resolved !== g;
      lastLookupGtin = resolved;
      lastRequested = resolved;
      if (rewritten && gtinInput) {
        gtinInput.value = resolved;
        gtinInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const prefix = rewritten ? 'GTIN dipulihkan ke ' + resolved + '. ' : '';
      if (knowledgeAutofill) {
        setKnowledgeHint(prefix + 'Produk baru — belum ada di master. Isi nama dan brand manual.', 'new');
        if (opts && opts.toast) toast('Produk baru', prefix + 'GTIN belum ada di master. Isi nama dan brand.', 'warn');
      } else {
        setKnowledgeHint(prefix + 'Autofill nama & brand dimatikan di Setting.', 'muted');
      }
      return data;
    } catch (e) {
      setKnowledgeHint('Gagal mencari master produk. Periksa koneksi.', 'err');
      return null;
    }
  }

  if (isAddProductPage) {
    if (gtinInput && gtinInput.value) {
      fillKnowledge(gtinInput.value, { toast: false });
    } else if (!knowledgeAutofill) {
      setKnowledgeHint('Autofill nama & brand dimatikan di Setting.', 'muted');
    }
    const requestLookup = () => {
      const v = gtinInput ? gtinInput.value.trim() : '';
      if (!v || v === lastRequested || v === lastLookupGtin) return;
      lastRequested = v;
      fillKnowledge(v, { toast: false });
    };
    gtinInput?.addEventListener('change', requestLookup);
    gtinInput?.addEventListener('blur', requestLookup);
  }

  try {
    const socket = io();
    window.expiraSocket = socket;

    function armScanRoom() {
      if (!isAddProductPage) return;
      socket.emit('scan:arm');
    }

    socket.on('connect', armScanRoom);
    socket.on('connect_error', (err) => {
      console.warn('[socket]', err.message);
      lastStatus = { ...lastStatus, connected: false };
      renderScanBadge();
    });
    if (isAddProductPage && socket.connected) armScanRoom();
    window.addEventListener('beforeunload', () => {
      if (isAddProductPage && socket.connected) socket.emit('scan:disarm');
    });

    socket.on('scan:gate', (d) => {
      scanArmed = !!d?.armed;
      renderScanBadge();
      if (scanArmed && lastStatus.online) {
        toast('Siap scan', 'Halaman Add Product aktif. Scan dari ESP32 akan masuk ke kolom GTIN.');
      }
    });

    socket.on('scan:new', (d) => {
      beep(880, 0.12); beep(1174, 0.12, 0.14);

      // GTIN selalu ditimpa dengan hasil scan terbaru. Batch tetap diisi manual.
      const g = document.getElementById('f_gtin');
      if (g) {
        g.value = d.gtin || '';
        g.dispatchEvent(new Event('input', { bubbles: true }));
        g.style.borderColor = '#059669';
        g.style.boxShadow = '0 0 0 3px rgba(5,150,105,.18)';
        setTimeout(() => { g.style.borderColor = ''; g.style.boxShadow = ''; }, 2200);
        fillKnowledge(g.value, { toast: true }).then((data) => {
          const shown = data && data.gtin ? data.gtin : (d.gtin || '-');
          toast('Scan ESP32 masuk', 'GTIN ' + shown + ' sudah mengisi kolom GTIN.');
        });
      } else {
        toast('Scan ESP32 masuk', 'GTIN ' + (d.gtin || '-') + ' sudah mengisi kolom GTIN.');
      }

      refreshBell();
    });

    socket.on('notify:new', (n) => {
      beep(660, 0.15); beep(520, 0.2, 0.16);
      toast(n.title || 'Peringatan kadaluarsa', n.message || '', 'err');
      refreshBell();
    });
    socket.on('device:state', renderDeviceState);
    socket.on('device:status', renderDeviceStatus);
  } catch (e) { console.warn(e); }

  window.refreshBell = async function () {
    try {
      const r = await fetch('/api/notifications/unread').then((x) => x.json());
      const b = document.getElementById('bellBadge');
      if (b) {
        if (r.count > 0) { b.textContent = r.count > 99 ? '99+' : r.count; b.classList.remove('hidden'); b.classList.add('inline-flex'); }
        else { b.classList.add('hidden'); b.classList.remove('inline-flex'); }
      }
    } catch (e) { /* abaikan */ }
  };
  refreshBell();
  setInterval(refreshBell, 30000);

  // deteksi CDN Tailwind gagal dimuat (layout akan acak-acakan) -> beri tahu user
  try {
    const probe = document.createElement('div');
    probe.className = 'hidden';
    probe.style.position = 'absolute';
    document.body.appendChild(probe);
    const twOk = getComputedStyle(probe).display === 'none';
    probe.remove();
    if (!twOk) {
      window.toast('Tampilan tidak termuat penuh', 'Koneksi ke CDN tampilan gagal. Periksa internet lalu muat ulang (Ctrl+Shift+R).', 'err');
    }
  } catch (e) { /* abaikan */ }
})();
