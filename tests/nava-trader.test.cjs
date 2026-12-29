'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS:', name);
  } catch (err) {
    console.error('FAIL:', name);
    console.error(err);
    process.exitCode = 1;
  }
}

function loadBrowserModule(relPath, sandbox) {
  const full = path.join(__dirname, '..', relPath);
  const code = fs.readFileSync(full, 'utf8');
  vm.runInContext(code, sandbox, { filename: relPath });
}

function makeOhlcv(n, startPrice, driftPerBar, startDateIso = '2025-01-02') {
  const bars = [];
  let p = startPrice;
  const startMs = Date.parse(startDateIso + 'T00:00:00Z');
  let d = 0;
  while (bars.length < n) {
    const dt = new Date(startMs + d * 86400000);
    d++;
    const dow = dt.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const wave = Math.sin(bars.length / 4) * (p * 0.015);
    const open = Math.round(p);
    const close = Math.max(50, Math.round(p + driftPerBar + wave));
    const high = Math.max(open, close) + Math.round(p * 0.012);
    const low = Math.max(50, Math.min(open, close) - Math.round(p * 0.012));
    bars.push({
      tgl: dt.toISOString().slice(0, 10),
      open, high, low, close,
      volume: 1000000 + (bars.length % 7) * 150000
    });
    p = close;
  }
  return bars;
}

// 1. market-providers.js
const mp = require('../lib/market-providers.cjs');

test('market-providers: sanitizeCode & SSRF protection', () => {
  assert.equal(mp.sanitizeCode('bbca.jk'), 'BBCA');
  assert.equal(mp.sanitizeCode('IHSG'), '^JKSE');
  assert.equal(mp.toYahooSymbol('TLKM'), 'TLKM.JK');
  assert.equal(mp.toYahooSymbol('IHSG'), '^JKSE');
  assert.equal(mp.sanitizeCode('../../etc/passwd'), null);
  assert.equal(mp.sanitizeCode('http://evil.com/BBCA'), null);
  assert.equal(mp.sanitizeCode('BBCA&range=max'), null);
});

test('market-providers: validateAndNormalizeBars drops bad rows & sorts ascending WIB', () => {
  const res = mp.validateAndNormalizeBars({
    timestamp: [
      Date.parse('2026-12-28T09:00:00Z') / 1000,
      Date.parse('2026-12-25T09:00:00Z') / 1000,
      Date.parse('2026-12-26T09:00:00Z') / 1000,
      null,
      Date.parse('2026-12-29T09:00:00Z') / 1000
    ],
    indicators: {
      quote: [{
        open: [9000, 8800, null, 100, 9100],
        high: [9150, 8950, null, 100, 9200],
        low: [8950, 8750, null, 100, 9050],
        close: [9100, 8900, null, 100, -5],
        volume: [10000, 20000, 0, 0, 5000]
      }]
    }
  });
  assert.equal(res.bars.length, 2);
  assert.equal(res.dropped, 3);
  assert.equal(res.bars[0].tgl, '2026-12-25');
  assert.equal(res.bars[1].tgl, '2026-12-28');
});

