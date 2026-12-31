/* =========================================================
   target-financial.js — UI Sistem Target Tertutup (Closed-Loop)
   Terintegrasi di Cashflow Alima -> Lainnya -> Alat -> Target Financial
   - Sinkron langsung dengan transaksi aktif Cashflow Alima (Store.Tx)
   - Pembukuan target & konfigurasi tersimpan di Store.TargetConfig (ikut sync cloud)
   - Simulasi Auto-Sweep, Buffer Pajak/Servis, & Rebalance Defisit non-destruktif
   ========================================================= */
(function (w) {
  'use strict';

  var S = w.Store;
  var E = w.TargetEngine;
  var TG = w.TG;

  var state = {
    activeTab: 'beranda', // 'beranda' | 'alokasi' | 'target' | 'riwayat' | 'profil'
    selectedYM: (S && S.todayStr) ? S.todayStr().slice(0, 7) : new Date().toISOString().slice(0, 7),
    searchOpen: false,
    searchQuery: '',
    historyFilter: 'all', // 'all' | 'in' | 'out'
    forecastDays: 30 // 30 | 90
  };

  function hostEl() { return document.getElementById('view-target'); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function rp(n) {
    var v = Math.round(Number(n) || 0);
    return (v < 0 ? '-Rp ' : 'Rp ') + Math.abs(v).toLocaleString('id-ID');
  }

  function rpCompact(n) {
    var v = Math.round(Number(n) || 0);
    var abs = Math.abs(v);
    var prefix = v < 0 ? '-Rp ' : 'Rp ';
    if (abs >= 1000000) {
      var jt = (abs / 1000000);
      return prefix + (jt % 1 === 0 ? jt.toFixed(0) : jt.toFixed(1).replace('.', ',')) + 'jt';
    }
    if (abs >= 1000) return prefix + Math.round(abs / 1000) + 'rb';
    return prefix + abs.toLocaleString('id-ID');
  }

  function fmtMonth(ym) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return 'Tanpa Tenggat';
    if (S && S.monthLabel) return S.monthLabel(ym);
    return ym;
  }

  function fmtShortMonth(ym) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return 'Fleksibel';
    var d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1));
    if (isNaN(d)) return ym;
    return d.toLocaleDateString('id-ID', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  }

  function toast(msg, kind) {
    if (w.App && typeof w.App.toast === 'function') w.App.toast(msg, 2400, kind);
  }

  function getReport() {
    var txs = (S && S.Tx && S.Tx.active) ? S.Tx.active() : [];
    var cfg = (S && S.TargetConfig && S.TargetConfig.get) ? S.TargetConfig.get() : {};
    var today = (S && S.todayStr) ? S.todayStr() : new Date().toISOString().slice(0, 10);
    return E.analyze(txs, cfg, state.selectedYM, today);
  }

  function toneColor(colorName) {
    var map = {
      cyan: '#0ea5e9',
      violet: '#8b5cf6',
      emerald: '#10b981',
      amber: '#f59e0b',
      sky: '#38bdf8'
    };
    return map[colorName] || '#8b5cf6';
  }

  /* ---------------- Render Header & Shell ---------------- */
  function renderHeader(rep) {
    var activeAlertsCount = rep.alerts.length;
    var initials = String(rep.ownerName || 'TA').trim().split(/\s+/).map(function (p) { return p[0] || ''; }).join('').slice(0, 2).toUpperCase() || 'TA';

    return '' +
      '<header class="tf-header">' +
        '<div class="tf-header-top">' +
          '<button type="button" class="tf-icon-btn" id="tfBtnBack" aria-label="Kembali ke Lainnya" title="Kembali ke Lainnya">' +
            '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>' +
          '</button>' +
          '<div class="tf-profile-greet">' +
            '<div class="tf-avatar" aria-hidden="true">' + esc(initials) + '</div>' +
            '<div class="tf-greet-text">' +
              '<h1>Halo, ' + esc(rep.ownerName) + '</h1>' +
              '<span>Sistem Target Tertutup (Closed-Loop)</span>' +
            '</div>' +
          '</div>' +
          '<div class="tf-header-actions">' +
            '<button type="button" class="tf-icon-btn tf-notif-btn" id="tfBtnAlerts" aria-label="Peringatan Sistem" title="Peringatan & Simulasi">' +
              '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>' +
              (activeAlertsCount > 0 ? '<span class="tf-alert-badge">' + activeAlertsCount + '</span>' : '') +
            '</button>' +
            '<button type="button" class="tf-icon-btn' + (state.searchOpen ? ' active' : '') + '" id="tfBtnSearchToggle" aria-label="Cari Transaksi" title="Cari Transaksi">' +
              '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="tf-period-bar">' +
          '<div class="tf-month-nav">' +
            '<button type="button" class="tf-month-step" id="tfPrevMonth" aria-label="Bulan sebelumnya">‹</button>' +
            '<strong class="tf-month-label">' + esc(fmtMonth(rep.selectedYM)) + '</strong>' +
            '<button type="button" class="tf-month-step" id="tfNextMonth" aria-label="Bulan berikutnya">›</button>' +
          '</div>' +
          '<div class="tf-period-meta">' +
            '<span>Masuk ' + rp(rep.month.income.total) + '</span>' +
            '<span aria-hidden="true">·</span>' +
            '<span>Sisa ' + rep.month.daysInfo.remainingDays + ' hari</span>' +
          '</div>' +
        '</div>' +
        (state.searchOpen
          ? '<div class="tf-search-row">' +
              '<input type="search" id="tfSearchInput" class="tf-search-input" value="' + esc(state.searchQuery) + '" placeholder="Cari transaksi, pos, atau subkategori...">' +
              (state.searchQuery ? '<button type="button" class="tf-search-clear" id="tfSearchClear">✕</button>' : '') +
            '</div>'
          : '') +
      '</header>';
  }


  /* ---------------- Forecast 30/90 Hari + Tanggal Boncos ---------------- */
  function readPayrollByMonth() {
    var out = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('calm_workflow_payroll_') === 0) {
          var ym = k.slice('calm_workflow_payroll_'.length);
          if (/^\d{4}-\d{2}$/.test(ym)) out[ym] = JSON.parse(localStorage.getItem(k) || 'null');
        }
      }
    } catch (e) {}
    return out;
  }
  function fmtDateId(ds) {
    if (!ds) return '—';
    var a = ds.split('-');
    var d = new Date(Date.UTC(+a[0], +a[1] - 1, +a[2]));
    return d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  function renderForecastCard() {
    if (!E || typeof E.forecast !== 'function') return '';
    var txs = (S && S.Tx && S.Tx.active) ? S.Tx.active() : [];
    var cfg = (S && S.TargetConfig && S.TargetConfig.get) ? S.TargetConfig.get() : {};
    var today = (S && S.todayStr) ? S.todayStr() : new Date().toISOString().slice(0, 10);
    var f = E.forecast(txs, { todayStr: today, horizonDays: state.forecastDays, config: cfg, payrollByMonth: readPayrollByMonth() });

    // Grafik garis saldo + lantai aman + garis nol
    var W = 320, H = 96, PAD = 6;
    var vals = f.series.map(function (x) { return x.balance; }).concat([f.floor, 0]);
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi === lo) hi = lo + 1;
    function X(i) { return (PAD + i * (W - 2 * PAD) / Math.max(1, f.series.length - 1)).toFixed(1); }
    function Y(v) { return (H - PAD - (v - lo) * (H - 2 * PAD) / (hi - lo)).toFixed(1); }
    var pts = f.series.map(function (x, i) { return X(i) + ',' + Y(x.balance); }).join(' ');
    var breachIdx = f.floorBreachDate ? f.series.findIndex(function (x) { return x.date === f.floorBreachDate; }) : -1;
    var chart = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;display:block;" role="img" aria-label="Grafik forecast saldo">' +
      '<line x1="' + PAD + '" y1="' + Y(f.floor) + '" x2="' + (W - PAD) + '" y2="' + Y(f.floor) + '" stroke="#f59e0b" stroke-width="1" stroke-dasharray="4 3"/>' +
      '<line x1="' + PAD + '" y1="' + Y(0) + '" x2="' + (W - PAD) + '" y2="' + Y(0) + '" stroke="#ef4444" stroke-width="1" stroke-dasharray="2 3"/>' +
      '<polyline points="' + pts + '" fill="none" stroke="#8b5cf6" stroke-width="2.2" stroke-linejoin="round"/>' +
      (breachIdx > 0 ? '<circle cx="' + X(breachIdx) + '" cy="' + Y(f.series[breachIdx].balance) + '" r="3.5" fill="#ef4444"/>' : '') +
      '</svg>' +
      '<div class="tf-inline-subs" style="justify-content:space-between;"><span>' + esc(fmtDateId(f.todayStr)) + '</span>' +
      '<span style="color:#f59e0b;">- - Lantai aman ' + rpCompact(f.floor) + '</span>' +
      '<span>' + esc(fmtDateId(f.series[f.series.length - 1].date)) + '</span></div>';

    function stat(label, value, tone) {
      return '<div class="tf-card tf-mini-bucket"><strong>' + label + '</strong>' +
        '<div class="tf-mini-val tf-nums' + (tone ? ' tf-tone-' + tone : '') + '">' + value + '</div></div>';
    }
    var floorTxt = f.floorBreachDate
      ? (f.floorBreachDate === f.todayStr ? 'Sudah di bawah lantai' : fmtDateId(f.floorBreachDate))
      : 'Aman ' + f.horizonDays + ' hari';
    var zeroTxt = f.zeroBreachDate
      ? (f.zeroBreachDate === f.todayStr ? 'Saldo tercatat minus' : fmtDateId(f.zeroBreachDate))
      : 'Tidak boncos';
    var evHtml = f.events.slice(0, 6).map(function (ev) {
      return '<div class="tf-inline-subs" style="justify-content:space-between;">' +
        '<span>' + esc(fmtDateId(ev.date)) + ' · ' + esc(ev.label) + '</span>' +
        '<span class="tf-nums" style="color:' + (ev.amount >= 0 ? '#10b981' : '#ef4444') + ';">' +
        (ev.amount >= 0 ? '+' : '−') + rp(Math.abs(ev.amount)).replace('-', '') + '</span></div>';
    }).join('');

    return '' +
      '<section class="tf-section">' +
        '<div class="tf-sec-head"><div>' +
          '<h2>Forecast ' + f.horizonDays + ' Hari &amp; Tanggal Boncos</h2>' +
          '<p class="tf-sec-sub">Saldo per hari · Payroll, sekolah, popok/susu, bon &amp; rata-rata variabel 3 bulan · Baca-saja</p>' +
        '</div>' +
        '<div style="display:flex;gap:6px;">' +
          [30, 90].map(function (d) {
            return '<button type="button" class="tf-mini-btn' + (state.forecastDays === d ? ' tf-mini-primary' : '') +
              '" data-tf-forecast="' + d + '">' + d + ' hari</button>';
          }).join('') +
        '</div></div>' +
        '<div class="tf-stack"><div class="tf-card">' + chart +
          '<div class="tf-split-2" style="margin-top:10px;">' +
            stat('Saldo tercatat hari ini', rp(f.startBalance), f.startBalance < 0 ? 'danger' : 'ok') +
            stat('Saldo akhir ' + f.horizonDays + ' hari', rp(f.endBalance), f.endBalance < f.floor ? 'danger' : 'ok') +
            stat('Tembus lantai aman', esc(floorTxt), f.floorBreachDate ? 'danger' : 'ok') +
            stat('Tanggal boncos (saldo &lt; 0)', esc(zeroTxt), f.zeroBreachDate ? 'danger' : 'ok') +
          '</div>' +
          '<div class="tf-bucket-foot" style="margin-top:8px;">Titik terendah ' + rp(f.minBalance) + ' pada ' + esc(fmtDateId(f.minDate)) +
            ' · Masuk forecast ' + rpCompact(f.totalIn) + ' · Keluar ' + rpCompact(f.totalOut) + '</div>' +
          (evHtml ? '<div style="margin-top:8px;display:grid;gap:4px;">' + evHtml + '</div>' : '') +
          '<p class="tf-note-p" style="margin-top:8px;">Asumsi: gajian tgl 5 dari payroll bulan sebelumnya' +
            (f.lastPayroll ? ' (terakhir ' + esc(f.lastPayroll.ym) + ' bersih ' + rp(f.lastPayroll.net) + ')' : ' (belum ada data payroll, pakai rata-rata gaji tercatat)') +
            ', sekolah ' + rpCompact(f.sekolah) + ' tgl 7, popok/susu ' + rpCompact(f.popokSusu) + '/bln mingguan, ' +
            'pemasukan berulang non-gaji ' + rpCompact(f.recurringIn) + '/bln, variabel ' + rpCompact(f.variabelPerDay) + '/hari. ' +
            'Perkiraan dari data tercatat, bukan mutasi saldo.</p>' +
        '</div></div>' +
      '</section>';
  }

  /* ---------------- Tab 1: Beranda ---------------- */
  function renderBeranda(rep) {
    var m = rep.month;
    var inc = m.income;
    var b = m.buckets;
    var r = rep.ratios;
    var activeHimaTarget = rep.targets.filter(function (t) { return t.isActiveHimaReceiver; })[0];
    var activeHimaName = activeHimaTarget ? activeHimaTarget.name : 'Pendidikan Anak';

    // 1. Arus Masuk & Routing Otomatis (Berdasarkan All Pemasukan)
    var splitLabel = r.harian + '/' + r.anak + '/' + r.support + '/' + r.takTerduga + '/' + r.darurat + '%';
    var incomeHtml = '' +
      '<section class="tf-section">' +
        '<div class="tf-sec-head">' +
          '<div>' +
            '<h2>Arus Masuk &amp; Routing Otomatis</h2>' +
            '<p class="tf-sec-sub">Sinkron Cashflow Alima · Routing Berdasarkan All Pemasukan</p>' +
          '</div>' +
        '</div>' +
        '<div class="tf-stack">' +
          '<div class="tf-card tf-route-card">' +
            '<div class="tf-route-main">' +
              '<div class="tf-route-title">' +
                '<strong>All Pemasukan (Total Masuk)</strong>' +
                '<span class="tf-inline-amt tf-in">' + rp(inc.total) + '</span>' +
              '</div>' +
              '<div class="tf-inline-subs">' +
                '<span>Ali: ' + rpCompact(inc.ali) + '</span>' +
                '<span aria-hidden="true">·</span>' +
                '<span>Hima: ' + rpCompact(inc.hima) + '</span>' +
                '<span aria-hidden="true">·</span>' +
                '<span>Rejeki: ' + rpCompact(inc.rejeki) + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="tf-route-arrow tf-arrow-violet">→ Auto-Split Baku (' + splitLabel + ')</div>' +
          '</div>' +

          '<div class="tf-card tf-route-card">' +
            '<div class="tf-route-main">' +
              '<div class="tf-route-title">' +
                '<strong>Income Ali</strong>' +
                '<span class="tf-inline-amt tf-in">' + rp(inc.ali) + '</span>' +
              '</div>' +
              '<div class="tf-inline-subs">' +
                '<span>Gaji Intika: ' + rpCompact(inc.aliSubs['Gaji Intika'] || 0) + '</span>' +
                '<span aria-hidden="true">·</span>' +
                '<span>Service HP: ' + rpCompact(inc.aliSubs['Service HP'] || 0) + '</span>' +
                '<span aria-hidden="true">·</span>' +
                '<span>Jastip: ' + rpCompact(inc.aliSubs['Jastip'] || 0) + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="tf-route-arrow tf-arrow-cyan">→ Gabung All Pemasukan (' + splitLabel + ')</div>' +
          '</div>' +

          '<div class="tf-card tf-route-card">' +
            '<div class="tf-route-main">' +
              '<div class="tf-route-title">' +
                '<strong>Income Hima</strong>' +
                '<span class="tf-inline-amt tf-in">' + rp(inc.hima) + '</span>' +
              '</div>' +
              '<div class="tf-inline-subs">' +
                '<span>Riasan: ' + rpCompact(inc.himaSubs['Riasan'] || 0) + '</span>' +
                '<span aria-hidden="true">·</span>' +
                '<span>Roncelia: ' + rpCompact(inc.himaSubs['Roncelia'] || 0) + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="tf-route-arrow tf-arrow-cyan">→ Gabung All Pemasukan (' + splitLabel + ')</div>' +
          '</div>' +

          '<div class="tf-card tf-route-card">' +
            '<div class="tf-route-main">' +
              '<div class="tf-route-title">' +
                '<strong>Rejeki Tak Terduga</strong>' +
                '<span class="tf-inline-amt tf-in">' + rp(inc.rejeki) + '</span>' +
              '</div>' +
              '<div class="tf-inline-subs">' +
                '<span>Input Langsung (Wajib Keterangan)</span>' +
              '</div>' +
            '</div>' +
            '<div class="tf-route-arrow tf-arrow-amber">→ Gabung All Pemasukan (' + splitLabel + ')</div>' +
          '</div>' +
        '</div>' +
      '</section>';

    // 2. Pos Pengeluaran & Sub-Kategori Terkunci
    var harianBarW = Math.min(100, b.harian.pct);
    var anakBarW = Math.min(100, b.anak.pct);
    var supportBarW = Math.min(100, b.support.pct);

    var bucketsHtml = '' +
      '<section class="tf-section">' +
        '<div class="tf-sec-head">' +
          '<div>' +
            '<h2>Pos Pengeluaran &amp; Sub-Kategori Terkunci</h2>' +
            '<p class="tf-sec-sub">100% Terdistribusi · Pagar Pengaman Anti-Bocor Aktif</p>' +
          '</div>' +
        '</div>' +
        '<div class="tf-stack">' +
          // Out Harian (60%)
          '<div class="tf-card tf-bucket-card">' +
            '<div class="tf-bucket-head">' +
              '<strong>Out Harian (' + b.harian.ratio + '%)</strong>' +
              '<span class="tf-nums">' + rp(b.harian.spent) + ' / ' + rp(b.harian.allocated) + ' (' + b.harian.pct + '%)</span>' +
            '</div>' +
            '<div class="tf-inline-subs">' +
              '<span>Out Ali: ' + rpCompact(b.harian.subs['Out Ali'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Out Hima: ' + rpCompact(b.harian.subs['Out Hima'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Keluarga: ' + rpCompact(b.harian.subs['Keluarga'] || 0) + '</span>' +
            '</div>' +
            '<div class="tf-prog-track"><div class="tf-prog-fill tf-fill-violet' + (b.harian.isOverMonth ? ' tf-fill-danger' : '') + '" style="width:' + harianBarW + '%"></div></div>' +
            '<div class="tf-bucket-foot tf-tone-' + b.harian.tone + '">' +
              '<span>Limit Harian: ' + rp(b.harian.dailyLimitToday) + '/hari</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>' + esc(b.harian.statusText) + '</span>' +
            '</div>' +
          '</div>' +

          // Kebutuhan Anak (15%)
          '<div class="tf-card tf-bucket-card">' +
            '<div class="tf-bucket-head">' +
              '<strong>Kebutuhan Anak (' + b.anak.ratio + '%)</strong>' +
              '<span class="tf-nums">' + rp(b.anak.spent) + ' / ' + rp(b.anak.allocated) + ' (' + b.anak.pct + '%)</span>' +
            '</div>' +
            '<div class="tf-inline-subs">' +
              '<span>Daffa: ' + rpCompact(b.anak.subs['Daffa'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Vino: ' + rpCompact(b.anak.subs['Vino'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Theo: ' + rpCompact(b.anak.subs['Theo'] || 0) + '</span>' +
            '</div>' +
            '<div class="tf-prog-track"><div class="tf-prog-fill tf-fill-amber" style="width:' + anakBarW + '%"></div></div>' +
            '<div class="tf-bucket-foot">' +
              '<span>Simulasi Auto-Sweep → ' + esc(activeHimaName) + ': ' + rp(b.anak.autoSweepSim) + '</span>' +
            '</div>' +
          '</div>' +

          // Support Bulanan (15%)
          '<div class="tf-card tf-bucket-card">' +
            '<div class="tf-bucket-head">' +
              '<strong>Support Bulanan (' + b.support.ratio + '%)</strong>' +
              '<span class="tf-nums">' + rp(b.support.spent) + ' / ' + rp(b.support.allocated) + ' (' + b.support.pct + '%)</span>' +
            '</div>' +
            '<div class="tf-inline-subs tf-wrap-subs">' +
              '<span>Belanja Dapur: ' + rpCompact(b.support.subs['Belanja Dapur'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Pajak: ' + rpCompact(b.support.subs['Pajak'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Bensin: ' + rpCompact(b.support.subs['Bensin'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Kesehatan: ' + rpCompact(b.support.subs['Kesehatan'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Servis Motor: ' + rpCompact(b.support.subs['Servis Motor'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Token Listrik: ' + rpCompact(b.support.subs['Token Listrik'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Wifi/Kuota: ' + rpCompact(b.support.subs['Wifi/Kuota'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Galon: ' + rpCompact(b.support.subs['Galon'] || 0) + '</span>' +
              '<span aria-hidden="true">·</span>' +
              '<span>Gas: ' + rpCompact(b.support.subs['Gas'] || 0) + '</span>' +
            '</div>' +
            '<div class="tf-prog-track"><div class="tf-prog-fill tf-fill-sky" style="width:' + supportBarW + '%"></div></div>' +
            '<div class="tf-bucket-foot">' +
              '<span>Buffer Pajak/Servis (' + b.support.annualReservePct + '%): ' + rp(b.support.annualHold) + '</span>' +
            '</div>' +
          '</div>' +

          // Out Tak Terduga (5%) & Kas Wajib (10%: Darurat 5% + Sedekah 5%)
          '<div class="tf-split-2">' +
            '<div class="tf-card tf-mini-bucket">' +
              '<strong>Out Tak Terduga (' + b.takTerduga.ratio + '%)</strong>' +
              '<div class="tf-mini-val tf-nums">' + rp(b.takTerduga.remaining) + '</div>' +
              '<div class="tf-inline-subs">Pagu ' + rpCompact(b.takTerduga.allocated) + ' · Terpakai ' + rpCompact(b.takTerduga.spent) + '</div>' +
            '</div>' +
            '<div class="tf-card tf-mini-bucket">' +
              '<strong>Kas Wajib (' + b.kasWajib.ratio + '%)</strong>' +
              '<div class="tf-mini-val tf-nums tf-ok">' + rp(b.kasWajib.totalLockedThisMonth) + '</div>' +
              '<div class="tf-inline-subs">Darurat ' + b.kasWajib.daruratRatio + '%: ' + rpCompact(b.kasWajib.daruratAmount) + ' · Sedekah ' + b.kasWajib.sedekahRatio + '%: ' + rpCompact(b.kasWajib.sedekahAmount) + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</section>';

    // 3. Target Aktif & Simulasi Auto-Rebalance
    var targetsHtml = rep.targets.map(function (t) {
      var barColor = toneColor(t.color);
      var metaLine = [];
      if (t.thisMonthFlow > 0) metaLine.push('Bulan ini: +' + rp(t.thisMonthFlow));
      else if (t.monthlyPlan > 0) metaLine.push('Rencana: ' + rp(t.monthlyPlan) + '/bln');
      if (t.estMonthsLeft === 0) metaLine.push('Target Tercapai');
      else if (t.estMonthsLeft != null) metaLine.push('Estimasi ' + t.estMonthsLeft + ' bulan');
      if (t.deadlineYM) metaLine.push('Target: ' + fmtShortMonth(t.deadlineYM));
      metaLine.push('Status: ' + t.statusText);

      var simBanner = '';
      if (t.isActiveHimaReceiver && rep.simulations.prevDeficitAmount > 0) {
        simBanner = '<div class="tf-sim-notice tf-sim-warn">' +
          'Simulasi Defisit Bulan Lalu: -' + rpCompact(rep.simulations.prevDeficitAmount) +
          ' → Proyeksi penutupan dari sisa Out Harian (' + rpCompact(rep.simulations.coveredByHarian) +
          ') &amp; Out Tak Terduga (' + rpCompact(rep.simulations.coveredByTakTerduga) + ') tanpa mutasi saldo.' +
        '</div>';
      } else if (t.sweepSimBonus > 0) {
        simBanner = '<div class="tf-sim-notice tf-sim-info">' +
          'Simulasi Auto-Sweep Kebutuhan Anak: +' + rp(t.sweepSimBonus) +
          ' → Proyeksi total ' + rp(t.simulatedTotalWithSweep) + ' (hanya simulasi).' +
        '</div>';
      }

      return '' +
        '<div class="tf-card tf-target-card" data-tf-gotarget="' + esc(t.id) + '">' +
          '<div class="tf-target-top">' +
            '<div class="tf-target-id">' +
              '<span class="tf-target-ico" style="background:' + barColor + '20;color:' + barColor + ';">' + esc(t.icon) + '</span>' +
              '<div>' +
                '<div class="tf-target-name">' + esc(t.name) +
                  (t.isDarurat ? ' <span class="tf-rec-tag">· ' + b.kasWajib.daruratRatio + '% Kas Wajib</span>' : '') +
                  (t.isActiveHimaReceiver ? ' <span class="tf-rec-tag">· Target Prioritas</span>' : '') +
                '</div>' +
                '<div class="tf-target-amt tf-nums"><b>' + rp(t.savedAmount) + '</b> <span>/ ' + rp(t.targetAmount) + '</span></div>' +
              '</div>' +
            '</div>' +
            '<div class="tf-target-pct tf-nums">' + t.pct + '% Terkumpul</div>' +
          '</div>' +
          '<div class="tf-prog-track"><div class="tf-prog-fill" style="width:' + t.pct + '%;background:' + barColor + ';"></div></div>' +
          simBanner +
          '<div class="tf-bucket-foot tf-tone-' + t.statusTone + '">' + metaLine.join(' · ') + '</div>' +
        '</div>';
    }).join('');

    // 4. Saran Sistem Closed-Loop (Read-Only Advisory)
    var advisories = [];
    if (b.harian.isOverMonth) {
      advisories.push('Pos Out Harian melampaui pagu ' + b.harian.ratio + '% (' + rp(b.harian.spent) + ' / ' + rp(b.harian.allocated) + '). Disarankan menahan pengeluaran harian hingga awal bulan depan tanpa menyentuh pos Anak atau Kas Wajib.');
    } else if (b.harian.isOverToday) {
      advisories.push('Belanja Out Harian hari ini melampaui limit (' + rp(b.harian.todaySpent) + ' > ' + rp(b.harian.dailyLimitToday) + '). Disarankan menjaga belanja besok maksimal ' + rp(b.harian.tomorrowLimit) + '/hari agar tetap seimbang.');
    } else if (b.harian.allocated > 0) {
      advisories.push('Pagar Out Harian aman: jatah belanja hari ini maksimal ' + rp(b.harian.dailyLimitToday) + '/hari.');
    }
    if (b.kasWajib.totalLockedThisMonth > 0) {
      advisories.push('Kas Wajib (' + b.kasWajib.ratio + '% dari All Pemasukan) sebesar ' + rp(b.kasWajib.totalLockedThisMonth) + ' terbagi otomatis menjadi Dana Darurat ' + rp(b.kasWajib.daruratAmount) + ' (' + b.kasWajib.daruratRatio + '%) dan Kas Sedekah ' + rp(b.kasWajib.sedekahAmount) + ' (' + b.kasWajib.sedekahRatio + '%).');
    }
    if (b.anak.autoSweepSim > 0) {
      advisories.push('Terdapat sisa operasional Kebutuhan Anak ' + rp(b.anak.autoSweepSim) + ' yang berpotensi mempercepat target ' + esc(activeHimaName) + '.');
    }
    if (b.support.allocated > 0 && b.support.annualReservePct > 0) {
      advisories.push('Sisihkan/jaga minimal ' + rp(b.support.annualHold) + ' dari pos Support Bulanan untuk cadangan tahunan Pajak & Servis Motor.');
    }
    if (!advisories.length) {
      advisories.push('Catat pemasukan & pengeluaran melalui menu utama Cashflow Alima agar sistem dapat menghitung alokasi dan memberi saran target otomatis.');
    }

    var adviceHtml = '' +
      '<div class="tf-card">' +
        '<div class="tf-sec-head tight"><div><h2>Saran Sistem Closed-Loop</h2><p class="tf-sec-sub">Baca-saja · Pengambilan data otomatis dari Cashflow Alima</p></div></div>' +
        advisories.map(function (txt) {
          return '<p class="tf-note-p">• ' + txt + '</p>';
        }).join('') +
        '<div class="tf-bucket-foot" style="margin-top:8px;">Satu pintu pencatatan transaksi hanya lewat menu Cashflow Alima.</div>' +
      '</div>';

    return '' +
      '<div class="tf-grid-main">' +
        '<div class="tf-col">' + renderForecastCard() + incomeHtml + bucketsHtml + '</div>' +
        '<div class="tf-col">' +
          '<section class="tf-section">' +
            '<div class="tf-sec-head">' +
              '<div>' +
                '<h2>Target Aktif &amp; Simulasi Rebalance</h2>' +
                '<p class="tf-sec-sub">Pembukuan Target Terpisah · Simulasi Non-Destruktif</p>' +
              '</div>' +
              '<button type="button" class="tf-link-btn" data-tftab-jump="target">Kelola Target ›</button>' +
            '</div>' +
            '<div class="tf-stack">' + targetsHtml + '</div>' +
          '</section>' +
          adviceHtml +
        '</div>' +
      '</div>';
  }

  /* ---------------- Tab 2: Alokasi ---------------- */
  function renderAlokasi(rep) {
    var m = rep.month;
    var b = m.buckets;
    var sim = rep.simulations;
    var activeHimaTarget = rep.targets.filter(function (t) { return t.isActiveHimaReceiver; })[0];

    var dateEntries = Object.keys(b.harian.byDate || {}).sort().reverse().slice(0, 7);
    var dailyRows = dateEntries.length
      ? dateEntries.map(function (dt) {
          var amt = b.harian.byDate[dt] || 0;
          var label = (S && S.dayLabel) ? S.dayLabel(dt) : dt;
          return '<div class="tf-kv-row"><span>' + esc(label) + '</span><strong class="tf-nums">' + rp(amt) + '</strong></div>';
        }).join('')
      : '<div class="tf-empty-mini">Belum ada pengeluaran Out Harian pada bulan ini.</div>';

    return '' +
      '<div class="tf-stack">' +
        // 1. Pagar Pengaman Harian
        '<div class="tf-card">' +
          '<div class="tf-sec-head tight"><div><h2>Pagar Pengaman Out Harian (' + b.harian.ratio + '%)</h2><p class="tf-sec-sub">Anti-Bocor Transaksi Mikro · Out Ali, Out Hima, Keluarga</p></div></div>' +
          '<div class="tf-kpi-strip">' +
            '<div class="tf-kpi-cell"><span>Limit Hari Ini</span><strong class="tf-nums">' + rp(b.harian.dailyLimitToday) + '</strong></div>' +
            '<div class="tf-kpi-cell"><span>Terpakai Hari Ini</span><strong class="tf-nums ' + (b.harian.isOverToday ? 'tf-danger' : 'tf-ok') + '">' + rp(b.harian.todaySpent) + '</strong></div>' +
            '<div class="tf-kpi-cell"><span>Proyeksi Limit Besok</span><strong class="tf-nums">' + rp(b.harian.tomorrowLimit) + '</strong></div>' +
          '</div>' +
          (b.harian.isOverToday
            ? '<div class="tf-sim-notice tf-sim-warn">Pengeluaran hari ini melampaui limit sebesar ' + rp(b.harian.overTodayAmount) + '. Jatah besok menyusut otomatis tanpa mengambil pos Anak atau Kas Wajib.</div>'
            : '<div class="tf-sim-notice tf-sim-ok">Status: ' + esc(b.harian.statusText) + '. Sisa saldo bulan berjalan: ' + rp(b.harian.remaining) + '.</div>') +
          '<div class="tf-subhead">Rincian Per Sub-Kategori</div>' +
          '<div class="tf-kv-row"><span>Out Ali</span><strong class="tf-nums">' + rp(b.harian.subs['Out Ali'] || 0) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Out Hima</span><strong class="tf-nums">' + rp(b.harian.subs['Out Hima'] || 0) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Keluarga</span><strong class="tf-nums">' + rp(b.harian.subs['Keluarga'] || 0) + '</strong></div>' +
          '<div class="tf-subhead">7 Hari Terakhir Terpakai</div>' +
          dailyRows +
        '</div>' +

        // 2. Kebutuhan Anak & Simulasi Auto-Sweep
        '<div class="tf-card">' +
          '<div class="tf-sec-head tight"><div><h2>Pos Kebutuhan Anak (' + b.anak.ratio + '%) &amp; Simulasi Auto-Sweep</h2><p class="tf-sec-sub">Memisahkan biaya rutin Daffa, Vino, Theo dengan setoran pendidikan</p></div></div>' +
          '<div class="tf-kpi-strip">' +
            '<div class="tf-kpi-cell"><span>Pagu Operasional</span><strong class="tf-nums">' + rp(b.anak.allocated) + '</strong></div>' +
            '<div class="tf-kpi-cell"><span>Terpakai Anak</span><strong class="tf-nums">' + rp(b.anak.spent) + '</strong></div>' +
            '<div class="tf-kpi-cell"><span>Simulasi Sweep</span><strong class="tf-nums tf-ok">' + rp(b.anak.autoSweepSim) + '</strong></div>' +
          '</div>' +
          '<div class="tf-kv-row"><span>Daffa</span><strong class="tf-nums">' + rp(b.anak.subs['Daffa'] || 0) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Vino</span><strong class="tf-nums">' + rp(b.anak.subs['Vino'] || 0) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Theo</span><strong class="tf-nums">' + rp(b.anak.subs['Theo'] || 0) + '</strong></div>' +
          '<div class="tf-sim-notice tf-sim-info">Simulasi Akhir Bulan: sisa operasional Rp ' + E.fmtNum(b.anak.autoSweepSim) +
          ' (akumulasi lintas bulan: ' + rp(sim.cumAnakSweepSim) + ') diproyeksikan masuk ke ' +
          esc(activeHimaTarget ? activeHimaTarget.name : 'Pendidikan Anak') + ' tanpa memindahkan saldo Cashflow Alima.</div>' +
        '</div>' +

        // 3. Support Bulanan, Bemper Tak Terduga, & Kas Wajib 10%
        '<div class="tf-card">' +
          '<div class="tf-sec-head tight"><div><h2>Support Bulanan (' + b.support.ratio + '%), Bemper (' + b.takTerduga.ratio + '%), &amp; Kas Wajib (' + b.kasWajib.ratio + '%)</h2><p class="tf-sec-sub">Penahan tagihan tahunan Pajak/Servis &amp; pengaman Kas Wajib (Darurat + Sedekah)</p></div></div>' +
          '<div class="tf-kpi-strip">' +
            '<div class="tf-kpi-cell"><span>Pagu Bulanan</span><strong class="tf-nums">' + rp(b.support.allocated) + '</strong></div>' +
            '<div class="tf-kpi-cell"><span>Tahan Buffer (' + b.support.annualReservePct + '%)</span><strong class="tf-nums tf-cyan">' + rp(b.support.annualHold) + '</strong></div>' +
            '<div class="tf-kpi-cell"><span>Kas Wajib (' + b.kasWajib.ratio + '%)</span><strong class="tf-nums tf-ok">' + rp(b.kasWajib.totalLockedThisMonth) + '</strong></div>' +
          '</div>' +
          '<div class="tf-kv-row"><span>Tagihan Tahunan (Pajak &amp; Servis Motor)</span><strong class="tf-nums">' + rp(b.support.annualSpent) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Tagihan Rutin (Belanja Dapur, Bensin, Kesehatan, Listrik, Wifi/Kuota, Galon, Gas)</span><strong class="tf-nums">' + rp(b.support.routineSpent) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Bemper Out Tak Terduga (' + b.takTerduga.ratio + '%)</span><strong class="tf-nums ' + (b.takTerduga.bumperOverflow > 0 ? 'tf-danger' : 'tf-ok') + '">' + rp(b.takTerduga.spent) + ' / ' + rp(b.takTerduga.allocated) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Kas Wajib — Dana Darurat (' + b.kasWajib.daruratRatio + '%)</span><strong class="tf-nums tf-cyan">' + rp(b.kasWajib.daruratAmount) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Kas Wajib — Kas Sedekah (' + b.kasWajib.sedekahRatio + '%)</span><strong class="tf-nums tf-ok">' + rp(b.kasWajib.sedekahAmount) + '</strong></div>' +
        '</div>' +
      '</div>';
  }

  /* ---------------- Tab 3: Target ---------------- */
  function renderTargetTab(rep) {
    var goalOptions = rep.targets.filter(function (t) { return !t.isDarurat; });
    var selectorBtns = goalOptions.map(function (t) {
      return '<button type="button" class="tf-seg-chip' + (t.isActiveHimaReceiver ? ' active' : '') + '" data-tf-sethima="' + esc(t.id) + '">' +
        esc(t.icon + ' ' + t.name) + '</button>';
    }).join('');

    var cards = rep.targets.map(function (t) {
      var barColor = toneColor(t.color);
      return '' +
        '<div class="tf-card tf-target-card">' +
          '<div class="tf-target-top">' +
            '<div class="tf-target-id">' +
              '<span class="tf-target-ico" style="background:' + barColor + '20;color:' + barColor + ';">' + esc(t.icon) + '</span>' +
              '<div>' +
                '<div class="tf-target-name">' + esc(t.name) + '</div>' +
                '<div class="tf-target-amt tf-nums"><b>' + rp(t.savedAmount) + '</b> <span>/ ' + rp(t.targetAmount) + '</span></div>' +
              '</div>' +
            '</div>' +
            '<div class="tf-target-acts">' +
              '<button type="button" class="tf-mini-btn" data-tf-edittarget="' + esc(t.id) + '">Edit</button>' +
              (!t.lockedCore ? '<button type="button" class="tf-mini-btn tf-mini-danger" data-tf-deltarget="' + esc(t.id) + '">Hapus</button>' : '') +
            '</div>' +
          '</div>' +
          '<div class="tf-prog-track"><div class="tf-prog-fill" style="width:' + t.pct + '%;background:' + barColor + ';"></div></div>' +
          '<div class="tf-kv-row"><span>Saldo Awal Disetel</span><strong class="tf-nums">' + rp(t.baseSaved) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Setoran Masuk Otomatis (Akumulasi)</span><strong class="tf-nums tf-ok">+' + rp(t.routedFlow) + '</strong></div>' +
          '<div class="tf-kv-row"><span>Kekurangan Target</span><strong class="tf-nums">' + rp(t.remainingToGoal) + '</strong></div>' +
          (t.sweepSimBonus > 0
            ? '<div class="tf-sim-notice tf-sim-info">Simulasi Auto-Sweep Kebutuhan Anak (+' + rp(t.sweepSimBonus) + ') → Proyeksi: ' + rp(t.simulatedTotalWithSweep) + '</div>'
            : '') +
          '<div class="tf-bucket-foot tf-tone-' + t.statusTone + '">' +
            '<span>' + t.pct + '% Terkumpul</span>' +
            '<span aria-hidden="true">·</span>' +
            '<span>' + (t.deadlineYM ? 'Target ' + fmtShortMonth(t.deadlineYM) : 'Tanpa Tenggat') + '</span>' +
            '<span aria-hidden="true">·</span>' +
            '<span>' + esc(t.statusText) + '</span>' +
          '</div>' +
        '</div>';
    }).join('');

    return '' +
      '<div class="tf-stack">' +
        '<div class="tf-card">' +
          '<div class="tf-sec-head tight"><div><h2>Target Prioritas Utama (Simulasi Auto-Sweep)</h2><p class="tf-sec-sub">Pilih satu target tujuan untuk simulasi percepatan dari sisa pos operasional</p></div></div>' +
          '<div class="tf-chip-wrap">' + selectorBtns + '</div>' +
        '</div>' +
        '<div class="tf-sec-head">' +
          '<div><h2>Daftar Target Finansial</h2><p class="tf-sec-sub">Ubah nominal, saldo awal, tenggat, atau tambah target baru</p></div>' +
          '<button type="button" class="tf-mini-btn tf-mini-primary" id="tfBtnNewTarget">+ Target Baru</button>' +
        '</div>' +
        cards +
      '</div>';
  }

  /* ---------------- Tab 4: Riwayat ---------------- */
  function renderRiwayat(rep) {
    var q = String(state.searchQuery || '').toLowerCase().trim();
    var list = rep.history.filter(function (item) {
      if (state.historyFilter !== 'all' && item.type !== state.historyFilter) return false;
      if (!q) return true;
      var hay = [item.group, item.sub, item.note, item.routingTag, item.date].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });

    var rows = list.length
      ? list.map(function (item) {
          var sign = item.type === 'in' ? '+' : '−';
          var cls = item.type === 'in' ? 'tf-in' : 'tf-danger';
          var label = item.sub ? (item.group + ' · ' + item.sub) : item.group;
          return '' +
            '<button type="button" class="tf-tx-row" data-tf-txid="' + esc(item.id) + '">' +
              '<div class="tf-tx-left">' +
                '<div class="tf-tx-title">' + esc(label) + '</div>' +
                '<div class="tf-tx-meta">' + esc(item.date) + ' · ' + esc(item.routingTag) + '</div>' +
                (item.note ? '<div class="tf-tx-note">' + esc(item.note) + '</div>' : '') +
              '</div>' +
              '<div class="tf-tx-amt tf-nums ' + cls + '">' + sign + rp(item.amount).replace('-', '') + '</div>' +
            '</button>';
        }).join('')
      : '<div class="tf-card tf-empty-card"><strong>Tidak ada transaksi yang cocok</strong><p>Catat transaksi melalui menu utama Cashflow Alima, lalu lihat analisis &amp; saran di sini.</p></div>';

    return '' +
      '<div class="tf-stack">' +
        '<div class="tf-filter-row">' +
          '<div class="tf-seg-bar">' +
            '<button type="button" class="tf-seg-btn' + (state.historyFilter === 'all' ? ' active' : '') + '" data-tf-hfilter="all">Semua</button>' +
            '<button type="button" class="tf-seg-btn' + (state.historyFilter === 'in' ? ' active' : '') + '" data-tf-hfilter="in">Masuk</button>' +
            '<button type="button" class="tf-seg-btn' + (state.historyFilter === 'out' ? ' active' : '') + '" data-tf-hfilter="out">Keluar</button>' +
          '</div>' +
          '<span class="tf-sec-sub">' + list.length + ' transaksi · Baca-saja</span>' +
        '</div>' +
        '<div class="tf-card tf-tx-list">' + rows + '</div>' +
      '</div>';
  }

  /* ---------------- Tab 5: Profil ---------------- */
  function renderProfil(rep) {
    var r = rep.ratios;
    return '' +
      '<div class="tf-stack">' +
        '<div class="tf-card">' +
          '<div class="tf-sec-head tight"><div><h2>Pengaturan Sistem Closed-Loop</h2><p class="tf-sec-sub">Konfigurasi disinkronkan ke cloud tanpa mengubah aturan Dana Bank</p></div></div>' +
          '<div class="tf-form-grid">' +
            '<label class="tf-fld"><span>Nama Pemilik (Sapaan)</span><input type="text" id="tfProfName" maxlength="40" value="' + esc(rep.ownerName) + '"></label>' +
            '<label class="tf-fld"><span>Buffer Tahunan Support Bulanan (%)</span><input type="number" id="tfProfReserve" min="0" max="80" value="' + rep.reservePct + '"></label>' +
          '</div>' +
          '<div class="tf-subhead">Porsi Auto-Split All Pemasukan (Total harus 100%)</div>' +
          '<div class="tf-ratio-grid">' +
            '<label class="tf-fld"><span>Out Harian</span><input type="number" id="tfRatioHarian" min="0" max="100" value="' + r.harian + '"></label>' +
            '<label class="tf-fld"><span>Kebutuhan Anak</span><input type="number" id="tfRatioAnak" min="0" max="100" value="' + r.anak + '"></label>' +
            '<label class="tf-fld"><span>Support Bulanan</span><input type="number" id="tfRatioSupport" min="0" max="100" value="' + r.support + '"></label>' +
            '<label class="tf-fld"><span>Tak Terduga</span><input type="number" id="tfRatioTakTerduga" min="0" max="100" value="' + r.takTerduga + '"></label>' +
            '<label class="tf-fld"><span>Kas Wajib (Darurat + Sedekah)</span><input type="number" id="tfRatioDarurat" min="0" max="100" value="' + r.darurat + '"></label>' +
          '</div>' +
          '<button type="button" class="tf-cta-btn" id="tfBtnSaveProfile" style="margin-top:12px;">Simpan Pengaturan</button>' +
        '</div>' +

        '<div class="tf-card">' +
          '<div class="tf-sec-head tight"><div><h2>Integrasi &amp; Keamanan Data</h2><p class="tf-sec-sub">Cashflow Alima &amp; Dana Bank tetap terjaga</p></div></div>' +
          '<p class="tf-note-p">1. Target Financial bersifat baca-saja (read-only): hanya mengambil bahan transaksi dari Cashflow Alima untuk memberi analisis &amp; saran. Satu-satunya jalur catat transaksi ada di Cashflow Alima.</p>' +
          '<p class="tf-note-p">2. Saldo target menggunakan pembukuan khusus Target Financial sehingga aturan Dana Bank (5% Kas Darurat &amp; 5% Kas Sedekah) dan semua alur Cashflow Alima tetap utuh.</p>' +
          '<p class="tf-note-p">3. Auto-Sweep Kebutuhan Anak &amp; Penutupan Defisit tampil sebagai simulasi tanpa memindahkan saldo riil.</p>' +
          '<div class="tf-split-2" style="margin-top:12px;">' +
            '<button type="button" class="tf-mini-btn" id="tfBtnResetDefault">Reset Aturan Bawaan</button>' +
            '<button type="button" class="tf-mini-btn tf-mini-primary" id="tfBtnReturnAlima">Kembali ke Alima</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  /* ---------------- Bottom Navigation ---------------- */
  function renderBottomNav() {
    var tabs = [
      { id: 'beranda', label: 'Beranda', ico: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>' },
      { id: 'alokasi', label: 'Alokasi', ico: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>' },
      { id: 'target',  label: 'Target',  ico: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>' },
      { id: 'riwayat', label: 'Riwayat', ico: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>' },
      { id: 'profil',  label: 'Profil',  ico: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>' }
    ];
    return '<nav class="tf-bottom-nav" aria-label="Navigasi Target Financial">' +
      tabs.map(function (t) {
        return '<button type="button" class="tf-nav-btn' + (state.activeTab === t.id ? ' active' : '') + '" data-tftab="' + t.id + '">' +
          t.ico + '<span>' + t.label + '</span></button>';
      }).join('') +
    '</nav>';
  }

  /* ---------------- Modals / Sheets ---------------- */
  function openAlertsSheet() {
    var rep = getReport();
    var body = rep.alerts.length
      ? rep.alerts.map(function (a) {
          return '<div class="tf-alert-item tf-tone-' + a.tone + '">' +
            '<strong>' + esc(a.title) + '</strong>' +
            '<p>' + esc(a.detail) + '</p>' +
          '</div>';
        }).join('')
      : '<div class="tf-empty-mini">Semua batas pengeluaran aman. Tidak ada peringatan aktif.</div>';

    if (w.App && w.App.sheet) {
      w.App.sheet('Peringatan & Simulasi Closed-Loop', '<div class="tf-sheet-alerts">' + body + '</div>');
    }
  }

  function openReadOnlyTxSheet(txId) {
    if (!w.App || typeof w.App.sheet !== 'function') return;
    var rep = getReport();
    var item = rep.history.filter(function (x) { return x.id === txId; })[0];
    if (!item) return;
    var r = rep.ratios;
    var activeHima = rep.targets.filter(function (t) { return t.isActiveHimaReceiver; })[0];
    var activeHimaName = activeHima ? activeHima.name : 'Pendidikan Anak';
    var splitDetail = '';

    if (item.type === 'in') {
      var kasWajibAmt = Math.round(item.amount * r.darurat / 100);
      var daruratPart = Math.round(kasWajibAmt / 2);
      var sedekahPart = Math.max(0, kasWajibAmt - daruratPart);
      var halfPct = Math.round((r.darurat / 2) * 10) / 10;
      var otherHalfPct = Math.round((r.darurat - halfPct) * 10) / 10;
      splitDetail =
        '<div class="tf-qtx-preview" style="margin-top:10px;">' +
          '<b>Saran Distribusi Auto-Split All Pemasukan:</b><br>' +
          '· Out Harian (' + r.harian + '%): ' + rp(item.amount * r.harian / 100) + '<br>' +
          '· Kebutuhan Anak (' + r.anak + '%): ' + rp(item.amount * r.anak / 100) + '<br>' +
          '· Support Bulanan (' + r.support + '%): ' + rp(item.amount * r.support / 100) + '<br>' +
          '· Out Tak Terduga (' + r.takTerduga + '%): ' + rp(item.amount * r.takTerduga / 100) + '<br>' +
          '· Kas Wajib (' + r.darurat + '%): ' + rp(kasWajibAmt) + ' (Darurat ' + halfPct + '%: ' + rp(daruratPart) + ' + Sedekah ' + otherHalfPct + '%: ' + rp(sedekahPart) + ')' +
        '</div>';
    } else {
      splitDetail =
        '<div class="tf-qtx-preview" style="margin-top:10px;">' +
          '<b>Dampak Pos Closed-Loop:</b> Mengurangi alokasi <b>' + esc(item.routingTag) + '</b>.' +
        '</div>';
    }

    var html = '' +
      '<div>' +
        '<div class="item"><div class="item-body">' +
          '<div class="item-title">' + esc(item.sub ? (item.group + ' · ' + item.sub) : item.group) + '</div>' +
          '<div class="item-sub"><span>' + esc(item.date) + '</span>' + (item.note ? ' · <span>' + esc(item.note) + '</span>' : '') + '</div>' +
        '</div><div class="item-amt ' + (item.type === 'in' ? 'amt-in' : 'amt-out') + '">' +
          (item.type === 'in' ? '+' : '−') + rp(item.amount).replace('-', '') +
        '</div></div>' +
        splitDetail +
        '<p class="muted xs" style="margin:10px 0 0;">Tampilan baca-saja. Untuk mengubah atau menghapus transaksi, buka melalui Riwayat Cashflow Alima.</p>' +
      '</div>';

    w.App.sheet('Detail & Saran Closed-Loop (Baca-Saja)', html);
  }

  function openTargetModal(targetId) {
    if (!w.App || typeof w.App.sheet !== 'function' || !S || !S.TargetConfig) return;
    var cfg = S.TargetConfig.get();
    var existing = targetId ? cfg.targets.filter(function (t) { return t.id === targetId; })[0] : null;
    var title = existing ? ('Edit Target: ' + existing.name) : 'Tambah Target Finansial Baru';

    var colors = [
      { id: 'violet', label: 'Ungu' },
      { id: 'cyan', label: 'Biru Cyan' },
      { id: 'emerald', label: 'Hijau Emerald' },
      { id: 'amber', label: 'Emas Amber' },
      { id: 'sky', label: 'Biru Langit' }
    ];

    var html = '' +
      '<div class="tf-target-form">' +
        '<div class="field-row">' +
          '<div class="field" style="max-width:76px;"><span class="lbl">Ikon</span><input type="text" id="tfTgtIcon" maxlength="4" value="' + esc(existing ? existing.icon : '🎯') + '"></div>' +
          '<div class="field grow"><span class="lbl">Nama Target</span><input type="text" id="tfTgtName" maxlength="60" value="' + esc(existing ? existing.name : '') + '" placeholder="Mis. Beli Motor / Dana Usaha"></div>' +
        '</div>' +
        '<div class="field-row">' +
          '<div class="field"><span class="lbl">Target Nominal (Rp)</span><input type="number" id="tfTgtGoal" min="0" step="50000" value="' + esc(existing ? existing.targetAmount : 10000000) + '"></div>' +
          '<div class="field"><span class="lbl">Saldo Awal Saat Ini (Rp)</span><input type="number" id="tfTgtBase" min="0" step="50000" value="' + esc(existing ? existing.baseSaved : 0) + '"></div>' +
        '</div>' +
        '<div class="field-row">' +
          '<div class="field"><span class="lbl">Rencana Setoran / Bln</span><input type="number" id="tfTgtPlan" min="0" step="50000" value="' + esc(existing ? existing.monthlyPlan : 1000000) + '"></div>' +
          '<div class="field"><span class="lbl">Tenggat (Bulan/Tahun)</span><input type="month" id="tfTgtDeadline" value="' + esc(existing ? existing.deadlineYM : '') + '"></div>' +
        '</div>' +
        '<div class="field"><span class="lbl">Warna Progres</span><select id="tfTgtColor">' +
          colors.map(function (c) {
            return '<option value="' + c.id + '"' + ((existing ? existing.color : 'violet') === c.id ? ' selected' : '') + '>' + c.label + '</option>';
          }).join('') +
        '</select></div>' +
        '<button type="button" class="btn primary block" id="tfTgtSave" style="margin-top:12px;">Simpan Target</button>' +
      '</div>';

    w.App.sheet(title, html, function (wrap) {
      wrap.querySelector('#tfTgtSave').addEventListener('click', function () {
        var name = wrap.querySelector('#tfTgtName').value.trim();
        if (!name) { toast('Nama target wajib diisi'); return; }
        S.TargetConfig.upsertTarget({
          id: existing ? existing.id : null,
          icon: wrap.querySelector('#tfTgtIcon').value.trim() || '🎯',
          name: name,
          targetAmount: Math.max(0, Math.round(Number(wrap.querySelector('#tfTgtGoal').value) || 0)),
          baseSaved: Math.max(0, Math.round(Number(wrap.querySelector('#tfTgtBase').value) || 0)),
          monthlyPlan: Math.max(0, Math.round(Number(wrap.querySelector('#tfTgtPlan').value) || 0)),
          deadlineYM: wrap.querySelector('#tfTgtDeadline').value || '',
          color: wrap.querySelector('#tfTgtColor').value || 'violet'
        });
        w.App.closeSheet();
        if (TG && TG.haptic) TG.haptic('success');
        render();
        toast(existing ? 'Target diperbarui' : 'Target baru ditambahkan', 'ok');
      });
    });
  }

  /* ---------------- Main Render & Event Wiring ---------------- */
  function render() {
    var host = hostEl();
    if (!host) return;
    var rep = getReport();
    var bodyHtml = '';
    if (state.activeTab === 'alokasi') bodyHtml = renderAlokasi(rep);
    else if (state.activeTab === 'target') bodyHtml = renderTargetTab(rep);
    else if (state.activeTab === 'riwayat') bodyHtml = renderRiwayat(rep);
    else if (state.activeTab === 'profil') bodyHtml = renderProfil(rep);
    else bodyHtml = renderBeranda(rep);

    host.innerHTML =
      renderHeader(rep) +
      '<main class="tf-main">' + bodyHtml + '</main>' +
      renderBottomNav();
  }

  function wireEvents() {
    var host = hostEl();
    if (!host || host.dataset.tfWired) return;
    host.dataset.tfWired = '1';

    host.addEventListener('click', function (e) {
      var target = e.target;

      // Back to Alima -> Lainnya
      if (target.closest('#tfBtnBack') || target.closest('#tfBtnReturnAlima')) {
        if (w.App && w.App.go) w.App.go('more');
        return;
      }

      // Month switcher
      if (target.closest('#tfPrevMonth')) {
        state.selectedYM = E.shiftYM(state.selectedYM, -1);
        render();
        return;
      }
      if (target.closest('#tfNextMonth')) {
        state.selectedYM = E.shiftYM(state.selectedYM, 1);
        render();
        return;
      }

      var fcBtn = target.closest('[data-tf-forecast]');
      if (fcBtn) {
        state.forecastDays = parseInt(fcBtn.dataset.tfForecast, 10) === 90 ? 90 : 30;
        render();
        return;
      }

      // Alerts modal & Search toggle
      if (target.closest('#tfBtnAlerts')) {
        openAlertsSheet();
        return;
      }
      if (target.closest('#tfBtnSearchToggle')) {
        state.searchOpen = !state.searchOpen;
        if (!state.searchOpen) state.searchQuery = '';
        render();
        if (state.searchOpen) {
          var inp = document.getElementById('tfSearchInput');
          if (inp) inp.focus();
        }
        return;
      }
      if (target.closest('#tfSearchClear')) {
        state.searchQuery = '';
        render();
        return;
      }

      // Bottom tab switcher & jump links
      var tabBtn = target.closest('[data-tftab]');
      if (tabBtn) {
        state.activeTab = tabBtn.dataset.tftab;
        render();
        var mainAfterTab = host.querySelector('.tf-main');
        if (mainAfterTab) mainAfterTab.scrollTop = 0;
        return;
      }
      var jumpBtn = target.closest('[data-tftab-jump]');
      if (jumpBtn) {
        state.activeTab = jumpBtn.dataset.tftabJump;
        render();
        var mainAfterJump = host.querySelector('.tf-main');
        if (mainAfterJump) mainAfterJump.scrollTop = 0;
        return;
      }

      // Set Active Priority Target
      var himaBtn = target.closest('[data-tf-sethima]');
      if (himaBtn && S && S.TargetConfig) {
        S.TargetConfig.setActiveHima(himaBtn.dataset.tfSethima);
        if (TG && TG.haptic) TG.haptic('success');
        render();
        toast('Target prioritas utama diperbarui', 'ok');
        return;
      }

      // Target CRUD
      if (target.closest('#tfBtnNewTarget')) {
        openTargetModal(null);
        return;
      }
      var editTgt = target.closest('[data-tf-edittarget]');
      if (editTgt) {
        openTargetModal(editTgt.dataset.tfEdittarget);
        return;
      }
      var delTgt = target.closest('[data-tf-deltarget]');
      if (delTgt && S && S.TargetConfig) {
        var idToDel = delTgt.dataset.tfDeltarget;
        var res = S.TargetConfig.removeTarget(idToDel);
        if (!res.ok) toast(res.msg);
        else {
          render();
          toast('Target dihapus', 'ok');
        }
        return;
      }
      var goTargetCard = target.closest('[data-tf-gotarget]');
      if (goTargetCard) {
        openTargetModal(goTargetCard.dataset.tfGotarget);
        return;
      }

      // History filter
      var hfBtn = target.closest('[data-tf-hfilter]');
      if (hfBtn) {
        state.historyFilter = hfBtn.dataset.tfHfilter;
        render();
        return;
      }
      var txRow = target.closest('[data-tf-txid]');
      if (txRow) {
        openReadOnlyTxSheet(txRow.dataset.tfTxid);
        return;
      }

      // Profil Save & Reset
      if (target.closest('#tfBtnSaveProfile') && S && S.TargetConfig) {
        var ownerName = (document.getElementById('tfProfName') || {}).value || 'Tuan Ali';
        var reservePct = Number((document.getElementById('tfProfReserve') || {}).value || 25);
        var rH = Number((document.getElementById('tfRatioHarian') || {}).value || 0);
        var rA = Number((document.getElementById('tfRatioAnak') || {}).value || 0);
        var rS = Number((document.getElementById('tfRatioSupport') || {}).value || 0);
        var rT = Number((document.getElementById('tfRatioTakTerduga') || {}).value || 0);
        var rD = Number((document.getElementById('tfRatioDarurat') || {}).value || 0);
        var totalRatio = rH + rA + rS + rT + rD;
        if (totalRatio !== 100) {
          toast('Total persentase auto-split harus tepat 100% (saat ini ' + totalRatio + '%)');
          return;
        }
        S.TargetConfig.save({
          ownerName: ownerName.trim() || 'Tuan Ali',
          annualSupportReservePct: Math.max(0, Math.min(80, Math.round(reservePct))),
          splitRatios: { harian: rH, anak: rA, support: rS, takTerduga: rT, darurat: rD }
        });
        if (TG && TG.haptic) TG.haptic('success');
        render();
        toast('Pengaturan Target Financial disimpan', 'ok');
        return;
      }

      if (target.closest('#tfBtnResetDefault') && w.App && w.App.sheet) {
        w.App.sheet('Reset Aturan Bawaan?', '' +
          '<p class="muted" style="margin-top:0;">Kembalikan rasio auto-split All Pemasukan (55/15/15/5/10% dengan Kas Wajib Darurat 5% + Sedekah 5%), buffer tahunan 25%, dan target bawaan? Transaksi Cashflow Alima tidak akan tersentuh.</p>' +
          '<div class="row-2" style="margin-top:14px;">' +
            '<button type="button" class="btn ghost" data-close>Batal</button>' +
            '<button type="button" class="btn danger" id="tfConfirmReset">Ya, Reset</button>' +
          '</div>', function (wrap) {
            wrap.querySelector('#tfConfirmReset').addEventListener('click', function () {
              S.TargetConfig.reset();
              w.App.closeSheet();
              render();
              toast('Aturan Target Financial dikembalikan ke bawaan', 'ok');
            });
          });
        return;
      }
    });

    host.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'tfSearchInput') {
        state.searchQuery = e.target.value || '';
        if (state.activeTab !== 'riwayat') {
          state.activeTab = 'riwayat';
        }
        var activeElId = e.target.id;
        var pos = e.target.selectionStart || 0;
        render();
        var nextInp = document.getElementById(activeElId);
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(pos, pos); } catch (err) {}
        }
      }
    });
  }

  function init() {
    wireEvents();
  }

  function onShow() {
    wireEvents();
    render();
  }

  w.TargetUI = {
    init: init,
    onShow: onShow,
    render: render,
    _state: state
  };
})(window);
