// presence-checkin — Edge Function Supabase untuk Jarvis Rumah (deteksi pulang).
//
// Dipanggil MacroDroid saat HP tersambung ke Wi-Fi rumah. Fungsi ini hanya
// mencatat "pemilik tiba di rumah" ke vault; sambutan WhatsApp dikirim oleh
// cron/hook Nava yang mengecek status pendingGreeting (fungsi ini tidak
// mengirim pesan apa pun).
//
// Privasi: hanya nama SSID rumah yang dicocokkan, tanpa GPS, tanpa kata sandi
// Wi-Fi, tanpa riwayat lokasi lain. Opt-in: config.enabled harus true dan
// SSID rumah harus diisi pemilik sebelum fungsi mencatat apa pun.
//
// Baris vault (prototipe pribadi saja):
//   presence_home_token  { token }                 — token terpisah, tidak tertimpa sinkron
//   presence_home_config { enabled, ssids[], cooldownMinutes, quietStart, quietEnd }
//   presence_home_state  { lastArrivedAt, lastLeftAt, pendingGreeting, greetedAt, history[] }
//
// Deploy verify_jwt=false; keamanan = token acak + allowlist SSID rumah.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const TOKEN_KEY = 'presence_home_token';
const CONFIG_KEY = 'presence_home_config';
const STATE_KEY = 'presence_home_state';
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_COOLDOWN_MIN = 240; // 4 jam: pulang-pergi singkat tidak menyapa berulang
const DEFAULT_QUIET_START = '22:00';
const DEFAULT_QUIET_END = '05:00';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-presence-token, x-presence-ssid',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function cleanSsid(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u0000/g, '').trim().replace(/^["']|["']$/g, '').trim();
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

function wibParts(nowMs: number) {
  const shifted = new Date(nowMs + WIB_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = shifted.getUTCHours();
  const mm = shifted.getUTCMinutes();
  return {
    date: `${y}-${m}-${d}`,
    time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    minutes: hh * 60 + mm,
    hour: hh,
  };
}

function parseHm(raw: unknown, fallback: string): number {
  const s = typeof raw === 'string' && /^\d{1,2}:\d{2}$/.test(raw.trim()) ? raw.trim() : fallback;
  const [h, m] = s.split(':').map(Number);
  return (h % 24) * 60 + (m % 60);
}

function inQuietHours(minutes: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false;
  if (startMin < endMin) return minutes >= startMin && minutes < endMin;
  return minutes >= startMin || minutes < endMin; // melewati tengah malam
}

function sapaanWaktu(hour: number): string {
  if (hour >= 4 && hour < 11) return 'pagi';
  if (hour >= 11 && hour < 15) return 'siang';
  if (hour >= 15 && hour < 19) return 'sore';
  return 'malam';
}

async function vaultGet(key: string): Promise<Record<string, any> | null> {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/vault?kunci=eq.${encodeURIComponent(key)}&select=isi&limit=1`,
    { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
  );
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const isi = Array.isArray(data) ? data[0]?.isi : null;
  return isi && typeof isi === 'object' ? isi : null;
}

async function vaultUpsert(key: string, isi: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/vault`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ kunci: key, isi }),
  });
  return res.ok;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json({ ok: false, error: 'Metode tidak didukung.' }, 405);
  }

  const url = new URL(req.url);
  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch { body = {}; }
  }
  const param = (name: string) =>
    String(url.searchParams.get(name) || body[name] || '').trim();
  const action = param('action') || (url.searchParams.get('ping') === '1' ? 'ping' : 'connected');

  const config = (await vaultGet(CONFIG_KEY)) || {};
  const ssids: string[] = Array.isArray(config.ssids)
    ? config.ssids.map(cleanSsid).filter(Boolean)
    : [];
  const configured = config.enabled === true && ssids.length > 0;
  const nowMs = Date.now();
  const wib = wibParts(nowMs);

  if (action === 'ping') {
    // Tanpa token: hanya status hidup + sudah dikonfigurasi atau belum.
    // Nama SSID rumah tidak pernah dibocorkan di ping.
    return json({ ok: true, service: 'presence-checkin', configured, nowWib: wib });
  }

  const rawToken = param('token') || String(req.headers.get('x-presence-token') || '').trim();
  if (!rawToken || rawToken.length < 16 || rawToken.length > 128) {
    return json({ ok: false, error: 'Token presence tidak valid.' }, 403);
  }
  const tokenRow = await vaultGet(TOKEN_KEY);
  const savedToken = typeof tokenRow?.token === 'string' ? tokenRow.token.trim() : '';
  if (!savedToken || !timingSafeEqualStr(savedToken, rawToken)) {
    return json({ ok: false, error: 'Token presence tidak cocok.' }, 403);
  }

  const state = (await vaultGet(STATE_KEY)) || {};

  if (action === 'status') {
    return json({
      ok: true,
      configured,
      pendingGreeting: state.pendingGreeting === true,
      lastArrivedAt: state.lastArrivedAt || null,
      lastLeftAt: state.lastLeftAt || null,
      greetedAt: state.greetedAt || null,
      nowWib: wib,
    });
  }

  if (action === 'greeted') {
    // Dipanggil cron/hook Nava sesudah sambutan WhatsApp terkirim.
    const next = { ...state, pendingGreeting: false, greetedAt: new Date(nowMs).toISOString() };
    if (!(await vaultUpsert(STATE_KEY, next))) {
      return json({ ok: false, error: 'Gagal menyimpan status sambutan.' }, 502);
    }
    return json({ ok: true, greeted: true });
  }

  if (!configured) {
    return json({
      ok: false,
      error: 'Jarvis rumah belum dikonfigurasi: isi SSID rumah dan aktifkan dulu.',
      reason: 'not_configured',
    }, 409);
  }

  const rawSsid = cleanSsid(param('ssid') || req.headers.get('x-presence-ssid'));
  const matched = ssids.find((s) => s.toLowerCase() === rawSsid.toLowerCase()) || null;
  if (!matched) {
    return json({ ok: false, error: 'SSID bukan Wi-Fi rumah yang diizinkan.' }, 400);
  }

  const nowIso = new Date(nowMs).toISOString();

  if (action === 'disconnected') {
    // Putus Wi-Fi rumah: catat pergi. Bila sambutan belum terkirim dan baru
    // tiba <5 menit (sekadar lewat), batalkan sambutan.
    const arrivedMs = state.lastArrivedAt ? Date.parse(state.lastArrivedAt) : 0;
    const cancelPending = state.pendingGreeting === true && arrivedMs > 0 && nowMs - arrivedMs < 5 * 60 * 1000;
    const next = {
      ...state,
      lastLeftAt: nowIso,
      pendingGreeting: cancelPending ? false : state.pendingGreeting === true,
    };
    if (!(await vaultUpsert(STATE_KEY, next))) {
      return json({ ok: false, error: 'Gagal menyimpan status pergi.' }, 502);
    }
    return json({ ok: true, recorded: 'left', cancelledPendingGreeting: cancelPending, at: nowIso });
  }

  // action === 'connected' — tiba di rumah
  const cooldownMin = Number.isFinite(Number(config.cooldownMinutes))
    ? Math.min(24 * 60, Math.max(15, Number(config.cooldownMinutes)))
    : DEFAULT_COOLDOWN_MIN;
  const lastArrivedMs = state.lastArrivedAt ? Date.parse(state.lastArrivedAt) : 0;

  if (state.pendingGreeting === true) {
    return json({ ok: true, skipped: true, reason: 'greeting_pending', lastArrivedAt: state.lastArrivedAt });
  }
  if (lastArrivedMs > 0 && nowMs - lastArrivedMs < cooldownMin * 60 * 1000) {
    return json({
      ok: true,
      skipped: true,
      reason: 'cooldown',
      cooldownMinutes: cooldownMin,
      lastArrivedAt: state.lastArrivedAt,
    });
  }

  const quiet = inQuietHours(
    wib.minutes,
    parseHm(config.quietStart, DEFAULT_QUIET_START),
    parseHm(config.quietEnd, DEFAULT_QUIET_END),
  );

  const history = Array.isArray(state.history) ? state.history.slice(-29) : [];
  history.push({ at: nowIso, date: wib.date, time: wib.time, ssid: matched, quiet });

  const next = {
    ...state,
    lastArrivedAt: nowIso,
    lastSsid: matched,
    // Jam tenang: kedatangan tetap tercatat, tapi tidak menyapa.
    pendingGreeting: !quiet,
    greetedAt: quiet ? state.greetedAt || null : state.greetedAt || null,
    history,
  };
  if (!(await vaultUpsert(STATE_KEY, next))) {
    return json({ ok: false, error: 'Gagal menyimpan kedatangan.' }, 502);
  }

  return json({
    ok: true,
    skipped: false,
    recorded: 'arrived_home',
    at: nowIso,
    wib,
    sapaan: sapaanWaktu(wib.hour),
    quietHours: quiet,
    pendingGreeting: !quiet,
  });
});