test('market-providers: Yahoo freshness never claims REAL-TIME', () => {
  // Tuesday 2026-12-29 10:00 WIB (03:00 UTC) -> market open
  const openMs = Date.parse('2026-12-29T03:00:00Z');
  const freshEpoch = Math.floor((openMs - 5 * 60 * 1000) / 1000);
  const f1 = mp.classifyYahooQuoteFreshness(freshEpoch, openMs);
  assert.equal(f1.dataType, 'DELAYED');
  assert.equal(f1.isDelayed, true);
  assert.equal(f1.signalBlocked, false);

  // Market closed -> 2026-12-29 19:00 WIB (12:00 UTC)
  const closedMs = Date.parse('2026-12-29T12:00:00Z');
  const eodEpoch = Math.floor(Date.parse('2026-12-29T09:00:00Z') / 1000);
  const f2 = mp.classifyYahooQuoteFreshness(eodEpoch, closedMs);
  assert.equal(f2.dataType, 'EOD');
  assert.equal(f2.signalBlocked, false);

  // 5 days old -> DATA STALE + signalBlocked
  const staleEpoch = Math.floor(Date.parse('2026-12-21T09:00:00Z') / 1000);
  const f3 = mp.classifyYahooQuoteFreshness(staleEpoch, closedMs);
  assert.equal(f3.dataType, 'DATA STALE');
  assert.equal(f3.signalBlocked, true);

  // Missing timestamp -> DATA UNAVAILABLE + signalBlocked
  const f4 = mp.classifyYahooQuoteFreshness(null, closedMs);
  assert.equal(f4.dataType, 'DATA UNAVAILABLE');
  assert.equal(f4.signalBlocked, true);

  // Future timestamp -> DATA STALE + signalBlocked
  const futureEpoch = Math.floor((closedMs + 3600 * 1000) / 1000);
  const f5 = mp.classifyYahooQuoteFreshness(futureEpoch, closedMs);
  assert.equal(f5.dataType, 'DATA STALE');
  assert.equal(f5.signalBlocked, true);
});

test('market-providers: getProviderStatus defaults to yahoo & hides keys', () => {
  const ps = mp.getProviderStatus();
  assert.equal(ps.active, 'yahoo');
  assert.equal(ps.adapters.yahoo.configured, true);
  const serialized = JSON.stringify(ps);
  assert.equal(serialized.includes('API_KEY'), false);
});

// 2. Load browser modules inside isolated VM context
const memStore = {};
const win = {
  console,
  localStorage: {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(memStore, k) ? memStore[k] : null),
    setItem: (k, v) => { memStore[k] = String(v); }
  }
};
win.window = win;
win.self = win;
const ctx = vm.createContext(win);

loadBrowserModule('public/assets/js/nava-kesegaran.js', ctx);
loadBrowserModule('public/assets/js/nava-trader-bandar.js', ctx);
loadBrowserModule('public/assets/js/nava-trader-fund.js', ctx);
loadBrowserModule('public/assets/js/nava-trader-core.js', ctx);

const K = win.NavaKesegaran;
const F = win.NavaTraderFund;
const B = win.NavaTraderBandar;
const Core = win.NavaTraderCore;

test('nava-kesegaran: WIB hours & stale signal blocking', () => {
  // Friday 2026-12-25 12:00 WIB (05:00 UTC) -> ISTIRAHAT Jumat
  const friBreak = K.statusBursaWIB(Date.parse('2026-12-25T05:00:00Z'));
  assert.equal(friBreak.status, 'ISTIRAHAT');
  assert.equal(friBreak.buka, false);

  // Sunday -> TUTUP
  const sun = K.statusBursaWIB(Date.parse('2026-12-27T04:00:00Z'));
  assert.equal(sun.status, 'TUTUP');

  // 4 sessions stale -> signalBlocked
  const stale = K.nilai('2026-12-22', Date.parse('2026-12-29T12:00:00Z'));
  assert.equal(stale.dataType, 'DATA STALE');
  assert.equal(stale.signalBlocked, true);
});

test('nava-trader-fund: no ReferenceError when marketCap present & 4-state regime', () => {
  F.setHargaSaham(9000);
  const val = F.laporanValuasi({
    summaryDetail: { trailingPE: { raw: 12.5 }, marketCap: { raw: 1000000000000000 } },
    defaultKeyStatistics: { priceToBook: { raw: 3.1 } },
    financialData: { freeCashflow: { raw: 50000000000000 } }
  });
  assert.equal(val.tersedia, true);
  assert.ok(val.metrik.fcfYield > 0);

  const rVol = F.regimePasar({ tersedia: true, tren: 'Bullish', volatilitas: 0.032, harga: 7000, sma50: 6800 });
  assert.equal(rVol.regime, 'High Volatility');
});

