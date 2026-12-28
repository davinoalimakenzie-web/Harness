/* Uji mock sinkronisasi Cashflow Alima (ruang Muse / Telegram).
   Jalankan: node tests/sync-ruang.test.cjs
   Memuat supabase.js + sync.js (+ ruang-proxy.js) di vm dengan
   localStorage/document/fetch palsu; tidak menyentuh jaringan/DB. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const bacaJs = (n) => fs.readFileSync(path.join(ROOT, 'public/assets/js', n), 'utf8');
const tidur = (ms) => new Promise((r) => setTimeout(r, ms));

let lulus = 0;
function cek(nama, fn) {
  return Promise.resolve().then(fn).then(() => {
    lulus++; console.log('  ok -', nama);
  });
}

function tx(id, amount, updated, extra) {
  return Object.assign({
    id, account_id: 'acc-cash', category_id: 'out-harian', type: 'out',
    group: 'Out Harian', sub: 'Makan', amount,
    transaction_date: '2026-12-27', note: 'tx ' + id,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: updated || '2026-12-01T00:00:00.000Z',
    deleted_at: null, restored_at: null, idem_key: 'idem-' + id
  }, extra || {});
}
function banyakTx(n, pad) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(tx('tx-' + i, 1000 + i, '2026-12-20T00:00:00.000Z',
      pad ? { note: 'x'.repeat(pad) } : null));
  }
  return out;
}
function payloadCloud(txs, extra) {
  return Object.assign({
    updatedAt: '2026-12-27T14:51:00.000Z', txs,
    notes: [], accounts: [{ id: 'acc-cash', name: 'Tunai', type: 'cash', icon: 'x', sort: 1, opening: 0 }],
    categories: [], noteCategories: [], targetFinancial: null,
    mascim: null, bank: null
  }, extra || {});
}

/* Lingkungan palsu satu origin. vault: Map kunci -> isi (cloud).
   opsi.fetchKhusus(url, opsiFetch) boleh mengembalikan Response untuk
   menyimulasikan gagal/terpotong; null = perilaku vault normal. */
