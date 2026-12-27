// pin-unlock — Edge Function Supabase (deploy di KEDUA proyek:
// prototipe Cashflow Alima & produk aplikasi pusat).
//
// Pemilik tidak pernah mengetik email/password. PIN AppLock yang
// dimasukkan pemilik diteruskan dari memori aplikasi ke sini,
// diverifikasi terhadap hash bcrypt di tabel privat alima_pin
// (rate limit + lockout), lalu server menerbitkan sesi akun pemilik
// lewat Auth Admin API. Password akun pemilik acak, dikelola Nava
// server-side, tidak diketahui pemilik dan tidak ada di repo/log.
//
// Env function (Supabase secrets, BUKAN di repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (bawaan platform),
//   ALIMA_OWNER_EMAIL, ALIMA_OWNER_USER_ID
// Deploy dengan verify_jwt=false (status/unlock dipanggil sebelum
// ada sesi; keamanan dijaga PIN + rate limit di bawah).
//
// Action:
//   {action:'status'}                 -> {enabled, pinLength}
//   {action:'unlock', pin}            -> {session} | 401/409/429
//   {action:'ganti-pin', pinBaru}     -> Bearer sesi pemilik wajib
//   {action:'cabut'}                  -> Bearer sesi pemilik wajib,
//                                        signOut global akun pemilik

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OWNER_EMAIL = Deno.env.get('ALIMA_OWNER_EMAIL')!;
const OWNER_ID = Deno.env.get('ALIMA_OWNER_USER_ID')!;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...cors, 'Content-Type': 'application/json' },
  });
}
async function rest(path: string, init: RequestInit = {}) {
  const res = await fetch(URL_ + path, {
    ...init,
    headers: {
      apikey: SERVICE,
      Authorization: `Bearer ${SERVICE}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}
async function pinRow() {
  const r = await rest('/rest/v1/alima_pin?id=eq.1&select=*&limit=1');
  return r.ok && Array.isArray(r.data) ? r.data[0] : null;
}
async function patchPin(fields: Record<string, unknown>) {
  await rest('/rest/v1/alima_pin?id=eq.1', {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...fields, updated_at: new Date().toISOString() }),
  });
}
// bcrypt verify/hash lewat pgcrypto via RPC SQL tidak tersedia dari
// PostgREST; pakai endpoint SQL internal? Tidak: hash dihitung di
// function dengan bcryptjs-compatible? Agar tetap sederhana dan
// auditable, verifikasi memakai fungsi SQL security definer
// alima_pin_verify(pin) & alima_pin_set(pin) dari schema-rpc.sql.
async function rpc(name: string, body: Record<string, unknown>) {
  return rest(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(body) });
}
async function issueSession() {
  // Magic link admin -> tukar token_hash menjadi sesi. Pemilik tidak
  // melihat email/password apa pun; sesi langsung kembali ke aplikasi.
  const link = await rest('/auth/v1/admin/generate_link', {
    method: 'POST',
    body: JSON.stringify({ type: 'magiclink', email: OWNER_EMAIL }),
  });
  const hashed = link.data?.hashed_token || link.data?.properties?.hashed_token;
  if (!link.ok || !hashed) return null;
  const verify = await fetch(URL_ + '/auth/v1/verify', {
    method: 'POST',
    headers: { apikey: SERVICE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', token_hash: hashed }),
  });
  const data = await verify.json().catch(() => null);
  if (!verify.ok || !data?.access_token) return null;
  if (data.user?.id && data.user.id !== OWNER_ID) return null;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at,
    expires_in: data.expires_in,
    user: data.user ? { id: data.user.id, email: data.user.email } : null,
  };
}
async function bearerUser(req: Request) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const r = await fetch(URL_ + '/auth/v1/user', {
    headers: { apikey: SERVICE, Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const user = await r.json().catch(() => null);
  return user && user.id === OWNER_ID ? user : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { /* kosong */ }
  const action = String(body.action || '');

  if (action === 'status') {
    // Hanya enabled/pinLength dari app_lock_config (prototipe);
    // di produk vault tidak ada -> enabled mengikuti enrollment PIN.
    const row = await pinRow();
    const vault = await rest(
      '/rest/v1/vault?kunci=eq.app_lock_config&select=isi&limit=1');
    const cfg = vault.ok && Array.isArray(vault.data) && vault.data[0]
      ? vault.data[0].isi : null;
    if (cfg && typeof cfg === 'object') {
      return json({
        enabled: !!cfg.enabled && !!cfg.pinHash,
        pinLength: Number(cfg.pinLength) === 6 ? 6 : 4,
      });
    }
    return json({ enabled: !!(row && row.pin_hash), pinLength: 4 });
  }

  if (action === 'unlock') {
    const pin = String(body.pin || '');
    if (!/^\d{4,6}$/.test(pin)) return json({ error: 'PIN tidak valid' }, 401);
    const row = await pinRow();
    if (!row) return json({ error: 'pin-unlock belum diaktifkan' }, 409);
    const now = Date.now();
    if (row.locked_until && new Date(row.locked_until).getTime() > now) {
      return json({ error: 'Terlalu banyak percobaan PIN. Tunggu sebentar.' }, 429);
    }
    if (!row.pin_hash) {
      const until = row.enrollment_until
        ? new Date(row.enrollment_until).getTime() : 0;
      if (!until || until < now) {
        return json({ error: 'pin-unlock belum diaktifkan' }, 409);
      }
      // Enrollment sekali: PIN AppLock pemilik menjadi hash server.
      const set = await rpc('alima_pin_set', { p_pin: pin });
      if (!set.ok) return json({ error: 'enrollment gagal' }, 500);
      await patchPin({ enrollment_until: null, failed_count: 0, locked_until: null });
    } else {
      const verify = await rpc('alima_pin_verify', { p_pin: pin });
      const cocok = verify.ok && verify.data === true;
      if (!cocok) {
        const gagal = Number(row.failed_count || 0) + 1;
        const kunciMenit = gagal >= 10 ? 30 : gagal >= 5 ? 5 : 0;
        await patchPin({
          failed_count: gagal,
          locked_until: kunciMenit
            ? new Date(now + kunciMenit * 60000).toISOString() : null,
        });
        return json({ error: 'PIN server tidak cocok' }, kunciMenit ? 429 : 401);
      }
      if (row.failed_count) await patchPin({ failed_count: 0, locked_until: null });
    }
    const session = await issueSession();
    if (!session) return json({ error: 'sesi server gagal diterbitkan' }, 500);
    return json({ session });
  }

  if (action === 'ganti-pin') {
    // Bukti: sesi pemilik ATAU PIN lama yang cocok (rate limit sama
    // seperti unlock), supaya ganti PIN menyamakan hash di proyek
    // yang sesinya belum termuat di perangkat.
    const user = await bearerUser(req);
    if (!user) {
      const row = await pinRow();
      const now = Date.now();
      if (!row?.pin_hash) return json({ error: 'pin-unlock belum diaktifkan' }, 409);
      if (row.locked_until && new Date(row.locked_until).getTime() > now) {
        return json({ error: 'Terlalu banyak percobaan PIN. Tunggu sebentar.' }, 429);
      }
      const verify = await rpc('alima_pin_verify', { p_pin: String(body.pin || '') });
      if (!(verify.ok && verify.data === true)) {
        const gagal = Number(row.failed_count || 0) + 1;
        const kunciMenit = gagal >= 10 ? 30 : gagal >= 5 ? 5 : 0;
        await patchPin({
          failed_count: gagal,
          locked_until: kunciMenit
            ? new Date(now + kunciMenit * 60000).toISOString() : null,
        });
        return json({ error: 'PIN lama tidak cocok' }, kunciMenit ? 429 : 401);
      }
    }
    const pinBaru = String(body.pinBaru || '');
    if (!/^\d{4,6}$/.test(pinBaru)) return json({ error: 'PIN tidak valid' }, 400);
    const set = await rpc('alima_pin_set', { p_pin: pinBaru });
    if (!set.ok) return json({ error: 'ganti PIN gagal' }, 500);
    await patchPin({ failed_count: 0, locked_until: null, enrollment_until: null });
    return json({ ok: true });
  }

  if (action === 'cabut') {
    const user = await bearerUser(req);
    if (!user) return json({ error: 'sesi pemilik wajib' }, 401);
    await rest(`/auth/v1/admin/users/${OWNER_ID}/logout`, {
      method: 'POST', body: JSON.stringify({ scope: 'global' }),
    });
    return json({ ok: true });
  }

  return json({ error: 'action tidak dikenal' }, 400);
});