test('nava-trader-core: BEI tick rounding & Risk Engine net R/R + lot sizing', () => {
  assert.equal(Core.fraksiBEI(150), 1);
  assert.equal(Core.fraksiBEI(400), 2);
  assert.equal(Core.fraksiBEI(1500), 5);
  assert.equal(Core.fraksiBEI(3500), 10);
  assert.equal(Core.fraksiBEI(9000), 25);
  assert.equal(Core.bulatFraksiBEI(9013, 'floor'), 9000);
  assert.equal(Core.bulatFraksiBEI(9013, 'ceil'), 9025);

  const level = { harga: 5000, batasRugi: 4750, target1: 5500, target2: 6000, rasioRR: 2.0 };
  const plan = Core.hitungRiskPlan(level, {
    modalAkun: 10000000,
    risikoPersen: 1.5,
    biaya: { beliFeePersen: 0.15, jualFeePersen: 0.25, stampDutyPersen: 0.10, slippagePersen: 0.15, lotSize: 100 }
  });
  assert.ok(plan.rrNet < plan.rrGross, 'Net R/R must be lower than gross R/R after fees/tax/slippage');
  assert.ok(plan.modalTerpakai <= plan.modalAkun);
  assert.ok(plan.risikoRp <= plan.riskBudgetRp * 1.01);
});

test('nava-trader-core: honest partial re-weighting & stale data blocking', () => {
  const bars = makeOhlcv(160, 5000, 12, '2026-05-01');
  const todayStr = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  // Shift last bar date to today so it's not blocked by staleness
  bars[bars.length - 1].tgl = todayStr;

  const noFund = Core.analisaSaham({ kode: 'TEST', nama: 'Test No Fund', bar: bars, fundamental: null });
  const withFund = Core.analisaSaham({
    kode: 'TEST', nama: 'Test With Fund', bar: bars,
    fundamental: { per: 9, pbv: 1.2, roe: 19, dividendYield: 5.5, earningsGrowth: 18 }
  });

  assert.equal(noFund.skorFundamental, null, 'Missing fundamental must stay null');
  assert.ok(withFund.confidence > noFund.confidence, 'Complete fundamental should raise confidence');
  const sumW = noFund.pillars.reduce((acc, p) => acc + p.effectiveWeightPct, 0);
  assert.ok(Math.abs(sumW - 100) < 0.6, 'Effective weights of available pillars must re-weight to ~100%');

  const blocked = Core.analisaSaham({ kode: 'FAIL', nama: 'Failed', bar: bars, fetchFailed: true });
  assert.equal(blocked.aiSignal, 'DATA_BLOCKED');
  assert.equal(blocked.signalBlocked, true);
});

test('nava-trader-core: Backtest V1 vs V2 runs cleanly with zero look-ahead bias metrics', () => {
  const stockBars = makeOhlcv(240, 2000, 8, '2025-01-02');
  const ihsgBars = makeOhlcv(240, 6800, 5, '2025-01-02');
  const cmp = Core.compareBacktestV1V2(stockBars, ihsgBars, Core.getConfig(), {
    modal: 20000000, stopPct: 5, takePct: 10, risikoPersen: 1.5,
    beliFeePersen: 0.15, jualFeePersen: 0.25, stampDutyPersen: 0.10, slippagePersen: 0.15, lotSize: 100
  });
  assert.equal(cmp.ok, true);
  assert.equal(cmp.v1.ok, true);
  assert.equal(cmp.v2.ok, true);
  assert.equal(typeof cmp.v1.maxDrawdownPct, 'number');
  assert.equal(typeof cmp.v2.expectancyPct, 'number');
  assert.equal(typeof cmp.v1.totalSlippageCost, 'number');
  if (cmp.v2.jumlahTrade < 10) {
    assert.equal(cmp.v2.sampelCukup, false);
    assert.match(cmp.v2.catatan, /PERINGATAN/);
  }
});

test('nava-trader-bandar: returns valid distribution proxy score (-100..+100)', () => {
  const bars = makeOhlcv(90, 4000, 10, '2025-06-01');
  const out = B.analisisBandar(bars, {});
  assert.equal(out.ada, true);
  assert.ok(out.skor >= -100 && out.skor <= 100);
});

if (!process.exitCode) {
  console.log(`\nALL ${passed} NAVA TRADER TESTS PASSED`);
}
