/* =====================================================================
   NavaTraderQuote - Klien kutipan harga BEI lewat server proxy

   ATURAN KEJUJURAN DATA (WAJIB):
     - Memanggil endpoint server same-origin (/api/quote) sebagai jalur utama.
     - Tidak memakai CORS proxy publik pihak ketiga yang tidak stabil.
     - Tidak pernah mengubah label "Delayed" / "EOD" / "DATA STALE" menjadi "Real-time".
     - Gagal atau basi = tampil jujur "DATA STALE" / "DATA UNAVAILABLE" dan blok sinyal baru.
   ===================================================================== */
(function (w) {
  'use strict';

  var $ = function (s) { return w.document.querySelector(s); };
  var Sync = function () { return w.Sync; };
  var Kesegaran = function () { return w.NavaKesegaran || null; };

  var M = {
    sibuk: false,
    quote: null,
    providerStatus: null,
    waktuAmbil: null,
    galat: '',
    gagalSeq: 0,
    terakhirCoba: 0
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(p) {
    if (w.App && w.App.toast) w.App.toast(p);
  }

  function angkaHarga(n) {
    var v = Number(n);
    if (!isFinite(v)) return '-';
    return Math.round(v).toLocaleString('id-ID');
  }

  function angkaPersen(n) {
    var v = Number(n);
    if (!isFinite(v)) return '-';
    return Math.abs(v).toFixed(2) + '%';
  }

  /** Badge kejujuran tipe data: REAL-TIME / DELAYED / EOD / DATA STALE / DATA UNAVAILABLE. */
  function badgeLive(label) {
    var raw = String(label || 'DATA UNAVAILABLE').trim();
    var up = raw.toUpperCase();
    var cls = 'nt-rt-unavail';
    if (up === 'REAL-TIME') cls = 'nt-rt';
    else if (up === 'DELAYED') cls = 'nt-rt-delayed';
    else if (up === 'EOD') cls = 'nt-rt-eod';
    else if (up === 'DATA STALE' || up.indexOf('STALE') >= 0) cls = 'nt-rt-stale';
    else if (up.indexOf('SENGKETA') >= 0) cls = 'nt-rt-stale';
    return '<span class="nt-rbadge ' + cls + '">' + esc(up) + '</span>';
  }

  function badgeKeyakinan(keyakinan) {
    var k = String(keyakinan || '').toLowerCase();
    var cls = 'nt-key-sedang';
    if (k.indexOf('tinggi') === 0) cls = 'nt-key-tinggi';
    else if (k.indexOf('rendah') === 0) cls = 'nt-key-rendah';
    return '<span class="nt-kbadge ' + cls + '">Keyakinan: ' +
      esc(keyakinan || 'tidak diketahui') + '</span>';
  }

  function fallbackDariPasar(codes, denganIHSG, alasanGagal) {
    var UI = w.NavaTraderUI;
    var pasar = (UI && UI._state && UI._state.pasar) || w._ntPasarCache || null;
    if (!pasar) return null;
    var K = Kesegaran();
    var saham = [];
    var ihsg = null;
    var naik = 0, turun = 0, datar = 0, staleCount = 0;
    var cs = (codes || []).map(function (c) { return String(c || '').trim().toUpperCase(); });

    function dariBar(item, isIhsg) {
      var bar = (item && item.bar) || [];
      if (!bar.length) return null;
      var last = bar[bar.length - 1];
      var prev = bar.length > 1 ? bar[bar.length - 2] : last;
      var price = Number(last.close);
      if (!isFinite(price) || price <= 0) return null;
      var prevClose = Number(prev.close);
      var chg = (isFinite(prevClose) && prevClose > 0) ? ((price - prevClose) / prevClose) * 100 : null;
      var seg = (K && K.nilai) ? K.nilai(last.tgl) : { dataType: 'DATA STALE', isStale: true, signalBlocked: true, label: 'DATA STALE' };
      // Karena ini fallback lokal saat server quote gagal, jangan pernah label sebagai REAL-TIME.
      var dataType = seg.isStale ? 'DATA STALE' : 'EOD';
      if (dataType === 'DATA STALE') staleCount++;
      if (typeof chg === 'number') {
        if (chg > 0.001) naik++;
        else if (chg < -0.001) turun++;
        else datar++;
      }
      return {
        ok: true,
        kode: isIhsg ? 'IHSG' : item.kode,
        harga: price,
        previousClose: isFinite(prevClose) ? prevClose : null,
        perubahan: chg,
        volume: last.volume || 0,
        volumeSesi: last.volume || 0,
        labelData: dataType,
        dataType: dataType,
        isStale: dataType === 'DATA STALE',
        isDelayed: true,
        signalBlocked: dataType === 'DATA STALE',
        blockReason: dataType === 'DATA STALE'
          ? ('Server quote gagal (' + (alasanGagal || 'offline') + '). Data lokal per ' + (last.tgl || '-') + ' sudah basi.')
          : '',
        keyakinan: dataType === 'DATA STALE' ? 'rendah' : 'sedang',
        keteranganData: dataType === 'DATA STALE'
          ? 'Bar harian tersimpan (' + (last.tgl || '-') + ') sudah basi'
          : 'Bar harian terbaru (' + (last.tgl || '-') + ') dari Yahoo Finance',
        waktuDataWIB: last.tgl ? (last.tgl + ' (EOD)') : 'Tanggal tidak diketahui',
        marketDateWIB: last.tgl || null,
        sumber: dataType === 'DATA STALE' ? 'Bar tersimpan basi' : 'Yahoo Finance (bar harian)',
        dariCacheBasi: dataType === 'DATA STALE',
        alasanLabel: dataType === 'DATA STALE'
          ? 'Endpoint quote tidak terjangkau dan bar tersimpan sudah basi'
          : 'Harga penutupan/terakhir bar harian Yahoo (tertunda, bukan tick real-time)'
      };
    }

    if (Array.isArray(pasar.saham)) {
      pasar.saham.forEach(function (s) {
        if (cs.length && cs.indexOf(String(s.kode).toUpperCase()) === -1) return;
        var qd = dariBar(s, false);
        if (qd) saham.push(qd);
      });
    }
    if (denganIHSG !== false && pasar.ihsg) {
      ihsg = dariBar(pasar.ihsg, true);
    }
    if (!saham.length && !ihsg) return null;

    var dtMain = ihsg ? ihsg.dataType : (staleCount === saham.length ? 'DATA STALE' : 'EOD');
    var kondisi = ihsg && typeof ihsg.perubahan === 'number'
      ? (ihsg.perubahan > 0.3 ? 'Bullish (+' + ihsg.perubahan.toFixed(2) + '%)'
        : ihsg.perubahan < -0.3 ? 'Bearish (' + ihsg.perubahan.toFixed(2) + '%)'
          : 'Sideways (' + (ihsg.perubahan >= 0 ? '+' : '') + ihsg.perubahan.toFixed(2) + '%)')
      : 'Data tidak tersedia';

    return {
      ok: true,
      saham: saham,
      ihsg: ihsg,
      gagal: [],
      dariCache: true,
      provider: 'local-fallback',
      ringkasan: {
        jumlahBerhasil: saham.length + (ihsg ? 1 : 0),
        jumlahDiminta: (cs.length || saham.length) + (denganIHSG !== false ? 1 : 0),
        labelDataIHSG: dtMain,
        kondisiIHSG: kondisi,
        waktuDataIHSG: ihsg ? ihsg.waktuDataWIB : '-',
        naik: naik, turun: turun, datar: datar,
        staleCount: staleCount,
        keyakinanIHSG: dtMain === 'DATA STALE' ? 'rendah' : 'sedang',
        statusBursa: (K && K.statusBursaWIB) ? K.statusBursaWIB() : null
      },
      sumber: dtMain === 'DATA STALE' ? 'Bar tersimpan basi (fallback)' : 'Yahoo Finance (bar harian terbaru)',
      catatan: dtMain === 'DATA STALE'
        ? 'Data segar tidak terjangkau (' + (alasanGagal || 'gangguan jaringan') + '). ' +
          'Yang tampil penutupan bar lama — sinyal aksi baru diblokir sampai data segar masuk.'
        : 'Harga dari bar harian terbaru Yahoo Finance. Saat jam bursa umumnya ' +
          'tertunda ±10-15 menit, bukan feed resmi BEI dan bukan real-time tick.'
    };
  }

  function gabungQuote(lama, baru) {
    if (!baru) return lama;
    if (!lama) return baru;
    var peta = {};
    var urutan = [];
    function taruh(s) {
      if (!s || !s.kode) return;
      var k = String(s.kode).toUpperCase();
      if (!(k in peta)) urutan.push(k);
      peta[k] = s;
    }
    (lama.saham || []).forEach(taruh);
    (baru.saham || []).forEach(taruh);
    return {
      ok: true,
      saham: urutan.map(function (k) { return peta[k]; }),
      ihsg: baru.ihsg || lama.ihsg || null,
      gagal: baru.gagal || [],
      provider: baru.provider || lama.provider || 'yahoo',
      providerStatus: baru.providerStatus || lama.providerStatus || null,
      ringkasan: baru.ringkasan || lama.ringkasan || {},
      sumber: baru.sumber || lama.sumber || '',
      catatan: baru.catatan || '',
      dariCache: !!baru.dariCache
    };
  }

  function fetchJsonWithTimeout(url, timeoutMs) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 12000) : null;
    return w.fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (resp) {
        if (timer) clearTimeout(timer);
        return resp.json().then(function (json) {
          if (!resp.ok) {
            var err = new Error((json && json.error) || ('HTTP ' + resp.status));
            err.status = resp.status;
            throw err;
          }
          return json;
        });
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        throw err;
      });
  }

  function muatProviderStatus() {
    return fetchJsonWithTimeout('/api/provider-status', 6000)
      .then(function (r) {
        if (r && r.ok) M.providerStatus = r;
        return r;
      })
      .catch(function () { return null; });
  }

  function muatQuote(codes, denganIHSG, force) {
    if (M.sibuk) return Promise.resolve();
    var cs = (codes || []).map(function (c) { return String(c || '').trim().toUpperCase(); })
      .filter(function (c) { return c && c !== 'IHSG' && c !== '^JKSE'; })
      .slice(0, 20);
    var q = '/api/quote?ihsg=' + (denganIHSG === false ? '0' : '1');
    if (cs.length) q += '&codes=' + encodeURIComponent(cs.join(','));
    if (force) q += '&force=1';

    M.sibuk = true;
    M.galat = '';
    M.terakhirCoba = Date.now();

    // Jalur utama: endpoint server same-origin /api/quote (bukan proxy CORS publik).
    var reqPromise = fetchJsonWithTimeout(q, 15000)
      .catch(function (sameOriginErr) {
        var S = Sync();
        if (S && S.mascimApi && typeof S.isConfigured === 'function' && S.isConfigured()) {
          return S.mascimApi('GET', q).catch(function () { throw sameOriginErr; });
        }
        throw sameOriginErr;
      });

    return reqPromise
      .then(function (r) {
        if (r && r.ok) {
          M.gagalSeq = 0;
          M.galat = '';
          M.quote = gabungQuote(M.quote, r);
          if (r.providerStatus) M.providerStatus = r.providerStatus;
          M.waktuAmbil = Date.now();
          var ring = M.quote.ringkasan || {};
          var label = ring.labelDataIHSG || 'DELAYED';
          toast((r.dariCache ? 'Cache ' : 'Diperbarui ') + label + ' · ' +
            (ring.jumlahBerhasil || 0) + '/' + (ring.jumlahDiminta || 0) + ' simbol');
        } else {
          throw new Error((r && r.error) || 'Respons kutipan tidak valid');
        }
      })
      .catch(function (err) {
        var msg = (err && err.message) || 'Gagal mengambil kutipan dari server';
        var fb = fallbackDariPasar(cs, denganIHSG, msg);
        if (fb && fb.ok) {
          M.gagalSeq++;
          M.galat = '';
          M.quote = gabungQuote(M.quote, fb);
          M.waktuAmbil = Date.now();
        } else {
          M.gagalSeq++;
          M.galat = msg;
        }
      })
      .then(function () {
        M.sibuk = false;
        if (w.NavaTraderUI && w.NavaTraderUI.render) {
          try { w.NavaTraderUI.render(); } catch (_err) { /* noop */ }
        }
      });
  }

  function cari(kode) {
    var q = M.quote;
    if (!q) return null;
    var k = String(kode || '').toUpperCase();
    var arr = q.saham || [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && String(arr[i].kode || '').toUpperCase() === k) return arr[i];
    }
    var ih = q.ihsg;
    if (ih && ih.ok && String(ih.kode || 'IHSG').toUpperCase() === k) return ih;
    return null;
  }

  function ihsg() {
    return (M.quote && M.quote.ihsg) || null;
  }

  function isSymbolBlocked(kode) {
    var q = cari(kode);
    if (!q) return false;
    return Boolean(q.signalBlocked || q.isStale || q.dariCacheBasi ||
      q.dataType === 'DATA STALE' || q.dataType === 'DATA UNAVAILABLE');
  }

  function hargaLive(kode) {
    var q = cari(kode);
    if (!q || !q.ok) return null;
    return {
      harga: q.harga,
      previousClose: q.previousClose || null,
      perubahan: q.perubahan,
      volume: q.volumeSesi != null ? q.volumeSesi : q.volume,
      labelData: q.dataType || q.labelData || 'DATA UNAVAILABLE',
      dataType: q.dataType || q.labelData || 'DATA UNAVAILABLE',
      isStale: !!q.isStale,
      isDelayed: q.isDelayed !== false,
      signalBlocked: !!q.signalBlocked,
      blockReason: q.blockReason || '',
      keyakinan: q.keyakinan || 'tidak diketahui',
      jumlahSumber: q.jumlahSumber || 1,
      dariCacheBasi: !!q.dariCacheBasi,
      keterangan: q.keteranganData || '',
      waktuDataWIB: q.waktuDataWIB || '',
      marketDateWIB: q.marketDateWIB || null,
      sumber: q.sumber || '',
      provider: q.provider || '',
      alasan: q.alasanLabel || ''
    };
  }

  function barisLive(kode) {
    var l = hargaLive(kode);
    if (!l) return '';
    var h = '<div class="nt-live">';
    h += '<span class="nt-live-harga">' + angkaHarga(l.harga) + '</span>';
    if (typeof l.perubahan === 'number') {
      h += '<span class="nt-live-chg ' + (l.perubahan >= 0 ? 'up' : 'down') + '">' +
        (l.perubahan >= 0 ? '▲ +' : '▼ ') + angkaPersen(l.perubahan) + '</span>';
    }
    h += badgeLive(l.dataType);
    if (l.waktuDataWIB) {
      h += '<span class="nt-live-waktu">' + esc(l.waktuDataWIB) + '</span>';
    }
    h += '</div>';
    if (l.signalBlocked && l.blockReason) {
      h += '<div class="nt-note nt-err">' + esc(l.blockReason) + '</div>';
    }
    return h;
  }

  function panelRefresh() {
    var h = '<div class="nt-card nt-rtpanel">';
    h += '<div class="nt-card-title">Status Data &amp; Provider Pasar</div>';

    var ps = M.providerStatus;
    var K = Kesegaran();
    var bei = (ps && ps.beiMarket) || ((K && K.statusBursaWIB) ? K.statusBursaWIB() : null);

    if (bei) {
      h += '<div class="nt-kv"><span>Status Bursa BEI</span><b><span class="nt-rbadge ' +
        (bei.open || bei.buka ? 'nt-rt' : bei.status === 'ISTIRAHAT' ? 'nt-rt-delayed' : 'nt-rt-eod') + '">' +
        esc(bei.status) + '</span> ' + esc(bei.jamWIB || '') + '</b></div>';
    }
    if (ps) {
      var adapters = ps.adapters || {};
      var slotTxt = 'Yahoo Finance (Aktif)' +
        (adapters.apicoid && adapters.apicoid.configured
          ? ' · API.co.id (Siap)'
          : ' · API.co.id (Opsional, env belum diisi)');
      h += '<div class="nt-kv"><span>Adapter Provider</span><b>' + esc(String(ps.active || 'yahoo').toUpperCase()) + '</b></div>';
      h += '<div class="nt-note">' + esc(slotTxt) + '</div>';
    }

    if (M.sibuk) {
      h += '<div class="nt-note">Mengambil kutipan dari server...</div>';
    } else if (M.galat) {
      h += '<div class="nt-note nt-err">DATA UNAVAILABLE: ' + esc(M.galat) + '</div>';
    } else if (!M.quote) {
      h += '<div class="nt-note">Kutipan terbaru belum dimuat. Ketuk tombol di bawah untuk sinkronisasi lewat server.</div>';
    } else {
      var ring = M.quote.ringkasan || {};
      h += '<div class="nt-kv"><span>Tipe Data IHSG</span><b>' + badgeLive(ring.labelDataIHSG || 'DATA UNAVAILABLE') + '</b></div>';
      if (ring.keyakinanIHSG) {
        h += '<div class="nt-kv"><span>Keyakinan Data</span><b>' + badgeKeyakinan(ring.keyakinanIHSG) + '</b></div>';
      }
      h += '<div class="nt-kv"><span>Arah Harian IHSG</span><b>' + esc(ring.kondisiIHSG || 'Data tidak tersedia') + '</b></div>';
      h += '<div class="nt-kv"><span>Waktu Data (WIB)</span><b>' + esc(ring.waktuDataIHSG || '-') + '</b></div>';
      h += '<div class="nt-kv"><span>Naik / Turun / Datar</span><b>' +
        (ring.naik || 0) + ' / ' + (ring.turun || 0) + ' / ' + (ring.datar || 0) + '</b></div>';
      h += '<div class="nt-kv"><span>Berhasil / Diminta</span><b>' +
        (ring.jumlahBerhasil || 0) + ' / ' + (ring.jumlahDiminta || 0) + '</b></div>';
      h += '<div class="nt-kv"><span>Sumber</span><b>' + esc(M.quote.sumber || 'DATA UNAVAILABLE') + '</b></div>';
      if (M.waktuAmbil) {
        var t = new Date(M.waktuAmbil);
        h += '<div class="nt-kv"><span>Diambil</span><b>' + esc(isNaN(t) ? '-' : t.toLocaleString('id-ID')) + '</b></div>';
      }
      if (M.quote.catatan) {
        h += '<div class="nt-note">' + esc(M.quote.catatan) + '</div>';
      }
      var gagal = M.quote.gagal || [];
      if (gagal.length) {
        h += '<div class="nt-note nt-err">Gagal diambil (' + gagal.length + '): ' +
          esc(gagal.map(function (g) { return g.kode; }).join(', ')) + '. Sinyal baru untuk simbol gagal/basi diblokir.</div>';
      }
      var basi = (M.quote.saham || []).filter(function (q) { return q && (q.isStale || q.dariCacheBasi); });
      if (basi.length) {
        h += '<div class="nt-note nt-err">DATA STALE (' + basi.length + ' simbol): ' +
          esc(basi.map(function (q) { return q.kode; }).join(', ')) + '.</div>' +
          '<div class="nt-note">Artinya: data ' + basi.length + ' saham itu sudah basi ' +
          '(bukan data sesi terakhir), jadi sinyal beli/jual baru sengaja diblokir ' +
          'supaya tidak mengambil keputusan dari harga lama. Ketuk Refresh Kutipan ' +
          'untuk menarik data terbaru.</div>';
      }
    }

    h += '<div class="nt-rowbtns">';
    h += '<button class="nt-b nt-b-primary" data-nv-quote-refresh' + (M.sibuk ? ' disabled' : '') + '>' +
      (M.sibuk ? 'Memuat...' : 'Refresh Data Terbaru') + '</button>';
    h += '</div>';
    h += '<div class="nt-note">Hanya untuk analisis &amp; rekomendasi. Data delayed/EOD tidak pernah dilabeli real-time. Tidak ada transaksi otomatis.</div>';
    h += '</div>';
    return h;
  }

  function panelRefreshSatu(kode) {
    if (!kode) return '';
    var h = '<div class="nt-card nt-rtpanel nt-rtpanel-1">';
    h += '<div class="nt-card-title">Kutipan Terakhir (' + esc(kode) + ')</div>';
    var live = barisLive(kode);
    if (live) h += live;
    else if (M.sibuk) h += '<div class="nt-note">Mengambil data...</div>';
    else h += '<div class="nt-note">Belum ada kutipan terbaru untuk ' + esc(kode) + '.</div>';
    if (M.galat && !live) h += '<div class="nt-note nt-err">' + esc(M.galat) + '</div>';
    h += '<div class="nt-rowbtns">';
    h += '<button class="nt-b nt-b-primary" data-nv-quote-refresh data-nv-quote-codes="' + esc(kode) + '"' +
      (M.sibuk ? ' disabled' : '') + '>' + (M.sibuk ? 'Memuat...' : 'Refresh ' + esc(kode)) + '</button>';
    h += '</div></div>';
    return h;
  }

  function bindGlobal() {
    w.document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-nv-quote-refresh]') : null;
      if (!btn) return;
      e.preventDefault();
      var attr = btn.getAttribute && btn.getAttribute('data-nv-quote-codes');
      var codes = attr ? attr.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [];
      if (!codes.length && w.NavaTraderUI) {
        if (w.NavaTraderUI.codesWatchlist) codes = w.NavaTraderUI.codesWatchlist() || [];
        if (!codes.length && w.NavaTraderUI._state && w.NavaTraderUI._state.pasar && w.NavaTraderUI._state.pasar.saham) {
          codes = w.NavaTraderUI._state.pasar.saham.map(function (s) { return s.kode; });
        }
      }
      if (w.NavaTraderUI && w.NavaTraderUI.muatPasar) {
        w.NavaTraderUI.muatPasar(true);
      } else {
        muatQuote(codes, true, true);
      }
    });
  }

  function init() {
    if (M._inited) return;
    M._inited = true;
    bindGlobal();
    muatProviderStatus();
  }

  w.NavaTraderQuote = {
    init: init,
    muat: muatQuote,
    muatProviderStatus: muatProviderStatus,
    cari: cari,
    ihsg: ihsg,
    hargaLive: hargaLive,
    isSymbolBlocked: isSymbolBlocked,
    panelRefresh: panelRefresh,
    panelRefreshSatu: panelRefreshSatu,
    barisLive: barisLive,
    badgeLive: badgeLive,
    badgeKeyakinan: badgeKeyakinan,
    gabungQuote: gabungQuote,
    state: M,
    _M: M
  };
})(typeof window !== 'undefined' ? window : this);