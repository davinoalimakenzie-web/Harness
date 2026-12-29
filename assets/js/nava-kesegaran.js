/* =====================================================================
   nava-kesegaran.js - Menghitung kesegaran & kelayakan data pasar BEI

   PRINSIP KEJUJURAN DATA:
     - Data lama / gagal TIDAK BOLEH ditampilkan sebagai REAL-TIME.
     - Status resmi: REAL-TIME | DELAYED | EOD | DATA STALE | DATA UNAVAILABLE.
     - Jika status DATA STALE atau DATA UNAVAILABLE, flag signalBlocked = true
       sehingga mesin analisis memblokir sinyal aksi baru (BUY/ACCUMULATION/SELL).
   ===================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NavaKesegaran = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ZONA_WIB = 7 * 3600 * 1000;

  function tglKeEpoch(tgl) {
    var p = String(tgl || '').slice(0, 10).split('-');
    if (p.length !== 3) return null;
    var y = +p[0], m = +p[1], d = +p[2];
    if (!y || !m || !d) return null;
    return Date.UTC(y, m - 1, d) - ZONA_WIB;
  }

  function epochKeTgl(ms) {
    var d = new Date(ms + ZONA_WIB);
    return d.getUTCFullYear() + '-' +
      String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(d.getUTCDate()).padStart(2, '0');
  }

  function hariDalamMinggu(ms) {
    return new Date(ms + ZONA_WIB).getUTCDay();
  }

  function statusBursaWIB(msSekarang) {
    var now = typeof msSekarang === 'number' ? msSekarang : Date.now();
    var wib = new Date(now + ZONA_WIB);
    var day = wib.getUTCDay();
    var jam = wib.getUTCHours();
    var menit = wib.getUTCMinutes();
    var total = jam * 60 + menit;
    var buka = false;
    var status = 'TUTUP';
    var sesi = 'Di luar jam bursa';

    if (day >= 1 && day <= 4) {
      if (total >= 540 && total < 720) { buka = true; status = 'BUKA'; sesi = 'Sesi 1 (Sen–Kam)'; }
      else if (total >= 720 && total < 810) { status = 'ISTIRAHAT'; sesi = 'Istirahat Siang'; }
      else if (total >= 810 && total < 950) { buka = true; status = 'BUKA'; sesi = 'Sesi 2 (Sen–Kam)'; }
      else if (total >= 950 && total <= 965) { buka = true; status = 'BUKA'; sesi = 'Pre/Post-Closing'; }
      else if (total < 540) sesi = 'Pra-pembukaan';
      else sesi = 'Pasar sudah tutup';
    } else if (day === 5) {
      if (total >= 540 && total < 690) { buka = true; status = 'BUKA'; sesi = 'Sesi 1 (Jumat)'; }
      else if (total >= 690 && total < 840) { status = 'ISTIRAHAT'; sesi = 'Istirahat Jumat'; }
      else if (total >= 840 && total < 950) { buka = true; status = 'BUKA'; sesi = 'Sesi 2 (Jumat)'; }
      else if (total >= 950 && total <= 965) { buka = true; status = 'BUKA'; sesi = 'Pre/Post-Closing'; }
      else if (total < 540) sesi = 'Pra-pembukaan';
      else sesi = 'Pasar sudah tutup';
    } else {
      sesi = 'Akhir pekan (bursa tutup)';
    }

    return {
      status: status,
      buka: buka,
      sesi: sesi,
      hariKerja: day >= 1 && day <= 5,
      tglWIB: epochKeTgl(now),
      jamWIB: String(jam).padStart(2, '0') + ':' + String(menit).padStart(2, '0') + ' WIB'
    };
  }

  function sesiTerlewat(tglData, msSekarang) {
    var mulai = tglKeEpoch(tglData);
    if (mulai == null) return null;
    var akhir = epochKeTgl(typeof msSekarang === 'number' ? msSekarang : Date.now());
    var akhirE = tglKeEpoch(akhir);
    if (akhirE == null) return null;
    if (akhirE <= mulai) return 0;

    var n = 0;
    var cur = mulai;
    while (cur < akhirE) {
      cur += 86400000;
      var h = hariDalamMinggu(cur);
      if (h !== 0 && h !== 6) n++;
    }
    return n;
  }

  function nilai(tglData, msSekarang) {
    var now = typeof msSekarang === 'number' ? msSekarang : Date.now();
    var hariIni = epochKeTgl(now);
    var bursa = statusBursaWIB(now);

    if (!tglData) {
      return {
        status: 'tidak diketahui',
        dataType: 'DATA UNAVAILABLE',
        tglData: null,
        sesiTerlewat: null,
        isStale: true,
        signalBlocked: true,
        label: 'DATA UNAVAILABLE',
        detail: 'Data pasar tidak mencantumkan tanggal bar terakhir. Sinyal aksi baru diblokir.',
        warna: 'bahaya'
      };
    }

    var tglBersih = String(tglData).slice(0, 10);
    if (tglBersih === hariIni) {
      var jenisHariIni = bursa.buka ? 'DELAYED' : 'EOD';
      return {
        status: 'segar',
        dataType: jenisHariIni,
        tglData: tglBersih,
        sesiTerlewat: 0,
        isStale: false,
        signalBlocked: false,
        label: jenisHariIni + ' · ' + tglBersih,
        detail: bursa.buka
          ? 'Bar bertanggal hari ini (sumber gratis umumnya tertunda ±10–15 menit).'
          : 'Bar penutupan (EOD) bertanggal hari ini.',
        warna: bursa.buka ? 'warn' : 'ok'
      };
    }

    var sesi = sesiTerlewat(tglBersih, now);
    if (sesi == null) {
      return {
        status: 'tidak diketahui',
        dataType: 'DATA UNAVAILABLE',
        tglData: tglBersih,
        sesiTerlewat: null,
        isStale: true,
        signalBlocked: true,
        label: 'DATA UNAVAILABLE (' + tglBersih + ')',
        detail: 'Format tanggal data tidak valid. Sinyal aksi baru diblokir.',
        warna: 'bahaya'
      };
    }

    if (sesi === 1) {
      return {
        status: 'kemarin',
        dataType: bursa.buka ? 'DATA STALE' : 'EOD',
        tglData: tglBersih,
        sesiTerlewat: 1,
        isStale: bursa.buka,
        signalBlocked: false,
        label: 'EOD · ' + tglBersih + ' (1 sesi lalu)',
        detail: bursa.buka
          ? 'Bar harian berasal dari sesi kemarin sementara bursa sedang buka. Gunakan kutipan terbaru sebelum bertindak.'
          : 'Bar terakhir dari sesi bursa sebelumnya (normal saat bursa tutup/libur).',
        warna: 'warn'
      };
    }

    return {
      status: 'terlambat',
      dataType: 'DATA STALE',
      tglData: tglBersih,
      sesiTerlewat: sesi,
      isStale: true,
      signalBlocked: true,
      label: 'DATA STALE · ' + tglBersih + ' (' + sesi + ' sesi lalu)',
      detail: 'Bar terakhir sudah ' + sesi + ' sesi bursa lalu. Sinyal aksi baru diblokir sampai data berhasil diperbarui.',
      warna: 'bahaya'
    };
  }

  function nilaiQuote(quoteObj) {
    if (!quoteObj || !quoteObj.ok || !(Number(quoteObj.harga) > 0)) {
      return {
        dataType: 'DATA UNAVAILABLE',
        isStale: true,
        signalBlocked: true,
        reason: 'Kutipan harga tidak tersedia.'
      };
    }
    var dt = String(quoteObj.dataType || quoteObj.labelData || '').toUpperCase();
    var stale = Boolean(quoteObj.isStale || quoteObj.dariCacheBasi || dt === 'DATA STALE' || dt === 'DATA UNAVAILABLE');
    var blocked = Boolean(quoteObj.signalBlocked || stale);
    return {
      dataType: dt || (stale ? 'DATA STALE' : 'DELAYED'),
      isStale: stale,
      signalBlocked: blocked,
      reason: quoteObj.blockReason || (stale ? 'Data kutipan basi atau gagal diperbarui.' : '')
    };
  }

  return {
    nilai: nilai,
    nilaiQuote: nilaiQuote,
    statusBursaWIB: statusBursaWIB,
    sesiTerlewat: sesiTerlewat,
    tglKeEpoch: tglKeEpoch,
    epochKeTgl: epochKeTgl,
    hariDalamMinggu: hariDalamMinggu
  };
});