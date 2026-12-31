// wifi-checkin — Edge Function Supabase untuk Auto-Absen Wi-Fi Kantor.
//
// Endpoint permanen HTTPS yang selalu aktif (tidak bergantung pada container
// dev atau hosting statis Telegram Cloud). Dipanggil oleh MacroDroid, Tasker,
// atau iOS Shortcuts saat HP tersambung ke INTIKA PHONEPART atau INTIKA PHONEPART_5G.
//
// Env function (Supabase Secrets, BUKAN di repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (otomatis dari platform)
//   TELEGRAM_BOT_TOKEN (opsional, untuk notif konfirmasi ke bot Telegram)
//   TELEGRAM_CHAT_ID   (opsional, chat ID pemilik penerima konfirmasi)
//
// Deploy dengan verify_jwt=false (keamanan dijaga oleh token acak di baris vault terpisah
// wifi_checkin_token (fallback wifiAuto.token lama) + allowlist SSID kantor).
// Kata sandi Wi-Fi tidak pernah disimpan atau diperiksa di sini.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const TG_BOT_TOKEN = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
const TG_CHAT_ID = (Deno.env.get('TELEGRAM_CHAT_ID') || '').trim();

const WORKFLOW_VAULT_KEY = 'workflow_data';
const TOKEN_VAULT_KEY = 'wifi_checkin_token'; // baris terpisah, tidak tertimpa sinkron workflow
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const WORK_START_MINUTES = 9 * 60; // 09:00 WIB

const ALLOWED_SSIDS = ['INTIKA PHONEPART', 'INTIKA PHONEPART_5G'] as const;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-wifi-token, x-wifi-ssid',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function matchOfficeSsid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\u0000/g, '').trim().replace(/^["']|["']$/g, '').trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  for (const allowed of ALLOWED_SSIDS) {
    if (allowed.toLowerCase() === lower) return allowed;
  }
  return null;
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

