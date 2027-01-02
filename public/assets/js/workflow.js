/* =========================================================
   workflow.js — Modul Workflow: Absensi & Payroll Gaji + Catatan
   Berdasarkan Skema Kompensasi & Format Absensi Bulanan Teknisi
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return [].slice.call(document.querySelectorAll(s)); };
  var TG = w.TG;

  var STORAGE_PREFIX = 'calm_workflow_payroll_';
  var ANGSURAN_KEY = 'calm_workflow_angsuran_plan';
  var WIFI_AUTO_KEY = 'calm_workflow_wifi_auto';
  var WIFI_EDGE_URL = 'https://tpolunkalvyrrwodvdov.supabase.co/functions/v1/wifi-checkin';
  var PRESENCE_EDGE_URL = 'https://tpolunkalvyrrwodvdov.supabase.co/functions/v1/presence-checkin';
  var JARVIS_SSIDS = ['LIA MUA 2', 'LIA MUA 3'];
  var LOKASI_AUTO_KEY = 'calm_workflow_lokasi_auto_cek'; // per perangkat: tanggal terakhir dicek
  var TOKO_LAT = -6.8121471; // Intika Gadget, Wergu Kulon
  var TOKO_LNG = 110.8423637;
  var TOKO_RADIUS_M = 150;
  var STANDARD_START = '09:00'; // Jam masuk standar 09.00
  var APP_URL = (w.ALIMA_BASE_URL || 'https://app8842237612.tgcloud.ai/') + '?view=workflow';

  // State aktif payroll
  var curMonth = ''; // YYYY-MM
  var selectedDate = ''; // YYYY-MM-DD
  var selectedWeek = 1; // 1 | 2 | 3 | 4 | 5 | 6 (tanpa 'all', default minggu berjalan)
  var disiplinUserToggled = null; // null (otomatis) | 'open' | 'closed'
  var prevAnyTierPossible = null;
  var quickCardManualExpand = false;
  var _lastKnownToday = '';
  var _alarmActive = false;
  var _nineAmTimer = null;
  var _checkReminderFn = null;
  var _pendingPopupDate = '';
  var _mapsFetching = false;
  var _mapsErrorLatched = false;
  var MAPS_EDGE_URL = 'https://tpolunkalvyrrwodvdov.supabase.co/functions/v1/maps-place-stats';
  var _angModalOpen = false;
  var angsuranPlan = null;
  var payrollData = {
    mapsBefore: 1160,
    mapsAfter: '',
    mapsBeforeManual: false,
    mapsMeta: null,
    bonusMapsCount: 0,
    bonusUnitRp: 0,
    bonusBon: 0,
    bonusAngsuran: 0,
    disciplineTier: 'auto', // auto | full_clean | min_clean | full_late | min_late
    thpManual: null,
    thpLocked: false,
    thpLockedAmount: 0,
    thpLockedTxId: null,
    thpLockedAt: null,
    days: {} // 'YYYY-MM-DD': { status: 'masuk'|'terlambat'|'libur'|'libur_kantor'|'none', time: '09:00', lateMin: 0 }
  };

  function getPrevMonth(ym) {
    var p = String(ym || '').split('-');
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    if (!y || !m) return '';
    m -= 1;
    if (m < 1) { m = 12; y -= 1; }
    return y + '-' + String(m).padStart(2, '0');
  }

  function getNextMonth(ym) {
    var p = String(ym || '').split('-');
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    if (!y || !m) return '';
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    return y + '-' + String(m).padStart(2, '0');
  }

  function resolveMapsBeforeFromPrev(ym, existingBefore) {
    var prev = getPrevMonth(ym);
    if (prev) {
      try {
        var rawPrev = localStorage.getItem(STORAGE_PREFIX + prev);
        if (rawPrev) {
          var pData = JSON.parse(rawPrev);
          var prevAfter = parseInt(pData && pData.mapsAfter, 10);
          if (!isNaN(prevAfter) && prevAfter > 0) {
            return { value: prevAfter, fromPrev: true };
          }
        }
      } catch (e) {}
    }
    var curVal = parseInt(existingBefore, 10);
    if (!isNaN(curVal) && curVal > 0) {
      return { value: curVal, fromPrev: false };
    }
    return { value: 1160, fromPrev: false };
  }

  function propagateAfterToNextMonth(ym, afterRaw) {
    var afterVal = parseInt(afterRaw, 10);
    if (!ym || isNaN(afterVal) || afterVal <= 0) return;
    var nextYm = getNextMonth(ym);
    if (!nextYm) return;
    try {
      var rawNext = localStorage.getItem(STORAGE_PREFIX + nextYm);
      if (!rawNext) return;
      var nextData = JSON.parse(rawNext);
      if (!nextData || typeof nextData !== 'object') return;
      if (nextData.mapsBefore === afterVal && !nextData.mapsBeforeManual) return;
      nextData.mapsBefore = afterVal;
      nextData.mapsBeforeManual = false;
      var afRaw = nextData.mapsAfter;
      var af = (afRaw === '' || afRaw == null) ? 0 : Math.max(0, parseInt(afRaw, 10) || 0);
      nextData.bonusMapsCount = af > afterVal ? (af - afterVal) : 0;
      nextData.updatedAt = new Date().toISOString();
      localStorage.setItem(STORAGE_PREFIX + nextYm, JSON.stringify(nextData));
      try {
        if (w.Sync && typeof w.Sync.scheduleWorkflowPush === 'function') w.Sync.scheduleWorkflowPush();
        else if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
      } catch (ePushNext) {}
    } catch (e) {}
  }

  function syncMapsCountFromBeforeAfter() {
    var bf = Math.max(0, parseInt(payrollData.mapsBefore, 10) || 0);
    var afRaw = payrollData.mapsAfter;
    var af = (afRaw === '' || afRaw == null) ? 0 : Math.max(0, parseInt(afRaw, 10) || 0);
    payrollData.bonusMapsCount = af > bf ? (af - bf) : 0;
  }

  function rupiah(n) {
    n = Math.round(Number(n) || 0);
    return 'Rp ' + n.toLocaleString('id-ID');
  }

  function getDaysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
  }

  function parseTimeMinutes(tStr) {
    if (!tStr || !/^\d{1,2}:\d{2}$/.test(tStr)) return 9 * 60;
    var p = tStr.split(':');
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function nowWIB() {
    var d = new Date(Date.now() + 7 * 3600000);
    var yr = d.getUTCFullYear();
    var mo = d.getUTCMonth() + 1;
    var dy = d.getUTCDate();
    var hr = d.getUTCHours();
    var mn = d.getUTCMinutes();
    return {
      year: yr,
      month: mo,
      day: dy,
      hours: hr,
      minutes: mn,
      dateStr: yr + '-' + String(mo).padStart(2, '0') + '-' + String(dy).padStart(2, '0'),
      timeStr: String(hr).padStart(2, '0') + ':' + String(mn).padStart(2, '0')
    };
  }

  function todayStr() {
    return nowWIB().dateStr;
  }

  function msUntilNext9AmWib() {
    var wibMs = Date.now() + 7 * 3600000;
    var wib = new Date(wibMs);
    var targetUtcMs = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate(), 9, 0, 0, 50);
    if (wibMs >= targetUtcMs) {
      targetUtcMs += 24 * 60 * 60 * 1000;
    }
    return Math.max(200, targetUtcMs - wibMs);
  }

  var _calViewYM = '';
  var _calOpen = false;

  function isQuickCardAutoCollapsed() {
    // Default terlipat: dibuka/ditutup lewat ikon jam di baris atas
    return true;
  }

  function isQuickCardVisible() {
    return !!quickCardManualExpand;
  }

  function loadMonthData(ym) {
    curMonth = ym;
    disiplinUserToggled = null;
    prevAnyTierPossible = null;
    var tStr = todayStr();
    if (tStr.slice(0, 7) === ym) {
      selectedDate = tStr;
    } else {
      selectedDate = ym + '-01';
    }

    var resolvedDef = resolveMapsBeforeFromPrev(ym, null);
    var raw = localStorage.getItem(STORAGE_PREFIX + ym);
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        var resolved = resolveMapsBeforeFromPrev(ym, parsed && parsed.mapsBefore);
        payrollData = Object.assign({
          mapsBefore: resolved.value,
          mapsAfter: '',
          mapsBeforeManual: false,
          mapsMeta: null,
          bonusMapsCount: 0,
          bonusUnitCount: 0,
          bonusUnitRp: 0,
          bonusBon: 0,
          bonusAngsuran: 0,
          disciplineTier: 'auto',
          thpManual: null,
          thpLocked: false,
          thpLockedAmount: 0,
          thpLockedTxId: null,
          thpLockedAt: null,
          days: {}
        }, parsed);
        var needSave = false;
        if (payrollData.mapsBeforeManual) {
          payrollData.mapsBeforeManual = false;
          needSave = true;
        }
        if (payrollData.mapsBefore !== resolved.value) {
          payrollData.mapsBefore = resolved.value;
          needSave = true;
        }
        var validTiers = { auto: 1, full_clean: 1, min_clean: 1, full_late: 1, min_late: 1 };
        if (!validTiers[payrollData.disciplineTier]) {
          payrollData.disciplineTier = 'auto';
          needSave = true;
        }
        syncMapsCountFromBeforeAfter();
        if (needSave) saveMonthData({ skipTimestamp: true, skipSync: true });
      } catch (e) {
        console.warn('Gagal membaca payrollData:', e);
      }
    } else {
      // Jangan menulis bulan kosong ke localStorage / memicu push sebelum ada input,
      // agar browser kosong tidak pernah menimpa data asli dari Telegram/cloud.
      payrollData = {
        mapsBefore: resolvedDef.value,
        mapsAfter: '',
        mapsBeforeManual: false,
        mapsMeta: null,
        bonusMapsCount: 0,
        bonusUnitCount: 0,
        bonusUnitRp: 0,
        bonusBon: 0,
        bonusAngsuran: 0,
        disciplineTier: 'auto',
        thpManual: null,
        thpLocked: false,
        thpLockedAmount: 0,
        thpLockedTxId: null,
        thpLockedAt: null,
        updatedAt: null,
        days: {}
      };
      syncMapsCountFromBeforeAfter();
    }
  }

  function saveMonthData(opts) {
    if (!curMonth) return;
    opts = opts || {};
    if (!opts.skipTimestamp) {
      payrollData.updatedAt = new Date().toISOString();
    }
    try {
      localStorage.setItem(STORAGE_PREFIX + curMonth, JSON.stringify(payrollData));
    } catch (e) {
      console.warn('Gagal menyimpan payrollData:', e);
    }
    if (!opts.skipSync) {
      try {
        if (w.Sync && typeof w.Sync.scheduleWorkflowPush === 'function') w.Sync.scheduleWorkflowPush();
        else if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
      } catch (ePushWf) {}
    }
  }

  function syncFormInputsFromState() {
    var inMapsBefore = $('#wfInMapsBefore');
    if (inMapsBefore) inMapsBefore.value = payrollData.mapsBefore != null ? payrollData.mapsBefore : 1160;
    var inMapsAfter = $('#wfInMapsAfter');
    if (inMapsAfter && document.activeElement !== inMapsAfter) {
      inMapsAfter.value = (payrollData.mapsAfter !== '' && payrollData.mapsAfter != null) ? payrollData.mapsAfter : '';
    }
    var inCount = $('#wfInBonusUnitCount');
    if (inCount && document.activeElement !== inCount) {
      inCount.value = payrollData.bonusUnitCount || 0;
    }
    var inBon = $('#wfInBon');
    if (inBon && document.activeElement !== inBon) {
      inBon.value = payrollData.bonusBon || 0;
    }
    var inAngsuran = $('#wfInAngsuran');
    if (inAngsuran && document.activeElement !== inAngsuran) {
      inAngsuran.value = payrollData.bonusAngsuran || 0;
    }
    var selTier = $('#wfSelDisciplineTier');
    if (selTier) selTier.value = payrollData.disciplineTier || 'auto';
    renderMapsMetaUI();
  }

  function formatMapsSyncTime(isoStr) {
    if (!isoStr) return '';
    try {
      var d = new Date(isoStr);
      if (isNaN(d.getTime())) return '';
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) {
      return '';
    }
  }

  function isSafeMapsUrl(url) {
    return typeof url === 'string' && /^https:\/\/(www\.)?(google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl)\b/i.test(url);
  }

  function renderMapsMetaUI() {
    var elMeta = $('#wfMapsMeta');
    if (!elMeta) return;
    while (elMeta.firstChild) elMeta.removeChild(elMeta.firstChild);
    var m = payrollData.mapsMeta;
    if (!m || (m.rating == null && m.userRatingCount == null)) {
      elMeta.classList.add('hidden');
      return;
    }
    var parts = [];
    if (m.rating != null) {
      parts.push('★ ' + Number(m.rating).toFixed(1).replace('.', ','));
    }
    if (m.userRatingCount != null) {
      parts.push(Number(m.userRatingCount).toLocaleString('id-ID') + ' ulasan');
    }
    var tm = formatMapsSyncTime(m.fetchedAt);
    if (tm) parts.push('sync ' + tm);
    var txt = document.createElement('span');
    txt.textContent = parts.join(' · ');
    elMeta.appendChild(txt);
    if (isSafeMapsUrl(m.mapsUrl)) {
      var sep = document.createElement('span');
      sep.textContent = '·';
      elMeta.appendChild(sep);
      var lnk = document.createElement('a');
      lnk.href = m.mapsUrl;
      lnk.target = '_blank';
      lnk.rel = 'noopener noreferrer';
      lnk.textContent = 'Maps ↗';
      elMeta.appendChild(lnk);
    }
    elMeta.classList.remove('hidden');
  }

  function setMapsQuotaNotice(message, helpUrl) {
    var el = $('#wfMapsQuotaNotice');
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    if (!message) {
      el.classList.add('hidden');
      return;
    }
    var span = document.createElement('span');
    span.textContent = message + ' ';
    el.appendChild(span);
    if (typeof helpUrl === 'string' && /^https:\/\/developers\.google\.com\//i.test(helpUrl)) {
      var a = document.createElement('a');
      a.href = helpUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Info kuota';
      el.appendChild(a);
    }
    el.classList.remove('hidden');
  }

  function setMapsRefreshBusy(busy) {
    var btn = $('#wfBtnRefreshMaps');
    if (!btn) return;
    btn.disabled = !!busy;
    btn.classList.toggle('is-loading', !!busy);
  }

  function fetchMapsEndpoint(url, ctrl) {
    var fetchOpts = { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (ctrl) fetchOpts.signal = ctrl.signal;
    return fetch(url, fetchOpts).then(function (resp) {
      var ct = (resp.headers && typeof resp.headers.get === 'function') ? String(resp.headers.get('content-type') || '') : '';
      return resp.text().then(function (raw) {
        var data = null;
        if (raw && (ct.indexOf('application/json') !== -1 || /^\s*\{/.test(raw))) {
          try { data = JSON.parse(raw); } catch (eJ) { data = null; }
        }
        return { status: resp.status, ok: resp.ok, contentType: ct, data: data };
      });
    });
  }

  function isMapsRouteUnavailable(res) {
    if (!res) return true;
    if (res.ok && res.data && res.data.ok) return false;
    return !res.data && (res.status === 404 || res.status === 405 || res.contentType.indexOf('text/html') !== -1);
  }

  function refreshMapsAfter(opts) {
    var force = !(opts && opts.force === false);
    var silent = !!(opts && opts.silent);
    if (_mapsFetching) return;
    _mapsErrorLatched = false;
    _mapsFetching = true;
    setMapsRefreshBusy(true);
    setMapsQuotaNotice('', '');

    var qs = '?force=1&t=' + Date.now();
    var localUrl = '/api/maps/place-stats' + qs;
    var edgeUrl = MAPS_EDGE_URL + qs;
    var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    var settled = false;
    var timer = null;

    function finish() {
      if (timer) { clearTimeout(timer); timer = null; }
      _mapsFetching = false;
      setMapsRefreshBusy(false);
    }

    function showMapsErr(msg, helpUrl) {
      if (!silent || helpUrl) setMapsQuotaNotice(msg, helpUrl || '');
      if (!silent && w.App && w.App.toast) w.App.toast(msg);
    }

    var timeoutPromise = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (eA) {} }
        var err = new Error('timeout');
        err.name = 'AbortError';
        reject(err);
      }, 15000);
    });

    var attemptPromise = fetchMapsEndpoint(localUrl, ctrl)
      .then(function (localRes) {
        if (!isMapsRouteUnavailable(localRes)) {
          return { res: localRes, via: 'local' };
        }
        return fetchMapsEndpoint(edgeUrl, ctrl).then(function (edgeRes) {
          return { res: edgeRes, via: 'edge' };
        });
      })
      .catch(function (err) {
        if (err && err.name === 'AbortError') throw err;
        return fetchMapsEndpoint(edgeUrl, ctrl).then(function (edgeRes) {
          return { res: edgeRes, via: 'edge' };
        });
      });

    Promise.race([attemptPromise, timeoutPromise])
      .then(function (wrap) {
        if (settled) return;
        settled = true;
        var res = wrap.res;
        if (!res || !res.ok || !res.data || !res.data.ok) {
          var errMsg = (res && res.data && res.data.error) || '';
          if (!errMsg) {
            if (isMapsRouteUnavailable(res)) {
              errMsg = 'Endpoint Google Maps belum aktif di link hosting statis ini. Deploy fungsi cloud maps-place-stats atau buka lewat link server aplikasi.';
            } else if (res && res.status === 503) {
              errMsg = 'Kunci Google Maps API belum tersedia di server.';
            } else if (res && res.status === 429) {
              errMsg = 'Kuota Google Maps sementara habis. Coba lagi nanti.';
            } else if (res && res.status === 403) {
              errMsg = 'Akses Google Maps ditolak di server. Cek izin Places API (New).';
            } else if (res && res.status >= 500) {
              errMsg = 'Server Google Maps sedang bermasalah (HTTP ' + res.status + ').';
            } else {
              errMsg = 'Gagal mengambil data Google Maps.';
            }
          }
          showMapsErr(errMsg, res && res.data && res.data.helpUrl);
          return;
        }

        _mapsErrorLatched = false;
        setMapsQuotaNotice('', '');
        var d = res.data;
        payrollData.mapsMeta = {
          name: d.name || '',
          rating: d.rating != null ? Number(d.rating) : null,
          userRatingCount: d.userRatingCount != null ? Number(d.userRatingCount) : null,
          mapsUrl: d.mapsUrl || '',
          fetchedAt: d.fetchedAt || new Date().toISOString()
        };
        if (d.userRatingCount != null && Number.isFinite(Number(d.userRatingCount))) {
          payrollData.mapsAfter = Math.max(0, Math.round(Number(d.userRatingCount)));
          syncMapsCountFromBeforeAfter();
        }
        saveMonthData();
        syncFormInputsFromState();
        renderPayrollSlip(calculateSummary());
        renderMapsMetaUI();
        if (!silent && w.App && w.App.toast) {
          var starTxt = d.rating != null ? ' (★ ' + Number(d.rating).toFixed(1).replace('.', ',') + ')' : '';
          var countTxt = d.userRatingCount != null ? Number(d.userRatingCount).toLocaleString('id-ID') : '-';
          w.App.toast('Maps diperbarui: ' + countTxt + starTxt, 2800, 'ok');
        }
        if (!silent && TG && typeof TG.haptic === 'function') TG.haptic('success');
      })
      .catch(function (err) {
        if (settled) return;
        settled = true;
        var isTimeout = !!(err && err.name === 'AbortError');
        var msg = isTimeout
          ? 'Koneksi Google Maps timeout. Silakan ketuk refresh lagi.'
          : 'Tidak bisa terhubung ke layanan Google Maps. Periksa koneksi lalu ketuk refresh lagi.';
        showMapsErr(msg, '');
      })
      .then(finish, finish);
  }

  function exportAllWorkflow() {
    var months = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(STORAGE_PREFIX) !== 0) continue;
        var ym = k.slice(STORAGE_PREFIX.length);
        if (!/^\d{4}-\d{2}$/.test(ym)) continue;
        var raw = localStorage.getItem(k);
        if (!raw) continue;
        try {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') months[ym] = parsed;
        } catch (eP) {}
      }
    } catch (e) {}
    var remindLastAt = null;
    try {
      var rRaw = localStorage.getItem(REMIND_LAST_AT_KEY);
      if (rRaw) remindLastAt = JSON.parse(rRaw);
    } catch (eR) {}
    return {
      months: months,
      remindLastAt: remindLastAt,
      angsuranPlan: loadAngsuranPlan(),
      wifiAuto: loadWifiAuto()
    };
  }

  function reloadFromStorage() {
    var targetYm = curMonth || todayStr().slice(0, 7);
    loadAngsuranPlan();
    loadWifiAuto();
    loadMonthData(targetYm);
    syncFormInputsFromState();
    renderAll();
    if (_angModalOpen) renderAngsuranModal();
    if (_wifiModalOpen) renderWifiModal();
    if (_checkReminderFn) {
      try { _checkReminderFn(); } catch (eRem) {}
    }
  }

  /* ---------------- Rencana Angsuran Utama (Read-only terhadap Slip) ---------------- */
  function defaultAngsuranPlan() {
    return {
      title: '',
      monthlyAmount: 0,
      tenorMonths: 12,
      startMonth: curMonth || todayStr().slice(0, 7),
      totalAmountOverride: null,
      notes: '',
      manualPaidMonths: {},
      updatedAt: null
    };
  }

  function normalizeAngsuranPlan(raw) {
    var def = defaultAngsuranPlan();
    if (!raw || typeof raw !== 'object') return null;
    var monthly = Math.max(0, parseInt(raw.monthlyAmount, 10) || 0);
    var tenor = Math.max(1, Math.min(120, parseInt(raw.tenorMonths, 10) || 12));
    var sm = /^\d{4}-\d{2}$/.test(String(raw.startMonth || '')) ? String(raw.startMonth) : def.startMonth;
    var ov = (raw.totalAmountOverride === '' || raw.totalAmountOverride == null) ? null : Math.max(0, parseInt(raw.totalAmountOverride, 10) || 0);
    if (ov === 0) ov = null;
    var paidMap = {};
    if (raw.manualPaidMonths && typeof raw.manualPaidMonths === 'object') {
      Object.keys(raw.manualPaidMonths).forEach(function (k) {
        if (/^\d{4}-\d{2}$/.test(k) && raw.manualPaidMonths[k]) paidMap[k] = true;
      });
    }
    return {
      title: String(raw.title || '').slice(0, 80),
      monthlyAmount: monthly,
      tenorMonths: tenor,
      startMonth: sm,
      totalAmountOverride: ov,
      notes: String(raw.notes || '').slice(0, 240),
      manualPaidMonths: paidMap,
      updatedAt: raw.updatedAt || null
    };
  }

  function loadAngsuranPlan() {
    try {
      var raw = localStorage.getItem(ANGSURAN_KEY);
      if (raw) {
        angsuranPlan = normalizeAngsuranPlan(JSON.parse(raw));
        return angsuranPlan;
      }
    } catch (e) {}
    angsuranPlan = null;
    return null;
  }

  function saveAngsuranPlan(nextPlan) {
    var clean = normalizeAngsuranPlan(nextPlan);
    if (!clean) return null;
    clean.updatedAt = new Date().toISOString();
    angsuranPlan = clean;
    try {
      localStorage.setItem(ANGSURAN_KEY, JSON.stringify(clean));
    } catch (e) {}
    try {
      if (w.Sync && typeof w.Sync.scheduleWorkflowPush === 'function') w.Sync.scheduleWorkflowPush();
      else if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
    } catch (eS) {}
    return clean;
  }

  function addMonthsYm(ym, offset) {
    var p = String(ym || '').split('-');
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    if (!y || !m) return todayStr().slice(0, 7);
    var total = (y * 12 + (m - 1)) + (offset || 0);
    var ny = Math.floor(total / 12);
    var nm = (total % 12) + 1;
    return ny + '-' + String(nm).padStart(2, '0');
  }

  function formatMonthShort(ym) {
    var p = String(ym || '').split('-');
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    var moNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    if (!y || !m) return ym || '-';
    return (moNames[m - 1] || m) + ' ' + y;
  }

  function getPayrollAngsuranForMonth(ym) {
    if (ym === curMonth && payrollData) {
      return Math.max(0, parseInt(payrollData.bonusAngsuran, 10) || 0);
    }
    try {
      var raw = localStorage.getItem(STORAGE_PREFIX + ym);
      if (raw) {
        var parsed = JSON.parse(raw);
        return Math.max(0, parseInt(parsed && parsed.bonusAngsuran, 10) || 0);
      }
    } catch (e) {}
    return 0;
  }

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function computeAngsuranSummary(plan) {
    var p = normalizeAngsuranPlan(plan) || defaultAngsuranPlan();
    var todayYm = todayStr().slice(0, 7);
    var rows = [];
    var totalPaid = 0;
    var payrollRecordedTotal = 0;
    var paidCount = 0;
    var payrollMonthsCount = 0;

    for (var i = 0; i < p.tenorMonths; i++) {
      var ym = addMonthsYm(p.startMonth, i);
      var payrollPaid = getPayrollAngsuranForMonth(ym);
      var isManualPaid = !!(p.manualPaidMonths && p.manualPaidMonths[ym]);
      var effectivePaid = payrollPaid > 0 ? payrollPaid : (isManualPaid ? p.monthlyAmount : 0);
      var isPaid = payrollPaid > 0 || isManualPaid;
      var status = 'belum';
      if (isPaid) status = payrollPaid > 0 ? 'slip' : 'manual';
      else if (ym === todayYm) status = 'berjalan';
      else if (ym < todayYm) status = 'lewat';

      totalPaid += effectivePaid;
      payrollRecordedTotal += payrollPaid;
      if (isPaid) paidCount++;
      if (payrollPaid > 0) payrollMonthsCount++;

      rows.push({
        index: i + 1,
        ym: ym,
        label: formatMonthShort(ym),
        target: p.monthlyAmount,
        payrollPaid: payrollPaid,
        isManualPaid: isManualPaid,
        effectivePaid: effectivePaid,
        isPaid: isPaid,
        status: status
      });
    }

    var calcTotal = p.monthlyAmount * p.tenorMonths;
    var totalBase = (p.totalAmountOverride != null && p.totalAmountOverride > 0) ? p.totalAmountOverride : calcTotal;
    var remainingAmount = Math.max(0, totalBase - totalPaid);
    var remainingMonths = Math.max(0, p.tenorMonths - paidCount);
    var progressPct = totalBase > 0 ? Math.min(100, Math.round((totalPaid / totalBase) * 100)) : 0;
    var stateLabel = 'Belum Diatur';
    var stateCls = 'is-empty';
    if (totalBase > 0 || p.monthlyAmount > 0) {
      if (remainingAmount <= 0 && totalBase > 0) {
        stateLabel = 'Lunas';
        stateCls = 'is-done';
      } else {
        stateLabel = 'Aktif';
        stateCls = 'is-active';
      }
    }

    return {
      plan: p,
      rows: rows,
      calcTotal: calcTotal,
      totalBase: totalBase,
      totalPaid: totalPaid,
      payrollRecordedTotal: payrollRecordedTotal,
      payrollMonthsCount: payrollMonthsCount,
      paidCount: paidCount,
      remainingAmount: remainingAmount,
      remainingMonths: remainingMonths,
      progressPct: progressPct,
      stateLabel: stateLabel,
      stateCls: stateCls,
      endMonthLabel: rows.length ? rows[rows.length - 1].label : '-'
    };
  }

  function renderAngsuranModal() {
    var body = $('#wfAngModalBody');
    var sub = $('#wfAngModalSub');
    if (!body) return;
    var curPlan = angsuranPlan || defaultAngsuranPlan();
    var sum = computeAngsuranSummary(curPlan);
    if (sub) {
      sub.textContent = (sum.plan.title ? sum.plan.title + ' · ' : '') + 'Tenor ' + sum.plan.tenorMonths + ' bln (' + formatMonthShort(sum.plan.startMonth) + ' – ' + sum.endMonthLabel + ')';
    }

    var rowsHtml = sum.rows.map(function (r) {
      var badgeTxt = 'Belum';
      var badgeCls = 'is-upcoming';
      if (r.status === 'slip') { badgeTxt = 'Slip Gaji'; badgeCls = 'is-paid'; }
      else if (r.status === 'manual') { badgeTxt = 'Lunas Manual'; badgeCls = 'is-paid'; }
      else if (r.status === 'berjalan') { badgeTxt = 'Berjalan'; badgeCls = 'is-current'; }
      else if (r.status === 'lewat') { badgeTxt = 'Belum Bayar'; badgeCls = 'is-late'; }

      var toggleBtn = r.payrollPaid > 0
        ? '<span class="wf-ang-tenor-lock" title="Terbaca otomatis dari slip gaji bulan ini">✓ Slip</span>'
        : '<button type="button" class="wf-ang-tenor-toggle ' + (r.isManualPaid ? 'is-on' : '') + '" data-ang-toggle-ym="' + r.ym + '">' + (r.isManualPaid ? '✓ Lunas' : 'Tandai') + '</button>';

      return '<div class="wf-ang-tenor-row ' + (r.isPaid ? 'is-paid' : (r.status === 'berjalan' ? 'is-current' : '')) + '">' +
        '<div class="wf-ang-tenor-left">' +
          '<span class="wf-ang-tenor-idx">#' + r.index + '</span>' +
          '<div class="wf-ang-tenor-meta">' +
            '<strong>' + escHtml(r.label) + '</strong>' +
            '<span>Target ' + rupiah(r.target) + (r.payrollPaid > 0 ? ' · Tercatat ' + rupiah(r.payrollPaid) : '') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="wf-ang-tenor-right">' +
          '<span class="wf-ang-badge ' + badgeCls + '">' + badgeTxt + '</span>' +
          toggleBtn +
        '</div>' +
      '</div>';
    }).join('');

    body.innerHTML =
      '<div class="wf-ang-summary-top">' +
        '<div class="wf-ang-status-row">' +
          '<span class="wf-ang-state ' + sum.stateCls + '">' + escHtml(sum.stateLabel) + '</span>' +
          '<span class="wf-ang-pct">' + sum.progressPct + '% terbayar</span>' +
        '</div>' +
        '<div class="wf-ang-progress"><div class="wf-ang-progress-fill" style="width:' + sum.progressPct + '%"></div></div>' +
        '<div class="wf-ang-kpi-grid">' +
          '<div class="wf-ang-kpi"><span>Total Kewajiban</span><b>' + rupiah(sum.totalBase) + '</b></div>' +
          '<div class="wf-ang-kpi is-ok"><span>Sudah Dibayar</span><b>' + rupiah(sum.totalPaid) + '</b></div>' +
          '<div class="wf-ang-kpi is-rem"><span>Sisa Angsuran</span><b>' + rupiah(sum.remainingAmount) + '</b></div>' +
          '<div class="wf-ang-kpi"><span>Sisa Tenor</span><b>' + sum.remainingMonths + ' / ' + sum.plan.tenorMonths + ' bln</b></div>' +
        '</div>' +
      '</div>' +

      '<div class="wf-ang-section">' +
        '<div class="wf-ang-sec-title">Rekapitulasi</div>' +
        '<div class="wf-ang-recap-grid">' +
          '<div><span>Bulan Terbayar</span><b>' + sum.paidCount + ' dari ' + sum.plan.tenorMonths + ' bulan</b></div>' +
          '<div><span>Cicilan / Bulan</span><b>' + rupiah(sum.plan.monthlyAmount) + '</b></div>' +
          '<div><span>Tercatat di Slip</span><b>' + rupiah(sum.payrollRecordedTotal) + ' (' + sum.payrollMonthsCount + ' bln)</b></div>' +
          '<div><span>Estimasi Selesai</span><b>' + escHtml(sum.endMonthLabel) + '</b></div>' +
        '</div>' +
      '</div>' +

      '<div class="wf-ang-section">' +
        '<div class="wf-ang-sec-title">Rincian Angsuran Utama</div>' +
        '<div class="wf-ang-form-grid">' +
          '<label class="wf-ang-fld wf-ang-span2"><span>Nama / Keterangan</span><input type="text" id="wfAngTitle" maxlength="80" placeholder="Contoh: Cicilan HP / Pinjaman" value="' + escHtml(sum.plan.title) + '"></label>' +
          '<label class="wf-ang-fld"><span>Cicilan / Bulan (Rp)</span><input type="number" id="wfAngMonthly" min="0" step="1000" placeholder="0" value="' + (sum.plan.monthlyAmount || '') + '"></label>' +
          '<label class="wf-ang-fld"><span>Tenor (Bulan)</span><input type="number" id="wfAngTenor" min="1" max="120" step="1" value="' + sum.plan.tenorMonths + '"></label>' +
          '<label class="wf-ang-fld"><span>Mulai Bulan</span><input type="month" id="wfAngStartMonth" value="' + escHtml(sum.plan.startMonth) + '"></label>' +
          '<label class="wf-ang-fld"><span>Total Pokok (Opsional)</span><input type="number" id="wfAngTotalOverride" min="0" step="1000" placeholder="' + sum.calcTotal + '" value="' + (sum.plan.totalAmountOverride != null ? sum.plan.totalAmountOverride : '') + '"></label>' +
          '<label class="wf-ang-fld wf-ang-span2"><span>Catatan (Opsional)</span><input type="text" id="wfAngNotes" maxlength="240" placeholder="Keterangan tambahan..." value="' + escHtml(sum.plan.notes) + '"></label>' +
        '</div>' +
        '<button type="button" id="wfAngSaveBtn" class="btn primary block wf-ang-save-btn">Simpan Rincian</button>' +
        '<p class="wf-ang-hint">Hanya untuk cek dan catat rincian. Tidak mengubah nominal Angsuran di slip gaji.</p>' +
      '</div>' +

      '<div class="wf-ang-section">' +
        '<div class="wf-ang-sec-title">Tenor Bulanan (' + sum.plan.tenorMonths + ' bulan)</div>' +
        '<div class="wf-ang-tenor-list">' + rowsHtml + '</div>' +
      '</div>';
  }

  function onAngModalEsc(e) {
    if (e.key === 'Escape') closeAngsuranModal();
  }

  function openAngsuranModal() {
    var modal = $('#wfModalAngsuran');
    if (!modal) return;
    loadAngsuranPlan();
    _angModalOpen = true;
    renderAngsuranModal();
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', onAngModalEsc);
    if (TG && typeof TG.haptic === 'function') TG.haptic('select');
  }

  function closeAngsuranModal() {
    var modal = $('#wfModalAngsuran');
    if (!modal) return;
    _angModalOpen = false;
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', onAngModalEsc);
  }

  /* ---------------- Kalkulasi Payroll & Absensi ---------------- */
  function calculateSummary() {
    var parts = curMonth.split('-');
    var yr = parseInt(parts[0], 10);
    var mo = parseInt(parts[1], 10);
    var totalDays = getDaysInMonth(yr, mo);

    var stdMin = parseTimeMinutes(STANDARD_START); // 540 (09:00)

    var countHadir = 0;
    var countTerlambat = 0;
    var countLibur = 0;       // libur pribadi (mempengaruhi penalti tier Full)
    var countLiburKantor = 0; // libur resmi kantor (bebas penalti, tanpa gaji harian)
    var totalMenitLambat = 0;

    for (var d = 1; d <= totalDays; d++) {
      var dateKey = curMonth + '-' + String(d).padStart(2, '0');
      var item = payrollData.days[dateKey];
      if (!item || !item.status || item.status === 'none') {
        continue; // Hari belum diabsen, tidak dihitung
      }

      if (item.status === 'libur') {
        countLibur++;
        item.lateMin = 0;
      } else if (item.status === 'libur_kantor') {
        countLiburKantor++;
        item.lateMin = 0;
      } else {
        countHadir++;
        var tMin = parseTimeMinutes(item.time || '09:00');
        if (tMin > stdMin) {
          item.status = 'terlambat';
          item.lateMin = tMin - stdMin;
          countTerlambat++;
          totalMenitLambat += item.lateMin;
        } else {
          item.status = 'masuk';
          item.lateMin = 0;
        }
      }
    }

    var totalJamLambat = totalMenitLambat / 60;

    // 1. Gaji Pokok Harian: Rp 135.000 / hari hadir
    var gajiHarian = countHadir * 135000;

    // 2. Bonus Maps: (After - Before) x Rp 1.000
    syncMapsCountFromBeforeAfter();
    var bonusMaps = Math.max(0, parseInt(payrollData.bonusMapsCount, 10) || 0) * 1000;

    // 3. Bonus Unit / Done Diambil (basis Rp 1.000/unit, >= 350 unit -> x Rp 2.000 / unit)
    var bonusUnitCount = Math.max(0, parseInt(payrollData.bonusUnitCount, 10) || 0);
    var isUnitTierReached = bonusUnitCount >= 350;
    var bonusUnit = bonusUnitCount > 0
      ? (isUnitTierReached ? (bonusUnitCount * 2000) : (bonusUnitCount * 1000))
      : 0;

    // 4. Tunjangan Kedisiplinan (Syarat: tetap wajib minimal 27 hari hadir; libur resmi kantor bebas penalti libur pribadi)
    var curYM = todayStr().slice(0, 7);
    var maxPossibleHadir = (curMonth && curMonth < curYM)
      ? countHadir
      : Math.max(countHadir, totalDays - countLibur - countLiburKantor);
    var tierPossible = {
      full_clean: (countLibur === 0 && countTerlambat === 0 && maxPossibleHadir >= 27),
      min_clean: (maxPossibleHadir >= 27 && countTerlambat === 0),
      full_late: (countLibur === 0 && maxPossibleHadir >= 27),
      min_late: (maxPossibleHadir >= 27)
    };
    var anyTierPossible = !!(tierPossible.full_clean || tierPossible.min_clean || tierPossible.full_late || tierPossible.min_late);

    var autoBestTier = 'min_late';
    if (tierPossible.full_clean) autoBestTier = 'full_clean';
    else if (tierPossible.full_late) autoBestTier = 'full_late';
    else if (tierPossible.min_clean) autoBestTier = 'min_clean';
    else if (tierPossible.min_late) autoBestTier = 'min_late';

    var tierMeta = {
      full_clean: { rate: 15000, label: 'FULL 15RB', desc: 'Full tanpa terlambat (Rp 15.000/hari)' },
      min_clean: { rate: 10000, label: 'MIN 10RB', desc: 'Minimal tanpa terlambat (Rp 10.000/hari)' },
      full_late: { rate: 10000, label: 'FULL 10RB', desc: 'Full dengan keterlambatan (Rp 10.000/hari)' },
      min_late: { rate: 5000, label: 'MIN 5RB', desc: 'Minimal dengan keterlambatan (Rp 5.000/hari)' }
    };

    var selectedTier = payrollData.disciplineTier || 'auto';
    var activeEffectiveTier = (selectedTier !== 'auto' && tierPossible[selectedTier]) ? selectedTier : autoBestTier;

    var tunjanganSyarat = countHadir >= 27;
    var rateDisiplinPerHari = 0;
    var tierDesc = anyTierPossible
      ? ('Peluang: ' + tierMeta[activeEffectiveTier].desc)
      : 'Tidak memenuhi syarat (maks ' + maxPossibleHadir + '/27 hari kerja)';

    if (tunjanganSyarat && anyTierPossible) {
      rateDisiplinPerHari = tierMeta[activeEffectiveTier].rate;
      tierDesc = tierMeta[activeEffectiveTier].desc;
    }

    var tunjanganDisiplin = rateDisiplinPerHari * countHadir;

    // 5. Pengurangan:
    // Denda Keterlambatan: Rp 15.000 / hari terlambat
    var dendaTerlambat = countTerlambat * 15000;

    // Potongan Jam Kehadiran: Rp 14.000 / jam keterlambatan
    var potonganJam = Math.round(totalJamLambat * 14000);

    // 6. Potongan Manual: Bon & Angsuran
    var potonganBon = Math.max(0, parseInt(payrollData.bonusBon, 10) || 0);
    var potonganAngsuran = Math.max(0, parseInt(payrollData.bonusAngsuran, 10) || 0);

    // Total Gaji Bersih
    var totalGajiBersih = (gajiHarian + bonusMaps + bonusUnit + tunjanganDisiplin) - (dendaTerlambat + potonganJam + potonganBon + potonganAngsuran);

    return {
      totalDays: totalDays,
      countHadir: countHadir,
      countTerlambat: countTerlambat,
      countLibur: countLibur,
      countLiburKantor: countLiburKantor,
      maxPossibleHadir: maxPossibleHadir,
      totalMenitLambat: totalMenitLambat,
      totalJamLambat: totalJamLambat,
      gajiHarian: gajiHarian,
      bonusMaps: bonusMaps,
      bonusUnit: bonusUnit,
      bonusUnitCount: bonusUnitCount,
      isUnitTierReached: isUnitTierReached,
      tunjanganSyarat: tunjanganSyarat,
      tierPossible: tierPossible,
      anyTierPossible: anyTierPossible,
      activeEffectiveTier: activeEffectiveTier,
      activeTierLabel: tierMeta[activeEffectiveTier].label,
      rateDisiplinPerHari: rateDisiplinPerHari,
      tunjanganDisiplin: tunjanganDisiplin,
      tierDesc: tierDesc,
      dendaTerlambat: dendaTerlambat,
      potonganJam: potonganJam,
      potonganBon: potonganBon,
      potonganAngsuran: potonganAngsuran,
      totalGajiBersih: totalGajiBersih
    };
  }

  /* ---------------- Render UI ---------------- */
  function renderAll() {
    if (!curMonth) return;
    var sum = calculateSummary();
    renderHeaderInfo();
    renderQuickCardState();
    renderStats(sum);
    renderAttendanceTable(sum);
    renderPayrollSlip(sum);
  }

  function renderQuickCardState() {
    var card = $('#wfQuickActionCard');
    var bar = $('#wfQuickCollapsedBar');
    var foldBtn = $('#wfBtnFoldQuick');
    var alarmBanner = $('#wfQuickAlarmBanner');
    var clockBtn = $('#wfBtnClockToggle');
    var clockDot = $('#wfClockAlarmDot');
    var visible = !!quickCardManualExpand;

    if (card) card.classList.toggle('hidden', !visible);
    if (foldBtn) foldBtn.classList.toggle('hidden', !visible);
    if (alarmBanner) alarmBanner.classList.toggle('hidden', !_alarmActive);
    if (clockBtn) {
      clockBtn.classList.toggle('is-open', visible);
      clockBtn.setAttribute('aria-expanded', visible ? 'true' : 'false');
    }
    if (clockDot) {
      clockDot.classList.toggle('hidden', !_alarmActive);
    }
    // Bar lipatan panjang disembunyikan karena diganti ikon jam di baris atas
    if (bar) {
      bar.classList.add('hidden');
      bar.setAttribute('aria-expanded', 'false');
    }
  }

  function shiftYm(ym, delta) {
    var parts = String(ym || todayStr().slice(0, 7)).split('-');
    var yr = parseInt(parts[0], 10) || new Date().getFullYear();
    var mo = (parseInt(parts[1], 10) || 1) - 1 + delta;
    var d = new Date(yr, mo, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function selectCalendarDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return;
    selectedDate = dateStr;
    var targetYm = dateStr.slice(0, 7);
    _calViewYM = targetYm;
    if (targetYm !== curMonth) {
      loadMonthData(targetYm);
      var mp = $('#wfMonthPicker');
      if (mp) mp.value = targetYm;
      syncFormInputsFromState();
    }
    var weeks = getMonthCalendarWeeks(curMonth);
    var dayNum = parseInt(dateStr.slice(8, 10), 10);
    var matchWk = weeks.filter(function (wk) { return dayNum >= wk.startDay && dayNum <= wk.endDay; })[0];
    selectedWeek = matchWk ? matchWk.week : getDefaultWeekForMonth(curMonth);
    closeCalendarPopover();
    renderAll();
    if (TG && typeof TG.haptic === 'function') TG.haptic('select');
  }

  function renderCalendarPopover() {
    var pop = $('#wfCalPopover');
    if (!pop) return;
    var ym = _calViewYM || curMonth || todayStr().slice(0, 7);
    var parts = ym.split('-');
    var yr = parseInt(parts[0], 10) || new Date().getFullYear();
    var mo = parseInt(parts[1], 10) || 1;
    var monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    var shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    var firstDow = new Date(yr, mo - 1, 1).getDay(); // 0=Min
    var daysInCur = new Date(yr, mo, 0).getDate();
    var daysInPrev = new Date(yr, mo - 1, 0).getDate();
    var tStr = todayStr();
    var selStr = selectedDate || tStr;
    var cells = [];

    for (var i = firstDow - 1; i >= 0; i--) {
      var prevDay = daysInPrev - i;
      var pYm = shiftYm(ym, -1);
      cells.push({ date: pYm + '-' + pad2(prevDay), day: prevDay, out: true });
    }
    for (var d = 1; d <= daysInCur; d++) {
      cells.push({ date: ym + '-' + pad2(d), day: d, out: false });
    }
    var rem = 42 - cells.length;
    var nYm = shiftYm(ym, 1);
    for (var nd = 1; nd <= rem; nd++) {
      cells.push({ date: nYm + '-' + pad2(nd), day: nd, out: true });
    }

    var tParts = tStr.split('-');
    var todayLabel = parseInt(tParts[2], 10) + ' ' + shortMonths[parseInt(tParts[1], 10) - 1] + ' ' + tParts[0];

    var gridHtml = cells.map(function (c) {
      var cls = 'wf-cal-day';
      if (c.out) cls += ' is-out';
      if (c.date === tStr) cls += ' is-today';
      if (c.date === selStr) cls += ' is-selected';
      return '<button type="button" class="' + cls + '" data-wf-cal-day="' + c.date + '">' + c.day + '</button>';
    }).join('');

    pop.innerHTML =
      '<div class="wf-cal-head">' +
        '<button type="button" class="wf-cal-nav" data-wf-cal-prev="1" aria-label="Bulan sebelumnya">‹</button>' +
        '<span class="wf-cal-title">' + monthNames[mo - 1] + ' ' + yr + '</span>' +
        '<button type="button" class="wf-cal-nav" data-wf-cal-next="1" aria-label="Bulan berikutnya">›</button>' +
      '</div>' +
      '<div class="wf-cal-weekdays">' +
        '<span>Min</span><span>Sen</span><span>Sel</span><span>Rab</span><span>Kam</span><span>Jum</span><span>Sab</span>' +
      '</div>' +
      '<div class="wf-cal-grid">' + gridHtml + '</div>' +
      '<div class="wf-cal-foot">' +
        '<button type="button" class="wf-cal-today-btn" data-wf-cal-today="' + tStr + '">' +
          '<span class="wf-cal-today-swatch" aria-hidden="true"></span>' +
          '<span>Hari ini: ' + todayLabel + '</span>' +
        '</button>' +
      '</div>';
  }

  function openCalendarPopover() {
    var pop = $('#wfCalPopover');
    var btn = $('#wfBtnCalendar');
    if (!pop) return;
    _calViewYM = curMonth || todayStr().slice(0, 7);
    _calOpen = true;
    renderCalendarPopover();
    pop.classList.remove('hidden');
    if (btn) {
      btn.classList.add('is-open');
      btn.setAttribute('aria-expanded', 'true');
    }
  }

  function closeCalendarPopover() {
    var pop = $('#wfCalPopover');
    var btn = $('#wfBtnCalendar');
    _calOpen = false;
    if (pop) pop.classList.add('hidden');
    if (btn) {
      btn.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
    }
  }

  function renderHeaderInfo() {
    var elDateTxt = $('#wfActiveDateTxt');
    if (elDateTxt) {
      if (selectedDate) {
        var p = selectedDate.split('-');
        var d = parseInt(p[2], 10);
        var moNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
        var mStr = moNames[parseInt(p[1], 10) - 1] || '';
        elDateTxt.textContent = d + ' ' + mStr;
      } else {
        elDateTxt.textContent = 'Hari ini';
      }
    }
  }

  function renderStats(s) {
    var jam = Math.floor(s.totalJamLambat);
    var mnt = s.totalMenitLambat % 60;
    var durText = (jam > 0 ? jam + 'j ' : '') + mnt + 'm';

    var elHadir = $('#wfStatHadir');
    var elLambat = $('#wfStatTerlambat');
    var elJam = $('#wfStatJamLambat');
    var elLibur = $('#wfStatLibur');

    if (elHadir) elHadir.textContent = s.countHadir + ' Hari';
    if (elLambat) elLambat.textContent = s.countTerlambat + ' Hari';
    if (elJam) elJam.textContent = durText;
    if (elLibur) {
      elLibur.textContent = s.countLibur + ' Hari' + (s.countLiburKantor > 0 ? (' (+' + s.countLiburKantor + ' ktr)') : '');
    }
  }

  function getMonthCalendarWeeks(ym) {
    var parts = String(ym || '').split('-');
    var yr = parseInt(parts[0], 10);
    var mo = parseInt(parts[1], 10);
    if (!yr || !mo) return [];
    var totalDays = getDaysInMonth(yr, mo);
    var dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
    var weeks = [];
    var cur = null;

    for (var d = 1; d <= totalDays; d++) {
      var dow = new Date(yr, mo - 1, d).getDay(); // 0=Min, 1=Sen, ...
      if (!cur || dow === 1) {
        if (cur) weeks.push(cur);
        cur = { week: weeks.length + 1, startDay: d, endDay: d, startDow: dow, endDow: dow };
      } else {
        cur.endDay = d;
        cur.endDow = dow;
      }
    }
    if (cur) weeks.push(cur);

    weeks.forEach(function (wObj) {
      wObj.label = 'Week ' + wObj.week;
      wObj.shortRange = (wObj.startDay === wObj.endDay)
        ? String(wObj.startDay)
        : (wObj.startDay + '–' + wObj.endDay);
      wObj.rangeText = (wObj.startDay === wObj.endDay)
        ? (dayNames[wObj.startDow] + ' ' + wObj.startDay)
        : (dayNames[wObj.startDow] + ' ' + wObj.startDay + ' – ' + dayNames[wObj.endDow] + ' ' + wObj.endDay);
    });
    return weeks;
  }

  function getDefaultWeekForMonth(ym) {
    var weeks = getMonthCalendarWeeks(ym);
    if (!weeks.length) return 1;
    var tStr = todayStr();
    if (tStr.slice(0, 7) === ym) {
      var dayNum = parseInt(tStr.slice(8, 10), 10);
      var match = weeks.filter(function (wk) { return dayNum >= wk.startDay && dayNum <= wk.endDay; })[0];
      if (match) return match.week;
    }
    return 1;
  }

  function renderWeekFilterBar(s) {
    var btnsWrap = $('#wfWeekBtns');
    var rangeEl = $('#wfWeekRange');
    if (!btnsWrap) return [];

    var weeks = getMonthCalendarWeeks(curMonth);
    if (!weeks.some(function (wk) { return wk.week === selectedWeek; })) {
      selectedWeek = getDefaultWeekForMonth(curMonth);
    }

    btnsWrap.setAttribute('data-wf-cols', String(weeks.length || 5));

    var html = '';
    weeks.forEach(function (wk) {
      var isAct = selectedWeek === wk.week;
      html += '<button type="button" class="wf-week-btn ' + (isAct ? 'active' : '') + '" data-wf-week="' + wk.week + '" role="tab" aria-selected="' + (isAct ? 'true' : 'false') + '" title="' + wk.label + ' (' + wk.rangeText + ')">' +
        '<span class="wf-week-lbl">' + wk.label + '</span>' +
        '<span class="wf-week-dates">' + wk.shortRange + '</span>' +
      '</button>';
    });
    btnsWrap.innerHTML = html;

    if (rangeEl) {
      var activeWk = weeks.filter(function (wk) { return wk.week === selectedWeek; })[0];
      rangeEl.textContent = activeWk
        ? (activeWk.label + ' · ' + activeWk.rangeText + ' (Sen–Min)')
        : ('Week ' + selectedWeek);
    }
    return weeks;
  }

  function renderAttendanceTable(s) {
    var tbody = $('#wfAttTableBody');
    if (!tbody) return;

    var weeks = renderWeekFilterBar(s) || [];
    var activeWk = weeks.filter(function (wk) { return wk.week === selectedWeek; })[0] || null;

    var parts = curMonth.split('-');
    var yr = parseInt(parts[0], 10);
    var mo = parseInt(parts[1], 10);
    var dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

    var todayKey = todayStr();

    var html = '';
    var rowCount = 0;
    for (var d = 1; d <= s.totalDays; d++) {
      if (activeWk && (d < activeWk.startDay || d > activeWk.endDay)) continue;
      var dateKey = curMonth + '-' + String(d).padStart(2, '0');
      // Hari yang belum terjadi tidak ditampilkan
      if (dateKey > todayKey) continue;
      rowCount++;

      var dt = new Date(yr, mo - 1, d);
      var dayName = dayNames[dt.getDay()];
      var isSunday = dt.getDay() === 0;
      var isFriday = dt.getDay() === 5;

      var item = payrollData.days[dateKey];
      var st = item ? item.status : 'none';
      var tm = (item && item.time) ? item.time : '09:00';
      var lateM = (item && item.lateMin) ? item.lateMin : 0;
      var isSelected = (selectedDate === dateKey);

      var rowCls = 'wf-att-row ' + (st !== 'none' ? 'wf-row-' + st : '') + (isSelected ? ' wf-row-selected' : '');

      var isWifiSrc = !!(item && item.source === 'wifi');
      var wifiDot = isWifiSrc
        ? '<span class="wf-wifi-row-tag" title="Absen otomatis via Wi-Fi ' + escHtml(item.ssid || 'Kantor') + '">Wi-Fi</span>'
        : '';

      var timeCell = '';
      var lateCell = '<span class="wf-time-dash muted">-</span>';
      if (st === 'libur' || st === 'libur_kantor') {
        timeCell = '<span class="wf-time-dash">-</span>';
      } else if (st === 'terlambat') {
        var h = Math.floor(lateM / 60);
        var m = lateM % 60;
        timeCell = '<div class="wf-time-edit-wrap"><input type="time" class="wf-time-input" value="' + tm + '" data-time-dt="' + dateKey + '">' + wifiDot + '</div>';
        lateCell = '<span class="wf-late-info">+' + (h > 0 ? h + 'j ' : '') + m + 'm</span>';
      } else if (st === 'masuk') {
        timeCell = '<span class="wf-time-txt">09:00</span>' + wifiDot;
      } else {
        timeCell = '<span class="wf-time-dash muted">-</span>';
      }

      var chip = '';
      if (st === 'masuk') {
        chip = '<button type="button" class="wf-status-chip wf-chip-masuk" data-status-dt="' + dateKey + '" title="Ketuk untuk ubah status">✓ Masuk</button>';
      } else if (st === 'terlambat') {
        chip = '<button type="button" class="wf-status-chip wf-chip-late" data-status-dt="' + dateKey + '" title="Ketuk untuk ubah status">⏱ Telat</button>';
      } else if (st === 'libur') {
        chip = '<button type="button" class="wf-status-chip wf-chip-off" data-status-dt="' + dateKey + '" title="Ketuk untuk ubah status">✕ Libur</button>';
      } else if (st === 'libur_kantor') {
        chip = '<button type="button" class="wf-status-chip wf-chip-office-off" data-status-dt="' + dateKey + '" title="Libur Resmi Kantor (bebas penalti) — ketuk untuk ubah">🏢 Kantor</button>';
      } else {
        chip = '<button type="button" class="wf-status-chip wf-chip-none" data-status-dt="' + dateKey + '" title="Ketuk untuk pilih status">—</button>';
      }

      html += '<tr class="' + rowCls + '" data-row-date="' + dateKey + '" title="Ketuk untuk memilih tanggal ini">' +
        '<td class="wf-col-date"><span class="wf-date-num">' + d + '</span> <span class="wf-date-day ' + (isSunday ? 'wf-sunday ' : '') + (isFriday ? 'wf-friday' : '') + '">' + dayName + '</span></td>' +
        '<td class="wf-col-status">' + chip + '</td>' +
        '<td class="wf-col-time">' + timeCell + '</td>' +
        '<td class="wf-col-late">' + lateCell + '</td>' +
      '</tr>';
    }

    if (rowCount === 0) {
      var emptyMsg = activeWk
        ? ('Belum ada tanggal yang terjadi pada Minggu ' + activeWk.week + ' (' + activeWk.rangeText + ').')
        : 'Belum ada tanggal yang terjadi pada bulan ini.';
      html = '<tr><td colspan="4" class="wf-week-empty">' + emptyMsg + '</td></tr>';
    }

    tbody.innerHTML = html;
  }

  function renderPayrollSlip(s) {
    var elPeriodBadge = $('#wfSlipPeriodBadge');
    if (elPeriodBadge && curMonth) {
      var pParts = curMonth.split('-');
      var moNamesShort = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
      var pMo = moNamesShort[parseInt(pParts[1], 10) - 1] || '';
      elPeriodBadge.textContent = pMo ? (pMo + ' ' + pParts[0]) : curMonth;
    }

    var elGajiHarian = $('#wfSlipGajiHarian');
    var elHarianSub = $('#wfSlipHarianSub');
    var elTotalIncome = $('#wfSlipTotalIncome');
    var elTotalDeduct = $('#wfSlipTotalDeduct');
    var elIncomeHadirTag = $('#wfSlipIncomeHadirTag');
    var elBonusMaps = $('#wfSlipBonusMaps');
    var elBonusUnit = $('#wfSlipBonusUnit');
    var elBonusUnitSub = $('#wfSlipBonusUnitSub');
    var elDisiplinVal = $('#wfSlipDisiplinVal');
    var elDisiplinSub = $('#wfSlipDisiplinSub');
    var elDendaTerlambat = $('#wfSlipDendaTerlambat');
    var elDendaSub = $('#wfSlipDendaSub');
    var elPotonganJam = $('#wfSlipPotonganJam');
    var elPotonganJamSub = $('#wfSlipPotonganJamSub');
    var elBon = $('#wfSlipBon');
    var elAngsuran = $('#wfSlipAngsuran');
    var elTotalGaji = $('#wfSlipTotalGaji');

    var sumIncome = (s.gajiHarian || 0) + (s.bonusMaps || 0) + (s.bonusUnit || 0) + (s.tunjanganDisiplin || 0);
    var sumDeduct = (s.dendaTerlambat || 0) + (s.potonganJam || 0) + (s.potonganBon || 0) + (s.potonganAngsuran || 0);
    if (elTotalIncome) elTotalIncome.textContent = rupiah(sumIncome);
    if (elTotalDeduct) elTotalDeduct.textContent = '- ' + rupiah(sumDeduct);
    if (elIncomeHadirTag) elIncomeHadirTag.textContent = (s.countHadir || 0) + ' hari kerja';

    if (elGajiHarian) elGajiHarian.textContent = rupiah(s.gajiHarian);
    if (elHarianSub) elHarianSub.textContent = s.countHadir + ' hari x Rp 135.000';

    var elMapsBefore = $('#wfInMapsBefore');
    if (elMapsBefore) {
      elMapsBefore.readOnly = true;
      elMapsBefore.disabled = true;
      elMapsBefore.tabIndex = -1;
      elMapsBefore.classList.add('wf-maps-inp-frozen');
      elMapsBefore.value = payrollData.mapsBefore != null ? payrollData.mapsBefore : 1160;
    }
    var elMapsAfter = $('#wfInMapsAfter');
    if (elMapsAfter && document.activeElement !== elMapsAfter) {
      elMapsAfter.value = (payrollData.mapsAfter !== '' && payrollData.mapsAfter != null) ? payrollData.mapsAfter : '';
    }
    if (elBonusMaps) {
      if ('value' in elBonusMaps) elBonusMaps.value = rupiah(s.bonusMaps);
      else elBonusMaps.textContent = rupiah(s.bonusMaps);
    }
    if (elBonusUnit) elBonusUnit.textContent = rupiah(s.bonusUnit);
    if (elBonusUnitSub) {
      if (s.isUnitTierReached) {
        elBonusUnitSub.innerHTML = '<span class="text-success font-bold">✓ ' + s.bonusUnitCount + ' unit (&ge; 350) x Rp 2.000/unit</span>';
      } else if (s.bonusUnitCount > 0) {
        elBonusUnitSub.textContent = s.bonusUnitCount + ' unit x Rp 1.000/unit';
      } else {
        elBonusUnitSub.textContent = '\u2265 350 unit \u2192 Rp 2.000/unit · < 350 \u2192 Rp 1.000/unit';
      }
    }

    var elDisiplinBox = $('#wfInDisiplinStatus');
    var btnAccDisiplin = $('#wfBtnDisiplinAccordion');
    var accDisiplinOpts = $('#wfDisiplinOptions');
    var elFailNote = $('#wfDisiplinFailNote');

    if (elDisiplinVal) elDisiplinVal.textContent = rupiah(s.tunjanganDisiplin);
    if (elDisiplinSub) {
      var ktrNote = s.countLiburKantor > 0
        ? (' · ' + s.countLiburKantor + ' libur kantor (bebas penalti)')
        : '';
      if (s.tunjanganSyarat && s.anyTierPossible) {
        elDisiplinSub.innerHTML = '<span class="text-success">✓ ' + s.countHadir + ' hr</span> · ' + s.tierDesc + ktrNote;
      } else if (s.anyTierPossible) {
        elDisiplinSub.innerHTML = '<span class="text-warn">⏳ ' + s.countHadir + '/27 hr</span> · Maks ' + s.maxPossibleHadir + ' hr' + ktrNote;
      } else {
        elDisiplinSub.innerHTML = '<span class="text-danger">✕ Pasti gagal (maks ' + s.maxPossibleHadir + '/27 hr)</span>' + ktrNote;
      }
    }

    if (elDisiplinBox) {
      elDisiplinBox.classList.remove('is-fail', 'is-ok', 'is-pending');
      if (!s.anyTierPossible) {
        elDisiplinBox.textContent = 'GAGAL';
        elDisiplinBox.classList.add('is-fail');
      } else if (s.tunjanganSyarat) {
        elDisiplinBox.textContent = s.activeTierLabel || 'FULL 15RB';
        elDisiplinBox.classList.add('is-ok');
      } else {
        elDisiplinBox.textContent = s.countHadir + '/27 HR';
        elDisiplinBox.classList.add('is-pending');
      }
    }

    if (prevAnyTierPossible !== null && prevAnyTierPossible !== s.anyTierPossible && !s.anyTierPossible) {
      disiplinUserToggled = null;
    }
    prevAnyTierPossible = s.anyTierPossible;

    var isDisiplinOpen = (disiplinUserToggled !== null)
      ? (disiplinUserToggled === 'open')
      : !!s.anyTierPossible;

    if (btnAccDisiplin) {
      btnAccDisiplin.classList.remove('hidden');
      btnAccDisiplin.setAttribute('aria-expanded', String(isDisiplinOpen));
      var accLbl = btnAccDisiplin.querySelector('span');
      if (accLbl) accLbl.textContent = isDisiplinOpen ? '▾ Tutup' : '▸ Opsi';
    }
    if (accDisiplinOpts) {
      accDisiplinOpts.classList.toggle('is-open', isDisiplinOpen);
      accDisiplinOpts.style.display = isDisiplinOpen ? 'block' : 'none';
    }
    if (elFailNote) {
      if (!s.anyTierPossible) {
        elFailNote.textContent = 'Semua tier gagal: maksimal kehadiran bulan ini ' + s.maxPossibleHadir + '/27 hari kerja.';
        elFailNote.classList.remove('hidden');
      } else {
        elFailNote.textContent = '';
        elFailNote.classList.add('hidden');
      }
    }

    // Filter tier yang pasti gagal & tandai tier aktif / proyeksi
    var tierBtns = document.querySelectorAll('.wf-tier-btn[data-tier]');
    var currentTier = payrollData.disciplineTier || 'auto';
    if (currentTier !== 'auto' && s.tierPossible && !s.tierPossible[currentTier]) {
      currentTier = 'auto';
    }
    tierBtns.forEach(function (btn) {
      var tKey = btn.dataset.tier;
      var canPossible = !!(s.tierPossible && s.tierPossible[tKey]);
      btn.classList.toggle('hidden', !canPossible);
      var isActiveTier = canPossible && (currentTier === tKey || (currentTier === 'auto' && s.activeEffectiveTier === tKey));
      btn.classList.toggle('active', isActiveTier);
    });

    if (elDendaTerlambat) elDendaTerlambat.textContent = '- ' + rupiah(s.dendaTerlambat);
    if (elDendaSub) elDendaSub.textContent = s.countTerlambat + ' hari terlambat x Rp 15.000';

    var jam = Math.floor(s.totalJamLambat);
    var mnt = s.totalMenitLambat % 60;
    var durText = (jam > 0 ? jam + ' jam ' : '') + mnt + ' menit';

    if (elPotonganJam) elPotonganJam.textContent = '- ' + rupiah(s.potonganJam);
    if (elPotonganJamSub) elPotonganJamSub.textContent = durText + ' (Rp 14.000/jam)';

    if (elBon) elBon.textContent = '- ' + rupiah(s.potonganBon);
    if (elAngsuran) elAngsuran.textContent = '- ' + rupiah(s.potonganAngsuran);

    if (elTotalGaji) elTotalGaji.textContent = rupiah(s.totalGajiBersih);
    syncThpUi(s);
  }

  function getEffectiveThp(s) {
    if (payrollData.thpLocked && payrollData.thpLockedAmount != null) {
      return Math.round(Number(payrollData.thpLockedAmount) || 0);
    }
    if (payrollData.thpManual !== null && payrollData.thpManual !== undefined && payrollData.thpManual !== '') {
      return Math.round(Number(payrollData.thpManual) || 0);
    }
    return Math.round((s && s.totalGajiBersih) || 0);
  }

  function syncThpUi(s) {
    var wrap = $('#wfSlipTotalWrap');
    var inThp = $('#wfInThp');
    var btnLock = $('#wfBtnLockThp');
    var noteEl = $('#wfThpStatusNote');
    var isLocked = !!payrollData.thpLocked;
    var hasManual = (payrollData.thpManual !== null && payrollData.thpManual !== undefined && payrollData.thpManual !== '');
    var val = getEffectiveThp(s);
    var isNeg = !isLocked && val < 0;

    if (wrap) {
      wrap.classList.toggle('locked', isLocked);
      wrap.classList.toggle('is-negative', isNeg);
    }
    if (btnLock) {
      btnLock.classList.toggle('is-locked', isLocked);
      btnLock.setAttribute('aria-pressed', isLocked ? 'true' : 'false');
      btnLock.title = isLocked
        ? 'THP sudah dikunci (ketuk untuk membuka kunci)'
        : 'Kunci THP & masukkan ke Cashflow Alima (Gaji Intika) + Kas Wajib 10%';
    }
    if (inThp) {
      inThp.disabled = isLocked;
      inThp.readOnly = isLocked;
      if (document.activeElement !== inThp) {
        inThp.value = val.toLocaleString('id-ID');
      }
    }
    if (noteEl) {
      if (isLocked) {
        noteEl.textContent = '🔒 Terkunci · masuk Gaji Intika & Dana Kas 10%';
      } else if (hasManual) {
        noteEl.textContent = 'Manual (kosongkan untuk otomatis) · sistem ' + rupiah(s.totalGajiBersih);
      } else {
        noteEl.textContent = 'Otomatis · bisa diedit sebelum dikunci';
      }
    }
  }

  /* ---------------- Sinkronisasi Unit Mas Cim ---------------- */
  function syncMasCimDoneUnits() {
    var raw = localStorage.getItem('nava.mascim.local.v1');
    if (!raw) {
      TG.alert('Belum ada data servis Mas Cim ditemukan di perangkat ini.');
      return;
    }
    try {
      var data = JSON.parse(raw);
      var orders = Array.isArray(data.orders) ? data.orders : [];
      var ymPrefix = curMonth;

      var doneCount = 0;
      var doneProfit = 0;

      orders.forEach(function (o) {
        if (!o || o.deletedAt) return;
        var st = (o.serviceStatus || o.service_status || o.status || '').toLowerCase();
        var isDone = (st === 'done' || st === 'done diambil' || st === 'selesai' || st === 'lunas');
        var tgl = o.completedAt || o.completed_at || o.updatedAt || o.receivedAt || o.received_at || o.createdAt || o.created_at || o.tgl || '';
        var dStr = String(tgl).slice(0, 7);
        if (isDone && dStr === ymPrefix) {
          doneCount++;
          var fee = Number(o.totalCost) || Number(o.total_cost) || Number(o.biaya) || Number(o.total) || 0;
          doneProfit += fee;
        }
      });

      if (doneCount > 0) {
        var estimasi = (doneCount >= 350) ? (doneCount * 2000) : (doneCount * 1000);
        var rateMsg = (doneCount >= 350) ? (doneCount + ' unit x Rp 2.000 (Target >= 350)') : (doneCount + ' unit x Rp 1.000');
        TG.confirm('Ditemukan ' + doneCount + ' servis selesai/done di Mas Cim pada ' + curMonth + '.\n\nIsi bonus unit sebesar ' + rupiah(estimasi) + ' (' + rateMsg + ')?', function (ok) {
          if (!ok) return;
          payrollData.bonusUnitCount = doneCount;
          payrollData.bonusUnitRp = estimasi;
          var inCount = $('#wfInBonusUnitCount');
          if (inCount) inCount.value = doneCount;
          saveMonthData();
          renderAll();
          TG.haptic('success');
          w.App.toast(doneCount + ' unit servis berhasil disinkronkan');
        });
      } else {
        TG.alert('Tidak ada servis berstatus Selesai/Done di Mas Cim pada periode ' + curMonth + '.');
      }
    } catch (e) {
      console.warn('Gagal sync Mas Cim:', e);
      TG.alert('Gagal membaca data Mas Cim: ' + e.message);
    }
  }

  /* ---------------- Kirim Link Absensi ---------------- */
  function sendAttendanceLink() {
    var s = calculateSummary();
    var parts = curMonth.split('-');
    var yr = parts[0];
    var moNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    var moName = moNames[parseInt(parts[1], 10) - 1] || curMonth;

    var jam = Math.floor(s.totalJamLambat);
    var mnt = s.totalMenitLambat % 60;
    var durText = (jam > 0 ? jam + ' jam ' : '') + mnt + ' menit';

    var text = '📋 *REKAP & LINK ABSENSI BULANAN*\n' +
      '*Periode:* ' + moName + ' ' + yr + '\n' +
      '-----------------------------------------\n' +
      '📊 *REKAP KEHADIRAN:*\n' +
      '• Masuk Kerja : ' + s.countHadir + ' Hari\n' +
      '• Terlambat   : ' + s.countTerlambat + ' Hari (' + durText + ')\n' +
      '• Hari Libur  : ' + s.countLibur + ' Hari\n' +
      '-----------------------------------------\n' +
      '💰 *RINCIAN PENGHASILAN:*\n' +
      '(+) Gaji Harian (' + s.countHadir + ' x 135rb) : ' + rupiah(s.gajiHarian) + '\n' +
      '(+) Bonus Maps (' + (payrollData.bonusMapsCount || 0) + ' maps) : ' + rupiah(s.bonusMaps) + '\n' +
      '(+) Bonus Unit Selesai (' + (s.bonusUnitCount || 0) + ' unit' + (s.isUnitTierReached ? ' x 2rb' : '') + ') : ' + rupiah(s.bonusUnit) + '\n' +
      '(+) Tunjangan Disiplin : ' + rupiah(s.tunjanganDisiplin) + ' (' + (s.tunjanganSyarat && s.anyTierPossible ? s.tierDesc : (s.anyTierPossible ? 'Belum 27 hr' : 'Tidak memenuhi syarat >=27 hr')) + ')\n' +
      '-----------------------------------------\n' +
      '⚠️ *PENGURANGAN / POTONGAN:*\n' +
      '(-) Denda Terlambat (' + s.countTerlambat + ' hr x 15rb) : ' + rupiah(s.dendaTerlambat) + '\n' +
      '(-) Potongan Jam (' + durText + ' x 14rb/jam) : ' + rupiah(s.potonganJam) + '\n' +
      '(-) Bon : ' + rupiah(s.potonganBon) + '\n' +
      '(-) Angsuran : ' + rupiah(s.potonganAngsuran) + '\n' +
      '-----------------------------------------\n' +
      '💵 *THP:*\n' +
      '*' + rupiah(getEffectiveThp(s)) + '*\n' +
      '-----------------------------------------\n' +
      '🔗 *Buka Link Absensi:*\n' +
      APP_URL;

    // Jika di Telegram, bagikan langsung via Telegram Share URL
    if (TG && TG.isTelegram && typeof TG.openLink === 'function') {
      try {
        var tgShareUrl = 'https://t.me/share/url?url=' + encodeURIComponent(APP_URL) + '&text=' + encodeURIComponent(text);
        TG.openLink(tgShareUrl);
        TG.haptic('success');
        w.App.toast('Membuka share link Telegram…');
        return;
      } catch (eTg) {}
    }

    // Jika Web Share API tersedia
    if (navigator.share) {
      navigator.share({
        title: 'Rekap Absensi & Gaji ' + moName + ' ' + yr,
        text: text,
        url: APP_URL
      }).then(function () {
        TG.haptic('success');
        w.App.toast('Link absensi berhasil dibagikan');
      }).catch(function () {
        copyTextFallback(text);
      });
      return;
    }

    copyTextFallback(text);
  }

  function copyTextFallback(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        TG.haptic('success');
        w.App.toast('Link & rekap absensi disalin ke clipboard! Siap dikirim ke WhatsApp.');
      }).catch(function () {
        execCopy(text);
      });
    } else {
      execCopy(text);
    }
  }

  function execCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      document.execCommand('copy');
      TG.haptic('success');
      w.App.toast('Link absensi disalin!');
    } catch (e) {
      TG.alert('Silakan salin teks link absensi berikut:\n\n' + text);
    }
    document.body.removeChild(ta);
  }

  /* ---------------- Tindakan Tombol Input Absen (Masuk, Telat, Libur) ---------------- */
  function markAttendanceCompletedCleanup(dt, status) {
    var tToday = nowWIB().dateStr;
    if (status && status !== 'none') {
      quickCardManualExpand = false;
    }
    if (dt === tToday && status && status !== 'none') {
      _pendingPopupDate = '';
      stopAttendanceAlarmSound();
      try { localStorage.removeItem(REMIND_LAST_AT_KEY); } catch (eClr) {}
      closeAttendanceNotif();
      if (_remindModal && _remindModal.parentNode) closeAttendanceModal();
      if (w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
        try {
          w.PushMgr.syncNow({
            immediate: true,
            attendance: { date: tToday, attended: true, lastRemindAt: 0 }
          });
        } catch (ePs) {}
      }
    }
    renderQuickCardState();
  }

  function applyAttendance(status, targetDate, customTime, meta) {
    var dt = targetDate || selectedDate || todayStr();
    var targetYM = dt.slice(0, 7);

    var lateMin = 0;
    var finalTime = '09:00';
    if (status === 'masuk') {
      finalTime = '09:00';
      lateMin = 0;
    } else if (status === 'terlambat') {
      var curDay = (targetYM === curMonth && payrollData && payrollData.days) ? payrollData.days[dt] : null;
      var tm = customTime || (curDay && curDay.time) || '09:15';
      if (parseTimeMinutes(tm) <= 540) {
        tm = '09:15';
      }
      finalTime = tm;
      lateMin = Math.max(1, parseTimeMinutes(tm) - 540);
    } else if (status === 'libur' || status === 'libur_kantor') {
      finalTime = '';
      lateMin = 0;
    }

    var dayUpdatedAt = new Date().toISOString();
    var isWifiMeta = !!(meta && meta.source === 'wifi');
    if (targetYM === curMonth) {
      if (!payrollData.days[dt]) {
        payrollData.days[dt] = { status: 'none', time: '09:00', lateMin: 0 };
      }
      payrollData.days[dt].status = status;
      payrollData.days[dt].time = finalTime;
      payrollData.days[dt].lateMin = lateMin;
      payrollData.days[dt].updatedAt = dayUpdatedAt;
      if (isWifiMeta) {
        payrollData.days[dt].source = 'wifi';
        payrollData.days[dt].ssid = String(meta.ssid || '');
      } else if (payrollData.days[dt].source) {
        delete payrollData.days[dt].source;
        delete payrollData.days[dt].ssid;
      }
      selectedDate = dt;
      saveMonthData();
      renderAll();
    } else {
      // Pastikan absensi hari ini tersimpan pada bulan milik tanggal tsb (walau picker sedang di bulan lain)
      try {
        var rawOther = localStorage.getItem(STORAGE_PREFIX + targetYM);
        var otherData = rawOther ? JSON.parse(rawOther) : { days: {} };
        if (!otherData || typeof otherData !== 'object') otherData = { days: {} };
        if (!otherData.days || typeof otherData.days !== 'object') otherData.days = {};
        var newEntry = { status: status, time: finalTime, lateMin: lateMin, updatedAt: dayUpdatedAt };
        if (isWifiMeta) {
          newEntry.source = 'wifi';
          newEntry.ssid = String(meta.ssid || '');
        }
        otherData.days[dt] = newEntry;
        otherData.updatedAt = dayUpdatedAt;
        localStorage.setItem(STORAGE_PREFIX + targetYM, JSON.stringify(otherData));
        try {
          if (w.Sync && typeof w.Sync.scheduleWorkflowPush === 'function') w.Sync.scheduleWorkflowPush();
          else if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
        } catch (ePushOther) {}
      } catch (eOther) {
        console.warn('Gagal menyimpan absensi lintas bulan:', eOther);
      }
    }

    markAttendanceCompletedCleanup(dt, status);
    TG.haptic('select');
  }

  /* ---------------- Auto-Absen Wi-Fi Kantor (Supabase + Telegram Direct + Server) ---------------- */
  var WIFI_SSIDS = ['INTIKA PHONEPART', 'INTIKA PHONEPART_5G'];
  var _wifiModalOpen = false;
  var _wifiAuto = null;
  var _wifiConfig = null;
  var _wifiServerOnline = false;
  var _wifiEdgeStatus = 'unknown'; // 'unknown' | 'checking' | 'online' | 'missing' | 'error'
  var _wifiEdgeMessage = '';
  var _wifiEdgeTgEnabled = false;
  var _wifiSelectedSsid = WIFI_SSIDS[1]; // Default 5G
  var _wifiLinkMode = 'edge'; // 'edge' (Supabase webhook permanen) | 'direct' (Telegram auto-open)
  var _wifiGuideTab = 'macrodroid';
  var _wifiRegenConfirmTimer = null;
  var _wifiRegenArmed = false;
  var _wifiTestConfirmTimer = null;
  var _wifiTestArmed = false;
  var _jarvisToken = '';
  var _jarvisStatus = 'belum-dimuat'; // belum-dimuat|memuat|siap|gagal
  var _jarvisSelectedSsid = JARVIS_SSIDS[1];

  function genWifiToken() {
    var bytes = new Uint8Array(24);
    if (w.crypto && typeof w.crypto.getRandomValues === 'function') {
      w.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    var out = '';
    for (var j = 0; j < bytes.length; j++) {
      out += ('0' + bytes[j].toString(16)).slice(-2);
    }
    return out;
  }

  function matchOfficeSsidClient(raw) {
    if (typeof raw !== 'string') return '';
    var cleaned = raw.trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
    for (var i = 0; i < WIFI_SSIDS.length; i++) {
      if (WIFI_SSIDS[i].toLowerCase() === cleaned) return WIFI_SSIDS[i];
    }
    return '';
  }

  function tokensEqualClient(a, b) {
    var sa = String(a || '');
    var sb = String(b || '');
    if (!sa || !sb || sa.length !== sb.length) return false;
    var diff = 0;
    for (var i = 0; i < sa.length; i++) {
      diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    }
    return diff === 0;
  }

  function scheduleWorkflowCloudSync() {
    try {
      if (w.Sync && typeof w.Sync.scheduleWorkflowPush === 'function') w.Sync.scheduleWorkflowPush();
      else if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
    } catch (eWfSync) {}
  }

  function loadWifiAuto() {
    var parsed = null;
    try {
      var raw = localStorage.getItem(WIFI_AUTO_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (e) {}
    if (!parsed || typeof parsed !== 'object') parsed = {};
    var dirty = false;
    if (typeof parsed.token !== 'string' || parsed.token.length < 16) {
      parsed.token = genWifiToken();
      parsed.updatedAt = new Date().toISOString();
      dirty = true;
    }
    if (!parsed.lastCheckin || typeof parsed.lastCheckin !== 'object') {
      parsed.lastCheckin = null;
    }
    if (!parsed.lokasiAuto || typeof parsed.lokasiAuto !== 'object') {
      parsed.lokasiAuto = { enabled: true, lastStatus: null };
    }
    if (typeof parsed.lokasiAuto.enabled !== 'boolean') parsed.lokasiAuto.enabled = true;
    _wifiAuto = parsed;
    if (dirty) saveWifiAuto(parsed, false);
    return parsed;
  }

  function saveWifiAuto(data, pushCloud) {
    if (!data || typeof data !== 'object') return;
    _wifiAuto = data;
    try {
      localStorage.setItem(WIFI_AUTO_KEY, JSON.stringify(data));
    } catch (e) {}
    if (pushCloud !== false) scheduleWorkflowCloudSync();
  }

  function getActiveWifiToken() {
    if (!_wifiAuto || !_wifiAuto.token) loadWifiAuto();
    return (_wifiAuto && _wifiAuto.token) || '';
  }

  /* Token webhook disimpan di baris vault terpisah wifi_checkin_token
     agar tidak tertimpa sinkronisasi workflow_data klien lama.
     Panel menampilkan token baris terpisah itu; Ganti Token menulisnya. */
  var _wifiTokenServerJalan = false;
  function muatTokenWifiServer() {
    if (_wifiTokenServerJalan) return Promise.resolve('');
    if (!w.Supa || typeof w.Supa.vaultGet !== 'function') return Promise.resolve('');
    _wifiTokenServerJalan = true;
    return w.Supa.vaultGet('wifi_checkin_token').then(function (r) {
      _wifiTokenServerJalan = false;
      var tokenServer = (r && r.ok && r.found && r.isi && typeof r.isi.token === 'string')
        ? r.isi.token.trim() : '';
      if (tokenServer && tokenServer.length >= 16) {
        var wa = loadWifiAuto();
        if (wa.token !== tokenServer) {
          wa.token = tokenServer;
          wa.updatedAt = new Date().toISOString();
          saveWifiAuto(wa, false);
          if (_wifiModalOpen) renderWifiModal();
        }
        return tokenServer;
      }
      // Baris terpisah belum ada: tanam token lokal saat ini sekali.
      var tokenLokal = getActiveWifiToken();
      if (r && r.ok && !r.found && tokenLokal && typeof w.Supa.vaultPut === 'function') {
        w.Supa.vaultPut('wifi_checkin_token', { token: tokenLokal, updatedAt: new Date().toISOString() });
      }
      return tokenLokal;
    }).catch(function () { _wifiTokenServerJalan = false; return ''; });
  }

  /* Jarvis Rumah: token presence di baris vault terpisah
     presence_home_token; panel hanya menyalin URL bertoken di dalam
     aplikasi sesudah PIN, token tidak pernah lewat chat. */
  var _jarvisTokenJalan = false;
  function muatTokenJarvis() {
    if (_jarvisTokenJalan) return Promise.resolve(_jarvisToken);
    if (!w.Supa || typeof w.Supa.vaultGet !== 'function') { _jarvisStatus = 'gagal'; return Promise.resolve(''); }
    _jarvisTokenJalan = true; _jarvisStatus = 'memuat';
    return w.Supa.vaultGet('presence_home_token').then(function (r) {
      _jarvisTokenJalan = false;
      var t = (r && r.ok && r.found && r.isi && typeof r.isi.token === 'string') ? r.isi.token.trim() : '';
      if (t && t.length >= 16) { _jarvisToken = t; _jarvisStatus = 'siap'; }
      else { _jarvisStatus = 'gagal'; }
      if (_wifiModalOpen) renderWifiModal();
      return _jarvisToken;
    }).catch(function () { _jarvisTokenJalan = false; _jarvisStatus = 'gagal'; if (_wifiModalOpen) renderWifiModal(); return ''; });
  }
  function buildJarvisUrl(ssid, action) {
    if (!_jarvisToken) return '';
    var u = PRESENCE_EDGE_URL + '?token=' + encodeURIComponent(_jarvisToken) + '&ssid=' + encodeURIComponent(ssid || JARVIS_SSIDS[0]);
    if (action) u += '&action=' + encodeURIComponent(action);
    return u;
  }

  function evaluateWifiNowWib() {
    var wib = nowWIB();
    var parts = String(wib.timeStr || '09:00').split(':');
    var hh = parseInt(parts[0], 10);
    var mm = parseInt(parts[1], 10);
    if (!Number.isFinite(hh)) hh = wib.hours || 0;
    if (!Number.isFinite(mm)) mm = 0;
    var totalMin = hh * 60 + mm;
    if (totalMin <= 540) {
      return { date: wib.dateStr, status: 'masuk', time: '09:00', lateMin: 0 };
    }
    return {
      date: wib.dateStr,
      status: 'terlambat',
      time: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'),
      lateMin: Math.max(1, totalMin - 540)
    };
  }

  function applyWifiCheckin(rec, opts) {
    if (!rec || typeof rec !== 'object') return { applied: false, skipped: true };
    var dt = String(rec.date || '');
    var st = String(rec.status || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || (st !== 'masuk' && st !== 'terlambat')) {
      return { applied: false, skipped: true };
    }
    var safeSsid = matchOfficeSsidClient(rec.ssid || '') || String(rec.ssid || '');
    var existing = getDayEntry(dt);
    if (existing && existing.status && existing.status !== 'none') {
      if (dt === todayStr()) {
        markAttendanceCompletedCleanup(dt, existing.status);
      }
      return { applied: false, skipped: true, reason: 'already_attended', existing: existing };
    }
    var finalTime = rec.time || (st === 'masuk' ? '09:00' : '09:15');
    var lateMin = st === 'terlambat' ? Math.max(1, parseTimeMinutes(finalTime) - 540) : 0;
    applyAttendance(st, dt, finalTime, {
      source: 'wifi',
      ssid: safeSsid
    });
    var wa = loadWifiAuto();
    wa.lastCheckin = {
      date: dt,
      status: st,
      time: st === 'masuk' ? '09:00' : finalTime,
      lateMin: lateMin,
      ssid: safeSsid,
      source: 'wifi',
      at: rec.at || Date.now()
    };
    wa.updatedAt = new Date().toISOString();
    saveWifiAuto(wa, true);

    if ((!opts || !opts.silent) && w.App && typeof w.App.toast === 'function') {
      var msg = st === 'terlambat'
        ? ('⏱ Absen Wi-Fi tercatat: Telat (' + finalTime + ') · ' + safeSsid)
        : ('✓ Absen Wi-Fi tercatat: Masuk (09:00) · ' + safeSsid);
      w.App.toast(msg, 3400, st === 'masuk' ? 'ok' : undefined);
    }
    if (_wifiModalOpen) renderWifiModal();
    return { applied: true, date: dt, status: st, time: finalTime, lateMin: lateMin, ssid: safeSsid };
  }

  function buildWifiEdgeUrl(token, ssid) {
    if (!token) return '';
    return WIFI_EDGE_URL + '?token=' + encodeURIComponent(token) + '&ssid=' + encodeURIComponent(ssid || WIFI_SSIDS[0]);
  }

  function buildWifiDirectUrl(token, ssid) {
    if (!token) return '';
    var base = String(w.ALIMA_BASE_URL || (typeof window !== 'undefined' && window.location ? window.location.origin + '/' : '')).replace(/\/$/, '');
    return base + '/?wifi_checkin=1&view=workflow&token=' + encodeURIComponent(token) + '&ssid=' + encodeURIComponent(ssid || WIFI_SSIDS[0]);
  }

  function getSelectedWifiUrl(token, ssid) {
    return _wifiLinkMode === 'direct'
      ? buildWifiDirectUrl(token, ssid)
      : buildWifiEdgeUrl(token, ssid);
  }

  function copyWifiText(text, okMsg) {
    if (!text) return;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(function () {
        if (TG && TG.haptic) TG.haptic('success');
        if (w.App && w.App.toast) w.App.toast(okMsg || 'Tautan disalin!', 2200, 'ok');
      }).catch(function () {
        fallbackCopyWifi(text, okMsg);
      });
    } else {
      fallbackCopyWifi(text, okMsg);
    }
  }

  function fallbackCopyWifi(text, okMsg) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      document.execCommand('copy');
      if (TG && TG.haptic) TG.haptic('success');
      if (w.App && w.App.toast) w.App.toast(okMsg || 'Tautan disalin!', 2200, 'ok');
    } catch (e) {
      if (w.App && w.App.toast) w.App.toast('Gagal menyalin otomatis. Salin manual dari kotak URL.', 2800);
    }
    document.body.removeChild(ta);
  }

  function formatLateShort(lateMin) {
    var mins = Math.max(0, Math.round(Number(lateMin) || 0));
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    if (h > 0 && m > 0) return h + 'j ' + m + 'm';
    if (h > 0) return h + 'j';
    return m + 'm';
  }

  function checkWifiEdgeHealth(manual) {
    if (typeof w.fetch !== 'function') return;
    _wifiEdgeStatus = 'checking';
    _wifiEdgeMessage = 'Memeriksa status webhook Supabase...';
    if (_wifiModalOpen) renderWifiModal();

    w.fetch(WIFI_EDGE_URL + '?ping=1', { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 404) {
          _wifiEdgeStatus = 'missing';
          _wifiEdgeMessage = 'Fungsi Supabase wifi-checkin belum dideploy (1× deploy). Pakai tab Link Langsung sementara waktu.';
          if (manual && w.App && w.App.toast) w.App.toast('Webhook Supabase belum aktif (404). Gunakan tab Link Langsung dulu.', 3200);
          return null;
        }
        return r.json().catch(function () { return null; }).then(function (d) {
          if (r.ok && d && d.ok) {
            _wifiEdgeStatus = 'online';
            _wifiEdgeTgEnabled = !!d.telegramEnabled;
            _wifiEdgeMessage = _wifiEdgeTgEnabled
              ? 'Webhook Supabase aktif & siap + konfirmasi Bot Telegram ON.'
              : 'Webhook Supabase aktif & siap menerima check-in otomatis 24 jam.';
            if (manual && w.App && w.App.toast) w.App.toast('✓ Webhook Supabase aktif & siap dipakai!', 2800, 'ok');
          } else {
            _wifiEdgeStatus = 'error';
            _wifiEdgeMessage = (d && d.error) || ('Webhook merespons HTTP ' + r.status + '.');
            if (manual && w.App && w.App.toast) w.App.toast(_wifiEdgeMessage, 3000);
          }
          return null;
        });
      })
      .catch(function () {
        _wifiEdgeStatus = 'error';
        _wifiEdgeMessage = 'Tidak dapat menghubungi webhook Supabase. Periksa koneksi internet HP.';
        if (manual && w.App && w.App.toast) w.App.toast('Gagal menghubungi webhook Supabase.', 2800);
      })
      .then(function () {
        if (_wifiModalOpen) renderWifiModal();
      });
  }


  /* ---------------- Auto-Absen Lokasi Toko (tanpa MacroDroid) ----------------
     Saat aplikasi dibuka sesudah gerbang PIN + data workflow termuat,
     sekali per hari per perangkat: minta geolocation, bila dalam radius
     Intika Gadget panggil webhook wifi-checkin (token dari wifiAuto
     tersinkron, SSID allowlist). Di luar radius / izin ditolak: diam. */
  var _lokasiAutoJalan = false;

  function jarakMeter(lat1, lng1, lat2, lng2) {
    var R = 6371000;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLng = (lng2 - lng1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function dalamRadiusToko(lat, lng, akurasiM) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    var d = jarakMeter(lat, lng, TOKO_LAT, TOKO_LNG);
    // Akurasi GPS buruk tidak boleh meloloskan posisi jauh: toleransi
    // hanya separuh akurasi, maksimal +100m.
    var toleransi = Math.min(100, Math.max(0, (Number(akurasiM) || 0) / 2));
    return d <= TOKO_RADIUS_M + toleransi;
  }

  function catatStatusLokasi(status, detail) {
    try {
      var wa = loadWifiAuto();
      if (!wa.lokasiAuto || typeof wa.lokasiAuto !== 'object') wa.lokasiAuto = { enabled: true };
      wa.lokasiAuto.lastStatus = {
        date: todayStr(), status: status,
        detail: detail || '', at: Date.now()
      };
      wa.updatedAt = new Date().toISOString();
      saveWifiAuto(wa, true);
    } catch (e) {}
    if (_wifiModalOpen) renderWifiModal();
  }

  function tandaiLokasiDicekHariIni() {
    try { localStorage.setItem(LOKASI_AUTO_KEY, todayStr()); } catch (e) {}
  }

  function lokasiSudahDicekHariIni() {
    try { return localStorage.getItem(LOKASI_AUTO_KEY) === todayStr(); } catch (e) { return false; }
  }

  function jalankanAutoAbsenLokasi() {
    if (_lokasiAutoJalan) return;
    var wa = loadWifiAuto();
    if (!wa.lokasiAuto || wa.lokasiAuto.enabled === false) return;
    if (lokasiSudahDicekHariIni()) return;
    if (!w.navigator || !w.navigator.geolocation) return;
    // Sudah absen/libur hari ini: tidak perlu minta lokasi sama sekali.
    var entri = getDayEntry(todayStr());
    if (entri && entri.status && entri.status !== 'none') { tandaiLokasiDicekHariIni(); return; }
    _lokasiAutoJalan = true;
    w.navigator.geolocation.getCurrentPosition(function (pos) {
      _lokasiAutoJalan = false;
      tandaiLokasiDicekHariIni();
      var c = (pos && pos.coords) || {};
      if (!dalamRadiusToko(c.latitude, c.longitude, c.accuracy)) {
        catatStatusLokasi('di-luar-radius', 'Di luar radius toko, absen tidak dipicu.');
        return;
      }
      var token = getActiveWifiToken();
      if (!token || typeof w.fetch !== 'function') {
        catatStatusLokasi('gagal', 'Token webhook belum tersedia.');
        return;
      }
      w.fetch(buildWifiEdgeUrl(token, WIFI_SSIDS[1]), { cache: 'no-store' })
        .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          var d = res.d || {};
          if (res.ok && d.ok && d.recorded) {
            catatStatusLokasi('tercatat', 'Absen otomatis lokasi tercatat.');
            if (w.App && w.App.toast) w.App.toast('✓ Absen otomatis tercatat (lokasi toko).', 3400, 'ok');
            if (w.Sync && typeof w.Sync.pullWorkflow === 'function') { try { w.Sync.pullWorkflow(false); } catch (eP) {} }
          } else if (res.ok && d.ok && d.skipped) {
            catatStatusLokasi('sudah-absen', 'Hari ini sudah ada absen/libur, tidak ditimpa.');
            if (w.App && w.App.toast) w.App.toast('Hari ini sudah tercatat absen/libur.', 3000, 'ok');
          } else {
            catatStatusLokasi('gagal', 'Webhook menolak/gagal, absen manual tetap bisa.');
          }
        })
        .catch(function () {
          catatStatusLokasi('gagal', 'Tidak dapat menghubungi webhook, absen manual tetap bisa.');
        });
    }, function () {
      _lokasiAutoJalan = false;
      tandaiLokasiDicekHariIni();
      catatStatusLokasi('izin-ditolak', 'Izin lokasi ditolak/tidak tersedia di perangkat ini.');
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  }

  function jadwalkanAutoAbsenLokasi() {
    // Sesudah gerbang PIN terbuka + workflow ditarik dari cloud (token
    // tersinkron terbaru), baru cek lokasi sekali.
    function mulai() {
      var pull = (w.Sync && typeof w.Sync.pullWorkflow === 'function')
        ? Promise.resolve(w.Sync.pullWorkflow(false)).catch(function () {})
        : Promise.resolve();
      pull.then(function () { return muatTokenWifiServer(); }).then(function () { setTimeout(jalankanAutoAbsenLokasi, 600); });
    }
    if (w.Gate && typeof w.Gate.whenReady === 'function') {
      w.Gate.whenReady().then(function (g) {
        if (g && g.mode && g.mode !== 'pemilik') return;
        mulai();
      });
      w.addEventListener('alima:gate-ready', function () {
        // Relock dibuka lagi di hari yang sama: penanda per hari mencegah dobel.
        mulai();
      });
    } else {
      setTimeout(mulai, 1200);
    }
  }

  function renderWifiModal() {
    var body = $('#wfWifiModalBody');
    if (!body) return;

    var wa = loadWifiAuto();
    var token = wa.token || '';
    var last = wa.lastCheckin
      || (_wifiConfig && _wifiConfig.lastWifiCheckin)
      || (w.PushMgr && w.PushMgr.getState && w.PushMgr.getState().lastWifiCheckin)
      || null;

    var edgeBadgeCls = _wifiEdgeStatus === 'online'
      ? 'is-ok'
      : (_wifiEdgeStatus === 'missing' ? 'is-warn' : (_wifiEdgeStatus === 'error' ? 'is-err' : ''));
    var edgeBadgeTxt = _wifiEdgeStatus === 'online'
      ? 'Webhook Supabase: Aktif'
      : (_wifiEdgeStatus === 'checking'
        ? 'Webhook Supabase: Mengecek...'
        : (_wifiEdgeStatus === 'missing' ? 'Webhook Supabase: Belum Deploy' : 'Webhook Supabase: Belum Dicek'));

    var lastHtml = '';
    if (last && last.date) {
      var stLabel = last.status === 'terlambat'
        ? ('Telat ' + escHtml(last.time || '') + ' (+' + formatLateShort(last.lateMin) + ')')
        : ('Masuk ' + escHtml(last.time || '09:00'));
      lastHtml = '<div class="wf-wifi-last-ok">' +
        '<span class="wf-wifi-last-badge ' + (last.status === 'terlambat' ? 'is-late' : 'is-masuk') + '">' + stLabel + '</span>' +
        '<span class="wf-wifi-last-meta">' + escHtml(last.date) + ' · ' + escHtml(last.ssid || 'Wi-Fi Kantor') + '</span>' +
      '</div>';
    } else {
      lastHtml = '<div class="wf-wifi-last-empty">Belum ada absen otomatis Wi-Fi yang tercatat.</div>';
    }

    var todayKey = todayStr();
    var todayEntry = getDayEntry(todayKey);
    var todayAttended = !!(todayEntry && todayEntry.status && todayEntry.status !== 'none');
    var testBtnLabel = todayAttended
      ? ('Hari Ini Sudah Tercatat (' + todayEntry.status.toUpperCase() + ')')
      : (_wifiTestArmed ? 'Konfirmasi: Uji Check-In Hari Ini' : 'Uji Check-In Wi-Fi Sekarang');

    var selectedUrl = getSelectedWifiUrl(token, _wifiSelectedSsid);
    var modeHint = _wifiLinkMode === 'edge'
      ? 'Dipakai dengan aksi HTTP GET latar belakang (tidak perlu membuka aplikasi). Memerlukan 1× deploy fungsi Supabase wifi-checkin.'
      : 'Langsung siap dipakai di Telegram tanpa deploy server! Gunakan aksi Open URL / Buka Tautan di MacroDroid, Tasker, atau iOS Shortcuts.';

    var guideText = '';
    if (_wifiGuideTab === 'macrodroid') {
      guideText = _wifiLinkMode === 'edge'
        ? '<ol class="wf-wifi-steps">' +
            '<li><b>Trigger</b>: Connectivity → WiFi State Change → Connected → pilih <code>INTIKA PHONEPART</code> &amp; <code>INTIKA PHONEPART_5G</code>.</li>' +
            '<li><b>Action</b>: Applications → <b>HTTP Request</b> → Method <b>GET</b> → tempel URL Webhook Permanen di atas.</li>' +
          '</ol>'
        : '<ol class="wf-wifi-steps">' +
            '<li><b>Trigger</b>: Connectivity → WiFi State Change → Connected → pilih <code>INTIKA PHONEPART</code> &amp; <code>INTIKA PHONEPART_5G</code>.</li>' +
            '<li><b>Action</b>: Applications → <b>Open Website / Launch URL</b> → tempel Link Langsung di atas (otomatis catat absen &amp; matikan alarm).</li>' +
          '</ol>';
    } else if (_wifiGuideTab === 'tasker') {
      guideText = _wifiLinkMode === 'edge'
        ? '<ol class="wf-wifi-steps">' +
            '<li><b>Profile</b>: State → Net → Wifi Connected → isi SSID <code>INTIKA PHONEPART/INTIKA PHONEPART_5G</code>.</li>' +
            '<li><b>Task</b>: Net → <b>HTTP Request</b> → Method <b>GET</b> → tempel URL Webhook Permanen di atas.</li>' +
          '</ol>'
        : '<ol class="wf-wifi-steps">' +
            '<li><b>Profile</b>: State → Net → Wifi Connected → isi SSID <code>INTIKA PHONEPART/INTIKA PHONEPART_5G</code>.</li>' +
            '<li><b>Task</b>: Net → <b>Browse URL</b> → tempel Link Langsung di atas.</li>' +
          '</ol>';
    } else {
      guideText = _wifiLinkMode === 'edge'
        ? '<ol class="wf-wifi-steps">' +
            '<li>Buka <b>Shortcuts → Automation</b> → <b>Wi-Fi</b> → pilih <code>INTIKA PHONEPART</code> (ulangi untuk <code>INTIKA PHONEPART_5G</code>).</li>' +
            '<li>Pilih <b>Run Immediately</b> → tambahkan aksi <b>Get Contents of URL (GET)</b> → tempel URL Webhook Permanen di atas.</li>' +
          '</ol>'
        : '<ol class="wf-wifi-steps">' +
            '<li>Buka <b>Shortcuts → Automation</b> → <b>Wi-Fi</b> → pilih <code>INTIKA PHONEPART</code> (ulangi untuk <code>INTIKA PHONEPART_5G</code>).</li>' +
            '<li>Pilih <b>Run Immediately</b> → tambahkan aksi <b>Open URLs</b> → tempel Link Langsung di atas.</li>' +
          '</ol>';
    }

    body.innerHTML =
      '<div class="wf-wifi-sec">' +
        '<div class="wf-wifi-sec-title">Status Sinkronisasi &amp; Jaringan Resmi</div>' +
        '<div class="wf-wifi-status-row">' +
          '<span class="wf-wifi-status-pill ' + edgeBadgeCls + '">' + escHtml(edgeBadgeTxt) + '</span>' +
          '<span class="wf-wifi-status-pill is-ok">Link Langsung: Siap</span>' +
          (_wifiServerOnline ? '<span class="wf-wifi-status-pill is-ok">Server Push: Aktif</span>' : '') +
        '</div>' +
        (_wifiEdgeMessage ? '<div class="wf-wifi-notif-note">' + escHtml(_wifiEdgeMessage) + '</div>' : '') +
        '<div class="wf-wifi-ssid-chips" style="margin-top:8px;">' +
          '<span class="wf-wifi-chip">INTIKA PHONEPART</span>' +
          '<span class="wf-wifi-chip">INTIKA PHONEPART_5G</span>' +
        '</div>' +
        '<p class="wf-wifi-rule">≤ 09:00 WIB otomatis <b>Masuk (09:00)</b> · &gt; 09:00 WIB otomatis <b>Telat</b> mengikuti jam tersambung. Jika hari ini sudah ada absen/libur, pemicu otomatis diabaikan. Alarm berhenti otomatis begitu absen tercatat.</p>' +
      '</div>' +
      '<div class="wf-wifi-sec">' +
        '<div class="wf-wifi-sec-title">Check-In Wi-Fi Terakhir &amp; Uji Coba</div>' +
        lastHtml +
        '<div class="wf-wifi-test-row">' +
          '<button type="button" class="btn wf-wifi-btn-test ' + (_wifiTestArmed ? 'is-armed' : '') + '" id="wfBtnTestWifiCheckin">' + escHtml(testBtnLabel) + '</button>' +
          '<button type="button" class="btn wf-wifi-btn-ping" id="wfBtnPingWifiEdge">' + (_wifiEdgeStatus === 'checking' ? 'Mengecek...' : 'Cek Webhook') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="wf-wifi-sec">' +
        '<div class="wf-wifi-sec-title">Auto Absen Lokasi Toko (Tanpa MacroDroid)</div>' +
        '<p class="wf-wifi-rule">Buka aplikasi sesampai di Intika Gadget, izinkan lokasi sekali. Bila posisi dalam radius ±150 m toko, absen otomatis tercatat lewat webhook yang sama. Di luar radius atau izin ditolak, aplikasi diam saja. Dicek sekali per hari per perangkat.</p>' +
        '<div class="wf-wifi-test-row" style="margin-top:8px;">' +
          '<button type="button" class="btn wf-wifi-btn-ping" id="wfBtnToggleLokasiAuto">' + (wa.lokasiAuto && wa.lokasiAuto.enabled === false ? 'Aktifkan Auto Absen Lokasi' : 'Matikan Auto Absen Lokasi') + '</button>' +
        '</div>' +
        '<div class="wf-wifi-notif-note">' + escHtml(
          (wa.lokasiAuto && wa.lokasiAuto.enabled === false)
            ? 'Status: nonaktif.'
            : ('Status: aktif.' + ((wa.lokasiAuto && wa.lokasiAuto.lastStatus)
              ? (' Terakhir ' + wa.lokasiAuto.lastStatus.date + ': ' + (wa.lokasiAuto.lastStatus.detail || wa.lokasiAuto.lastStatus.status))
              : ' Belum pernah dicek di perangkat ini.'))
        ) + '</div>' +
      '</div>' +
      '<div class="wf-wifi-sec">' +
        '<div class="wf-wifi-sec-title">Tautan Otomatis (Token Terpisah, Tidak Tertimpa Sinkron)</div>' +
        '<div class="wf-wifi-mode-tabs">' +
          '<button type="button" class="wf-wifi-mode-tab ' + (_wifiLinkMode === 'edge' ? 'active' : '') + '" data-wf-wifi-mode="edge">Webhook Permanen</button>' +
          '<button type="button" class="wf-wifi-mode-tab ' + (_wifiLinkMode === 'direct' ? 'active' : '') + '" data-wf-wifi-mode="direct">Link Langsung</button>' +
        '</div>' +
        '<div class="wf-wifi-ssid-tabs">' +
          WIFI_SSIDS.map(function (s) {
            return '<button type="button" class="wf-wifi-ssid-tab ' + (_wifiSelectedSsid === s ? 'active' : '') + '" data-wf-wifi-ssid="' + escHtml(s) + '">' + escHtml(s) + '</button>';
          }).join('') +
        '</div>' +
        '<textarea class="wf-wifi-url-box" id="wfWifiUrlBox" readonly rows="3" aria-label="URL Auto-Absen Wi-Fi">' + escHtml(selectedUrl) + '</textarea>' +
        '<div class="wf-wifi-mode-hint">' + escHtml(modeHint) + '</div>' +
        '<div class="wf-wifi-actions">' +
          '<button type="button" class="btn primary wf-wifi-btn-copy" id="wfBtnCopyWifiUrl">Salin URL</button>' +
          '<button type="button" class="btn wf-wifi-btn-regen ' + (_wifiRegenArmed ? 'is-armed' : '') + '" id="wfBtnRegenWifiToken">' +
            (_wifiRegenArmed ? 'Yakin? Ganti Token' : 'Ganti Token') +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div class="wf-wifi-sec">' +
        '<div class="wf-wifi-sec-title">Jarvis Rumah (Sambutan Saat Pulang)</div>' +
        '<p class="wf-wifi-rule">Saat HP tersambung Wi-Fi rumah <b>LIA MUA 2</b> (lantai bawah) atau <b>LIA MUA 3</b> (lantai atas), MacroDroid memanggil webhook ini dan Nava menyambutmu di WhatsApp dengan tawaran kebutuhan. Cooldown 4 jam, jam tenang 22.00–05.00 tercatat tanpa menyapa. Token hanya disalin dari panel ini, jangan kirim lewat chat.</p>' +
        '<div class="wf-wifi-ssid-tabs">' +
          JARVIS_SSIDS.map(function (s) {
            return '<button type="button" class="wf-wifi-ssid-tab ' + (_jarvisSelectedSsid === s ? 'active' : '') + '" data-wf-jarvis-ssid="' + escHtml(s) + '">' + escHtml(s) + '</button>';
          }).join('') +
        '</div>' +
        '<textarea class="wf-wifi-url-box" id="wfJarvisUrlBox" readonly rows="3" aria-label="URL Jarvis Rumah">' + escHtml(_jarvisStatus === 'siap' ? buildJarvisUrl(_jarvisSelectedSsid) : (_jarvisStatus === 'gagal' ? 'Token Jarvis belum terbaca. Tutup-buka panel ini sesudah sinkron.' : 'Memuat token Jarvis dari server...')) + '</textarea>' +
        '<div class="wf-wifi-actions">' +
          '<button type="button" class="btn primary wf-wifi-btn-copy" id="wfBtnCopyJarvisUrl">Salin URL Jarvis Pulang</button>' +
          '<button type="button" class="btn wf-wifi-btn-ping" id="wfBtnCopyJarvisPergi">Salin URL Jarvis Pergi</button>' +
        '</div>' +
        '<ol class="wf-wifi-steps">' +
          '<li>MacroDroid: Tambah Makro, nama <code>Jarvis Pulang</code>.</li>' +
          '<li><b>Pemicu</b>: Connectivity → Wi-Fi State Change → Connected to Network → pilih <code>LIA MUA 2</code> dan <code>LIA MUA 3</code>.</li>' +
          '<li><b>Tindakan</b>: HTTP Request → GET → tempel URL Jarvis Pulang hasil salinan di atas, simpan, pastikan makro aktif.</li>' +
          '<li>Opsional makro <code>Jarvis Pergi</code>: pemicu Disconnected from Network dua SSID itu, tindakan HTTP GET URL Jarvis Pergi.</li>' +
        '</ol>' +
      '</div>' +
      '<div class="wf-wifi-sec">' +
        '<div class="wf-wifi-sec-title">Panduan Singkat Pemasangan</div>' +
        '<div class="wf-wifi-guide-tabs">' +
          '<button type="button" class="wf-wifi-guide-tab ' + (_wifiGuideTab === 'macrodroid' ? 'active' : '') + '" data-wf-wifi-guide="macrodroid">MacroDroid</button>' +
          '<button type="button" class="wf-wifi-guide-tab ' + (_wifiGuideTab === 'tasker' ? 'active' : '') + '" data-wf-wifi-guide="tasker">Tasker</button>' +
          '<button type="button" class="wf-wifi-guide-tab ' + (_wifiGuideTab === 'ios' ? 'active' : '') + '" data-wf-wifi-guide="ios">iOS Shortcuts</button>' +
        '</div>' +
        guideText +
      '</div>';
  }

  function regenerateWifiToken() {
    var wa = loadWifiAuto();
    wa.token = genWifiToken();
    wa.updatedAt = new Date().toISOString();
    saveWifiAuto(wa, true);
    // Tulis token baru ke baris vault terpisah (sumber kebenaran webhook).
    if (w.Supa && typeof w.Supa.vaultPut === 'function') {
      w.Supa.vaultPut('wifi_checkin_token', { token: wa.token, updatedAt: wa.updatedAt });
    }
    if (w.PushMgr && typeof w.PushMgr.fetchWifiConfig === 'function' && _wifiServerOnline) {
      w.PushMgr.fetchWifiConfig('regenerate').then(function (res) {
        if (res && res.ok) {
          _wifiConfig = res;
          if (_wifiModalOpen) renderWifiModal();
        }
      });
    }
    if (w.App && w.App.toast) {
      w.App.toast('Token Wi-Fi diperbarui & disinkronkan. Perbarui tautan di otomasi HP Anda.', 3200, 'ok');
    }
    renderWifiModal();
  }

  function syncLocalServerWifiOpportunistic() {
    if (!w.PushMgr || typeof w.PushMgr.fetchWifiConfig !== 'function') return;
    w.PushMgr.fetchWifiConfig('get').then(function (res) {
      if (res && res.ok) {
        _wifiServerOnline = true;
        _wifiConfig = res;
        if (res.lastWifiCheckin) applyWifiCheckin(res.lastWifiCheckin, { silent: true });
      } else {
        _wifiServerOnline = false;
      }
      if (_wifiModalOpen) renderWifiModal();
    });
  }

  function processWifiCheckinUrlParam() {
    if (typeof window === 'undefined' || !window.location) return;
    var sp = new URLSearchParams(window.location.search || '');
    var hash = String(window.location.hash || '');
    var hp = null;
    if (hash.indexOf('wifi_checkin=') >= 0) {
      var qIdx = hash.indexOf('?');
      hp = new URLSearchParams(qIdx >= 0 ? hash.slice(qIdx + 1) : hash.replace(/^#/, ''));
    }
    var flag = sp.get('wifi_checkin') || (hp && hp.get('wifi_checkin'));
    if (flag !== '1' && flag !== 'true') return;

    var rawToken = String(sp.get('token') || (hp && hp.get('token')) || '').trim();
    var rawSsid = String(sp.get('ssid') || (hp && hp.get('ssid')) || '').trim();

    // Bersihkan parameter dari URL agar refresh tidak memicu ulang
    try {
      sp.delete('wifi_checkin');
      sp.delete('token');
      sp.delete('ssid');
      var cleanSearch = sp.toString();
      var cleanUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);
    } catch (eHist) {}

    var safeSsid = matchOfficeSsidClient(rawSsid);
    if (!safeSsid) {
      if (w.App && w.App.toast) w.App.toast('Auto-absen Wi-Fi ditolak: SSID bukan jaringan kantor resmi.', 3400);
      return;
    }

    function executeCheck() {
      var wa = loadWifiAuto();
      if (!rawToken || !tokensEqualClient(wa.token, rawToken)) {
        if (w.App && w.App.toast) w.App.toast('Token auto-absen Wi-Fi tidak cocok. Salin ulang tautan dari menu Wi-Fi Kantor.', 3800);
        return;
      }
      var check = evaluateWifiNowWib();
      var res = applyWifiCheckin({
        date: check.date,
        status: check.status,
        time: check.time,
        lateMin: check.lateMin,
        ssid: safeSsid,
        at: Date.now()
      }, { silent: false });
      if (res && res.skipped && w.App && w.App.toast) {
        w.App.toast('Hari ini sudah ada absen/libur — pemicu Wi-Fi diabaikan.', 3200);
      }
      if (w.App && typeof w.App.go === 'function') w.App.go('workflow');
      setWorkflowTab('absensi');
    }

    var localWa = loadWifiAuto();
    if (tokensEqualClient(localWa.token, rawToken)) {
      executeCheck();
    } else if (w.Sync && typeof w.Sync.pullWorkflow === 'function') {
      // Coba tarik workflow_data terbaru dari Supabase jika HP/browser baru pertama buka tautan
      Promise.resolve(w.Sync.pullWorkflow(true)).then(executeCheck, executeCheck);
    } else {
      executeCheck();
    }
  }

  function openWifiModal() {
    var modal = $('#wfModalWifi');
    if (!modal) return;
    _wifiModalOpen = true;
    _wifiRegenArmed = false;
    _wifiTestArmed = false;
    loadWifiAuto();
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    renderWifiModal();
    muatTokenWifiServer();
    muatTokenJarvis();
    if (_wifiEdgeStatus === 'unknown') checkWifiEdgeHealth(false);
    syncLocalServerWifiOpportunistic();
    if (w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
      try { w.PushMgr.syncNow({ immediate: true }); } catch (eSw) {}
    }
    if (TG && TG.haptic) TG.haptic('select');
  }

  function closeWifiModal() {
    var modal = $('#wfModalWifi');
    if (!modal) return;
    _wifiModalOpen = false;
    _wifiRegenArmed = false;
    _wifiTestArmed = false;
    if (_wifiRegenConfirmTimer) {
      clearTimeout(_wifiRegenConfirmTimer);
      _wifiRegenConfirmTimer = null;
    }
    if (_wifiTestConfirmTimer) {
      clearTimeout(_wifiTestConfirmTimer);
      _wifiTestConfirmTimer = null;
    }
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
  }

  /* ---------------- Bottom Sheet Pilih Jam Keterlambatan ---------------- */
  var _lateSheet = null;
  function closeLateSheet() {
    if (_lateSheet && _lateSheet.parentNode) _lateSheet.parentNode.removeChild(_lateSheet);
    _lateSheet = null;
    document.removeEventListener('keydown', onSheetEsc);
  }
  function onSheetEsc(e) {
    if (e.key === 'Escape') closeLateSheet();
  }

  function openLateSheet(dt, defTime) {
    closeLateSheet();

    var nowTime = nowWIB().timeStr;

    var quick = [];
    [15, 30, 45, 60].forEach(function (m) {
      var t = 9 * 60 + m;
      quick.push(String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'));
    });
    if (parseTimeMinutes(nowTime) > 540 && quick.indexOf(nowTime) < 0) quick.push(nowTime);

    var chips = quick.map(function (t) {
      return '<button type="button" class="wf-sheet-chip" data-jam="' + t + '">' + t + '</button>';
    }).join('');

    var ov = document.createElement('div');
    ov.className = 'wf-sheet-overlay';
    ov.innerHTML =
      '<div class="wf-sheet" role="dialog" aria-modal="true">' +
        '<div class="wf-sheet-grip"></div>' +
        '<div class="wf-sheet-title">⏱ Catat Keterlambatan</div>' +
        '<div class="wf-sheet-sub">Tanggal ' + dt + ' · standar masuk 09:00</div>' +
        '<div class="wf-sheet-chips">' + chips + '</div>' +
        '<label class="wf-sheet-label">Jam masuk aktual</label>' +
        '<input type="time" class="wf-sheet-time" id="wfSheetTime" value="' + defTime + '">' +
        '<div class="wf-sheet-late" id="wfSheetLateInfo"></div>' +
        '<div class="wf-sheet-actions">' +
          '<button type="button" class="btn ghost wf-sheet-cancel" id="wfSheetCancel">Batal</button>' +
          '<button type="button" class="btn primary wf-sheet-ok" id="wfSheetOk">Simpan Telat</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(ov);
    _lateSheet = ov;

    var inp = ov.querySelector('#wfSheetTime');
    var info = ov.querySelector('#wfSheetLateInfo');

    function refreshInfo() {
      var v = inp.value || defTime;
      var tMin = parseTimeMinutes(v);
      var late = Math.max(0, tMin - 540);
      if (late > 0) {
        var h = Math.floor(late / 60);
        var m = late % 60;
        info.innerHTML = 'Keterlambatan <b>+' + (h > 0 ? h + 'j ' : '') + m + 'm</b> · denda ' + rupiah(15000) + ' + potongan ' + rupiah(Math.round(late / 60 * 14000));
      } else {
        info.innerHTML = '<span class="text-success">Tidak terlambat (tepat waktu 09:00)</span>';
      }
    }
    refreshInfo();

    ov.addEventListener('click', function (e) {
      if (e.target === ov) { closeLateSheet(); return; }
      var chip = e.target.closest('[data-jam]');
      if (chip) {
        inp.value = chip.dataset.jam;
        refreshInfo();
        TG.haptic('select');
        return;
      }
      if (e.target.closest('#wfSheetCancel')) { closeLateSheet(); return; }
      if (e.target.closest('#wfSheetOk')) {
        var tm = inp.value || defTime;
        if (parseTimeMinutes(tm) <= 540) {
          TG.alert('Jam masuk harus lebih dari 09:00 untuk status Telat.');
          return;
        }
        applyAttendance('terlambat', dt, tm);
        closeLateSheet();
        w.App.toast('Absen Telat (' + tm + ') tanggal ' + dt.slice(8) + ' tercatat');
      }
    });

    inp.addEventListener('input', refreshInfo);
    document.addEventListener('keydown', onSheetEsc);
    setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60);
  }

  /* ---------------- Event Listeners & Binding ---------------- */
  var _inited = false;
  function init() {
    if (_inited) return;
    _inited = true;

    // Bulan default: bulan ini (WIB)
    _lastKnownToday = todayStr();
    var defaultYm = _lastKnownToday.slice(0, 7);
    loadAngsuranPlan();
    loadWifiAuto();
    loadMonthData(defaultYm);
    selectedWeek = getDefaultWeekForMonth(defaultYm);
    setTimeout(processWifiCheckinUrlParam, 250);
    jadwalkanAutoAbsenLokasi();

    // Bulan input (tersembunyi) + Pop-up Kalender Grid
    var monthInput = $('#wfMonthPicker');
    if (monthInput) {
      monthInput.value = curMonth;
      monthInput.addEventListener('change', function () {
        if (this.value) {
          loadMonthData(this.value);
          selectedWeek = getDefaultWeekForMonth(this.value);
          renderAll();
          // Update nilai input form sesuai data bulan terpilih
          syncFormInputsFromState();
          TG.haptic('select');
        }
      });
    }

    var btnCal = $('#wfBtnCalendar');
    var calPop = $('#wfCalPopover');
    if (btnCal && calPop) {
      btnCal.addEventListener('click', function (e) {
        e.stopPropagation();
        if (_calOpen) closeCalendarPopover();
        else openCalendarPopover();
        if (TG && typeof TG.haptic === 'function') TG.haptic('select');
      });
      calPop.addEventListener('click', function (e) {
        e.stopPropagation();
        if (e.target.closest('[data-wf-cal-prev]')) {
          _calViewYM = shiftYm(_calViewYM || curMonth, -1);
          renderCalendarPopover();
          if (TG && typeof TG.haptic === 'function') TG.haptic('select');
          return;
        }
        if (e.target.closest('[data-wf-cal-next]')) {
          _calViewYM = shiftYm(_calViewYM || curMonth, 1);
          renderCalendarPopover();
          if (TG && typeof TG.haptic === 'function') TG.haptic('select');
          return;
        }
        var todayBtn = e.target.closest('[data-wf-cal-today]');
        if (todayBtn) {
          selectCalendarDate(todayBtn.getAttribute('data-wf-cal-today'));
          return;
        }
        var dayBtn = e.target.closest('[data-wf-cal-day]');
        if (dayBtn) {
          selectCalendarDate(dayBtn.getAttribute('data-wf-cal-day'));
        }
      });
      document.addEventListener('click', function (e) {
        if (_calOpen && !e.target.closest('#wfCalPopover') && !e.target.closest('#wfBtnCalendar')) {
          closeCalendarPopover();
        }
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && _calOpen) closeCalendarPopover();
      });
    }

    var btnClockToggle = $('#wfBtnClockToggle');
    if (btnClockToggle) {
      btnClockToggle.addEventListener('click', function () {
        quickCardManualExpand = !quickCardManualExpand;
        renderQuickCardState();
        if (TG && typeof TG.haptic === 'function') TG.haptic('select');
      });
    }

    // Filter mingguan kalender (Senin–Minggu) — hanya mengubah tabel absensi
    var weekBtnsWrap = $('#wfWeekBtns');
    if (weekBtnsWrap) {
      weekBtnsWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-wf-week]');
        if (!btn) return;
        selectedWeek = Math.max(1, parseInt(btn.getAttribute('data-wf-week'), 10) || 1);
        renderAttendanceTable(calculateSummary());
        if (TG && typeof TG.haptic === 'function') TG.haptic('select');
      });
    }

    // Tombol Auto-Absen Wi-Fi Kantor & Modal Handler
    var btnWifiSetup = $('#wfBtnWifiSetup');
    if (btnWifiSetup) {
      btnWifiSetup.addEventListener('click', function () {
        openWifiModal();
      });
    }
    var modalWifi = $('#wfModalWifi');
    if (modalWifi) {
      modalWifi.addEventListener('click', function (e) {
        if (e.target.closest('[data-close-wf-wifi]')) {
          closeWifiModal();
          return;
        }
        var modeBtn = e.target.closest('[data-wf-wifi-mode]');
        if (modeBtn) {
          _wifiLinkMode = modeBtn.getAttribute('data-wf-wifi-mode') === 'direct' ? 'direct' : 'edge';
          renderWifiModal();
          return;
        }
        var ssidBtn = e.target.closest('[data-wf-wifi-ssid]');
        if (ssidBtn) {
          _wifiSelectedSsid = ssidBtn.getAttribute('data-wf-wifi-ssid') || WIFI_SSIDS[0];
          renderWifiModal();
          return;
        }
        var guideBtn = e.target.closest('[data-wf-wifi-guide]');
        if (guideBtn) {
          _wifiGuideTab = guideBtn.getAttribute('data-wf-wifi-guide') || 'macrodroid';
          renderWifiModal();
          return;
        }
        if (e.target.closest('#wfBtnToggleLokasiAuto')) {
          var waT = loadWifiAuto();
          if (!waT.lokasiAuto || typeof waT.lokasiAuto !== 'object') waT.lokasiAuto = { enabled: true };
          waT.lokasiAuto.enabled = waT.lokasiAuto.enabled === false ? true : false;
          waT.updatedAt = new Date().toISOString();
          saveWifiAuto(waT, true);
          if (waT.lokasiAuto.enabled) {
            try { localStorage.removeItem(LOKASI_AUTO_KEY); } catch (eL) {}
            jalankanAutoAbsenLokasi();
          }
          renderWifiModal();
          return;
        }
        var jarvisSsidBtn = e.target.closest('[data-wf-jarvis-ssid]');
        if (jarvisSsidBtn) {
          _jarvisSelectedSsid = jarvisSsidBtn.getAttribute('data-wf-jarvis-ssid') || JARVIS_SSIDS[0];
          renderWifiModal();
          return;
        }
        if (e.target.closest('#wfBtnCopyJarvisUrl')) {
          if (_jarvisToken) copyWifiText(buildJarvisUrl(_jarvisSelectedSsid), 'URL Jarvis Pulang ' + _jarvisSelectedSsid + ' disalin!');
          else { muatTokenJarvis(); if (w.App && w.App.toast) w.App.toast('Token Jarvis sedang dimuat, coba salin lagi sebentar.', 2800); }
          return;
        }
        if (e.target.closest('#wfBtnCopyJarvisPergi')) {
          if (_jarvisToken) copyWifiText(buildJarvisUrl(_jarvisSelectedSsid, 'disconnected'), 'URL Jarvis Pergi ' + _jarvisSelectedSsid + ' disalin!');
          else { muatTokenJarvis(); if (w.App && w.App.toast) w.App.toast('Token Jarvis sedang dimuat, coba salin lagi sebentar.', 2800); }
          return;
        }
        if (e.target.closest('#wfBtnPingWifiEdge')) {
          checkWifiEdgeHealth(true);
          return;
        }
        if (e.target.closest('#wfBtnTestWifiCheckin')) {
          var tKey = todayStr();
          var tEnt = getDayEntry(tKey);
          if (tEnt && tEnt.status && tEnt.status !== 'none') {
            markAttendanceCompletedCleanup(tKey, tEnt.status);
            if (w.App && w.App.toast) {
              w.App.toast('✓ Pengaman aktif: hari ini sudah ' + tEnt.status + ', alarm berhenti & tidak ditimpa.', 3200, 'ok');
            }
            return;
          }
          if (!_wifiTestArmed) {
            _wifiTestArmed = true;
            renderWifiModal();
            if (_wifiTestConfirmTimer) clearTimeout(_wifiTestConfirmTimer);
            _wifiTestConfirmTimer = setTimeout(function () {
              _wifiTestArmed = false;
              if (_wifiModalOpen) renderWifiModal();
            }, 5000);
          } else {
            _wifiTestArmed = false;
            if (_wifiTestConfirmTimer) { clearTimeout(_wifiTestConfirmTimer); _wifiTestConfirmTimer = null; }
            var chk = evaluateWifiNowWib();
            applyWifiCheckin({
              date: chk.date,
              status: chk.status,
              time: chk.time,
              lateMin: chk.lateMin,
              ssid: _wifiSelectedSsid,
              at: Date.now()
            }, { silent: false });
          }
          return;
        }
        if (e.target.closest('#wfBtnCopyWifiUrl')) {
          var tok = getActiveWifiToken();
          if (tok) {
            var lbl = _wifiLinkMode === 'direct' ? 'Link Langsung ' : 'Webhook ';
            copyWifiText(getSelectedWifiUrl(tok, _wifiSelectedSsid), lbl + _wifiSelectedSsid + ' disalin!');
          }
          return;
        }
        if (e.target.closest('#wfBtnRegenWifiToken')) {
          if (!_wifiRegenArmed) {
            _wifiRegenArmed = true;
            renderWifiModal();
            if (_wifiRegenConfirmTimer) clearTimeout(_wifiRegenConfirmTimer);
            _wifiRegenConfirmTimer = setTimeout(function () {
              _wifiRegenArmed = false;
              if (_wifiModalOpen) renderWifiModal();
            }, 5000);
          } else {
            _wifiRegenArmed = false;
            if (_wifiRegenConfirmTimer) { clearTimeout(_wifiRegenConfirmTimer); _wifiRegenConfirmTimer = null; }
            regenerateWifiToken();
          }
        }
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && _wifiModalOpen) closeWifiModal();
      });
    }

    // Tombol Kirim Link Absensi (sejajar dengan bulan)
    var btnCopySlip = $('#wfBtnCopySlip');
    if (btnCopySlip) {
      btnCopySlip.addEventListener('click', function () {
        sendAttendanceLink();
      });
    }

    // Bonus Maps Inputs (Before beku dari After bulan sebelumnya, After input manual -> Hasil (After - Before) x 1.000)
    var inMapsBefore = $('#wfInMapsBefore');
    var inMapsAfter = $('#wfInMapsAfter');
    if (inMapsBefore) {
      inMapsBefore.readOnly = true;
      inMapsBefore.disabled = true;
      inMapsBefore.value = payrollData.mapsBefore != null ? payrollData.mapsBefore : 1160;
    }
    if (inMapsAfter) {
      inMapsAfter.value = (payrollData.mapsAfter !== '' && payrollData.mapsAfter != null) ? payrollData.mapsAfter : '';
      inMapsAfter.addEventListener('input', function () {
        payrollData.mapsAfter = this.value === '' ? '' : Math.max(0, parseInt(this.value, 10) || 0);
        syncMapsCountFromBeforeAfter();
        saveMonthData();
        renderPayrollSlip(calculateSummary());
      });
    }
    var btnRefreshMaps = $('#wfBtnRefreshMaps');
    if (btnRefreshMaps) {
      btnRefreshMaps.addEventListener('click', function () {
        refreshMapsAfter({ force: true, silent: false });
      });
    }

    // Bonus Unit Input (hanya Jumlah Unit — nominal dihitung otomatis)
    var inUnitCount = $('#wfInBonusUnitCount');

    if (inUnitCount) {
      inUnitCount.value = payrollData.bonusUnitCount || 0;
      inUnitCount.addEventListener('input', function () {
        payrollData.bonusUnitCount = Math.max(0, parseInt(this.value, 10) || 0);
        saveMonthData();
        renderPayrollSlip(calculateSummary());
      });
    }

    // Potongan Manual: Bon
    var inBon = $('#wfInBon');
    if (inBon) {
      inBon.value = payrollData.bonusBon || 0;
      inBon.addEventListener('input', function () {
        payrollData.bonusBon = Math.max(0, parseInt(this.value, 10) || 0);
        saveMonthData();
        renderPayrollSlip(calculateSummary());
      });
    }

    // Potongan Manual: Angsuran
    var inAngsuran = $('#wfInAngsuran');
    if (inAngsuran) {
      inAngsuran.value = payrollData.bonusAngsuran || 0;
      inAngsuran.addEventListener('input', function () {
        payrollData.bonusAngsuran = Math.max(0, parseInt(this.value, 10) || 0);
        saveMonthData();
        renderPayrollSlip(calculateSummary());
        if (_angModalOpen) renderAngsuranModal();
      });
    }

    // Tombol Cek Rincian Angsuran & Modal Handler
    var btnCheckAng = $('#wfBtnCheckAngsuran');
    if (btnCheckAng) {
      btnCheckAng.addEventListener('click', openAngsuranModal);
    }
    var modalAng = $('#wfModalAngsuran');
    if (modalAng) {
      modalAng.addEventListener('click', function (e) {
        if (e.target.closest('[data-close-wf-ang]')) {
          closeAngsuranModal();
          return;
        }
        var toggleBtn = e.target.closest('[data-ang-toggle-ym]');
        if (toggleBtn) {
          var ym = toggleBtn.getAttribute('data-ang-toggle-ym');
          if (!ym) return;
          var basePlan = angsuranPlan ? JSON.parse(JSON.stringify(angsuranPlan)) : defaultAngsuranPlan();
          basePlan.manualPaidMonths = basePlan.manualPaidMonths || {};
          if (basePlan.manualPaidMonths[ym]) delete basePlan.manualPaidMonths[ym];
          else basePlan.manualPaidMonths[ym] = true;
          saveAngsuranPlan(basePlan);
          renderAngsuranModal();
          if (TG && typeof TG.haptic === 'function') TG.haptic('select');
          return;
        }
        if (e.target.closest('#wfAngSaveBtn')) {
          var titleEl = $('#wfAngTitle');
          var monthlyEl = $('#wfAngMonthly');
          var tenorEl = $('#wfAngTenor');
          var startEl = $('#wfAngStartMonth');
          var overrideEl = $('#wfAngTotalOverride');
          var notesEl = $('#wfAngNotes');

          var tenorVal = parseInt(tenorEl && tenorEl.value, 10);
          if (!tenorVal || tenorVal < 1 || tenorVal > 120) {
            if (w.App && w.App.toast) w.App.toast('Tenor harus antara 1 sampai 120 bulan.');
            return;
          }
          var startVal = startEl ? String(startEl.value || '').trim() : '';
          if (!/^\d{4}-\d{2}$/.test(startVal)) {
            if (w.App && w.App.toast) w.App.toast('Pilih bulan mulai cicilan yang valid.');
            return;
          }
          var existingPaid = (angsuranPlan && angsuranPlan.manualPaidMonths) ? angsuranPlan.manualPaidMonths : {};
          var ovRaw = overrideEl ? String(overrideEl.value || '').trim() : '';
          saveAngsuranPlan({
            title: titleEl ? titleEl.value.trim() : '',
            monthlyAmount: Math.max(0, parseInt(monthlyEl && monthlyEl.value, 10) || 0),
            tenorMonths: tenorVal,
            startMonth: startVal,
            totalAmountOverride: ovRaw === '' ? null : Math.max(0, parseInt(ovRaw, 10) || 0),
            notes: notesEl ? notesEl.value.trim() : '',
            manualPaidMonths: existingPaid
          });
          renderAngsuranModal();
          if (w.App && w.App.toast) w.App.toast('Rincian angsuran disimpan (slip gaji tidak diubah).');
          if (TG && typeof TG.haptic === 'function') TG.haptic('success');
        }
      });
    }

    // Tier Disiplin Select (old dropdown - keep for backward compat but hide)
    var selTier = $('#wfSelDisciplineTier');
    if (selTier) {
      selTier.value = payrollData.disciplineTier || 'auto';
      selTier.addEventListener('change', function () {
        payrollData.disciplineTier = this.value;
        saveMonthData();
        renderPayrollSlip(calculateSummary());
      });
    }

    // Kedisiplinan Accordion Toggle (selalu bisa dibuka/tutup manual oleh pengguna)
    var btnAccordion = $('#wfBtnDisiplinAccordion');
    var accordionContent = $('#wfDisiplinOptions');
    var boxDisiplinStatus = $('#wfInDisiplinStatus');
    function toggleDisiplinAccordion() {
      if (!btnAccordion || !accordionContent) return;
      var isExpanded = btnAccordion.getAttribute('aria-expanded') === 'true';
      var nextOpen = !isExpanded;
      disiplinUserToggled = nextOpen ? 'open' : 'closed';
      btnAccordion.setAttribute('aria-expanded', String(nextOpen));
      accordionContent.classList.toggle('is-open', nextOpen);
      accordionContent.style.display = nextOpen ? 'block' : 'none';
      var lblSpan = btnAccordion.querySelector('span');
      if (lblSpan) lblSpan.textContent = nextOpen ? '▾ Tutup' : '▸ Opsi';
    }
    if (btnAccordion && accordionContent) {
      btnAccordion.addEventListener('click', toggleDisiplinAccordion);
    }
    if (boxDisiplinStatus) {
      boxDisiplinStatus.addEventListener('click', toggleDisiplinAccordion);
    }

    // Kedisiplinan Tier Buttons
    var tierBtns = document.querySelectorAll('.wf-tier-btn[data-tier]');
    tierBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tier = this.dataset.tier;
        payrollData.disciplineTier = (payrollData.disciplineTier === tier) ? 'auto' : tier;
        saveMonthData();
        renderPayrollSlip(calculateSummary());
      });
    });

    // Tombol Sinkronkan Servis Mas Cim
    var btnSyncMascim = $('#wfBtnSyncMascim');
    if (btnSyncMascim) {
      btnSyncMascim.addEventListener('click', function () {
        syncMasCimDoneUnits();
      });
    }

    // Input THP manual (bisa diedit sebelum dikunci) & Tombol Icon Kunci THP
    var inThp = $('#wfInThp');
    if (inThp) {
      inThp.addEventListener('focus', function () {
        if (payrollData.thpLocked) return;
        var val = getEffectiveThp(calculateSummary());
        this.value = val !== 0 ? String(val) : '';
        try { this.select(); } catch (e) {}
      });
      inThp.addEventListener('input', function () {
        if (payrollData.thpLocked) return;
        var raw = String(this.value || '').replace(/[^0-9-]/g, '');
        var neg = raw.charAt(0) === '-' ? '-' : '';
        var digits = raw.replace(/-/g, '');
        var norm = neg + digits;
        if (this.value !== norm) this.value = norm;
        if (digits === '') {
          payrollData.thpManual = null;
        } else {
          var parsedVal = parseInt(norm, 10);
          var autoNow = Math.round((calculateSummary() && calculateSummary().totalGajiBersih) || 0);
          payrollData.thpManual = (isNaN(parsedVal) || parsedVal === autoNow) ? null : parsedVal;
        }
        saveMonthData();
        syncThpUi(calculateSummary());
      });
      inThp.addEventListener('blur', function () {
        if (payrollData.thpLocked) return;
        var val = getEffectiveThp(calculateSummary());
        this.value = val.toLocaleString('id-ID');
        syncThpUi(calculateSummary());
      });
    }

    var btnLockThp = $('#wfBtnLockThp');
    if (btnLockThp) {
      btnLockThp.addEventListener('click', function () {
        if (payrollData.thpLocked) {
          var lockedAmt = payrollData.thpLockedAmount || 0;
          TG.confirm(
            'THP bulan ini sudah dikunci (' + rupiah(lockedAmt) + ').\n\nBuka kunci agar nominal THP bisa diedit lagi? (Input Gaji Intika & Kas Wajib 10% terkait di Cashflow Alima akan ikut dihapus)',
            function (ok) {
              if (!ok) return;
              if (payrollData.thpLockedTxId && w.Store && w.Store.Tx && typeof w.Store.Tx.remove === 'function') {
                w.Store.Tx.remove(payrollData.thpLockedTxId);
              }
              payrollData.thpLocked = false;
              payrollData.thpLockedAmount = 0;
              payrollData.thpLockedTxId = null;
              payrollData.thpLockedAt = null;
              saveMonthData();
              renderPayrollSlip(calculateSummary());
              if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render();
              if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push().then(function () {});
              TG.haptic('select');
              w.App.toast('🔓 Kunci THP dibuka, silakan edit nominal THP.');
            }
          );
          return;
        }

        var sumNow = calculateSummary();
        var thpVal = getEffectiveThp(sumNow);
        if (thpVal <= 0) {
          TG.alert('Nominal THP harus lebih dari Rp 0 sebelum dikunci.');
          TG.haptic('warning');
          return;
        }
        if (!w.Store || !w.Store.Tx || typeof w.Store.Tx.create !== 'function') {
          TG.alert('Modul Cashflow Alima belum siap.');
          return;
        }

        var S = w.Store;
        var aliGrp = (S.Groups && typeof S.Groups.all === 'function')
          ? S.Groups.all().filter(function (g) { return g.id === 'in-income-ali'; })[0]
          : null;
        var groupName = aliGrp ? aliGrp.group : 'Income Ali';

        var today = todayStr();
        var txDate = today;
        if (curMonth && curMonth < today.slice(0, 7)) {
          var mp = curMonth.split('-');
          var lastDay = getDaysInMonth(parseInt(mp[0], 10), parseInt(mp[1], 10));
          txDate = curMonth + '-' + String(lastDay).padStart(2, '0');
        }

        var pParts = String(curMonth || today.slice(0, 7)).split('-');
        var moNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
        var periodLabel = (moNames[parseInt(pParts[1], 10) - 1] || pParts[1]) + ' ' + pParts[0];

        var res = S.Tx.create({
          type: 'in',
          group: groupName,
          sub: 'Gaji Intika',
          amount: thpVal,
          date: txDate,
          note: 'THP Gaji Intika (' + periodLabel + ')'
        }, 'payroll-thp-' + curMonth + '-' + Date.now());

        if (!res || !res.ok || !res.tx) {
          TG.alert('Gagal menyimpan THP ke Cashflow Alima.');
          return;
        }

        try {
          if (w.NavaBank && typeof w.NavaBank.syncAutoWajib === 'function') {
            w.NavaBank.syncAutoWajib(S.Tx.active());
          }
        } catch (eBank) {}

        payrollData.thpLocked = true;
        payrollData.thpLockedAmount = thpVal;
        payrollData.thpLockedTxId = res.tx.id;
        payrollData.thpLockedAt = new Date().toISOString();
        saveMonthData();
        propagateAfterToNextMonth(curMonth, payrollData.mapsAfter);
        renderPayrollSlip(calculateSummary());
        if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render();
        if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push().then(function () {});
        TG.haptic('success');
        w.App.toast('🔒 THP ' + rupiah(thpVal) + ' dikunci! Masuk ke Cashflow Alima (' + groupName + ' · Gaji Intika) & Kas Wajib 10%.', 3600);
      });
    }

    // Toggle lipat / buka kartu Masuk-Telat-Libur & matikan alarm
    var collapsedBar = $('#wfQuickCollapsedBar');
    if (collapsedBar) {
      collapsedBar.addEventListener('click', function () {
        quickCardManualExpand = true;
        renderQuickCardState();
        TG.haptic('select');
      });
    }
    var btnFoldQuick = $('#wfBtnFoldQuick');
    if (btnFoldQuick) {
      btnFoldQuick.addEventListener('click', function () {
        quickCardManualExpand = false;
        renderQuickCardState();
        TG.haptic('select');
      });
    }
    var btnStopAlarm = $('#wfBtnStopAlarm');
    if (btnStopAlarm) {
      btnStopAlarm.addEventListener('click', function () {
        stopAttendanceAlarmSound();
        TG.haptic('select');
      });
    }

    // Tiga Tombol Utama Input Absen di Header Tabel
    // 1. Tombol Masuk
    var btnQuickMasuk = $('#wfBtnQuickMasuk');
    if (btnQuickMasuk) {
      btnQuickMasuk.addEventListener('click', function () {
        var dt = selectedDate || todayStr();
        applyAttendance('masuk', dt, '09:00');
        w.App.toast('Absen Masuk (09:00) tanggal ' + dt.slice(8) + ' tercatat');
      });
    }

    // 2. Tombol Telat
    var btnQuickLate = $('#wfBtnQuickLate');
    if (btnQuickLate) {
      btnQuickLate.addEventListener('click', function () {
        var dt = selectedDate || todayStr();
        var nowTime = nowWIB().timeStr;
        var defTime = parseTimeMinutes(nowTime) > 540 ? nowTime : '09:15';
        openLateSheet(dt, defTime);
      });
    }

    // 3. Tombol Libur Pribadi
    var btnQuickOff = $('#wfBtnQuickOff');
    if (btnQuickOff) {
      btnQuickOff.addEventListener('click', function () {
        var dt = selectedDate || todayStr();
        applyAttendance('libur', dt);
        w.App.toast('Libur Pribadi tanggal ' + dt.slice(8) + ' tercatat');
      });
    }

    // 4. Tombol Libur Resmi Kantor (bebas penalti, tanpa gaji harian)
    var btnQuickOfficeOff = $('#wfBtnQuickOfficeOff');
    if (btnQuickOfficeOff) {
      btnQuickOfficeOff.addEventListener('click', function () {
        var dt = selectedDate || todayStr();
        applyAttendance('libur_kantor', dt);
        w.App.toast('Libur Resmi Kantor tanggal ' + dt.slice(8) + ' tercatat (bebas penalti)', 2600, 'ok');
      });
    }

    // Delegasi interaksi di tabel absensi:
    // 1. Klik chip status untuk langsung membuka modal pilih status (Masuk/Telat/Libur Pribadi/Libur Kantor)
    // 2. Klik baris tabel untuk memilih tanggal aktif
    // 3. Ubah isian jam keterlambatan langsung di baris (status terlambat)
    var tableBody = $('#wfAttTableBody');
    if (tableBody) {
      tableBody.addEventListener('click', function (e) {
        if (e.target.closest('[data-time-dt]')) return;
        var chipBtn = e.target.closest('[data-status-dt]');
        if (chipBtn) {
          e.stopPropagation();
          var chipDt = chipBtn.dataset.statusDt;
          selectedDate = chipDt;
          renderHeaderInfo();
          renderQuickCardState();
          $$('.wf-att-row').forEach(function (r) {
            r.classList.toggle('wf-row-selected', r.dataset.rowDate === selectedDate);
          });
          TG.haptic('select');
          showAttendanceActionPopup(chipDt, { manual: true, withAlarm: false });
          return;
        }
        var row = e.target.closest('[data-row-date]');
        if (!row) return;
        selectedDate = row.dataset.rowDate;
        if (!isQuickCardVisible() && selectedDate !== todayStr()) {
          quickCardManualExpand = true;
        }
        renderHeaderInfo();
        renderQuickCardState();
        $$('.wf-att-row').forEach(function (r) {
          r.classList.toggle('wf-row-selected', r.dataset.rowDate === selectedDate);
        });
        TG.haptic('select');
      });

      tableBody.addEventListener('change', function (e) {
        var inp = e.target.closest('[data-time-dt]');
        if (!inp) return;
        var dt = inp.dataset.timeDt;
        var tm = inp.value || '09:00';
        if (!dt) return;

        if (!payrollData.days[dt]) {
          payrollData.days[dt] = { status: 'terlambat', time: tm, lateMin: 0 };
        }

        var item = payrollData.days[dt];
        item.time = tm;
        var tMin = parseTimeMinutes(tm);
        if (item.status !== 'libur' && item.status !== 'libur_kantor') {
          if (tMin > 540) {
            item.status = 'terlambat';
            item.lateMin = tMin - 540;
          } else {
            item.status = 'masuk';
            item.lateMin = 0;
          }
        }

        item.updatedAt = new Date().toISOString();
        selectedDate = dt;
        saveMonthData();
        renderAll();
        markAttendanceCompletedCleanup(dt, item.status);
      });
    }

    // Tombol Kembali ke Beranda (di sebelah kiri tab Absensi)
    var btnBackHome = $('#wfBtnBackHome');
    if (btnBackHome) {
      btnBackHome.addEventListener('click', function () {
        if (w.App && typeof w.App.go === 'function') {
          w.App.go('home');
        }
        if (TG && TG.haptic) TG.haptic('select');
      });
    }

    // Tab Switcher Workflow (Absensi & Gaji vs Catatan & Pengingat)
    var tabs = $$('.wf-tab-btn');
    tabs.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tabId = this.dataset.wftab;
        setWorkflowTab(tabId);
        TG.haptic('select');
      });
    });

    renderAll();
    initAttendanceReminder();
  }

  /* ---------------- Pengingat Notifikasi Absensi Tiap Jam 9 (Ulang Tiap 5 Menit) ---------------- */
  var _remindModal = null;
  var _activeNotif = null;
  var _alarmCtx = null;
  var _activeOscs = [];
  var _alarmLoopTimer = null;
  var _alarmUnlockHandler = null;
  var REMIND_LAST_AT_KEY = 'calm_wf_remind_last_at';
  var REMIND_INTERVAL_MS = 5 * 60 * 1000;

  function closeAttendanceNotif() {
    try {
      if (_activeNotif && typeof _activeNotif.close === 'function') {
        _activeNotif.close();
      }
    } catch (eNotifClose) {}
    _activeNotif = null;
  }

  function scheduleAlarmNotes(ctx) {
    if (!ctx || ctx.state !== 'running' || !_alarmActive) return;
    var notes = [
      { f: 880, t: 0.00, d: 0.14 },
      { f: 1174.66, t: 0.16, d: 0.14 },
      { f: 880, t: 0.34, d: 0.14 },
      { f: 1174.66, t: 0.50, d: 0.22 }
    ];
    notes.forEach(function (n) {
      var o = ctx.createOscillator();
      var g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = n.f;
      var start = ctx.currentTime + n.t;
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.24, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + n.d);
      o.connect(g);
      g.connect(ctx.destination);
      _activeOscs.push(o);
      o.onended = function () {
        var idx = _activeOscs.indexOf(o);
        if (idx >= 0) _activeOscs.splice(idx, 1);
      };
      o.start(start);
      o.stop(start + n.d + 0.02);
    });
  }

  function playAlarmBurst() {
    try {
      var AC = w.AudioContext || w.webkitAudioContext;
      if (AC) {
        var ctx = _alarmCtx || (_alarmCtx = new AC());
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().then(function () {
            if (_alarmActive) scheduleAlarmNotes(ctx);
          }).catch(function () {});
        } else if (ctx.state === 'running' && _alarmActive) {
          scheduleAlarmNotes(ctx);
        }
      }
    } catch (eAud) {}
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([260, 120, 260, 120, 260]);
      }
    } catch (eVib) {}
    try {
      if (TG && TG.haptic) TG.haptic('warning');
    } catch (eHap) {}
  }

  function detachAlarmUnlock() {
    if (_alarmUnlockHandler && typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', _alarmUnlockHandler, true);
      document.removeEventListener('touchstart', _alarmUnlockHandler, true);
      document.removeEventListener('keydown', _alarmUnlockHandler, true);
      _alarmUnlockHandler = null;
    }
  }

  function startAttendanceAlarmSound() {
    stopAttendanceAlarmSound();
    _alarmActive = true;
    renderQuickCardState();
    playAlarmBurst();
    if (!_alarmUnlockHandler && typeof document !== 'undefined') {
      _alarmUnlockHandler = function () {
        if (!_alarmActive) { detachAlarmUnlock(); return; }
        try {
          if (_alarmCtx && _alarmCtx.state === 'suspended') {
            _alarmCtx.resume().then(function () {
              if (_alarmActive) playAlarmBurst();
            }).catch(function () {});
          }
        } catch (eRes) {}
        detachAlarmUnlock();
      };
      document.addEventListener('pointerdown', _alarmUnlockHandler, true);
      document.addEventListener('touchstart', _alarmUnlockHandler, true);
      document.addEventListener('keydown', _alarmUnlockHandler, true);
    }
    _alarmLoopTimer = setInterval(function () {
      if (!_alarmActive) {
        stopAttendanceAlarmSound();
        return;
      }
      playAlarmBurst();
    }, 2600);
  }

  function stopAttendanceAlarmSound() {
    _alarmActive = false;
    if (_alarmLoopTimer) {
      clearInterval(_alarmLoopTimer);
      _alarmLoopTimer = null;
    }
    if (_activeOscs.length) {
      _activeOscs.slice().forEach(function (o) {
        try { o.stop(); } catch (eStop) {}
      });
      _activeOscs = [];
    }
    detachAlarmUnlock();
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    } catch (eVib) {}
    renderQuickCardState();
  }

  function readLastRemindState() {
    try {
      var raw = localStorage.getItem(REMIND_LAST_AT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeLastRemindState(dateStr, ts) {
    try {
      localStorage.setItem(REMIND_LAST_AT_KEY, JSON.stringify({
        date: dateStr,
        ts: ts || Date.now()
      }));
    } catch (e) {}
  }

  function showAttendanceActionPopup(dateStr, opts) {
    if (_remindModal && _remindModal.parentNode) return; // sudah terbuka
    var dt = dateStr || todayStr();
    var isManual = !!(opts && opts.manual);
    // Jangan pernah memunculkan alarm/pengingat otomatis jika tanggal tsb sudah tercatat absennya
    if (!isManual && isDateAttended(dt)) {
      stopAttendanceAlarmSound();
      closeAttendanceNotif();
      return;
    }
    var withAlarm = !!(opts && opts.withAlarm) || !isManual;
    var titleTxt = isManual ? 'Absen Hari Ini' : 'Alarm Pengingat Absensi!';
    var descTxt = isManual
      ? 'Pilih status absensi untuk tanggal (' + dt + ') agar kompensasi tercatat akurat.'
      : 'Sudah lewat jam 09:00 WIB dan absensi hari ini (' + dt + ') belum diisi. Alarm akan mengulang tiap 5 menit sampai absensi diisi.';

    var overlay = document.createElement('div');
    overlay.className = 'wf-remind-modal-overlay';
    overlay.innerHTML =
      '<div class="wf-remind-modal-box" role="dialog" aria-modal="true">' +
        '<div class="wf-remind-icon' + (withAlarm ? ' ringing' : '') + '">' + (isManual ? '📅' : '⏰') + '</div>' +
        (withAlarm
          ? '<div class="wf-remind-alarm-badge">🔔 Alarm Aktif • Ulang tiap 5 menit sampai absen diisi</div>'
          : '') +
        '<h3 class="wf-remind-title">' + titleTxt + '</h3>' +
        '<div class="wf-remind-desc">' + descTxt + '</div>' +
        '<div class="wf-remind-btn-group">' +
          '<button type="button" class="wf-remind-btn wf-remind-masuk" id="wfModalBtnMasuk">✓ Masuk Tepat Waktu (09:00)</button>' +
          '<button type="button" class="wf-remind-btn wf-remind-telat" id="wfModalBtnTelat">⏱ Terlambat / Jam Tertentu</button>' +
          '<button type="button" class="wf-remind-btn wf-remind-libur" id="wfModalBtnLibur">✕ Libur Pribadi</button>' +
          '<button type="button" class="wf-remind-btn wf-remind-office-off" id="wfModalBtnLiburKantor">🏢 Libur Resmi Kantor</button>' +
        '</div>' +
        '<button type="button" class="wf-remind-close" id="wfModalBtnTutup">' + (withAlarm ? '🔕 Tunda 5 Menit' : 'Nanti Saja') + '</button>' +
      '</div>';

    document.body.appendChild(overlay);
    _remindModal = overlay;

    if (withAlarm) {
      startAttendanceAlarmSound();
    }

    overlay.querySelector('#wfModalBtnMasuk').addEventListener('click', function () {
      stopAttendanceAlarmSound();
      applyAttendance('masuk', dt, '09:00');
      closeAttendanceModal();
      w.App.toast('✓ Absen Masuk berhasil dicatat! Alarm berhenti.', 2500, 'ok');
    });

    overlay.querySelector('#wfModalBtnTelat').addEventListener('click', function () {
      stopAttendanceAlarmSound();
      closeAttendanceModal();
      var nowTime = nowWIB().timeStr;
      var defTime = parseTimeMinutes(nowTime) > 540 ? nowTime : '09:15';
      openLateSheet(dt, defTime);
    });

    overlay.querySelector('#wfModalBtnLibur').addEventListener('click', function () {
      stopAttendanceAlarmSound();
      applyAttendance('libur', dt);
      closeAttendanceModal();
      w.App.toast('✕ Libur Pribadi berhasil dicatat! Alarm berhenti.', 2500, 'ok');
    });

    overlay.querySelector('#wfModalBtnLiburKantor').addEventListener('click', function () {
      stopAttendanceAlarmSound();
      applyAttendance('libur_kantor', dt);
      closeAttendanceModal();
      w.App.toast('🏢 Libur Resmi Kantor tercatat (bebas penalti)! Alarm berhenti.', 2600, 'ok');
    });

    overlay.querySelector('#wfModalBtnTutup').addEventListener('click', function () {
      stopAttendanceAlarmSound();
      if (withAlarm) {
        writeLastRemindState(dt, Date.now());
        if (w.App && w.App.toast) w.App.toast('Alarm ditunda — akan berbunyi lagi 5 menit kemudian.', 2600);
      }
      closeAttendanceModal();
    });
  }

  function closeAttendanceModal() {
    stopAttendanceAlarmSound();
    closeAttendanceNotif();
    if (_remindModal && _remindModal.parentNode) {
      _remindModal.parentNode.removeChild(_remindModal);
    }
    _remindModal = null;
  }

  function getDayEntry(dt) {
    if (!dt) return null;
    var ym = dt.slice(0, 7);
    if (curMonth === ym && payrollData && payrollData.days && payrollData.days[dt]) {
      return payrollData.days[dt];
    }
    try {
      var raw = localStorage.getItem(STORAGE_PREFIX + ym);
      if (raw) {
        var parsed = JSON.parse(raw);
        var storedEntry = parsed && parsed.days ? parsed.days[dt] : null;
        if (storedEntry) return storedEntry;
      }
    } catch (e) {}
    return null;
  }

  function isDateAttended(dt) {
    var dayEntry = getDayEntry(dt);
    return !!(dayEntry && dayEntry.status && dayEntry.status !== 'none');
  }

  function initAttendanceReminder() {
    // Periksa jadwal pengingat: mulai jam 09:00 WIB & mengulang tiap 5 menit sampai absensi diisi
    function checkReminderSchedule() {
      var wib = nowWIB();
      var tToday = wib.dateStr;

      // Jika tanggal WIB berganti hari, segarkan tabel & state kartu otomatis
      if (_lastKnownToday && tToday !== _lastKnownToday) {
        var prevToday = _lastKnownToday;
        _lastKnownToday = tToday;
        quickCardManualExpand = false;
        var ymToday = tToday.slice(0, 7);
        if (curMonth === prevToday.slice(0, 7) && ymToday !== curMonth) {
          loadMonthData(ymToday);
          var mp = $('#wfMonthPicker');
          if (mp) mp.value = ymToday;
        } else if (curMonth === ymToday) {
          selectedDate = tToday;
        }
        renderAll();
      }
      _lastKnownToday = tToday;

      // Sebelum jam 09:00 WIB -> kartu tetap terlipat & JANGAN munculkan alarm/notifikasi apa pun
      if (wib.hours < 9) {
        stopAttendanceAlarmSound();
        closeAttendanceNotif();
        renderQuickCardState();
        return;
      }

      // Cek apakah tanggal hari ini sudah diisi absen (lintas bulan aktif maupun localStorage)
      if (isDateAttended(tToday)) {
        stopAttendanceAlarmSound();
        closeAttendanceNotif();
        try { localStorage.removeItem(REMIND_LAST_AT_KEY); } catch (eClr) {}
        if (_remindModal && _remindModal.parentNode) closeAttendanceModal();
        if (w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
          try {
            w.PushMgr.syncNow({ attendance: { date: tToday, attended: true, lastRemindAt: 0 } });
          } catch (ePs) {}
        }
        renderQuickCardState();
        return;
      }

      // Sinkronkan status belum absen ke scheduler server agar notifikasi tetap jalan saat Mini App ditutup
      var lastAttSync = readLastRemindState();
      if (w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
        try {
          w.PushMgr.syncNow({
            attendance: {
              date: tToday,
              attended: false,
              lastRemindAt: (lastAttSync && lastAttSync.date === tToday) ? (lastAttSync.ts || 0) : 0
            }
          });
        } catch (ePs2) {}
      }

      // Sudah >= 09:00 WIB & belum absen -> pastikan kartu Masuk-Telat-Libur muncul kembali
      renderQuickCardState();

      // Jika popup sudah terbuka atau user sedang mengisi jam terlambat, jangan tumpuk modal baru
      if ((_remindModal && _remindModal.parentNode) || (_lateSheet && _lateSheet.parentNode)) return;

      // Jika sebelumnya tertunda saat tab hidden dan tab kini aktif, langsung tampilkan popup
      var isHidden = (typeof document !== 'undefined' && document.hidden);
      if (!isHidden && _pendingPopupDate === tToday) {
        _pendingPopupDate = '';
        showAttendanceActionPopup(tToday, { withAlarm: true });
        return;
      }

      // Cek interval 5 menit sejak alarm terakhir
      var last = lastAttSync;
      if (last && last.date === tToday && (Date.now() - (last.ts || 0)) < REMIND_INTERVAL_MS) {
        return;
      }

      // Re-verifikasi terakhir sebelum memicu notifikasi & popup
      if (isDateAttended(tToday)) return;

      var trigTs = Date.now();
      writeLastRemindState(tToday, trigTs);
      if (w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
        try {
          w.PushMgr.syncNow({ attendance: { date: tToday, attended: false, lastRemindAt: trigTs } });
        } catch (ePs3) {}
      }

      var attOpts = {
        body: 'Absensi belum diisi. Ketuk untuk memilih Masuk, Telat, atau Libur (ulang tiap 5 menit).',
        icon: 'assets/icons/icon-192.png',
        badge: 'assets/icons/icon-192.png',
        tag: 'absensi-reminder-' + tToday,
        renotify: true,
        requireInteraction: true,
        vibrate: [240, 120, 240],
        data: { view: 'workflow', kind: 'attendance', url: '/?view=workflow' }
      };
      var attOnClick = function () {
        try { window.focus(); } catch (eFoc) {}
        if (w.App && w.App.go) w.App.go('workflow');
        if (!isDateAttended(tToday)) {
          showAttendanceActionPopup(tToday, { withAlarm: true });
        }
      };

      if (w.PushMgr && typeof w.PushMgr.showLocalNotification === 'function') {
        closeAttendanceNotif();
        w.PushMgr.showLocalNotification('⏰ Alarm Pengingat Absensi (09:00 WIB)', attOpts, attOnClick)
          .then(function (nObj) {
            if (nObj && typeof nObj.close === 'function') _activeNotif = nObj;
          });
      } else {
        try {
          if (typeof window !== 'undefined' && 'Notification' in window) {
            if (Notification.permission === 'default') {
              Notification.requestPermission();
            } else if (Notification.permission === 'granted') {
              closeAttendanceNotif();
              var notif = new Notification('⏰ Alarm Pengingat Absensi (09:00 WIB)', attOpts);
              _activeNotif = notif;
              notif.onclick = function () {
                attOnClick();
                try { notif.close(); } catch (eCl) {}
                if (_activeNotif === notif) _activeNotif = null;
              };
            }
          }
        } catch (eNotif) {}
      }

      // Jika tab aktif, langsung tampilkan pop-up + bunyikan alarm; jika hidden tandai pending & bunyikan alarm
      if (!isHidden) {
        _pendingPopupDate = '';
        showAttendanceActionPopup(tToday, { withAlarm: true });
      } else if (!isDateAttended(tToday)) {
        _pendingPopupDate = tToday;
        startAttendanceAlarmSound();
      }
    }

    _checkReminderFn = checkReminderSchedule;

    function scheduleNext9AmCheck() {
      if (_nineAmTimer) clearTimeout(_nineAmTimer);
      _nineAmTimer = setTimeout(function () {
        checkReminderSchedule();
        scheduleNext9AmCheck();
      }, msUntilNext9AmWib());
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) setTimeout(checkReminderSchedule, 350);
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', checkReminderSchedule);
      window.addEventListener('storage', function (e) {
        if (e && e.key && e.key.indexOf(STORAGE_PREFIX) === 0) {
          reloadFromStorage();
          checkReminderSchedule();
        }
      });
    }

    // Cek segera setelah app siap, jadwalkan tepat 09:00 WIB, dan pantau tiap 15 detik (termasuk saat tab di latar)
    setTimeout(checkReminderSchedule, 1000);
    scheduleNext9AmCheck();
    setInterval(checkReminderSchedule, 15000);
  }

  function setWorkflowTab(tabId) {
    if (tabId === 'notes') tabId = 'noted';
    if (tabId !== 'absensi' && tabId !== 'payroll' && tabId !== 'noted') tabId = 'absensi';
    $$('.wf-tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.wftab === tabId);
    });
    var paneAbsensi = $('#wfPane-absensi');
    var panePayroll = $('#wfPane-payroll');
    var paneNotes = $('#wfPane-notes');
    if (paneAbsensi) paneAbsensi.classList.toggle('active', tabId === 'absensi');
    if (panePayroll) panePayroll.classList.toggle('active', tabId === 'payroll');
    if (paneNotes) paneNotes.classList.toggle('active', tabId === 'noted');
    if (tabId === 'payroll' && curMonth) {
      syncFormInputsFromState();
      renderPayrollSlip(calculateSummary());
      renderMapsMetaUI();
    }
    if ((tabId === 'absensi' || tabId === 'payroll') && w.Sync && typeof w.Sync.pullWorkflow === 'function') {
      try { w.Sync.pullWorkflow(true); } catch (eWfTabPull) {}
    }
    if (tabId === 'noted' && w.NotesUI && w.NotesUI.render) {
      w.NotesUI.render();
    }
  }

  w.WorkflowUI = {
    init: init,
    render: renderAll,
    setTab: setWorkflowTab,
    calculateSummary: calculateSummary,
    sendLink: sendAttendanceLink,
    applyAttendance: applyAttendance,
    applyWifiCheckin: applyWifiCheckin,
    openWifiModal: openWifiModal,
    closeWifiModal: closeWifiModal,
    openAttendancePopup: showAttendanceActionPopup,
    isQuickCardVisible: isQuickCardVisible,
    checkReminder: function () { if (_checkReminderFn) _checkReminderFn(); },
    stopAlarm: stopAttendanceAlarmSound,
    exportAll: exportAllWorkflow,
    reloadFromStorage: reloadFromStorage,
    _ujiLokasi: { jarakMeter: jarakMeter, dalamRadiusToko: dalamRadiusToko, radiusM: TOKO_RADIUS_M }
  };

})(window);
