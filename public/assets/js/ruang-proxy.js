/* ===================================================================
   ruang-proxy.js — Lapisan transport untuk Ruang Muse (web_fullstack).

   Di hosting biasa (tgcloud, base URL kanonis) berkas ini TIDAK mengubah apa pun:
   fetch berjalan langsung seperti sebelumnya.

   Di dalam Ruang Muse, CSP ruang memblokir fetch browser ke host
   luar (penyebab "Tidak Bisa Memeriksa Kunci (Failed to fetch)" pada
   ruang statis). Pembungkus ruang menyuntikkan
   window.__ALIMA_PROXY__ SEBELUM skrip aplikasi dimuat; fungsi itu
   meneruskan permintaan ke server action same-origin ruang, yang
   melakukan fetch keluar (egress proxy platform) dengan allowlist
   ketat. Kontraknya:

     __ALIMA_PROXY__({ method, url, headers, body })
       -> Promise<{ status, headers?, bodyText }>

   headers: objek polos nama->nilai. body: string atau null.
   bodyText: teks respons mentah dari server tujuan.

   Yang dialihkan hanya:
   - dua host Supabase aplikasi (prototipe vault/notas + produk
     Daftar Pantau), persis host-nya;
   - Yahoo Finance chart (quote Nava Trader) termasuk bentuk yang
     dibungkus CORS-proxy lama (diurai kembali ke URL Yahoo-nya,
     CORS-proxy publik tidak pernah dihubungi dari ruang);
   - endpoint lokal /api/market, /api/quote, /api/alerts*,
     /api/push/*, /api/reminders/*, /api/maps/*, /api/workflow/* (dilayani server action ruang);
   - endpoint sesi diingat ruang /api/alima-session/status (GET)
     dan /api/alima-session/forget (POST): server action ruang
     menyimpan refresh token sesi pemilik/admin server-side sesudah
     pin-unlock unlock sukses dan menyuntikkan Authorization hasil
     refresh untuk permintaan kelas pemilik/admin berikutnya bila
     klien tidak punya sesi sah. Kontrak persisnya di
     docs/catatan-sinkron-ruang-2026-12-27.md (bagian 28 Des 2026
     malam). Klien hanya tahu {remembered:boolean, expires_at?},
     refresh token tidak pernah dikembalikan ke klien.
   Permintaan lain (aset same-origin, data/market.json, dll) lewat
   fetch asli. Token/PIN tidak dicatat di sini; hanya diteruskan
   dalam memori ke server action, sama seperti fetch langsung.

   SYARAT SERVER ACTION RUANG (di luar repo ini, wajib saat menyalin
   ke ruang): allowlist harus menerima GET/POST/PATCH/DELETE beserta
   query string apa adanya (mis. vault?kunci=eq.cashflow_data&select=
   isi&limit=1), dan meneruskan badan respons UTUH tanpa pemotongan —
   cashflow_data ~210KB, snapshot app:* s.d. ~900KB, push sama besar.
   Bila batas ukuran terlampaui, server action harus menjawab status
   error (mis. 413) atau {truncated:true}, TIDAK PERNAH memotong
   bodyText diam-diam: badan terpotong yang lolos sebagai sukses
   membuat pull dikira kosong dan berisiko menimpa cloud.
   =================================================================== */
