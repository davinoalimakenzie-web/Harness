/* Uji mock ambilNota -> RPC ambil_nota (RLS ketat tahap 1/2).
   Jalankan: node tests/ambil-nota-rpc.test.cjs
   Memuat supabase.js (+ ruang-proxy.js untuk skenario proxy) di vm
   dengan fetch/localStorage/document palsu; tidak menyentuh
   jaringan/DB. Token uji fiktif, bukan token nota sungguhan. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const bacaJs = (n) => fs.readFileSync(path.join(ROOT, 'public/assets/js', n), 'utf8');
const TOKEN = '11111111-2222-4333-8444-555555555555';

let lulus = 0;
function cek(nama, fn) {
  return Promise.resolve().then(fn).then(() => {
    lulus++; console.log('  ok -', nama);
  });
}

function notaContoh(extra) {
  return Object.assign({
    no_nota: 7, token: TOKEN, customer_name: 'Pelanggan Uji',
    whatsapp: '081200000000', device: 'HP Uji', complaint: 'Mati total',
    intake_condition: 'Lengkap', handling: 'Ganti IC power',
    total_cost: 250000, payment_method: 'Tunai',
    paid_at: '2026-12-27T03:00:00.000Z', service_status: 'Selesai',
    warranty: '30 Hari', warranty_days: 30,
    warranty_until: '2027-01-26T03:00:00.000Z',
    expires_at: '2027-01-26T03:00:00.000Z',
    received_at: '2026-12-26T03:00:00.000Z',
    taken_at: '2026-12-27T03:00:00.000Z', dicabut: false
  }, extra || {});
}
function jsonRes(data, status) {
  return new Response(data === undefined ? null : JSON.stringify(data),
    { status: status || 200, headers: { 'Content-Type': 'application/json' } });
}

/* Lingkungan palsu. tangani(url, opsiFetch, panggilanKe) mengembalikan
   Response atau melempar (error jaringan). opsi.proxy: fungsi
   __ALIMA_PROXY__ ruang; fetch asli lalu tidak boleh terpanggil. */
function buatLingkungan(opsi) {
  opsi = opsi || {};
  const panggilan = [];
  const store = new Map();
  const localStorage = {
    get length() { return store.size; },
    key: (i) => [...store.keys()][i] || null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(k)
  };
  const document = {
    readyState: 'loading', body: null,
    getElementById: () => null,
    createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {} }),
    addEventListener() {}
  };
  async function fetchPalsu(url, o) {
    o = o || {};
    panggilan.push({
      url: String(url), method: (o.method || 'GET').toUpperCase(),
      body: o.body || null, headers: o.headers || {}
    });
    if (opsi.proxy) throw new Error('fetch langsung tidak boleh terpanggil di ruang');
    return opsi.tangani(String(url), o, panggilan.length);
  }
  const w = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Response, Headers, localStorage, document, fetch: fetchPalsu,
    location: { href: 'https://ruang.contoh/nota.html', origin: 'https://ruang.contoh', search: '' },
    addEventListener() {}
  };
  w.window = w;
  w.self = w;
  if (opsi.proxy) w.__ALIMA_PROXY__ = opsi.proxy;
  vm.createContext(w);
  if (opsi.proxy) vm.runInContext(bacaJs('ruang-proxy.js'), w);
  vm.runInContext(bacaJs('supabase.js'), w);
  if (opsi.sesiPemilik) {
    w.Supa.sesiPin._simpanSesi({
      access_token: 'token-sesi-pemilik-uji', refresh_token: 'refresh-uji',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'u1', email: 'davinoalimakenzie@gmail.com' }
    });
  }
  return { w, panggilan };
}

async function harusMenolak(promise, pola) {
  try {
    await promise;
  } catch (e) {
    assert.ok(pola.test(e && e.message || ''),
      'pesan "' + (e && e.message) + '" tidak cocok ' + pola);
    return e;
  }
  assert.fail('seharusnya menolak ' + pola);
}

