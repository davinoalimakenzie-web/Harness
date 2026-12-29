'use strict';

/**
 * Data Provider Adapter untuk NAVA TRADER PRO (BEI / IDX).
 * - Default: Yahoo Finance (diperkeras: timeout, retry/backoff, cookie/crumb,
 *   host fallback query1/query2, circuit breaker, validasi OHLCV, timezone WIB).
 * - Slot adapter opsional via env server: API.co.id (REST /idx/v2).
 * - Tidak pernah mengklaim data delayed/EOD/basi sebagai REAL-TIME.
 * - Tidak pernah menyimpan atau mengembalikan API key ke client.
 */

const fs = require('fs');
const path = require('path');

const WIB_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 86400 * 1000;
const TICKER_RE = /^[A-Z0-9]{2,8}$/;
const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function isNum(x) {
  return typeof x === 'number' && Number.isFinite(x);
}

function round(n, d = 2) {
  if (!isNum(n)) return null;
  const f = Math.pow(10, d);
  return Math.round(n * f) / f;
}

function toWibDateStr(epochMs) {
  const d = new Date(epochMs + WIB_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toWibDisplay(epochMs) {
  if (!isNum(epochMs)) return '';
  try {
    return new Date(epochMs).toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }) + ' WIB';
  } catch (_e) {
    return toWibDateStr(epochMs) + ' WIB';
  }
}