function evaluateWibCheckin(nowMs = Date.now()) {
  const shifted = new Date(nowMs + WIB_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hours = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const totalMinutes = hours * 60 + minutes;
  const date = `${y}-${m}-${d}`;
  const month = `${y}-${m}`;

  if (totalMinutes <= WORK_START_MINUTES) {
    return { date, month, status: 'masuk' as const, time: '09:00', lateMin: 0 };
  }
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return {
    date,
    month,
    status: 'terlambat' as const,
    time: `${hh}:${mm}`,
    lateMin: Math.max(1, totalMinutes - WORK_START_MINUTES),
  };
}

function formatLateDuration(mins: number): string {
  const n = Math.max(0, Math.round(mins || 0));
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (h > 0 && m > 0) return `${h}j ${m}m`;
  if (h > 0) return `${h}j`;
  return `${m}m`;
}

async function vaultRest(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

async function sendTelegramConfirm(record: {
  date: string;
  status: 'masuk' | 'terlambat';
  time: string;
  lateMin: number;
  ssid: string;
}): Promise<boolean> {
  if (!TG_BOT_TOKEN || !/^-?\d{5,20}$/.test(TG_CHAT_ID)) return false;
  const text = record.status === 'terlambat'
    ? `⏱ Absen Otomatis Wi-Fi: Telat\n\nTercatat pukul ${record.time} WIB (+${formatLateDuration(record.lateMin)}) pada ${record.date} via ${record.ssid}. Alarm hari ini dihentikan.`
    : `✓ Absen Otomatis Wi-Fi: Masuk\n\nTercatat tepat waktu (${record.time} WIB) pada ${record.date} via ${record.ssid}. Alarm hari ini dihentikan.`;
  try {
    const resp = await fetch(`https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TG_CHAT_ID, text, disable_notification: false }),
      signal: AbortSignal.timeout(7000),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json({ ok: false, error: 'Metode tidak didukung.' }, 405);
  }

  const url = new URL(req.url);
  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch {
      body = {};
    }
  }

  // Ping untuk tombol "Cek Koneksi Webhook" di panel Wi-Fi Kantor
  if (url.searchParams.get('ping') === '1' || body.action === 'ping') {
    return json({
      ok: true,
      service: 'wifi-checkin',
      allowedSsids: ALLOWED_SSIDS,
      telegramEnabled: Boolean(TG_BOT_TOKEN && TG_CHAT_ID),
      nowWib: evaluateWibCheckin(Date.now()),
    });
  }

  const authHeader = req.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = String(
    url.searchParams.get('token') || body.token || req.headers.get('x-wifi-token') || bearer || ''
  ).trim();
  const rawSsid = String(
    url.searchParams.get('ssid') || body.ssid || req.headers.get('x-wifi-ssid') || ''
  ).trim();

  if (!rawToken || rawToken.length < 16 || rawToken.length > 128) {
    return json({ ok: false, error: 'Token webhook Wi-Fi tidak valid.' }, 403);
  }

  const ssid = matchOfficeSsid(rawSsid);
  if (!ssid) {
    return json(
      { ok: false, error: 'SSID bukan Wi-Fi kantor yang diizinkan.', allowedSsids: ALLOWED_SSIDS },
      400
    );
  }

  // Ambil workflow_data dari Supabase vault
  const getRes = await vaultRest(
    `/rest/v1/vault?kunci=eq.${encodeURIComponent(WORKFLOW_VAULT_KEY)}&select=isi&limit=1`
  );
  if (!getRes.ok || !Array.isArray(getRes.data) || !getRes.data[0]?.isi) {
    return json({ ok: false, error: 'Data workflow belum tersedia di vault Supabase.' }, 404);
  }

  const wf = (getRes.data[0] as { isi: Record<string, any> }).isi;
  // Token utama dari baris vault terpisah wifi_checkin_token agar tidak
  // tertimpa sinkronisasi workflow_data klien lama. Fallback token lama
  // di workflow_data.wifiAuto hanya bila baris terpisah belum ada.
  let savedToken = '';
  const tokenRes = await vaultRest(
    `/rest/v1/vault?kunci=eq.${encodeURIComponent(TOKEN_VAULT_KEY)}&select=isi&limit=1`
  );
  if (tokenRes.ok && Array.isArray(tokenRes.data) && tokenRes.data[0]?.isi) {
    const isiToken = (tokenRes.data[0] as { isi: Record<string, any> }).isi;
    if (typeof isiToken?.token === 'string') savedToken = isiToken.token.trim();
  }
  if (!savedToken && typeof wf?.wifiAuto?.token === 'string') {
    savedToken = wf.wifiAuto.token.trim();
  }
  if (!savedToken || !timingSafeEqualStr(savedToken, rawToken)) {
    return json({ ok: false, error: 'Token webhook Wi-Fi tidak cocok.' }, 403);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const check = evaluateWibCheckin(nowMs);

  const months = (wf.months && typeof wf.months === 'object') ? { ...wf.months } : {};
  const monthObj = (months[check.month] && typeof months[check.month] === 'object')
    ? { ...months[check.month] }
    : { days: {} };
  const days = (monthObj.days && typeof monthObj.days === 'object') ? { ...monthObj.days } : {};
  const existing = days[check.date];

  // Idempotensi: abaikan jika hari ini sudah ada absen/libur
  if (existing && typeof existing.status === 'string' && existing.status !== 'none') {
    return json({
      ok: true,
      skipped: true,
      reason: 'already_attended',
      date: check.date,
      ssid,
      existing,
    });
  }

  const record = {
    date: check.date,
    status: check.status,
    time: check.time,
    lateMin: check.lateMin,
    ssid,
    source: 'wifi',
    at: nowMs,
  };

  days[check.date] = {
    status: check.status,
    time: check.time,
    lateMin: check.lateMin,
    source: 'wifi',
    ssid,
    updatedAt: nowIso,
  };
  monthObj.days = days;
  monthObj.updatedAt = nowIso;
  months[check.month] = monthObj;

  const updatedWf = {
    ...wf,
    months,
    wifiAuto: {
      ...(wf.wifiAuto && typeof wf.wifiAuto === 'object' ? wf.wifiAuto : {}),
      token: savedToken,
      lastCheckin: record,
      updatedAt: nowIso,
    },
  };

  const patchRes = await vaultRest(
    `/rest/v1/vault?kunci=eq.${encodeURIComponent(WORKFLOW_VAULT_KEY)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ isi: updatedWf }),
    }
  );
  if (!patchRes.ok) {
    return json({ ok: false, error: 'Gagal menyimpan absensi ke vault Supabase.' }, 502);
  }

  const telegramSent = await sendTelegramConfirm(record);
  return json({
    ok: true,
    skipped: false,
    recorded: record,
    telegramSent,
  });
});