function buatLingkungan(opsi) {
  opsi = opsi || {};
  const vault = opsi.vault || new Map();
  const posts = [];
  const store = new Map(Object.entries(opsi.localStorage || {}));
  const localStorage = {
    get length() { return store.size; },
    key: (i) => [...store.keys()][i] || null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(k)
  };
  const elemen = new Map();
  const document = {
    readyState: 'loading', hidden: false,
    body: {
      appendChild(el) { elemen.set(el.id, el); el.remove = () => elemen.delete(el.id); },
      classList: { add() {}, remove() {}, contains: () => false }
    },
    getElementById: (id) => elemen.get(id) || null,
    createElement: () => ({
      id: '', style: {}, textContent: '', _klik: null,
      setAttribute() {},
      addEventListener(jenis, fn) { if (jenis === 'click') this._klik = fn; },
      remove() {}
    }),
    addEventListener() {}
  };
  async function fetchPalsu(url, o) {
    o = o || {};
    if (opsi.fetchKhusus) {
      const r = await opsi.fetchKhusus(String(url), o, vault, posts);
      if (r) return r;
    }
    const u = new URL(String(url));
    const method = (o.method || 'GET').toUpperCase();
    if (u.pathname === '/rest/v1/vault' && method === 'GET') {
      const kunci = decodeURIComponent((u.search.match(/kunci=eq\.([^&]+)/) || [])[1] || '');
      const isi = vault.get(kunci);
      return new Response(JSON.stringify(isi === undefined ? [] : [{ isi }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.pathname === '/rest/v1/vault' && (method === 'POST' || method === 'PATCH')) {
      const body = JSON.parse(o.body || '{}');
      const kunci = body.kunci ||
        decodeURIComponent((u.search.match(/kunci=eq\.([^&]+)/) || [])[1] || '');
      posts.push({ kunci, isi: body.isi });
      vault.set(kunci, body.isi);
      return new Response(null, { status: method === 'POST' ? 201 : 204 });
    }
    return new Response(JSON.stringify({ message: 'tidak dikenal' }), { status: 404 });
  }
  const w = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Response, Headers, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    localStorage, document, fetch: fetchPalsu,
    location: { href: 'https://ruang.contoh/', origin: 'https://ruang.contoh', search: '' },
    addEventListener() {}, dispatchEvent() { return true; }
  };
  w.window = w;
  w.self = w;
  const renderHitung = { tx: 0, notes: 0 };
  w.Store = {
    state: opsi.state || {
      txs: [], notes: [], accounts: [],
      settings: { categories: [], noteCategories: [], targetFinancial: null }
    },
    saveNow() { return true; },
    applyCategoryMigrations() { return false; },
    Tx: { pendingPush: () => [], clearPushed() {} }
  };
  w.TxUI = { render() { renderHitung.tx++; } };
  w.NotesUI = { render() { renderHitung.notes++; } };
  if (opsi.mascimLocal) w.MascimLocal = opsi.mascimLocal;
  if (opsi.mascimUI) w.MascimUI = opsi.mascimUI;
  if (opsi.navaBank) w.NavaBank = opsi.navaBank;
  if (opsi.workflowUI) w.WorkflowUI = opsi.workflowUI;
  if (opsi.proxy) w.__ALIMA_PROXY__ = opsi.proxy;
  if (opsi.gate) w.Gate = opsi.gate;
  if (opsi.appLock) w.AppLock = opsi.appLock;
  vm.createContext(w);
  if (opsi.proxy) vm.runInContext(bacaJs('ruang-proxy.js'), w);
  vm.runInContext(bacaJs('supabase.js'), w);
  if (opsi.muatGate) vm.runInContext(bacaJs('gerbang-pin.js'), w);
  vm.runInContext(bacaJs('sync.js'), w);
  if (!opsi.tanpaSesi) w.Supa.sesiPin._simpanSesi({
    access_token: 'token-uji', refresh_token: 'refresh-uji',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'u1', email: 'davinoalimakenzie@gmail.com' }
  });
  return { w, vault, posts, elemen, renderHitung, localStorage };
}

(async () => {
  console.log('sync-ruang.test.cjs');

  await cek('local kosong + cloud penuh 364: pull utuh, render, label hilang', async () => {
    const cloud = payloadCloud(banyakTx(364, 400)); // ~210KB seperti aslinya
    const env = buatLingkungan({ vault: new Map([['cashflow_data', cloud]]) });
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(env.w.Store.state.txs.length, 364);
    assert.strictEqual(env.w.Store.state.accounts.length, 1);
    assert.ok(env.renderHitung.tx >= 1, 'render sesudah pull');
    assert.strictEqual(env.elemen.get('syncStaleLabel'), undefined);
    assert.strictEqual(env.w.Sync.getStatus().pullAwalOk, true);
    // tulis ruang: tambah 1 lalu push sampai cloud
    env.w.Store.state.txs.push(tx('tx-baru-ruang', 139000, new Date().toISOString()));
    const p = await env.w.Sync.push(true);
    assert.strictEqual(p.pushed, true);
    assert.strictEqual(env.vault.get('cashflow_data').txs.length, 365);
  });

  await cek('local stale subset + cloud baru: union, edit terbaru menang', async () => {
    const cloudTxs = banyakTx(364);
    cloudTxs[5] = tx('tx-5', 999000, '2026-12-27T15:00:00.000Z');
    const state = {
      txs: banyakTx(10), notes: [], accounts: [],
      settings: { categories: [], noteCategories: [], targetFinancial: null }
    };
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', payloadCloud(cloudTxs)]]), state
    });
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(env.w.Store.state.txs.length, 364);
    assert.strictEqual(env.w.Store.state.txs.find((t) => t.id === 'tx-5').amount, 999000);
  });

  await cek('local baru + cloud stale: input/edit/hapus lokal tidak hilang', async () => {
    const cloudTxs = banyakTx(364);
    const lokalTxs = banyakTx(364);
    lokalTxs[3] = tx('tx-3', 555000, '2026-12-27T16:00:00.000Z');
    lokalTxs[4] = tx('tx-4', 1004, '2026-12-27T16:00:00.000Z',
      { deleted_at: '2026-12-27T16:00:00.000Z' });
    lokalTxs.push(tx('tx-telegram-baru', 77000, '2026-12-27T16:01:00.000Z'));
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', payloadCloud(cloudTxs)]]),
      state: {
        txs: lokalTxs, notes: [], accounts: [],
        settings: { categories: [], noteCategories: [], targetFinancial: null }
      }
    });
    const r = await env.w.Sync.sync();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(env.w.Store.state.txs.length, 365);
    const diCloud = env.vault.get('cashflow_data').txs;
    assert.strictEqual(diCloud.length, 365);
    assert.strictEqual(diCloud.find((t) => t.id === 'tx-3').amount, 555000);
    assert.ok(diCloud.find((t) => t.id === 'tx-4').deleted_at);
    assert.ok(diCloud.find((t) => t.id === 'tx-telegram-baru'));
  });

  await cek('pull gagal (500 + badan terpotong): label basi, push ditahan, cloud utuh', async () => {
    const cloud = payloadCloud(banyakTx(364));
    let mode = '500';
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', cloud]]),
      fetchKhusus(url, o) {
        if (!url.includes('/rest/v1/vault') || (o.method || 'GET') !== 'GET') return null;
        if (mode === '500') {
          return new Response(JSON.stringify({ message: 'boom' }), { status: 500 });
        }
        if (mode === 'potong') {
          const utuh = JSON.stringify([{ isi: cloud }]);
          return new Response(utuh.slice(0, Math.floor(utuh.length / 2)), { status: 200 });
        }
        if (mode === 'bentuk') {
          return new Response(JSON.stringify({ bukan: 'array' }), { status: 200 });
        }
        return null;
      }
    });
    for (const m of ['500', 'potong', 'bentuk']) {
      mode = m;
      const r = await env.w.Sync.pull();
      assert.strictEqual(r.ok, false, 'mode ' + m);
      assert.strictEqual(env.w.Sync.getStatus().pullAwalOk, false);
      const label = env.elemen.get('syncStaleLabel');
      assert.ok(label && /Belum tersinkron/.test(label.textContent), 'label jujur mode ' + m);
      const p = await env.w.Sync.push(true);
      assert.strictEqual(p.pushed, false);
      assert.strictEqual(env.posts.length, 0, 'tidak ada push mode ' + m);
      assert.strictEqual(env.vault.get('cashflow_data').txs.length, 364);
    }
    mode = 'ok';
    const r2 = await env.w.Sync.pull();
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(env.w.Store.state.txs.length, 364);
    assert.strictEqual(env.elemen.get('syncStaleLabel'), undefined);
  });

  await cek('respons besar via proxy ruang: utuh terbaca, terpotong = gagal', async () => {
    const cloud = payloadCloud(banyakTx(364, 3000)); // >1MB
    const vault = new Map([['cashflow_data', cloud]]);
    let potong = false;
    const proxy = async ({ method, url, body }) => {
      const u = new URL(url);
      if (method === 'GET' && u.pathname === '/rest/v1/vault') {
        const kunci = decodeURIComponent((u.search.match(/kunci=eq\.([^&]+)/) || [])[1] || '');
        const isi = vault.get(kunci);
        const teks = JSON.stringify(isi === undefined ? [] : [{ isi }]);
        if (potong) return { status: 200, bodyText: teks.slice(0, 1000), truncated: true };
        return {
          status: 200, bodyText: teks,
          // header hulu yang tidak cocok harus disanitasi ruang-proxy
          headers: { 'Content-Type': 'application/json', 'Content-Length': '12', 'Content-Encoding': 'gzip' }
        };
      }
      if ((method === 'POST' || method === 'PATCH') && u.pathname === '/rest/v1/vault') {
        const b = JSON.parse(body || '{}');
        vault.set(b.kunci, b.isi);
        return { status: 201, bodyText: '' };
      }
      return { status: 404, bodyText: '{"message":"x"}' };
    };
    const env = buatLingkungan({ vault, proxy });
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(env.w.Store.state.txs.length, 364);
    potong = true;
    const r2 = await env.w.Sync.pull();
    assert.strictEqual(r2.ok, false);
    assert.ok(env.elemen.get('syncStaleLabel'), 'label basi saat proxy terpotong');
    assert.strictEqual(env.w.Store.state.txs.length, 364, 'lokal tidak dikosongkan');
  });

  await cek('anti-timpa: push subset/ kosong ditolak; push sync union memulihkan', async () => {
    const cloud = payloadCloud(banyakTx(364));
    const env = buatLingkungan({ vault: new Map([['cashflow_data', cloud]]) });
    await env.w.Sync.pull();
    assert.strictEqual(env.w.Supa.vaultPut('cashflow_data', payloadCloud(banyakTx(40))), false);
    assert.strictEqual(env.w.Supa.vaultPut('cashflow_data', payloadCloud([])), false);
    // lokal menyusut sebagian (origin sebagian): push meng-union balik
    env.w.Store.state.txs = banyakTx(40);
    const p = await env.w.Sync.push(true);
    assert.strictEqual(p.pushed, true);
    assert.strictEqual(env.vault.get('cashflow_data').txs.length, 364);
    assert.strictEqual(env.w.Store.state.txs.length, 364);
  });

  await cek('antrean: snapshot app:* 413 tidak memblokir push cashflow', async () => {
    const cloud = payloadCloud(banyakTx(50));
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', cloud]]),
      localStorage: {
        'projectnava.v3': JSON.stringify({ txs: banyakTx(50), notes: [], accounts: [], settings: {} })
      },
      fetchKhusus(url, o) {
        if ((o.method || 'GET') === 'POST' && o.body && o.body.includes('"app:')) {
          return new Response(JSON.stringify({ message: 'too large' }), { status: 413 });
        }
        return null;
      }
    });
    await env.w.Sync.pull();
    env.w.Supa.cadangan();               // antre snapshot besar
    env.w.Store.state.txs.push(tx('tx-sesudah-snapshot', 1000, new Date().toISOString()));
    const p = await env.w.Sync.push(true); // harus tetap sampai cloud
    assert.strictEqual(p.pushed, true);
    assert.strictEqual(env.vault.get('cashflow_data').txs.length, 51);
    await tidur(300);
    assert.strictEqual(env.w.Supa.status().antrean, 0, 'snapshot macet dibuang, antrean bersih');
  });

  await cek('cloud kosong + snapshot kemarin: fallback terbaca', async () => {
    const kemarin = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const snap = {
      'projectnava.v3': JSON.stringify({
        txs: banyakTx(20), notes: [], accounts: [], settings: { categories: [] }
      })
    };
    const env = buatLingkungan({ vault: new Map([['app:' + kemarin, snap]]) });
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(env.w.Store.state.txs.length, 20);
  });

  await cek('merge unit: tombstone vs pulih/edit terbaru, seri remote, dedupe', async () => {
    const env = buatLingkungan({});
    const M = env.w.Sync._test.mergeTxs;
    // hapus lokal lebih baru dari edit remote -> tetap terhapus
    let hasil = M(
      [tx('a', 1, '2026-12-27T10:00:00Z', { deleted_at: '2026-12-27T10:00:00Z' })],
      [tx('a', 2, '2026-12-27T09:00:00Z')]).list;
    assert.ok(hasil[0].deleted_at);
    // pulih remote lebih baru -> hidup lagi dengan nilai remote
    hasil = M(
      [tx('a', 1, '2026-12-27T10:00:00Z', { deleted_at: '2026-12-27T10:00:00Z' })],
      [tx('a', 2, '2026-12-27T11:00:00Z', { restored_at: '2026-12-27T11:00:00Z' })]).list;
    assert.strictEqual(hasil[0].deleted_at, null);
    assert.strictEqual(hasil[0].amount, 2);
    // seri waktu, isi beda -> remote menang
    hasil = M([tx('a', 1, '2026-12-27T10:00:00Z')],
      [tx('a', 2, '2026-12-27T10:00:00Z')]).list;
    assert.strictEqual(hasil[0].amount, 2);
    // duplikat di remote tidak menggandakan
    hasil = M([], [tx('a', 1), tx('a', 1), tx('b', 1)]).list;
    assert.strictEqual(hasil.length, 2);
  });

  await cek('perlu PIN: prompt otomatis sekali, PIN benar pull 366 utuh, badge hilang', async () => {
    const cloud = payloadCloud(banyakTx(366, 400)); // ~210KB seperti vault asli
    let minta = 0;
    let envRef = null;
    const gate = {
      mode: () => 'pemilik',
      isReady: () => true,
      whenReady: () => Promise.resolve({ mode: 'pemilik' }),
      mintaPinSinkron: async () => {
        minta++;
        // PIN benar -> sesi pemilik terbit (setara pin-unlock server)
        envRef.w.Supa.sesiPin._simpanSesi({
          access_token: 'uji', refresh_token: 'uji',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'u1', email: 'davinoalimakenzie@gmail.com' }
        });
        return { ok: true, status: 'aktif' };
      }
    };
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', cloud]]), gate, tanpaSesi: true,
      state: {
        txs: [tx('tx-lokal-139', 139000, '2026-12-28T09:00:00.000Z')],
        notes: [], accounts: [],
        settings: { categories: [], noteCategories: [], targetFinancial: null }
      }
    });
    envRef = env;
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, false, 'pull pertama ditolak lokal perlu PIN');
    assert.strictEqual(env.w.Sync.getStatus().perluPin, true);
    await tidur(50); // prompt otomatis + sync susulan
    assert.strictEqual(minta, 1, 'prompt PIN otomatis tepat sekali');
    assert.strictEqual(env.w.Store.state.txs.length, 367, '366 cloud + input lokal 139.000 union');
    assert.ok(env.w.Store.state.txs.find((t) => t.id === 'tx-lokal-139'));
    assert.strictEqual(env.elemen.get('syncStaleLabel'), undefined, 'badge hilang sesudah pull sukses');
  });

  await cek('perlu PIN gagal: sebab tampil di badge, tidak ditelan', async () => {
    const gate = {
      mode: () => 'pemilik',
      isReady: () => true,
      whenReady: () => Promise.resolve({ mode: 'pemilik' }),
      mintaPinSinkron: async () => ({ ok: false, status: 'ditolak', err: 'PIN server tidak cocok', code: 401 })
    };
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', payloadCloud(banyakTx(366))]]),
      gate, tanpaSesi: true
    });
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, false);
    await tidur(50);
    const label = env.elemen.get('syncStaleLabel');
    assert.ok(label && /PIN server tidak cocok/.test(label.textContent),
      'badge menyebut sebab: ' + (label && label.textContent));
    assert.ok(/401/.test(label.textContent));
    // ketuk badge -> prompt lagi, sebab tetap tampil
    assert.strictEqual(typeof label._klik, 'function');
    label._klik();
    await tidur(50);
    assert.ok(/PIN server tidak cocok/.test(env.elemen.get('syncStaleLabel').textContent));
  });


  await cek('semua modul: pull mengisi Mas Cim + Dana Bank + workflow, push sampai cloud', async () => {
    const orders = Array.from({ length: 6 }, (_, i) => ({
      id: 'ord-' + i, serviceStatus: i ? 'Done Diambil' : 'Done',
      createdAt: '2026-12-0' + (i + 2) + 'T00:00:00.000Z',
      receivedAt: '2026-12-0' + (i + 2) + 'T00:00:00.000Z',
      updatedAt: '2026-12-0' + (i + 2) + 'T00:00:00.000Z', totalCost: 100000
    }));
    const mascimCloud = {
      version: 1, settings: { seeded: true, noteCounter: 8, bankFundInitial: 3000000 },
      deletedOrderIds: [], deletedPartIds: [], deletedPaymentIds: [],
      deletedBankIds: [], deletedCashflowIds: [], orders, deletedOrders: [],
      parts: orders.map((o, i) => ({ id: 'p-' + i, orderId: o.id, createdAt: o.createdAt })),
      payments: [],
      cashflow: orders.map((o, i) => ({ id: 'c-' + i, orderId: o.id, moneyIn: 100000, moneyOut: 0, createdAt: o.createdAt })),
      bank: []
    };
    const bankCloud = { initial: 0, deletedIds: [],
      entries: Array.from({ length: 76 }, (_, i) => ({ id: 'b-' + i, amount: 1000, createdAt: '2026-12-01T00:00:00.000Z' })) };
    const cloud = payloadCloud(banyakTx(366, 400), { mascim: mascimCloud, bank: bankCloud });
    let lokalM = { version: 1, settings: { seeded: true }, deletedOrderIds: [],
      orders: [], deletedOrders: [], parts: [], payments: [], cashflow: [], bank: [] };
    let bankLokal = { initial: 0, entries: [], deletedIds: [] };
    let refreshMascim = 0;
    const env = buatLingkungan({
      vault: new Map([
        ['cashflow_data', cloud],
        ['workflow_data', { months: { '2026-12': { days: { '2026-12-01': { status: 'masuk' } } } }, remindLastAt: null }]
      ]),
      state: { txs: [tx('tx-lokal-139', 139000, '2026-12-28T09:00:00.000Z')],
        notes: [], accounts: [], settings: { categories: [], noteCategories: [], targetFinancial: null } },
      mascimLocal: {
        _db: () => lokalM,
        reloadCache: (d) => { lokalM = d; },
        purgeLegacyOrders: () => false,
        reconcileMissingJasaToNava: () => 0
      },
      mascimUI: { refresh() { refreshMascim++; } },
      navaBank: {
        exportJSON: () => bankLokal,
        importJSON: (d) => { bankLokal = d; },
        syncAutoWajib() {}
      },
      workflowUI: { exportAll: () => ({ months: {}, remindLastAt: null }), reloadFromStorage() {}, render() {} }
    });
    const r = await env.w.Sync.sync();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.pushed, true, 'push sampai cloud');
    assert.strictEqual(lokalM.orders.length, 6, 'Mas Cim terisi dari cloud');
    assert.strictEqual(lokalM.cashflow.length, 6);
    assert.ok(refreshMascim >= 1, 'modul Mas Cim dimuat ulang sesudah merge');
    assert.strictEqual(bankLokal.entries.length, 76, 'Dana Bank terisi');
    assert.strictEqual(env.w.Store.state.txs.length, 367, '366 cloud + 139.000 lokal');
    const diCloud = env.vault.get('cashflow_data');
    assert.strictEqual(diCloud.txs.length, 367);
    assert.strictEqual(diCloud.mascim.orders.length, 6, 'push tidak mengosongkan Mas Cim cloud');
    await tidur(50);
    const wf = JSON.parse(env.localStorage.getItem('calm_workflow_payroll_2026-12') || '{}');
    assert.strictEqual(wf.days['2026-12-01'].status, 'masuk', 'workflow/absensi terisi');
    assert.strictEqual(env.elemen.get('syncStaleLabel'), undefined, 'badge hilang');
  });

  await cek('push gagal: badge menyebut sebab + HTTP, bukan generik', async () => {
    const cloud = payloadCloud(banyakTx(366, 400));
    const env = buatLingkungan({
      vault: new Map([['cashflow_data', cloud]]),
      fetchKhusus(url, o) {
        if ((o.method || 'GET') === 'POST' && url.includes('/rest/v1/vault')) {
          return new Response(JSON.stringify({ message: 'payload too large' }), { status: 413 });
        }
        return null;
      }
    });
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, true);
    const p = await env.w.Sync.push(true);
    assert.strictEqual(p.pushed, false);
    const label = env.elemen.get('syncStaleLabel');
    assert.ok(label && /push gagal/.test(label.textContent),
      'badge push sebab: ' + (label && label.textContent));
    assert.ok(/413/.test(label.textContent), 'badge menyebut HTTP 413');
    assert.strictEqual(env.vault.get('cashflow_data').txs.length, 366, 'cloud utuh');
  });

  /* Proxy ruang mock dengan bridge sesi diingat: status remembered,
     suntikan Authorization untuk permintaan pemilik berbearer
     publishable, pin-unlock status. suntik401 mensimulasikan sesi
     diingat yang ternyata dicabut server tujuan. */
  function proxyDiingat(vault, opsiProxy) {
    opsiProxy = opsiProxy || {};
    const catatan = { status: 0, suntikan: 0, forget: [] };
    const proxy = async ({ method, url, headers, body }) => {
      if (url === '/api/alima-session/status') {
        catatan.status++;
        return { status: 200, bodyText: JSON.stringify({
          remembered: opsiProxy.remembered !== false,
          admin_remembered: opsiProxy.remembered !== false,
          expires_at: '2027-01-28T00:00:00.000Z'
        }) };
      }
      if (url === '/api/alima-session/forget') {
        catatan.forget.push(JSON.parse(body || '{}').scope);
        return { status: 200, bodyText: '{"ok":true}' };
      }
      const u = new URL(url);
      if (u.pathname === '/functions/v1/pin-unlock') {
        const b = JSON.parse(body || '{}');
        if (b.action === 'status') {
          return { status: 200, bodyText: JSON.stringify(
            { enabled: true, pinLength: 4, updatedAt: '2026-12-27T00:00:00.000Z' }) };
        }
        return { status: 401, bodyText: '{"message":"PIN salah"}' };
      }
      if (u.pathname === '/rest/v1/vault') {
        const auth = (headers && (headers.Authorization || headers.authorization)) || '';
        const disuntik = auth.indexOf('sb_publishable_') >= 0;
        if (disuntik) catatan.suntikan++;
        if (opsiProxy.suntik401 && disuntik) {
          return { status: 401, bodyText: '{"message":"JWT expired"}' };
        }
        if (method === 'GET') {
          const kunci = decodeURIComponent((u.search.match(/kunci=eq\.([^&]+)/) || [])[1] || '');
          const isi = vault.get(kunci);
          return { status: 200, bodyText: JSON.stringify(isi === undefined ? [] : [{ isi }]) };
        }
        const b = JSON.parse(body || '{}');
        vault.set(b.kunci, b.isi);
        return { status: 201, bodyText: '' };
      }
      return { status: 404, bodyText: '{"message":"x"}' };
    };
    return { proxy, catatan };
  }

  await cek('sesi diingat ruang: gerbang langsung buka tanpa PIN, pull+push lewat suntikan', async () => {
    const vault = new Map([['cashflow_data', payloadCloud(banyakTx(50))]]);
    const { proxy, catatan } = proxyDiingat(vault);
    let bukaDiingat = 0, padServer = 0;
    const appLock = {
      cfgLokalAktif: () => false,
      pinMemori: () => '',
      bukaDariSesiDiingat: () => { bukaDiingat++; return true; },
      tarikConfigCloud: async () => ({ ok: true, found: true, perluPin: false }),
      tungguBuka: async () => true,
      verifyOwnerServer: async () => { padServer++; return { ok: true }; }
    };
    const env = buatLingkungan({ vault, proxy, appLock, muatGate: true, tanpaSesi: true });
    const siap = await env.w.Gate.whenReady();
    assert.strictEqual(siap.mode, 'pemilik');
    assert.strictEqual(bukaDiingat, 1, 'dibuka dari sesi diingat');
    assert.strictEqual(padServer, 0, 'tidak ada pad PIN');
    assert.strictEqual(env.elemen.get('gateOverlay'), undefined,
      'tidak ada layar Memeriksa Kunci');
    assert.strictEqual(env.w.Supa.sesiPin.diingat(), true);
    const r = await env.w.Sync.pull();
    assert.strictEqual(r.ok, true, 'pull pemilik jalan tanpa sesi memori/PIN');
    assert.strictEqual(env.w.Store.state.txs.length, 50);
    assert.ok(catatan.suntikan >= 1, 'proxy menyuntikkan Authorization');
    env.w.Store.state.txs.push(tx('tx-ruang-diingat', 5000, new Date().toISOString()));
    const psh = await env.w.Sync.push(true);
    assert.strictEqual(psh.pushed, true, 'push pemilik jalan lewat suntikan');
    assert.strictEqual(vault.get('cashflow_data').txs.length, 51);
    const pastikan = await env.w.Supa.sesiPin.pastikan();
    assert.strictEqual(pastikan.ok, true);
    assert.strictEqual(pastikan.diingat, true, 'pastikan cek diingat sebelum PIN');
  });

  await cek('sesi diingat 401: tanda dibersihkan, perlu PIN, anon tetap ditolak', async () => {
    const vault = new Map([['cashflow_data', payloadCloud(banyakTx(10))]]);
    const { proxy } = proxyDiingat(vault, { suntik401: true });
    const env = buatLingkungan({ vault, proxy, tanpaSesi: true });
    const st = await env.w.Supa.sesiPin.statusDiingat();
    assert.strictEqual(st.remembered, true);
    const g = await env.w.Supa.vaultGet('cashflow_data');
    assert.strictEqual(g.ok, false);
    assert.strictEqual(g.needOwner, true, '401 suntikan memicu perlu PIN');
    assert.strictEqual(env.w.Supa.sesiPin.diingat(), false, 'tanda diingat dibersihkan');
    const pastikan = await env.w.Supa.sesiPin.pastikan();
    assert.strictEqual(pastikan.ok, false);
    assert.strictEqual(pastikan.perluPin, true, 'sesudah 401 PIN diminta lagi');
    // tanpa sesi dan tanpa diingat: ditolak lokal, tidak jatuh ke anon
    const g2 = await env.w.Supa.vaultGet('cashflow_data');
    assert.strictEqual(g2.ok, false);
    assert.strictEqual(g2.err, 'sesi-pin-belum-ada');
  });

  await cek('cache status kunci: statusKunci menulis cache, gerbang langsung pad PIN server', async () => {
    const env1 = buatLingkungan({
      tanpaSesi: true,
      fetchKhusus(url, o) {
        if (url.includes('/functions/v1/pin-unlock')) {
          return new Response(JSON.stringify(
            { enabled: true, pinLength: 6, updatedAt: '2026-12-27T10:00:00.000Z' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return null;
      }
    });
    const st = await env1.w.Supa.sesiPin.statusKunci();
    assert.strictEqual(st.ok, true);
    assert.strictEqual(st.pinLength, 6);
    const cache = env1.w.Supa.sesiPin.cacheStatusKunci();
    assert.deepStrictEqual(
      { enabled: cache.enabled, pinLength: cache.pinLength, updatedAt: cache.updatedAt },
      { enabled: true, pinLength: 6, updatedAt: '2026-12-27T10:00:00.000Z' });

    // Masuk berikutnya dengan cache: langsung pad PIN server,
    // tanpa skeleton memeriksa layar penuh.
    let padServer = 0, pinLengthPad = 0;
    const appLock = {
      cfgLokalAktif: () => false,
      pinMemori: () => '123456',
      tarikConfigCloud: async () => ({ ok: true, found: true, perluPin: false }),
      tungguBuka: async () => true,
      verifyOwnerServer: async (fn, opts) => {
        padServer++; pinLengthPad = opts.pinLength; return { ok: true };
      }
    };
    const env2 = buatLingkungan({
      appLock, muatGate: true, tanpaSesi: true,
      localStorage: {
        alima_lock_status_cache_v1: JSON.stringify({
          enabled: true, pinLength: 6,
          updatedAt: '2026-12-27T10:00:00.000Z', checkedAt: Date.now()
        })
      }
    });
    await env2.w.Gate.whenReady();
    assert.strictEqual(padServer, 1, 'langsung pad PIN dari cache');
    assert.strictEqual(pinLengthPad, 6);
    assert.strictEqual(env2.elemen.get('gateOverlay'), undefined,
      'tidak ada skeleton Memeriksa Kunci');
  });

  await cek('cache kunci nonaktif: gerbang buka langsung tanpa pad PIN', async () => {
    let padServer = 0;
    const appLock = {
      cfgLokalAktif: () => false,
      pinMemori: () => '',
      tarikConfigCloud: async () => ({ ok: true, found: true, perluPin: false }),
      tungguBuka: async () => true,
      verifyOwnerServer: async () => { padServer++; return { ok: true }; }
    };
    const env = buatLingkungan({
      appLock, muatGate: true, tanpaSesi: true,
      localStorage: {
        alima_lock_status_cache_v1: JSON.stringify({
          enabled: false, pinLength: 4, updatedAt: '2026-12-27T10:00:00.000Z',
          checkedAt: Date.now()
        })
      }
    });
    const siap = await env.w.Gate.whenReady();
    assert.strictEqual(siap.mode, 'pemilik');
    assert.strictEqual(padServer, 0);
    assert.strictEqual(env.elemen.get('gateOverlay'), undefined);
  });

  await cek('sidik jari jujur: tombol hanya tampil bila tersedia dan terdaftar', async () => {
    function buatAppLock(opsiBio) {
      const store = new Map(Object.entries(opsiBio.localStorage || {}));
      const localStorage = {
        get length() { return store.size; },
        key: (i) => [...store.keys()][i] || null,
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(String(k), String(v)),
        removeItem: (k) => store.delete(k)
      };
      function elemenBaru() {
        const kelas = new Set();
        const anak = new Map();
        return {
          id: '', style: {}, textContent: '', innerHTML: '', dataset: {},
          classList: {
            add: (...c) => c.forEach((x) => kelas.add(x)),
            remove: (...c) => c.forEach((x) => kelas.delete(x)),
            toggle: (c, paksa) => { if (paksa) kelas.add(c); else kelas.delete(c); },
            contains: (c) => kelas.has(c)
          },
          setAttribute() {}, addEventListener() {},
          querySelector(sel) {
            if (!anak.has(sel)) anak.set(sel, elemenBaru());
            return anak.get(sel);
          },
          querySelectorAll: () => [],
          closest: () => null
        };
      }
      let overlayTerpasang = null;
      const document = {
        readyState: 'loading', hidden: false,
        body: Object.assign(elemenBaru(), {
          appendChild(el) { overlayTerpasang = el; }
        }),
        getElementById: () => null,
        createElement: () => elemenBaru(),
        addEventListener() {}
      };
      const w = {
        console, setTimeout, clearTimeout, setInterval, clearInterval,
        URL, URLSearchParams, TextEncoder, TextDecoder, btoa, atob,
        crypto: require('crypto').webcrypto,
        localStorage, document,
        location: { href: 'https://ruang.contoh/', origin: 'https://ruang.contoh', search: '', pathname: '/' },
        navigator: {},
        addEventListener() {}, dispatchEvent() { return true; },
        CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }
      };
      if (opsiBio.webauthn) {
        w.PublicKeyCredential = {
          isUserVerifyingPlatformAuthenticatorAvailable: async () => true
        };
      }
      w.window = w;
      vm.createContext(w);
      vm.runInContext(bacaJs('app-lock.js'), w);
      w.AppLock.init();
      return { w, overlay: () => overlayTerpasang };
    }
    // Webview ruang tanpa WebAuthn: slot disembunyikan, subjudul PIN saja
    const a1 = buatAppLock({});
    await tidur(20);
    assert.strictEqual(a1.w.AppLock.bioSiapDipakai(), false);
    const finger1 = a1.overlay().querySelector('#alockFingerBtn');
    assert.ok(finger1.classList.contains('is-slot-hidden'),
      'slot sidik jari disembunyikan di webview tanpa WebAuthn');
    assert.strictEqual(a1.overlay().querySelector('#alockSub').textContent,
      'Masukkan PIN untuk membuka aplikasi');
    // Tersedia + terdaftar di origin ini: tombol tampil
    const a2 = buatAppLock({
      webauthn: true,
      localStorage: {
        alima_lock_bio_v1: JSON.stringify(
          { tgBioEnabled: false, webAuthnCredId: 'cred-uji', enrolledAt: '2026-12-27' })
      }
    });
    await tidur(20);
    assert.strictEqual(a2.w.AppLock.bioSiapDipakai(), true);
    const finger2 = a2.overlay().querySelector('#alockFingerBtn');
    assert.strictEqual(finger2.classList.contains('is-slot-hidden'), false,
      'tombol sidik jari tampil bila tersedia dan terdaftar');
    assert.strictEqual(a2.overlay().querySelector('#alockSub').textContent,
      'Masukkan PIN atau sentuh sidik jari');
  });

  console.log('\n' + lulus + ' skenario lulus');
  process.exit(0);
})().catch((e) => {
  console.error('\nGAGAL:', e && e.stack || e);
  process.exit(1);
});