function getBeiMarketStatus(nowMs = Date.now()) {
  const wib = new Date(nowMs + WIB_OFFSET_MS);
  const day = wib.getUTCDay(); // 0=Sun..6=Sat
  const hour = wib.getUTCHours();
  const minute = wib.getUTCMinutes();
  const totalMin = hour * 60 + minute;
  const dateWIB = toWibDateStr(nowMs);
  const timeWIB = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} WIB`;
  const isWeekday = day >= 1 && day <= 5;

  let status = 'TUTUP';
  let session = 'Di luar jam bursa';
  let open = false;

  if (day >= 1 && day <= 4) {
    if (totalMin >= 540 && totalMin < 720) {
      status = 'BUKA'; session = 'Sesi 1 (Sen–Kam)'; open = true;
    } else if (totalMin >= 720 && totalMin < 810) {
      status = 'ISTIRAHAT'; session = 'Istirahat Siang';
    } else if (totalMin >= 810 && totalMin < 950) {
      status = 'BUKA'; session = 'Sesi 2 (Sen–Kam)'; open = true;
    } else if (totalMin >= 950 && totalMin <= 965) {
      status = 'BUKA'; session = 'Pre/Post-Closing'; open = true;
    } else if (totalMin < 540) {
      session = 'Pra-pembukaan';
    } else {
      session = 'Pasar sudah tutup';
    }
  } else if (day === 5) {
    if (totalMin >= 540 && totalMin < 690) {
      status = 'BUKA'; session = 'Sesi 1 (Jumat)'; open = true;
    } else if (totalMin >= 690 && totalMin < 840) {
      status = 'ISTIRAHAT'; session = 'Istirahat Jumat';
    } else if (totalMin >= 840 && totalMin < 950) {
      status = 'BUKA'; session = 'Sesi 2 (Jumat)'; open = true;
    } else if (totalMin >= 950 && totalMin <= 965) {
      status = 'BUKA'; session = 'Pre/Post-Closing'; open = true;
    } else if (totalMin < 540) {
      session = 'Pra-pembukaan';
    } else {
      session = 'Pasar sudah tutup';
    }
  } else {
    session = 'Akhir pekan (bursa tutup)';
  }

  return { status, open, session, isWeekday, dateWIB, timeWIB };
}

function dateWibToEpochStart(dateStr) {
  const parts = String(dateStr || '').split('-');
  if (parts.length !== 3) return null;
  const y = Number(parts[0]), m = Number(parts[1]), d = Number(parts[2]);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d) - WIB_OFFSET_MS;
}

function missedTradingSessions(dateStr, nowMs = Date.now()) {
  const start = dateWibToEpochStart(dateStr);
  if (!isNum(start)) return null;
  const todayStr = toWibDateStr(nowMs);
  const end = dateWibToEpochStart(todayStr);
  if (!isNum(end)) return null;
  if (end <= start) return 0;
  let missed = 0;
  let cur = start;
  while (cur < end) {
    cur += DAY_MS;
    const dow = new Date(cur + WIB_OFFSET_MS).getUTCDay();
    if (dow !== 0 && dow !== 6) missed++;
  }
  return missed;
}

function sanitizeCode(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().toUpperCase();
  if (!s) return null;
  if (s === 'IHSG' || s === '^JKSE' || s === '%5EJKSE' || s === 'JKSE') return '^JKSE';
  s = s.replace(/\.JK$/i, '');
  if (!TICKER_RE.test(s)) return null;
  return s;
}

function toYahooSymbol(code) {
  const c = sanitizeCode(code);
  if (!c) return null;
  return c === '^JKSE' ? '^JKSE' : `${c}.JK`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAllowedHost(urlStr, allowedSuffixes) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return allowedSuffixes.some((suf) => host === suf || host.endsWith('.' + suf));
  } catch (_e) {
    return false;
  }
}

/* -------------------- Yahoo Cookie/Crumb & Circuit Breaker -------------------- */
const yahooSession = {
  cookie: '',
  crumb: '',
  fetchedAt: 0,
  ttlMs: 30 * 60 * 1000,
  consecFailures: 0,
  openUntil: 0
};

function isCircuitOpen(state = yahooSession) {
  return Date.now() < state.openUntil;
}

function recordSuccess(state = yahooSession) {
  state.consecFailures = 0;
  state.openUntil = 0;
}

function recordFailure(state = yahooSession) {
  state.consecFailures += 1;
  if (state.consecFailures >= 5) {
    state.openUntil = Date.now() + 60 * 1000;
  }
}

async function refreshYahooCrumb(force = false) {
  const now = Date.now();
  if (!force && yahooSession.crumb && (now - yahooSession.fetchedAt) < yahooSession.ttlMs) {
    return { cookie: yahooSession.cookie, crumb: yahooSession.crumb };
  }
  try {
    const fcResp = await fetch('https://fc.yahoo.com/', {
      headers: { 'User-Agent': DEFAULT_UA, 'Accept': 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(4500)
    }).catch(() => null);
    let cookieHeader = '';
    if (fcResp && typeof fcResp.headers.getSetCookie === 'function') {
      cookieHeader = fcResp.headers.getSetCookie().map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    } else if (fcResp) {
      const sc = fcResp.headers.get('set-cookie');
      if (sc) cookieHeader = sc.split(',')[0].split(';')[0].trim();
    }
    if (cookieHeader) {
      const crumbResp = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
        headers: {
          'User-Agent': DEFAULT_UA,
          'Accept': 'text/plain',
          'Cookie': cookieHeader
        },
        signal: AbortSignal.timeout(4500)
      }).catch(() => null);
      if (crumbResp && crumbResp.ok) {
        const crumbText = (await crumbResp.text()).trim();
        if (crumbText && !crumbText.includes('<') && crumbText.length < 64) {
          yahooSession.cookie = cookieHeader;
          yahooSession.crumb = crumbText;
          yahooSession.fetchedAt = now;
          return { cookie: cookieHeader, crumb: crumbText };
        }
      }
    }
  } catch (_err) {
    // Biarkan fallback tanpa crumb jika jaringan menolak fc.yahoo.com
  }
  return { cookie: '', crumb: '' };
}

async function fetchYahooJson(pathname, timeoutMs = 8000, maxRetries = 2) {
  if (isCircuitOpen()) {
    const err = new Error('Yahoo Finance sementara jeda (circuit breaker aktif 60 detik).');
    err.status = 503;
    throw err;
  }

  let lastErr = null;
  let usedCrumb = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length];
    let url = host + pathname;
    const headers = {
      'User-Agent': DEFAULT_UA,
      'Accept': 'application/json,text/plain,*/*',
      'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
    };

    if (usedCrumb && yahooSession.crumb) {
      url += (url.includes('?') ? '&' : '?') + 'crumb=' + encodeURIComponent(yahooSession.crumb);
      if (yahooSession.cookie) headers.Cookie = yahooSession.cookie;
    }

    try {
      const resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (resp.ok) {
        const data = await resp.json();
        recordSuccess();
        return data;
      }

      const status = resp.status;
      lastErr = new Error(`Yahoo HTTP ${status}`);
      lastErr.status = status;

      if ((status === 401 || status === 403) && attempt < maxRetries) {
        usedCrumb = true;
        await refreshYahooCrumb(true);
        await sleep(300 + Math.floor(Math.random() * 250));
        continue;
      }
      if ((status === 429 || status >= 500) && attempt < maxRetries) {
        const retryAfterRaw = Number(resp.headers.get('retry-after'));
        const waitMs = isNum(retryAfterRaw)
          ? Math.min(3000, Math.max(400, retryAfterRaw * 1000))
          : (400 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        await sleep(waitMs);
        continue;
      }
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await sleep(300 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
        continue;
      }
    }
  }

  recordFailure();
  throw lastErr || new Error('Gagal terhubung ke Yahoo Finance');
}

/* -------------------- Validasi Bar OHLCV & Normalisasi -------------------- */
function validateAndNormalizeBars(result) {
  if (!result || !Array.isArray(result.timestamp) || !result.indicators || !result.indicators.quote || !result.indicators.quote[0]) {
    return { bars: [], dropped: 0 };
  }
  const ts = result.timestamp;
  const q = result.indicators.quote[0];
  const adjArr = result.indicators.adjclose && result.indicators.adjclose[0] && result.indicators.adjclose[0].adjclose;
  const byDate = new Map();
  let dropped = 0;

  for (let i = 0; i < ts.length; i++) {
    const epochSec = Number(ts[i]);
    if (!Number.isFinite(epochSec) || epochSec <= 0) { dropped++; continue; }
    const rawClose = q.close && q.close[i];
    const rawAdj = adjArr && adjArr[i];
    const close = isNum(rawClose) && rawClose > 0 ? rawClose : (isNum(rawAdj) && rawAdj > 0 ? rawAdj : null);
    if (close === null) { dropped++; continue; }

    const rawOpen = q.open && q.open[i];
    const rawHigh = q.high && q.high[i];
    const rawLow = q.low && q.low[i];
    const open = isNum(rawOpen) && rawOpen > 0 ? rawOpen : close;
    const high = Math.max(isNum(rawHigh) && rawHigh > 0 ? rawHigh : close, open, close);
    const low = Math.min(isNum(rawLow) && rawLow > 0 ? rawLow : close, open, close);
    const volRaw = q.volume && q.volume[i];
    const volume = isNum(volRaw) && volRaw >= 0 ? Math.round(volRaw) : 0;

    // Gunakan adjusted close hanya jika rasio adjustment masuk akal (>0.1 dan <10)
    // untuk menjaga OHLC konsisten terhadap dividend/split.
    let scale = 1;
    if (isNum(rawAdj) && rawAdj > 0 && isNum(rawClose) && rawClose > 0) {
      const ratio = rawAdj / rawClose;
      if (ratio > 0.1 && ratio < 10) scale = ratio;
    }

    const tgl = toWibDateStr(epochSec * 1000);
    byDate.set(tgl, {
      tgl,
      open: round(open * scale, 2),
      high: round(high * scale, 2),
      low: round(low * scale, 2),
      close: round(close * scale, 2),
      rawClose: round(close, 2),
      volume,
      epoch: epochSec
    });
  }

  const bars = Array.from(byDate.values()).sort((a, b) => (a.tgl < b.tgl ? -1 : a.tgl > b.tgl ? 1 : 0));
  return { bars, dropped };
}

function classifyYahooQuoteFreshness(waktuEpochSec, nowMs = Date.now()) {
  const bei = getBeiMarketStatus(nowMs);
  if (!isNum(waktuEpochSec) || waktuEpochSec <= 0) {
    return {
      dataType: 'DATA UNAVAILABLE',
      isStale: true,
      isDelayed: true,
      signalBlocked: true,
      blockReason: 'Timestamp kutipan tidak tersedia dari provider.',
      keyakinan: 'rendah',
      ageSeconds: null,
      marketDateWIB: null,
      waktuDataWIB: ''
    };
  }

  const epochMs = waktuEpochSec * 1000;
  const ageSeconds = Math.max(0, Math.round((nowMs - epochMs) / 1000));
  const marketDateWIB = toWibDateStr(epochMs);
  const waktuDataWIB = toWibDisplay(epochMs);
  const missed = missedTradingSessions(marketDateWIB, nowMs);

  // Jika umur data di masa depan secara aneh (> 10 menit), tandai stale.
  if (epochMs - nowMs > 10 * 60 * 1000) {
    return {
      dataType: 'DATA STALE',
      isStale: true,
      isDelayed: true,
      signalBlocked: true,
      blockReason: 'Timestamp data tidak valid (lebih maju dari jam server).',
      keyakinan: 'rendah',
      ageSeconds,
      marketDateWIB,
      waktuDataWIB
    };
  }

  // Selama jam bursa buka: Yahoo Finance unofficial chart API untuk BEI (.JK)
  // umumnya tertunda ±10–15 menit, jadi TIDAK boleh diklaim REAL-TIME.
  if (bei.open) {
    if (marketDateWIB === bei.dateWIB && ageSeconds <= 25 * 60) {
      return {
        dataType: 'DELAYED',
        isStale: false,
        isDelayed: true,
        signalBlocked: false,
        blockReason: '',
        keyakinan: ageSeconds <= 5 * 60 ? 'sedang' : 'sedang',
        ageSeconds,
        marketDateWIB,
        waktuDataWIB
      };
    }
    if (missed !== null && missed >= 1) {
      return {
        dataType: 'DATA STALE',
        isStale: true,
        isDelayed: true,
        signalBlocked: true,
        blockReason: `Data tertinggal ${missed} sesi bursa (per ${marketDateWIB}) saat pasar sedang buka.`,
        keyakinan: 'rendah',
        ageSeconds,
        marketDateWIB,
        waktuDataWIB
      };
    }
    return {
      dataType: 'DATA STALE',
      isStale: true,
      isDelayed: true,
      signalBlocked: true,
      blockReason: `Kutipan intraday tertunda ${Math.round(ageSeconds / 60)} menit saat jam bursa buka.`,
      keyakinan: 'rendah',
      ageSeconds,
      marketDateWIB,
      waktuDataWIB
    };
  }

  // Di luar jam bursa / akhir pekan: jika tanggal data masih hari ini atau 1 sesi lalu -> EOD valid.
  if (missed !== null && missed <= 1) {
    return {
      dataType: 'EOD',
      isStale: false,
      isDelayed: true,
      signalBlocked: false,
      blockReason: '',
      keyakinan: 'sedang',
      ageSeconds,
      marketDateWIB,
      waktuDataWIB
    };
  }

  return {
    dataType: 'DATA STALE',
    isStale: true,
    isDelayed: true,
    signalBlocked: true,
    blockReason: `Data terakhir ${marketDateWIB} (${missed} sesi bursa lalu).`,
    keyakinan: 'rendah',
    ageSeconds,
    marketDateWIB,
    waktuDataWIB
  };
}

/* -------------------- Adapter 1: Yahoo Finance (Default, Hardened) -------------------- */
async function yahooFetchQuote(code) {
  const sym = toYahooSymbol(code);
  if (!sym) throw new Error('Ticker tidak valid');

  // Pakai range=5d&interval=1d untuk mendapatkan previousClose yang akurat dari bar sebelumnya,
  // sekaligus mengambil meta.regularMarketPrice terbaru.
  const pathname = `/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5d`;
  const data = await fetchYahooJson(pathname, 8000, 2);
  const r = data && data.chart && data.chart.result && data.chart.result[0];
  if (!r || !r.meta) throw new Error('Respons Yahoo kosong');

  const meta = r.meta;
  const harga = isNum(meta.regularMarketPrice) && meta.regularMarketPrice > 0
    ? meta.regularMarketPrice
    : null;
  if (harga === null) throw new Error('Harga tidak valid');

  const { bars } = validateAndNormalizeBars(r);
  const marketTime = isNum(meta.regularMarketTime) ? meta.regularMarketTime : null;
  const marketDateWIB = marketTime ? toWibDateStr(marketTime * 1000) : (bars.length ? bars[bars.length - 1].tgl : null);

  // Perbaikan bug chartPreviousClose vs previousClose:
  // Utamakan regularMarketPreviousClose / previousClose, lalu bar penutupan sesi sebelumnya.
  let previousClose = null;
  let prevSource = 'none';
  if (isNum(meta.regularMarketPreviousClose) && meta.regularMarketPreviousClose > 0) {
    previousClose = meta.regularMarketPreviousClose;
    prevSource = 'meta.regularMarketPreviousClose';
  } else if (isNum(meta.previousClose) && meta.previousClose > 0) {
    previousClose = meta.previousClose;
    prevSource = 'meta.previousClose';
  } else if (bars.length >= 2) {
    const lastBar = bars[bars.length - 1];
    const refBar = (marketDateWIB && lastBar.tgl === marketDateWIB) ? bars[bars.length - 2] : lastBar;
    if (refBar && isNum(refBar.rawClose) && refBar.rawClose > 0) {
      previousClose = refBar.rawClose;
      prevSource = 'bar.penultimate';
    }
  } else if (isNum(meta.chartPreviousClose) && meta.chartPreviousClose > 0) {
    previousClose = meta.chartPreviousClose;
    prevSource = 'meta.chartPreviousClose';
  }

  const perubahan = (previousClose && previousClose > 0)
    ? round(((harga - previousClose) / previousClose) * 100, 2)
    : null;

  const q0 = r.indicators && r.indicators.quote && r.indicators.quote[0];
  let volume = isNum(meta.regularMarketVolume) && meta.regularMarketVolume >= 0
    ? Math.round(meta.regularMarketVolume)
    : 0;
  if (!volume && q0 && Array.isArray(q0.volume)) {
    for (let i = q0.volume.length - 1; i >= 0; i--) {
      if (isNum(q0.volume[i]) && q0.volume[i] > 0) { volume = Math.round(q0.volume[i]); break; }
    }
  }

  const fresh = classifyYahooQuoteFreshness(marketTime);
  const nowIso = new Date().toISOString();
  const displayKode = sym === '^JKSE' ? 'IHSG' : sym.replace(/\.JK$/, '');

  return {
    ok: true,
    kode: displayKode,
    symbol: sym,
    harga: round(harga, 2),
    previousClose: previousClose ? round(previousClose, 2) : null,
    prevSource,
    perubahan,
    open: bars.length ? bars[bars.length - 1].open : null,
    high: isNum(meta.regularMarketDayHigh) ? round(meta.regularMarketDayHigh, 2) : null,
    low: isNum(meta.regularMarketDayLow) ? round(meta.regularMarketDayLow, 2) : null,
    volume,
    volumeSesi: volume,
    labelData: fresh.dataType,
    dataType: fresh.dataType,
    isStale: fresh.isStale,
    isDelayed: fresh.isDelayed,
    signalBlocked: fresh.signalBlocked,
    blockReason: fresh.blockReason,
    keyakinan: fresh.keyakinan,
    jumlahSumber: 1,
    waktuEpoch: marketTime,
    waktuISO: marketTime ? new Date(marketTime * 1000).toISOString() : null,
    waktuDataWIB: fresh.waktuDataWIB,
    marketDateWIB: fresh.marketDateWIB,
    ageSeconds: fresh.ageSeconds,
    fetchedAt: nowIso,
    provider: 'yahoo',
    sumber: 'Yahoo Finance (chart API, server)',
    keteranganData: fresh.dataType === 'DELAYED'
      ? 'Yahoo Finance (.JK) — data pasar tertunda ±10–15 menit'
      : fresh.dataType === 'EOD'
        ? 'Yahoo Finance (.JK) — penutupan harian (EOD)'
        : (fresh.blockReason || fresh.dataType),
    dariCacheBasi: false
  };
}

async function yahooFetchBars(code, range = '2y') {
  const sym = toYahooSymbol(code);
  if (!sym) throw new Error('Ticker tidak valid');
  const safeRange = ['6mo', '1y', '2y', '5y'].includes(range) ? range : '2y';
  const pathname = `/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=${safeRange}`;
  const data = await fetchYahooJson(pathname, 10000, 2);
  const r = data && data.chart && data.chart.result && data.chart.result[0];
  if (!r) throw new Error('Data OHLCV kosong');
  const { bars, dropped } = validateAndNormalizeBars(r);
  if (!bars.length) throw new Error('Tidak ada bar OHLCV valid');
  return { bars, dropped, meta: r.meta || {} };
}

/* -------------------- Adapter 2: API.co.id (REST /idx/v2) -------------------- */
function getApicoidConfig() {
  const apiKey = String(process.env.APICOID_API_KEY || '').trim();
  const baseUrl = String(process.env.APICOID_BASE_URL || 'https://use.api.co.id').trim().replace(/\/+$/, '');
  const validHost = isAllowedHost(baseUrl, ['api.co.id']);
  return {
    id: 'apicoid',
    configured: Boolean(apiKey && validHost),
    baseUrl: validHost ? baseUrl : 'https://use.api.co.id',
    supportsBrokerSummary: true,
    supportsRealtimeQuote: true,
    supportsStreamingWs: false
  };
}

async function apicoidFetchQuote(code) {
  const cfg = getApicoidConfig();
  if (!cfg.configured) throw new Error('APICOID_API_KEY belum dikonfigurasi di server');
  const clean = sanitizeCode(code);
  if (!clean) throw new Error('Ticker tidak valid');
  const symbol = clean === '^JKSE' ? 'COMPOSITE' : clean;
  const url = `${cfg.baseUrl}/idx/v2/chart/quote/${encodeURIComponent(symbol)}`;
  const resp = await fetch(url, {
    headers: { 'x-api-co-id': process.env.APICOID_API_KEY.trim(), 'Accept': 'application/json' },
    signal: AbortSignal.timeout(8000)
  });
  if (!resp.ok) throw new Error(`API.co.id HTTP ${resp.status}`);
  const json = await resp.json();
  if (!json || json.is_success === false || !json.data) throw new Error('Respons API.co.id tidak valid');
  const d = json.data;
  const harga = Number(d.price ?? d.last ?? d.close);
  if (!Number.isFinite(harga) || harga <= 0) throw new Error('Harga API.co.id tidak valid');
  const prev = Number(d.prev_close ?? d.previous_close ?? d.prevClose);
  const perubahan = Number.isFinite(prev) && prev > 0
    ? round(((harga - prev) / prev) * 100, 2)
    : (Number.isFinite(Number(d.change_pct)) ? round(Number(d.change_pct), 2) : null);
  const ts = d.timestamp ? Math.floor(new Date(d.timestamp).getTime() / 1000) : null;
  const bei = getBeiMarketStatus();
  const isFreshLive = bei.open && ts && (Date.now() - ts * 1000) <= 3 * 60 * 1000;
  const dataType = ts ? (isFreshLive ? 'REAL-TIME' : (bei.open ? 'DELAYED' : 'EOD')) : 'DELAYED';
  return {
    ok: true,
    kode: clean === '^JKSE' ? 'IHSG' : clean,
    symbol: clean,
    harga: round(harga, 2),
    previousClose: Number.isFinite(prev) && prev > 0 ? round(prev, 2) : null,
    prevSource: 'apicoid.prev_close',
    perubahan,
    high: Number.isFinite(Number(d.high)) ? round(Number(d.high), 2) : null,
    low: Number.isFinite(Number(d.low)) ? round(Number(d.low), 2) : null,
    volume: Number.isFinite(Number(d.volume)) ? Math.round(Number(d.volume)) : 0,
    volumeSesi: Number.isFinite(Number(d.volume)) ? Math.round(Number(d.volume)) : 0,
    labelData: dataType,
    dataType,
    isStale: false,
    isDelayed: dataType !== 'REAL-TIME',
    signalBlocked: false,
    blockReason: '',
    keyakinan: dataType === 'REAL-TIME' ? 'tinggi' : 'sedang',
    jumlahSumber: 1,
    waktuEpoch: ts,
    waktuISO: ts ? new Date(ts * 1000).toISOString() : null,
    waktuDataWIB: ts ? toWibDisplay(ts * 1000) : '',
    marketDateWIB: ts ? toWibDateStr(ts * 1000) : bei.dateWIB,
    ageSeconds: ts ? Math.max(0, Math.round((Date.now() - ts * 1000) / 1000)) : null,
    fetchedAt: new Date().toISOString(),
    provider: 'apicoid',
    sumber: 'API.co.id (IDX v2, server)',
    keteranganData: dataType === 'REAL-TIME'
      ? 'Snapshot live API.co.id'
      : 'Data API.co.id (delayed/EOD — bukan real-time streaming)',
    dariCacheBasi: false
  };
}

/* -------------------- Registry & Orchestrator -------------------- */
function getProviderStatus() {
  const requested = String(process.env.MARKET_PROVIDER || 'yahoo').trim().toLowerCase();
  const apicoid = getApicoidConfig();
  let active = 'yahoo';
  let note = 'Yahoo Finance (chart API, diperkeras server-side). Data BEI (.JK) umumnya delayed ±10–15 menit saat jam bursa.';
  if (requested === 'apicoid') {
    if (apicoid.configured) {
      active = 'apicoid';
      note = 'API.co.id IDX v2 aktif via server (REST).';
    } else {
      note = 'MARKET_PROVIDER=apicoid diminta, namun APICOID_API_KEY belum diisi — jatuh kembali ke Yahoo Finance.';
    }
  }
  return {
    requested,
    active,
    note,
    circuitBreakerOpen: isCircuitOpen(),
    beiMarket: getBeiMarketStatus(),
    adapters: {
      yahoo: { id: 'yahoo', configured: true, supportsBrokerSummary: false, supportsRealtimeQuote: false, supportsStreamingWs: false },
      apicoid
    }
  };
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const cur = idx++;
      try {
        results[cur] = await worker(items[cur], cur);
      } catch (err) {
        results[cur] = { __error: err };
      }
    }
  }
  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) runners.push(next());
  await Promise.all(runners);
  return results;
}

async function fetchQuoteWithAdapter(code) {
  const ps = getProviderStatus();
  if (ps.active === 'apicoid') {
    try { return await apicoidFetchQuote(code); }
    catch (err) {
      const fb = await yahooFetchQuote(code);
      fb.fallbackFrom = 'apicoid';
      fb.fallbackReason = err && err.message;
      return fb;
    }
  }
  return yahooFetchQuote(code);
}

/* -------------------- Cache & Rate Limiting -------------------- */
const quoteCache = new Map(); // kode -> { data, fetchedAt }
const QUOTE_FRESH_TTL_MS = 20 * 1000;
const QUOTE_STALE_MAX_MS = 60 * 60 * 1000;
const ipRateBuckets = new Map();

function checkRateLimit(ip, maxPerMin = 30) {
  const key = String(ip || 'unknown');
  const now = Date.now();
  let bucket = ipRateBuckets.get(key);
  if (!bucket || now - bucket.start > 60000) {
    bucket = { start: now, count: 0 };
    ipRateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > maxPerMin) return false;
  return true;
}

async function fetchQuotesBatch(rawCodes, includeIhsg = true, force = false) {
  const seen = new Set();
  const cleanCodes = [];
  for (const r of rawCodes || []) {
    const c = sanitizeCode(r);
    if (!c || c === '^JKSE' || seen.has(c)) continue;
    seen.add(c);
    cleanCodes.push(c);
    if (cleanCodes.length >= 20) break;
  }
  const targets = includeIhsg ? cleanCodes.concat(['^JKSE']) : cleanCodes;
  const now = Date.now();
  const toFetch = [];
  const resolved = new Map();
  let cacheHits = 0;

  for (const c of targets) {
    const cached = quoteCache.get(c);
    if (!force && cached && (now - cached.fetchedAt) < QUOTE_FRESH_TTL_MS) {
      resolved.set(c, { ...cached.data, dariCache: true });
      cacheHits++;
    } else {
      toFetch.push(c);
    }
  }

  const fetched = await runWithConcurrency(toFetch, 4, (c) => fetchQuoteWithAdapter(c));
  const gagal = [];

  for (let i = 0; i < toFetch.length; i++) {
    const c = toFetch[i];
    const r = fetched[i];
    if (r && !r.__error && r.ok) {
      quoteCache.set(c, { data: r, fetchedAt: Date.now() });
      resolved.set(c, r);
    } else {
      const errMsg = (r && r.__error && r.__error.message) || 'Gagal mengambil kutipan';
      gagal.push({ kode: c === '^JKSE' ? 'IHSG' : c, error: errMsg });
      const cached = quoteCache.get(c);
      if (cached && (now - cached.fetchedAt) < QUOTE_STALE_MAX_MS) {
        resolved.set(c, {
          ...cached.data,
          labelData: 'DATA STALE',
          dataType: 'DATA STALE',
          isStale: true,
          signalBlocked: true,
          blockReason: `Upstream gagal (${errMsg}). Menampilkan cache lama — sinyal baru diblokir.`,
          keyakinan: 'rendah',
          dariCacheBasi: true,
          keteranganData: 'Cache lama karena sumber sedang gagal'
        });
      }
    }
  }

  const saham = [];
  let ihsg = null;
  let naik = 0, turun = 0, datar = 0;
  let staleCount = 0;

  for (const c of targets) {
    const q = resolved.get(c);
    if (!q) continue;
    if (q.isStale) staleCount++;
    if (c === '^JKSE') {
      ihsg = q;
    } else {
      saham.push(q);
    }
    if (isNum(q.perubahan)) {
      if (q.perubahan > 0.001) naik++;
      else if (q.perubahan < -0.001) turun++;
      else datar++;
    } else {
      datar++;
    }
  }

  const ps = getProviderStatus();
  const labelIHSG = ihsg ? ihsg.dataType : (saham.length ? (staleCount === saham.length ? 'DATA STALE' : saham[0].dataType) : 'DATA UNAVAILABLE');
  const kondisiIHSG = ihsg && isNum(ihsg.perubahan)
    ? (ihsg.perubahan > 0.3 ? `Bullish (+${ihsg.perubahan.toFixed(2)}%)`
      : ihsg.perubahan < -0.3 ? `Bearish (${ihsg.perubahan.toFixed(2)}%)`
        : `Sideways (${ihsg.perubahan >= 0 ? '+' : ''}${ihsg.perubahan.toFixed(2)}%)`)
    : 'Data tidak tersedia';

  return {
    ok: saham.length > 0 || Boolean(ihsg),
    saham,
    ihsg,
    gagal,
    provider: ps.active,
    providerStatus: ps,
    sumber: ps.active === 'apicoid'
      ? 'API.co.id (IDX v2, server)'
      : 'Yahoo Finance (chart API, server)',
    dariCache: cacheHits > 0 && toFetch.length === 0,
    fetchedAt: new Date().toISOString(),
    ringkasan: {
      labelDataIHSG: labelIHSG,
      keyakinanIHSG: ihsg ? ihsg.keyakinan : 'rendah',
      kondisiIHSG,
      waktuDataIHSG: ihsg ? ihsg.waktuDataWIB : '-',
      statusBursa: ps.beiMarket,
      naik, turun, datar,
      staleCount,
      jumlahBerhasil: saham.length + (ihsg ? 1 : 0),
      jumlahDiminta: targets.length,
      jumlahGagal: gagal.length
    },
    catatan: labelIHSG === 'DELAYED'
      ? 'Data pasar BEI bersifat delayed (±10–15 menit dari Yahoo Finance), bukan real-time streaming.'
      : labelIHSG === 'EOD'
        ? 'Bursa sedang tutup. Harga yang ditampilkan adalah penutupan sesi terakhir (EOD).'
        : labelIHSG === 'DATA STALE'
          ? 'Sebagian atau seluruh data tertinggal/basi. Sinyal aksi baru otomatis diblokir.'
          : ''
  };
}

function createMarketManager(dataDir, publicMarketPath) {
  const cacheFile = path.join(dataDir, 'market-cache.json');
  const TTL_MS = 5 * 60 * 1000;
  let cache = null;
  let cacheAt = 0;
  let lastAttemptAt = 0;
  let inflight = null;

  function loadDiskCache() {
    try {
      if (fs.existsSync(cacheFile)) {
        const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (parsed && Array.isArray(parsed.saham) && parsed.saham.length) {
          cache = parsed;
          const t = parsed.meta && parsed.meta.diambilPada ? Date.parse(parsed.meta.diambilPada) : 0;
          cacheAt = Number.isFinite(t) && t > 0 ? t : 0;
        }
      }
    } catch (_e) {
      // Abaikan cache korup
    }
  }
  loadDiskCache();

  function annotateMarketMeta(snapshot, gagal, isPartialFallback) {
    const bei = getBeiMarketStatus();
    const dates = [];
    const sahamDates = [];

    for (const s of snapshot.saham || []) {
      const lastBar = Array.isArray(s.bar) && s.bar.length ? s.bar[s.bar.length - 1] : null;
      const tgl = lastBar && lastBar.tgl ? lastBar.tgl : null;
      if (tgl) { dates.push(tgl); sahamDates.push({ kode: s.kode, tgl }); }
      s.diperbarui = tgl || null;
      s.sumber = 'yahoo';
    }
    const ihsgLast = snapshot.ihsg && Array.isArray(snapshot.ihsg.bar) && snapshot.ihsg.bar.length
      ? snapshot.ihsg.bar[snapshot.ihsg.bar.length - 1]
      : null;
    if (ihsgLast && ihsgLast.tgl) {
      dates.push(ihsgLast.tgl);
      snapshot.ihsg.diperbarui = ihsgLast.tgl;
      snapshot.ihsg.sumber = 'yahoo';
    }

    dates.sort();
    const newestDate = dates.length ? dates[dates.length - 1] : null;
    const tertinggal = [];
    if (newestDate) {
      for (const sd of sahamDates) {
        if (sd.tgl < newestDate) tertinggal.push({ kode: sd.kode, tanggal: sd.tgl, tertinggalDari: newestDate });
      }
      if (ihsgLast && ihsgLast.tgl && ihsgLast.tgl < newestDate) {
        tertinggal.push({ kode: 'IHSG', tanggal: ihsgLast.tgl, tertinggalDari: newestDate });
      }
    }

    const missed = newestDate ? missedTradingSessions(newestDate) : null;
    const isStale = !newestDate || (missed !== null && missed >= 2) || (bei.open && missed !== null && missed >= 1 && isPartialFallback);
    const dataType = !newestDate ? 'DATA UNAVAILABLE' : isStale ? 'DATA STALE' : (bei.open ? 'DELAYED' : 'EOD');
    const ps = getProviderStatus();

    snapshot.meta = snapshot.meta || {};
    snapshot.meta.diambilPada = new Date().toISOString();
    // Perbaikan bug: gunakan tanggal bar pasar ASLI, bukan tanggal jam server!
    snapshot.meta.terakhirOleh = newestDate;
    snapshot.meta.dataType = dataType;
    snapshot.meta.isStale = isStale;
    snapshot.meta.signalBlocked = isStale;
    snapshot.meta.sesiTerlewat = missed;
    snapshot.meta.tertinggal = tertinggal;
    snapshot.meta.gagal = gagal;
    snapshot.meta.statusBursa = bei;
    snapshot.meta.provider = ps.active;
    snapshot.meta.jumlahSaham = (snapshot.saham || []).length;
    snapshot.meta.sumber = {
      nama: 'Yahoo Finance (chart API, server)',
      url: 'https://finance.yahoo.com',
      jenis: dataType,
      catatan: dataType === 'EOD'
        ? 'Bar harian OHLCV tervalidasi (penutupan bursa BEI / WIB).'
        : dataType === 'DELAYED'
          ? 'Bar harian diperbarui dari Yahoo Finance (bukan real-time tick).'
          : 'Data historis tertinggal atau gagal diperbarui — sinyal baru diblokir.'
    };
    return snapshot;
  }

  async function refresh() {
    if (inflight) return inflight;
    lastAttemptAt = Date.now();
    inflight = (async () => {
      const base = JSON.parse(fs.readFileSync(publicMarketPath, 'utf8'));
      const stocks = Array.isArray(base.saham) ? base.saham : [];
      const gagal = [];
      let succeeded = 0;

      const results = await runWithConcurrency(stocks, 4, (s) =>
        yahooFetchBars(s.simbolYahoo || (s.kode + '.JK'), '2y')
      );
      for (let i = 0; i < stocks.length; i++) {
        const res = results[i];
        if (res && !res.__error && Array.isArray(res.bars) && res.bars.length) {
          stocks[i].bar = res.bars;
          stocks[i].barDropped = res.dropped || 0;
          succeeded++;
        } else {
          gagal.push(stocks[i].kode);
          // Pertahankan bar lama dari cache memori bila lebih baru dari file statis
          const prevStock = cache && Array.isArray(cache.saham)
            ? cache.saham.find((x) => x.kode === stocks[i].kode)
            : null;
          if (prevStock && Array.isArray(prevStock.bar) && prevStock.bar.length) {
            stocks[i].bar = prevStock.bar;
          }
          stocks[i].fetchFailed = true;
        }
      }

      try {
        const ihRes = await yahooFetchBars('^JKSE', '2y');
        base.ihsg.bar = ihRes.bars;
        base.ihsg.barDropped = ihRes.dropped || 0;
        base.ihsg.fetchFailed = false;
        succeeded++;
      } catch (_err) {
        gagal.push('IHSG');
        if (cache && cache.ihsg && Array.isArray(cache.ihsg.bar) && cache.ihsg.bar.length) {
          base.ihsg.bar = cache.ihsg.bar;
        }
        base.ihsg.fetchFailed = true;
      }

      const isPartialFallback = succeeded === 0 || gagal.length > Math.floor((stocks.length + 1) / 2);
      annotateMarketMeta(base, gagal, isPartialFallback);

      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify(base), { mode: 0o600 });
      } catch (_e) { /* noop */ }

      cache = base;
      cacheAt = Date.now();
      return base;
    })().finally(() => { inflight = null; });

    return inflight;
  }

  async function getMarket(force = false) {
    const now = Date.now();
    if (cache && !force && (now - cacheAt) < TTL_MS) {
      return { ...cache, _cached: true };
    }
    if (cache && force && (now - lastAttemptAt) < 15000) {
      return { ...cache, _cached: true, _cooldown: true };
    }
    try {
      return await refresh();
    } catch (err) {
      if (cache) {
        const copy = JSON.parse(JSON.stringify(cache));
        copy.meta = copy.meta || {};
        copy.meta.isStale = true;
        copy.meta.signalBlocked = true;
        copy.meta.dataType = 'DATA STALE';
        copy.meta.lastError = err && err.message;
        return copy;
      }
      throw err;
    }
  }

  return { getMarket, refresh, getCache: () => cache };
}

module.exports = {
  sanitizeCode,
  toYahooSymbol,
  getBeiMarketStatus,
  missedTradingSessions,
  validateAndNormalizeBars,
  classifyYahooQuoteFreshness,
  getProviderStatus,
  fetchQuoteWithAdapter,
  fetchQuotesBatch,
  checkRateLimit,
  createMarketManager,
  round,
  toWibDateStr,
  toWibDisplay
};