(function (w) {
  'use strict';
  if (typeof w.fetch !== 'function' || w.__alimaProxyTerpasang) return;
  var fetchAsli = w.fetch.bind(w);
  w.__alimaProxyTerpasang = true;

  var HOST_SUPABASE = {
    'tpolunkalvyrrwodvdov.supabase.co': true,
    'umqkeugyafavgjcotlrd.supabase.co': true
  };

  function urlTujuan(input) {
    var mentah = typeof input === 'string' ? input
      : (input && typeof input.url === 'string' ? input.url : '');
    if (!mentah) return null;
    var u;
    try { u = new URL(mentah, w.location.href); } catch (e) { return null; }
    if (HOST_SUPABASE[u.hostname]) return u.href;
    if (u.hostname === 'query1.finance.yahoo.com' &&
        u.pathname.indexOf('/v8/finance/chart/') === 0) return u.href;
    // Bentuk lama: https://proxy.cors.dev/?url=<yahoo> dan
    // https://api.allorigins.win/raw?url=<yahoo>. Urai ke Yahoo-nya;
    // proxy publik itu sendiri tidak boleh dihubungi.
    if (u.hostname === 'proxy.cors.dev' || u.hostname === 'api.allorigins.win') {
      var dalam = u.searchParams.get('url') || '';
      try {
        var y = new URL(dalam);
        if (y.hostname === 'query1.finance.yahoo.com' &&
            y.pathname.indexOf('/v8/finance/chart/') === 0) return y.href;
      } catch (e) {}
      return null;
    }
    if (u.origin === w.location.origin &&
        /^\/api\/(market|quote|alerts|push|reminders|alima-session|maps|workflow)(\/|$|\?)/.test(u.pathname)) {
      return u.pathname + u.search;
    }
    return null;
  }

  function headerPolos(h) {
    var out = {};
    if (!h) return out;
    try {
      if (typeof h.forEach === 'function') {
        h.forEach(function (v, k) { out[k] = v; });
        return out;
      }
    } catch (e) {}
    if (Array.isArray(h)) {
      h.forEach(function (p) { if (p && p.length >= 2) out[p[0]] = p[1]; });
      return out;
    }
    Object.keys(h).forEach(function (k) { out[k] = h[k]; });
    return out;
  }

  w.fetch = function (input, opsi) {
    var proksi = w.__ALIMA_PROXY__;
    if (typeof proksi !== 'function') return fetchAsli(input, opsi);
    var tujuan = urlTujuan(input);
    if (!tujuan) return fetchAsli(input, opsi);
    opsi = opsi || {};
    var method = String(opsi.method ||
      (input && input.method) || 'GET').toUpperCase();
    var body = opsi.body == null ? null : opsi.body;
    if (body !== null && typeof body !== 'string') {
      // Body non-teks tidak dipakai aplikasi ke host-host ini;
      // jangan diam-diam mengubahnya.
      return fetchAsli(input, opsi);
    }
    var headers = headerPolos(opsi.headers ||
      (input && input.headers));
    return Promise.resolve()
      .then(function () {
        return proksi({ method: method, url: tujuan, headers: headers, body: body });
      })
      .then(function (r) {
        if (!r || typeof r.status !== 'number' || r.truncated) {
          // Respons tidak utuh = gagal fetch, bukan data kosong.
          throw new TypeError('Failed to fetch');
        }
        var teks = r.bodyText == null ? '' : String(r.bodyText);
        /* Hanya content-type yang diteruskan. Header hulu lain
           (content-length/content-encoding/transfer-encoding) tidak
           lagi cocok dengan bodyText yang sudah terurai di server
           action; meneruskannya bisa membuat pembacaan badan gagal
           atau terpotong di browser. */
        var tipe = 'application/json';
        if (r.headers && typeof r.headers === 'object') {
          Object.keys(r.headers).forEach(function (k) {
            if (String(k).toLowerCase() === 'content-type' && r.headers[k]) {
              tipe = String(r.headers[k]);
            }
          });
        }
        if (typeof w.Response === 'function') {
          var tanpaBadan = r.status === 204 || r.status === 205 || r.status === 304;
          return new w.Response((teks === '' || tanpaBadan) ? null : teks, {
            status: r.status,
            headers: { 'Content-Type': tipe }
          });
        }
        return {
          ok: r.status >= 200 && r.status < 300,
          status: r.status,
          text: function () { return Promise.resolve(teks); },
          json: function () { return Promise.resolve(JSON.parse(teks)); }
        };
      });
  };
})(window);
