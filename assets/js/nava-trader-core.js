/* =========================================================
   nava-trader-core.js - Mesin Analisa AI Stock Analyzer BEI
   (NAVA TRADER PRO)

   TRANSAKSI OTOMATIS: TIDAK ADA.
   Modul ini murni menganalisa dan memberi rekomendasi berbasis
   data yang tersedia dan tervalidasi. Tidak pernah mengarang
   data atau menjamin profit.
   ========================================================= */
(function (w) {
  'use strict';

  /* ---------------------------------------------------------
     1. KONSTANTA & KONFIGURASI
     --------------------------------------------------------- */

  var SUMBER = {
    yahoo: {
      id: 'yahoo',
      nama: 'Yahoo Finance (chart API, server)',
      url: 'https://finance.yahoo.com',
      jenis: 'EOD',
      catatan: 'Data historis OHLCV harian (bukan real-time tick). Saat jam bursa, kutipan Yahoo umumnya delayed ±10–15 menit.'
    },
    apicoid: {
      id: 'apicoid',
      nama: 'API.co.id (IDX v2, server)',
      url: 'https://api.co.id',
      jenis: 'DELAYED',
      catatan: 'Data terstruktur pihak ketiga melalui API.co.id.'
    }
  };

  var BIAYA_DEFAULT = {
    beliFeePersen: 0.15,
    jualFeePersen: 0.25,
    minFee: 0,
    minBuyLot: 1,
    lotSize: 100,
    slippagePersen: 0.15,
    stampDutyPersen: 0.10 // PPh final 0,1% khusus penjualan BEI
  };

  var DEFAULT_CONFIG = {
    biaya: BIAYA_DEFAULT,
    modalAkun: 10000000,
    risikoPersen: 1.5,
    atrMultSL: 1.8,
    rrMinimal: 1.5,
    minSkorEntry: 62,
    minSkorJual: 38,
    maksPeriodeEvaluasi: 500
  };

  var CONFIG_KEY = 'nava.trader.risk.v1';
  var cacheConfig = null;

  function clone(o) {
    if (o === null || typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(clone);
    var r = {};
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = clone(o[k]);
    return r;
  }

  function loadRiskConfig() {
    var base = clone(DEFAULT_CONFIG);
    try {
      var raw = w.localStorage ? w.localStorage.getItem(CONFIG_KEY) : null;
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          ['modalAkun', 'risikoPersen', 'atrMultSL', 'rrMinimal', 'minSkorEntry', 'minSkorJual'].forEach(function (k) {
            if (isFinite(Number(parsed[k])) && Number(parsed[k]) > 0) base[k] = Number(parsed[k]);
          });
          if (parsed.biaya && typeof parsed.biaya === 'object') {
            ['beliFeePersen', 'jualFeePersen', 'minFee', 'minBuyLot', 'lotSize', 'slippagePersen', 'stampDutyPersen'].forEach(function (b) {
              var nv = Number(parsed.biaya[b]);
              if (isFinite(nv) && nv >= 0) base.biaya[b] = nv;
            });
            if (base.biaya.lotSize < 1) base.biaya.lotSize = 100;
            if (base.biaya.minBuyLot < 1) base.biaya.minBuyLot = 1;
          }
        }
      }
    } catch (_e) {}
    return base;
  }

  function saveRiskConfig() {
    try {
      if (w.localStorage && cacheConfig) w.localStorage.setItem(CONFIG_KEY, JSON.stringify(cacheConfig));
    } catch (_e) {}
  }

  function getConfig() {
    if (!cacheConfig) cacheConfig = loadRiskConfig();
    return cacheConfig;
  }

  function setConfig(patch) {
    var c = getConfig();
    if (patch && typeof patch === 'object') {
      for (var k in patch) {
        if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
        var v = patch[k];
        if (k === 'biaya' && v && typeof v === 'object') {
          for (var b in v) {
            if (!Object.prototype.hasOwnProperty.call(v, b)) continue;
            var nb = Number(v[b]);
            if (isFinite(nb) && nb >= 0) c.biaya[b] = nb;
          }
          if (c.biaya.lotSize < 1) c.biaya.lotSize = 100;
          if (c.biaya.minBuyLot < 1) c.biaya.minBuyLot = 1;
        } else {
          var nv = Number(v);
          if (isFinite(nv)) c[k] = nv;
        }
      }
    }
    saveRiskConfig();
    return clone(c);
  }

  function resetConfig() {
    cacheConfig = clone(DEFAULT_CONFIG);
    saveRiskConfig();
    return getConfig();
  }

  /* ---------------------------------------------------------
     2. UTILITAS NUMERIK & FRAKSI HARGA BEI
     --------------------------------------------------------- */

  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function num(x, fb) { var n = Number(x); return isFinite(n) ? n : (fb === undefined ? 0 : fb); }
  function round(n, d) { var f = Math.pow(10, d === undefined ? 2 : d); return Math.round(num(n) * f) / f; }
  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }

  function fraksiBEI(harga) {
    var h = num(harga);
    if (h < 200) return 1;
    if (h < 500) return 2;
    if (h < 2000) return 5;
    if (h < 5000) return 10;
    return 25;
  }

  function bulatFraksiBEI(harga, mode) {
    var h = num(harga);
    if (h <= 0) return 0;
    var tick = fraksiBEI(h);
    if (mode === 'floor') return Math.max(tick, Math.floor(h / tick) * tick);
    if (mode === 'ceil') return Math.ceil(h / tick) * tick;
    return Math.max(tick, Math.round(h / tick) * tick);
  }

  function mean(a) {
    if (!a || !a.length) return 0;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += num(a[i]);
    return s / a.length;
  }

  function percentile(arr, p) {
    var valid = (arr || []).filter(isNum).sort(function (a, b) { return a - b; });
    if (!valid.length) return null;
    var idx = clamp((p / 100) * (valid.length - 1), 0, valid.length - 1);
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    if (lo === hi) return valid[lo];
    return valid[lo] + (valid[hi] - valid[lo]) * (idx - lo);
  }

  function sma(arr, n) {
    var out = new Array(arr.length);
    for (var i = 0; i < arr.length; i++) out[i] = null;
    if (n <= 0) return out;
    var sum = 0;
    for (var j = 0; j < arr.length; j++) {
      sum += num(arr[j]);
      if (j >= n) sum -= num(arr[j - n]);
      if (j >= n - 1) out[j] = sum / n;
    }
    return out;
  }

  function ema(arr, n) {
    var out = new Array(arr.length);
    for (var i = 0; i < arr.length; i++) out[i] = null;
    if (n <= 0 || !arr.length) return out;
    var k = 2 / (n + 1);
    var prev = num(arr[0]);
    out[0] = prev;
    for (var j = 1; j < arr.length; j++) {
      prev = num(arr[j]) * k + prev * (1 - k);
      out[j] = prev;
    }
    return out;
  }

  function atr(high, low, close, n) {
    var tr = new Array(close.length);
    for (var i = 0; i < close.length; i++) tr[i] = null;
    if (!close.length) return { tr: tr, atr: sma(tr, n) };
    tr[0] = num(high[0]) - num(low[0]);
    for (var j = 1; j < close.length; j++) {
      var h = num(high[j]), l = num(low[j]), pc = num(close[j - 1]);
      tr[j] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
    var trClean = tr.map(function (x) { return x === null ? 0 : x; });
    return { tr: tr, atr: sma(trClean, n) };
  }

  function rsi(close, n) {
    var out = new Array(close.length);
    for (var i = 0; i < close.length; i++) out[i] = null;
    if (close.length < 2) return out;
    var gain = 0, loss = 0;
    for (var j = 1; j < close.length; j++) {
      var d = num(close[j]) - num(close[j - 1]);
      var g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
      if (j <= n) {
        gain += g; loss += l;
        if (j < n) continue;
        gain /= n; loss /= n;
      } else {
        gain = (gain * (n - 1) + g) / n;
        loss = (loss * (n - 1) + l) / n;
      }
      if (loss === 0) out[j] = 100;
      else { var rs = gain / loss; out[j] = 100 - (100 / (1 + rs)); }
    }
    return out;
  }

  function macd(close, fast, slow, signal) {
    var ef = ema(close, fast), es = ema(close, slow);
    var line = close.map(function (_, i) {
      return (ef[i] === null || es[i] === null) ? null : ef[i] - es[i];
    });
    var valid = line.filter(function (x) { return x !== null; });
    var sigValid = ema(valid, signal);
    var sig = new Array(close.length);
    for (var i = 0; i < close.length; i++) sig[i] = null;
    var hist = line.map(function () { return null; });
    var off = close.length - valid.length;
    for (var j = 0; j < sigValid.length; j++) {
      sig[j + off] = sigValid[j];
      var v = line[j + off], s = sigValid[j];
      hist[j + off] = (v === null || s === null) ? null : v - s;
    }
    return { line: line, signal: sig, hist: hist };
  }

  function bollinger(close, n, mult) {
    var mid = sma(close, n);
    var up = new Array(close.length);
    var lo = new Array(close.length);
    var width = new Array(close.length);
    for (var i = 0; i < close.length; i++) { up[i] = null; lo[i] = null; width[i] = null; }
    for (var j = n - 1; j < close.length; j++) {
      if (mid[j] === null) continue;
      var win = close.slice(j - n + 1, j + 1);
      var sq = win.map(function (x) { return Math.pow(num(x) - mid[j], 2); });
      var sd = Math.sqrt(mean(sq));
      up[j] = mid[j] + mult * sd;
      lo[j] = mid[j] - mult * sd;
      width[j] = mid[j] ? ((up[j] - lo[j]) / mid[j]) * 100 : 0;
    }
    return { mid: mid, upper: up, lower: lo, width: width };
  }

  function stochastic(high, low, close, n) {
    var k = new Array(close.length);
    var d = new Array(close.length);
    for (var i = 0; i < close.length; i++) { k[i] = null; d[i] = null; }
    for (var j = n - 1; j < close.length; j++) {
      var hh = Math.max.apply(null, high.slice(j - n + 1, j + 1).map(num));
      var ll = Math.min.apply(null, low.slice(j - n + 1, j + 1).map(num));
      k[j] = (hh === ll) ? 50 : ((num(close[j]) - ll) / (hh - ll)) * 100;
    }
    var kv = k.filter(function (x) { return x !== null; });
    var dv = sma(kv, 3);
    var off = close.length - kv.length;
    for (var m = 0; m < dv.length; m++) d[m + off] = dv[m];
    return { k: k, d: d };
  }

  function mfi(high, low, close, volume, n) {
    var out = new Array(close.length);
    for (var i = 0; i < close.length; i++) out[i] = null;
    var tp = close.map(function (_, i) { return (num(high[i]) + num(low[i]) + num(close[i])) / 3; });
    for (var j = n; j < close.length; j++) {
      var pos = 0, neg = 0;
      for (var k = j - n + 1; k <= j; k++) {
        var flow = tp[k] * num(volume[k]);
        if (tp[k] > tp[k - 1]) pos += flow; else if (tp[k] < tp[k - 1]) neg += flow;
      }
      out[j] = neg === 0 ? 100 : 100 - (100 / (1 + pos / neg));
    }
    return out;
  }

  function pctChange(arr, i) {
    if (i <= 0 || i >= arr.length) return null;
    var prev = num(arr[i - 1]), cur = num(arr[i]);
    if (!prev) return null;
    return ((cur - prev) / prev) * 100;
  }

  function retNBars(bar, n) {
    if (!bar || bar.length <= n) return null;
    var a = num(bar[bar.length - 1 - n].close);
    var b = num(bar[bar.length - 1].close);
    if (!a || a <= 0) return null;
    return ((b - a) / a) * 100;
  }

  function lastValid(arr, i) {
    for (var j = i; j >= 0; j--) if (isNum(arr[j])) return arr[j];
    return null;
  }

  /* ---------------------------------------------------------
     3. INDIKATOR & SKOR TEKNIKAL
     --------------------------------------------------------- */

  function hitungIndikatorSeries(bar) {
    var c = bar.map(function (b) { return num(b.close); });
    var h = bar.map(function (b) { return num(b.high); });
    var l = bar.map(function (b) { return num(b.low); });
    var v = bar.map(function (b) { return num(b.volume); });
    return {
      c: c, h: h, l: l, v: v,
      sma20: sma(c, 20),
      sma50: sma(c, 50),
      sma200: sma(c, 200),
      ema12: ema(c, 12),
      ema26: ema(c, 26),
      rsi14: rsi(c, 14),
      mfi14: mfi(h, l, c, v, 14),
      macd: macd(c, 12, 26, 9),
      bb: bollinger(c, 20, 2),
      stoch: stochastic(h, l, c, 14),
      atr14: atr(h, l, c, 14).atr,
      volAvg20: sma(v, 20)
    };
  }

  function indikatorPada(ser, i) {
    var win52 = Math.max(0, i - 251);
    return {
      close: ser.c[i],
      prevClose: i > 0 ? ser.c[i - 1] : null,
      chg: pctChange(ser.c, i),
      sma20: lastValid(ser.sma20, i),
      sma50: lastValid(ser.sma50, i),
      sma200: lastValid(ser.sma200, i),
      ema12: lastValid(ser.ema12, i),
      ema26: lastValid(ser.ema26, i),
      rsi14: lastValid(ser.rsi14, i),
      mfi14: lastValid(ser.mfi14, i),
      macd: lastValid(ser.macd.line, i),
      macdSignal: lastValid(ser.macd.signal, i),
      macdHist: lastValid(ser.macd.hist, i),
      macdHistPrev: i > 0 ? lastValid(ser.macd.hist, i - 1) : null,
      bbUpper: lastValid(ser.bb.upper, i),
      bbLower: lastValid(ser.bb.lower, i),
      bbMid: lastValid(ser.bb.mid, i),
      bbWidth: lastValid(ser.bb.width, i),
      stochK: lastValid(ser.stoch.k, i),
      stochD: lastValid(ser.stoch.d, i),
      atr14: lastValid(ser.atr14, i),
      vol: ser.v[i],
      volAvg20: lastValid(ser.volAvg20, i),
      high52: ser.h.length ? Math.max.apply(null, ser.h.slice(win52, i + 1)) : null,
      low52: ser.l.length ? Math.min.apply(null, ser.l.slice(win52, i + 1)) : null
    };
  }

  function hitungIndikator(bar) {
    var ser = hitungIndikatorSeries(bar);
    return indikatorPada(ser, bar.length - 1);
  }

  function skorTeknikal(ind) {
    var parts = [];
    var total = 0, maksTotal = 0;

    function add(nama, nilai, maks, deskripsi, arah) {
      nilai = clamp(num(nilai), 0, maks);
      total += nilai; maksTotal += maks;
      parts.push({ nama: nama, nilai: round(nilai, 1), maks: maks,
                   deskripsi: deskripsi, arah: arah || 'netral' });
    }

    if (!ind || !isNum(ind.close) || ind.close <= 0) {
      return { skor: 0, parts: [], catatan: 'Data harga tidak valid.' };
    }

    if (isNum(ind.sma20)) {
      var tren = 50;
      if (isNum(ind.sma50)) tren += (ind.close > ind.sma50 ? 15 : -15);
      if (isNum(ind.sma200)) tren += (ind.close > ind.sma200 ? 20 : -20);
      if (isNum(ind.sma50)) tren += (ind.sma20 > ind.sma50 ? 15 : -15);
      var trenDesc = 'Harga ' + (ind.close > ind.sma20 ? 'di atas' : 'di bawah') + ' SMA20';
      if (isNum(ind.sma200)) trenDesc += ', SMA50, dan SMA200';
      else if (isNum(ind.sma50)) trenDesc += ' dan SMA50';
      add('Tren Harga', clamp(tren, 0, 100), 100, trenDesc + '.',
          ind.close > ind.sma20 ? 'positif' : 'negatif');
    }

    if (isNum(ind.macd) && isNum(ind.macdSignal)) {
      var mScore = ind.macd > ind.macdSignal ? 70 : 25;
      if (isNum(ind.macdHistPrev) && isNum(ind.macdHist)) {
        mScore += (ind.macdHist > ind.macdHistPrev) ? 20 : -10;
      }
      add('Momentum MACD', mScore, 100,
        ind.macd > ind.macdSignal
          ? 'MACD di atas garis sinyal, momentum naik.'
          : 'MACD di bawah garis sinyal, momentum melemah.',
        ind.macd > ind.macdSignal ? 'positif' : 'negatif');
    }

    if (isNum(ind.rsi14)) {
      var r = ind.rsi14, rScore, rDesc;
      if (r >= 75) { rScore = 40; rDesc = 'RSI ' + round(r, 1) + ' - zona jenuh beli, rawan koreksi.'; }
      else if (r >= 55) { rScore = 85; rDesc = 'RSI ' + round(r, 1) + ' - momentum bullish sehat.'; }
      else if (r >= 45) { rScore = 70; rDesc = 'RSI ' + round(r, 1) + ' - netral ke sedikit bullish.'; }
      else if (r >= 30) { rScore = 40; rDesc = 'RSI ' + round(r, 1) + ' - momentum lemah, belum pulih.'; }
      else { rScore = 25; rDesc = 'RSI ' + round(r, 1) + ' - zona jenuh jual.'; }
      add('RSI (14)', rScore, 100, rDesc, r >= 45 ? 'positif' : 'negatif');
    }

    if (isNum(ind.mfi14)) {
      var mf = ind.mfi14, mfScore, mfDesc;
      if (mf >= 80) { mfScore = 40; mfDesc = 'MFI ' + round(mf, 1) + ' - aliran dana jenuh beli.'; }
      else if (mf >= 55) { mfScore = 85; mfDesc = 'MFI ' + round(mf, 1) + ' - aliran dana masuk kuat.'; }
      else if (mf >= 45) { mfScore = 65; mfDesc = 'MFI ' + round(mf, 1) + ' - aliran dana netral positif.'; }
      else if (mf >= 20) { mfScore = 40; mfDesc = 'MFI ' + round(mf, 1) + ' - aliran dana keluar.'; }
      else { mfScore = 55; mfDesc = 'MFI ' + round(mf, 1) + ' - jenuh jual, potensi pantulan.'; }
      add('MFI (14)', mfScore, 100, mfDesc, mfScore >= 55 ? 'positif' : 'negatif');
    }

    if (isNum(ind.bbUpper) && isNum(ind.bbLower)) {
      var pos = (ind.close - ind.bbLower) / ((ind.bbUpper - ind.bbLower) || 1);
      var bScore;
      if (ind.close > ind.bbUpper) bScore = 45;
      else if (pos > 0.6) bScore = 75;
      else if (pos > 0.4) bScore = 65;
      else if (pos > 0.2) bScore = 45;
      else bScore = 30;
      add('Bollinger (20,2)', bScore, 100,
        'Posisi harga ' + round(pos * 100, 0) + '% dalam pita Bollinger' +
        (ind.close > ind.bbUpper ? ' - menembus pita atas.' : '.'),
        bScore >= 45 ? 'positif' : 'negatif');
    }

    if (isNum(ind.stochK) && isNum(ind.stochD)) {
      var sScore = ind.stochK > ind.stochD ? 70 : 30;
      if (ind.stochK < 20) sScore = 75;
      if (ind.stochK > 80) sScore = 35;
      add('Stochastic (14)', sScore, 100,
        'Stochastic K ' + round(ind.stochK, 1) + (ind.stochK > ind.stochD ? ' di atas D' : ' di bawah D') + '.',
        sScore >= 50 ? 'positif' : 'negatif');
    }

    if (isNum(ind.vol) && isNum(ind.volAvg20) && ind.volAvg20 > 0) {
      var vRatio = ind.vol / ind.volAvg20;
      var naik = isNum(ind.chg) && ind.chg > 0;
      var vScore = 60;
      if (vRatio > 1.3 && naik) vScore = 88;
      else if (vRatio > 1.3 && !naik) vScore = 30;
      else if (vRatio < 0.7) vScore = 45;
      add('Volume', vScore, 100,
        'Volume ' + round(vRatio, 2) + 'x rata-rata 20 hari' +
        (vRatio > 1.3 ? ' - aktivitas tinggi.' : '.'),
        vScore >= 50 ? 'positif' : 'negatif');
    }

    if (isNum(ind.high52) && isNum(ind.low52) && ind.high52 > ind.low52) {
      var p52 = (ind.close - ind.low52) / (ind.high52 - ind.low52);
      add('Posisi 52 Mingguan', round(p52 * 100, 0), 100,
        'Harga di ' + round(p52 * 100, 0) + '% dari rentang 52 minggu (low ' +
        round(ind.low52, 0) + ' - high ' + round(ind.high52, 0) + ').',
        p52 > 0.5 ? 'positif' : 'netral');
    }

    return { skor: maksTotal ? round((total / maksTotal) * 100, 1) : 0, parts: parts };
  }

  /* ---------------------------------------------------------
     4. ANALISA FUNDAMENTAL & PILAR TAMBAHAN (JUJUR / NULL-SAFE)
     --------------------------------------------------------- */

  function ambilRaw(node) {
    if (node === null || node === undefined) return null;
    if (typeof node === 'number') return isFinite(node) ? node : null;
    if (node.raw !== undefined && node.raw !== null) {
      var n = Number(node.raw);
      return isFinite(n) ? n : null;
    }
    return null;
  }

  function skorFundamental(f) {
    var parts = [];
    var total = 0, maksTotal = 0;
    function add(nama, nilai, maks, deskripsi) {
      nilai = clamp(num(nilai), 0, maks);
      total += nilai; maksTotal += maks;
      parts.push({ nama: nama, nilai: round(nilai, 1), maks: maks, deskripsi: deskripsi });
    }

    if (!f || typeof f !== 'object') {
      return { skor: null, parts: [], ada: false,
               catatan: 'Data fundamental tidak tersedia untuk saham ini.' };
    }

    var per = isNum(f.per) ? f.per : (f.summaryDetail ? ambilRaw(f.summaryDetail.trailingPE) : null);
    var pbv = isNum(f.pbv) ? f.pbv : (f.defaultKeyStatistics ? ambilRaw(f.defaultKeyStatistics.priceToBook) : null);
    var dy = isNum(f.dividendYield) ? f.dividendYield : (f.summaryDetail ? (ambilRaw(f.summaryDetail.dividendYield) !== null ? ambilRaw(f.summaryDetail.dividendYield) * 100 : null) : null);
    var roe = isNum(f.roe) ? f.roe : (f.financialData ? (ambilRaw(f.financialData.returnOnEquity) !== null ? ambilRaw(f.financialData.returnOnEquity) * 100 : null) : null);
    var g = isNum(f.earningsGrowth) ? f.earningsGrowth : (f.financialData ? (ambilRaw(f.financialData.earningsGrowth) !== null ? ambilRaw(f.financialData.earningsGrowth) * 100 : null) : null);

    if (isNum(per) && per > 0) {
      add('PER', per <= 8 ? 90 : per <= 12 ? 75 : per <= 18 ? 55 : per <= 30 ? 35 : 15, 100,
        'PER ' + round(per, 2) + 'x - ' + (per <= 12 ? 'relatif murah.' : per <= 18 ? 'wajar.' : 'mahal.'));
    }
    if (isNum(pbv) && pbv > 0) {
      add('PBV', pbv <= 1 ? 90 : pbv <= 2 ? 70 : pbv <= 4 ? 45 : 20, 100, 'PBV ' + round(pbv, 2) + 'x.');
    }
    if (isNum(dy) && dy > 0) {
      add('Dividend Yield', dy >= 8 ? 90 : dy >= 5 ? 75 : dy >= 3 ? 55 : dy >= 1 ? 40 : 25, 100,
        'Dividend yield ' + round(dy, 2) + '%.');
    }
    if (isNum(roe) && roe > 0) {
      add('ROE', roe >= 20 ? 90 : roe >= 15 ? 75 : roe >= 10 ? 55 : roe >= 5 ? 35 : 20, 100,
        'ROE ' + round(roe, 1) + '% - ' + (roe >= 15 ? 'efisien.' : 'moderat.'));
    }
    if (isNum(g)) {
      add('Pertumbuhan Laba', g >= 25 ? 90 : g >= 10 ? 70 : g >= 0 ? 50 : g >= -10 ? 30 : 10, 100,
        'Pertumbuhan laba (YoY) ' + round(g, 1) + '%' + (g >= 10 ? ' - positif.' : ' - lemah atau negatif.'));
    }

    if (!parts.length) {
      return { skor: null, parts: [], ada: false,
               catatan: 'Metrik fundamental tidak tersedia di sumber data saat ini.' };
    }
    return { skor: round((total / maksTotal) * 100, 1), parts: parts, ada: true };
  }

  function hitungSkorValuasiPilar(valLaporan) {
    if (!valLaporan || !valLaporan.tersedia || !valLaporan.metrik) return null;
    var m = valLaporan.metrik;
    var vals = [];
    if (isNum(m.per) && m.per > 0) vals.push(m.per <= 8 ? 90 : m.per <= 12 ? 75 : m.per <= 18 ? 55 : m.per <= 28 ? 35 : 18);
    if (isNum(m.pbv) && m.pbv > 0) vals.push(m.pbv <= 1 ? 90 : m.pbv <= 2 ? 72 : m.pbv <= 4 ? 48 : 22);
    if (isNum(m.fcfYield)) vals.push(m.fcfYield >= 0.08 ? 90 : m.fcfYield >= 0.04 ? 72 : m.fcfYield >= 0 ? 52 : 25);
    return vals.length ? round(mean(vals), 1) : null;
  }

  function hitungSkorCashFlowPilar(cfLaporan) {
    if (!cfLaporan || !cfLaporan.tersedia) return null;
    if (cfLaporan.sektorKeuangan) return null; // tidak relevan utk bank
    var vals = [];
    if (isNum(cfLaporan.ocf)) vals.push(cfLaporan.ocf > 0 ? 78 : 25);
    if (isNum(cfLaporan.fcf)) vals.push(cfLaporan.fcf > 0 ? 80 : 30);
    if (isNum(cfLaporan.konversiKas)) {
      vals.push(cfLaporan.konversiKas >= 1.0 ? 90 : cfLaporan.konversiKas >= 0.7 ? 70 : cfLaporan.konversiKas >= 0.4 ? 45 : 22);
    }
    return vals.length ? round(mean(vals), 1) : null;
  }

  function hitungSkorCatalystPilar(catLaporan) {
    if (!catLaporan || !catLaporan.tersedia || !Array.isArray(catLaporan.items) || !catLaporan.items.length) return null;
    var skor = 55;
    catLaporan.items.forEach(function (it) {
      if (it.jenis === 'Dividen') skor += 12;
      if (it.jenis === 'Laporan Kinerja') skor += 8;
      if (it.jenis === 'Kinerja Kuartal') skor += 10;
    });
    return round(clamp(skor, 0, 100), 1);
  }

  /* ---------------------------------------------------------
     5. EARLY BREAKOUT DETECTION
     --------------------------------------------------------- */

  function deteksiEarlyBreakout(bar, band, ser, idx) {
    var n = bar ? bar.length : 0;
    if (n < 60) {
      return {
        status: 'TIDAK ADA',
        skor: 0,
        isEarly: false,
        triggerPrice: null,
        jarakResistPct: null,
        bbPercentile: null,
        sinyal: ['Riwayat kurang dari 60 bar untuk deteksi Early Breakout.']
      };
    }

    var i = (typeof idx === 'number') ? idx : (n - 1);
    var S = ser || hitungIndikatorSeries(bar);
    var ind = indikatorPada(S, i);
    var close = num(bar[i].close);
    var sinyal = [];
    var skor = 0;

    // 1. Bollinger Squeeze (lebar pita berada di kuartil bawah 60 hari)
    var widths = [];
    for (var wIdx = Math.max(0, i - 59); wIdx <= i; wIdx++) {
      if (isNum(S.bb.width[wIdx])) widths.push(S.bb.width[wIdx]);
    }
    var p25 = percentile(widths, 25);
    var p40 = percentile(widths, 40);
    var bbPct = null;
    if (widths.length >= 20 && isNum(ind.bbWidth)) {
      var below = widths.filter(function (x) { return x <= ind.bbWidth; }).length;
      bbPct = round((below / widths.length) * 100, 0);
      if (isNum(p25) && ind.bbWidth <= p25) {
        skor += 28;
        sinyal.push('Bollinger Squeeze ketat (persentil ' + bbPct + '% dalam 60 bar).');
      } else if (isNum(p40) && ind.bbWidth <= p40) {
        skor += 16;
        sinyal.push('Volatilitas mulai menyempit (BB width persentil ' + bbPct + '%).');
      }
    }

    // 2. Konsolidasi rentang sempit (10 bar terakhir vs 60 bar)
    var s10 = Math.max(0, i - 9);
    var hi10 = -Infinity, lo10 = Infinity;
    for (var j = s10; j <= i; j++) {
      hi10 = Math.max(hi10, num(bar[j].high));
      lo10 = Math.min(lo10, num(bar[j].low));
    }
    var range10Pct = lo10 > 0 ? ((hi10 - lo10) / lo10) * 100 : 100;
    if (range10Pct <= 7.5) {
      skor += 20;
      sinyal.push('Konsolidasi sangat ketat 10 hari (rentang ' + round(range10Pct, 1) + '%).');
    } else if (range10Pct <= 12) {
      skor += 10;
      sinyal.push('Konsolidasi cukup rapat 10 hari (' + round(range10Pct, 1) + '%).');
    }

    // 3. Struktur Higher Lows (low 5 bar terakhir > low 10 bar sebelumnya)
    if (i >= 15) {
      var lowRecent = Infinity, lowPrev = Infinity;
      for (var r1 = i - 4; r1 <= i; r1++) lowRecent = Math.min(lowRecent, num(bar[r1].low));
      for (var r2 = i - 14; r2 <= i - 5; r2++) lowPrev = Math.min(lowPrev, num(bar[r2].low));
      if (lowRecent > lowPrev) {
        skor += 16;
        sinyal.push('Membentuk Higher Lows (penjual mulai terserap).');
      }
    }

    // 4. Akumulasi / Volume mendukung
    var vRatio = (isNum(ind.volAvg20) && ind.volAvg20 > 0) ? ind.vol / ind.volAvg20 : 1;
    var bandAkum = band && band.ada && band.arah === 'Akumulasi';
    if (bandAkum) {
      skor += 18;
      sinyal.push('Estimasi aliran dana menunjukkan ' + band.status + '.');
    } else if (isNum(ind.mfi14) && ind.mfi14 >= 52 && ind.mfi14 <= 78) {
      skor += 10;
      sinyal.push('MFI ' + round(ind.mfi14, 1) + ' menunjukkan minat beli terjaga.');
    }

    // 5. Jarak ke resistensi 20 bar (sebelum bar ini)
    var hi20Prev = -Infinity;
    for (var k = Math.max(0, i - 20); k < i; k++) {
      hi20Prev = Math.max(hi20Prev, num(bar[k].high));
    }
    var triggerPrice = isFinite(hi20Prev) && hi20Prev > 0 ? bulatFraksiBEI(hi20Prev, 'ceil') : null;
    var jarakPct = (triggerPrice && close > 0) ? round(((triggerPrice - close) / close) * 100, 2) : null;

    var breakoutConfirmed = isFinite(hi20Prev) && close > hi20Prev && vRatio >= 1.25;
    if (breakoutConfirmed) {
      skor += 24;
      sinyal.push('Breakout terkonfirmasi di atas high 20 hari (' + round(hi20Prev, 0) + ') dengan volume ' + round(vRatio, 2) + 'x.');
    } else if (isNum(jarakPct) && jarakPct >= 0 && jarakPct <= 4.5) {
      skor += 18;
      sinyal.push('Harga menempel ' + jarakPct + '% di bawah resistance 20 hari (' + triggerPrice + ').');
    }

    skor = clamp(Math.round(skor), 0, 100);
    var status = 'TIDAK ADA';
    if (breakoutConfirmed && skor >= 55) status = 'BREAKOUT KONFIRMASI';
    else if (skor >= 62 && isNum(jarakPct) && jarakPct >= 0 && jarakPct <= 6) status = 'SIAP BREAKOUT';
    else if (skor >= 44 && (bandAkum || range10Pct <= 12)) status = 'KONSOLIDASI AKUMULASI';

    return {
      status: status,
      skor: skor,
      isEarly: status === 'SIAP BREAKOUT' || status === 'KONSOLIDASI AKUMULASI',
      isBreakout: status === 'BREAKOUT KONFIRMASI',
      triggerPrice: triggerPrice,
      jarakResistPct: jarakPct,
      range10Pct: round(range10Pct, 1),
      bbPercentile: bbPct,
      volRatio: round(vRatio, 2),
      sinyal: sinyal
    };
  }

  /* ---------------------------------------------------------
     6. MARKET REGIME (4 STATUS) & BOBOT ADAPTIF
     --------------------------------------------------------- */

  function deteksiRegime(ihsgAnalisa) {
    if (!ihsgAnalisa || !ihsgAnalisa.tersedia) {
      return { tersedia: false, regime: 'Sideways', subRegime: 'Tidak diketahui', volatilitas: null, catatan: 'Data IHSG tidak cukup.' };
    }
    var vol = isNum(ihsgAnalisa.volatilitas) ? ihsgAnalisa.volatilitas : 0;
    var sma20 = ihsgAnalisa.sma20, sma50 = ihsgAnalisa.sma50, close = ihsgAnalisa.harga;
    var dist50 = (isNum(sma50) && sma50 > 0) ? ((close - sma50) / sma50) * 100 : 0;
    var trend = 'Sideways';
    if (isNum(sma50) && dist50 > 1.2 && (!isNum(sma20) || sma20 >= sma50 * 0.99)) trend = 'Bullish';
    else if (isNum(sma50) && dist50 < -1.2 && (!isNum(sma20) || sma20 <= sma50 * 1.01)) trend = 'Bearish';

    var regime = vol > 0.025 ? 'High Volatility' : trend;
    return {
      tersedia: true,
      regime: regime,
      subRegime: trend,
      distSMA50Pct: round(dist50, 2),
      volatilitas: vol,
      volatilitasPct: round(vol * 100, 2),
      catatan: regime === 'High Volatility'
        ? 'Volatilitas IHSG tinggi (ATR ' + round(vol * 100, 2) + '%). Bobot risiko & manajemen modal diperketat.'
        : regime === 'Bullish'
          ? 'Pasar kondusif (IHSG di atas SMA50). Bobot momentum & relative strength ditingkatkan.'
          : regime === 'Bearish'
            ? 'Pasar tertekan (IHSG di bawah SMA50). Bobot kualitas fundamental, cash flow & risk/reward diperbesar.'
            : 'Pasar mendatar (sideways). Bobot bandarmology, early breakout & support/resistance diprioritaskan.'
    };
  }

  function bobotAdaptif(regimeName) {
    var table = {
      'Bullish': {
        teknikal: 0.28, bandarmology: 0.14, fundamental: 0.10, valuasi: 0.06,
        cashflow: 0.06, catalyst: 0.05, sectorStrength: 0.14, marketRegime: 0.07, riskReward: 0.10
      },
      'Sideways': {
        teknikal: 0.20, bandarmology: 0.20, fundamental: 0.12, valuasi: 0.08,
        cashflow: 0.06, catalyst: 0.06, sectorStrength: 0.10, marketRegime: 0.06, riskReward: 0.12
      },
      'Bearish': {
        teknikal: 0.14, bandarmology: 0.14, fundamental: 0.18, valuasi: 0.12,
        cashflow: 0.12, catalyst: 0.05, sectorStrength: 0.08, marketRegime: 0.05, riskReward: 0.12
      },
      'High Volatility': {
        teknikal: 0.16, bandarmology: 0.14, fundamental: 0.14, valuasi: 0.10,
        cashflow: 0.10, catalyst: 0.04, sectorStrength: 0.08, marketRegime: 0.08, riskReward: 0.16
      }
    };
    return table[regimeName] || table['Sideways'];
  }

  /* ---------------------------------------------------------
     7. LEVEL HARGA & RISK ENGINE BEI
     --------------------------------------------------------- */

  function resistensiTerdekat(bar, harga, lookback) {
    var lb = lookback || 60;
    var start = Math.max(0, bar.length - lb);
    var puncak = 0;
    for (var i = start; i < bar.length; i++) {
      var h = num(bar[i].high);
      var kiri = i > 0 ? num(bar[i - 1].high) : 0;
      var kanan = i < bar.length - 1 ? num(bar[i + 1].high) : 0;
      if (h >= kiri && h >= kanan && h > harga && (puncak === 0 || h < puncak)) puncak = h;
    }
    return puncak > 0 ? puncak : null;
  }

  function susunLevel(ind, cfg, bar) {
    var C = cfg || getConfig();
    var close = num(ind.close);
    var atrV = (isNum(ind.atr14) && ind.atr14 > 0) ? ind.atr14 : close * 0.03;
    var entryAtas = bulatFraksiBEI(close, 'round');
    var entryBawah = bulatFraksiBEI(Math.max(1, close - 0.5 * atrV), 'floor');
    var sl = bulatFraksiBEI(Math.max(1, close - C.atrMultSL * atrV), 'floor');
    if (sl >= entryAtas) sl = Math.max(1, entryAtas - fraksiBEI(entryAtas) * 2);
    var risk = Math.max(1, entryAtas - sl);

    var res = (bar && bar.length) ? resistensiTerdekat(bar, close, 60) : null;
    var t1, asalTarget;
    if (res && res > entryAtas) {
      t1 = bulatFraksiBEI(res, 'floor');
      asalTarget = 'resistensi swing terdekat';
    } else {
      t1 = bulatFraksiBEI(entryAtas + atrV * 3, 'ceil');
      asalTarget = 'ekstensi 3x ATR (belum ada resistensi di atas)';
    }
    var t2Raw = Math.max(t1 + risk * 0.75, entryAtas + risk * C.rrMinimal * 1.8);
    var t2 = bulatFraksiBEI(t2Raw, 'ceil');
    var rrGross = round((t1 - entryAtas) / risk, 2);

    return {
      harga: entryAtas,
      atr: round(atrV, 0),
      tickSize: fraksiBEI(entryAtas),
      areaMasuk: { atas: entryAtas, bawah: entryBawah },
      batasRugi: sl,
      target1: t1,
      target2: t2,
      target1Asal: asalTarget,
      riskPerShares: risk,
      rasioRR: rrGross
    };
  }

  function hitungRiskPlan(level, cfg) {
    if (!level || !isNum(level.harga) || level.harga <= 0) return null;
    var C = cfg || getConfig();
    var B = C.biaya || BIAYA_DEFAULT;
    var lotSize = Math.max(1, Math.round(num(B.lotSize, 100)));
    var modal = Math.max(0, num(C.modalAkun, 10000000));
    var risikoPct = clamp(num(C.risikoPersen, 1.5), 0.1, 20);
    var feeBeliPct = Math.max(0, num(B.beliFeePersen, 0.15)) / 100;
    var feeJualPct = (Math.max(0, num(B.jualFeePersen, 0.25)) + Math.max(0, num(B.stampDutyPersen, 0.10))) / 100;
    var slipPct = Math.max(0, num(B.slippagePersen, 0.15)) / 100;

    var entry = level.harga;
    var sl = level.batasRugi;
    var t1 = level.target1;
    var t2 = level.target2;

    var effBuy = entry * (1 + slipPct) * (1 + feeBeliPct);
    var effSL = sl * (1 - slipPct) * (1 - feeJualPct);
    var effT1 = t1 * (1 - slipPct) * (1 - feeJualPct);
    var effT2 = t2 * (1 - slipPct) * (1 - feeJualPct);

    var riskPerShareNet = Math.max(1, effBuy - effSL);
    var rewardT1Net = effT1 - effBuy;
    var rewardT2Net = effT2 - effBuy;
    var rrNet = round(rewardT1Net / riskPerShareNet, 2);

    var riskBudgetRp = modal * (risikoPct / 100);
    var riskPerLot = riskPerShareNet * lotSize;
    var costPerLot = effBuy * lotSize;
    var maxLotsByRisk = riskPerLot > 0 ? Math.floor(riskBudgetRp / riskPerLot) : 0;
    var maxLotsByCash = costPerLot > 0 ? Math.floor(modal / costPerLot) : 0;
    var maxLots = Math.max(0, Math.min(maxLotsByRisk, maxLotsByCash));

    var modalTerpakai = round(maxLots * costPerLot, 0);
    var risikoRp = round(maxLots * riskPerLot, 0);
    var profitT1Rp = round(maxLots * rewardT1Net * lotSize, 0);
    var profitT2Rp = round(maxLots * rewardT2Net * lotSize, 0);

    return {
      modalAkun: modal,
      risikoPersen: risikoPct,
      riskBudgetRp: round(riskBudgetRp, 0),
      lotSize: lotSize,
      entry: entry,
      sl: sl,
      t1: t1,
      t2: t2,
      rrGross: level.rasioRR,
      rrNet: rrNet,
      maxLots: maxLots,
      maxLotsByRisk: maxLotsByRisk,
      maxLotsByCash: maxLotsByCash,
      modalTerpakai: modalTerpakai,
      alokasiPct: modal > 0 ? round((modalTerpakai / modal) * 100, 1) : 0,
      risikoRp: risikoRp,
      potensiProfitT1Rp: profitT1Rp,
      potensiProfitT2Rp: profitT2Rp,
      feeBeliPersen: round(feeBeliPct * 100, 2),
      feeJualPersen: round(num(B.jualFeePersen, 0.25), 2),
      pajakJualPersen: round(num(B.stampDutyPersen, 0.10), 2),
      slippagePersen: round(slipPct * 100, 2)
    };
  }

  /* ---------------------------------------------------------
     8. AI STOCK ANALYZER (9 PILAR, ADAPTIVE, RE-WEIGHT JUJUR)
     --------------------------------------------------------- */

  function modulBandar() { return (w && w.NavaTraderBandar) ? w.NavaTraderBandar : null; }
  function modulFund() { return (w && w.NavaTraderFund) ? w.NavaTraderFund : null; }
  function modulKesegaran() { return (w && w.NavaKesegaran) ? w.NavaKesegaran : null; }
  function modulQuote() { return (w && w.NavaTraderQuote) ? w.NavaTraderQuote : null; }

  var konteksPasar = { ihsg: null, makro: null, sektor: null, regime: null, meta: null };

  function setKonteksPasar(pasar) {
    konteksPasar.ihsg = null;
    konteksPasar.makro = (pasar && pasar.makro) ? pasar.makro : null;
    konteksPasar.sektor = null;
    konteksPasar.meta = (pasar && pasar.meta) ? pasar.meta : null;
  }

  function sumberDari(saham) {
    var m = konteksPasar.meta || {};
    if (m.sumber && m.sumber.nama) {
      return {
        nama: m.sumber.nama,
        url: m.sumber.url || '',
        jenis: m.dataType || m.sumber.jenis || 'EOD',
        catatan: m.sumber.catatan || ''
      };
    }
    if (saham && saham.sumber && SUMBER[saham.sumber]) {
      var s = SUMBER[saham.sumber];
      return { nama: s.nama, url: s.url, jenis: s.jenis, catatan: s.catatan };
    }
    return { nama: 'Tidak diketahui', url: '', jenis: 'DATA UNAVAILABLE', catatan: '' };
  }

  function waktuDari(saham, bar) {
    if (bar && bar.length && bar[bar.length - 1].tgl) return bar[bar.length - 1].tgl;
    if (saham && saham.diperbarui) return saham.diperbarui;
    return 'Tidak diketahui';
  }

  function mapAiToLegacyVerdict(aiSignal) {
    if (aiSignal === 'BUY' || aiSignal === 'ACCUMULATION') return 'Beli';
    if (aiSignal === 'SELL' || aiSignal === 'AVOID') return 'Jual';
    if (aiSignal === 'DATA_BLOCKED') return 'Tidak Ada Setup';
    return 'Tunggu';
  }

  function emojiDariSignal(sig) {
    switch (sig) {
      case 'BUY': return '🟢';
      case 'ACCUMULATION': return '🟩';
      case 'HOLD': return '🔵';
      case 'WAIT': return '🟡';
      case 'REDUCE': return '🟠';
      case 'SELL': return '🔴';
      case 'AVOID': return '⛔';
      case 'DATA_BLOCKED': return '🚫';
      default: return '⚪';
    }
  }

  function analisaSaham(saham, cfg, extraCtx) {
    var C = cfg || getConfig();
    var ex = extraCtx || {};
    var kode = saham && saham.kode ? saham.kode : '?';
    var nama = saham && saham.nama ? saham.nama : '';
    var bar = saham && Array.isArray(saham.bar) ? saham.bar : [];

    if (bar.length < 30) {
      return {
        kode: kode, nama: nama,
        verdict: 'Tidak Ada Setup', aiSignal: 'DATA_BLOCKED', emoji: '🚫',
        skor: 0, adaptiveScore: 0, confidence: 0,
        skorTeknikal: 0, skorFundamental: null, skorBandar: null, skorBandarAsli: null,
        dataStatus: 'DATA UNAVAILABLE', signalBlocked: true,
        blockReason: 'Riwayat harga belum cukup (' + bar.length + '/30 bar minimum).',
        breakdown: [], breakdownFundamental: [], pillars: [],
        earlyBreakout: null, riskPlan: null,
        alasan: ['Riwayat harga belum cukup - butuh minimal 30 hari, tersedia ' + bar.length + '.'],
        level: null, risiko: ['Data historis tidak cukup untuk analisa.'], katalis: [],
        sumber: sumberDari(saham), waktuData: waktuDari(saham, bar)
      };
    }

    var ser = hitungIndikatorSeries(bar);
    var ind = indikatorPada(ser, bar.length - 1);
    var tek = skorTeknikal(ind);
    var fun = skorFundamental(saham.fundamental);

    // Bandarmology (estimasi distribusi harga-volume; bukan broker summary asli)
    var B = modulBandar();
    var band = B ? B.analisisBandar(bar, {}) : null;
    var skorBandarAsli = (band && band.ada) ? band.skor : null; // -100..+100
    var skorBandar = (band && band.ada) ? round(clamp((band.skor + 100) / 2, 0, 100), 1) : null;

    // Early Breakout Detection
    var eb = deteksiEarlyBreakout(bar, band, ser, bar.length - 1);

    // Level & Risk Engine BEI
    var level = susunLevel(ind, C, bar);
    var riskPlan = hitungRiskPlan(level, C);

    // Modul fundamental lanjutan
    var F = modulFund();
    var lanjut = null;
    var valScore = null, cfScore = null, catScore = null;
    var katalisList = [];
    if (F) {
      if (isNum(ind.close)) F.setHargaSaham(ind.close);
      var sektorSaya = (saham.profil && saham.profil.sector) ? saham.profil.sector : null;
      var peerSektor = (sektorSaya && konteksPasar.sektor && konteksPasar.sektor[sektorSaya]) ? konteksPasar.sektor[sektorSaya] : null;
      var val = F.laporanValuasi(saham.fundamental, { sektor: peerSektor });
      var cf = F.laporanCashFlow(saham.fundamental, {});
      var ut = F.laporanUtang(saham.fundamental);
      var gr = F.laporanPertumbuhan(saham.fundamental, {});
      var cat = F.laporanCatalyst(saham.fundamental);
      var mk = F.laporanMakro(saham, konteksPasar.makro, konteksPasar.ihsg);
      var rrLap = F.laporanRiskReward(saham, level, null);
      var rg = F.regimePasar(konteksPasar.ihsg);
      var fin = F.finalAnalisis({
        valuasi: val, cashflow: cf, utang: ut, pertumbuhan: gr,
        catalyst: cat, makro: mk, riskReward: rrLap, regime: rg,
        risikoTambahan: (val && val.bandingkanSektor && val.bandingkanSektor.relative &&
          val.bandingkanSektor.relative.per === 'Jauh lebih mahal dari rata-rata sektor')
          ? ['Valuasi PER jauh lebih mahal dari rata-rata sektor.'] : []
      });
      valScore = hitungSkorValuasiPilar(val);
      cfScore = hitungSkorCashFlowPilar(cf);
      catScore = hitungSkorCatalystPilar(cat);
      if (cat && cat.tersedia && Array.isArray(cat.items)) {
        katalisList = cat.items.map(function (it) {
          return it.jenis + (it.tanggal ? ' (' + it.tanggal + ')' : '') + (it.detail ? ': ' + it.detail : '');
        });
      }
      lanjut = {
        valuasi: val, cashflow: cf, utang: ut, pertumbuhan: gr,
        catalyst: cat, makro: mk, riskReward: rrLap, regime: rg,
        finalAnalisis: fin
      };
    }

    // Pilar Market Regime & Sector/Relative Strength
    var regObj = ex.regime || konteksPasar.regime || { regime: 'Sideways', subRegime: 'Sideways', volatilitasPct: null };
    var regimeScore = regObj.regime === 'Bullish' ? 78
      : regObj.regime === 'Sideways' ? 52
      : regObj.regime === 'High Volatility' ? 35 : 28;

    var rsIHSG = isNum(ex.rsIHSG3M) ? ex.rsIHSG3M : null;
    var rsSektor = isNum(ex.rsSektor3M) ? ex.rsSektor3M : null;
    var sectorScore = null;
    if (isNum(rsIHSG) || isNum(rsSektor)) {
      var rsParts = [];
      if (isNum(rsIHSG)) rsParts.push(clamp(50 + rsIHSG * 1.8, 0, 100));
      if (isNum(rsSektor)) rsParts.push(clamp(50 + rsSektor * 1.8, 0, 100));
      sectorScore = round(mean(rsParts), 1);
    }

    var rrForScore = riskPlan ? riskPlan.rrNet : level.rasioRR;
    var rrScore = rrForScore >= 2.5 ? 92 : rrForScore >= 1.8 ? 78 : rrForScore >= 1.5 ? 65 : rrForScore >= 1.0 ? 42 : 20;

    // 9 Pilar + Pembobotan Adaptif + Re-weight Jujur (tanpa mengarang nilai)
    var baseWeights = bobotAdaptif(regObj.regime);
    var rawPillars = [
      { key: 'teknikal', label: 'Teknikal', skor: tek.skor, baseW: baseWeights.teknikal, catatan: 'OHLCV harian tervalidasi' },
      { key: 'bandarmology', label: 'Bandarmology (Proksi)', skor: skorBandar, baseW: baseWeights.bandarmology, catatan: band && band.ada ? 'Distribusi harga-volume (bukan broker asli)' : 'Tidak tersedia' },
      { key: 'fundamental', label: 'Fundamental', skor: fun.ada ? fun.skor : null, baseW: baseWeights.fundamental, catatan: fun.ada ? 'Data rasio tersedia' : 'Tidak tersedia' },
      { key: 'valuasi', label: 'Valuasi', skor: valScore, baseW: baseWeights.valuasi, catatan: isNum(valScore) ? 'PER/PBV/FCF Yield' : 'Tidak tersedia' },
      { key: 'cashflow', label: 'Cash Flow', skor: cfScore, baseW: baseWeights.cashflow, catatan: isNum(cfScore) ? 'OCF/FCF/Konversi' : 'Tidak tersedia / sektor keuangan' },
      { key: 'catalyst', label: 'Catalyst', skor: catScore, baseW: baseWeights.catalyst, catatan: isNum(catScore) ? 'Dividen/earnings terdeteksi' : 'Tidak tersedia' },
      { key: 'sectorStrength', label: 'Relative Strength', skor: sectorScore, baseW: baseWeights.sectorStrength, catatan: isNum(sectorScore) ? 'Vs IHSG & sektor' : 'Tidak tersedia' },
      { key: 'marketRegime', label: 'Market Regime', skor: regimeScore, baseW: baseWeights.marketRegime, catatan: regObj.regime },
      { key: 'riskReward', label: 'Risk / Reward', skor: rrScore, baseW: baseWeights.riskReward, catatan: 'R/R bersih ' + rrForScore + 'x' }
    ];

    var availWeightSum = 0;
    rawPillars.forEach(function (p) { if (isNum(p.skor)) availWeightSum += p.baseW; });

    var adaptiveScore = 0;
    var pillars = rawPillars.map(function (p) {
      var available = isNum(p.skor);
      var effW = (available && availWeightSum > 0) ? (p.baseW / availWeightSum) : 0;
      if (available) adaptiveScore += p.skor * effW;
      return {
        key: p.key,
        label: p.label,
        skor: available ? round(p.skor, 1) : null,
        available: available,
        baseWeightPct: round(p.baseW * 100, 1),
        effectiveWeightPct: round(effW * 100, 1),
        catatan: p.catatan
      };
    });
    adaptiveScore = round(clamp(adaptiveScore, 0, 100), 1);

    // Bonus/penalti kecil dari Early Breakout (maks +6)
    if (eb && eb.isBreakout) adaptiveScore = round(clamp(adaptiveScore + 5, 0, 100), 1);
    else if (eb && eb.status === 'SIAP BREAKOUT') adaptiveScore = round(clamp(adaptiveScore + 3, 0, 100), 1);

    // Pemeriksaan kesegaran & blokir sinyal
    var K = modulKesegaran();
    var tglBar = waktuDari(saham, bar);
    var segBar = (K && K.nilai) ? K.nilai(tglBar) : { dataType: 'EOD', isStale: false, signalBlocked: false };
    var Q = modulQuote();
    var liveQ = (Q && Q.hargaLive) ? Q.hargaLive(kode) : null;
    var metaGlobal = konteksPasar.meta || {};

    var dataStatus = liveQ ? liveQ.dataType : (metaGlobal.dataType || segBar.dataType || 'EOD');
    var signalBlocked = Boolean(
      saham.fetchFailed ||
      segBar.signalBlocked ||
      metaGlobal.signalBlocked ||
      (liveQ && liveQ.signalBlocked)
    );
    var blockReason = '';
    if (saham.fetchFailed) blockReason = 'Pembaruan data untuk ' + kode + ' gagal — sinyal baru diblokir.';
    else if (liveQ && liveQ.signalBlocked) blockReason = liveQ.blockReason || 'Kutipan harga basi/tidak tersedia.';
    else if (segBar.signalBlocked) blockReason = segBar.detail || 'Data historis basi (' + tglBar + ').';
    else if (metaGlobal.signalBlocked) blockReason = 'Snapshot pasar sedang basi (' + (metaGlobal.terakhirOleh || '-') + ').';

    if (signalBlocked && dataStatus !== 'DATA UNAVAILABLE') dataStatus = 'DATA STALE';

    // Confidence (kelengkapan pilar * penalti kesegaran data)
    var completeness = clamp(availWeightSum, 0, 1); // 0..1
    var freshFactor = signalBlocked ? 0.35 : (dataStatus === 'DELAYED' ? 0.90 : dataStatus === 'EOD' ? 0.85 : 1.0);
    var confBonus = (bar.length >= 200 ? 0.05 : 0) + (band && band.ada ? 0.02 : 0);
    var confidence = Math.round(clamp((completeness * 0.92 + confBonus) * freshFactor * 100, 5, 96));

    // Penentuan AI Signal (7 sinyal profesional)
    var trenNaik = isNum(ind.sma50) && ind.close > ind.sma50;
    var trenTurun = isNum(ind.sma50) && ind.close < ind.sma50;
    var macdPos = isNum(ind.macd) && isNum(ind.macdSignal) && ind.macd > ind.macdSignal;
    var macdNeg = isNum(ind.macd) && isNum(ind.macdSignal) && ind.macd < ind.macdSignal;
    var overbought = isNum(ind.rsi14) && ind.rsi14 > 75;
    var bandDistBesar = band && band.ada && band.status === 'Distribusi Besar';
    var bandAkum = band && band.ada && band.arah === 'Akumulasi';
    var rrOk = (riskPlan ? riskPlan.rrNet : level.rasioRR) >= C.rrMinimal;

    var aiSignal = 'WAIT';
    var alasan = [];
    var risiko = [];

    var topTek = tek.parts.slice().sort(function (a, b) {
      return (b.nilai / b.maks) - (a.nilai / a.maks);
    }).slice(0, 2);
    topTek.forEach(function (tp) { alasan.push(tp.nama + ': ' + tp.deskripsi); });
    if (eb && eb.status !== 'TIDAK ADA' && eb.sinyal.length) {
      alasan.push('Early Breakout (' + eb.status + '): ' + eb.sinyal[0]);
    }
    if (band && band.ada) {
      alasan.push('Bandarmology (proksi harga-volume): ' + band.status + ' (net ' + (band.netPersen > 0 ? '+' : '') + band.netPersen + '%).');
    }
    if (!fun.ada) {
      risiko.push('Data fundamental tidak tersedia — bobot otomatis dialihkan ke pilar valid (confidence ' + confidence + '%).');
    }
    risiko.push('Tipe data: ' + dataStatus + '. Selalu verifikasi harga di IDX/sekuritas sebelum bertindak.');

    if (signalBlocked) {
      aiSignal = 'DATA_BLOCKED';
      risiko.unshift('Sinyal aksi baru DIBLOKIR: ' + blockReason);
      alasan.unshift('Menunggu pembaruan data valid (' + dataStatus + ').');
    } else if (bar.length < 60) {
      aiSignal = 'WAIT';
      alasan.push('Riwayat harga baru ' + bar.length + ' bar — tunggu pembentukan struktur lebih panjang.');
    } else if (adaptiveScore <= 30 && trenTurun && (bandDistBesar || macdNeg)) {
      aiSignal = 'AVOID';
      alasan.push('Skor adaptif sangat lemah (' + adaptiveScore + '), tren turun, dan tekanan jual dominan.');
      risiko.push('Risiko penurunan lanjutan masih tinggi — hindari entry baru.');
    } else if (adaptiveScore <= C.minSkorJual && (trenTurun || macdNeg)) {
      aiSignal = 'SELL';
      alasan.push('Skor adaptif di bawah ambang jual (' + C.minSkorJual + ') dengan momentum melemah.');
      risiko.push('Sinyal keluar berbasis teknikal & arus dana; sesuaikan dengan rencana modal.');
    } else if (bandDistBesar && !trenNaik) {
      aiSignal = 'REDUCE';
      alasan.push('Terdeteksi distribusi besar pada proksi harga-volume — kurangi eksposur.');
      risiko.push('Tekanan jual tinggi (estimasi bandaran).');
    } else if (adaptiveScore >= C.minSkorEntry && trenNaik && macdPos && !overbought && rrOk && !bandDistBesar && regObj.regime !== 'Bearish') {
      aiSignal = 'BUY';
      alasan.push('Tren naik, momentum searah, R/R bersih ' + (riskPlan ? riskPlan.rrNet : level.rasioRR) + 'x memenuhi ambang ' + C.rrMinimal + 'x.');
      if (regObj.regime === 'High Volatility') {
        risiko.push('Market regime High Volatility — pertimbangkan memangkas lot 30–50%.');
      }
    } else if ((eb && (eb.status === 'SIAP BREAKOUT' || eb.status === 'KONSOLIDASI AKUMULASI') && bandAkum) ||
               (adaptiveScore >= 55 && bandAkum && !bandDistBesar && !overbought && !trenTurun)) {
      aiSignal = 'ACCUMULATION';
      alasan.push('Terdeteksi akumulasi/konsolidasi rapi (' + (eb ? eb.status : 'akumulasi') + ') dengan risiko relatif terkendali.');
      if (eb && eb.triggerPrice) alasan.push('Level konfirmasi breakout di atas Rp' + eb.triggerPrice + '.');
    } else if (adaptiveScore >= 56 && trenNaik && !bandDistBesar) {
      aiSignal = 'HOLD';
      alasan.push('Struktur tren masih sehat namun R/R atau momentum belum ideal untuk entry agresif baru.');
      if (overbought) risiko.push('RSI jenuh beli (>75), rawan pullback jangka pendek.');
    } else if (adaptiveScore >= 40 && adaptiveScore < 52 && band && band.ada && band.arah === 'Distribusi') {
      aiSignal = 'REDUCE';
      alasan.push('Skor melemah disertai indikasi distribusi harga-volume — pertimbangkan kurangi posisi.');
    } else {
      aiSignal = 'WAIT';
      if (overbought) alasan.push('RSI zona jenuh beli (>75) — tunggu koreksi sehat.');
      else if (!rrOk) alasan.push('Risk/Reward bersih (' + (riskPlan ? riskPlan.rrNet : level.rasioRR) + 'x) di bawah ambang ' + C.rrMinimal + 'x.');
      else if (regObj.regime === 'Bearish') alasan.push('IHSG berada di regime Bearish — lebih selektif menunggu konfirmasi.');
      else alasan.push('Menunggu konfirmasi arah tren, momentum, dan volume.');
    }

    if (isNum(ind.atr14) && ind.close > 0 && (ind.atr14 / ind.close) * 100 > 5.5) {
      risiko.push('Volatilitas saham tinggi (ATR ' + round((ind.atr14 / ind.close) * 100, 1) + '% per hari).');
    }
    if (bandDistBesar) risiko.push('Proksi bandarmology: Distribusi Besar.');

    var verdict = mapAiToLegacyVerdict(aiSignal);

    return {
      kode: kode,
      nama: nama,
      sektor: (saham.profil && saham.profil.sector) || null,
      verdict: verdict,
      aiSignal: aiSignal,
      emoji: emojiDariSignal(aiSignal),
      skor: adaptiveScore,
      adaptiveScore: adaptiveScore,
      confidence: confidence,
      skorTeknikal: tek.skor,
      skorFundamental: fun.ada ? fun.skor : null,
      skorBandar: isNum(skorBandar) ? skorBandar : null,
      skorBandarAsli: isNum(skorBandarAsli) ? skorBandarAsli : null,
      pillars: pillars,
      earlyBreakout: eb,
      regime: regObj.regime,
      relativeStrength: isNum(rsIHSG) ? rsIHSG : null,
      rsIHSG1M: isNum(ex.rsIHSG1M) ? ex.rsIHSG1M : null,
      rsIHSG3M: isNum(rsIHSG) ? rsIHSG : null,
      rsSektor3M: isNum(rsSektor) ? rsSektor : null,
      dataStatus: dataStatus,
      signalBlocked: signalBlocked,
      blockReason: blockReason,
      breakdown: tek.parts,
      breakdownFundamental: fun.parts,
      bandaran: band,
      lanjutan: lanjut,
      alasan: alasan,
      level: level,
      riskPlan: riskPlan,
      risiko: risiko,
      katalis: katalisList,
      sumber: sumberDari(saham),
      waktuData: tglBar
    };
  }

  function analisaIHSG(dataIHSG) {
    if (!dataIHSG || !Array.isArray(dataIHSG.bar) || dataIHSG.bar.length < 30) {
      return { tersedia: false, pesan: 'Data IHSG belum tersedia (butuh minimal 30 hari).' };
    }
    var ind = hitungIndikator(dataIHSG.bar);
    var tek = skorTeknikal(ind);
    var dist50 = (isNum(ind.sma50) && ind.sma50 > 0) ? ((ind.close - ind.sma50) / ind.sma50) * 100 : 0;
    var tren = dist50 > 1.2 ? 'Bullish' : dist50 < -1.2 ? 'Bearish' : 'Sideways';
    var B0 = modulBandar();
    var bandIHSG = B0 ? B0.analisisBandar(dataIHSG.bar, {}) : null;
    var out = {
      tersedia: true,
      bandaranIHSG: bandIHSG && bandIHSG.ada ? {
        status: bandIHSG.status, arah: bandIHSG.arah, netPersen: bandIHSG.netPersen
      } : null,
      harga: ind.close,
      chg: isNum(ind.chg) ? round(ind.chg, 2) : null,
      tren: tren,
      volatilitas: (isNum(ind.atr14) && isNum(ind.close) && ind.close > 0)
        ? round(ind.atr14 / ind.close, 4) : null,
      skor: tek.skor,
      rsi14: isNum(ind.rsi14) ? round(ind.rsi14, 1) : null,
      sma20: isNum(ind.sma20) ? round(ind.sma20, 0) : null,
      sma50: isNum(ind.sma50) ? round(ind.sma50, 0) : null,
      waktuData: waktuDari(dataIHSG, dataIHSG.bar),
      sumber: sumberDari(dataIHSG)
    };
    var reg = deteksiRegime(out);
    out.regime = reg;
    out.emoji = reg.regime === 'Bullish' ? '🟢' : reg.regime === 'Bearish' ? '🔴' : reg.regime === 'High Volatility' ? '⚡' : '🟡';
    out.ringkasan = 'Regime ' + reg.regime + ' · ' + reg.catatan;
    return out;
  }

  /* ---------------------------------------------------------
     9. BACKTEST ENGINE V1 vs V2 (BEBAS LOOK-AHEAD BIAS)
     --------------------------------------------------------- */

  function runBacktestStrategy(bar, cfg, params, variant, ihsgBar) {
    var C = cfg || getConfig();
    var P = params || {};
    var B = C.biaya || BIAYA_DEFAULT;
    var ambangMasuk = isNum(P.ambangMasuk) ? P.ambangMasuk : C.minSkorEntry;
    var ambangKeluar = isNum(P.ambangKeluar) ? P.ambangKeluar : C.minSkorJual;
    var stopPct = Math.max(0.5, num(P.stopPct, 5));
    var takePct = Math.max(1, num(P.takePct, 10));
    var modal = Math.max(100000, num(P.modal, C.modalAkun || 10000000));
    var feeBeliPct = Math.max(0, num(P.beliFeePersen, B.beliFeePersen)) / 100;
    var feeJualPct = Math.max(0, num(P.jualFeePersen, B.jualFeePersen)) / 100;
    var taxJualPct = Math.max(0, num(P.stampDutyPersen, B.stampDutyPersen)) / 100;
    var slipPct = Math.max(0, num(P.slippagePersen, B.slippagePersen)) / 100;
    var minFee = Math.max(0, num(B.minFee, 0));
    var lotSize = Math.max(1, Math.round(num(P.lotSize, B.lotSize || 100)));
    var minBuyLot = Math.max(1, Math.round(num(B.minBuyLot, 1)));
    var useRiskSizing = variant === 'v2';
    var riskPct = clamp(num(P.risikoPersen, C.risikoPersen || 1.5), 0.25, 10) / 100;

    if (!bar || bar.length < 70) {
      return { ok: false, variant: variant, pesan: 'Butuh minimal 70 bar OHLCV untuk backtest valid.' };
    }

    var ser = hitungIndikatorSeries(bar);
    var ihsgMap = {};
    var ihsgSer = null;
    if (Array.isArray(ihsgBar) && ihsgBar.length >= 60) {
      ihsgSer = hitungIndikatorSeries(ihsgBar);
      for (var ix = 0; ix < ihsgBar.length; ix++) {
        ihsgMap[ihsgBar[ix].tgl] = { idx: ix, close: num(ihsgBar[ix].close), sma50: ihsgSer.sma50[ix] };
      }
    }

    function biayaBeli(nilai) { return Math.max(minFee, nilai * feeBeliPct); }
    function biayaJual(nilai) { return Math.max(minFee, nilai * (feeJualPct + taxJualPct)); }

    var equity = modal;
    var peakEquity = modal;
    var maxDrawdownPct = 0;
    var posisi = null;
    var pendingEntry = null;
    var pendingExit = null;
    var trades = [];
    var win = 0, loss = 0;
    var grossProfit = 0, grossLoss = 0;
    var totalBiaya = 0, totalSlippageCost = 0;
    var equityCurve = [];

    // Mulai dari bar ke-50 agar SMA50 terbentuk; berhenti di bar.length - 1
    // Sinyal dihitung pada bar[i] close -> EKSEKUSI pada bar[i+1] open + slippage (NO LOOK-AHEAD BIAS)
    for (var i = 50; i < bar.length; i++) {
      var curBar = bar[i];
      var openP = num(curBar.open) > 0 ? num(curBar.open) : num(curBar.close);
      var highP = Math.max(num(curBar.high), openP, num(curBar.close));
      var lowP = Math.min(num(curBar.low), openP, num(curBar.close));
      var closeP = num(curBar.close);

      // 1. Eksekusi pending exit dari sinyal penutupan bar sebelumnya pada OPEN hari ini
      if (posisi && pendingExit) {
        var fillExit = openP * (1 - slipPct);
        var nilaiExit = posisi.lots * lotSize * fillExit;
        var slipExit = posisi.lots * lotSize * (openP - fillExit);
        var feeExit = biayaJual(nilaiExit);
        equity += nilaiExit - feeExit;
        totalBiaya += feeExit;
        totalSlippageCost += Math.max(0, slipExit);
        var netPnl = nilaiExit - feeExit - posisi.totalCost;
        var pnlPct = posisi.totalCost > 0 ? (netPnl / posisi.totalCost) * 100 : 0;
        trades.push({
          tglMasuk: posisi.tglMasuk, tglKeluar: curBar.tgl,
          hargaMasuk: round(posisi.fillMasuk, 0), hargaKeluar: round(fillExit, 0),
          lots: posisi.lots, hasilPct: round(pnlPct, 2), hasilRupiah: round(netPnl, 0),
          alasanKeluar: pendingExit, fee: round(posisi.feeBeli + feeExit, 0)
        });
        if (netPnl > 0) { win++; grossProfit += netPnl; } else { loss++; grossLoss += Math.abs(netPnl); }
        posisi = null;
        pendingExit = null;
      }

      // 2. Eksekusi pending entry dari sinyal penutupan bar sebelumnya pada OPEN hari ini
      if (!posisi && pendingEntry) {
        var fillEntry = openP * (1 + slipPct);
        var slPrice = fillEntry * (1 - stopPct / 100);
        var tpPrice = fillEntry * (1 + takePct / 100);
        if (variant === 'v2' && isNum(pendingEntry.atr) && pendingEntry.atr > 0) {
          slPrice = Math.max(1, fillEntry - C.atrMultSL * pendingEntry.atr);
          tpPrice = fillEntry + (fillEntry - slPrice) * Math.max(1.5, C.rrMinimal * 1.4);
        }
        var maxCashLots = Math.floor(equity / (fillEntry * lotSize * (1 + feeBeliPct)));
        var lots = maxCashLots;
        if (useRiskSizing) {
          var riskPerLot = Math.max(1, (fillEntry - slPrice) * lotSize);
          var riskLots = Math.floor((equity * riskPct) / riskPerLot);
          lots = Math.min(maxCashLots, riskLots);
        }
        if (lots >= minBuyLot) {
          var grossBuy = lots * lotSize * fillEntry;
          var slipBuy = lots * lotSize * (fillEntry - openP);
          var feeB = biayaBeli(grossBuy);
          var totalCost = grossBuy + feeB;
          if (totalCost <= equity) {
            equity -= totalCost;
            totalBiaya += feeB;
            totalSlippageCost += Math.max(0, slipBuy);
            posisi = {
              tglMasuk: curBar.tgl, fillMasuk: fillEntry, lots: lots,
              totalCost: totalCost, feeBeli: feeB, slPrice: slPrice, tpPrice: tpPrice
            };
          }
        }
        pendingEntry = null;
      }

      // 3. Cek intraday SL/TP secara konservatif (SL dicek LEBIH DULU jika keduanya tersentuh)
      if (posisi) {
        var hitSL = lowP <= posisi.slPrice;
        var hitTP = highP >= posisi.tpPrice;
        if (hitSL || hitTP) {
          var rawOut = hitSL ? Math.min(openP, posisi.slPrice) : Math.max(openP, posisi.tpPrice);
          var fillOut = rawOut * (1 - slipPct);
          var nilaiOut = posisi.lots * lotSize * fillOut;
          var feeOut = biayaJual(nilaiOut);
          equity += nilaiOut - feeOut;
          totalBiaya += feeOut;
          totalSlippageCost += Math.max(0, posisi.lots * lotSize * (rawOut - fillOut));
          var pnlOut = nilaiOut - feeOut - posisi.totalCost;
          var pctOut = posisi.totalCost > 0 ? (pnlOut / posisi.totalCost) * 100 : 0;
          trades.push({
            tglMasuk: posisi.tglMasuk, tglKeluar: curBar.tgl,
            hargaMasuk: round(posisi.fillMasuk, 0), hargaKeluar: round(fillOut, 0),
            lots: posisi.lots, hasilPct: round(pctOut, 2), hasilRupiah: round(pnlOut, 0),
            alasanKeluar: hitSL ? 'Stop Loss' : 'Take Profit', fee: round(posisi.feeBeli + feeOut, 0)
          });
          if (pnlOut > 0) { win++; grossProfit += pnlOut; } else { loss++; grossLoss += Math.abs(pnlOut); }
          posisi = null;
        }
      }

      // Catat equity mark-to-market & drawdown
      var mtm = equity + (posisi ? posisi.lots * lotSize * closeP : 0);
      if (mtm > peakEquity) peakEquity = mtm;
      var dd = peakEquity > 0 ? ((peakEquity - mtm) / peakEquity) * 100 : 0;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
      if (i % Math.max(1, Math.floor((bar.length - 50) / 40)) === 0 || i === bar.length - 1) {
        equityCurve.push({ tgl: curBar.tgl, equity: round(mtm, 0) });
      }

      // 4. Hitung sinyal HANYA dari data sampai bar[i] (untuk dieksekusi bar[i+1] open)
      if (i >= bar.length - 1) continue;
      var ind = indikatorPada(ser, i);
      var tek = skorTeknikal(ind).skor;
      var trenNaik = isNum(ind.sma50) && closeP > ind.sma50;
      var macdPos = isNum(ind.macd) && isNum(ind.macdSignal) && ind.macd > ind.macdSignal;

      if (posisi) {
        if (tek <= ambangKeluar && !trenNaik) {
          pendingExit = 'Sinyal Keluar';
        }
      } else {
        if (variant === 'v1') {
          if (tek >= ambangMasuk && trenNaik) {
            pendingEntry = { atr: ind.atr14 };
          }
        } else {
          // V2: Adaptive + Regime IHSG + RS 20/60 bar vs IHSG + Volume confirmation + RSI filter
          var regimeOk = true;
          var rsOk = true;
          var ihInfo = ihsgMap[curBar.tgl];
          if (ihInfo && isNum(ihInfo.sma50)) {
            regimeOk = ihInfo.close >= ihInfo.sma50 * 0.99;
            if (ihInfo.idx >= 60 && i >= 60) {
              var sRet = (closeP / num(bar[i - 60].close, closeP) - 1) * 100;
              var iRet = (ihInfo.close / num(ihsgBar[ihInfo.idx - 60].close, ihInfo.close) - 1) * 100;
              rsOk = sRet >= iRet - 1.0;
            }
          }
          var rsiHealthy = isNum(ind.rsi14) && ind.rsi14 >= 45 && ind.rsi14 <= 72;
          var volOk = isNum(ind.volAvg20) && ind.volAvg20 > 0 ? ind.vol >= ind.volAvg20 * 0.85 : true;
          if (tek >= Math.max(58, ambangMasuk - 2) && trenNaik && macdPos && rsiHealthy && volOk && regimeOk && rsOk) {
            pendingEntry = { atr: ind.atr14 };
          }
        }
      }
    }

    // Tutup posisi tersisa di penutupan bar terakhir
    if (posisi) {
      var lastClose = num(bar[bar.length - 1].close);
      var fillLast = lastClose * (1 - slipPct);
      var valLast = posisi.lots * lotSize * fillLast;
      var feeLast = biayaJual(valLast);
      equity += valLast - feeLast;
      totalBiaya += feeLast;
      totalSlippageCost += Math.max(0, posisi.lots * lotSize * (lastClose - fillLast));
      var pnlLast = valLast - feeLast - posisi.totalCost;
      var pctLast = posisi.totalCost > 0 ? (pnlLast / posisi.totalCost) * 100 : 0;
      trades.push({
        tglMasuk: posisi.tglMasuk, tglKeluar: bar[bar.length - 1].tgl,
        hargaMasuk: round(posisi.fillMasuk, 0), hargaKeluar: round(fillLast, 0),
        lots: posisi.lots, hasilPct: round(pctLast, 2), hasilRupiah: round(pnlLast, 0),
        alasanKeluar: 'Akhir Data', fee: round(posisi.feeBeli + feeLast, 0)
      });
      if (pnlLast > 0) { win++; grossProfit += pnlLast; } else { loss++; grossLoss += Math.abs(pnlLast); }
    }

    var totalTrades = trades.length;
    var winRate = totalTrades ? (win / totalTrades) * 100 : 0;
    var avgWinPct = win ? mean(trades.filter(function (t) { return t.hasilRupiah > 0; }).map(function (t) { return t.hasilPct; })) : 0;
    var avgLossPct = loss ? Math.abs(mean(trades.filter(function (t) { return t.hasilRupiah <= 0; }).map(function (t) { return t.hasilPct; }))) : 0;
    var profitFactor = grossLoss > 0 ? round(grossProfit / grossLoss, 2) : (grossProfit > 0 ? null : 0);
    var expectancyPct = totalTrades ? ((winRate / 100) * avgWinPct - (1 - winRate / 100) * avgLossPct) : 0;
    var expectancyRp = totalTrades ? (equity - modal) / totalTrades : 0;
    var rataHasil = totalTrades ? mean(trades.map(function (t) { return t.hasilPct; })) : 0;

    return {
      ok: true,
      variant: variant,
      namaStrategi: variant === 'v2' ? 'V2 Adaptive (Regime + RS + Risk Sizing)' : 'V1 Baseline (Teknikal + SMA50)',
      modalAwal: modal,
      equityAkhir: round(equity, 0),
      returnPersen: round(((equity - modal) / modal) * 100, 2),
      maxDrawdownPct: round(maxDrawdownPct, 2),
      jumlahTrade: totalTrades,
      win: win,
      loss: loss,
      winRate: round(winRate, 1),
      profitFactor: profitFactor,
      expectancyPct: round(expectancyPct, 2),
      expectancyRp: round(expectancyRp, 0),
      rataHasilPerTrade: round(rataHasil, 2),
      totalBiaya: round(totalBiaya, 0),
      totalSlippageCost: round(totalSlippageCost, 0),
      equityCurve: equityCurve,
      trades: trades,
      sampelCukup: totalTrades >= 10,
      catatan: 'Simulasi bebas look-ahead bias (sinyal penutupan t → eksekusi pembukaan t+1 + slippage ' +
        round(slipPct * 100, 2) + '%). PPh 0,1% khusus saat jual. ' +
        (totalTrades < 10
          ? 'PERINGATAN: Sampel hanya ' + totalTrades + ' trade (<10), tidak cukup untuk menyimpulkan profitabilitas.'
          : 'Hasil masa lalu tidak menjamin hasil mendatang.')
    };
  }

  function backtest(bar, cfg, params) {
    return runBacktestStrategy(bar, cfg, params, (params && params.variant) || 'v1', params && params.ihsgBar);
  }

  function compareBacktestV1V2(bar, ihsgBar, cfg, params) {
    var v1 = runBacktestStrategy(bar, cfg, params, 'v1', ihsgBar);
    var v2 = runBacktestStrategy(bar, cfg, params, 'v2', ihsgBar);
    if (!v1.ok || !v2.ok) return { ok: false, pesan: v1.pesan || v2.pesan || 'Data tidak cukup.' };
    return {
      ok: true,
      v1: v1,
      v2: v2,
      periode: {
        mulai: bar[50].tgl,
        selesai: bar[bar.length - 1].tgl,
        jumlahBar: bar.length
      },
      catatan: 'Perbandingan adil V1 vs V2 memakai OHLCV, modal, fee beli/jual, pajak jual 0,1%, dan slippage identik (tanpa look-ahead bias). Tidak ada klaim jaminan profit.'
    };
  }

  /* ---------------------------------------------------------
     10. PAPER TRADING
     --------------------------------------------------------- */

  var PAPER_KEY = 'nava.trader.paper.v1';
  var cachePaper = null;

  function paperDefault() { return { modal: 10000000, modalAwal: 10000000, posisi: [], riwayat: [], totalBiaya: 0 }; }

  function hargaMasukPosisi(pos) {
    if (!pos) return 0;
    if (isNum(pos.hargaMasuk) && pos.hargaMasuk > 0) return pos.hargaMasuk;
    if (isNum(pos.harga) && pos.harga > 0) return pos.harga;
    return 0;
  }

  function paperLoad() {
    if (cachePaper) return cachePaper;
    try {
      var raw = w.localStorage ? w.localStorage.getItem(PAPER_KEY) : null;
      cachePaper = raw ? JSON.parse(raw) : paperDefault();
    } catch (_e) { cachePaper = paperDefault(); }
    if (!Array.isArray(cachePaper.posisi)) cachePaper.posisi = [];
    if (!Array.isArray(cachePaper.riwayat)) cachePaper.riwayat = [];
    if (!isNum(cachePaper.totalBiaya)) cachePaper.totalBiaya = 0;
    if (!isNum(cachePaper.modalAwal) || cachePaper.modalAwal <= 0) {
      cachePaper.modalAwal = num(cachePaper.modal) || 0;
    }
    return cachePaper;
  }

  function paperSave() {
    if (w.localStorage) {
      try { w.localStorage.setItem(PAPER_KEY, JSON.stringify(cachePaper)); } catch (_e) {}
    }
  }

  function paperReset() { cachePaper = paperDefault(); paperSave(); return clone(cachePaper); }

  function nilaiPosisiSekarang(p) {
    var total = 0;
    var arr = (p && p.posisi) || [];
    for (var i = 0; i < arr.length; i++) {
      var pos = arr[i];
      var harga = isNum(pos.hargaSekarang) ? pos.hargaSekarang : hargaMasukPosisi(pos);
      total += num(pos.lots) * 100 * harga;
    }
    return round(total, 0);
  }

  function paperSetModal(v) {
    var p = paperLoad();
    p.modal = Math.max(0, Math.round(num(v)));
    p.modalAwal = p.modal + nilaiPosisiSekarang(p);
    paperSave();
    return clone(p);
  }

  function paperSummary() {
    var p = paperLoad();
    var nilaiPosisi = nilaiPosisiSekarang(p);
    var totalNilai = p.modal + nilaiPosisi;
    var basis = isNum(p.modalAwal) && p.modalAwal > 0 ? p.modalAwal : 0;
    return {
      modal: p.modal,
      modalAwal: basis,
      jumlahPosisi: p.posisi.length,
      nilaiPosisi: nilaiPosisi,
      totalNilai: round(totalNilai, 0),
      returnPersen: basis ? round(((totalNilai - basis) / basis) * 100, 2) : 0,
      totalBiaya: round(num(p.totalBiaya), 0),
      posisi: p.posisi
    };
  }

  function paperOrder(saham, jenis, harga, lots, catatan) {
    var p = paperLoad();
    var C = getConfig();
    var h = num(harga);
    var l = Math.floor(num(lots));
    var lotSize = Math.max(1, Math.round(num(C.biaya.lotSize, 100)));
    var kode = saham && saham.kode ? saham.kode : '';
    var nama = saham && saham.nama ? saham.nama : '';
    if (h <= 0 || l < C.biaya.minBuyLot) {
      return { ok: false, pesan: 'Harga/lots tidak valid (minimal ' + C.biaya.minBuyLot + ' lot).' };
    }
    var nilai = l * lotSize * h;
    var feePersen = (jenis === 'beli') ? C.biaya.beliFeePersen : C.biaya.jualFeePersen;
    var fee = Math.max(C.biaya.minFee, nilai * feePersen / 100 +
      (jenis === 'beli' ? 0 : nilai * C.biaya.stampDutyPersen / 100));

    if (jenis === 'beli') {
      var butuh = nilai + fee;
      if (butuh > p.modal) {
        return { ok: false, pesan: 'Modal tunai tidak cukup. Butuh Rp' + Math.round(butuh).toLocaleString('id-ID') + '.' };
      }
      var entry = {
        id: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        kode: kode, nama: nama, jenis: 'beli', harga: h, hargaMasuk: h, lots: l,
        nilai: round(nilai, 0), fee: round(fee, 0), modalAwal: round(nilai + fee, 0),
        hargaSekarang: h, tgl: new Date().toISOString().slice(0, 10),
        catatan: catatan || '', paper: true
      };
      p.posisi.push(entry);
      p.totalBiaya = num(p.totalBiaya) + fee;
      p.modal = Math.max(0, p.modal - entry.modalAwal);
      paperSave();
      return { ok: true, order: clone(entry), summary: paperSummary() };
    }
    if (jenis === 'jual') {
      var idxs = [];
      for (var i = 0; i < p.posisi.length; i++) if (p.posisi[i].kode === kode) idxs.push(i);
      if (!idxs.length) return { ok: false, pesan: 'Tidak ada posisi ' + kode + ' untuk dijual.' };
      var lotDimiliki = 0;
      for (var a = 0; a < idxs.length; a++) lotDimiliki += num(p.posisi[idxs[a]].lots);
      if (l > lotDimiliki) return { ok: false, pesan: 'Lot melebihi posisi (' + lotDimiliki + ' lot).' };
      var feePerLot = fee / l;
      var sisa = l, proceeds = 0, pnlTotal = 0, digeser = 0;
      var tglJual = new Date().toISOString().slice(0, 10);
      for (var k = 0; k < idxs.length && sisa > 0; k++) {
        var pos = p.posisi[idxs[k] - digeser];
        var lotPos = num(pos.lots);
        var take = Math.min(sisa, lotPos);
        var nilaiTake = take * lotSize * h;
        var feeTake = round(feePerLot * take, 0);
        var modalPos = num(pos.modalAwal);
        var porsi = lotPos > 0 ? take / lotPos : 1;
        var pnlTake = nilaiTake - feeTake - round(modalPos * porsi, 0);
        p.riwayat.push({ kode: kode, nama: nama, tgl: tglJual, pnl: round(pnlTake, 0), hargaBeli: hargaMasukPosisi(pos), hargaJual: h, lots: take, fee: feeTake });
        pnlTotal += pnlTake;
        proceeds += nilaiTake - feeTake;
        if (take >= lotPos) { p.posisi.splice(idxs[k] - digeser, 1); digeser++; }
        else { pos.lots = lotPos - take; pos.modalAwal = round(modalPos * (1 - porsi), 0); pos.nilai = round(pos.lots * lotSize * hargaMasukPosisi(pos), 0); }
        sisa -= take;
      }
      p.totalBiaya = num(p.totalBiaya) + fee;
      p.modal += proceeds;
      paperSave();
      return { ok: true, order: { kode: kode, nama: nama, jenis: 'jual', harga: h, lots: l, nilai: round(nilai, 0), fee: round(fee, 0), pnl: round(pnlTotal, 0), tgl: tglJual }, summary: paperSummary() };
    }
    return { ok: false, pesan: 'Jenis order tidak dikenal.' };
  }

  function paperMark(hargaTerbaru) {
    var p = paperLoad();
    for (var i = 0; i < p.posisi.length; i++) {
      var k = p.posisi[i].kode;
      if (hargaTerbaru && isNum(hargaTerbaru[k])) p.posisi[i].hargaSekarang = hargaTerbaru[k];
    }
    paperSave();
    return paperSummary();
  }

  /* ---------------------------------------------------------
     11. STRATEGI (WAJIB PERSETUJUAN PENGGUNA)
     --------------------------------------------------------- */

  var STRATEGI_KEY = 'nava.trader.strategi.v1';
  var cacheStrategi = null;
  var FIELD_STRATEGI = ['minSkorEntry', 'minSkorJual', 'atrMultSL', 'rrMinimal'];

  function defaultStrategi() {
    var C = getConfig();
    var hari = new Date().toISOString().slice(0, 10);
    return {
      versi: 2, status: 'Aktif', nama: 'AI Adaptive v2 (Regime + RS + Breakout)',
      minSkorEntry: C.minSkorEntry, minSkorJual: C.minSkorJual,
      atrMultSL: C.atrMultSL, rrMinimal: C.rrMinimal,
      dibuat: hari, disetujuiPada: hari,
      catatan: 'Parameter hanya berubah setelah persetujuan eksplisit pengguna.'
    };
  }

  function strategiLoad() {
    if (cacheStrategi) return cacheStrategi;
    try {
      var raw = w.localStorage ? w.localStorage.getItem(STRATEGI_KEY) : null;
      cacheStrategi = raw ? JSON.parse(raw) : defaultStrategi();
    } catch (_e) { cacheStrategi = defaultStrategi(); }
    if (!cacheStrategi || typeof cacheStrategi !== 'object') cacheStrategi = defaultStrategi();
    return cacheStrategi;
  }

  function strategiSave() {
    if (w.localStorage) {
      try { w.localStorage.setItem(STRATEGI_KEY, JSON.stringify(cacheStrategi)); } catch (_e) {}
    }
  }

  var RENTANG_STRATEGI = {
    minSkorEntry: [1, 100], minSkorJual: [0, 99], atrMultSL: [0.1, 10], rrMinimal: [0.1, 20]
  };
  function strategiUsulkan(patch) {
    var s = clone(strategiLoad());
    if (!s.aktifSebelumUsulan) {
      s.aktifSebelumUsulan = {};
      FIELD_STRATEGI.forEach(function (f) { s.aktifSebelumUsulan[f] = s[f]; });
    }
    if (patch && typeof patch === 'object') {
      for (var k = 0; k < FIELD_STRATEGI.length; k++) {
        var f = FIELD_STRATEGI[k];
        if (Object.prototype.hasOwnProperty.call(patch, f)) {
          var n = Number(patch[f]);
          var r = RENTANG_STRATEGI[f];
          if (isFinite(n) && n >= r[0] && n <= r[1]) s[f] = n;
        }
      }
    }
    s.status = 'Menunggu Persetujuan';
    s.diusulkan = new Date().toISOString().slice(0, 10);
    cacheStrategi = s;
    strategiSave();
    return clone(s);
  }

  function strategiSetujui() {
    var s = clone(strategiLoad());
    if (s.status !== 'Menunggu Persetujuan') return { ok: false, pesan: 'Tidak ada usulan yang menunggu persetujuan.' };
    s.status = 'Aktif';
    s.versi += 1;
    s.disetujuiPada = new Date().toISOString().slice(0, 10);
    delete s.diusulkan;
    delete s.aktifSebelumUsulan;
    cacheStrategi = s;
    strategiSave();
    setConfig({ minSkorEntry: s.minSkorEntry, minSkorJual: s.minSkorJual, atrMultSL: s.atrMultSL, rrMinimal: s.rrMinimal });
    return { ok: true, strategi: clone(s) };
  }

  function strategiTolak() {
    var s = clone(strategiLoad());
    if (s.aktifSebelumUsulan) {
      FIELD_STRATEGI.forEach(function (f) {
        if (isFinite(Number(s.aktifSebelumUsulan[f]))) s[f] = Number(s.aktifSebelumUsulan[f]);
      });
      delete s.aktifSebelumUsulan;
    }
    s.status = 'Aktif';
    delete s.diusulkan;
    cacheStrategi = s;
    strategiSave();
    return clone(s);
  }

  /* ---------------------------------------------------------
     12. ANALISA PASAR PENUH (RS vs IHSG & SEKTOR)
     --------------------------------------------------------- */

  function muatPasar(json) {
    if (!json || typeof json !== 'object') return { ihsg: null, saham: [], meta: null, watchlist: [] };
    return {
      ihsg: json.ihsg || null,
      saham: Array.isArray(json.saham) ? json.saham : [],
      meta: json.meta || null,
      makro: json.makro || null,
      watchlist: Array.isArray(json.watchlist) ? json.watchlist.map(String) : []
    };
  }

  function watchlistKode(pasar) {
    if (!pasar) return [];
    if (pasar.watchlist && pasar.watchlist.length) return pasar.watchlist;
    return (pasar.saham || []).map(function (s) { return s.kode; });
  }

  function analisaSemua(pasar) {
    var C = getConfig();
    var iHSG = analisaIHSG(pasar.ihsg);
    var regimeObj = deteksiRegime(iHSG);
    var wl = (pasar.watchlist || []).map(String);

    setKonteksPasar(pasar);
    konteksPasar.ihsg = iHSG;
    konteksPasar.regime = regimeObj;

    var F = modulFund();
    if (F) {
      var petaSektor = {};
      (pasar.saham || []).forEach(function (s) {
        var sek = (s.profil && s.profil.sector) ? s.profil.sector : null;
        if (!sek || !s.fundamental) return;
        var m = F.metrikValuasi(s.fundamental);
        if (!m) return;
        if (!petaSektor[sek]) petaSektor[sek] = [];
        petaSektor[sek].push(m);
      });
      konteksPasar.sektor = petaSektor;
    }

    // Hitung return 1M (21 bar) dan 3M (63 bar) untuk IHSG & rata-rata sektor
    var barIhsg = (pasar.ihsg && pasar.ihsg.bar) || [];
    var retIhsg1M = retNBars(barIhsg, 21);
    var retIhsg3M = retNBars(barIhsg, 63);
    var sectorReturns3M = {};
    (pasar.saham || []).forEach(function (s) {
      var sek = (s.profil && s.profil.sector) || null;
      var r3 = retNBars(s.bar, 63);
      if (!sek || !isNum(r3)) return;
      if (!sectorReturns3M[sek]) sectorReturns3M[sek] = [];
      sectorReturns3M[sek].push(r3);
    });
    var sectorAvg3M = {};
    for (var sk in sectorReturns3M) {
      if (Object.prototype.hasOwnProperty.call(sectorReturns3M, sk)) {
        sectorAvg3M[sk] = mean(sectorReturns3M[sk]);
      }
    }

    var hasil = (pasar.saham || []).map(function (s) {
      var r1 = retNBars(s.bar, 21);
      var r3 = retNBars(s.bar, 63);
      var sek = (s.profil && s.profil.sector) || null;
      var rsIHSG1M = (isNum(r1) && isNum(retIhsg1M)) ? round(r1 - retIhsg1M, 2) : null;
      var rsIHSG3M = (isNum(r3) && isNum(retIhsg3M)) ? round(r3 - retIhsg3M, 2) : null;
      var rsSektor3M = (isNum(r3) && sek && isNum(sectorAvg3M[sek])) ? round(r3 - sectorAvg3M[sek], 2) : null;

      var a = analisaSaham(s, C, {
        regime: regimeObj,
        rsIHSG1M: rsIHSG1M,
        rsIHSG3M: rsIHSG3M,
        rsSektor3M: rsSektor3M
      });
      a.watchlist = wl.indexOf(String(s.kode)) >= 0;
      a.rezimPasar = regimeObj.regime;
      return a;
    });

    var rank = {
      'BUY': 0, 'ACCUMULATION': 1, 'HOLD': 2, 'WAIT': 3,
      'REDUCE': 4, 'SELL': 5, 'AVOID': 6, 'DATA_BLOCKED': 7
    };
    hasil.sort(function (a, b) {
      var ra = rank[a.aiSignal] !== undefined ? rank[a.aiSignal] : 9;
      var rb = rank[b.aiSignal] !== undefined ? rank[b.aiSignal] : 9;
      if (ra !== rb) return ra - rb;
      return (b.adaptiveScore || 0) - (a.adaptiveScore || 0);
    });

    return {
      ihsg: iHSG,
      regime: regimeObj,
      hasil: hasil,
      meta: pasar.meta || null,
      makro: F ? F.laporanMakro(null, konteksPasar.makro, iHSG) : null
    };
  }

  function ringkasVerdict(hasil) {
    var r = {
      'BUY': 0, 'ACCUMULATION': 0, 'WAIT': 0, 'HOLD': 0,
      'REDUCE': 0, 'SELL': 0, 'AVOID': 0, 'DATA_BLOCKED': 0,
      'Beli': 0, 'Tunggu': 0, 'Jual': 0, 'Tidak Ada Setup': 0
    };
    (hasil || []).forEach(function (a) {
      if (a.aiSignal) r[a.aiSignal] = (r[a.aiSignal] || 0) + 1;
      if (a.verdict) r[a.verdict] = (r[a.verdict] || 0) + 1;
    });
    return r;
  }

  w.NavaTraderCore = {
    SUMBER: SUMBER,
    BIAYA_DEFAULT: BIAYA_DEFAULT,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    getConfig: getConfig, setConfig: setConfig, resetConfig: resetConfig,
    fraksiBEI: fraksiBEI, bulatFraksiBEI: bulatFraksiBEI,
    sma: sma, ema: ema, rsi: rsi, mfi: mfi, macd: macd, bollinger: bollinger,
    atr: atr, stochastic: stochastic, hitungIndikator: hitungIndikator,
    pctChange: pctChange, mean: mean, retNBars: retNBars,
    skorTeknikal: skorTeknikal, skorFundamental: skorFundamental,
    deteksiEarlyBreakout: deteksiEarlyBreakout, deteksiRegime: deteksiRegime,
    bobotAdaptif: bobotAdaptif,
    susunLevel: susunLevel, hitungRiskPlan: hitungRiskPlan,
    resistensiTerdekat: resistensiTerdekat, modulBandar: modulBandar,
    analisaSaham: analisaSaham, analisaIHSG: analisaIHSG,
    analisaSemua: analisaSemua, ringkasVerdict: ringkasVerdict,
    muatPasar: muatPasar, watchlistKode: watchlistKode,
    backtest: backtest, compareBacktestV1V2: compareBacktestV1V2,
    paperLoad: paperLoad, paperReset: paperReset, paperSetModal: paperSetModal,
    paperSummary: paperSummary, paperOrder: paperOrder, paperMark: paperMark,
    strategiLoad: strategiLoad, strategiUsulkan: strategiUsulkan,
    strategiSetujui: strategiSetujui, strategiTolak: strategiTolak,
    util: { clamp: clamp, round: round, num: num, isNum: isNum, clone: clone }
  };

})(typeof window !== 'undefined' ? window : this);
