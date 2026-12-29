import { fetch } from 'sdk';

// endpoints/marketData.js — Bar harian Yahoo Finance untuk Nava Trader Pro.
// Hosting statis tgcloud tidak punya server Node (/api/market tidak ada),
// jadi endpoint Serverless ini yang mengambil Yahoo dari sisi server.
// Balasan: { ok, diambilPada, bars: { KODE: [[tgl,open,high,low,close,volume],...] }, gagal: [] }
// Data Yahoo BEI umumnya tertunda ±10-15 menit saat jam bursa, bukan feed resmi BEI.

const KODE = ['BBCA','BBRI','BMRI','BBTN','TLKM','ASII','ANTM','ADRO','KLBF','PGAS',
  'SMGR','UNVR','ICBP','INDF','TPIA','GOTO','MDKA','BRMS','AMRT','BJBR'];
const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

function tglWIB(epochSec) {
  const d = new Date(epochSec * 1000 + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}

async function ambilSatu(simbol) {
  let galatTerakhir = null;
  for (const host of HOSTS) {
    try {
      const url = host + '/v8/finance/chart/' + encodeURIComponent(simbol) +
        '?interval=1d&range=2y';
      const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
      if (!res.ok) { galatTerakhir = new Error('HTTP ' + res.status); continue; }
      const json = await res.json();
      const r = json && json.chart && json.chart.result && json.chart.result[0];
      if (!r || !Array.isArray(r.timestamp)) { galatTerakhir = new Error('respons kosong'); continue; }
      const q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
      const bars = [];
      for (let i = 0; i < r.timestamp.length; i++) {
        const close = q.close && q.close[i];
        if (typeof close !== 'number' || !isFinite(close) || close <= 0) continue;
        const num = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : close);
        bars.push([tglWIB(r.timestamp[i]), num(q.open && q.open[i]), num(q.high && q.high[i]),
          num(q.low && q.low[i]), Math.round(close * 100) / 100,
          Math.round((q.volume && q.volume[i]) || 0)]);
      }
      // Bar terakhir bisa dobel tanggal saat sesi berjalan; yang terakhir menang.
      const rapi = [];
      for (const b of bars) {
        if (rapi.length && rapi[rapi.length - 1][0] === b[0]) rapi[rapi.length - 1] = b;
        else rapi.push(b);
      }
      if (!rapi.length) { galatTerakhir = new Error('tidak ada bar valid'); continue; }
      return rapi;
    } catch (e) { galatTerakhir = e; }
  }
  throw galatTerakhir || new Error('gagal mengambil ' + simbol);
}

export default async function (input, ctx) {
  const target = KODE.map((k) => [k, k + '.JK']).concat([['IHSG', '^JKSE']]);
  const bars = {};
  const gagal = [];
  const antre = target.slice();
  async function pekerja() {
    while (antre.length) {
      const [kode, simbol] = antre.shift();
      try { bars[kode] = await ambilSatu(simbol); }
      catch (e) { gagal.push(kode); }
    }
  }
  await Promise.all([pekerja(), pekerja(), pekerja(), pekerja(), pekerja()]);
  return {
    ok: Object.keys(bars).length > 0,
    sumber: 'Yahoo Finance (chart API, endpoint Telegram Cloud)',
    diambilPada: new Date().toISOString(),
    bars,
    gagal
  };
}
