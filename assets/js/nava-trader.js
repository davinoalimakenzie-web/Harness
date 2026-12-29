/* =========================================================
   nava-trader.js - Antarmuka NAVA TRADER PRO (mobile-first)

   AI Stock Analyzer & Risk Engine BEI:
     - IHSG + Market Regime 4 status + Watchlist
     - 7 AI Signals (BUY/ACCUMULATION/HOLD/WAIT/REDUCE/SELL/AVOID) + DATA_BLOCKED
     - 9-Pillar Adaptive Scoring dengan re-weight jujur
     - Early Breakout Detection & Relative Strength (vs IHSG & Sektor)
     - Configurable Risk Engine & Position Sizing BEI
     - Backtest interaktif V1 vs V2 berbasis OHLCV asli
     - Paper trading & strategi (perubahan wajib lewat persetujuan)

   TIDAK ADA transaksi otomatis. Hanya analisis & rekomendasi.
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return w.document.querySelector(s); };
  var C = function () { return w.NavaTraderCore; };
  var Q = function () { return w.NavaTraderQuote; };
  var F = function () { return w.NavaTraderFund; };
  var K = function () { return w.NavaKesegaran || null; };

  function tandaiPaper() {
    try {
      var q = Q(), c = C();
      if (!q || !q.hargaLive || !c || !c.paperMark || !c.paperSummary) return;
      var ringkas = c.paperSummary();
      var peta = {};
      (ringkas.posisi || []).forEach(function (pos) {
        var live = q.hargaLive(pos.kode);
        if (live && !live.signalBlocked && typeof live.harga === 'number') {
          peta[pos.kode] = live.harga;
        }
      });
      if (Object.keys(peta).length) c.paperMark(peta);
    } catch (x) {
      if (w.console) console.warn('nava-trader: paperMark gagal', x);
    }
  }

  var M = {
    view: 'home',
    pasar: null,
    hasil: null,
    meta: null,
    cari: '',
    filter: 'Semua',
    muat: false,
    galat: null,
    detail: null,
    btKode: null,
    btSL: 5,
    btTP: 10,
    btModal: null,
    btRiskPct: null,
    btFeeBeli: null,
    btFeeJual: null,
    btPajakJual: null,
    btSlip: null,
    btLotSize: null,
    bt: null,
    btTab: 'v2'
  };

  var AI_SIGNALS = ['BUY', 'ACCUMULATION', 'HOLD', 'WAIT', 'REDUCE', 'SELL', 'AVOID'];
  var FILTER_LIST = ['Semua', 'Early Breakout', 'BUY', 'ACCUMULATION', 'HOLD', 'WAIT', 'REDUCE', 'SELL', 'AVOID', 'DATA_BLOCKED'];

  /* ---------------------------------------------------------
     FORMAT & UTIL
     --------------------------------------------------------- */

  function rp(n) {
    var v = Number(n);
    if (!isFinite(v)) return '-';
    var neg = v < 0;
    return (neg ? '-Rp' : 'Rp') + Math.round(Math.abs(v)).toLocaleString('id-ID');
  }

  function angka(n, d) {
    var v = Number(n);
    if (!isFinite(v)) return '-';
    return v.toFixed(d === undefined ? 2 : d);
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (w.App && w.App.toast) w.App.toast(msg, 2600);
  }

  function signalClass(sig) {
    var s = String(sig || 'WAIT').toUpperCase();
    return 'nt-sig-' + s;
  }

  function verdictClass(v) {
    return v === 'Beli' ? 'nt-buy' : v === 'Jual' ? 'nt-sell' :
           v === 'Tunggu' ? 'nt-wait' : 'nt-none';
  }

  function regimeClass(reg) {
    var r = String(reg || '').toLowerCase();
    if (r === 'bullish') return 'nt-reg-bull';
    if (r === 'bearish') return 'nt-reg-bear';
    if (r.indexOf('volatility') >= 0) return 'nt-reg-vol';
    return 'nt-reg-side';
  }

  function badgeDataType(dt) {
    if (Q() && Q().badgeLive) return Q().badgeLive(dt);
    var up = String(dt || 'DATA UNAVAILABLE').toUpperCase();
    var cls = up === 'REAL-TIME' ? 'nt-rt'
      : up === 'DELAYED' ? 'nt-rt-delayed'
      : up === 'EOD' ? 'nt-rt-eod'
      : up.indexOf('STALE') >= 0 ? 'nt-rt-stale'
      : 'nt-rt-unavail';
    return '<span class="nt-rbadge ' + cls + '">' + esc(up) + '</span>';
  }

  function formatObjVal(v, suffix) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'object') {
      if (v.rata !== undefined && v.rata !== null) {
        var nInfo = (v.jumlah !== undefined && v.jumlah !== null) ? ' (n=' + v.jumlah + ')' : '';
        return String(v.rata) + (suffix || '') + nInfo;
      }
      if (v.harga !== undefined && v.harga !== null) {
        var chg = (typeof v.chg === 'number' && isFinite(v.chg))
          ? ' (' + (v.chg >= 0 ? '+' : '') + v.chg.toFixed(2) + '%)'
          : '';
        return Number(v.harga).toLocaleString('id-ID') + chg;
      }
      if (v.label) return String(v.label);
      if (v.value !== undefined && v.value !== null) return String(v.value) + (suffix || '');
      try {
        var parts = [];
        Object.keys(v).forEach(function (k) {
          if (v[k] !== null && v[k] !== undefined && typeof v[k] !== 'object') {
            parts.push(k + ': ' + v[k]);
          }
        });
        return parts.length ? parts.join(', ') : null;
      } catch (_e) {
        return null;
      }
    }
    return String(v);
  }

  function updateTagline() {
    var el = $('#ntTagline');
    if (!el) return;
    var meta = M.meta || {};
    var dt = meta.dataType || (meta.sumber && meta.sumber.jenis) || 'EOD';
    var blocked = Boolean(meta.signalBlocked);
    var text = blocked
      ? ('PERINGATAN: ' + dt + ' — sinyal aksi baru diblokir. Tanpa transaksi otomatis.')
      : ('Data pasar BEI (' + dt + ' · tervalidasi). Tanpa transaksi otomatis.');
    el.textContent = text;
    el.classList.toggle('is-warn', blocked || dt === 'DATA STALE' || dt === 'DATA UNAVAILABLE');
  }

  /* ---------------------------------------------------------
     MUAT DATA PASAR
     --------------------------------------------------------- */

  var DATA_URL = 'data/market.json';
  var KODE_PASAR = ['BBCA','BBRI','BMRI','BBTN','TLKM','ASII','ANTM','ADRO','KLBF','PGAS',
    'SMGR','UNVR','ICBP','INDF','TPIA','GOTO','MDKA','BRMS','AMRT','BJBR'];

  function fetchJson(url, timeoutMs) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 20000) : null;
    return w.fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        if (timer) clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (teks) {
        try { return JSON.parse(teks); }
        catch (e) { throw new Error('respons bukan JSON'); }
      })
      .catch(function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  function serverlessAktif() {
    try {
      var wa = w.Telegram && w.Telegram.WebApp;
      return !!(wa && wa.initData && wa.Serverless && typeof wa.Serverless.call === 'function');
    } catch (e) { return false; }
  }

  function panggilEndpoint(nama) {
    return new Promise(function (selesai, gagal) {
      var beres = false;
      var timer = setTimeout(function () {
        if (!beres) { beres = true; gagal(new Error('endpoint ' + nama + ' timeout')); }
      }, 45000);
      try {
        w.Telegram.WebApp.Serverless.call(nama, {}, function (err, hasil) {
          if (beres) return;
          beres = true; clearTimeout(timer);
          if (err) gagal(new Error((err && err.message) || ('endpoint ' + nama + ' gagal')));
          else selesai(hasil || {});
        });
      } catch (e) { if (!beres) { beres = true; clearTimeout(timer); gagal(e); } }
    });
  }

  // Bar ringkas [tgl,open,high,low,close,volume] -> objek bar aplikasi.
  function barDariRingkas(daftar) {
    return (daftar || []).map(function (b) {
      return { tgl: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] || 0 };
    }).filter(function (b) { return b.tgl && isFinite(b.close) && b.close > 0; });
  }

  // Tempel bar segar ke basis market.json (nama/profil/fundamental tetap dari basis),
  // lalu hitung ulang metadata kesegaran dari tanggal bar ASLI.
  function segarkanBasis(base, bars, sumberNama, gagal) {
    var json = JSON.parse(JSON.stringify(base || {}));
    json.saham = Array.isArray(json.saham) ? json.saham : [];
    var tanggal = [];
    json.saham.forEach(function (s) {
      var segar = bars && bars[s.kode];
      if (segar && segar.length) {
        s.bar = barDariRingkas(segar);
        s.diperbarui = s.bar.length ? s.bar[s.bar.length - 1].tgl : null;
        s.sumber = 'yahoo';
        s.fetchFailed = false;
      } else { s.fetchFailed = true; }
      if (s.bar && s.bar.length) tanggal.push(s.bar[s.bar.length - 1].tgl);
    });
    if (json.ihsg && bars && bars.IHSG && bars.IHSG.length) {
      json.ihsg.bar = barDariRingkas(bars.IHSG);
      json.ihsg.diperbarui = json.ihsg.bar[json.ihsg.bar.length - 1].tgl;
      json.ihsg.sumber = 'yahoo';
      json.ihsg.fetchFailed = false;
    }
    if (json.ihsg && json.ihsg.bar && json.ihsg.bar.length) {
      tanggal.push(json.ihsg.bar[json.ihsg.bar.length - 1].tgl);
    }
    tanggal.sort();
    var terbaru = tanggal.length ? tanggal[tanggal.length - 1] : null;
    var k = K();
    var seg = (k && k.nilai) ? k.nilai(terbaru)
      : { dataType: 'EOD', isStale: false, signalBlocked: false };
    var tertinggal = [];
    json.saham.forEach(function (s) {
      var t = s.bar && s.bar.length ? s.bar[s.bar.length - 1].tgl : null;
      if (t && terbaru && t < terbaru) {
        tertinggal.push({ kode: s.kode, tanggal: t, tertinggalDari: terbaru });
      }
    });
    json.meta = json.meta || {};
    json.meta.diambilPada = new Date().toISOString();
    json.meta.terakhirOleh = terbaru;
    json.meta.dataType = seg.dataType;
    json.meta.isStale = !!seg.isStale;
    json.meta.signalBlocked = !!seg.signalBlocked;
    json.meta.sesiTerlewat = seg.sesiTerlewat;
    json.meta.tertinggal = tertinggal;
    json.meta.gagal = gagal || [];
    json.meta.jumlahSaham = json.saham.length;
    json.meta.sumber = {
      nama: sumberNama,
      url: 'https://finance.yahoo.com',
      jenis: seg.dataType,
      catatan: 'Yahoo Finance: saat jam bursa umumnya tertunda ±10-15 menit, ' +
        'bukan feed resmi BEI dan bukan real-time tick.'
    };
    return json;
  }

  function barYahooLangsung(simbol) {
    // Jalur Ruang Muse: ruang-proxy meneruskan query1.finance.yahoo.com.
    // Di browser biasa Yahoo menolak CORS, jalur ini gagal cepat dan dilewati.
    var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
      encodeURIComponent(simbol) + '?interval=1d&range=2y';
    return fetchJson(url, 15000).then(function (json) {
      var r = json && json.chart && json.chart.result && json.chart.result[0];
      if (!r || !Array.isArray(r.timestamp)) throw new Error('Yahoo kosong');
      var q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
      var bars = [];
      for (var i = 0; i < r.timestamp.length; i++) {
        var close = q.close && q.close[i];
        if (typeof close !== 'number' || !isFinite(close) || close <= 0) continue;
        var d = new Date(r.timestamp[i] * 1000 + 7 * 3600 * 1000);
        var p2 = function (n) { return String(n).padStart(2, '0'); };
        var tgl = d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
        var num = function (v) { return (typeof v === 'number' && isFinite(v)) ? v : close; };
        var bar = [tgl, num(q.open && q.open[i]), num(q.high && q.high[i]),
          num(q.low && q.low[i]), close, Math.round((q.volume && q.volume[i]) || 0)];
        if (bars.length && bars[bars.length - 1][0] === tgl) bars[bars.length - 1] = bar;
        else bars.push(bar);
      }
      if (!bars.length) throw new Error('Yahoo tanpa bar');
      return bars;
    });
  }

  function barsYahooLangsung() {
    var target = KODE_PASAR.map(function (k) { return [k, k + '.JK']; });
    target.push(['IHSG', '^JKSE']);
    var bars = {}, gagal = [], antre = target.slice();
    function pekerja() {
      if (!antre.length) return Promise.resolve();
      var t = antre.shift();
      return barYahooLangsung(t[1])
        .then(function (b) { bars[t[0]] = b; })
        .catch(function () { gagal.push(t[0]); })
        .then(pekerja);
    }
    return Promise.all([pekerja(), pekerja(), pekerja(), pekerja(), pekerja()])
      .then(function () {
        if (!Object.keys(bars).length) throw new Error('Yahoo langsung tidak terjangkau');
        return { bars: bars, gagal: gagal };
      });
  }

  function muatPasar(force) {
    if (M.muat && !force) return;
    M.muat = true;
    M.galat = null;
    render();
    if (typeof w.fetch !== 'function') {
      M.galat = 'Browser ini tidak mendukung fetch.';
      M.muat = false;
      render();
      return;
    }
    var basisP = fetchJson(DATA_URL + '?t=' + Date.now(), 20000);
    // Urutan jalur segar: endpoint Telegram Cloud (hosting utama) ->
    // server Node /api/market (bila ada) -> Yahoo langsung (Ruang) ->
    // basis market.json apa adanya (jujur basi bila memang basi).
    var segarP;
    if (serverlessAktif()) {
      segarP = panggilEndpoint('marketData').then(function (r) {
        if (!r || !r.ok || !r.bars || !Object.keys(r.bars).length) {
          throw new Error('endpoint marketData kosong');
        }
        return basisP.then(function (base) {
          return segarkanBasis(base, r.bars,
            r.sumber || 'Yahoo Finance (endpoint Telegram Cloud)', r.gagal || []);
        });
      });
    } else {
      segarP = Promise.reject(new Error('bukan di Telegram'));
    }
    segarP = segarP.catch(function () {
      return fetchJson('/api/market?t=' + Date.now() + (force ? '&force=1' : ''), 30000)
        .then(function (json) {
          if (!json || !Array.isArray(json.saham) || !json.saham.length) {
            throw new Error('/api/market kosong');
          }
          return json;
        });
    }).catch(function () {
      return Promise.all([basisP, barsYahooLangsung()]).then(function (r) {
        return segarkanBasis(r[0], r[1].bars,
          'Yahoo Finance (chart API langsung)', r[1].gagal);
      });
    }).catch(function () { return basisP; });

    segarP
      .then(function (json) {
        M.pasar = C().muatPasar(json);
        M.meta = M.pasar.meta;
        M.hasil = C().analisaSemua(M.pasar);
        M.muat = false;
        M.terakhirMuat = Date.now();
        w._ntPasarCache = M.pasar;
        updateTagline();
        render();
        try {
          if (Q() && Q().muat) {
            Q().muat(KODE_PASAR.slice(), true, !!force).then(function () {
              if (M.pasar) M.hasil = C().analisaSemua(M.pasar);
              tandaiPaper();
              if (M.view === 'home' || M.view === 'detail') render();
            });
          }
        } catch (x) {
          if (w.console) console.warn('nava-trader: refresh quote gagal', x);
        }
      })
      .catch(function (e) {
        M.muat = false;
        M.galat = 'DATA UNAVAILABLE: ' + (e && e.message ? e.message : e);
        updateTagline();
        render();
      });
  }

  /* ---------------------------------------------------------
     RINGKASAN & FILTER
     --------------------------------------------------------- */

  function hasilTersaring() {
    var list = (M.hasil && M.hasil.hasil) || [];
    var q = M.cari.trim().toUpperCase();
    return list.filter(function (a) {
      if (M.filter === 'Early Breakout') {
        if (!a.earlyBreakout || (!a.earlyBreakout.isEarly && !a.earlyBreakout.isBreakout)) return false;
      } else if (M.filter !== 'Semua') {
        if (a.aiSignal !== M.filter && a.verdict !== M.filter) return false;
      }
      if (!q) return true;
      return (a.kode || '').toUpperCase().indexOf(q) >= 0 ||
             (a.nama || '').toUpperCase().indexOf(q) >= 0 ||
             (a.sektor || '').toUpperCase().indexOf(q) >= 0;
    });
  }

  function kartuRingkas() {
    if (M.hasil) return C().ringkasVerdict(M.hasil.hasil);
    return {
      BUY: 0, ACCUMULATION: 0, HOLD: 0, WAIT: 0,
      REDUCE: 0, SELL: 0, AVOID: 0, DATA_BLOCKED: 0
    };
  }

  function kesegaranPasar() {
    var meta = M.meta || {};
    var k = K();
    if (k && k.nilai) return k.nilai(meta.terakhirOleh);
    if (!meta.terakhirOleh) {
      return {
        status: 'tidak diketahui', dataType: 'DATA UNAVAILABLE', warna: 'bahaya',
        isStale: true, signalBlocked: true, label: 'DATA UNAVAILABLE',
        detail: 'Data pasar tidak mencantumkan tanggal terakhir.'
      };
    }
    return {
      status: 'tidak diketahui', dataType: 'EOD', warna: 'warn',
      isStale: false, signalBlocked: false, label: 'EOD · ' + meta.terakhirOleh,
      detail: 'Modul kesegaran belum termuat.'
    };
  }

  function tertinggalData() {
    return (M.meta && Array.isArray(M.meta.tertinggal)) ? M.meta.tertinggal : [];
  }

  function bannerKesegaran() {
    var seg = kesegaranPasar();
    var tert = tertinggalData();
    var blockedMeta = Boolean(M.meta && M.meta.signalBlocked);
    var perlu = blockedMeta || seg.signalBlocked || seg.status === 'terlambat' ||
      seg.status === 'tidak diketahui' || tert.length > 0;
    if (!perlu) return '';

    var h = '<div class="nt-card nt-banner-kesegaran nt-kes-' + esc(seg.warna || 'warn') + '">';
    h += '<div class="nt-card-title">Perhatian: Validitas &amp; Kesegaran Data</div>';
    if (blockedMeta || seg.signalBlocked) {
      h += '<div class="nt-note nt-err"><b>SINYAL AKSI BARU DIBLOKIR</b> — ' +
           esc(seg.detail || 'Data basi atau gagal diperbarui.') + '</div>';
    } else if (seg.status === 'terlambat' || seg.status === 'tidak diketahui') {
      h += '<div class="nt-note"><b>' + esc(seg.label) + '</b> — ' + esc(seg.detail) + '</div>';
    }
    if (tert.length) {
      var nama = tert.map(function (t) {
        return t.kode + ' (' + t.tanggal + ', tertinggal dari ' + t.tertinggalDari + ')';
      }).join(', ');
      h += '<div class="nt-note">Bar terakhir simbol berikut lebih tua: ' + esc(nama) + '.</div>';
    }
    h += '</div>';
    return h;
  }

  /* ---------------------------------------------------------
     LAYAR: BERANDA
     --------------------------------------------------------- */

  function layarHome() {
    var ih = M.hasil ? M.hasil.ihsg : null;
    var reg = (M.hasil && M.hasil.regime) || (ih && ih.regime) || null;
    var k = kartuRingkas();
    var s = C().strategiLoad();
    var meta = M.meta || {};
    var seg = kesegaranPasar();
    var dataType = meta.dataType || (meta.sumber && meta.sumber.jenis) || seg.dataType || 'EOD';

    var h = '';
    h += bannerKesegaran();

    // --- Metadata Sumber Jujur ---
    h += '<div class="nt-src">';
    h += '<div class="nt-src-row"><b>Sumber</b> ' + esc(meta.sumber ? meta.sumber.nama : 'DATA UNAVAILABLE') + '</div>';
    h += '<div class="nt-src-row"><b>Tipe Data</b> ' + badgeDataType(dataType) + '</div>';
    h += '<div class="nt-src-row"><b>Data Terakhir</b> <span class="nt-num">' + esc(meta.terakhirOleh || '-') + '</span></div>';
    h += '<div class="nt-src-row"><b>Kesegaran</b> <span class="nt-badge nt-kes-' + esc(seg.warna || 'warn') + '">' + esc(seg.label) + '</span></div>';
    if (meta.diambilPada) {
      var t = new Date(meta.diambilPada);
      h += '<div class="nt-src-row"><b>Diambil</b> ' + esc(isNaN(t) ? meta.diambilPada : t.toLocaleString('id-ID')) + '</div>';
    }
    h += '<div class="nt-src-row"><b>Jumlah Saham</b> ' + (M.pasar && M.pasar.saham ? M.pasar.saham.length : 0) + ' simbol</div>';
    h += '</div>';

    // --- IHSG & Market Regime (4 state) ---
    h += '<div class="nt-card nt-ihsg">';
    if (ih && ih.tersedia) {
      var regName = (reg && reg.regime) || ih.tren || 'Sideways';
      h += '<div class="nt-ihsg-top">';
      h += '<div><div class="nt-ihsg-label">IHSG · MARKET REGIME</div>' +
           '<div class="nt-ihsg-price nt-num">' + angka(ih.harga, 2) + '</div>' +
           '<div class="nt-ihsg-tgl">Bar terakhir ' + esc(ih.waktuData || meta.terakhirOleh || '-') + '</div></div>';
      h += '<div class="nt-ihsg-side">' +
           '<div class="nt-chg nt-num ' + (ih.chg >= 0 ? 'up' : 'down') + '">' +
           (ih.chg >= 0 ? '▲ +' : '▼ ') + angka(ih.chg, 2) + '%</div>' +
           '<div class="nt-regime-pill ' + regimeClass(regName) + '">' + esc(regName) + '</div></div>';
      h += '</div>';
      h += '<div class="nt-kv"><span>Skor Teknikal IHSG</span><b class="nt-num">' + angka(ih.skor, 1) + '</b></div>';
      h += '<div class="nt-kv"><span>RSI (14)</span><b class="nt-num">' + angka(ih.rsi14, 1) + '</b></div>';
      h += '<div class="nt-kv"><span>SMA20 / SMA50</span><b class="nt-num">' + angka(ih.sma20, 0) + ' / ' + angka(ih.sma50, 0) + '</b></div>';
      if (reg && reg.volatilitasPct !== null && reg.volatilitasPct !== undefined) {
        h += '<div class="nt-kv"><span>Volatilitas (ATR/Harga)</span><b class="nt-num">' + angka(reg.volatilitasPct, 2) + '%</b></div>';
      }
      h += '<div class="nt-note">' + esc((reg && reg.catatan) || ih.ringkasan || '') + '</div>';
      if (Q() && Q().barisLive) {
        try { h += Q().barisLive('IHSG'); } catch (_err) { /* noop */ }
      }
    } else {
      h += '<div class="nt-note">Data IHSG belum tersedia.</div>';
    }
    h += '</div>';

    // --- Status Data & Adapter Provider ---
    if (Q() && Q().panelRefresh) {
      try { h += Q().panelRefresh(codesWatchlist()); } catch (_err) { /* noop */ }
    }

    // --- Ringkasan 7 AI Signal (+ DATA_BLOCKED bila ada) ---
    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Ringkasan AI Signal</div>';
    h += '<div class="nt-sum-ai">';
    AI_SIGNALS.forEach(function (sig) {
      var active = M.filter === sig ? ' on' : '';
      h += '<button class="nt-sumcell ' + signalClass(sig) + active + '" data-nv-filter="' + esc(sig) + '">' +
           '<b class="nt-num">' + (k[sig] || 0) + '</b><span>' + esc(sig) + '</span></button>';
    });
    if ((k.DATA_BLOCKED || 0) > 0) {
      h += '<button class="nt-sumcell nt-sig-DATA_BLOCKED' + (M.filter === 'DATA_BLOCKED' ? ' on' : '') +
           '" data-nv-filter="DATA_BLOCKED"><b class="nt-num">' + k.DATA_BLOCKED + '</b><span>BLOCKED</span></button>';
    }
    h += '</div>';
    var earlyCount = ((M.hasil && M.hasil.hasil) || []).filter(function (a) {
      return a.earlyBreakout && (a.earlyBreakout.isEarly || a.earlyBreakout.isBreakout);
    }).length;
    h += '<div class="nt-note">Ketuk sinyal untuk filter. Terdeteksi <b class="nt-num">' + earlyCount +
         '</b> saham dalam radar Early Breakout / Konfirmasi.</div>';
    h += '</div>';

    // --- Strategi & Navigasi Cepat ---
    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Strategi &amp; Validasi</div>';
    h += '<div class="nt-kv"><span>Strategi Aktif</span><b>' + esc(s.nama) + ' (v' + esc(s.versi) + ')</b></div>';
    h += '<div class="nt-kv"><span>Ambang Beli / Jual</span><b class="nt-num">≥ ' + esc(s.minSkorEntry) + ' / ≤ ' + esc(s.minSkorJual) + '</b></div>';
    h += '<div class="nt-kv"><span>R/R Bersih Minimum</span><b class="nt-num">' + esc(s.rrMinimal) + 'x</b></div>';
    h += '<div class="nt-rowbtns">';
    h += '<button class="nt-b nt-b-primary" data-nv-go="backtest">Backtest V1 vs V2</button>';
    h += '<button class="nt-b nt-b-ghost" data-nv-go="paper">Paper Trading</button>';
    h += '</div>';
    h += '<div class="nt-rowbtns">';
    h += '<button class="nt-b nt-b-ghost" data-nv-go="strategi">Ubah Strategi</button>';
    h += '<button class="nt-b nt-b-ghost" data-nv-go="alert">Notifikasi Alert</button>';
    h += '</div>';
    h += '</div>';

    // --- Watchlist & Radar ---
    var list = hasilTersaring();
    h += '<div class="nt-card nt-wide nt-watch">';
    h += '<div class="nt-card-title">Watchlist &amp; Analisa AI (' + list.length + ')</div>';
    h += '<input class="nt-search" id="ntSearch" placeholder="Cari kode, nama, atau sektor..." ' +
         'value="' + esc(M.cari) + '" inputmode="search" autocomplete="off">';
    h += '<div class="nt-chips">';
    FILTER_LIST.forEach(function (v) {
      if (v === 'DATA_BLOCKED' && !(k.DATA_BLOCKED > 0) && M.filter !== 'DATA_BLOCKED') return;
      h += '<button class="nt-chip' + (M.filter === v ? ' on' : '') +
           '" data-nv-filter="' + esc(v) + '">' + esc(v === 'DATA_BLOCKED' ? 'BLOCKED' : v) + '</button>';
    });
    h += '</div>';

    if (!list.length) {
      h += '<div class="nt-empty">Tidak ada saham yang cocok dengan filter.</div>';
    } else {
      h += '<div class="nt-list">';
      list.forEach(function (a) { h += barisSaham(a); });
      h += '</div>';
    }
    h += '</div>';

    // --- Disclaimer ---
    h += '<div class="nt-card nt-disclaimer">';
    h += '<b>Penting</b>';
    h += '<p>Alat bantu riset berbasis data tervalidasi, <b>bukan nasihat keuangan</b> dan tidak menjamin profit. ' +
         'Tidak ada transaksi otomatis. Selalu verifikasi harga resmi di IDX / sekuritas Anda sebelum bertindak.</p>';
    h += '</div>';

    return h;
  }

  function barisSaham(a) {
    var sig = a.aiSignal || 'WAIT';
    var h = '';
    h += '<button class="nt-row ' + signalClass(sig) + '" data-nv-detail="' + esc(a.kode) + '">';
    h += '<div class="nt-row-left">';
    h += '<div class="nt-row-kode">' + esc(a.kode) +
         (a.watchlist ? '<span class="nt-star">★</span>' : '') +
         (a.earlyBreakout && (a.earlyBreakout.isBreakout || a.earlyBreakout.isEarly)
           ? '<span class="nt-eb-badge">' + esc(a.earlyBreakout.isBreakout ? 'BREAKOUT' : 'EARLY BO') + '</span>'
           : '') +
         '</div>';
    h += '<div class="nt-row-nama">' + esc(a.nama) +
         (a.bandaran && a.bandaran.ada
           ? (function () {
               var st = a.bandaran.status;
               var up = st.indexOf('Akumulasi') === 0;
               var dn = st.indexOf('Distribusi') === 0;
               var cls = up ? 'up' : dn ? 'down' : 'flat';
               var gl = up ? '▲' : dn ? '▼' : '■';
               var lab = st.replace('Akumulasi ', 'Ak. ').replace('Distribusi ', 'Dist. ');
               return '<span class="nt-bmini ' + cls + '">' + gl + ' ' + esc(lab) + '</span>';
             })()
           : '') +
         '</div>';
    var rsMeta = [];
    if (typeof a.rsIHSG3M === 'number') {
      rsMeta.push('RS IHSG ' + (a.rsIHSG3M >= 0 ? '+' : '') + a.rsIHSG3M + '%');
    }
    if (typeof a.rsSektor3M === 'number') {
      rsMeta.push('RS Sektor ' + (a.rsSektor3M >= 0 ? '+' : '') + a.rsSektor3M + '%');
    }
    if (rsMeta.length) {
      h += '<div class="nt-row-sub">' + esc(rsMeta.join(' · ')) + '</div>';
    }
    h += '</div>';

    h += '<div class="nt-row-right">';
    h += '<div class="nt-row-harga nt-num">' + (a.level ? rp(a.level.harga) : '-') + '</div>';
    if (Q() && Q().hargaLive && Q().hargaLive(a.kode)) {
      try {
        var lq = Q().hargaLive(a.kode);
        h += '<div class="nt-row-live nt-num">' + esc(lq.dataType) + ' ' +
             Math.round(Number(lq.harga) || 0).toLocaleString('id-ID') + '</div>';
      } catch (_err) { /* noop */ }
    }
    h += '<div class="nt-row-verdict">' +
         '<span class="nt-tag ' + signalClass(sig) + '">' + esc(sig === 'DATA_BLOCKED' ? 'BLOCKED' : sig) + '</span>' +
         '<span class="nt-conf-badge nt-num">' + (a.confidence || 0) + '%</span>' +
         '</div>';
    h += '<div class="nt-scorebar"><i style="width:' + Math.max(0, Math.min(100, a.adaptiveScore || a.skor || 0)) + '%"></i></div>';
    h += '</div>';
    h += '</button>';
    return h;
  }

  /* ---------------------------------------------------------
     LAYAR: DETAIL SAHAM
     --------------------------------------------------------- */

  function cariAnalisa(kode) {
    var list = (M.hasil && M.hasil.hasil) || [];
    for (var i = 0; i < list.length; i++) if (list[i].kode === kode) return list[i];
    return null;
  }

  function renderPillars(pillars) {
    if (!pillars || !pillars.length) return '';
    var ada = pillars.filter(function (p) { return p.available; }).length;
    var h = '<div class="nt-card">';
    h += '<div class="nt-card-title">Adaptive Scoring 9 Pilar (' + ada + '/' + pillars.length + ' aktif)</div>';
    pillars.forEach(function (p) {
      if (p.available) {
        var pct = Math.max(0, Math.min(100, Math.round(p.skor)));
        var cls = pct >= 65 ? 'hi' : pct >= 45 ? 'mid' : 'lo';
        h += '<div class="nt-sbar-row">';
        h += '<div class="nt-sbar-top"><span>' + esc(p.label) + ' <small class="nt-muted">(bobot ' + angka(p.effectiveWeightPct, 1) + '%)</small></span>' +
             '<b class="nt-num">' + angka(p.skor, 1) + '</b></div>';
        h += '<div class="nt-sbar"><i class="' + cls + '" style="width:' + pct + '%"></i></div>';
        h += '<div class="nt-sbar-desc">' + esc(p.catatan) + '</div>';
        h += '</div>';
      } else {
        h += '<div class="nt-sbar-row nt-pillar-na">';
        h += '<div class="nt-sbar-top"><span>' + esc(p.label) + ' <small class="nt-muted">(bobot asal ' + angka(p.baseWeightPct, 1) + '% → dialihkan)</small></span>' +
             '<b>Tidak tersedia</b></div>';
        h += '<div class="nt-sbar-desc">' + esc(p.catatan || 'Data tidak disediakan sumber saat ini.') + '</div>';
        h += '</div>';
      }
    });
    h += '<div class="nt-note">Pilar yang datanya tidak tersedia TIDAK diisi angka karangan. Bobot otomatis dinormalisasi ke pilar yang valid dan confidence diturunkan secara jujur.</div>';
    h += '</div>';
    return h;
  }

  function renderEarlyBreakout(eb) {
    if (!eb) return '';
    var cls = eb.isBreakout ? 'nt-sig-BUY' : eb.isEarly ? 'nt-sig-ACCUMULATION' : 'nt-sig-WAIT';
    var h = '<div class="nt-card">';
    h += '<div class="nt-card-title">Early Breakout Detection</div>';
    h += '<div class="nt-kv"><span>Status</span><b><span class="nt-tag ' + cls + '">' + esc(eb.status) + '</span></b></div>';
    h += '<div class="nt-kv"><span>Skor Breakout</span><b class="nt-num">' + angka(eb.skor, 0) + ' / 100</b></div>';
    if (eb.triggerPrice) h += '<div class="nt-kv"><span>Level Resistensi 20 Hari</span><b class="nt-num">' + rp(eb.triggerPrice) + '</b></div>';
    if (eb.jarakResistPct !== null && eb.jarakResistPct !== undefined) {
      h += '<div class="nt-kv"><span>Jarak ke Resistensi</span><b class="nt-num">' + angka(eb.jarakResistPct, 2) + '%</b></div>';
    }
    if (eb.range10Pct !== undefined) h += '<div class="nt-kv"><span>Rentang Konsolidasi 10 Hari</span><b class="nt-num">' + angka(eb.range10Pct, 1) + '%</b></div>';
    if (eb.bbPercentile !== null && eb.bbPercentile !== undefined) {
      h += '<div class="nt-kv"><span>Persentil Lebar Bollinger (60 hr)</span><b class="nt-num">' + eb.bbPercentile + '%</b></div>';
    }
    if (eb.volRatio !== undefined) h += '<div class="nt-kv"><span>Rasio Volume vs MA20</span><b class="nt-num">' + angka(eb.volRatio, 2) + 'x</b></div>';
    if (eb.sinyal && eb.sinyal.length) {
      h += '<ul class="nt-list-alasan">';
      eb.sinyal.forEach(function (t) { h += '<li>' + esc(t) + '</li>'; });
      h += '</ul>';
    }
    h += '</div>';
    return h;
  }

  function renderRiskEngine(a) {
    var L = a.level;
    var rpPlan = a.riskPlan;
    if (!L || !rpPlan) return '';
    var cfg = C().getConfig();
    var B = cfg.biaya || C().BIAYA_DEFAULT;
    var h = '<div class="nt-card">';
    h += '<div class="nt-card-title">Risk Engine &amp; Position Sizing BEI</div>';
    h += '<div class="nt-kv"><span>Zona Entry (fraksi ' + L.tickSize + ')</span><b class="nt-num">' + rp(L.areaMasuk.bawah) + ' – ' + rp(L.areaMasuk.atas) + '</b></div>';
    h += '<div class="nt-kv"><span>Stop Loss (SL)</span><b class="nt-neg nt-num">' + rp(L.batasRugi) + '</b></div>';
    h += '<div class="nt-kv"><span>Target 1 (T1)</span><b class="nt-pos nt-num">' + rp(L.target1) + '</b></div>';
    h += '<div class="nt-kv"><span>Target 2 (T2)</span><b class="nt-pos nt-num">' + rp(L.target2) + '</b></div>';
    h += '<div class="nt-kv"><span>R/R Kotor / Bersih (setelah biaya)</span><b class="nt-num ' +
         (rpPlan.rrNet >= cfg.rrMinimal ? 'nt-ok' : 'nt-warnmini') + '">' +
         angka(rpPlan.rrGross, 2) + 'x / ' + angka(rpPlan.rrNet, 2) + 'x</b></div>';
    h += '<div class="nt-kv"><span>Maksimal Lot (risiko &amp; kas)</span><b class="nt-num">' + rpPlan.maxLots + ' lot (' + (rpPlan.maxLots * rpPlan.lotSize).toLocaleString('id-ID') + ' lbr)</b></div>';
    h += '<div class="nt-kv"><span>Modal Terpakai</span><b class="nt-num">' + rp(rpPlan.modalTerpakai) + ' (' + angka(rpPlan.alokasiPct, 1) + '%)</b></div>';
    h += '<div class="nt-kv"><span>Risiko Bersih ke SL</span><b class="nt-neg nt-num">' + rp(rpPlan.risikoRp) + ' (anggaran ' + rp(rpPlan.riskBudgetRp) + ')</b></div>';
    h += '<div class="nt-kv"><span>Potensi Profit Bersih T1 / T2</span><b class="nt-pos nt-num">' + rp(rpPlan.potensiProfitT1Rp) + ' / ' + rp(rpPlan.potensiProfitT2Rp) + '</b></div>';

    h += '<div class="nt-risk-grid">';
    h += '<div class="nt-fld"><label>Modal Akun (Rp)</label><input type="number" id="rkModal" class="nt-inp" value="' + cfg.modalAkun + '" inputmode="numeric"></div>';
    h += '<div class="nt-fld"><label>Risiko per Trade (%)</label><input type="number" id="rkRisk" class="nt-inp" step="0.1" value="' + cfg.risikoPersen + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Fee Beli (%)</label><input type="number" id="rkFeeB" class="nt-inp" step="0.01" value="' + B.beliFeePersen + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Fee Jual (%)</label><input type="number" id="rkFeeJ" class="nt-inp" step="0.01" value="' + B.jualFeePersen + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>PPh Jual (%)</label><input type="number" id="rkTax" class="nt-inp" step="0.01" value="' + B.stampDutyPersen + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Slippage (%)</label><input type="number" id="rkSlip" class="nt-inp" step="0.05" value="' + B.slippagePersen + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Ukuran Lot (lbr)</label><input type="number" id="rkLot" class="nt-inp" value="' + B.lotSize + '" inputmode="numeric"></div>';
    h += '</div>';
    h += '<div class="nt-rowbtns">';
    h += '<button class="nt-b nt-b-primary" data-nv-saverisk>Terapkan Pengaturan</button>';
    h += '<button class="nt-b nt-b-ghost" data-nv-resetrisk>Reset Default</button>';
    h += '</div>';
    h += '<div class="nt-note">Target 1 berdasarkan ' + esc(L.target1Asal) + '. SL memakai ' + angka(cfg.atrMultSL, 1) + 'x ATR (' + rp(L.atr) + '), dibulatkan ke fraksi harga BEI.</div>';
    h += '</div>';
    return h;
  }

  function renderBandar(b) {
    if (!b || !b.ada) return '';
    var tone = b.arah === 'Akumulasi' ? 'nt-ok' : b.arah === 'Distribusi' ? 'nt-neg' : '';
    var norm = Math.max(0, Math.min(100, (Number(b.skor) + 100) / 2));
    var h = '<div class="nt-card nt-bandar">';
    h += '<div class="nt-card-title">Bandarmology (Proksi Harga-Volume)</div>';
    h += '<div class="nt-kv"><span>Status</span><b class="' + tone + '">' + esc(b.status) + '</b></div>';
    h += '<div class="nt-kv"><span>Net Aliran Dana (60 hr)</span><b class="nt-num ' + tone + '">' + (b.netPersen > 0 ? '+' : '') + angka(b.netPersen, 1) + '%</b></div>';
    h += '<div class="nt-kv"><span>Skor Normalisasi (0–100)</span><b class="nt-num">' + angka(norm, 1) + ' / 100</b></div>';
    h += '<div class="nt-kv"><span>Skor Asli (-100 s.d. +100)</span><b class="nt-num ' + tone + '">' + (b.skor > 0 ? '+' : '') + angka(b.skor, 0) + '</b></div>';
    h += '<div class="nt-kv"><span>Posisi Harga vs PnV</span><b>' + esc(b.posisi) + '</b></div>';
    if (b.pnv) h += '<div class="nt-kv"><span>Area PnV</span><b class="nt-num">' + rp(b.pnv.mulai) + ' – ' + rp(b.pnv.akhir) + '</b></div>';
    if (b.dukungBawah && b.dukungAtas) h += '<div class="nt-kv"><span>Area Dukung</span><b class="nt-num">' + rp(b.dukungBawah) + ' – ' + rp(b.dukungAtas) + '</b></div>';
    h += '<div class="nt-kv"><span>Tren Volume</span><b>' + esc(b.trenVolume) + '</b></div>';
    if (b.exhaustion) h += '<div class="nt-kv"><span>Pola Kelelahan</span><b class="nt-warnmini">' + esc(b.exhaustion) + '</b></div>';
    if (b.alasan && b.alasan.length) {
      h += '<ul class="nt-list-alasan">';
      b.alasan.forEach(function (t) { h += '<li>' + esc(t) + '</li>'; });
      h += '</ul>';
    }
    h += '<div class="nt-note">Estimasi akumulasi/distribusi dari harga &amp; volume harian — bukan broker summary asli (A/R/L/P/SM/DM).</div>';
    h += '</div>';
    return h;
  }

  /* --- Helper Render Fundamental Lanjutan --- */
  function kvRow(label, nilai, kelas) {
    var txt = formatObjVal(nilai);
    return '<div class="nt-kv"><span>' + esc(label) + '</span><b class="' + (kelas || '') + '">' + esc(txt === null ? tanpa() : txt) + '</b></div>';
  }
  function tanpa() {
    var m = F();
    return (m && m.TANPA) || 'Data tidak tersedia';
  }
  function lbl(obj, key, fallback) {
    if (!obj) return fallback || tanpa();
    var v = obj[key];
    var f = formatObjVal(v);
    return f === null ? (fallback || tanpa()) : f;
  }
  function lblValuasi(v, key) {
    return v && v.label && v.label[key] ? formatObjVal(v.label[key]) || tanpa() : tanpa();
  }
  function lblUmum(m, key) {
    return m && m.label && m.label[key] ? formatObjVal(m.label[key]) || tanpa() : tanpa();
  }
  function ntList(arr) {
    if (!arr || !arr.length) return '';
    var h = '<ul class="nt-list-alasan">';
    arr.forEach(function (t) { h += '<li>' + esc(t) + '</li>'; });
    return h + '</ul>';
  }
  function ntJudul(judul, isi) {
    if (!isi || !isi.length) return '';
    return '<div class="nt-card-title nt-subhead">' + esc(judul) + '</div>' + ntList(isi);
  }

  function renderValuasi(v) {
    if (!v) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Valuation</div>';
    h += kvRow('PER', lblValuasi(v, 'per'));
    h += kvRow('Forward PER', lblValuasi(v, 'perForward'));
    h += kvRow('PBV', lblValuasi(v, 'pbv'));
    h += kvRow('EV/EBITDA', lblValuasi(v, 'evEbitda'));
    h += kvRow('EV/Revenue', lblValuasi(v, 'evRevenue'));
    h += kvRow('PEG', lblValuasi(v, 'peg'));
    h += kvRow('Free Cash Flow Yield', lblValuasi(v, 'fcfYield'));
    var bs = v.bandingkanSektor;
    if (bs) {
      var perS = formatObjVal(bs.per, 'x');
      var pbvS = formatObjVal(bs.pbv, 'x');
      var pegS = formatObjVal(bs.peg, 'x');
      h += ntJudul('Dibanding rata-rata sektor (watchlist)',
        [perS ? 'PER: ' + perS : null, pbvS ? 'PBV: ' + pbvS : null, pegS ? 'PEG: ' + pegS : null].filter(Boolean));
    }
    var bh = v.bandingkanHistoris;
    if (bh) {
      var perH = formatObjVal(bh.per, 'x');
      var pbvH = formatObjVal(bh.pbv, 'x');
      h += ntJudul('Dibanding rata-rata historis',
        [perH ? 'PER: ' + perH : null, pbvH ? 'PBV: ' + pbvH : null].filter(Boolean));
    }
    h += '<div class="nt-note">Rata-rata sektor dihitung dari saham se-sektor di watchlist ini. EV/EBITDA tidak berlaku untuk bank.</div>';
    h += '</div>';
    return h;
  }

  function renderCashFlow(c) {
    if (!c) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Kualitas Arus Kas</div>';
    h += kvRow('Arus kas operasi', lblUmum(c, 'ocf'));
    h += kvRow('Free cash flow', lblUmum(c, 'fcf'));
    h += kvRow('Margin arus kas operasi', lblUmum(c, 'ocfMargin'));
    h += kvRow('Margin free cash flow', lblUmum(c, 'fcfMargin'));
    h += kvRow('Konversi laba ke kas', lblUmum(c, 'konversiKas'));
    h += kvRow('Laba bersih', c.labaAdalahProksi ? 'Proksi (EPS x saham)' : lbl(c, 'labelLaba', tanpa()));
    if (c.peringatan) h += '<div class="nt-warnmini">Perhatian: ' + esc(c.peringatan) + '</div>';
    if (c.catatan) h += '<div class="nt-note">' + esc(c.catatan) + '</div>';
    h += '</div>';
    return h;
  }

  function renderUtang(u) {
    if (!u) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Utang &amp; Kesehatan Keuangan</div>';
    h += kvRow('DER (utang/ekuitas)', lblUmum(u, 'der'));
    h += kvRow('Net debt', lblUmum(u, 'netDebt'));
    h += kvRow('Net debt / EBITDA', lblUmum(u, 'netDebtToEbitda'));
    h += kvRow('Interest coverage', lblUmum(u, 'interestCoverage'));
    h += kvRow('Current ratio', lblUmum(u, 'currentRatio'));
    h += kvRow('Quick ratio', lblUmum(u, 'quickRatio'));
    h += ntJudul('Catatan', u.catatan);
    h += '</div>';
    return h;
  }

  function renderPertumbuhan(g) {
    if (!g) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Pertumbuhan &amp; Profitabilitas</div>';
    h += kvRow('Pertumbuhan revenue (YoY)', lblUmum(g, 'revGrowth'));
    h += kvRow('Pertumbuhan laba (YoY)', lblUmum(g, 'earnGrowth'));
    h += kvRow('Pertumbuhan EPS', lblUmum(g, 'epsGrowth'));
    h += kvRow('Margin operasi', lblUmum(g, 'marginOperasi'));
    h += kvRow('Margin bersih', lblUmum(g, 'marginBersih'));
    h += kvRow('ROE', lblUmum(g, 'roe'));
    h += kvRow('ROA', lblUmum(g, 'roa'));
    if (g.kuartal && g.kuartal.length) {
      h += '<div class="nt-card-title nt-subhead">Riwayat Kuartal</div><ul class="nt-list-alasan">';
      g.kuartal.forEach(function (q) {
        var bagian = [];
        if (q.period || q.tanggal) bagian.push(esc(q.period || q.tanggal));
        if (q.eps !== undefined && q.eps !== null) bagian.push('EPS ' + esc(String(q.eps)));
        if (q.estimate !== undefined && q.estimate !== null) bagian.push('estimasi ' + esc(String(q.estimate)));
        h += '<li>' + bagian.join(' - ') + '</li>';
      });
      h += '</ul>';
    }
    h += '</div>';
    return h;
  }

  function renderCatalyst(c) {
    if (!c) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Catalyst &amp; Aksi Perusahaan</div>';
    if (c.items && c.items.length) {
      h += '<ul class="nt-list-alasan">';
      c.items.forEach(function (it) {
        h += '<li><b>' + esc(it.jenis || 'Katalis') + '</b>' +
             (it.tanggal ? ' (' + esc(it.tanggal) + ')' : '') +
             (it.detail ? ' - ' + esc(it.detail) : '') + '</li>';
      });
      h += '</ul>';
    } else {
      h += kvRow('Katalis terdeteksi', c.tersedia === false ? tanpa() : 'Tidak ada');
    }
    if (c.tidakTersedia && c.tidakTersedia.length) {
      h += '<div class="nt-card-title nt-subhead">Tidak tersedia dari sumber gratis</div><ul class="nt-list-alasan">';
      c.tidakTersedia.forEach(function (t) {
        h += '<li>' + esc(t.jenis) + ': ' + esc(t.alasan) + '</li>';
      });
      h += '</ul>';
    }
    h += '</div>';
    return h;
  }

  function renderMakro(m) {
    if (!m) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Sektor &amp; Konteks Makro</div>';
    h += kvRow('Sektor', m.sektor || tanpa());
    h += kvRow('Industri', m.industri || tanpa());
    h += kvRow('Tren IHSG', m.ihsgTren || tanpa());
    var mk = m.makro || {};
    h += kvRow('Rupiah (USD/IDR)', formatObjVal(mk.rupiah) || tanpa());
    h += kvRow('Yield obligasi AS 10Y', formatObjVal(mk.us10y) || tanpa());
    h += kvRow('Emas (USD/oz)', formatObjVal(mk.emas) || tanpa());
    h += kvRow('Minyak (WTI)', formatObjVal(mk.minyak) || tanpa());
    h += ntJudul('Pengaruh terhadap saham', m.catatan);
    h += '</div>';
    return h;
  }

  function renderRR(r) {
    if (!r) return '';
    var h = '<div class="nt-card nt-mod">';
    h += '<div class="nt-card-title">Swing Support / Resistance</div>';
    if (!r.tersedia) {
      h += kvRow('Risk/Reward', r.pesan || tanpa()) + '</div>';
      return h;
    }
    h += kvRow('Support utama', lbl(r, 'support'));
    h += kvRow('Resistance utama', lbl(r, 'resistance'));
    h += kvRow('Potensi upside', lbl(r, 'upside'));
    h += kvRow('Potensi downside', lbl(r, 'downside'));
    h += kvRow('Risk/Reward swing', lbl(r, 'rr'), r.toneRR);
    h += kvRow('Risiko volatilitas', lbl(r, 'volatilitas'));
    h += ntJudul('Risiko utama', r.risiko);
    h += '</div>';
    return h;
  }

  function renderFinal(f) {
    if (!f) return '';
    var h = '<div class="nt-card nt-mod nt-final">';
    h += '<div class="nt-card-title">Ringkasan Kualitatif</div>';
    h += kvRow('Market Condition', f.marketCondition || tanpa());
    h += kvRow('Fundamental Quality', f.fundamentalQuality || tanpa());
    h += kvRow('Valuation', f.valuation || tanpa());
    h += kvRow('Cash Flow Quality', f.cashFlowQuality || tanpa());
    h += kvRow('Financial Health', f.financialHealth || tanpa());
    h += kvRow('Catalyst', f.catalyst || tanpa());
    h += kvRow('Sector / Macro', f.sectorMacro || tanpa());
    h += kvRow('Risk / Reward', f.riskReward || tanpa());
    h += ntJudul('Risiko kunci', f.keyRisks);
    h += ntJudul('Catalyst kunci', f.keyCatalysts);
    h += '</div>';
    return h;
  }

  function layarDetail(kode) {
    var a = cariAnalisa(kode);
    if (!a) return '<div class="nt-empty">Data saham ' + esc(kode) + ' tidak ditemukan.</div>';
    var L = a.level;
    var sig = a.aiSignal || 'WAIT';
    var h = '';

    // Header AI Signal
    h += '<div class="nt-card nt-dhead ' + signalClass(sig) + '">';
    h += '<div class="nt-dhead-top">';
    h += '<div><div class="nt-dhead-kode">' + esc(a.kode) + '</div>' +
         '<div class="nt-dhead-nama">' + esc(a.nama) + (a.sektor ? ' · ' + esc(a.sektor) : '') + '</div></div>';
    h += '<div class="nt-dhead-verdict">' +
         '<span class="nt-tag big ' + signalClass(sig) + '">' + esc(sig === 'DATA_BLOCKED' ? 'DATA BLOCKED' : sig) + '</span></div>';
    h += '</div>';
    if (L) h += '<div class="nt-dhead-price nt-num">' + rp(L.harga) + '</div>';
    h += '<div class="nt-kv"><span>Status Data</span><b>' + badgeDataType(a.dataStatus || 'EOD') + '</b></div>';
    h += '<div class="nt-kv"><span>Adaptive Score</span><b class="nt-num">' + angka(a.adaptiveScore || a.skor, 1) + ' / 100</b></div>';
    h += '<div class="nt-kv"><span>Confidence</span><b class="nt-num">' + (a.confidence || 0) + '%</b></div>';
    h += '<div class="nt-kv"><span>Market Regime</span><b><span class="nt-regime-pill ' + regimeClass(a.regime) + '">' + esc(a.regime || 'Sideways') + '</span></b></div>';
    if (typeof a.rsIHSG1M === 'number' || typeof a.rsIHSG3M === 'number') {
      h += '<div class="nt-kv"><span>RS vs IHSG (1B / 3B)</span><b class="nt-num">' +
           (typeof a.rsIHSG1M === 'number' ? ((a.rsIHSG1M >= 0 ? '+' : '') + a.rsIHSG1M + '%') : '-') + ' / ' +
           (typeof a.rsIHSG3M === 'number' ? ((a.rsIHSG3M >= 0 ? '+' : '') + a.rsIHSG3M + '%') : '-') + '</b></div>';
    }
    if (typeof a.rsSektor3M === 'number') {
      h += '<div class="nt-kv"><span>RS vs Sektor (3B)</span><b class="nt-num ' + (a.rsSektor3M >= 0 ? 'nt-pos' : 'nt-neg') + '">' +
           (a.rsSektor3M >= 0 ? '+' : '') + a.rsSektor3M + '%</b></div>';
    }
    if (a.signalBlocked && a.blockReason) {
      h += '<div class="nt-warnbox nt-mt8"><b>SINYAL DIBLOKIR:</b> ' + esc(a.blockReason) + '</div>';
    }
    h += '</div>';

    // Alasan, Risiko, Katalis
    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Alasan Sinyal</div>';
    h += ntList(a.alasan);
    h += '</div>';

    if (a.katalis && a.katalis.length) {
      h += '<div class="nt-card">';
      h += '<div class="nt-card-title">Katalis Terdeteksi</div>';
      h += ntList(a.katalis);
      h += '</div>';
    }

    h += '<div class="nt-card nt-risk">';
    h += '<div class="nt-card-title">Risiko</div>';
    h += ntList(a.risiko);
    h += '</div>';

    // 9 Pilar Adaptive Scoring
    h += renderPillars(a.pillars);

    // Early Breakout Detection
    h += renderEarlyBreakout(a.earlyBreakout);

    // Risk Engine & Position Sizing BEI
    h += renderRiskEngine(a);

    // Bandarmology (fixed scale)
    h += renderBandar(a.bandaran);

    // Modul analisa fundamental lanjutan
    if (F()) {
      var L2 = a.lanjutan || {};
      try {
        h += renderValuasi(L2.valuasi);
        h += renderCashFlow(L2.cashflow);
        h += renderUtang(L2.utang);
        h += renderPertumbuhan(L2.pertumbuhan);
        h += renderCatalyst(L2.catalyst);
        h += renderMakro(L2.makro);
        h += renderRR(L2.riskReward);
        h += renderFinal(L2.finalAnalisis);
      } catch (e) {
        if (w.console) console.error('nava-trader: render modul lanjutan gagal', e);
      }
    }

    // Rincian skor teknikal & fundamental
    if (a.breakdown && a.breakdown.length) {
      h += '<div class="nt-card"><div class="nt-card-title">Rincian Indikator Teknikal</div>';
      a.breakdown.forEach(function (p) {
        var pct = Math.round((p.nilai / p.maks) * 100);
        h += '<div class="nt-sbar-row"><div class="nt-sbar-top"><span>' + esc(p.nama) + '</span>' +
             '<b class="nt-num">' + angka(p.nilai, 0) + '/' + p.maks + '</b></div>' +
             '<div class="nt-sbar"><i class="' + (pct >= 60 ? 'hi' : pct >= 40 ? 'mid' : 'lo') + '" style="width:' + pct + '%"></i></div>' +
             '<div class="nt-sbar-desc">' + esc(p.deskripsi) + '</div></div>';
      });
      h += '</div>';
    }
    if (a.breakdownFundamental && a.breakdownFundamental.length) {
      h += '<div class="nt-card"><div class="nt-card-title">Rincian Fundamental</div>';
      a.breakdownFundamental.forEach(function (p) {
        var pct = Math.round((p.nilai / p.maks) * 100);
        h += '<div class="nt-sbar-row"><div class="nt-sbar-top"><span>' + esc(p.nama) + '</span>' +
             '<b class="nt-num">' + angka(p.nilai, 0) + '/' + p.maks + '</b></div>' +
             '<div class="nt-sbar"><i class="' + (pct >= 60 ? 'hi' : pct >= 40 ? 'mid' : 'lo') + '" style="width:' + pct + '%"></i></div>' +
             '<div class="nt-sbar-desc">' + esc(p.deskripsi) + '</div></div>';
      });
      h += '</div>';
    }

    // Sumber & Waktu Data
    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Sumber &amp; Validitas Data</div>';
    h += '<div class="nt-kv"><span>Sumber</span><b>' + esc(a.sumber.nama) + '</b></div>';
    h += '<div class="nt-kv"><span>Tipe Data</span><b>' + badgeDataType(a.dataStatus || a.sumber.jenis) + '</b></div>';
    h += '<div class="nt-kv"><span>Tanggal Bar</span><b class="nt-num">' + esc(a.waktuData) + '</b></div>';
    if (a.sumber.catatan) h += '<div class="nt-note">' + esc(a.sumber.catatan) + '</div>';
    h += '</div>';

    // Refresh Kutipan Satu Saham
    if (Q() && Q().panelRefreshSatu) {
      try { h += Q().panelRefreshSatu(a.kode); } catch (_err) { /* noop */ }
    }

    // Paper Trading
    if (L) {
      h += '<div class="nt-card">';
      h += '<div class="nt-card-title">Catat Paper Trading (Simulasi)</div>';
      if (a.signalBlocked) {
        h += '<div class="nt-note nt-err">Data saham sedang basi/gagal. Perbarui kutipan dulu sebelum mencatat simulasi harga baru.</div>';
      }
      h += '<div class="nt-rowbtns">';
      var nonaktif = a.signalBlocked ? ' disabled' : '';
      h += '<button class="nt-b nt-b-soft" data-nv-paper="beli|' + esc(a.kode) + '"' + nonaktif + '>Simulasi Beli</button>';
      h += '<button class="nt-b nt-b-soft" data-nv-paper="jual|' + esc(a.kode) + '"' + nonaktif + '>Simulasi Jual</button>';
      h += '</div>';
      h += '<div class="nt-rowbtns">';
      h += '<button class="nt-b nt-b-ghost" data-nv-go="paper">Buka Paper Trading</button>';
      h += '</div></div>';
    }

    h += '<div class="nt-card nt-disclaimer"><b>Penting</b>' +
         '<p>Analisa ini bukan nasihat keuangan dan tidak menjamin profit. Tidak ada order otomatis ke bursa.</p></div>';
    h += '<div class="nt-rowbtns"><button class="nt-b nt-b-ghost" data-nv-go="home">‹ Kembali ke daftar</button></div>';

    return h;
  }

  /* ---------------------------------------------------------
     LAYAR: BACKTEST INTERAKTIF V1 vs V2
     --------------------------------------------------------- */

  function renderEquitySvg(v1Curve, v2Curve, modalAwal) {
    if ((!v1Curve || v1Curve.length < 2) && (!v2Curve || v2Curve.length < 2)) return '';
    var vals = [modalAwal];
    (v1Curve || []).forEach(function (p) { vals.push(p.equity); });
    (v2Curve || []).forEach(function (p) { vals.push(p.equity); });
    var minV = Math.min.apply(null, vals);
    var maxV = Math.max.apply(null, vals);
    var span = Math.max(1, maxV - minV);
    var W = 320, H = 120, pad = 10;

    function toPoints(curve) {
      if (!curve || curve.length < 2) return '';
      return curve.map(function (pt, idx) {
        var x = pad + (idx / (curve.length - 1)) * (W - pad * 2);
        var y = H - pad - ((pt.equity - minV) / span) * (H - pad * 2);
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
    }

    var baseY = H - pad - ((modalAwal - minV) / span) * (H - pad * 2);
    return '<div class="nt-bt-chart-wrap">' +
      '<svg class="nt-bt-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      '<line x1="' + pad + '" y1="' + baseY.toFixed(1) + '" x2="' + (W - pad) + '" y2="' + baseY.toFixed(1) + '" stroke="rgba(255,255,255,0.18)" stroke-dasharray="3,3"/>' +
      (v1Curve && v1Curve.length > 1 ? '<polyline fill="none" stroke="#94a3b8" stroke-width="2" points="' + toPoints(v1Curve) + '"/>' : '') +
      (v2Curve && v2Curve.length > 1 ? '<polyline fill="none" stroke="#34d399" stroke-width="2.4" points="' + toPoints(v2Curve) + '"/>' : '') +
      '</svg>' +
      '<div class="nt-bt-legend"><span><i class="leg-v1"></i> V1 Baseline</span><span><i class="leg-v2"></i> V2 Adaptive</span><span class="nt-num">' + rp(minV) + ' – ' + rp(maxV) + '</span></div>' +
      '</div>';
  }

  function layarBacktest() {
    var list = (M.hasil && M.hasil.hasil) || [];
    var cfg = C().getConfig();
    var B = cfg.biaya || C().BIAYA_DEFAULT;
    var modalDef = M.btModal !== null ? M.btModal : cfg.modalAkun;
    var riskDef = M.btRiskPct !== null ? M.btRiskPct : cfg.risikoPersen;
    var feeBDef = M.btFeeBeli !== null ? M.btFeeBeli : B.beliFeePersen;
    var feeJDef = M.btFeeJual !== null ? M.btFeeJual : B.jualFeePersen;
    var taxDef = M.btPajakJual !== null ? M.btPajakJual : B.stampDutyPersen;
    var slipDef = M.btSlip !== null ? M.btSlip : B.slippagePersen;
    var lotDef = M.btLotSize !== null ? M.btLotSize : B.lotSize;

    var h = '';
    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Backtest Validasi V1 vs V2 (OHLCV Asli)</div>';
    h += '<div class="nt-note">Sinyal penutupan <b>t</b> dieksekusi di harga pembukaan <b>t+1</b> + slippage (bebas look-ahead bias). Stop Loss intraday dicek lebih dulu dari Take Profit. PPh 0,1% khusus saat jual.</div>';
    h += '<div class="nt-fld"><label>Pilih Saham</label><select id="btKode" class="nt-sel">' +
         list.map(function (a) {
           return '<option value="' + esc(a.kode) + '"' + (M.btKode === a.kode ? ' selected' : '') + '>' +
                  esc(a.kode) + ' — ' + esc(a.nama) + '</option>';
         }).join('') + '</select></div>';
    h += '<div class="nt-risk-grid">';
    h += '<div class="nt-fld"><label>Modal Awal (Rp)</label><input type="number" id="btModal" class="nt-inp" value="' + modalDef + '" inputmode="numeric"></div>';
    h += '<div class="nt-fld"><label>Risiko V2 (%)</label><input type="number" id="btRisk" class="nt-inp" step="0.1" value="' + riskDef + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Stop Loss V1 (%)</label><input type="number" id="btSL" class="nt-inp" step="0.5" value="' + (M.btSL || 5) + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Take Profit V1 (%)</label><input type="number" id="btTP" class="nt-inp" step="0.5" value="' + (M.btTP || 10) + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Fee Beli (%)</label><input type="number" id="btFeeB" class="nt-inp" step="0.01" value="' + feeBDef + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Fee Jual (%)</label><input type="number" id="btFeeJ" class="nt-inp" step="0.01" value="' + feeJDef + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>PPh Jual (%)</label><input type="number" id="btTax" class="nt-inp" step="0.01" value="' + taxDef + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Slippage (%)</label><input type="number" id="btSlip" class="nt-inp" step="0.05" value="' + slipDef + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Ukuran Lot (lbr)</label><input type="number" id="btLot" class="nt-inp" value="' + lotDef + '" inputmode="numeric"></div>';
    h += '</div>';
    h += '<button class="nt-b nt-b-primary block" data-nv-runbt>Jalankan Perbandingan V1 vs V2</button>';
    h += '</div>';

    if (M.bt) {
      var res = M.bt;
      if (!res.ok) {
        h += '<div class="nt-card"><div class="nt-empty">' + esc(res.pesan) + '</div></div>';
      } else {
        var v1 = res.v1, v2 = res.v2;
        h += '<div class="nt-card">';
        h += '<div class="nt-card-title">Perbandingan Hasil (' + esc(res.periode.mulai) + ' s.d. ' + esc(res.periode.selesai) + ')</div>';
        if (!v1.sampelCukup || !v2.sampelCukup) {
          h += '<div class="nt-warnbox">Peringatan sampel kecil: V1=' + v1.jumlahTrade + ' trade, V2=' + v2.jumlahTrade + ' trade (&lt;10). Hasil belum cukup secara statistik untuk menyimpulkan profitabilitas.</div>';
        }
        h += renderEquitySvg(v1.equityCurve, v2.equityCurve, v1.modalAwal);

        function rowCmp(label, aTxt, bTxt, aCls, bCls) {
          return '<tr><td>' + esc(label) + '</td><td class="nt-num ' + (aCls || '') + '">' + esc(aTxt) + '</td><td class="nt-num ' + (bCls || '') + '">' + esc(bTxt) + '</td></tr>';
        }
        h += '<div class="nt-bt-table-wrap"><table class="nt-bt-table"><thead><tr><th>Metrik</th><th>V1 Baseline</th><th>V2 Adaptive</th></tr></thead><tbody>';
        h += rowCmp('Return Bersih', (v1.returnPersen >= 0 ? '+' : '') + angka(v1.returnPersen, 2) + '%', (v2.returnPersen >= 0 ? '+' : '') + angka(v2.returnPersen, 2) + '%', v1.returnPersen >= 0 ? 'nt-pos' : 'nt-neg', v2.returnPersen >= 0 ? 'nt-pos' : 'nt-neg');
        h += rowCmp('Equity Akhir', rp(v1.equityAkhir), rp(v2.equityAkhir));
        h += rowCmp('Max Drawdown', '-' + angka(v1.maxDrawdownPct, 2) + '%', '-' + angka(v2.maxDrawdownPct, 2) + '%', 'nt-neg', 'nt-neg');
        h += rowCmp('Win Rate', angka(v1.winRate, 1) + '%', angka(v2.winRate, 1) + '%');
        h += rowCmp('Profit Factor', v1.profitFactor === null ? '∞ (0 loss)' : angka(v1.profitFactor, 2), v2.profitFactor === null ? '∞ (0 loss)' : angka(v2.profitFactor, 2));
        h += rowCmp('Expectancy (%)', (v1.expectancyPct >= 0 ? '+' : '') + angka(v1.expectancyPct, 2) + '%', (v2.expectancyPct >= 0 ? '+' : '') + angka(v2.expectancyPct, 2) + '%');
        h += rowCmp('Expectancy (Rp)', rp(v1.expectancyRp), rp(v2.expectancyRp));
        h += rowCmp('Jumlah Trade', String(v1.jumlahTrade), String(v2.jumlahTrade));
        h += rowCmp('Win / Loss', v1.win + ' / ' + v1.loss, v2.win + ' / ' + v2.loss);
        h += rowCmp('Total Biaya & Pajak', rp(v1.totalBiaya), rp(v2.totalBiaya), 'nt-neg', 'nt-neg');
        h += rowCmp('Estimasi Slippage', rp(v1.totalSlippageCost), rp(v2.totalSlippageCost), 'nt-neg', 'nt-neg');
        h += '</tbody></table></div>';
        h += '<div class="nt-note">' + esc(res.catatan) + '</div>';
        h += '</div>';

        // Riwayat transaksi dengan toggle V1 / V2
        var activeRes = M.btTab === 'v1' ? v1 : v2;
        h += '<div class="nt-card">';
        h += '<div class="nt-card-title">Log Transaksi (' + activeRes.trades.length + ')</div>';
        h += '<div class="nt-chips">' +
             '<button class="nt-chip' + (M.btTab === 'v2' ? ' on' : '') + '" data-nv-bttab="v2">V2 Adaptive (' + v2.trades.length + ')</button>' +
             '<button class="nt-chip' + (M.btTab === 'v1' ? ' on' : '') + '" data-nv-bttab="v1">V1 Baseline (' + v1.trades.length + ')</button>' +
             '</div>';
        if (!activeRes.trades.length) {
          h += '<div class="nt-empty">Tidak ada transaksi terpicu pada periode &amp; aturan ini.</div>';
        } else {
          h += '<div class="nt-list">';
          activeRes.trades.slice().reverse().forEach(function (t) {
            var p = t.hasilRupiah >= 0;
            h += '<div class="nt-row static">';
            h += '<div class="nt-row-left"><div class="nt-row-kode nt-num">' + esc(t.tglMasuk) + ' → ' + esc(t.tglKeluar) + '</div>';
            h += '<div class="nt-row-nama">' + t.lots + ' lot · ' + rp(t.hargaMasuk) + ' → ' + rp(t.hargaKeluar) + ' · ' + esc(t.alasanKeluar) + '</div></div>';
            h += '<div class="nt-row-right"><div class="nt-row-harga nt-num ' + (p ? 'nt-pos' : 'nt-neg') + '">' + (p ? '+' : '') + angka(t.hasilPct, 2) + '%</div>' +
                 '<div class="nt-row-verdict"><span class="nt-mini nt-num">biaya ' + rp(t.fee) + '</span></div></div>';
            h += '</div>';
          });
          h += '</div>';
        }
        h += '</div>';
      }
    }

    h += '<div class="nt-rowbtns"><button class="nt-b nt-b-ghost" data-nv-go="home">‹ Kembali</button></div>';
    return h;
  }

  /* ---------------------------------------------------------
     LAYAR: PAPER TRADING
     --------------------------------------------------------- */

  function layarPaper() {
    var p = C().paperLoad();
    var s = C().paperSummary();
    var h = '';

    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Paper Trading (Simulasi)</div>';
    h += '<div class="nt-warnbox">Ini <b>simulasi</b>. Tidak ada order yang dikirim ke bursa.</div>';
    h += '<div class="nt-fld"><label>Modal awal (Rp)</label><input type="number" id="ppModal" class="nt-inp" value="' + p.modal + '" inputmode="numeric"></div>';
    h += '<button class="nt-b nt-b-soft block" data-nv-setmodal>Simpan Modal</button>';
    h += '<div class="nt-kv"><span>Modal tunai</span><b class="nt-num">' + rp(s.modal) + '</b></div>';
    h += '<div class="nt-kv"><span>Nilai posisi</span><b class="nt-num">' + rp(s.nilaiPosisi) + '</b></div>';
    h += '<div class="nt-kv"><span>Total nilai</span><b class="nt-num">' + rp(s.totalNilai) + '</b></div>';
    h += '<div class="nt-kv"><span>Return</span><b class="nt-num ' + (s.returnPersen >= 0 ? 'nt-pos' : 'nt-neg') + '">' + (s.returnPersen >= 0 ? '+' : '') + angka(s.returnPersen, 2) + '%</b></div>';
    h += '<div class="nt-kv"><span>Total biaya</span><b class="nt-neg nt-num">' + rp(s.totalBiaya) + '</b></div>';
    h += '</div>';

    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Posisi Terbuka (' + p.posisi.length + ')</div>';
    if (!p.posisi.length) {
      h += '<div class="nt-empty">Belum ada posisi. Catat simulasi beli dari halaman detail saham.</div>';
    } else {
      h += '<div class="nt-list">';
      p.posisi.forEach(function (pos) {
        var hargaBeli = (C().util.isNum(pos.hargaMasuk) ? pos.hargaMasuk : pos.harga);
        var harga = (C().util.isNum(pos.hargaSekarang) ? pos.hargaSekarang : hargaBeli);
        var pnl = hargaBeli > 0 ? (harga - hargaBeli) / hargaBeli * 100 : 0;
        h += '<div class="nt-row static">';
        h += '<div class="nt-row-left"><div class="nt-row-kode">' + esc(pos.kode) + ' · ' + pos.lots + ' lot</div>';
        h += '<div class="nt-row-nama">Beli ' + rp(hargaBeli) + ' · fee ' + rp(pos.fee) + '</div></div>';
        h += '<div class="nt-row-right"><div class="nt-row-harga nt-num ' + (pnl >= 0 ? 'nt-pos' : 'nt-neg') + '">' + rp(harga) + '</div>' +
             '<div class="nt-row-verdict"><span class="nt-mini nt-num ' + (pnl >= 0 ? 'nt-pos' : 'nt-neg') + '">' + (pnl >= 0 ? '+' : '') + angka(pnl, 2) + '%</span></div></div>';
        h += '</div>';
      });
      h += '</div>';
    }
    h += '</div>';

    if (p.riwayat && p.riwayat.length) {
      h += '<div class="nt-card"><div class="nt-card-title">Riwayat Realisasi (' + p.riwayat.length + ')</div><div class="nt-list">';
      p.riwayat.slice().reverse().forEach(function (t) {
        h += '<div class="nt-row static">';
        h += '<div class="nt-row-left"><div class="nt-row-kode">' + esc(t.kode) + ' · ' + esc(t.tgl) + '</div>';
        h += '<div class="nt-row-nama">' + t.lots + ' lot · ' + rp(t.hargaBeli) + ' → ' + rp(t.hargaJual) + '</div></div>';
        h += '<div class="nt-row-right"><div class="nt-row-harga nt-num ' + (t.pnl >= 0 ? 'nt-pos' : 'nt-neg') + '">' + (t.pnl >= 0 ? '+' : '') + rp(t.pnl) + '</div></div>';
        h += '</div>';
      });
      h += '</div></div>';
    }

    h += '<div class="nt-rowbtns">';
    h += '<button class="nt-b nt-b-ghost" data-nv-go="home">‹ Kembali</button>';
    h += '<button class="nt-b nt-b-danger" data-nv-paperreset>Reset Paper Trading</button>';
    h += '</div>';
    return h;
  }

  /* ---------------------------------------------------------
     LAYAR: STRATEGI (WAJIB PERSETUJUAN)
     --------------------------------------------------------- */

  function layarStrategi() {
    var s = C().strategiLoad();
    var menunggu = s.status === 'Menunggu Persetujuan';
    var h = '';
    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Strategi</div>';
    h += '<div class="nt-note">Perubahan parameter <b>tidak langsung aktif</b>. Uji di Backtest V1 vs V2 terlebih dahulu, lalu setujui secara eksplisit.</div>';
    h += '<div class="nt-kv"><span>Status</span><b class="' + (menunggu ? 'nt-warnmini' : 'nt-ok') + '">' + esc(s.status) + '</b></div>';
    h += '<div class="nt-kv"><span>Versi</span><b>v' + esc(s.versi) + '</b></div>';
    h += '<div class="nt-kv"><span>Disetujui</span><b>' + esc(s.disetujuiPada || '-') + '</b></div>';
    if (s.diusulkan) h += '<div class="nt-kv"><span>Diusulkan</span><b>' + esc(s.diusulkan) + '</b></div>';
    h += '</div>';

    h += '<div class="nt-card">';
    h += '<div class="nt-card-title">Usulan Perubahan</div>';
    h += '<div class="nt-fld"><label>Ambang skor Beli (minSkorEntry)</label><input type="number" id="stEntry" class="nt-inp" value="' + s.minSkorEntry + '" inputmode="numeric"></div>';
    h += '<div class="nt-fld"><label>Ambang skor Jual (minSkorJual)</label><input type="number" id="stJual" class="nt-inp" value="' + s.minSkorJual + '" inputmode="numeric"></div>';
    h += '<div class="nt-fld"><label>Multiplier ATR untuk Stop Loss</label><input type="number" id="stSL" class="nt-inp" step="0.1" value="' + s.atrMultSL + '" inputmode="decimal"></div>';
    h += '<div class="nt-fld"><label>Risk/Reward bersih minimal</label><input type="number" id="stRR" class="nt-inp" step="0.1" value="' + s.rrMinimal + '" inputmode="decimal"></div>';
    h += '<button class="nt-b nt-b-soft block" data-nv-usulkan>Ajukan Perubahan</button>';
    h += '</div>';

    if (menunggu) {
      h += '<div class="nt-card nt-approve"><div class="nt-card-title">Persetujuan Diperlukan</div>';
      h += '<div class="nt-note">Periksa dulu lewat Backtest V1 vs V2 sebelum menyetujui.</div>';
      h += '<div class="nt-rowbtns"><button class="nt-b nt-b-ok" data-nv-setujui>Setujui &amp; Terapkan</button>';
      h += '<button class="nt-b nt-b-ghost" data-nv-tolak>Tolak</button></div></div>';
    }

    h += '<div class="nt-rowbtns"><button class="nt-b nt-b-ghost" data-nv-go="backtest">‹ Uji Backtest V1 vs V2</button></div>';
    return h;
  }

  function layarMuat() {
    var h = '<div class="nt-card"><div class="nt-card-title">Memuat Data Pasar…</div>';
    if (M.galat) {
      h += '<div class="nt-warnbox">' + esc(M.galat) + '</div>';
    } else {
      h += '<div class="nt-skel"></div><div class="nt-skel"></div><div class="nt-skel"></div>';
    }
    h += '<button class="nt-b nt-b-soft block" data-nv-muat>Muat Ulang</button></div>';
    h += '<div class="nt-rowbtns"><button class="nt-b nt-b-ghost" data-nv-go="home">‹ Kembali</button></div>';
    return h;
  }

  /* ---------------------------------------------------------
     RENDER & AKSI
     --------------------------------------------------------- */


  function sinkronTab() {
    var aktif = M.view === 'detail' ? 'home'
      : (M.view === 'alert' || M.view === 'alert-saham' || M.view === 'alert-saham2') ? 'alert'
      : M.view;
    w.document.querySelectorAll('#ntTabs .nt-tab').forEach(function (b) {
      var on = b.getAttribute('data-nv-tab') === aktif;
      b.classList.toggle('on', on);
      b.setAttribute('aria-current', on ? 'page' : 'false');
    });
  }

  function render(paksa) {
    var host = $('#ntScreen');
    if (!host) return;
    if (!paksa && M._sedangEdit) return;
    if (M.view === 'alert' || M.view === 'alert-saham' || M.view === 'alert-saham2') {
      if (w.NavaTraderAlert) {
        w.NavaTraderAlert.setPasar(M.pasar);
        w.NavaTraderAlert.render();
        sinkronTab();
        return;
      }
    }
    var body;
    if (!M.pasar && !M.hasil) body = layarMuat();
    else if (M.view === 'detail') body = layarDetail(M.detail);
    else if (M.view === 'backtest') body = layarBacktest();
    else if (M.view === 'paper') body = layarPaper();
    else if (M.view === 'strategi') body = layarStrategi();
    else body = layarHome();
    host.innerHTML = body;
    sinkronTab();
    var sub = $('#ntBarSub');
    if (sub) {
      sub.textContent = M.view === 'home' ? 'AI Analyzer & Risk Engine'
        : M.view === 'detail' ? (M.detail || 'Detail')
        : M.view === 'backtest' ? 'Backtest V1 vs V2'
        : M.view === 'paper' ? 'Paper trading'
        : M.view === 'strategi' ? 'Strategi' : 'Data';
    }
    if (M.view === 'home' || M.view === 'detail') host.scrollTop = 0;
  }

  function go(v, kode) {
    M._sedangEdit = false;
    M.view = v;
    if (kode) M.detail = kode;
    if (v === 'home' && w.NavaTraderAlert && w.NavaTraderAlert._state) {
      w.NavaTraderAlert._state.view = 'alert';
    }
    if (v === 'alert' && w.NavaTraderAlert && w.NavaTraderAlert.open) {
      w.NavaTraderAlert.setPasar(M.pasar);
      sinkronTab();
      w.NavaTraderAlert.open();
      return;
    }
    render();
  }

  function jalankanBacktest() {
    var kode = ($('#btKode') || {}).value;
    M.btKode = kode;
    M.btSL = Number(($('#btSL') || {}).value) || 5;
    M.btTP = Number(($('#btTP') || {}).value) || 10;
    M.btModal = Number(($('#btModal') || {}).value) || 10000000;
    M.btRiskPct = Number(($('#btRisk') || {}).value) || 1.5;
    M.btFeeBeli = Number(($('#btFeeB') || {}).value);
    M.btFeeJual = Number(($('#btFeeJ') || {}).value);
    M.btPajakJual = Number(($('#btTax') || {}).value);
    M.btSlip = Number(($('#btSlip') || {}).value);
    M.btLotSize = Number(($('#btLot') || {}).value) || 100;
    var found = null;
    if (M.pasar && Array.isArray(M.pasar.saham)) {
      M.pasar.saham.forEach(function (s) { if (s.kode === kode) found = s; });
    }
    if (!found) {
      M.bt = { ok: false, pesan: 'Data saham tidak ditemukan.' };
      render();
      return;
    }
    var params = {
      stopPct: M.btSL,
      takePct: M.btTP,
      modal: M.btModal,
      risikoPersen: M.btRiskPct,
      beliFeePersen: (isFinite(M.btFeeBeli) && M.btFeeBeli > 0) ? M.btFeeBeli : 0.15,
      jualFeePersen: (isFinite(M.btFeeJual) && M.btFeeJual > 0) ? M.btFeeJual : 0.25,
      stampDutyPersen: (isFinite(M.btPajakJual) && M.btPajakJual > 0) ? M.btPajakJual : 0.10,
      slippagePersen: (isFinite(M.btSlip) && M.btSlip > 0) ? M.btSlip : 0.15,
      lotSize: M.btLotSize
    };
    if (C().compareBacktestV1V2) {
      M.bt = C().compareBacktestV1V2(found.bar, M.pasar.ihsg && M.pasar.ihsg.bar, C().getConfig(), params);
    } else {
      M.bt = { ok: false, pesan: 'Mesin perbandingan backtest tidak tersedia.' };
    }
    render();
  }

  function sheetPaper(jenis, kode) {
    var a = cariAnalisa(kode);
    if (!a || !a.level) return;
    if (jenis === 'jual') {
      var p = C().paperLoad();
      var ada = p.posisi.some(function (x) { return x.kode === kode; });
      if (!ada) { toast('Tidak ada posisi ' + kode + ' untuk dijual.'); return; }
    }
    var harga = a.level.harga;
    var lotRec = (a.riskPlan && a.riskPlan.maxLots > 0) ? a.riskPlan.maxLots : 1;
    if (!w.App || !w.App.sheet) { toast('Form tidak bisa dibuka.'); return; }
    w.App.sheet(jenis === 'beli' ? 'Simulasi Beli' : 'Simulasi Jual', '', function (body) {
      var nama = w.document.createElement('div');
      nama.className = 'nt-sheet-in';
      nama.innerHTML =
        '<div class="nt-note">Simulasi — tidak mengirim order ke bursa.</div>' +
        '<div class="nt-kv"><span>Saham</span><b>' + esc(kode) + ' — ' + esc(a.nama) + '</b></div>' +
        '<div class="nt-fld"><label>Harga (Rp)</label><input type="number" id="ppHarga" class="nt-inp" value="' + harga + '" inputmode="numeric"></div>' +
        '<div class="nt-fld"><label>Jumlah lot (rekomendasi Risk Engine: ' + lotRec + ' lot)</label>' +
        '<input type="number" id="ppLots" class="nt-inp" value="' + (jenis === 'beli' ? lotRec : 1) + '" min="1" inputmode="numeric"></div>';
      var btn = w.document.createElement('button');
      btn.className = 'nt-b nt-b-primary block';
      btn.textContent = 'Catat Simulasi';
      btn.addEventListener('click', function () {
        var h = Number(w.document.querySelector('#ppHarga').value);
        var l = Number(w.document.querySelector('#ppLots').value);
        var r = C().paperOrder({ kode: kode, nama: a.nama }, jenis, h, l, 'simulasi manual');
        if (!r.ok) { toast(r.pesan); return; }
        w.App.closeSheet();
        toast('Simulasi ' + jenis + ' ' + kode + ' tercatat.');
        M.view = 'paper';
        render();
      });
      body.appendChild(nama);
      body.appendChild(btn);
    });
  }

  function bindGlobal() {
    if (M._bound) return;
    M._bound = true;
    var root = $('#nt');
    if (!root) return;
    root.addEventListener('click', function (e) {
      var t = e.target;
      var el;
      if ((el = t.closest('[data-nv-go]'))) { go(el.getAttribute('data-nv-go')); return; }
      if ((el = t.closest('[data-nv-detail]'))) { go('detail', el.getAttribute('data-nv-detail')); return; }
      if ((el = t.closest('[data-nv-filter]'))) {
        var fv = el.getAttribute('data-nv-filter');
        M.filter = (M.filter === fv && M.view === 'home' && fv !== 'Semua') ? 'Semua' : fv;
        M.view = 'home';
        render();
        return;
      }
      if ((el = t.closest('[data-nv-bttab]'))) {
        M.btTab = el.getAttribute('data-nv-bttab');
        render();
        return;
      }
      if (t.closest('[data-nv-muat]')) { muatPasar(true); return; }
      if (t.closest('[data-nv-runbt]')) { jalankanBacktest(); return; }
      if (t.closest('[data-nv-saverisk]')) {
        var cfgLama = C().getConfig();
        var biayaLama = cfgLama.biaya || {};
        var numAtau = function (id, lama, min, maks) {
          var v = Number(($(id) || {}).value);
          return (isFinite(v) && v >= min && v <= maks) ? v : lama;
        };
        C().setConfig({
          modalAkun: numAtau('#rkModal', cfgLama.modalAkun || 10000000, 100000, 1e12),
          risikoPersen: numAtau('#rkRisk', cfgLama.risikoPersen || 1.5, 0.1, 20),
          biaya: {
            beliFeePersen: numAtau('#rkFeeB', biayaLama.beliFeePersen, 0, 5),
            jualFeePersen: numAtau('#rkFeeJ', biayaLama.jualFeePersen, 0, 5),
            stampDutyPersen: numAtau('#rkTax', biayaLama.stampDutyPersen, 0, 5),
            slippagePersen: numAtau('#rkSlip', biayaLama.slippagePersen, 0, 5),
            lotSize: numAtau('#rkLot', biayaLama.lotSize || 100, 1, 10000)
          }
        });
        if (M.pasar) M.hasil = C().analisaSemua(M.pasar);
        toast('Pengaturan Risk Engine disimpan.');
        M._sedangEdit = false; render(true);
        return;
      }
      if (t.closest('[data-nv-resetrisk]')) {
        C().resetConfig();
        if (M.pasar) M.hasil = C().analisaSemua(M.pasar);
        toast('Risk Engine dikembalikan ke default BEI.');
        render();
        return;
      }
      if ((el = t.closest('[data-nv-paper]'))) {
        var parts = el.getAttribute('data-nv-paper').split('|');
        sheetPaper(parts[0], parts[1]);
        return;
      }
      if (t.closest('[data-nv-paperreset]')) {
        if (w.confirm && !w.confirm('Reset paper trading? Semua posisi simulasi dihapus.')) return;
        C().paperReset(); toast('Paper trading direset.'); M._sedangEdit = false; render(true); return;
      }
      if (t.closest('[data-nv-setmodal]')) {
        var modalBaru = Number(($('#ppModal') || {}).value);
        if (!isFinite(modalBaru) || modalBaru < 100000) {
          toast('Modal minimal Rp100.000, tidak diubah.'); return;
        }
        C().paperSetModal(modalBaru);
        toast('Modal disimpan.');
        M._sedangEdit = false; render(true);
        return;
      }
      if (t.closest('[data-nv-usulkan]')) {
        C().strategiUsulkan({
          minSkorEntry: Number(($('#stEntry') || {}).value),
          minSkorJual: Number(($('#stJual') || {}).value),
          atrMultSL: Number(($('#stSL') || {}).value),
          rrMinimal: Number(($('#stRR') || {}).value)
        });
        toast('Usulan diajukan. Menunggu persetujuanmu.');
        M._sedangEdit = false; render(true);
        return;
      }
      if (t.closest('[data-nv-setujui]')) {
        var r = C().strategiSetujui();
        toast(r.ok ? 'Strategi disetujui & diterapkan.' : r.pesan);
        if (r.ok && M.pasar) M.hasil = C().analisaSemua(M.pasar);
        render();
        return;
      }
      if (t.closest('[data-nv-tolak]')) { C().strategiTolak(); toast('Usulan ditolak.'); render(); return; }
    });
    root.addEventListener('input', function (e) {
      if (e.target && e.target.id !== 'ntSearch' &&
          /INPUT|SELECT|TEXTAREA/.test(e.target.tagName || '')) {
        M._sedangEdit = true;
      }
      if (e.target && e.target.id === 'ntSearch') {
        M.cari = e.target.value;
        var pos = e.target.selectionStart;
        render();
        var box = w.document.querySelector('#ntSearch');
        if (box) {
          box.focus();
          try { box.setSelectionRange(pos, pos); } catch (_x) { /* noop */ }
        }
      }
    });
  }

  function open() {
    var ov = $('#nt');
    if (!ov) return;
    ov.classList.remove('hidden');
    ov.setAttribute('aria-hidden', 'false');
    w.document.body.classList.add('nt-open');
    if (w.TG && w.TG.back) w.TG.back.show(function () { close(); });
    M.view = 'home';
    M.cari = '';
    M.filter = 'Semua';
    var segOpen = kesegaranPasar();
    if (!M.hasil || segOpen.isStale || !M.terakhirMuat ||
        (Date.now() - M.terakhirMuat) > 5 * 60 * 1000) muatPasar(false);
    else {
      updateTagline();
      render();
      try {
        if (Q() && Q().muat) {
          Q().muat(codesWatchlist(), true, false).then(function () {
            if (M.pasar) M.hasil = C().analisaSemua(M.pasar);
            tandaiPaper();
            if (M.view === 'home' || M.view === 'detail') render();
          });
        }
      } catch (_x) { /* noop */ }
    }
  }

  function close() {
    var ov = $('#nt');
    if (!ov) return;
    ov.classList.add('hidden');
    ov.setAttribute('aria-hidden', 'true');
    w.document.body.classList.remove('nt-open');
    if (w.TG && w.TG.back) w.TG.back.hide();
  }

  function init() {
    if (M._inited) return;
    M._inited = true;
    bindGlobal();
    var back = $('#ntBack');
    if (back) back.addEventListener('click', function () {
      if (M.view === 'home') close(); else go('home');
    });
    var rf = $('#ntRefresh');
    if (rf) rf.addEventListener('click', function () { muatPasar(true); });

    var tool = w.document.querySelector('[data-nt-open]');
    if (tool) tool.addEventListener('click', function (e) { e.preventDefault(); open(); });
  }

  function codesWatchlist() {
    return KODE_PASAR.slice();
  }

  w.NavaTraderUI = {
    open: open, close: close, init: init, render: render,
    codesWatchlist: codesWatchlist,
    isOpen: function () {
      var ov = $('#nt');
      return !!(ov && !ov.classList.contains('hidden'));
    },
    _state: M, muatPasar: muatPasar, go: go,
    viewName: function () { return M.view; }
  };
})(typeof window !== 'undefined' ? window : this);
