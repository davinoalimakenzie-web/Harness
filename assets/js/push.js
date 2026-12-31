/* =========================================================
   push.js — Manager Notifikasi & Alarm Latar Belakang
   (Service Worker + Web Push + Telegram Chat Sync)
   Aman dijalankan di hosting statis (gagal diam-diam jika
   endpoint /api/* tidak tersedia).
   ========================================================= */
(function (w) {
  'use strict';

  var DEVICE_KEY = 'alima_push_device_id';
  var TOKEN_KEY = 'alima_push_action_token';
  var SYNC_DEBOUNCE_MS = 500;
  var ICON_PATH = 'assets/icons/icon-192.png';

  var state = {
    swReg: null,
    swReady: false,
    apiAvailable: false,
    vapidPublicKey: '',
    webPushEnabled: false,
    telegramBotEnabled: false,
    hasSubscription: false,
    hasTelegramChatId: false,
    permission: (typeof w.Notification !== 'undefined' ? w.Notification.permission : 'unsupported'),
    lastSyncAt: 0,
    lastWifiCheckin: null,
    lastError: ''
  };

  var syncTimer = null;
  var isSyncing = false;
  var listeners = [];
  var lastAttendanceState = null;

  function genDeviceId() {
    var chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    var out = 'dv_';
    for (var i = 0; i < 24; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function getDeviceId() {
    try {
      var existing = w.localStorage.getItem(DEVICE_KEY);
      if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
      var created = genDeviceId();
      w.localStorage.setItem(DEVICE_KEY, created);
      return created;
    } catch (e) {
      return 'dv_ephemeral_' + Date.now();
    }
  }

  function getActionToken() {
    try { return w.localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }

  function setActionToken(tok) {
    if (!tok) return;
    try { w.localStorage.setItem(TOKEN_KEY, String(tok)); } catch (e) {}
  }

  function getTelegramChatId() {
    try {
      var tgUser = w.TG && w.TG.user;
      if (tgUser && tgUser.id != null) {
        var s = String(tgUser.id).trim();
        if (/^-?\d{5,20}$/.test(s)) return s;
      }
    } catch (e) {}
    return '';
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = w.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function emitChange() {
    state.permission = (typeof w.Notification !== 'undefined' ? w.Notification.permission : 'unsupported');
    listeners.forEach(function (fn) {
      try { fn(getState()); } catch (e) {}
    });
    updatePushBarUI();
  }

  function getState() {
    return Object.assign({}, state, {
      pushSupported: !!(w.navigator && 'serviceWorker' in w.navigator && 'PushManager' in w),
      notifSupported: (typeof w.Notification !== 'undefined'),
      isTelegram: !!(w.TG && w.TG.isTelegram),
      telegramChatId: getTelegramChatId()
    });
  }

  function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
  }

  function readSnoozeMapLocal() {
    try {
      var raw = w.localStorage.getItem('calm_notes_alarm_snooze');
      var p = raw ? JSON.parse(raw) : {};
      return (p && typeof p === 'object') ? p : {};
    } catch (e) { return {}; }
  }

  function readMidMapLocal() {
    try {
      var raw = w.localStorage.getItem('calm_notes_mid_notified');
      var p = raw ? JSON.parse(raw) : {};
      return (p && typeof p === 'object') ? p : {};
    } catch (e) { return {}; }
  }

  function parseSnoozeUntilLocal(entry) {
    if (!entry) return 0;
    if (typeof entry === 'number') return entry + 3600000;
    if (typeof entry === 'object' && typeof entry.until === 'number') return entry.until;
    if (typeof entry === 'object' && typeof entry.at === 'number') return entry.at + 3600000;
    return 0;
  }

  function applyPendingActions(actions) {
    if (!Array.isArray(actions) || !actions.length) return;

    // Tangani check-in otomatis Wi-Fi kantor terlebih dahulu (tidak bergantung pada Store.Notes)
    actions.forEach(function (act) {
      if (!act || act.action !== 'wifi_checkin') return;
      state.lastWifiCheckin = act;
      try {
        if (w.WorkflowUI && typeof w.WorkflowUI.applyWifiCheckin === 'function') {
          w.WorkflowUI.applyWifiCheckin(act, { silent: false });
        }
      } catch (eWf) {}
    });

    if (!w.Store || !w.Store.Notes) return;
    var changed = false;
    var snzMap = readSnoozeMapLocal();
    var midMap = readMidMapLocal();
    var snzDirty = false;
    var midDirty = false;

    actions.forEach(function (act) {
      if (!act || act.action === 'wifi_checkin' || !act.noteId) return;
      var note = w.Store.Notes.all().filter(function (n) { return n.id === act.noteId; })[0];
      if (!note) return;
      if (act.action === 'done' && !note.done) {
        w.Store.Notes.toggle(note.id);
        if (snzMap[note.id] != null) { delete snzMap[note.id]; snzDirty = true; }
        if (midMap[note.id] != null) { delete midMap[note.id]; midDirty = true; }
        changed = true;
      } else if (act.action === 'snooze' && act.until) {
        snzMap[note.id] = { at: act.at || Date.now(), until: Number(act.until) };
        snzDirty = true;
        w.Store.Notes.update(note.id, { snoozeUntil: Number(act.until) });
        changed = true;
      } else if (act.action === 'mid_notified' && act.stamp) {
        midMap[note.id] = String(act.stamp);
        midDirty = true;
        w.Store.Notes.update(note.id, { midNotifiedFor: String(act.stamp) });
        changed = true;
      } else if (act.action === 'advance_remind' && act.remindAt) {
        delete midMap[note.id];
        midDirty = true;
        w.Store.Notes.update(note.id, { remindAt: String(act.remindAt), midNotifiedFor: null });
        changed = true;
      }
    });

    if (snzDirty) {
      try { w.localStorage.setItem('calm_notes_alarm_snooze', JSON.stringify(snzMap)); } catch (e) {}
    }
    if (midDirty) {
      try { w.localStorage.setItem('calm_notes_mid_notified', JSON.stringify(midMap)); } catch (e) {}
    }
    if (changed) {
      try { if (w.NotesUI && typeof w.NotesUI.render === 'function') w.NotesUI.render(); } catch (e) {}
      try { if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush(); } catch (e) {}
    }
  }

  function buildNotesPayload() {
    if (!w.Store || !w.Store.Notes || typeof w.Store.Notes.all !== 'function') return [];
    var snzMap = readSnoozeMapLocal();
    var midMap = readMidMapLocal();
    return w.Store.Notes.all().slice(0, 500).map(function (n) {
      var snzUntil = Math.max(Number(n.snoozeUntil || 0), parseSnoozeUntilLocal(snzMap[n.id]));
      var midFor = n.midNotifiedFor || (midMap[n.id] ? String(midMap[n.id]) : null);
      return {
        id: n.id,
        text: n.text || '',
        priority: n.priority || 'mid',
        category: n.category || '',
        remindAt: n.remindAt || null,
        repeat: n.repeat || 'none',
        leadMin: Number(n.leadMin || 0),
        done: !!n.done,
        audioId: n.audioId || null,
        updatedAt: n.updatedAt || n.createdAt || '',
        snoozeUntil: snzUntil,
        midNotifiedFor: midFor
      };
    });
  }

  function doSyncNow() {
    if (isSyncing || !state.apiAvailable) return Promise.resolve(false);
    isSyncing = true;
    var body = {
      deviceId: getDeviceId(),
      actionToken: getActionToken() || undefined,
      telegramChatId: getTelegramChatId() || undefined,
      notes: buildNotesPayload(),
      attendance: lastAttendanceState || undefined
    };

    return w.fetch('/api/reminders/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) {
        if (r.status === 403) setActionToken('');
        return null;
      }
      return r.json();
    }).then(function (data) {
      isSyncing = false;
      if (!data || !data.ok) return false;
      if (data.actionToken) setActionToken(data.actionToken);
      state.hasSubscription = !!data.hasSubscription;
      state.hasTelegramChatId = !!data.hasTelegramChatId;
      state.telegramBotEnabled = !!data.telegramBotEnabled;
      state.webPushEnabled = !!data.webPushEnabled;
      state.lastSyncAt = Date.now();
      state.lastError = '';
      if (data.lastWifiCheckin && data.lastWifiCheckin.date) {
        state.lastWifiCheckin = data.lastWifiCheckin;
      }
      if (Array.isArray(data.pendingActions) && data.pendingActions.length) {
        applyPendingActions(data.pendingActions);
      }
      if (data.lastWifiCheckin && data.lastWifiCheckin.date) {
        try {
          if (w.WorkflowUI && typeof w.WorkflowUI.applyWifiCheckin === 'function') {
            w.WorkflowUI.applyWifiCheckin(data.lastWifiCheckin, { silent: true });
          }
        } catch (eWfLast) {}
      }
      emitChange();
      return true;
    }).catch(function () {
      isSyncing = false;
      return false;
    });
  }

  function syncNow(opts) {
    if (opts && opts.attendance) {
      lastAttendanceState = opts.attendance;
    }
    if (!state.apiAvailable) return Promise.resolve(false);
    if (opts && opts.immediate) {
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
      return doSyncNow();
    }
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      syncTimer = null;
      doSyncNow();
    }, SYNC_DEBOUNCE_MS);
    return Promise.resolve(true);
  }

  function fetchWifiConfig(action) {
    var reqAction = action === 'regenerate' ? 'regenerate' : 'get';
    var ready = state.apiAvailable ? Promise.resolve(true) : fetchConfig();
    return ready.then(function (ok) {
      if (!ok) {
        return { ok: false, error: 'Server belum terhubung. Buka lewat link server aplikasi untuk mengatur webhook Wi-Fi.' };
      }
      return w.fetch('/api/workflow/wifi-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          deviceId: getDeviceId(),
          actionToken: getActionToken() || undefined,
          action: reqAction
        })
      }).then(function (r) {
        if (r.status === 403) setActionToken('');
        return r.json().catch(function () { return null; }).then(function (data) {
          if (!r.ok || !data || !data.ok) {
            return { ok: false, error: (data && data.error) || 'Gagal memuat konfigurasi Wi-Fi kantor.' };
          }
          if (data.actionToken) setActionToken(data.actionToken);
          state.hasSubscription = !!data.hasSubscription;
          state.hasTelegramChatId = !!data.hasTelegramChatId;
          state.telegramBotEnabled = !!data.telegramBotEnabled;
          state.webPushEnabled = !!data.webPushEnabled;
          if (data.lastWifiCheckin) state.lastWifiCheckin = data.lastWifiCheckin;
          emitChange();
          return data;
        });
      }).catch(function () {
        return { ok: false, error: 'Koneksi ke server gagal. Periksa jaringan Anda lalu coba lagi.' };
      });
    });
  }

  function fetchConfig() {
    if (typeof w.fetch !== 'function') return Promise.resolve(false);
    return w.fetch('/api/push/config', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) return null;
        return r.json();
      })
      .then(function (cfg) {
        if (!cfg || typeof cfg !== 'object') return false;
        state.apiAvailable = true;
        state.vapidPublicKey = cfg.vapidPublicKey || '';
        state.webPushEnabled = !!cfg.webPushEnabled;
        state.telegramBotEnabled = !!cfg.telegramBotEnabled;
        emitChange();
        return true;
      })
      .catch(function () {
        state.apiAvailable = false;
        emitChange();
        return false;
      });
  }

  function registerSW() {
    if (!w.navigator || !('serviceWorker' in w.navigator)) return Promise.resolve(null);
    var proto = w.location && w.location.protocol;
    var host = w.location && w.location.hostname;
    var isSecure = proto === 'https:' || host === 'localhost' || host === '127.0.0.1';
    if (!isSecure) return Promise.resolve(null);

    return w.navigator.serviceWorker.register('sw.js', { scope: './' })
      .then(function (reg) {
        state.swReg = reg;
        state.swReady = true;
        emitChange();
        if (reg.pushManager && typeof reg.pushManager.getSubscription === 'function') {
          return reg.pushManager.getSubscription().then(function (sub) {
            if (sub && state.apiAvailable) {
              state.hasSubscription = true;
              return postSubscription(sub).then(function () { return reg; });
            }
            return reg;
          }).catch(function () { return reg; });
        }
        return reg;
      })
      .catch(function () {
        return null;
      });
  }

  function postSubscription(sub) {
    if (!state.apiAvailable) return Promise.resolve(false);
    var body = {
      deviceId: getDeviceId(),
      telegramChatId: getTelegramChatId() || undefined
    };
    if (sub) {
      body.subscription = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
    }
    return w.fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) return null;
      return r.json();
    }).then(function (data) {
      if (data && data.ok) {
        if (data.actionToken) setActionToken(data.actionToken);
        state.hasSubscription = !!data.hasSubscription;
        state.hasTelegramChatId = !!data.hasTelegramChatId;
        state.telegramBotEnabled = !!data.telegramBotEnabled;
        emitChange();
        return true;
      }
      return false;
    }).catch(function () { return false; });
  }

  function enable() {
    state.lastError = '';
    var tgId = getTelegramChatId();
    var isTg = !!(w.TG && w.TG.isTelegram);

    // Selalu segarkan status server terlebih dahulu agar tombol Aktifkan tidak macet pada state lama
    var cfgPromise = state.apiAvailable ? Promise.resolve(true) : fetchConfig();

    return cfgPromise.then(function () {
      // Di dalam Telegram Mini App, izin notifikasi browser biasanya tidak didukung —
      // alarm latar dikirim lewat chat Bot Telegram begitu terhubung ke server.
      if (isTg && tgId && state.apiAvailable && state.telegramBotEnabled) {
        return postSubscription(null).then(function () {
          return doSyncNow();
        }).then(function () {
          if (state.hasTelegramChatId) {
            return { ok: true, permission: state.permission, channel: 'telegram' };
          }
          state.lastError = 'Gagal mendaftarkan chat Telegram ke server.';
          emitChange();
          return { ok: false, permission: state.permission, error: state.lastError };
        });
      }

      if (isTg && !state.apiAvailable) {
        state.lastError = 'Link Mini App ini belum terhubung ke server notifikasi. Buka lewat link server aplikasi agar alarm Telegram aktif.';
        emitChange();
        return { ok: false, permission: state.permission, error: state.lastError };
      }

      var permPromise = (typeof w.Notification !== 'undefined')
        ? (w.Notification.permission === 'default'
            ? w.Notification.requestPermission()
            : Promise.resolve(w.Notification.permission))
        : Promise.resolve('unsupported');

      return permPromise.then(function (perm) {
        state.permission = perm;
        emitChange();

        if (perm !== 'granted') {
          if (tgId && state.apiAvailable) {
            return postSubscription(null).then(function () {
              return doSyncNow();
            }).then(function () {
              var tgOk = state.telegramBotEnabled && state.hasTelegramChatId;
              if (!tgOk) {
                state.lastError = state.telegramBotEnabled
                  ? 'Chat Telegram belum terhubung. Coba tutup lalu buka ulang Mini App.'
                  : 'Server terhubung, namun TELEGRAM_BOT_TOKEN belum terbaca di server.';
                emitChange();
              }
              return { ok: tgOk, permission: perm, channel: 'telegram', error: tgOk ? '' : state.lastError };
            });
          }
          state.lastError = perm === 'denied'
            ? 'Izin notifikasi diblokir di pengaturan browser/HP.'
            : (perm === 'unsupported'
                ? 'Browser ini tidak mendukung izin notifikasi web. Gunakan Chrome/Edge/PWA atau chat Bot Telegram.'
                : 'Izin notifikasi belum diberikan.');
          emitChange();
          return { ok: false, permission: perm, error: state.lastError };
        }

        var regPromise = state.swReg ? Promise.resolve(state.swReg) : registerSW();
        return regPromise.then(function (reg) {
          if (!reg || !reg.pushManager || !state.apiAvailable || !state.vapidPublicKey) {
            if (tgId && state.apiAvailable) {
              return postSubscription(null).then(function () { return doSyncNow(); }).then(function () {
                return { ok: true, permission: perm, channel: 'local+telegram' };
              });
            }
            return { ok: true, permission: perm, channel: 'local' };
          }
          return reg.pushManager.getSubscription().then(function (existing) {
            if (existing) return existing;
            return reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey)
            });
          }).then(function (sub) {
            return postSubscription(sub).then(function () {
              return doSyncNow();
            }).then(function () {
              return { ok: true, permission: perm, channel: 'webpush' };
            });
          }).catch(function (err) {
            state.lastError = (err && err.message) ? err.message : 'Gagal mendaftarkan Web Push.';
            emitChange();
            return { ok: false, permission: perm, error: state.lastError };
          });
        });
      });
    });
  }

  function disable() {
    var subPromise = (state.swReg && state.swReg.pushManager)
      ? state.swReg.pushManager.getSubscription().then(function (sub) {
          if (sub) return sub.unsubscribe();
          return true;
        }).catch(function () { return true; })
      : Promise.resolve(true);

    return subPromise.then(function () {
      state.hasSubscription = false;
      emitChange();
      if (!state.apiAvailable) return true;
      return w.fetch('/api/push/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: getDeviceId(), actionToken: getActionToken() || undefined })
      }).then(function () { return true; }).catch(function () { return false; });
    });
  }

  function showLocalNotification(title, options, onClick) {
    if (typeof w.Notification === 'undefined' || w.Notification.permission !== 'granted') {
      return Promise.resolve(null);
    }
    var opts = Object.assign({
      icon: ICON_PATH,
      badge: ICON_PATH,
      tag: 'alima-notif-' + Date.now()
    }, options || {});

    // Utamakan Service Worker showNotification (bekerja lebih andal di Android & background tab)
    if (state.swReg && typeof state.swReg.showNotification === 'function') {
      return state.swReg.showNotification(title, opts)
        .then(function () { return { via: 'sw' }; })
        .catch(function () {
          try {
            var n = new w.Notification(title, opts);
            if (typeof onClick === 'function') n.onclick = onClick;
            return n;
          } catch (e) { return null; }
        });
    }

    try {
      var notif = new w.Notification(title, opts);
      if (typeof onClick === 'function') notif.onclick = onClick;
      return Promise.resolve(notif);
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function test() {
    if (state.apiAvailable && (state.hasSubscription || (state.telegramBotEnabled && state.hasTelegramChatId))) {
      return w.fetch('/api/reminders/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: getDeviceId(), actionToken: getActionToken() || undefined })
      }).then(function (r) { return r.json(); }).then(function (data) {
        if (data && data.ok) {
          var wp = data.results && data.results.webPush && data.results.webPush.sent;
          var tg = data.results && data.results.telegram && data.results.telegram.sent;
          if (wp || tg) {
            return { ok: true, via: wp && tg ? 'Web Push & Telegram' : (wp ? 'Web Push' : 'Telegram') };
          }
        }
        return showLocalNotification('🔔 Tes Alarm Noted', {
          body: 'Notifikasi perangkat berfungsi. Aktifkan Web Push di browser/PWA agar tetap masuk saat ditutup.',
          tag: 'alima-test-local',
          renotify: true
        }).then(function () { return { ok: true, via: 'Lokal' }; });
      }).catch(function () {
        return showLocalNotification('🔔 Tes Alarm Noted', {
          body: 'Notifikasi perangkat aktif.',
          tag: 'alima-test-local',
          renotify: true
        }).then(function () { return { ok: true, via: 'Lokal' }; });
      });
    }

    if (typeof w.Notification !== 'undefined' && w.Notification.permission === 'granted') {
      return showLocalNotification('🔔 Tes Alarm Noted', {
        body: 'Notifikasi perangkat aktif.',
        tag: 'alima-test-local',
        renotify: true
      }).then(function () { return { ok: true, via: 'Lokal' }; });
    }

    return enable().then(function (res) {
      if (res && res.ok) {
        return showLocalNotification('🔔 Tes Alarm Noted', {
          body: 'Notifikasi berhasil diaktifkan!',
          tag: 'alima-test-local',
          renotify: true
        }).then(function () { return { ok: true, via: res.channel || 'Aktif' }; });
      }
      return res;
    });
  }

  function updatePushBarUI() {
    if (typeof w.document === 'undefined') return;
    var bar = w.document.getElementById('notePushBar');
    if (!bar) return;
    var statusEl = w.document.getElementById('notePushStatus');
    var hintEl = w.document.getElementById('notePushHint');
    var btnEnable = w.document.getElementById('btnNotePushEnable');
    var btnTest = w.document.getElementById('btnNotePushTest');
    var btnHelp = w.document.getElementById('btnNotePushHelp');
    if (!statusEl || !btnEnable) return;

    var st = getState();
    var isBgActive = st.hasSubscription || (st.telegramBotEnabled && st.hasTelegramChatId);

    bar.classList.remove('is-active', 'is-warn');
    if (isBgActive) {
      bar.classList.add('is-active');
      var channels = [];
      if (st.hasSubscription) channels.push('Web Push');
      if (st.telegramBotEnabled && st.hasTelegramChatId) channels.push('Telegram');
      statusEl.textContent = 'Alarm latar aktif (' + channels.join(' + ') + ')';
      if (hintEl) hintEl.textContent = 'Notifikasi & alarm tetap masuk meski Mini App ditutup.';
      btnEnable.textContent = 'Aktif';
      btnEnable.disabled = true;
      if (btnTest) btnTest.classList.remove('hidden');
    } else if (st.isTelegram && !st.apiAvailable) {
      bar.classList.add('is-warn');
      statusEl.textContent = 'Belum terhubung ke server notifikasi';
      if (hintEl) {
        hintEl.textContent = 'Link Mini App ini berjalan di hosting statis. Buka lewat link server aplikasi (atau publish ulang) agar alarm chat Bot Telegram otomatis aktif.';
      }
      btnEnable.textContent = 'Cek Ulang';
      btnEnable.disabled = false;
      if (btnTest) btnTest.classList.add('hidden');
    } else if (st.isTelegram && st.apiAvailable && !st.telegramBotEnabled) {
      bar.classList.add('is-warn');
      statusEl.textContent = 'Bot Telegram belum terbaca di server';
      if (hintEl) {
        hintEl.textContent = 'Server terhubung, tetapi TELEGRAM_BOT_TOKEN belum aktif di environment server ini. Publish/muat ulang aplikasi.';
      }
      btnEnable.textContent = 'Cek Ulang';
      btnEnable.disabled = false;
      if (btnTest) btnTest.classList.add('hidden');
    } else if (st.permission === 'granted') {
      bar.classList.add('is-warn');
      statusEl.textContent = 'Notifikasi tab aktif';
      if (hintEl) {
        hintEl.textContent = st.apiAvailable
          ? 'Ketuk Aktifkan agar Web Push tetap masuk saat aplikasi ditutup.'
          : 'Buka lewat link server aplikasi agar Web Push latar aktif.';
      }
      btnEnable.textContent = 'Aktifkan';
      btnEnable.disabled = !st.apiAvailable;
      if (btnTest) btnTest.classList.remove('hidden');
    } else if (st.permission === 'denied') {
      bar.classList.add('is-warn');
      statusEl.textContent = 'Izin notifikasi diblokir';
      if (hintEl) {
        hintEl.textContent = st.isTelegram
          ? 'Ketuk Cek Ulang untuk hubungkan alarm ke Bot Telegram, atau lihat Panduan izin browser.'
          : 'Aktifkan izin notifikasi di pengaturan browser/HP, lalu ketuk Cek Ulang.';
      }
      btnEnable.textContent = 'Cek Ulang';
      btnEnable.disabled = false;
      btnEnable.dataset.mode = 'recheck';
      if (btnTest) btnTest.classList.add('hidden');
      if (btnHelp) btnHelp.classList.remove('hidden');
    } else {
      statusEl.textContent = 'Alarm latar belum aktif';
      if (hintEl) {
        hintEl.textContent = st.isTelegram
          ? 'Ketuk Aktifkan untuk menghubungkan alarm ke chat Bot Telegram (pastikan sudah /start bot sekali).'
          : 'Ketuk Aktifkan untuk memberi izin notifikasi browser agar alarm tetap muncul saat ditutup.';
      }
      btnEnable.textContent = 'Aktifkan';
      btnEnable.disabled = false;
      btnEnable.dataset.mode = 'enable';
      if (btnTest) btnTest.classList.add('hidden');
      if (btnHelp) btnHelp.classList.add('hidden');
    }
    if (st.permission !== 'denied' && btnHelp) {
      btnHelp.classList.add('hidden');
    }
    if (st.permission !== 'denied' && btnEnable && btnEnable.dataset.mode === 'recheck') {
      btnEnable.dataset.mode = 'enable';
    }
  }

  function openPermissionHelp() {
    var isTg = !!(w.TG && w.TG.isTelegram);
    var html =
      '<div class="note-push-help-sheet">' +
        '<p class="note-push-help-intro">' +
          (isTg
            ? 'Di dalam Telegram Mini App, browser bawaan sering memblokir izin notifikasi web. Alarm tetap bisa masuk melalui chat <b>Bot Telegram</b>.'
            : 'Browser tidak dapat memunculkan ulang dialog izin secara otomatis setelah diblokir. Ikuti langkah singkat di bawah ini lalu ketuk <b>Cek Ulang</b>.') +
        '</p>' +
        '<div class="note-push-help-card">' +
          '<strong>1. Android (Chrome / Edge)</strong>' +
          '<ol>' +
            '<li>Ketuk ikon gembok / setelan di sebelah alamat situs.</li>' +
            '<li>Pilih <b>Izin</b> → <b>Notifikasi</b> → ubah ke <b>Izinkan</b>.</li>' +
            '<li>Kembali ke aplikasi ini lalu ketuk <b>Cek Ulang</b>.</li>' +
          '</ol>' +
        '</div>' +
        '<div class="note-push-help-card">' +
          '<strong>2. Telegram Mini App</strong>' +
          '<ol>' +
            '<li>Pastikan Anda sudah mengirim <b>/start</b> ke Bot Telegram aplikasi sekali.</li>' +
            '<li>Ketuk tombol <b>Cek Ulang</b> agar ID chat otomatis terhubung ke alarm.</li>' +
            '<li>Pastikan notifikasi chat bot tidak di-mute di Telegram.</li>' +
          '</ol>' +
        '</div>' +
        '<div class="note-push-help-card">' +
          '<strong>3. iPhone / iPad (Safari)</strong>' +
          '<ol>' +
            '<li>Tambahkan aplikasi ke Layar Utama (<i>Share → Add to Home Screen</i>).</li>' +
            '<li>Buka dari ikon di Layar Utama, lalu aktifkan izin melalui <b>Pengaturan HP → Notifikasi</b>.</li>' +
          '</ol>' +
        '</div>' +
        '<button type="button" class="btn primary block" id="btnNotePushHelpRecheck" style="margin-top:12px">Cek Ulang Sekarang</button>' +
      '</div>';

    if (w.App && typeof w.App.sheet === 'function') {
      w.App.sheet('Panduan Buka Izin Notifikasi', html);
      setTimeout(function () {
        var rBtn = w.document.getElementById('btnNotePushHelpRecheck');
        if (rBtn) {
          rBtn.addEventListener('click', function () {
            rBtn.disabled = true;
            rBtn.textContent = 'Memeriksa...';
            recheckPermission().then(function (res) {
              updatePushBarUI();
              if (w.App && w.App.closeSheet) w.App.closeSheet();
              if (w.App && w.App.toast) {
                if (res && res.ok) w.App.toast(res.message || '✓ Alarm latar belakang aktif!', 2800, 'ok');
                else w.App.toast((res && res.error) || 'Izin masih diblokir. Cek pengaturan perangkat lalu coba lagi.', 3200);
              }
            });
          });
        }
      }, 40);
    } else if (w.App && w.App.toast) {
      w.App.toast('Buka Setelan Situs → Notifikasi → Izinkan, lalu ketuk Cek Ulang.', 3800);
    }
  }

  function recheckPermission() {
    state.lastError = '';
    var newPerm = (typeof w.Notification !== 'undefined' && w.Notification.permission)
      ? w.Notification.permission
      : state.permission;
    state.permission = newPerm;
    emitChange();

    var tgId = getTelegramChatId();
    var isTg = !!(w.TG && w.TG.isTelegram);

    return fetchConfig().then(function () {
      // Jika user sudah membuka izin browser, lanjut aktifkan Web Push
      if (state.permission === 'granted') {
        return enable().then(function (res) {
          if (res && res.ok) {
            return { ok: true, channel: res.channel || 'push', message: '✓ Izin aktif! Alarm latar belakang siap.' };
          }
          return { ok: false, error: (res && res.error) || 'Gagal mengaktifkan push. Coba lagi sebentar.' };
        });
      }
      // Jika masih diblokir namun berada di Telegram / punya Chat ID, coba sambungkan ke Bot Telegram
      if (tgId && state.apiAvailable) {
        return postSubscription(null).then(function () {
          return doSyncNow();
        }).then(function () {
          if (state.telegramBotEnabled && state.hasTelegramChatId) {
            return { ok: true, channel: 'telegram', message: '✓ Alarm terhubung ke Bot Telegram!' };
          }
          return {
            ok: false,
            error: state.telegramBotEnabled
              ? 'ID Telegram belum terhubung. Kirim /start ke bot lalu buka ulang Mini App.'
              : 'Izin browser diblokir & Bot Telegram belum terbaca di server ini.'
          };
        });
      }
      if (isTg && !state.apiAvailable) {
        return {
          ok: false,
          error: 'Link Mini App ini belum terhubung ke server notifikasi. Buka lewat link server aplikasi untuk alarm Telegram.'
        };
      }
      return {
        ok: false,
        error: 'Izin notifikasi masih diblokir. Ketuk Panduan untuk cara membukanya.'
      };
    });
  }

  function bindPushBarUI() {
    var btnEnable = w.document.getElementById('btnNotePushEnable');
    var btnTest = w.document.getElementById('btnNotePushTest');
    var btnHelp = w.document.getElementById('btnNotePushHelp');
    if (btnEnable && !btnEnable._pushBound) {
      btnEnable._pushBound = true;
      btnEnable.addEventListener('click', function () {
        var mode = btnEnable.dataset.mode || 'enable';
        btnEnable.disabled = true;
        btnEnable.textContent = 'Proses...';
        var task = mode === 'recheck' ? recheckPermission() : enable();
        task.then(function (res) {
          updatePushBarUI();
          if (w.App && w.App.toast) {
            if (res && res.ok) w.App.toast(res.message || '✓ Alarm latar belakang aktif!', 2600, 'ok');
            else w.App.toast((res && res.error) || 'Izin notifikasi belum aktif.', 3200);
          }
        });
      });
    }
    if (btnHelp && !btnHelp._pushBound) {
      btnHelp._pushBound = true;
      btnHelp.addEventListener('click', function () {
        openPermissionHelp();
      });
    }
    if (btnTest && !btnTest._pushBound) {
      btnTest._pushBound = true;
      btnTest.addEventListener('click', function () {
        test().then(function (res) {
          if (w.App && w.App.toast) {
            if (res && res.ok) w.App.toast('Tes notifikasi dikirim (' + (res.via || 'Lokal') + ').', 2500, 'ok');
            else w.App.toast((res && res.error) || 'Gagal mengirim tes notifikasi.', 2600);
          }
        });
      });
    }
    updatePushBarUI();
  }

  function bindServiceWorkerMessages() {
    if (!w.navigator || !('serviceWorker' in w.navigator)) return;
    w.navigator.serviceWorker.addEventListener('message', function (ev) {
      var msg = ev && ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'nava-open-view' && msg.view) {
        if (w.App && typeof w.App.go === 'function') w.App.go(msg.view);
        if (msg.view === 'notes') {
          if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('noted');
          if (w.NotesUI && w.NotesUI.check) w.NotesUI.check();
        } else if (msg.view === 'workflow') {
          if (w.WorkflowUI && w.WorkflowUI.checkReminder) w.WorkflowUI.checkReminder();
        }
      } else if (msg.type === 'nava-reminder-action') {
        syncNow({ immediate: true });
      }
    });
  }

  function init() {
    bindServiceWorkerMessages();
    bindPushBarUI();

    fetchConfig().then(function (ok) {
      return registerSW().then(function () {
        if (!ok) return;
        // Jika berjalan di dalam Telegram Mini App dan token bot aktif, langsung daftarkan chat id
        var tgId = getTelegramChatId();
        if (tgId) {
          postSubscription(null).then(function () { doSyncNow(); });
        } else {
          doSyncNow();
        }
      });
    });

    // Tarik pending actions & cek ulang izin notifikasi setiap kali Mini App kembali aktif
    if (w.document) {
      w.document.addEventListener('visibilitychange', function () {
        if (w.document.hidden) return;
        var prevPerm = state.permission;
        if (typeof w.Notification !== 'undefined' && w.Notification.permission) {
          state.permission = w.Notification.permission;
        }
        if (prevPerm !== state.permission) {
          emitChange();
          if (state.permission === 'granted' && state.apiAvailable) {
            registerSW();
          }
        }
        if (state.apiAvailable) {
          doSyncNow();
        }
      });
    }
  }

  w.PushMgr = {
    init: init,
    enable: enable,
    disable: disable,
    test: test,
    recheckPermission: recheckPermission,
    openPermissionHelp: openPermissionHelp,
    syncNow: syncNow,
    fetchWifiConfig: fetchWifiConfig,
    getDeviceId: getDeviceId,
    getActionToken: getActionToken,
    showLocalNotification: showLocalNotification,
    getState: getState,
    onChange: onChange,
    updateUI: updatePushBarUI
  };

  if (w.document) {
    if (w.document.readyState === 'loading') {
      w.document.addEventListener('DOMContentLoaded', init);
    } else {
      setTimeout(init, 200);
    }
  }
})(window);