(async () => {
  console.log('ambil-nota-rpc.test.cjs');

  await cek('RPC objek: POST rpc/ambil_nota {p_token}, anon walau sesi pemilik ada, kolom putih saja', async () => {
    const env = buatLingkungan({
      sesiPemilik: true,
      tangani(url) {
        assert.ok(url.endsWith('/rest/v1/rpc/ambil_nota'), url);
        // Kolom ekstra server tidak boleh diteruskan ke nota.html.
        return jsonRes(notaContoh({
          id: 99, local_id: 'lokal-99', dibuat: '2026-12-26T03:00:00.000Z',
          modal_sparepart: 12345
        }));
      }
    });
    const nota = await env.w.Supa.ambilNota(TOKEN);
    assert.strictEqual(env.panggilan.length, 1, 'tanpa fallback GET');
    const p = env.panggilan[0];
    assert.strictEqual(p.method, 'POST');
    assert.deepStrictEqual(JSON.parse(p.body), { p_token: TOKEN });
    assert.ok(p.headers.apikey, 'apikey terkirim');
    assert.notStrictEqual(p.headers.Authorization, 'Bearer token-sesi-pemilik-uji',
      'nota publik selalu anon, bukan sesi pemilik');
    assert.strictEqual(nota.no_nota, 7);
    assert.strictEqual(nota.customer_name, 'Pelanggan Uji');
    assert.strictEqual(nota.id, undefined);
    assert.strictEqual(nota.local_id, undefined);
    assert.strictEqual(nota.dibuat, undefined);
    assert.strictEqual(nota.modal_sparepart, undefined);
    assert.strictEqual(
      env.w.Supa._test.klasifikasi('POST', '/rest/v1/rpc/ambil_nota', { p_token: TOKEN }),
      'anon');
  });

  await cek('RPC null: nota tidak ditemukan, tanpa fallback', async () => {
    const env = buatLingkungan({ tangani: () => jsonRes(null) });
    await harusMenolak(env.w.Supa.ambilNota(TOKEN), /nota tidak ditemukan/);
    assert.strictEqual(env.panggilan.length, 1);
  });

  await cek('RPC penanda dicabut/kedaluwarsa: ditolak tanpa isi, tanpa fallback', async () => {
    for (const [data, pola] of [
      [{ dicabut: true }, /nota dicabut/],
      [{ kedaluwarsa: true }, /nota kedaluwarsa/],
      [notaContoh({ dicabut: true }), /nota dicabut/],
      [notaContoh({ expires_at: '2020-01-01T00:00:00.000Z' }), /nota kedaluwarsa/]
    ]) {
      const env = buatLingkungan({ tangani: () => jsonRes(data) });
      await harusMenolak(env.w.Supa.ambilNota(TOKEN), pola);
      assert.strictEqual(env.panggilan.length, 1, JSON.stringify(data));
    }
  });

  await cek('RPC 404 (tahap 1 belum diterapkan): fallback GET lama sekali', async () => {
    const env = buatLingkungan({
      tangani(url, o, ke) {
        if (ke === 1) {
          assert.ok(url.endsWith('/rest/v1/rpc/ambil_nota'), url);
          return jsonRes({ code: 'PGRST202', message: 'function not found' }, 404);
        }
        const u = new URL(url);
        assert.strictEqual(u.pathname, '/rest/v1/notas');
        assert.strictEqual((o.method || 'GET').toUpperCase(), 'GET');
        assert.ok(u.search.includes('token=eq.' + TOKEN), u.search);
        assert.ok(u.search.includes('select=no_nota,token,customer_name'), u.search);
        return jsonRes([notaContoh({ id: 99, local_id: 'lokal-99' })]);
      }
    });
    const nota = await env.w.Supa.ambilNota(TOKEN);
    assert.strictEqual(env.panggilan.length, 2);
    assert.strictEqual(nota.no_nota, 7);
    assert.strictEqual(nota.id, undefined);
    assert.strictEqual(nota.local_id, undefined);
  });

  await cek('RPC 404 + fallback kosong: nota tidak ditemukan', async () => {
    const env = buatLingkungan({
      tangani(url, o, ke) {
        return ke === 1 ? jsonRes({ message: 'not found' }, 404) : jsonRes([]);
      }
    });
    await harusMenolak(env.w.Supa.ambilNota(TOKEN), /nota tidak ditemukan/);
    assert.strictEqual(env.panggilan.length, 2);
  });

  await cek('error jaringan: ditolak, TANPA fallback, token tidak bocor ke pesan', async () => {
    const env = buatLingkungan({
      tangani() { throw new TypeError('Failed to fetch ' + TOKEN); }
    });
    const e = await harusMenolak(env.w.Supa.ambilNota(TOKEN), /Failed to fetch/);
    assert.strictEqual(env.panggilan.length, 1, 'jaringan mati bukan alasan fallback');
    assert.ok(!e.message.includes(TOKEN), 'token disaring dari pesan error');
  });

  await cek('RPC 500: ditolak, TANPA fallback (fallback hanya 404)', async () => {
    const env = buatLingkungan({
      tangani: () => jsonRes({ message: 'boom' }, 500)
    });
    await harusMenolak(env.w.Supa.ambilNota(TOKEN), /boom/);
    assert.strictEqual(env.panggilan.length, 1);
  });

  await cek('proxy ruang: POST RPC lewat __ALIMA_PROXY__ same-origin', async () => {
    const lewatProxy = [];
    const env = buatLingkungan({
      sesiPemilik: true,
      proxy: async ({ method, url, headers, body }) => {
        lewatProxy.push({ method, url, headers, body });
        return { status: 200, bodyText: JSON.stringify(notaContoh()) };
      }
    });
    const nota = await env.w.Supa.ambilNota(TOKEN);
    assert.strictEqual(nota.no_nota, 7);
    assert.strictEqual(lewatProxy.length, 1);
    assert.strictEqual(lewatProxy[0].method, 'POST');
    assert.ok(lewatProxy[0].url.endsWith('/rest/v1/rpc/ambil_nota'), lewatProxy[0].url);
    assert.deepStrictEqual(JSON.parse(lewatProxy[0].body), { p_token: TOKEN });
    assert.notStrictEqual(lewatProxy[0].headers.Authorization,
      'Bearer token-sesi-pemilik-uji');
  });

  await cek('token kosong/bukan UUID: ditolak tanpa jaringan', async () => {
    const env = buatLingkungan({ tangani: () => jsonRes(notaContoh()) });
    await harusMenolak(env.w.Supa.ambilNota(''), /token kosong/);
    await harusMenolak(env.w.Supa.ambilNota('bukan-uuid'), /Format token tidak valid/);
    assert.strictEqual(env.panggilan.length, 0);
  });

  console.log('\n' + lulus + ' skenario lulus');
  process.exit(0);
})().catch((e) => {
  console.error('\nGAGAL:', e && e.stack || e);
  process.exit(1);
});
