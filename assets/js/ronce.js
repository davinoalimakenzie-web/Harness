/* ===================================================================
   ronce.js - Kalkulator Ronce, native view di Project Nava.

   Empat tab: Input, Rekap, Servis HP, Setting.
  Tab Log diganti Kalkulator Servis HP. Setiap Mitra punya link
  akses sendiri (?m=ID) + PIN; akses mitra terbatas pada datanya sendiri.
   Data tersimpan di localStorage. Owner masuk lewat PIN aplikasi
   (AppLock); PIN mitra hanya hash PBKDF2, tidak pernah plaintext.
   =================================================================== */
(function (w) {
  'use strict';

  var KUNCI = 'nava_ronce_v3';
  var KUNCI_SESI = 'nava_ronce_sesi_v3';

  /* ---------------- Default data ---------------- */

  var GARAPAN_AWAL = [
    { id: 'g_minti', name: 'MINTI', price: 10000 },
    { id: 'g_ronce', name: 'RONCE', price: 2000 },
    { id: 'g_keris', name: 'KERIS', price: 2500, isSetEnabled: true, itemsPerSet: 10, pricePerSet: 25000 },
    { id: 'g_blendok', name: 'BLENDOK', price: 5000 }
  ];

  var AKUN_AWAL = [
    { id: 'u_davino', name: 'Davino Alima', role: 'owner' }
  ];

  /* ---------- PIN mitra: PBKDF2 + lockout ----------
     PIN tidak pernah disimpan/ditampilkan plaintext. Mitra baru dan
     reset PIN mendapat PIN sementara acak yang ditampilkan SEKALI ke
     owner untuk disampaikan sendiri; sesudah mitra ganti PIN, akun
     aktif. 5x salah kunci 5 menit, 10x kunci 15 menit. */
  var PIN_ITER = 310000;
  var PIN_LEMAH = { '0000':1,'1111':1,'2222':1,'3333':1,'4444':1,'5555':1,'6666':1,'7777':1,'8888':1,'9999':1,'1234':1,'4321':1,'0123':1,'3210':1 };
  function hexDari(bytes){var o='';for(var i=0;i<bytes.length;i++)o+=('0'+bytes[i].toString(16)).slice(-2);return o;}
  function saltBaru(){var a=new Uint8Array(16);w.crypto.getRandomValues(a);return hexDari(a);}
  function pinSementara(){
    var a=new Uint8Array(2), pin;
    do { w.crypto.getRandomValues(a); pin=String(1000+(((a[0]<<8)|a[1])%9000)); } while (PIN_LEMAH[pin]);
    return pin;
  }
  function hashPinMitra(salt, pin){
    if(!(w.crypto&&w.crypto.subtle)) return Promise.reject(new Error('crypto-tidak-tersedia'));
    return w.crypto.subtle.importKey('raw',new w.TextEncoder().encode('ronce-pin::'+String(pin)),'PBKDF2',false,['deriveBits'])
      .then(function(k){return w.crypto.subtle.deriveBits({name:'PBKDF2',salt:new w.TextEncoder().encode(String(salt)),iterations:PIN_ITER,hash:'SHA-256'},k,256);})
      .then(function(b){return 'pbkdf2:'+PIN_ITER+':'+hexDari(new Uint8Array(b));});
  }
  function pasangPin(u, pin){
    var salt=saltBaru();
    return hashPinMitra(salt,pin).then(function(h){
      u.pinSalt=salt; u.pinHash=h; delete u.pin;
      u.gagalPin=0; u.kunciSampai=0; u._u=new Date().toISOString();
    });
  }
  function verifikasiPinMitra(u, pin){
    if(!u||!u.pinSalt||!u.pinHash) return Promise.resolve(false);
    return hashPinMitra(u.pinSalt,pin).then(function(h){
      if(h.length!==String(u.pinHash).length) return false;
      var d=0; for(var i=0;i<h.length;i++) d|=(h.charCodeAt(i)^String(u.pinHash).charCodeAt(i));
      return d===0;
    }).catch(function(){return false;});
  }
  /* Migrasi user lama: owner PIN dibuang (AppLock satu pintu);
     mitra PIN plaintext di-hash; PIN default lemah diganti hash
     acak tak dikenal + belum aktif, owner wajib Reset PIN. */
  var _migrasiPinJalan=false;
  function migrasiPin(){
    if(_migrasiPinJalan||!Array.isArray(data.users)) return;
    var kerja=[];
    data.users.forEach(function(u){
      if(!u) return;
      if(u.role==='owner'){ if(u.pin!==undefined){delete u.pin;u._u=new Date().toISOString();kerja.push(Promise.resolve());} return; }
      if(u.pin!==undefined){
        var lama=String(u.pin); delete u.pin;
        if(PIN_LEMAH[lama]){ u.aktif=false; kerja.push(pasangPin(u,pinSementara())); }
        else kerja.push(pasangPin(u,lama));
      }
    });
    if(!kerja.length) return;
    _migrasiPinJalan=true;
    Promise.all(kerja).then(function(){_migrasiPinJalan=false;simpan();})
      .catch(function(){_migrasiPinJalan=false;});
  }

  /* ---------------- State ---------------- */

  var data = {
    services: null,
    users: null,
    jobs: [],
    transactions: [],
    tasks: [],
    paymentRequests: [],
    bonRequests: [],
    jobRequests: [],
    centralBalance: 0,
    log: [],
    bon: { total: 0, remaining: 0, history: [] },
    deposit: { saldo: 0, riwayat: [] },
    /* Sinkronisasi antar perangkat: stempel waktu dokumen + tombstone
       supaya item yang dihapus tidak "hidup lagi" saat digabung. */
    updatedAt: '',
    _vClean2026: true,
    hapus: { users: [], tasks: [], services: [] }
  };

  var sesi = null;
  var layar = 'pilih'; // pilih | pin | app
  var tabAktif = 'input';
  var filter = 'unpaid'; // unpaid (Belum Lunas) | paid (Sudah Lunas)
  var selectedMonth = -1;
  var pinTempu = '';
  var pesanPin = '';
  var pilihPin = null;
  /* Garapan selesai yang diceklis mitra untuk diajukan pelunasannya. */
  var terpilih = {};
  /* Tampungan sementara garapan sebelum dikirim ke mitra. */
  var draftJobs = [];
  /* Jumlah terakhir yang dipakai. Field #rjQty ikut terkosong setelah garapan
     masuk tampungan, jadi tanpa ini tombol "Pribadi" SELALU gagal dengan
     "Jumlah minimal 1" — itu keluhan Alima. */
  var qtyTerakhir = 1;
  /* Mitra yang dipilih owner di tab Kasbon (untuk catat BON langsung). */
  var kasbonMitraPick = '';

  /* ---------------- Utils ---------------- */

  function $(s) { return w.document.querySelector(s); }
  function esc(t) {
    return String(t === undefined || t === null ? '' : t)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function num(v) {
    var s = String(v === undefined || v === null ? '' : v).replace(/[^0-9-]/g, '');
    var n = parseInt(s, 10);
    return isNaN(n) ? 0 : n;
  }
  function uid() {
    return Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
  }
  function hariIni() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function formatIDR(n) {
    return num(n).toLocaleString('id-ID');
  }
  function formatTanggal(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    var bulan = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
    return d.getDate() + ' ' + bulan[d.getMonth()] + ' ' + d.getFullYear();
  }
  function jam(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /* ---------------- Storage ---------------- */

  function muat() {
    try {
      var d = JSON.parse(w.localStorage.getItem(KUNCI) || 'null');
      if (d && typeof d === 'object') {
        // Jaga agar flag lama _vClean2026 selalu true supaya klien cache lama
        // tidak pernah menghapus data tasks/jobs/riwayat lagi.
        if (!d._vClean2026) {
          d._vClean2026 = true;
          try { w.localStorage.setItem(KUNCI, JSON.stringify(d)); } catch (e) {}
        }
        for (var k in data) if (d[k] !== undefined) data[k] = d[k];
      }
      data._vClean2026 = true;
    } catch (e) {}
    if (!Array.isArray(data.services) || !data.services.length) {
      data.services = GARAPAN_AWAL.map(function (g) { return JSON.parse(JSON.stringify(g)); });
    }
    if (!Array.isArray(data.users) || !data.users.length) {
      data.users = AKUN_AWAL.map(function (u) { return JSON.parse(JSON.stringify(u)); });
    }
    ['jobs','transactions','tasks','paymentRequests','jobRequests','log'].forEach(function (k) {
      if (!Array.isArray(data[k])) data[k] = [];
    });
    if (!data.bon || typeof data.bon !== 'object') data.bon = { total: 0, remaining: 0, history: [] };
    if (!Array.isArray(data.bon.history)) data.bon.history = [];
    if (!data.deposit || typeof data.deposit !== 'object') data.deposit = { saldo: 0, riwayat: [] };
    if (typeof data.deposit.saldo !== 'number') data.deposit.saldo = num(data.deposit.saldo);
    if (!Array.isArray(data.deposit.riwayat)) data.deposit.riwayat = [];
    if (typeof data.centralBalance !== 'number') data.centralBalance = 0;
    if (typeof data.updatedAt !== 'string') data.updatedAt = '';
    if (!data.hapus || typeof data.hapus !== 'object') data.hapus = { users: [], tasks: [], services: [] };
    ['users','tasks','services'].forEach(function (k) {
      if (!Array.isArray(data.hapus[k])) data.hapus[k] = [];
    });
    /* Migrasi: user lama belum punya field `aktif`/`wa`. Mitra yang sudah
       punya PIN sendiri (bukan 0000) dianggap sudah aktif. */
    data.users.forEach(function (u) {
      if (u.wa === undefined) u.wa = '';
      if (u.role === 'owner') { u.aktif = true; return; }
      if (u.aktif === undefined) u.aktif = !!(u.pinHash || (u.pin && !PIN_LEMAH[String(u.pin)]));
    });
    migrasiPin();
  }

  function simpan() {
    data._vClean2026 = true;
    data.updatedAt = new Date().toISOString();
    try { w.localStorage.setItem(KUNCI, JSON.stringify(data)); } catch (e) {}
    /* Dorong ke server supaya perangkat lain (HP mitra) ikut dapat. */
    try { if (w.RonceSync && w.RonceSync.kirim) w.RonceSync.kirim(); } catch (e) {}
  }

  function catat(teks) {
    data.log.unshift({ teks: teks, waktu: new Date().toISOString() });
    if (data.log.length > 300) data.log.length = 300;
  }

  /* ---------------- Pricing ---------------- */

  function hargaPerSet(s) {
    if (!s) return 0;
    if (s.isSetEnabled) return num(s.pricePerSet || (num(s.price) * (num(s.itemsPerSet) || 10)));
    return num(s.price);
  }
  function feeOtomatis(serviceId, qty) {
    var s = cariGarapan(serviceId), q = num(qty);
    if (!s || q <= 0) return 0;
    if (s.isSetEnabled) return Math.round(q * hargaPerSet(s));
    return Math.round(q * num(s.price));
  }
  function cariGarapan(id) {
    for (var i = 0; i < data.services.length; i++) if (data.services[i].id === id) return data.services[i];
    return null;
  }
  function namaGarapan(id) { var s = cariGarapan(id); return s ? s.name : 'Hapus'; }
  function cariMitra(id) {
    for (var i = 0; i < data.users.length; i++) if (data.users[i].id === id) return data.users[i];
    return null;
  }

  /* ---------------- Akses Mitra ----------------
     Mitra (role 'mitra') hanya melihat datanya sendiri dan tidak boleh
     masuk tab Setting. Owner (Davino) melihat semuanya. */
  var mitraDariLink = null;

  function adalahOwner() { return !!(sesi && sesi.role === 'owner'); }

  /* Baca ID mitra dari link akses (?m=ID) atau start_param Telegram.
     Dipakai untuk login otomatis: buka link -> langsung PIN pad mitra itu. */
  function idMitraDariSumber() {
    try {
      var sp = (w.TG && TG.wa && TG.wa.initDataUnsafe) ? TG.wa.initDataUnsafe.start_param : null;
      if (sp) { var v = String(sp).replace(/^mitra_/, ''); if (v) return v; }
    } catch (e) {}
    try {
      var m = new URLSearchParams(w.location.search).get('m');
      if (m) return m;
    } catch (e) {}
    return null;
  }

  function linkMitra(u) {
    try { return (w.ALIMA_BASE_URL || (w.location.origin + w.location.pathname)) + '?m=' + encodeURIComponent(u.id); }
    catch (e) { return '?m=' + u.id; }
  }

  /* Nomor WA Indonesia (08xx / 8xx) -> format internasional 62xx untuk wa.me */
  function waInternasional(wa) {
    var s = String(wa || '').replace(/\D/g, '');
    if (!s) return '';
    if (s.charAt(0) === '0') s = '62' + s.slice(1);
    else if (s.charAt(0) === '8') s = '62' + s;
    return s;
  }

  /* Buka WhatsApp berisi link akses mitra + instruksi ganti PIN. */
  function kirimLinkWa(u) {
    if (!u) return;
    var link = linkMitra(u);
    var NL = String.fromCharCode(10);
    var pesan = [
      'Hai ' + u.name + ',',
      'ini adalah link akses Garapan kamu:',
      link,
      '',
      'Klik link diatas 👆👆👆',
      'Lalu masuk menggunakan PIN sementara yang kukirim terpisah,',
      'Setelah masuk ubah PIN itu untuk aktivasi ya,',
      'terimakasih dan selamat bertugas semoga berkah🤲😊👍'
    ].join(NL);
    var wa = waInternasional(u.wa);
    if (!wa) { w.App.toast('Isi No. WA dulu supaya link bisa dikirim'); return; }
    try {
      w.open('https://wa.me/' + wa + '?text=' + encodeURIComponent(pesan), '_blank');
      w.App.toast('Membuka WhatsApp untuk ' + u.name);
    } catch (e) { w.App.toast('Link: ' + link); }
  }

  function salinLink(id) {
    var u = cariMitra(id);
    if (!u) return;
    var link = linkMitra(u);
    var ok = function () { w.App.toast('Link tersalin — kirim ke ' + u.name); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(ok, function () { salinLinkFallback(link); });
        return;
      }
    } catch (e) {}
    salinLinkFallback(link);
  }

  function salinLinkFallback(link) {
    try {
      var ta = w.document.createElement('textarea');
      ta.value = link; ta.style.position = 'fixed'; ta.style.opacity = '0';
      w.document.body.appendChild(ta); ta.select();
      try { w.document.execCommand('copy'); w.App.toast('Link tersalin'); }
      catch (e) { w.App.toast('Link: ' + link, 5000); }
      w.document.body.removeChild(ta);
    } catch (e) { w.App.toast('Link: ' + link, 5000); }
  }

  /* ---------------- Saldo mitra ---------------- */

  /* Komisi mitra = jasa pekerjaan lama (data.jobs) + garapan yang sudah
     SELESAI (data.tasks). Input Garapan sekarang mengirim TUGAS, jadi tanpa
     ini komisi mitra tidak pernah bertambah. */
  function komisiMitra(id) {
    var k = 0, i;
    for (i = 0; i < data.jobs.length; i++) if (data.jobs[i].employeeId === id) k += num(data.jobs[i].deliveryFee);
    for (i = 0; i < data.tasks.length; i++) {
      var t = data.tasks[i];
      if (t.employeeId === id && t.status === 'completed') k += num(t.deliveryFee);
    }
    return k;
  }
  function saldoMitra(id) {
    var keluar = 0, i;
    for (i = 0; i < data.transactions.length; i++) {
      var t = data.transactions[i];
      if (t.employeeId !== id) continue;
      /* 'bon' = kasbon yang diambil mitra (uang muka dari komisi). */
      if (t.type === 'pelunasan' || t.type === 'penarikan' || t.type === 'bon') keluar += num(t.amount);
    }
    return komisiMitra(id) - keluar;
  }
  function mintaKonfirmasi(pesan, cb) {
    if (w.TG && typeof w.TG.confirm === 'function') {
      w.TG.confirm(pesan, function (ok) {
        if (ok) cb();
      });
    } else if (confirm(pesan)) {
      cb();
    }
  }

  function totalKomisiSemua() {
    var t = 0, i;
    for (i = 0; i < data.tasks.length; i++) {
      var tk = data.tasks[i];
      if (tk.pribadi) continue;
      if (tk.status === 'completed' && dalamPeriode(tk.date || tk.createdAt)) {
        if (!selectedMitraFilter || tk.employeeId === selectedMitraFilter) {
          t += num(tk.deliveryFee);
        }
      }
    }
    if (data.jobs && data.jobs.length) {
      for (i = 0; i < data.jobs.length; i++) {
        var jb = data.jobs[i];
        if (dalamPeriode(jb.date || jb.createdAt)) {
          if (!selectedMitraFilter || jb.employeeId === selectedMitraFilter) {
            t += num(jb.deliveryFee);
          }
        }
      }
    }
    return t;
  }
  function rekapMitra() {
    var peta = {}, urutan = [], i, k;
    var sumber = [data.jobs, data.transactions, data.tasks];
    for (i = 0; i < sumber.length; i++) for (k = 0; k < sumber[i].length; k++) {
      var m = sumber[i][k].employeeId;
      if (m && !peta[m]) { peta[m] = 1; urutan.push(m); }
    }
    var hasil = [];
    for (i = 0; i < urutan.length; i++) {
      var id = urutan[i], kerjaan = 0, komisi = 0;
      for (k = 0; k < data.jobs.length; k++) if (data.jobs[k].employeeId === id) kerjaan++;
      for (k = 0; k < data.tasks.length; k++) if (data.tasks[k].employeeId === id && data.tasks[k].status === 'completed') kerjaan++;
      komisi = komisiMitra(id);
      var u = cariMitra(id);
      hasil.push({ id: id, nama: u ? u.name : id, kerjaan: kerjaan, komisi: komisi, saldo: saldoMitra(id) });
    }
    hasil.sort(function (a, b) { return b.saldo - a.saldo; });
    return hasil;
  }

  /* ---------------- BON (Kasbon Mitra) ----------------
     BON = pinjaman dari owner ke mitra. Max 500rb.
     Pelunasan: via jasa garapan (potong komisi) atau cash. */
  var BON_MAX = 500000;

  function bonInfo(mitraId) {
    var total = 0, lunas = 0, i;
    for (i = 0; i < data.transactions.length; i++) {
      var t = data.transactions[i];
      if (t.employeeId !== mitraId) continue;
      if (t.type === 'bon') total += num(t.amount);
      else if (t.type === 'bon_lunas') lunas += num(t.amount);
    }
    return { total: total, lunas: lunas, remaining: Math.max(0, total - lunas) };
  }

  /* Mitra MENGAJUKAN BON (tidak langsung dicatat) — owner yang menyetujui
     lewat tab Kasbon. Alur: ajukan -> diajukan -> disetujui/ditolak. */
  function ajukanBon(mitraId, amount) {
    var u = cariMitra(mitraId);
    if (!u) return;
    if (amount <= 0) { w.App.toast('Nominal tidak valid'); return; }
    var info = bonInfo(mitraId);
    var tertahan = (data.bonRequests || []).filter(function (r) {
      return r.employeeId === mitraId && r.status === 'diajukan';
    }).reduce(function (s, r) { return s + num(r.amount); }, 0);
    if (info.total + tertahan + amount > BON_MAX) {
      w.App.toast('Maksimal BON ' + formatIDR(BON_MAX));
      return;
    }
    data.bonRequests.push({
      id: uid(), employeeId: mitraId, employeeName: u.name,
      amount: amount, date: hariIni(), status: 'diajukan',
      createdAt: new Date().toISOString()
    });
    catat('Pengajuan BON ' + formatIDR(amount) + ' oleh ' + u.name);
    simpan();
    w.App.toast('Pengajuan BON terkirim ke owner');
  }

  /* Owner mencatat BON langsung (kasbon tunai diserahkan tanpa pengajuan). */
  function catatBonLangsung(mitraId, amount) {
    var u = cariMitra(mitraId);
    if (!u) return;
    if (amount <= 0) { w.App.toast('Nominal tidak valid'); return; }
    var info = bonInfo(mitraId);
    if (info.total + amount > BON_MAX) {
      w.App.toast('Maksimal BON ' + formatIDR(BON_MAX));
      return;
    }
    data.transactions.push({
      id: uid(), employeeId: mitraId, type: 'bon', amount: amount,
      date: hariIni(), note: 'BON dicatat owner', createdAt: new Date().toISOString()
    });
    catat('BON ' + formatIDR(amount) + ' dicatat untuk ' + u.name);
    simpan();
    w.App.toast('BON ' + formatIDR(amount) + ' dicatat');
  }

  function cariBonReq(id) {
    var arr = data.bonRequests || [];
    for (var i = 0; i < arr.length; i++) { if (arr[i].id === id) return arr[i]; }
    return null;
  }

  /* Owner MENYETUJUI pengajuan BON -> baru dicatat sebagai transaksi 'bon'. */
  function setujuiBon(id) {
    if (!adalahOwner()) return;
    var r = cariBonReq(id);
    if (!r || r.status !== 'diajukan') return;
    var info = bonInfo(r.employeeId);
    if (info.total + num(r.amount) > BON_MAX) {
      w.App.toast('Melebihi batas BON ' + formatIDR(BON_MAX));
      return;
    }
    data.transactions.push({
      id: uid(), employeeId: r.employeeId, type: 'bon', amount: num(r.amount),
      date: hariIni(), note: 'BON disetujui owner', createdAt: new Date().toISOString()
    });
    r.status = 'disetujui';
    r._u = new Date().toISOString();
    catat('BON ' + formatIDR(r.amount) + ' disetujui untuk ' + r.employeeName);
    simpan();
    w.App.toast('BON ' + formatIDR(r.amount) + ' disetujui');
    renderKasbon();
  }

  function tolakBon(id) {
    if (!adalahOwner()) return;
    var r = cariBonReq(id);
    if (!r || r.status !== 'diajukan') return;
    r.status = 'ditolak';
    r._u = new Date().toISOString();
    catat('Pengajuan BON ' + formatIDR(r.amount) + ' ditolak (' + r.employeeName + ')');
    simpan();
    w.App.toast('Pengajuan BON ditolak');
    renderKasbon();
  }

  /* Nominal BON di input dalam kartu BON tempat tombol itu berada. */
  function nomorBonDari(btn) {
    var root = btn.closest('#ronceBonMitra') || btn.closest('#ronceBonSection');
    var inp = root ? root.querySelector('.bon-amt') : null;
    return num(inp ? inp.value : '');
  }

  /* Kartu BON (kasbon mitra).
     MITRA: ajukan BON (menunggu persetujuan owner).
     OWNER: catat BON langsung untuk mitra terpilih. */
  function renderBon(mitraId, isMitra) {
    var el = isMitra ? $('#ronceBonMitra') : $('#ronceBonSection');
    if (!el) return;
    if (!mitraId) { el.innerHTML = '<div class="empty">Pilih mitra untuk melihat BON.</div>'; return; }
    var info = bonInfo(mitraId);
    var u = cariMitra(mitraId);
    var h = '<div class="card"><div class="list-head tight"><strong>BON (Kasbon)</strong></div>'
      + '<div class="item"><div class="item-body"><div class="item-title">' + esc(u ? u.name : '') + '</div>'
      + '<div class="item-sub"><span>Sisa BON <b>' + formatIDR(info.remaining) + '</b></span>'
      + '<span>Maks ' + formatIDR(BON_MAX) + '</span></div></div></div>'
      + '<div class="mitra-add"><input type="number" class="bon-amt" placeholder="Nominal BON">'
      + '<button class="btn primary" data-bon-ajukan="' + esc(mitraId) + '">'
      + (isMitra ? 'Ajukan BON' : 'Catat BON') + '</button></div>'
      + '</div>';

    var hist = [];
    for (var i = 0; i < data.transactions.length; i++) {
      var t = data.transactions[i];
      if (t.employeeId === mitraId && (t.type === 'bon' || t.type === 'bon_lunas')) hist.push(t);
    }
    if (hist.length) {
      h += '<div class="mt-head"><strong>RIWAYAT BON</strong></div>';
      hist.slice().reverse().forEach(function (t) {
        var ambil = t.type === 'bon';
        h += '<div class="mt-pay ' + (ambil ? 'wait' : 'ok') + '">'
          + '<div class="mt-pay-l"><b>' + (ambil ? 'BON' : 'LUNAS BON') + ' ' + formatIDR(t.amount) + '</b>'
          + '<span>' + formatTanggal(t.date) + (t.note ? ' &middot; ' + esc(t.note) : '') + '</span></div>'
          + '<span class="mt-tag ' + (ambil ? 'tunggu' : 'done') + '">' + (ambil ? 'BON' : 'LUNAS') + '</span></div>';
      });
    }

    /* Riwayat pengajuan BON mitra ini. */
    var reqs = (data.bonRequests || []).filter(function (r) { return r.employeeId === mitraId; });
    if (reqs.length) {
      h += '<div class="mt-head"><strong>PENGAJUAN BON</strong></div>';
      reqs.slice().reverse().forEach(function (r) {
        var st = r.status;
        var tag = st === 'disetujui' ? '<span class="mt-tag done">DISETUJUI</span>'
          : st === 'ditolak' ? '<span class="mt-tag">DITOLAK</span>'
          : '<span class="mt-tag tunggu">MENUNGGU</span>';
        h += '<div class="mt-pay ' + (st === 'disetujui' ? 'ok' : 'wait') + '">'
          + '<div class="mt-pay-l"><b>Pengajuan ' + formatIDR(r.amount) + '</b>'
          + '<span>' + formatTanggal(r.date) + '</span></div>' + tag + '</div>';
      });
    }
    el.innerHTML = h;
  }

  /* ---------------- Periode filter ---------------- */

  var BULAN = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
  function dalamPeriode(iso) {
    if (!iso) return true;
    var str = String(iso).slice(0, 10);
    var now = new Date();
    var yr = now.getFullYear();
    var mo = String(now.getMonth() + 1);
    if (mo.length < 2) mo = '0' + mo;
    var da = String(now.getDate());
    if (da.length < 2) da = '0' + da;
    var todayStr = yr + '-' + mo + '-' + da;
    var thisMonthStr = yr + '-' + mo;

    var parts = str.split('-');
    if (parts.length >= 2 && parts[0].length === 4) {
      if (filter === 'today') return str === todayStr;
      if (filter === 'month' || !filter) return (parts[0] + '-' + parts[1]) === thisMonthStr;
      return true;
    }

    var d = new Date(iso);
    if (isNaN(d.getTime())) return true;
    if (filter === 'today') return d.getFullYear() === yr && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (filter === 'month' || !filter) return d.getFullYear() === yr && d.getMonth() === now.getMonth();
    return true;
  }

  /* Pelunasan/cicil manual dari owner DIHAPUS — pembayaran mitra mengalir
     lewat pengajuan (payment request) + BON di tab Rekap. */

  /* ---------------- Option builders ---------------- */

  /* hanyaAktif = true: hanya mitra yang aktif yang muncul.
     Owner disertakan agar garapan ronce bisa dialokasikan langsung ke owner. */
  function optsMitra(hanyaAktif) {
    var pil = ($('#rjMitra') || {}).value || '';
    var h = '<option value="">-- Pilih Mitra --</option>', i;
    for (i = 0; i < data.users.length; i++) {
      var u = data.users[i];
      if (hanyaAktif && !u.aktif && u.role !== 'owner') continue;
      var isOwner = (u.role === 'owner');
      var label = isOwner ? (esc(u.name) + ' (Owner)') : (esc(u.name) + (u.aktif ? '' : ' (belum aktif)'));
      h += '<option value="' + esc(u.id) + '"' + (pil === u.id ? ' selected' : '') + '>' + label + '</option>';
    }
    return h;
  }
  /* Pilihan yang sedang terpilih HARUS bertahan saat daftar opsi digambar
     ulang — tanpa ini dropdown mitra & garapan diam-diam kembali ke
     "-- Pilih --" setiap render, sehingga input berikutnya gagal. */
  function optsGarapan() {
    var pil = ($('#rjGarapan') || {}).value || '';
    var h = '<option value="">-- Pilih Garapan --</option>', i;
    for (i = 0; i < data.services.length; i++) {
      var g = data.services[i];
      var harga = g.isSetEnabled ? hargaPerSet(g) : num(g.price);
      h += '<option value="' + esc(g.id) + '"' + (pil === g.id ? ' selected' : '') + '>' + esc(g.name) + ' (' + formatIDR(harga) + ')' + (g.isSetEnabled ? ' / Set' : '') + '</option>';
    }
    return h;
  }

  /* ---------------- Login / PIN ---------------- */

  function renderLogin() {
    var list = $('#ronceUserList');
    if (!list) return;
    /* Link akses per-mitra: buka link -> langsung PIN pad mitra itu,
       tanpa harus memilih dari daftar. */
    if (mitraDariLink) {
      var u = cariMitra(mitraDariLink);
      if (u) { pilihPin = u; layar = 'pin'; renderPin(); return; }
      /* Akun belum ketemu — biasanya karena data mitra belum tersinkron ke
         perangkat ini (HP mitra masih baru). Tampilkan status menunggu,
         JANGAN lempar mitra ke daftar akun Project Nava. */
      list.innerHTML = '<div class="empty"><b>Menghubungkan ke akun mitra…</b>'
        + 'Sedang menyinkronkan data dari server. Tunggu sebentar ya.</div>';
      if (!renderLogin._t) {
        renderLogin._t = w.setTimeout(function () {
          renderLogin._t = null;
          if (!mitraDariLink || cariMitra(mitraDariLink)) return;
          var l2 = $('#ronceUserList');
          if (l2) {
            l2.innerHTML = '<div class="empty"><b>Akun mitra belum tersedia</b>'
              + 'Data belum tersinkron ke perangkat ini. Pastikan perangkat terhubung internet, '
              + 'lalu minta owner membuka aplikasi sebentar supaya data terkirim.</div>';
          }
        }, 10000);
      }
      return;
    }
    var h = '';
    for (var i = 0; i < data.users.length; i++) {
      var u = data.users[i];
      h += '<button class="btn ghost block" data-ruser="' + esc(u.id) + '" style="text-align:left;padding:12px 14px">'
        + '<span style="display:inline-flex;width:32px;height:32px;border-radius:50%;background:var(--tap);place-items:center;margin-right:10px;font-weight:700;font-size:13px;vertical-align:middle">'
        + esc(u.name.slice(0,2).toUpperCase()) + '</span>'
        + '<span style="vertical-align:middle"><b>' + esc(u.name) + '</b> <span class="muted" style="font-size:12px">(' + esc(u.role) + ')</span></span></button>';
    }
    list.innerHTML = h;
  }

  function pilihUser(id) {
    pilihPin = cariMitra(id);
    if (!pilihPin) return;
    if (pilihPin.role === 'owner') {
      if (!(w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function')) {
        if (w.App && w.App.toast) w.App.toast('Aktifkan PIN aplikasi dulu (Lainnya > Keamanan) untuk masuk sebagai owner.');
        return;
      }
      var targetOwner = pilihPin;
      w.AppLock.verifyOwner({
        title: 'Login Owner Ronce',
        subtitle: 'Masukkan PIN login atau sentuh sidik jari'
      }).then(function (res) {
        if (!res || !res.ok) return;
        sesi = targetOwner;
        try { w.localStorage.setItem(KUNCI_SESI, sesi.id); } catch (e) {}
        pinTempu = ''; pesanPin = '';
        layar = 'app';
        showApp();
      });
      return;
    }
    pinTempu = ''; pesanPin = '';
    layar = 'pin';
    renderPin();
  }

  function renderPin() {
    var u = pilihPin || {};
    var avatar = $('#roncePinAvatar'), name = $('#roncePinName'), role = $('#roncePinRole');
    if (avatar) avatar.textContent = String(u.name || '?').slice(0, 2).toUpperCase();
    if (name) name.textContent = u.name || '';
    if (role) role.textContent = u.role || '';
    updatePinDots();
    var err = $('#roncePinError'); if (err) err.textContent = pesanPin;
    $('#ronceLogin').style.display = '';
    $('#ronceUserList').parentElement.style.display = 'none';
    $('#roncePinPad').hidden = false;
  }

  function updatePinDots() {
    var dots = document.querySelectorAll('.ronce-pin-dot');
    dots.forEach(function (d, i) {
      d.style.width = '14px'; d.style.height = '14px'; d.style.borderRadius = '50%';
      d.style.background = i < pinTempu.length ? 'var(--accent)' : 'var(--line)';
      d.style.display = 'inline-block';
    });
  }

  function ketikPin(k) {
    if (k === 'clear') { pinTempu = ''; pesanPin = ''; updatePinDots(); return; }
    if (k === 'del') { pinTempu = pinTempu.slice(0, -1); updatePinDots(); return; }
    var u = pilihPin;
    if (u && u.kunciSampai && u.kunciSampai > Date.now()) {
      pesanPin = 'Terlalu banyak PIN salah. Coba lagi ' +
        Math.ceil((u.kunciSampai - Date.now()) / 60000) + ' menit lagi.';
      pinTempu = ''; updatePinDots();
      var e0 = $('#roncePinError'); if (e0) e0.textContent = pesanPin;
      return;
    }
    pinTempu += k;
    if (pinTempu.length > 4) pinTempu = pinTempu.slice(-4);
    updatePinDots();
    if (pinTempu.length === 4) {
      var pin = pinTempu; pinTempu = '';
      verifikasiPinMitra(u, pin).then(function (ok) {
        if (ok) {
          u.gagalPin = 0; u.kunciSampai = 0;
          sesi = u;
          try { w.localStorage.setItem(KUNCI_SESI, sesi.id); } catch (e) {}
          pesanPin = ''; layar = 'app'; showApp();
        } else {
          u.gagalPin = (u.gagalPin || 0) + 1;
          if (u.gagalPin >= 10) u.kunciSampai = Date.now() + 15 * 60000;
          else if (u.gagalPin >= 5) u.kunciSampai = Date.now() + 5 * 60000;
          u._u = new Date().toISOString(); simpan();
          pesanPin = u.kunciSampai > Date.now()
            ? 'Terlalu banyak PIN salah. Terkunci ' + Math.ceil((u.kunciSampai - Date.now()) / 60000) + ' menit.'
            : 'PIN salah, coba lagi.';
          updatePinDots();
          var e1 = $('#roncePinError'); if (e1) e1.textContent = pesanPin;
        }
      });
    }
  }

  function showApp() {
    $('#ronceLogin').style.display = 'none';
    $('#ronceApp').hidden = false;
    renderMainTab();
  }

  function showLogin() {
    layar = 'pilih';
    sesi = null;
    /* Setelah logout, reset pilihan dari link supaya daftar akun tampil
       penuh lagi — kalau tidak, owner tidak bisa masuk dan malah "terkunci"
       di PIN pad mitra yang barusan keluar. */
    mitraDariLink = null;
    try { w.localStorage.removeItem(KUNCI_SESI); } catch (e) {}
    $('#ronceApp').hidden = true;
    $('#ronceLogin').style.display = '';
    $('#ronceUserList').parentElement.style.display = '';
    $('#roncePinPad').hidden = true;
    renderLogin();
  }

  function logout() {
    showLogin();
  }

  /* ---------------- Main Tab rendering (Kalkulator: Ronce | Servis HP | Riasan) ---------------- */

  var mainTabAktif = 'ronce';

  function renderMainTab() {
    if (!sesi) { showLogin(); return; }
    var own = adalahOwner();
    if (!own) mainTabAktif = 'ronce';

    var bar = $('#kalkMainTabs');
    if (bar) {
      bar.style.display = own ? '' : 'none';
      bar.querySelectorAll('.seg-btn').forEach(function (b) {
        b.classList.toggle('active', b.dataset.ktab === mainTabAktif);
      });
    }

    var rTabs = $('#ronceTabs');
    if (rTabs) {
      rTabs.style.display = (mainTabAktif === 'ronce') ? '' : 'none';
    }

    var ronceApp = $('#ronceApp');
    var paneRonce = $('#kalkPane-ronce');
    var paneServis = $('#ronceTab-servis');
    var paneRiasan = $('#kalkPane-riasan');

    if (paneServis && ronceApp && paneServis.parentElement !== ronceApp) {
      if (paneRonce && paneRonce.parentNode === ronceApp) {
        ronceApp.insertBefore(paneServis, paneRonce.nextSibling);
      } else {
        ronceApp.appendChild(paneServis);
      }
    }

    if (paneRonce) paneRonce.hidden = (mainTabAktif !== 'ronce');
    if (paneServis) paneServis.hidden = (mainTabAktif !== 'servis');
    if (paneRiasan) paneRiasan.hidden = (mainTabAktif !== 'riasan');

    if (mainTabAktif === 'ronce') {
      renderTab();
    } else if (mainTabAktif === 'servis') {
      renderServis();
    }
  }

  /* ---------------- Tab rendering (Ronce: Input | Rekap | Setting) ---------------- */

  function renderTab() {
    if (!sesi) { showLogin(); return; }
    var own = adalahOwner();
    /* Normalisasi tabAktif DULU, sebelum tombol di-highlight — kalau tidak,
       tombol lama tetap tampak aktif padahal isinya sudah tab lain. */
    if (!own) {
      if (tabAktif === 'input' || tabAktif === 'servis' || tabAktif === 'kasbon') tabAktif = 'tugas';
    } else if (tabAktif === 'tugas' || tabAktif === 'servis' || tabAktif === 'kasbon') {
      tabAktif = 'input';
    }
    var bar = $('#ronceTabs');
    if (bar) bar.style.display = (mainTabAktif === 'ronce') ? '' : 'none';
    document.querySelectorAll('#ronceTabs .seg-btn').forEach(function (b) {
      var t = b.dataset.rtab;
      /* Owner: Input | Rekap | Setting.
         Mitra: Dashboard | Rekap | Setting (fitur kasbon dihilangkan). */
      var show = own
        ? (t !== 'tugas' && t !== 'servis' && t !== 'kasbon')
        : (t === 'tugas' || t === 'rekap' || t === 'setting');
      b.style.display = show ? '' : 'none';
      if (t === 'tugas') b.textContent = 'Dashboard';
      b.classList.toggle('active', t === tabAktif);
    });
    /* SEMUA sub-tab dikelola di satu loop */
    var tabs = ['input','rekap','setting','tugas'];
    tabs.forEach(function (t) {
      var el = $('#ronceTab-' + t);
      if (el) el.hidden = (t !== tabAktif);
    });
    if (tabAktif === 'input') renderInput();
    else if (tabAktif === 'tugas') renderTugasMitra();
    else if (tabAktif === 'rekap') renderRekap();
    else renderSetting();
  }

  /* ---------------- Tab: Servis HP ----------------
     Kalkulator Servis HP kini hidup di dalam Kalkulator Ronce (menggantikan
     tab Log). Cukup gambar ulang daftar harganya; seluruh logika kalkulator
     ada di calc.js. */
  function renderServis() {
    if (w.CalcUI && w.CalcUI.renderList) w.CalcUI.renderList();
  }

  /* ---------------- Tab: Input & Request Garapan ---------------- */

  function renderOwnerJobRequests() {
    var card = $('#ownerJobReqCard');
    var list = $('#ownerJobReqList');
    var badge = $('#ownerReqCountBadge');
    var dot = $('#ownerReqDot');
    if (!card || !list) return;
    if (!adalahOwner()) { card.style.display = 'none'; return; }

    data.jobRequests = data.jobRequests || [];
    var reqs = data.jobRequests.slice();
    var pendingCount = reqs.filter(function (r) { return r.status === 'menunggu'; }).length;

    if (dot) dot.style.display = pendingCount > 0 ? 'inline-block' : 'none';
    if (badge) badge.textContent = pendingCount + ' Menunggu';

    if (!reqs.length) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';

    list.innerHTML = reqs.map(function (r) {
      var statusBadge = '';
      if (r.status === 'menunggu') {
        statusBadge = '<span class="tag wait">Menunggu Validasi</span>';
      } else if (r.status === 'belum_ada') {
        statusBadge = '<span class="tag danger" style="background:rgba(239,68,68,.18);color:#ef4444">Belum ada garapan</span>';
      } else if (r.status === 'proses') {
        statusBadge = '<span class="tag ok">Proses input garapan</span>';
      }

      return '<div class="item" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid var(--line);">'
        + '<div style="flex:1;min-width:0;">'
        +   '<div style="font-weight:700;font-size:13.5px;overflow-wrap:anywhere;">' + esc(r.mitraName) + '</div>'
        +   '<div style="font-size:11px;color:var(--text-2);margin-top:2px;">Status: ' + statusBadge + '</div>'
        + '</div>'
        + '<div class="owner-respon-wrap">'
        +   '<button type="button" class="mini-btn primary" data-btn-respon="' + esc(r.id) + '" style="display:flex;align-items:center;gap:4px;cursor:pointer;">'
        +     'Respon <span style="font-size:8px;">&#9660;</span>'
        +   '</button>'
        +   '<div class="dropdown-respon-menu" id="dropdown-req-' + esc(r.id) + '" style="display:none;">'
        +     '<button type="button" class="dropdown-opt-btn" data-set-respon="belum_ada" data-req-id="' + esc(r.id) + '">'
        +       '⚠️ Belum ada garapan'
        +     '</button>'
        +     '<button type="button" class="dropdown-opt-btn" data-set-respon="proses" data-req-id="' + esc(r.id) + '" style="border-top:1px solid var(--line);">'
        +       '✅ Proses input garapan'
        +     '</button>'
        +   '</div>'
        + '</div>'
        + '</div>';
    }).join('');
  }

  /* Cek apakah garapan (mitra maupun owner) sudah lunas */
  function isTaskLunas(t) {
    if (!t) return false;
    if (t.isLunas === true || t.lunas === true) return true;
    if (sudahLunas(t)) return true;
    return false;
  }

  /* ---------------- Modal Pelunasan & Checklist Pool (Revisi Khusus) ---------------- */
  var selectedPoolTaskIds = {};
  var poolFilter = 'all'; // 'all' | 'owner' | 'mitra'

  function bukaModalPelunasan(initialTaskId) {
    if (!adalahOwner()) {
      w.App.toast('Hanya owner yang dapat melunasi garapan');
      return;
    }

    var modal = $('#modalPelunasanRonce');
    if (!modal) return;

    selectedPoolTaskIds = {};
    poolFilter = 'all';

    // Jika dipanggil dari tombol 'Lunasi' pada satu garapan tertentu, otomatis centang garapan tersebut
    if (initialTaskId) {
      var tInit = cariTugas(initialTaskId);
      if (tInit && !isTaskLunas(tInit)) {
        selectedPoolTaskIds[initialTaskId] = true;
      }
    }

    // Update Saldo Deposit
    var saldo = (data.deposit && typeof data.deposit.saldo === 'number') ? data.deposit.saldo : 0;
    var sdEl = $('#mpSaldoDeposit'); if (sdEl) sdEl.textContent = formatIDR(saldo);

    // Reset filter chips
    document.querySelectorAll('#mpFilterChips .chip').forEach(function (c) {
      c.classList.toggle('on', c.dataset.mpfilter === 'all');
    });

    renderMpChecklist();
    kalkulasiPoolPelunasan();

    modal.classList.remove('hidden');
    modal.removeAttribute('aria-hidden');
  }

  function tutupModalPelunasan() {
    var modal = $('#modalPelunasanRonce');
    if (modal) {
      modal.classList.add('hidden');
      modal.setAttribute('aria-hidden', 'true');
    }
    selectedPoolTaskIds = {};
  }

  function renderMpChecklist() {
    var container = $('#mpChecklistContainer');
    if (!container) return;

    // Ambil semua task yang belum lunas
    var tasks = data.tasks.filter(function (t) {
      return !isTaskLunas(t);
    }).sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

    if (poolFilter === 'owner') {
      tasks = tasks.filter(function (t) { return !!t.pribadi; });
    } else if (poolFilter === 'mitra') {
      tasks = tasks.filter(function (t) { return !t.pribadi; });
    }

    if (!tasks.length) {
      container.innerHTML = '<div style="text-align:center;padding:24px 10px;color:var(--text-2);font-size:12px;">'
        + (poolFilter === 'all' ? '🎉 Semua garapan sudah lunas!' : 'Tidak ada garapan ' + poolFilter + ' yang belum lunas.')
        + '</div>';
      return;
    }

    var html = tasks.map(function (t) {
      var s = cariGarapan(t.serviceId);
      var set = s && s.isSetEnabled;
      var nama = esc(namaGarapan(t.serviceId)) + ' &times;' + t.quantity + (set ? ' Set' : ' pcs');
      var isOwner = !!t.pribadi;
      var pekerja = isOwner ? 'Owner' : (t.employeeName || 'Mitra');
      var badgePeran = isOwner
        ? '<span class="rekap-badge-peran owner" style="font-size:10px;padding:1px 6px;">OWNER</span>'
        : '<span class="rekap-badge-peran mitra" style="font-size:10px;padding:1px 6px;">' + esc(pekerja) + '</span>';
      var tgl = t.date ? formatTanggal(t.date) : '-';
      var isSelected = !!selectedPoolTaskIds[t.id];

      return '<div class="mp-check-item' + (isSelected ? ' selected' : '') + '" data-mp-tid="' + esc(t.id) + '">'
        + '<input type="checkbox" class="mp-check-input" ' + (isSelected ? 'checked' : '') + ' data-mp-tid="' + esc(t.id) + '">'
        + '<div class="mp-check-info">'
        +   '<span class="mp-check-title">' + nama + '</span>'
        +   '<div class="mp-check-sub">' + badgePeran + '<span>📅 ' + tgl + '</span></div>'
        + '</div>'
        + '<strong class="mp-check-fee">' + formatIDR(t.deliveryFee) + '</strong>'
        + '</div>';
    }).join('');

    container.innerHTML = html;
  }

  function kalkulasiPoolPelunasan() {
    var selectedIds = Object.keys(selectedPoolTaskIds).filter(function (id) {
      return !!selectedPoolTaskIds[id];
    });

    var selectedTasks = [];
    selectedIds.forEach(function (id) {
      var t = cariTugas(id);
      if (t && !isTaskLunas(t)) selectedTasks.push(t);
    });

    var ownerTasks = selectedTasks.filter(function (t) { return !!t.pribadi; });
    var mitraTasks = selectedTasks.filter(function (t) { return !t.pribadi; });

    var totalOwner = ownerTasks.reduce(function (sum, t) { return sum + num(t.deliveryFee); }, 0);
    var totalMitra = mitraTasks.reduce(function (sum, t) { return sum + num(t.deliveryFee); }, 0);
    var totalBayar = totalOwner + totalMitra;

    var saldoDeposit = (data.deposit && typeof data.deposit.saldo === 'number') ? data.deposit.saldo : 0;

    // KETENTUAN REVISI KHUSUS:
    // Garapan owner wajib ter-cover saldo deposit.
    // Jika nilai deposit kurang / lebih kecil dari total pelunasan garapan Owner,
    // berikan peringatan dan TAHAN sampai deposit terpenuhi baru bisa lanjut pelunasan!
    var depositKurang = (ownerTasks.length > 0 && saldoDeposit < totalOwner);
    var kekuranganOwner = depositKurang ? (totalOwner - saldoDeposit) : 0;
    var potongDeposit = Math.min(saldoDeposit, totalOwner);
    var sisaDeposit = Math.max(0, saldoDeposit - totalOwner);

    // Update elemen DOM
    var cntEl = $('#mpPoolCount'); if (cntEl) cntEl.textContent = selectedTasks.length + ' Garapan';
    var tbEl = $('#mpTotalBayar'); if (tbEl) tbEl.textContent = formatIDR(totalBayar);

    var toEl = $('#mpTotalOwnerVal'); if (toEl) toEl.textContent = formatIDR(totalOwner);
    var pdEl = $('#mpBrdPotongDep'); if (pdEl) pdEl.textContent = '- ' + formatIDR(potongDeposit);
    var sdEl = $('#mpBrdSisaDep'); if (sdEl) sdEl.textContent = formatIDR(sisaDeposit);

    var rowOc = $('#mpRowOwnerCash');
    var ocEl = $('#mpOwnerCashVal');
    if (rowOc) {
      rowOc.style.display = kekuranganOwner > 0 ? 'flex' : 'none';
      if (ocEl) ocEl.textContent = '- ' + formatIDR(kekuranganOwner);
    }

    var secMitra = $('#mpMitraSection');
    var tmEl = $('#mpTotalMitraVal');
    if (secMitra) {
      secMitra.style.display = mitraTasks.length > 0 ? 'block' : 'none';
      if (tmEl) tmEl.textContent = formatIDR(totalMitra);
    }

    var rowCash = $('#mpRowTotalCash');
    if (rowCash) rowCash.style.display = 'none';

    // Banner Peringatan & Tahan Pelunasan
    var alertEl = $('#mpAlertDepositKurang');
    var alertMsg = $('#mpAlertDepositKurangMsg');
    var btnKonf = $('#mpBtnKonfirmasi');

    if (depositKurang) {
      if (alertEl) alertEl.style.display = 'block';
      if (alertMsg) {
        alertMsg.innerHTML = 'Nilai deposit saat ini: <b>' + formatIDR(saldoDeposit) + '</b><br>'
          + 'Total pelunasan garapan Owner: <b>' + formatIDR(totalOwner) + '</b><br>'
          + '<span style="color:#ef4444;font-weight:750;">Kekurangan: ' + formatIDR(kekuranganOwner) + '</span>.<br>'
          + 'Pelunasan garapan ditahan sampai saldo deposit terpenuhi.';
      }
      if (btnKonf) {
        btnKonf.disabled = true;
        btnKonf.style.opacity = '0.6';
        btnKonf.style.cursor = 'not-allowed';
        btnKonf.textContent = '⛔ Tahan: Deposit Kurang ' + formatIDR(kekuranganOwner);
      }
    } else {
      if (alertEl) alertEl.style.display = 'none';
      if (btnKonf) {
        if (selectedTasks.length > 0) {
          btnKonf.disabled = false;
          btnKonf.style.opacity = '1';
          btnKonf.style.cursor = 'pointer';
          btnKonf.textContent = 'Konfirmasi Lunasi (' + selectedTasks.length + ' Garapan · ' + formatIDR(totalBayar) + ')';
        } else {
          btnKonf.disabled = true;
          btnKonf.style.opacity = '0.6';
          btnKonf.style.cursor = 'not-allowed';
          btnKonf.textContent = 'Pilih Garapan Dulu';
        }
      }
    }
  }

  function konfirmasiPelunasan() {
    var selectedIds = Object.keys(selectedPoolTaskIds).filter(function (id) {
      return !!selectedPoolTaskIds[id];
    });

    var selectedTasks = [];
    selectedIds.forEach(function (id) {
      var t = cariTugas(id);
      if (t && !isTaskLunas(t)) selectedTasks.push(t);
    });

    if (!selectedTasks.length) {
      w.App.toast('Pilih minimal 1 garapan untuk dilunasi');
      return;
    }

    var ownerTasks = selectedTasks.filter(function (t) { return !!t.pribadi; });
    var mitraTasks = selectedTasks.filter(function (t) { return !t.pribadi; });

    var totalOwner = ownerTasks.reduce(function (sum, t) { return sum + num(t.deliveryFee); }, 0);
    var totalMitra = mitraTasks.reduce(function (sum, t) { return sum + num(t.deliveryFee); }, 0);
    var totalBayar = totalOwner + totalMitra;

    var saldoAwal = (data.deposit && typeof data.deposit.saldo === 'number') ? data.deposit.saldo : 0;

    // VALIDASI TAHAN PELUNASAN JIKA DEPOSIT KURANG
    if (ownerTasks.length > 0 && saldoAwal < totalOwner) {
      var defisit = totalOwner - saldoAwal;
      w.App.toast('⛔ Pelunasan Ditahan: Nilai deposit (' + formatIDR(saldoAwal) + ') kurang dari total garapan Owner (' + formatIDR(totalOwner) + '). Tambah deposit dulu!', 4500);
      kalkulasiPoolPelunasan();
      return;
    }

    var potongDeposit = Math.min(saldoAwal, totalOwner);
    var sisaDeposit = Math.max(0, saldoAwal - totalOwner);

    var now = new Date().toISOString();
    var S = w.Store;
    // PENTING: Tanggal pelunasan = tanggal hari ini saat pelunasan dieksekusi (BUKAN t.date saat garapan dibuat!)
    var today = (S && S.todayStr) ? S.todayStr() : (now.slice(0, 10));
    var tglPelunasan = today;

    // 1. Eksekusi Pelunasan Garapan OWNER (Potong Deposit)
    if (ownerTasks.length > 0) {
      if (potongDeposit > 0) {
        data.deposit.saldo = sisaDeposit;
        if (!data.deposit.riwayat) data.deposit.riwayat = [];
        data.deposit.riwayat.unshift({
          id: uid(),
          waktu: now,
          tipe: 'potong',
          nominal: potongDeposit,
          taskIds: ownerTasks.map(function (t) { return t.id; }),
          catatan: 'Pelunasan pool ' + ownerTasks.length + ' garapan Owner',
          sisa: data.deposit.saldo
        });
      }

      // Tandai masing-masing task owner lunas & sinkronkan ke Cashflow Alima (Project Nava)
      ownerTasks.forEach(function (t) {
        var komisi = num(t.deliveryFee);
        t.isLunas = true;
        t.status = 'completed';
        t.paidAt = now;
        t.completedAt = t.completedAt || now;
        t._u = now;
        t.pelunasanInfo = {
          total: komisi,
          komisi: komisi,
          bonus: 0,
          potongDeposit: komisi,
          bayarCash: 0,
          mode: 'pool_checklist',
          paidDate: tglPelunasan
        };

        if (S && S.Tx && typeof S.Tx.create === 'function') {
          var idem = 'ronce-pelunasan:' + t.id;
          var tgl = tglPelunasan; // Tanggal pelunasan (bukan tanggal garapan dibuat!)

          var nama = namaGarapan(t.serviceId) + (t.quantity > 1 ? ' x' + t.quantity : '');
          var ket = 'Pelunasan Jasa Ronce (Owner) — ' + nama + (t.note ? ' [' + t.note + ']' : '');

          var payload = {
            type: 'in',
            group: 'Income Hima',
            sub: 'Roncelia',
            amount: komisi,
            date: tgl,
            note: ket
          };

          var allTx = S.Tx.all ? S.Tx.all() : [];
          var existingTx = null;
          for (var x = 0; x < allTx.length; x++) {
            if (allTx[x].idem_key === idem || allTx[x].idem_key === ('ronce-pribadi:' + t.id)) {
              existingTx = allTx[x];
              break;
            }
          }

          if (existingTx) {
            if (existingTx.deleted_at && typeof S.Tx.restore === 'function') S.Tx.restore(existingTx.id);
            if (typeof S.Tx.update === 'function') S.Tx.update(existingTx.id, payload);
          } else {
            S.Tx.create(payload, idem);
          }
        }
      });

      // KETENTUAN REVISI KHUSUS:
      // "saat pelunasan terjadi sisa deposit juga masuk menjadi pemasukan cashflow alima dan kas wajib 10%"
      if (sisaDeposit > 0) {
        var S2 = w.Store;
        if (S2 && S2.Tx && typeof S2.Tx.create === 'function') {
          var sisaBatchId = uid();
          var idemSisa = 'ronce-sisa-dep:' + sisaBatchId;
          var payloadSisa = {
            type: 'in',
            group: 'Income Hima',
            sub: 'Roncelia',
            amount: sisaDeposit,
            date: tglPelunasan,
            note: 'Sisa Deposit Ronce (Owner) — Pelunasan Pool ' + ownerTasks.length + ' Garapan'
          };
          S2.Tx.create(payloadSisa, idemSisa);
        }
      }

      // Sinkronkan ke NavaBank (Kas Wajib 10%)
      try {
        if (w.NavaBank && typeof w.NavaBank.syncAutoWajib === 'function') {
          w.NavaBank.syncAutoWajib();
        }
      } catch (eBank) {
        console.warn('Sync NavaBank error:', eBank);
      }
    }

    // 2. Eksekusi Pelunasan Garapan MITRA (Full Payment tanpa memotong deposit)
    if (mitraTasks.length > 0) {
      mitraTasks.forEach(function (t) {
        var komisi = num(t.deliveryFee);
        t.isLunas = true;
        t.status = 'completed';
        t.paidAt = now;
        t.completedAt = t.completedAt || now;
        t._u = now;
        t.pelunasanInfo = {
          total: komisi,
          komisi: komisi,
          bonus: 0,
          potongDeposit: 0,
          bayarCash: komisi,
          mode: 'full_payment_mitra'
        };

        // Jika ada payment request terkait mitra ini, tandai dibayar
        if (data.paymentRequests && data.paymentRequests.length) {
          for (var p = 0; p < data.paymentRequests.length; p++) {
            var pr = data.paymentRequests[p];
            if (pr.taskIds && pr.taskIds.indexOf(t.id) >= 0 && pr.status !== 'dibayar') {
              pr.status = 'dibayar';
              pr.paidAt = now;
              pr._u = now;
            }
          }
        }
      });
    }

    catat('Pelunasan pool ' + selectedTasks.length + ' garapan: ' + formatIDR(totalBayar));
    simpan();

    var msg = 'Berhasil melunasi ' + selectedTasks.length + ' garapan (' + formatIDR(totalBayar) + ')!';
    if (ownerTasks.length > 0) {
      msg += '\n✓ ' + ownerTasks.length + ' Garapan Owner masuk Cashflow Alima & Kas Wajib 10%';
      if (potongDeposit > 0) msg += '\n✓ Dipotong Deposit: ' + formatIDR(potongDeposit);
      if (sisaDeposit > 0) msg += '\n✓ Sisa deposit ' + formatIDR(sisaDeposit) + ' tersimpan & masuk Cashflow Alima + Kas Wajib 10%';
    }
    if (mitraTasks.length > 0) {
      msg += '\n✓ ' + mitraTasks.length + ' Garapan Mitra dilunasi Full Payment (Rekap Mitra)';
    }
    w.App.toast(msg, 4500);

    if (w.TxUI && typeof w.TxUI.render === 'function') {
      try { w.TxUI.render(); } catch (e) {}
    }
    if (w.App && typeof w.App.render === 'function') {
      try { w.App.render(); } catch (e) {}
    }

    tutupModalPelunasan();
    renderRekap();
    renderInput();
  }

  function bukaModalDeposit() {
    var modal = $('#modalDepositRonce');
    if (!modal) return;
    var inp = $('#mdInputNominal'); if (inp) inp.value = '';
    var cat = $('#mdInputCatatan'); if (cat) cat.value = '';
    modal.classList.remove('hidden');
    modal.removeAttribute('aria-hidden');
    if (inp) inp.focus();
  }

  function tutupModalDeposit() {
    var modal = $('#modalDepositRonce');
    if (modal) {
      modal.classList.add('hidden');
      modal.setAttribute('aria-hidden', 'true');
    }
  }

  function simpanTambahDeposit() {
    var inp = $('#mdInputNominal');
    var nominal = num(inp ? inp.value : 0);
    if (nominal <= 0) {
      w.App.toast('Masukkan nominal deposit yang valid');
      return;
    }
    var catatan = (($('#mdInputCatatan') || {}).value || '').trim() || 'Topup Deposit';

    if (!data.deposit || typeof data.deposit !== 'object') {
      data.deposit = { saldo: 0, riwayat: [] };
    }
    data.deposit.saldo = (num(data.deposit.saldo) || 0) + nominal;
    if (!Array.isArray(data.deposit.riwayat)) data.deposit.riwayat = [];
    data.deposit.riwayat.unshift({
      id: uid(),
      waktu: new Date().toISOString(),
      tipe: 'tambah',
      nominal: nominal,
      catatan: catatan,
      sisa: data.deposit.saldo
    });

    catat('Deposit bertambah: ' + formatIDR(nominal) + ' (' + catatan + ')');
    simpan();

    w.App.toast('Deposit bertambah ' + formatIDR(nominal) + '!\nSaldo sekarang: ' + formatIDR(data.deposit.saldo));
    tutupModalDeposit();

    // Jika modal pelunasan sedang terbuka, update kalkulasinya
    var mpModal = $('#modalPelunasanRonce');
    if (mpModal && !mpModal.classList.contains('hidden')) {
      var sdEl = $('#mpSaldoDeposit');
      if (sdEl) sdEl.textContent = formatIDR(data.deposit.saldo);
      kalkulasiPoolPelunasan();
    }

    renderRekap();
  }

  /* Render kartu garapan modern dan elegan (untuk Rekap) */
  function renderGarapanCard(t, isPaid) {
    var s = cariGarapan(t.serviceId);
    var set = s && s.isSetEnabled;
    var nama = esc(namaGarapan(t.serviceId)) + ' &times;' + t.quantity + (set ? ' Set' : ' pcs');
    var isOwner = !!t.pribadi;
    var pekerja = isOwner ? 'Owner' : (t.employeeName || 'Mitra');
    var badgePeran = isOwner
      ? '<span class="rekap-badge-peran owner">OWNER</span>'
      : '<span class="rekap-badge-peran mitra">MITRA: ' + esc(pekerja) + '</span>';

    var tgl = t.date ? formatTanggal(t.date) : '-';
    var catatan = t.note ? ' &middot; ' + esc(t.note) : '';

    var btnHapus = adalahOwner()
      ? '<button type="button" class="mini-btn danger rekap-del-btn" data-task-del="' + esc(t.id) + '" title="Hapus garapan">🗑️</button>'
      : '';

    // KETENTUAN REVISI KHUSUS:
    // Pelunasan hanya lewat tombol saldo deposit.
    // Hilangkan tombol/tulisan lunasi pada daftar garapan belum lunas.
    // Jadikan daftar garapan belum lunas 2 baris saja per 1 garapan agar minimalis & hemat tempat!
    if (!isPaid) {
      return '<div class="card rekap-item-card compact-2row is-unpaid" data-tid="' + esc(t.id) + '">'
        + '<div class="rekap-2row-r1">'
        +   '<strong class="rekap-item-title">' + nama + '</strong>'
        +   '<span class="rekap-item-jasa">' + formatIDR(t.deliveryFee) + '</span>'
        + '</div>'
        + '<div class="rekap-2row-r2">'
        +   '<div class="rekap-2row-meta">'
        +     '<span>📅 ' + tgl + catatan + '</span>'
        +     badgePeran
        +   '</div>'
        +   btnHapus
        + '</div>'
        + '</div>';
    }

    // Untuk garapan yang sudah lunas: juga 2 baris rapi dan kompak
    var badgeLunas = isOwner
      ? '<span class="rekap-badge-lunas">✓ Lunas (Alima &amp; 10%)</span>'
      : '<span class="rekap-badge-lunas">✓ Lunas (Mitra)</span>';

    return '<div class="card rekap-item-card compact-2row is-paid" data-tid="' + esc(t.id) + '">'
      + '<div class="rekap-2row-r1">'
      +   '<strong class="rekap-item-title">' + nama + '</strong>'
      +   '<span class="rekap-item-jasa text-success">' + formatIDR(t.deliveryFee) + '</span>'
      + '</div>'
      + '<div class="rekap-2row-r2">'
      +   '<div class="rekap-2row-meta">'
      +     '<span>📅 ' + tgl + catatan + '</span>'
      +     badgePeran
      +   '</div>'
      +   '<div style="display:flex;align-items:center;gap:6px;">'
      +     badgeLunas
      +     btnHapus
      +   '</div>'
      + '</div>'
      + '</div>';
  }

  /* ---------------- Tab: Input (Owner) ---------------- */
  function updateTanggalLabel() {
    var inp = $('#rjTanggal');
    var lbl = $('#rjTglLabel');
    if (!inp || !lbl) return;
    if (!inp.value) inp.value = hariIni();
    if (inp.value === hariIni()) {
      lbl.textContent = 'Hari Ini (' + formatTanggal(inp.value) + ')';
    } else {
      lbl.textContent = formatTanggal(inp.value);
    }
  }

  function submitGarapan() {
    var serviceId = ($('#rjGarapan') || {}).value || '';
    var rawQty = ($('#rjQty') || {}).value || '';
    var qty = (w.smartCalc ? w.smartCalc(rawQty) : num(rawQty)) || 1;
    var mitraId = ($('#rjMitra') || {}).value || '';
    var tgl = ($('#rjTanggal') || {}).value || hariIni();
    var catatan = (($('#rjCatatan') || {}).value || '').trim();

    if (!serviceId) { w.App.toast('Pilih jenis garapan dulu'); return; }
    if (qty <= 0) { w.App.toast('Jumlah minimal 1'); return; }
    if (!mitraId) { w.App.toast('Pilih pekerja (Mitra atau Owner) dulu'); return; }

    var fee = feeOtomatis(serviceId, qty);
    if (!fee) { w.App.toast('Jenis garapan belum aktif atau belum ada harganya'); return; }

    var u = cariMitra(mitraId);
    if (!u) { w.App.toast('Pekerja tidak valid'); return; }

    var isOwner = (u.role === 'owner');

    var taskBaru = {
      id: uid(),
      employeeId: u.id,
      employeeName: u.name,
      serviceId: serviceId,
      quantity: qty,
      deliveryFee: fee,
      date: tgl,
      note: catatan,
      status: 'pending',
      isLunas: false,
      pribadi: isOwner,
      createdAt: new Date().toISOString()
    };

    data.tasks.unshift(taskBaru);
    catat('Garapan disubmit: ' + namaGarapan(serviceId) + ' x' + qty + ' (' + (isOwner ? 'Owner' : u.name) + ')');
    simpan();

    w.App.toast('Garapan berhasil disubmit & otomatis masuk tab Rekap!');

    var qEl = $('#rjQty'); if (qEl) qEl.value = '';
    var cEl = $('#rjCatatan'); if (cEl) cEl.value = '';
    qtyTerakhir = qty;

    renderDraft();
    renderInput();
    renderRekap();
  }

  function renderInput() {
    renderAkun();
    renderOwnerJobRequests();
    var m = $('#rjMitra'), g = $('#rjGarapan');
    if (m) m.innerHTML = optsMitra(true);
    if (g) g.innerHTML = optsGarapan();

    var inpTgl = $('#rjTanggal');
    if (inpTgl && !inpTgl.value) {
      inpTgl.value = hariIni();
    }
    updateTanggalLabel();
    renderDraft();
  }

  function hapusTask(id) {
    if (!adalahOwner()) return;
    var t = cariTugas(id);
    if (!t) return;
    var doHapus = function () {
      try {
        if (w.Store && w.Store.Tx && w.Store.Tx.all) {
          var allTx = w.Store.Tx.all() || [];
          for (var txIdx = 0; txIdx < allTx.length; txIdx++) {
            var txItem = allTx[txIdx];
            if (txItem.idem_key === ('ronce-pelunasan:' + id) || txItem.idem_key === ('ronce-pribadi:' + id) || txItem.refId === ('ronce_pribadi_' + id)) {
              if (w.Store.Tx.remove) w.Store.Tx.remove(txItem.id);
              break;
            }
          }
        }
      } catch (e) {
        console.error('Error removing sync tx:', e);
      }

      data.tasks = data.tasks.filter(function (x) { return x.id !== id; });

      if (!data.hapus) data.hapus = { users: [], tasks: [], services: [] };
      if (!Array.isArray(data.hapus.tasks)) data.hapus.tasks = [];
      data.hapus.tasks.push({ id: id, t: new Date().toISOString() });

      catat('Garapan dihapus: ' + namaGarapan(t.serviceId) + (t.employeeName ? ' (' + t.employeeName + ')' : ''));
      simpan();
      w.App.toast('Garapan dihapus');
      renderInput();
      renderRekap();
    };

    mintaKonfirmasi('Hapus garapan ini?', function () {
      doHapus();
    });
  }

  /* Garapan LUNAS = id-nya ada di pengajuan yang sudah dibayar. */
  function sudahLunas(t) {
    var reqs = data.paymentRequests || [];
    for (var i = 0; i < reqs.length; i++) {
      var r = reqs[i];
      if (r.status !== 'dibayar' || !r.taskIds) continue;
      if (r.taskIds.indexOf(t.id) >= 0) return true;
    }
    return false;
  }

  /* Garapan yang sudah masuk pengajuan tapi belum dibayar. */
  function sudahDiajukan(tid) {
    var reqs = data.paymentRequests || [];
    for (var i = 0; i < reqs.length; i++) {
      if (reqs[i].status === 'dibayar' || !reqs[i].taskIds) continue;
      if (reqs[i].taskIds.indexOf(tid) >= 0) return true;
    }
    return false;
  }

  function cariTugas(id) {
    for (var i = 0; i < data.tasks.length; i++) if (data.tasks[i].id === id) return data.tasks[i];
    return null;
  }

  /* ---------------- Tab: Tugas ---------------- */



  /* ---------------- Dashboard Mitra (tab Tugas, tampilan mitra) ----------------
     Satu layar saja: ringkasan jasa + tabel garapan proses/selesai +
     pengajuan pembayaran + laporan pelunasan. Semua angka dihitung dari
     data.tasks (jasa per garapan) dan data.transactions (pelunasan). */
  function mtRow(t, selesai) {
    var s = cariGarapan(t.serviceId);
    var set = s && s.isSetEnabled;
    /* Garapan selesai dapat CEKLIS untuk diajukan pelunasannya. */
    var cek = selesai
      ? '<label class="mt-cek"><input type="checkbox" class="mt-pilih" data-pid="' + esc(t.id) + '"' + (terpilih[t.id] ? ' checked' : '') + '></label>'
      : '';
    return '<div class="mt-row' + (selesai ? ' done' : '') + '">'
      + '<div class="mt-row-top">'
      +   '<span class="mt-row-nama">' + esc(namaGarapan(t.serviceId)) + '</span>'
      +   '<span class="mt-tag ' + (selesai ? 'done' : 'proses') + '">' + (selesai ? 'SELESAI' : 'PROSES') + '</span>'
      + '</div>'
      + '<div class="mt-row-mid">' + t.quantity + (set ? ' Set' : ' pcs') + ' &middot; ' + formatTanggal(t.date) + '</div>'
      + (t.note ? '<div class="mt-row-note">Catatan: ' + esc(t.note) + '</div>' : '')
      + '<div class="mt-row-bottom">'
      +   '<span class="mt-row-jasa">' + formatIDR(t.deliveryFee) + '</span>'
      +   (selesai
          ? cek
          : '<button class="mt-btn-done" data-rt-done="' + esc(t.id) + '">&#10003; LAPOR SELESAI</button>')
      + '</div>'
      + '</div>';
  }

  function mtHitung() {
    var id = sesi ? sesi.id : '';
    var tasks = data.tasks.filter(function (t) { return t.employeeId === id; });
    var proses = tasks.filter(function (t) { return t.status !== 'completed'; });
    var done = tasks.filter(function (t) { return t.status === 'completed'; });
    var jml = function (a) { return a.reduce(function (s, t) { return s + num(t.deliveryFee); }, 0); };
    var jasaProses = jml(proses), jasaDone = jml(done);
    var dibayar = data.transactions.filter(function (x) {
      return x.employeeId === id && x.type === 'pelunasan';
    }).reduce(function (s, x) { return s + num(x.amount); }, 0);
    var diajukan = data.paymentRequests.filter(function (r) {
      return r.employeeId === id && r.status !== 'dibayar';
    }).reduce(function (s, r) { return s + num(r.amount); }, 0);
    var tunggu = Math.max(0, jasaDone - dibayar);
    return {
      proses: proses, done: done, jasaProses: jasaProses, jasaDone: jasaDone,
      dibayar: dibayar, tunggu: tunggu, bisaAjukan: Math.max(0, tunggu - diajukan)
    };
  }

  function handleRequestGarapanMitra() {
    if (!sesi || sesi.role === 'owner') return;
    data.jobRequests = data.jobRequests || [];
    var req = data.jobRequests.find(function (r) { return r.mitraId === sesi.id; });
    if (!req) {
      req = {
        id: uid(),
        mitraId: sesi.id,
        mitraName: sesi.name,
        status: 'menunggu',
        respon: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      data.jobRequests.unshift(req);
    } else {
      req.status = 'menunggu';
      req.respon = '';
      req.updatedAt = new Date().toISOString();
    }
    catat('Mitra ' + sesi.name + ' request garapan');
    simpan();
    w.App.toast('Tanda request garapan berhasil dikirim ke Owner!');
    renderTugasMitra();
  }

  function renderTugasMitra() {
    if (!sesi) return;
    var id = sesi.id;
    var tasks = data.tasks.filter(function (t) { return t.employeeId === id; });
    var proses = tasks.filter(function (t) { return t.status !== 'completed'; });
    var done = tasks.filter(function (t) { return t.status === 'completed'; });
    var jml = function (a) { return a.reduce(function (s, t) { return s + num(t.deliveryFee); }, 0); };

    var set = function (sel, v) { var e = $(sel); if (e) e.textContent = v; };
    set('#mtTotalJasa', formatIDR(jml(proses)));
    set('#mtCntProses', proses.length);
    set('#mtCntDone', done.length);

    /* Status request garapan terkini mitra */
    var reqBox = $('#mtRequestStatusBox');
    if (reqBox) {
      data.jobRequests = data.jobRequests || [];
      var myReq = data.jobRequests.find(function (r) { return r.mitraId === id; });
      if (myReq && myReq.status) {
        reqBox.style.display = 'block';
        if (myReq.status === 'menunggu') {
          reqBox.innerHTML = '<div style="padding:6px 10px;background:rgba(245,158,11,0.22);border-radius:8px;font-size:11.5px;font-weight:700;color:#fff;">⏳ Request Garapan: Menunggu validasi owner...</div>';
        } else if (myReq.status === 'belum_ada') {
          reqBox.innerHTML = '<div style="padding:6px 10px;background:rgba(239,68,68,0.25);border-radius:8px;font-size:11.5px;font-weight:700;color:#fff;">⚠️ Respon Owner: Belum ada garapan</div>';
        } else if (myReq.status === 'proses') {
          reqBox.innerHTML = '<div style="padding:6px 10px;background:rgba(34,197,94,0.3);border-radius:8px;font-size:11.5px;font-weight:700;color:#fff;">✅ Respon Owner: Proses input garapan</div>';
        }
      } else {
        reqBox.style.display = 'none';
      }
    }

    /* Kasbon (BON) yang masih berjalan ditampilkan di dalam kartu Total Jasa. */
    var info = bonInfo(id);
    var kb = $('#mtHeroKasbon');
    if (kb) {
      kb.hidden = info.remaining <= 0;
      set('#mtKasbonBerjalan', formatIDR(info.remaining));
    }

    /* Dashboard = HANYA tugas yang sedang berjalan (tugas baru). Garapan
       selesai & pengajuan pembayaran ada di tab Rekap. */
    var lp = $('#mtListProses');
    if (lp) lp.innerHTML = proses.length
      ? proses.map(function (t) { return mtRow(t, false); }).join('')
      : '<div class="mt-empty">Tidak ada garapan yang sedang dikerjakan</div>';
  }

  /* Mitra mengajukan pelunasan untuk garapan selesai yang DICEKLIS.
     Hanya yang memenuhi syarat (min. 1 minggu / Rp200rb) yang ikut. */
  function ajukanPembayaran() {
    if (!sesi || sesi.role === 'owner') return;
    var cek = document.querySelectorAll('.mt-pilih:checked');
    if (!cek.length) { w.App.toast('Ceklis dulu garapan yang mau diajukan'); return; }
    var ids = [];
    for (var i = 0; i < cek.length; i++) ids.push(cek[i].dataset.pid);
    var eligible = [];
    for (var j = 0; j < ids.length; j++) {
      var t = cariTugas(ids[j]);
      /* Syarat lama (1 minggu / Rp200rb) TIDAK lagi memblokir pengajuan. */
      if (t && t.status === 'completed' && !sudahLunas(t) && !sudahDiajukan(t.id)) eligible.push(t);
    }
    if (!eligible.length) { w.App.toast('Belum ada garapan yang bisa diajukan'); return; }
    var totalAjukan = eligible.reduce(function (s, t) { return s + num(t.deliveryFee); }, 0);
    data.paymentRequests.push({
      id: uid(), employeeId: sesi.id, employeeName: sesi.name,
      amount: totalAjukan, taskIds: eligible.map(function (t) { return t.id; }),
      date: hariIni(), status: 'diajukan',
      createdAt: new Date().toISOString()
    });
    eligible.forEach(function (t) { delete terpilih[t.id]; });
    catat('Pengajuan pelunasan ' + formatIDR(totalAjukan) + ' oleh ' + sesi.name);
    simpan();
    w.App.toast('Pengajuan terkirim ke owner');
    renderRekapMitra();
  }

  /* Mitra mengajukan pelunasan per garapan selesai (langsung dari baris). */
  function ajukanSatuTugas(taskId) {
    if (!sesi || sesi.role === 'owner') return;
    var t = cariTugas(taskId);
    if (!t) return;
    if (t.status !== 'completed' || sudahLunas(t) || sudahDiajukan(t.id)) {
      w.App.toast('Garapan ini sudah diajukan atau sudah lunas');
      return;
    }
    var fee = num(t.deliveryFee);
    data.paymentRequests.push({
      id: uid(),
      employeeId: sesi.id,
      employeeName: sesi.name,
      amount: fee,
      taskIds: [t.id],
      date: hariIni(),
      status: 'diajukan',
      createdAt: new Date().toISOString()
    });
    delete terpilih[t.id];
    catat('Pengajuan pelunasan ' + formatIDR(fee) + ' oleh ' + sesi.name);
    simpan();
    w.App.toast('Pengajuan terkirim — Status: MENUNGGU OWNER');
    renderRekapMitra();
  }

  /* Owner menandai pengajuan mitra sudah dibayar -> tercatat sebagai pelunasan
     supaya angka "Sudah dibayar" di dashboard mitra ikut naik. */
  function bayarPengajuan(id) {
    if (!adalahOwner()) return;
    var r = null;
    for (var i = 0; i < data.paymentRequests.length; i++) {
      if (data.paymentRequests[i].id === id) r = data.paymentRequests[i];
    }
    if (!r) return;
    if (r.status === 'dibayar') { w.App.toast('Pengajuan ini sudah dibayar'); return; }

    mintaKonfirmasi('Tandai pengajuan ' + formatIDR(r.amount) + ' dari ' + r.employeeName + ' sudah dibayar?', function () {
      data.transactions.push({
        id: uid(), employeeId: r.employeeId, type: 'pelunasan', amount: num(r.amount),
        date: hariIni(), note: 'Pelunasan pengajuan ' + formatTanggal(r.date),
        createdAt: new Date().toISOString()
      });
      r.status = 'dibayar';
      r.paidAt = new Date().toISOString();
      r._u = new Date().toISOString();
      catat('Pengajuan ' + formatIDR(r.amount) + ' dari ' + r.employeeName + ' dibayar');
      simpan();
      w.App.toast('Ditandai sudah dibayar');
      renderRekap();
    });
  }

  /* ---------------- Tab: Rekap ---------------- */

  var selectedMitraFilter = '';

  function isEligibleForPayment(t) {
    if (t.status !== 'completed') return false;
    var val = num(t.deliveryFee);
    if (val >= 200000) return true;
    if (t.completedAt) {
      var done = new Date(t.completedAt);
      var now = new Date();
      var diffDays = Math.floor((now - done) / (1000 * 60 * 60 * 24));
      if (diffDays >= 7) return true;
    }
    return false;
  }

  function renderRekap() {
    var own = adalahOwner();
    if (filter !== 'unpaid' && filter !== 'paid') filter = 'unpaid';

    // Update Saldo Deposit Card (Owner)
    var salEl = $('#rekapDepositSaldo');
    if (salEl) {
      var sld = (data.deposit && typeof data.deposit.saldo === 'number') ? data.deposit.saldo : 0;
      salEl.textContent = formatIDR(sld);
    }

    // Update chips Owner
    document.querySelectorAll('#ronceFilters .chip').forEach(function (c) {
      c.classList.toggle('on', c.dataset.rfilter === filter);
    });
    // Update chips Mitra
    document.querySelectorAll('#ronceMitraFilters .chip').forEach(function (c) {
      c.classList.toggle('on', c.dataset.mfilter === filter);
    });

    var ro = $('#ronceRekapOwner'), rm = $('#ronceRekapMitra');
    if (ro) ro.hidden = !own;
    if (rm) rm.hidden = own;
    if (!own) { renderRekapMitra(); return; }

    // Dropdown Mitra Filter
    var mf = $('#ronceMitraFilter');
    if (mf) {
      var currentVal = selectedMitraFilter || '';
      var opts = '<option value="">Semua (Mitra &amp; Owner)</option>';
      data.users.forEach(function (u) {
        var isOwner = (u.role === 'owner');
        var label = isOwner ? (esc(u.name) + ' (Owner)') : esc(u.name);
        opts += '<option value="' + esc(u.id) + '"' + (currentVal === u.id ? ' selected' : '') + '>' + label + '</option>';
      });
      mf.innerHTML = opts;
      mf.value = currentVal;
    }

    // Ambil semua task (mitra + owner)
    var allTasks = data.tasks.slice().sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

    // Saring jika dropdown mitra dipilih
    if (selectedMitraFilter) {
      var selUser = cariMitra(selectedMitraFilter);
      if (selUser && selUser.role === 'owner') {
        allTasks = allTasks.filter(function (t) { return t.pribadi || t.employeeId === selUser.id; });
      } else {
        allTasks = allTasks.filter(function (t) { return !t.pribadi && t.employeeId === selectedMitraFilter; });
      }
    }

    var isPaidFilter = (filter === 'paid');
    var filteredTasks = allTasks.filter(function (t) {
      return isPaidFilter ? isTaskLunas(t) : !isTaskLunas(t);
    });

    var totalNominal = filteredTasks.reduce(function (sum, t) {
      return sum + num(t.deliveryFee);
    }, 0);

    // Update Hero Summary Card
    var heroCard = $('#rekapHeroCard');
    if (heroCard) {
      heroCard.classList.toggle('unpaid', !isPaidFilter);
      heroCard.classList.toggle('paid', isPaidFilter);
    }
    var lbl = $('#rekapHeroLabel');
    if (lbl) lbl.textContent = isPaidFilter ? 'TOTAL SUDAH LUNAS' : 'TOTAL BELUM LUNAS';
    var tot = $('#rekapHeroTotal');
    if (tot) tot.textContent = formatIDR(totalNominal);
    var meta = $('#rekapHeroMeta');
    if (meta) {
      meta.textContent = isPaidFilter
        ? (filteredTasks.length + ' garapan sudah lunas · Garapan Owner otomatis masuk Cashflow & 10% Kas Wajib Dana Bank')
        : (filteredTasks.length + ' garapan menunggu pelunasan (Mitra & Owner)');
    }

    // Update Section Header
    var tHead = $('#rekapListTitle');
    if (tHead) tHead.textContent = isPaidFilter ? 'Daftar Garapan Sudah Lunas' : 'Daftar Garapan Belum Lunas';
    var cHead = $('#rekapListCount');
    if (cHead) cHead.textContent = filteredTasks.length + ' Garapan';

    // Render List Terpadu
    var listEl = $('#ronceRekapListUnified');
    if (listEl) {
      if (!filteredTasks.length) {
        listEl.innerHTML = '<div class="empty" style="text-align:center;padding:26px 12px;color:var(--text-2);font-size:13px;">'
          + (isPaidFilter
              ? 'Belum ada garapan yang berstatus sudah lunas.'
              : '🎉 Luar biasa! Semua garapan sudah lunas, tidak ada tagihan tertunda.')
          + '</div>';
      } else {
        listEl.innerHTML = filteredTasks.map(function (t) {
          return renderGarapanCard(t, isPaidFilter);
        }).join('');
      }
    }
  }

  /* Tampilan Rekap untuk MITRA: HANYA rekapan garapan selesai
     (belum dibayar / sudah dibayar) */
  function renderRekapMitra() {
    var list = $('#ronceRekapList');
    if (!list) return;
    var mitraId = sesi ? sesi.id : '';
    var isPaidFilter = (filter === 'paid');

    var mitraTasks = data.tasks.filter(function (t) {
      return t.employeeId === mitraId && !t.pribadi;
    }).sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

    var filtered = mitraTasks.filter(function (t) {
      return isPaidFilter ? isTaskLunas(t) : !isTaskLunas(t);
    });

    var totalNominal = filtered.reduce(function (sum, t) {
      return sum + num(t.deliveryFee);
    }, 0);

    var card = $('#rekapMitraHeroCard');
    if (card) {
      card.classList.toggle('unpaid', !isPaidFilter);
      card.classList.toggle('paid', isPaidFilter);
    }
    var lbl = $('#rkHeroLabel');
    if (lbl) lbl.textContent = isPaidFilter ? 'TOTAL SUDAH DIBAYAR' : 'TOTAL BELUM DIBAYAR';
    var tot = $('#rkBelumTotal');
    if (tot) tot.textContent = formatIDR(totalNominal);
    var meta = $('#rkBelumN');
    if (meta) meta.textContent = filtered.length + ' garapan ' + (isPaidFilter ? 'sudah dibayar' : 'menunggu owner');

    if (!filtered.length) {
      list.innerHTML = '<div class="empty" style="text-align:center;padding:20px 0;color:var(--text-2);font-size:12.5px;">'
        + (isPaidFilter ? 'Belum ada garapan yang sudah dibayar.' : 'Tidak ada garapan yang belum dibayar.')
        + '</div>';
    } else {
      list.innerHTML = filtered.map(function (t) {
        return renderGarapanCard(t, isPaidFilter);
      }).join('');
    }
  }

  /* Tombol "Ajukan Pelunasan (N)" + sorotan baris yang terceklis. Dipakai
     ulang kali .mt-pilih berubah (klik langsung atau lewat ketukan baris). */
  function updateAjukanBtn() {
    var aj = $('#mtAjukan');
    if (aj) {
      var mitraId = sesi ? sesi.id : '';
      var siap = data.tasks.filter(function (t) {
        return t.employeeId === mitraId && t.status === 'completed'
          && !sudahLunas(t) && !sudahDiajukan(t.id);
      }).length;
      var n = document.querySelectorAll('#ronceRekapList .mt-pilih:checked').length;
      aj.hidden = !siap;
      aj.textContent = n > 0 ? ('Ajukan Pelunasan (' + n + ')') : 'Ajukan Pelunasan';
    }
    document.querySelectorAll('#ronceRekapList .mt-row').forEach(function (r) {
      var c = r.querySelector('.mt-pilih');
      r.classList.toggle('on', !!(c && c.checked));
    });
  }

  /* ---------------- Tab: Kasbon (mitra & owner) ----------------
     Kasbon dipisah ke tab sendiri supaya fokus ke kasbon, tidak
     bercampur dengan totalan garapan. */
  function renderKasbon() {
    var own = adalahOwner();
    var ro = $('#ronceKasbonOwner'), rm = $('#ronceKasbonMitra');
    if (ro) ro.hidden = !own;
    if (rm) rm.hidden = own;
    if (!own) { if (sesi) renderBon(sesi.id, true); return; }

    /* Owner: pengajuan BON dari mitra yang perlu direspons + total + per mitra. */
    var reqs = (data.bonRequests || []).filter(function (r) { return r.status === 'diajukan'; });
    var pr = $('#kasbonPendingList');
    if (pr) {
      pr.innerHTML = reqs.length ? reqs.map(function (r) {
        return '<div class="mt-pay wait">'
          + '<div class="mt-pay-l"><b>' + esc(r.employeeName) + ' &middot; ' + formatIDR(r.amount) + '</b>'
          + '<span>' + formatTanggal(r.date) + '</span></div>'
          + '<span class="mt-pay-act">'
          + '<button class="mini-btn ok" data-bon-ok="' + esc(r.id) + '">Setujui</button>'
          + '<button class="mini-btn danger" data-bon-no="' + esc(r.id) + '">Tolak</button>'
          + '</span></div>';
      }).join('') : '<div class="mt-empty">Tidak ada pengajuan BON</div>';
    }
    var pb = $('#kasbonPendingBadge');
    if (pb) { pb.textContent = reqs.length; pb.hidden = !reqs.length; }

    /* Total BON semua mitra + daftar per mitra. */
    var users = data.users.filter(function (u) { return u.role !== 'owner'; });
    var total = 0;
    users.forEach(function (u) { total += bonInfo(u.id).remaining; });
    var ta = $('#kasbonTotalAll');
    if (ta) ta.textContent = formatIDR(total);
    var list = $('#kasbonOwnerList');
    if (list) list.innerHTML = users.length ? users.map(function (u) {
      var info = bonInfo(u.id);
      var adaBON = info.total > 0;
      return '<div class="item"><div class="item-body"><div class="item-title">' + esc(u.name) + '</div>'
        + '<div class="item-sub"><span>BON ' + formatIDR(info.total) + '</span>'
        + '<span>Dilunasi ' + formatIDR(info.lunas) + '</span>'
        + '<span>Sisa <b>' + formatIDR(info.remaining) + '</b></span></div></div>'
        + (adaBON ? '<span class="mt-tag ' + (info.remaining > 0 ? 'tunggu' : 'done') + '">'
            + (info.remaining > 0 ? 'ADA BON' : 'LUNAS') + '</span>' : '')
        + '</div>';
    }).join('') : '<div class="empty">Belum ada mitra</div>';


    /* Catat BON langsung: pilih mitra dulu, lalu kartu BON owner digambar. */
    var pick = $('#kasbonMitraPick');
    if (pick) {
      var opt = '<option value="">-- Pilih Mitra --</option>';
      users.forEach(function (u) {
        opt += '<option value="' + esc(u.id) + '"' + (kasbonMitraPick === u.id ? ' selected' : '') + '>' + esc(u.name) + '</option>';
      });
      pick.innerHTML = opt;
    }
    renderBon(kasbonMitraPick, false);
  }
  /* ---------------- Tab: Setting ---------------- */

  function renderSetting() {
    /* Setting dipisah per peran: OWNER (komisi + mitra) vs MITRA (Akun Saya).
       Wadah mitra jadi tempat fitur mitra berikutnya. */
    var own = adalahOwner();
    var so = $('#rsSettingOwner'), sm = $('#rsSettingMitra');
    if (so) so.hidden = !own;
    if (sm) sm.hidden = own;
    renderAkun();
    if (!own) return;

    var sl = $('#rsServiceList');
    if (sl) {
      sl.innerHTML = data.services.map(function (g) {
        return '<div class="item"><div class="item-body"><div class="item-title">' + esc(g.name) + '</div>'
          + '<div class="item-sub"><span>' + formatIDR(g.isSetEnabled ? hargaPerSet(g) : num(g.price)) + '</span>'
          + (g.isSetEnabled ? '<span>Set ' + (num(g.itemsPerSet) || 10) + ' item</span>' : '') + '</div></div>'
          + '<div style="display:flex;gap:6px"><button class="mini-btn" data-rs-set="' + esc(g.id) + '">' + (g.isSetEnabled ? 'Off' : 'Set') + '</button>'
          + '<button class="mini-btn danger" data-rs-del="' + esc(g.id) + '">Hapus</button></div></div>';
      }).join('');
    }

    var ul = $('#rsUserList');
    if (ul) {
      /* Urut rapi: owner dulu, lalu mitra AKTIF, lalu yang belum aktif. */
      var urut = data.users.slice().sort(function (a, b) {
        var pa = a.role === 'owner' ? 0 : (a.aktif ? 1 : 2);
        var pb = b.role === 'owner' ? 0 : (b.aktif ? 1 : 2);
        return pa - pb;
      });
      ul.innerHTML = urut.map(function (u) {
        var owner = u.role === 'owner';
        var label = owner ? 'OWNER' : (u.aktif ? 'AKTIF' : 'BELUM AKTIF');
        var badge = owner ? '' : (u.aktif ? ' ok' : ' wait');
        return '<div class="mitra-item' + (u.aktif ? ' on' : '') + '">'
          + '<div class="mitra-head">'
          +   '<span class="mitra-ava">' + esc(String(u.name || '?').slice(0, 2).toUpperCase()) + '</span>'
          +   '<div class="mitra-id">'
          +     '<div class="mitra-nama">' + esc(u.name) + '</div>'
          +     '<div class="mitra-meta">' + (u.wa ? 'WA ' + esc(u.wa) : 'No. WA belum diisi') + ' &middot; PIN ' + (u.pinHash ? 'tersimpan aman' : 'belum diatur') + '</div>'
          +   '</div>'
          +   (owner
          ?     '<div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px">'
          +       '<span class="tag">' + label + '</span>'
          +       '<button class="mini-btn danger" data-rexit="1" style="font-size:11px;padding:3px 8px;cursor:pointer">Exit</button>'
          +     '</div>'
          :     '<span class="tag' + badge + '">' + label + '</span>')
          + '</div>'
          + (owner ? ''
              : '<div class="mitra-aksi">'
                + '<button class="mini-btn" data-rwa="' + esc(u.id) + '">' + (u.wa ? 'Kirim Link' : 'Salin Link') + '</button>'
                + '<button class="mini-btn" data-rresetpin="' + esc(u.id) + '">Reset PIN</button>'
                + '<button class="mini-btn danger" data-rdeluser="' + esc(u.id) + '">Hapus</button>'
                + '</div>')
          + '</div>';
      }).join('');
    }
  }

  /* ---------------- Actions ---------------- */

  var isSubmittingDraft = false;
  var isSubmittingKirim = false;
  var isSubmittingPribadi = false;

  /* Tambah garapan ke tampungan sementara (pool draft) sebelum disubmit.
     Mendukung beda jenis garapan dan beda Mitra lebih dari satu. */
  function tambahDraftJob() {
    if (isSubmittingDraft) return;
    isSubmittingDraft = true;
    try {
      var serviceId = ($('#rjGarapan') || {}).value || '';
      var rawQty = ($('#rjQty') || {}).value || '';
      var qtyNum = (w.smartCalc ? w.smartCalc(rawQty) : num(rawQty)) || 0;
      var mitraId = ($('#rjMitra') || {}).value || '';
      var tgl = ($('#rjTanggal') || {}).value || hariIni();
      var catatan = (($('#rjCatatan') || {}).value || '').trim();

      if (!serviceId) { w.App.toast('Pilih jenis garapan!'); return; }
      if (qtyNum <= 0) { w.App.toast('Jumlah minimal 1!'); return; }
      if (!mitraId) { w.App.toast('Pilih pekerja (Mitra atau Owner) dulu!'); return; }

      var fee = feeOtomatis(serviceId, qtyNum);
      if (!fee) { w.App.toast('Jenis garapan belum aktif atau belum ada harganya'); return; }

      var u = cariMitra(mitraId);
      if (!u) { w.App.toast('Pekerja tidak valid!'); return; }

      var isOwner = (u.role === 'owner');

      draftJobs.push({
        serviceId: serviceId,
        quantity: qtyNum,
        deliveryFee: fee,
        employeeId: u.id,
        employeeName: u.name,
        isOwner: isOwner,
        date: tgl,
        note: catatan
      });
      qtyTerakhir = qtyNum;
      var q = $('#rjQty'); if (q) q.value = '';
      w.App.toast('Garapan dimasukkan ke pool sementara (' + draftJobs.length + ')');
      renderDraft();
    } finally {
      setTimeout(function () { isSubmittingDraft = false; }, 300);
    }
  }

  /* Hapus garapan dari pool sementara. */
  function hapusDraftJob(idx) {
    if (idx >= 0 && idx < draftJobs.length) {
      draftJobs.splice(idx, 1);
      renderDraft();
    }
  }

  /* Render daftar pool sementara garapan. */
  function renderDraft() {
    var box = $('#rjDraftBox');
    var list = $('#rjDraftList');
    var badge = $('#rjDraftCount');
    var totalJasaEl = $('#rjDraftTotalJasa');
    if (!box || !list) return;

    if (!draftJobs.length) {
      box.classList.add('hidden');
      list.innerHTML = '';
      if (badge) badge.textContent = '0 Garapan';
      if (totalJasaEl) totalJasaEl.textContent = 'Rp0';
      return;
    }

    box.classList.remove('hidden');
    if (badge) badge.textContent = draftJobs.length + ' Garapan';

    var totalJasa = 0;
    list.innerHTML = draftJobs.map(function (d, i) {
      totalJasa += (d.deliveryFee || 0);
      var pekerjaBadge = d.isOwner
        ? '<span class="tag" style="font-size:10px;padding:1px 5px;">Owner</span>'
        : '<span class="tag ok" style="font-size:10px;padding:1px 5px;">' + esc(d.employeeName) + '</span>';
      return '<div class="item" style="padding:8px 10px;margin-bottom:6px;border-radius:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;">'
        + '<div class="item-body" style="flex:1;min-width:0;">'
        +   '<div class="item-title" style="font-size:13px;font-weight:700;">' + esc(namaGarapan(d.serviceId)) + ' <span class="text-accent">×' + d.quantity + '</span></div>'
        +   '<div class="item-sub" style="font-size:11px;margin-top:2px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'
        +     pekerjaBadge
        +     '<span>' + esc(d.date) + '</span> &middot; '
        +     '<b>' + formatIDR(d.deliveryFee) + '</b>'
        +     (d.note ? ' &middot; <i>' + esc(d.note) + '</i>' : '')
        +   '</div>'
        + '</div>'
        + '<button type="button" class="mini-btn danger" data-draft-del="' + i + '" title="Hapus" style="padding:4px 8px;font-size:12px;cursor:pointer;">Hapus</button>'
        + '</div>';
    }).join('');

    if (totalJasaEl) totalJasaEl.textContent = formatIDR(totalJasa);
  }

  /* Submit semua garapan di pool sementara ke Rekap. */
  function submitPoolGarapan() {
    if (isSubmittingKirim) return;
    if (!draftJobs.length) { w.App.toast('Tampungan pool kosong!'); return; }

    isSubmittingKirim = true;
    try {
      var count = 0;
      draftJobs.forEach(function (d) {
        var isOwner = !!d.isOwner;
        var taskBaru = {
          id: uid(),
          employeeId: d.employeeId,
          employeeName: d.employeeName,
          serviceId: d.serviceId,
          quantity: d.quantity,
          deliveryFee: d.deliveryFee || feeOtomatis(d.serviceId, d.quantity),
          date: d.date || hariIni(),
          note: d.note || '',
          status: 'pending',
          isLunas: false,
          pribadi: isOwner,
          createdAt: new Date().toISOString()
        };
        data.tasks.unshift(taskBaru);
        count++;
      });
      catat(count + ' garapan dari pool disubmit ke Rekap');
      simpan();
      draftJobs = [];
      w.App.toast(count + ' garapan dari pool berhasil disubmit & masuk tab Rekap!');
      var c = $('#rjCatatan'); if (c) c.value = '';
      var q = $('#rjQty'); if (q) q.value = '';
      renderDraft();
      renderInput();
      renderRekap();
    } finally {
      setTimeout(function () { isSubmittingKirim = false; }, 350);
    }
  }

  /* Alias kirimDraftJobs untuk backward compatibility */
  function kirimDraftJobs() {
    submitPoolGarapan();
  }

  /* ---------------- Tugas PRIBADI (owner mengerjakan sendiri) ----------------
     Owner kadang kewalahan karena kekurangan mitra, jadi ia perlu bisa
     mencatat garapan ronce untuk diri sendiri — TANPA lewat tampungan
     draft dan TANPA memilih mitra. Alurnya semudah: isi jenis + jumlah ->
     tekan "Pribadi" -> tugas langsung tercatat -> tekan "SELESAI" saat
     sudah jadi -> otomatis masuk rekap (tidak perlu ajukan pembayaran). */

  function cariOwnerAkun() {
    for (var i = 0; i < data.users.length; i++) {
      if (data.users[i].role === 'owner') return data.users[i];
    }
    return null;
  }

  /* Catat satu garapan atau seluruh draft untuk owner sendiri, langsung tersimpan. */
  function catatPribadi() {
    if (isSubmittingPribadi) return;
    isSubmittingPribadi = true;
    try {
      var o = (sesi && sesi.role === 'owner') ? sesi : cariOwnerAkun();
      if (!o) {
        for (var uIdx = 0; uIdx < data.users.length; uIdx++) {
          if (data.users[uIdx].role === 'owner') { o = data.users[uIdx]; break; }
        }
      }
      if (!o && data.users.length > 0) o = data.users[0];
      if (!o) { w.App.toast('Akun owner tidak ditemukan'); return; }

      var catatan = (($('#rjCatatan') || {}).value || '').trim();

      // KASUS A: Ada tampungan draft -> masukkan semua draft sebagai tugas pribadi owner
      if (draftJobs && draftJobs.length > 0) {
        var count = 0;
        draftJobs.forEach(function (d) {
          data.tasks.unshift({
            id: uid(), employeeId: o.id, employeeName: o.name,
            serviceId: d.serviceId, quantity: d.quantity,
            deliveryFee: d.deliveryFee || feeOtomatis(d.serviceId, d.quantity),
            date: hariIni(), note: catatan,
            status: 'terkirim', pribadi: true,
            createdAt: new Date().toISOString()
          });
          count++;
        });
        catat(count + ' tugas pribadi tercatat dari draft');
        draftJobs = [];
        var qEl = $('#rjQty'); if (qEl) qEl.value = '';
        var cEl = $('#rjCatatan'); if (cEl) cEl.value = '';
        simpan();
        w.App.toast(count + ' tugas pribadi tercatat');
        renderDraft();
        renderInput();
        return;
      }

      // KASUS B: Dari form langsung
      var serviceId = ($('#rjGarapan') || {}).value || '';
      var qtyVal = ($('#rjQty') || {}).value;
      var qty = num(qtyVal) || qtyTerakhir || 1;
      if (!serviceId) { w.App.toast('Pilih jenis garapan dulu'); return; }
      if (qty <= 0) { w.App.toast('Jumlah minimal 1'); return; }
      var fee = feeOtomatis(serviceId, qty);
      if (!fee) { w.App.toast('Jenis garapan belum aktif atau belum ada harganya'); return; }

      data.tasks.unshift({
        id: uid(), employeeId: o.id, employeeName: o.name,
        serviceId: serviceId, quantity: qty,
        deliveryFee: fee,
        date: hariIni(), note: catatan,
        status: 'terkirim', pribadi: true,
        createdAt: new Date().toISOString()
      });
      catat('Tugas pribadi tercatat: ' + namaGarapan(serviceId) + ' x' + qty);
      simpan();
      w.App.toast('Tugas pribadi tercatat');
      var q = $('#rjQty'); if (q) q.value = '';
      var c = $('#rjCatatan'); if (c) c.value = '';
      qtyTerakhir = qty;
      renderDraft();
      renderInput();
    } catch (e) {
      console.error('Error catatPribadi:', e);
      w.App.toast('Gagal mencatat garapan pribadi');
    } finally {
      setTimeout(function () { isSubmittingPribadi = false; }, 350);
    }
  }

  /*
     Sinkronisasi Pelunasan Jasa Ronce Owner Pribadi ke Cashflow Alima (Project Nava).
     Kategori: type 'in', group 'Income Hima', sub 'Roncelia'.
     Aman diulang (idempoten via idem_key: 'ronce-pelunasan:' + taskId atau 'ronce-pribadi:' + taskId).
  */
  function syncRoncePribadiToCashflow(taskId) {
    var S = w.Store;
    if (!S || !S.Tx) return null;
    var t = cariTugas(taskId);
    if (!t || !t.pribadi) return null;

    var idem = 'ronce-pribadi:' + t.id;
    var idemPool = 'ronce-pelunasan:' + t.id;
    var list = S.Tx.all();
    var lama = null, tercabut = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].idem_key === idem || list[i].idem_key === idemPool) {
        if (list[i].deleted_at) tercabut = list[i]; else lama = list[i];
        break;
      }
    }

    var fee = num(t.deliveryFee) || 0;
    // Jika belum completed atau jasa <= 0: cabut dari cashflow
    if (t.status !== 'completed' || fee <= 0) {
      if (lama) { S.Tx.remove(lama.id); return { removed: true, amount: 0 }; }
      if (tercabut) { S.Tx.remove(tercabut.id); return { removed: true, amount: 0 }; }
      return null;
    }

    // PENTING (Revisi Khusus):
    // Tanggal pemasukan ke Cashflow Alima & Kas Wajib 10% HARUS sesuai TANGGAL PELUNASAN,
    // BUKAN tanggal saat garapan dibuat (t.date)!
    var today = (S && S.todayStr) ? S.todayStr() : (new Date().toISOString().slice(0, 10));
    var tglPelunasan = '';
    if (t.paidAt) {
      tglPelunasan = String(t.paidAt).slice(0, 10);
    } else if (t.completedAt) {
      tglPelunasan = String(t.completedAt).slice(0, 10);
    } else if (t.pelunasanInfo && t.pelunasanInfo.paidDate) {
      tglPelunasan = String(t.pelunasanInfo.paidDate).slice(0, 10);
    } else {
      tglPelunasan = today;
    }
    if (tglPelunasan > today) tglPelunasan = today;

    var ket = 'Pelunasan Jasa Ronce (Owner) — ' + namaGarapan(t.serviceId) +
      (t.quantity > 1 ? ' x' + t.quantity : '') +
      (t.note ? ' (' + t.note + ')' : '');

    var payload = {
      type: 'in',
      group: 'Income Hima',
      sub: 'Roncelia',
      amount: fee,
      date: tglPelunasan,
      note: ket
    };

    var res;
    if (lama) {
      if (lama.amount === fee && lama.group === payload.group && lama.sub === payload.sub &&
          lama.note === ket && (lama.transaction_date || lama.date) === tglPelunasan) {
        return { unchanged: true, amount: fee, id: lama.id };
      }
      S.Tx.update(lama.id, payload);
      res = { updated: true, amount: fee, id: lama.id };
    } else if (tercabut) {
      S.Tx.restore(tercabut.id);
      S.Tx.update(tercabut.id, payload);
      res = { restored: true, amount: fee, id: tercabut.id };
    } else {
      var targetIdem = isTaskLunas(t) ? idemPool : idem;
      var r = S.Tx.create(payload, targetIdem);
      res = { created: !r.duplicate, duplicate: !!r.duplicate, amount: fee, id: r.tx && r.tx.id };
    }

    if (w.TxUI && typeof w.TxUI.render === 'function') {
      try { w.TxUI.render(); } catch (e) { console.error('TxUI render error:', e); }
    }
    if (w.App && typeof w.App.render === 'function') {
      try { w.App.render(); } catch (e) { console.error('App render error:', e); }
    }
    return res;
  }

  function syncAllCompletedPribadi() {
    if (!data || !data.tasks) return;
    for (var i = 0; i < data.tasks.length; i++) {
      var t = data.tasks[i];
      if (t.pribadi && t.status === 'completed') {
        syncRoncePribadiToCashflow(t.id);
      }
    }
  }

  /* Tandai garapan pribadi owner sudah selesai (pelunasan). */
  function selesaiPribadi(id) {
    var t = cariTugas(id);
    if (!t || !t.pribadi) return;
    t.status = 'completed';
    t.completedAt = new Date().toISOString();
    t._u = new Date().toISOString();
    catat('Tugas pribadi selesai: ' + namaGarapan(t.serviceId));
    simpan();
    var syncRes = syncRoncePribadiToCashflow(id);
    var msg = 'Tugas pribadi selesai';
    if (syncRes && (syncRes.created || syncRes.updated || syncRes.restored)) {
      msg += ' & otomatis masuk Cashflow Alima (' + formatIDR(t.deliveryFee) + ')';
    }
    w.App.toast(msg);
    renderInput();
  }

  /* Daftar garapan pribadi di tab Input: yang masih jalan dapat tombol
     SELESAI, yang sudah selesai ditandai. */
  function renderPribadiList() {
    var el = $('#rjPribadiList');
    if (!el) return;
    var pribadi = data.tasks.filter(function (t) { return t.pribadi; })
      .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
    if (!pribadi.length) {
      el.innerHTML = '<div class="empty">Belum ada garapan pribadi.</div>';
      return;
    }
    el.innerHTML = pribadi.map(function (t) {
      var selesai = t.status === 'completed';
      return '<div class="mt-row' + (selesai ? ' done' : '') + '">'
        + '<div class="mt-row-top">'
        +   '<span class="mt-row-nama">' + esc(namaGarapan(t.serviceId)) + ' x' + t.quantity + '</span>'
        +   (selesai ? '<span class="mt-tag done">SELESAI</span>' : '<span class="mt-tag proses">PROSES</span>')
        + '</div>'
        + '<div class="mt-row-mid">' + esc(t.note ? t.note + ' · ' : '') + formatTanggal(t.date) + '</div>'
        + '<div class="mt-row-bottom">'
        +   '<span class="mt-row-jasa">' + formatIDR(t.deliveryFee) + '</span>'
        +   '<div style="display:flex;align-items:center;gap:6px">'
        +     (selesai
        ?       '<span class="mt-row-ok" style="color:var(--ok)">✓ Selesai · Masuk Cashflow</span>'
        :       '<button class="mini-btn ok" data-pribadi-selesai="' + esc(t.id) + '">SELESAI</button>')
        +     '<button type="button" class="mini-btn danger" data-pribadi-del="' + esc(t.id) + '" title="Hapus garapan" style="font-size:12px;padding:3px 8px;cursor:pointer;">🗑️</button>'
        +   '</div>'
        + '</div>'
        + '</div>';
    }).join('');
  }

  /* Rekap garapan pribadi owner di tab Rekap. */
  function renderPribadiRekap() {
    var card = $('#roncePribadiCard');
    if (!card) return;

    /* Sembunyikan garapan pribadi jika filter memilih mitra non-owner */
    if (selectedMitraFilter) {
      var selU = cariMitra(selectedMitraFilter);
      if (!selU || selU.role !== 'owner') {
        card.hidden = true;
        return;
      }
    }
    card.hidden = false;

    var list = $('#roncePribadiList');
    var pribadi = data.tasks.filter(function (t) {
      return t.pribadi && t.status === 'completed' && dalamPeriode(t.date || t.createdAt);
    }).sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });

    var total = pribadi.reduce(function (s, t) { return s + num(t.deliveryFee); }, 0);
    var set = function (sel, v) { var e = $(sel); if (e) e.textContent = v; };
    set('#pribDoneN', String(pribadi.length));
    set('#pribDoneTotal', formatIDR(total));

    if (list) {
      if (!pribadi.length) {
        list.innerHTML = '<div class="empty" style="padding:10px 0;text-align:center;color:var(--text-2);font-size:12px;">Belum ada garapan pribadi di periode ini</div>';
      } else {
        list.innerHTML = pribadi.map(function (t) {
          var nama = esc(namaGarapan(t.serviceId)) + (t.quantity > 1 ? ' &times;' + t.quantity : '');
          var jasa = formatIDR(t.deliveryFee);
          var tglJadi = t.date ? formatTanggal(t.date) : '-';
          var catatan = t.note ? ' &middot; ' + esc(t.note) : '';
          var mitra = esc(t.employeeName || 'Pribadi');

          return '<div class="pribadi-card-item">'
            + '<div class="pribadi-card-row1">'
            +   '<span class="pribadi-card-title">' + nama + '</span>'
            +   '<div style="display:flex;align-items:center;gap:8px">'
            +     '<span class="pribadi-card-jasa">' + jasa + '</span>'
            +     '<button type="button" class="mini-btn danger" data-pribadi-del="' + esc(t.id) + '" title="Hapus garapan" style="font-size:11px;padding:2px 6px;cursor:pointer;">🗑️</button>'
            +   '</div>'
            + '</div>'
            + '<div class="pribadi-card-row2">'
            +   '<span>' + tglJadi + catatan + '</span>'
            +   '<span style="color:var(--ok);font-weight:600">Lunas &middot; Masuk Cashflow</span>'
            + '</div>'
            + '</div>';
        }).join('');
      }
    }
  }

  function hapusPribadi(id) {
    if (!adalahOwner()) return;
    var idx = -1;
    for (var i = 0; i < data.tasks.length; i++) {
      if (data.tasks[i].id === id && data.tasks[i].pribadi) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return;
    var t = data.tasks[idx];
    var doHapus = function () {
      try {
        if (w.Store && w.Store.Tx && w.Store.Tx.all) {
          var allTx = w.Store.Tx.all() || [];
          for (var txIdx = 0; txIdx < allTx.length; txIdx++) {
            var txItem = allTx[txIdx];
            if (txItem.idem_key === ('ronce-pribadi:' + id) || txItem.refId === ('ronce_pribadi_' + id)) {
              if (w.Store.Tx.remove) w.Store.Tx.remove(txItem.id);
              break;
            }
          }
        }
      } catch (e) {
        console.error('Error removing sync tx:', e);
      }

      data.tasks.splice(idx, 1);

      if (!data.hapus) data.hapus = { users: [], tasks: [], services: [] };
      if (!Array.isArray(data.hapus.tasks)) data.hapus.tasks = [];
      data.hapus.tasks.push({ id: id, t: new Date().toISOString() });

      catat('Garapan pribadi dihapus: ' + namaGarapan(t.serviceId));
      simpan();
      w.App.toast('Garapan pribadi dihapus');
      renderInput();
      renderRekap();
    };

    mintaKonfirmasi('Hapus garapan pribadi ini?', function () {
      doHapus();
    });
  }



  function selesaiTugas(id) {
    for (var i = 0; i < data.tasks.length; i++) {
      if (data.tasks[i].id === id) {
        data.tasks[i].status = 'completed';
        data.tasks[i].completedAt = new Date().toISOString();
        data.tasks[i]._u = new Date().toISOString();
        catat('Tugas ' + namaGarapan(data.tasks[i].serviceId) + ' selesai oleh ' + data.tasks[i].employeeName);
      }
    }
    simpan();
    /* Mitra: begitu lapor selesai, otomatis pindah ke tab Rekap supaya
       langsung bisa mengajukan pembayaran. Owner tetap di tempat. */
    if (sesi && sesi.role !== 'owner') {
      tabAktif = 'rekap';
      terpilih = {};
      renderTab();
      w.App.toast('Garapan selesai — silakan ajukan pembayaran di Rekap');
    } else {
      renderTugasMitra();
    }
  }

  function tambahGarapan() {
    var name = (($('#rsNama') || {}).value || '').trim().toUpperCase();
    if (!name) { w.App.toast('Isi nama garapan!'); return; }
    var price = num(($('#rsHarga') || {}).value);
    if (price <= 0) { w.App.toast('Harga harus lebih dari 0!'); return; }
    data.services.push({ id: uid(), name: name, price: price });
    catat('Garapan ' + name + ' ditambahkan ' + formatIDR(price));
    simpan();
    w.App.toast('Garapan ditambahkan');
    renderSetting();
  }

  function hapusGarapan(id) {
    data.services = data.services.filter(function (g) { return g.id !== id; });
    data.hapus.services.push({ id: id, t: new Date().toISOString() });
    simpan();
    renderSetting();
  }

  /* ---------------- Manajemen Mitra ---------------- */
  function tambahMitra() {
    if (!adalahOwner()) return;
    var name = (($('#rsNamaMitra') || {}).value || '').trim().toUpperCase();
    var wa = (($('#rsWaMitra') || {}).value || '').replace(/\D/g, '');
    if (!name) { w.App.toast('Isi nama mitra!'); return; }
    var ada = data.users.some(function (u) { return u.name.toUpperCase() === name; });
    if (ada) { w.App.toast('Nama mitra sudah terdaftar!'); return; }
    var pin = pinSementara();
    var u = { id: 'u_' + uid(), name: name, role: 'mitra', wa: wa, aktif: false };
    pasangPin(u, pin).then(function () {
      data.users.push(u);
      catat('Mitra ' + name + ' ditambahkan (menunggu aktivasi PIN)');
      simpan();
      var nm = $('#rsNamaMitra'); if (nm) nm.value = '';
      var wm = $('#rsWaMitra'); if (wm) wm.value = '';
      renderSetting();
      w.alert('Mitra ' + name + ' ditambahkan.\n\nPIN sementara: ' + pin +
        '\n\nCatat/kirim PIN ini ke mitra sekarang — PIN tidak disimpan dan tidak bisa ditampilkan lagi. Mitra wajib menggantinya saat pertama masuk.');
    }).catch(function () { w.App.toast('Perangkat tidak mendukung enkripsi PIN aman.'); });
  }

  function resetPinMitra(id) {
    if (!adalahOwner()) return;
    var u = cariMitra(id);
    if (!u || u.role === 'owner') return;
    if (!w.confirm('Reset PIN ' + u.name + '? PIN lama langsung tidak berlaku.')) return;
    var pin = pinSementara();
    pasangPin(u, pin).then(function () {
      u.aktif = false;
      catat('PIN mitra ' + u.name + ' direset owner');
      simpan(); renderSetting();
      w.alert('PIN sementara baru untuk ' + u.name + ': ' + pin +
        '\n\nSampaikan sekarang — PIN tidak disimpan dan tidak bisa ditampilkan lagi. Mitra wajib menggantinya saat masuk.');
    }).catch(function () { w.App.toast('Perangkat tidak mendukung enkripsi PIN aman.'); });
  }

  function hapusMitra(id) {
    if (!adalahOwner()) return;
    var u = cariMitra(id);
    if (!u || u.role === 'owner') { w.App.toast('Akun owner tidak bisa dihapus'); return; }
    if (!w.confirm('Hapus mitra "' + u.name + '"? Riwayat pekerjaan mereka tetap ada.')) return;
    data.users = data.users.filter(function (x) { return x.id !== id; });
    data.hapus.users.push({ id: id, t: new Date().toISOString() });
    catat('Mitra ' + u.name + ' dihapus');
    simpan();
    renderSetting();
  }

  /* Mitra ganti PIN. Begitu PIN default (0000) diganti pertama kali,
     akun otomatis jadi AKTIF dan siap menerima tugas dari tab Tugas. */
  function gantiPin() {
    if (!sesi || sesi.role === 'owner') return;
    var pin = (($('#rsPinBaru') || {}).value || '').replace(/\D/g, '').slice(0, 4);
    if (pin.length !== 4) { w.App.toast('PIN harus 4 digit angka!'); return; }
    if (PIN_LEMAH[pin]) { w.App.toast('PIN terlalu mudah ditebak — pilih PIN lain'); return; }
    var pertamaKali = !sesi.aktif;
    pasangPin(sesi, pin).then(function () {
      sesi.aktif = true;
      catat('Mitra ' + sesi.name + (pertamaKali ? ' AKTIF (PIN diganti)' : ' ganti PIN'));
      simpan();
      var ip = $('#rsPinBaru'); if (ip) ip.value = '';
      w.App.toast(pertamaKali ? 'PIN tersimpan — akunmu AKTIF!' : 'PIN berhasil diganti');
      renderAkun();
    }).catch(function () { w.App.toast('Perangkat tidak mendukung enkripsi PIN aman.'); });
  }

  /* Kartu "Akun Saya" — hanya untuk mitra, menampilkan status aktif/belum + tombol Exit. */
  function renderAkun() {
    var wadah = $('#rsSettingMitra');
    if (!wadah) return;
    var mitra = !!(sesi && sesi.role !== 'owner');
    wadah.hidden = !mitra;
    if (!mitra) return;
    var st = $('#rsAkunStatus');
    if (st) {
      st.innerHTML = (sesi.aktif
        ? '<span class="tag ok">AKTIF</span> Akunmu aktif — siap terima tugas.'
        : '<span class="tag wait">BELUM AKTIF</span> Ganti PIN sementara dari owner untuk mengaktifkan akun.')
        + '<div style="margin-top:10px;"><button type="button" class="mini-btn danger" data-rexit="1" style="font-size:11px;padding:4px 12px;font-weight:700;cursor:pointer;">Exit Akun</button></div>';
    }
  }

  function toggleSet(id) {
    for (var i = 0; i < data.services.length; i++) {
      if (data.services[i].id === id) {
        var g = data.services[i];
        g.isSetEnabled = !g.isSetEnabled;
        if (g.isSetEnabled && !g.itemsPerSet) g.itemsPerSet = 10;
        if (g.isSetEnabled && !g.pricePerSet) g.pricePerSet = num(g.price) * num(g.itemsPerSet || 10);
        g._u = new Date().toISOString();
      }
    }
    simpan();
    renderSetting();
  }

  function bersihkanSemua() {
    data.jobs = []; data.transactions = []; data.tasks = [];
    data.paymentRequests = []; data.centralBalance = 0; data.log = [];
    simpan();
    catat('Seluruh data riwayat dan saldo direset');
    simpan();
    renderSetting();
  }

  /* ---------------- Sinkronisasi antar perangkat ----------------
     Dokumen = seluruh `data` + `updatedAt` + tombstone `hapus`.
     Digabung per-item (berdasarkan id + stempel waktu item) supaya
     perubahan owner (tugas baru) dan mitra (lapor selesai, pengajuan)
     TIDAK saling menimpa. Dipakai oleh ronce-sync.js. */
  function stempel(it) {
    return String((it && (it._u || it.updatedAt || it.paidAt || it.completedAt || it.createdAt)) || '');
  }

  function doc() { return data; }

  function gabung(jauh) {
    if (!jauh || typeof jauh !== 'object') return false;
    var berubah = false;
    var KH = ['users', 'tasks', 'services'];

    /* 1. Tombstone dari kedua sisi digabung. */
    KH.forEach(function (k) {
      var a = data.hapus[k] || [], b = (jauh.hapus && jauh.hapus[k]) || [];
      var ada = {};
      a.concat(b).forEach(function (x) { ada[String(x && x.id ? x.id : x)] = 1; });
      var hasil = Object.keys(ada).map(function (id) { return { id: id }; });
      if (hasil.length !== a.length) berubah = true;
      data.hapus[k] = hasil;
    });

    /* 2. Tiap daftar digabung berdasarkan id; stempel lebih baru menang. */
    ['users','tasks','jobs','transactions','paymentRequests','bonRequests','jobRequests','services','log'].forEach(function (k) {
      var lokal = Array.isArray(data[k]) ? data[k] : [];
      var jauhArr = Array.isArray(jauh[k]) ? jauh[k] : [];
      if (!jauhArr.length) return;
      var peta = {}, urut = [];
      lokal.forEach(function (it) {
        var id = String(it && it.id);
        if (!peta[id]) { peta[id] = it; urut.push(id); }
      });
      jauhArr.forEach(function (it) {
        var id = String(it && it.id);
        if (!peta[id]) { peta[id] = it; urut.push(id); berubah = true; return; }
        if (stempel(it) > stempel(peta[id])) { peta[id] = it; berubah = true; }
      });
      data[k] = urut.map(function (id) { return peta[id]; });
    });

    /* 3. Buang item yang sudah dihapus. */
    KH.forEach(function (k) {
      var buang = {};
      data.hapus[k].forEach(function (x) { buang[String(x.id)] = 1; });
      var sebelum = data[k].length;
      data[k] = data[k].filter(function (it) { return !buang[String(it.id)]; });
      if (data[k].length !== sebelum) berubah = true;
    });

    /* 4. Gabung deposit & bon agar sinkron penuh antar Telegram & browser. */
    var jauhNewer = String(jauh.updatedAt || '') > String(data.updatedAt || '');
    if (jauh.deposit && typeof jauh.deposit === 'object') {
      if (!data.deposit || typeof data.deposit !== 'object') data.deposit = { saldo: 0, riwayat: [] };
      var depLokalR = Array.isArray(data.deposit.riwayat) ? data.deposit.riwayat : [];
      var depJauhR = Array.isArray(jauh.deposit.riwayat) ? jauh.deposit.riwayat : [];
      var depMap = {}, depKeys = [];
      depLokalR.concat(depJauhR).forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var did = String(it.id || ((it.waktu || '') + '|' + (it.tipe || '') + '|' + (it.nominal || 0)));
        if (!depMap[did]) { depMap[did] = it; depKeys.push(did); }
      });
      var mergedDepR = depKeys.map(function (id) { return depMap[id]; }).sort(function (a, b) {
        return String(b.waktu || '').localeCompare(String(a.waktu || ''));
      });
      if (mergedDepR.length !== depLokalR.length) {
        data.deposit.riwayat = mergedDepR;
        berubah = true;
      }
      var lokalSaldo = num(data.deposit.saldo);
      var jauhSaldo = num(jauh.deposit.saldo);
      if (jauhNewer && (jauhSaldo !== lokalSaldo)) {
        if (jauhSaldo > 0 || depJauhR.length >= depLokalR.length) {
          data.deposit.saldo = jauhSaldo;
          berubah = true;
        }
      } else if (lokalSaldo === 0 && depLokalR.length === 0 && jauhSaldo > 0) {
        data.deposit.saldo = jauhSaldo;
        berubah = true;
      }
    }

    if (jauh.bon && typeof jauh.bon === 'object') {
      if (!data.bon || typeof data.bon !== 'object') data.bon = { total: 0, remaining: 0, history: [] };
      var bonLokalH = Array.isArray(data.bon.history) ? data.bon.history : [];
      var bonJauhH = Array.isArray(jauh.bon.history) ? jauh.bon.history : [];
      var bonMap = {}, bonKeys = [];
      bonLokalH.concat(bonJauhH).forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var bid = String(it.id || ((it.date || it.waktu || '') + '|' + (it.amount || 0)));
        if (!bonMap[bid]) { bonMap[bid] = it; bonKeys.push(bid); }
      });
      if (bonKeys.length !== bonLokalH.length) {
        data.bon.history = bonKeys.map(function (id) { return bonMap[id]; });
        berubah = true;
      }
      if (jauhNewer && (num(jauh.bon.total) !== num(data.bon.total) || num(jauh.bon.remaining) !== num(data.bon.remaining))) {
        data.bon.total = num(jauh.bon.total);
        data.bon.remaining = num(jauh.bon.remaining);
        berubah = true;
      }
    }

    /* 5. Saldo terpusat: pakai dokumen yang lebih baru. */
    if (jauhNewer) {
      data.centralBalance = num(jauh.centralBalance);
      data.updatedAt = jauh.updatedAt;
      berubah = true;
    }

    /* 6. Selalu kunci flag _vClean2026 agar klien lama tidak mereset data. */
    data._vClean2026 = true;

    /* 7. Batasi tombstone & log. */
    KH.forEach(function (k) { if (data.hapus[k].length > 300) data.hapus[k] = data.hapus[k].slice(-300); });
    if (data.log.length > 300) data.log.length = 300;

    migrasiPin();
    if (berubah) {
      try { w.localStorage.setItem(KUNCI, JSON.stringify(data)); } catch (e) {}
      if (sesi) {
        var ul = cariMitra(sesi.id);
        if (ul) sesi = ul;
        else { sesi = null; try { w.localStorage.removeItem(KUNCI_SESI); } catch (e) {} }
      }
    }
    return berubah;
  }

  /* Auto-koreksi transaksi Cashflow Alima yang sebelumnya salah tanggal
     (misal garapan dibuat 18 November tapi baru dilunasi belakangan).
     Memastikan tanggal transaksi Cashflow & Kas Wajib 10% tepat tanggal pelunasan! */
  function perbaikiTanggalPelunasanLama() {
    var S = w.Store;
    if (!S || !S.Tx || typeof S.Tx.all !== 'function') return;
    var allTx = S.Tx.all();
    var changed = false;

    (data.tasks || []).forEach(function (t) {
      if (!t || !t.pribadi || !isTaskLunas(t)) return;
      var paidDate = '';
      if (t.paidAt) paidDate = String(t.paidAt).slice(0, 10);
      else if (t.completedAt) paidDate = String(t.completedAt).slice(0, 10);
      else if (t.pelunasanInfo && t.pelunasanInfo.paidDate) paidDate = String(t.pelunasanInfo.paidDate).slice(0, 10);

      if (!paidDate) return;

      var idem1 = 'ronce-pelunasan:' + t.id;
      var idem2 = 'ronce-pribadi:' + t.id;

      for (var i = 0; i < allTx.length; i++) {
        var tx = allTx[i];
        if (tx.idem_key === idem1 || tx.idem_key === idem2) {
          var txDate = (tx.transaction_date || tx.date || '').slice(0, 10);
          if (txDate && txDate !== paidDate && t.date && txDate === String(t.date).slice(0, 10)) {
            console.log('[Ronce] Memperbaiki tanggal pelunasan Alima task ' + t.id + ' dari ' + txDate + ' ke ' + paidDate);
            tx.transaction_date = paidDate;
            tx.date = paidDate;
            tx._u = new Date().toISOString();
            changed = true;
          }
        }
      }
    });

    if (changed) {
      if (typeof S.Tx.save === 'function') S.Tx.save();
      try {
        if (w.NavaBank && typeof w.NavaBank.syncAutoWajib === 'function') {
          var activeTxs = typeof S.Tx.active === 'function' ? S.Tx.active() : allTx.filter(function (x) { return !x.deleted_at; });
          w.NavaBank.syncAutoWajib(activeTxs);
        }
      } catch (e) {
        console.warn('[Ronce] syncAutoWajib error saat perbaiki tanggal:', e);
      }
      if (w.TxUI && typeof w.TxUI.render === 'function') {
        try { w.TxUI.render(); } catch (e) {}
      }
    }
  }

  /* Gambar ulang tampilan setelah data digabung dari server. */
  function refresh() {
    try {
      perbaikiTanggalPelunasanLama();
      syncAllCompletedPribadi();
      if (sesi) renderTab();
      else renderLogin();
    } catch (e) {}
  }

  /* ---------------- Init ---------------- */

  var _inited = false;
  function init() {
    if (_inited) return;
    _inited = true;
    muat();
    try {
      perbaikiTanggalPelunasanLama();
      syncAllCompletedPribadi();
    } catch (e) {}
    /* Tandai mode mitra dari PARAMETER LINK — bukan dari apakah akunnya sudah
       ketemu di perangkat ini. Di HP mitra (perangkat baru) datanya belum ada,
       jadi kalau menunggu akun ketemu dulu, mitra akan mendarat di beranda
       Project Nava. */
    var dariLink = idMitraDariSumber();
    mitraDariLink = dariLink;
    try {
      var uidSesi = w.localStorage.getItem(KUNCI_SESI);
      var u = uidSesi ? cariMitra(uidSesi) : null;
      /* Sesi owner tidak dipulihkan otomatis: wajib PIN aplikasi lagi.
         Sesi mitra di perangkatnya sendiri tetap dipulihkan. */
      if (u && u.role !== 'owner') { sesi = u; layar = 'app'; }
    } catch (e) {}
    renderLogin();
    if (layar === 'app') showApp();

    /* Buka link mitra (?m=ID / start_param Telegram): mitra harus langsung
       mendarat di Kalkulator Garapan (view ronce) — bukan beranda Project
       Nava. Header Project Nava disembunyikan (body.mitra-mode) supaya yang
       tampak hanya kalkulator garapan yang sudah dibatasi aksesnya.
       Sengaja TIDAK lewat App.go(): onShow() -> showLogin() akan
       mengosongkan mitraDariLink dan merusak login-langsung mitra. */
    if (dariLink) {
      try {
        w.document.body.classList.add('mitra-mode');
        if (w.App) w.App.view = 'ronce';
        var navb = w.document.querySelector('.tabbar');
        if (navb) navb.style.display = 'none';
        Array.prototype.forEach.call(w.document.querySelectorAll('.view'), function (s) {
          s.classList.toggle('active', s.id === 'view-ronce');
        });
        var pt = w.document.querySelector('#pageTitle');
        if (pt) pt.textContent = 'Kalkulator Garapan';
        var ps = w.document.querySelector('#pageSub');
        if (ps) ps.textContent = 'Akses mitra';
      } catch (e) {}
    }

    /* Sinkronisasi data Ronce antar perangkat (owner <-> HP mitra). */
    try { if (w.RonceSync && w.RonceSync.mulai) w.RonceSync.mulai(); } catch (e) {}

    var rjQtyEl = $('#rjQty');
    if (rjQtyEl) {
      rjQtyEl.addEventListener('blur', function () {
        if (/[+\-*/×÷−%]/.test(this.value)) {
          var val = (w.smartCalc ? w.smartCalc(this.value) : num(this.value)) || 0;
          if (val > 0) this.value = val;
        }
      });
    }

    // Login: pilih user
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-ruser]');
      if (btn && $('#ronceLogin') && !$('#ronceLogin').style.display.includes('none') && $('#roncePinPad').hidden) {
        pilihUser(btn.dataset.ruser);
      }
      // PIN keys
      var pk = e.target.closest('[data-pin]');
      if (pk && !$('#roncePinPad').hidden) {
        ketikPin(pk.dataset.pin);
      }
    });

    var pb = $('#roncePinBack');
    if (pb) pb.addEventListener('click', function () { showLogin(); });

    // Tabs Utama Kalkulator (Ronce | Servis HP | Riasan)
    document.addEventListener('click', function (e) {
      var kb = e.target.closest('[data-ktab]');
      if (kb) {
        mainTabAktif = kb.dataset.ktab;
        renderMainTab();
      }
    });

    // Sub-tabs Ronce (Input | Rekap | Kasbon | Setting / Dashboard)
    document.addEventListener('click', function (e) {
      var tb = e.target.closest('[data-rtab]');
      if (tb) { tabAktif = tb.dataset.rtab; renderTab(); }
    });

    // Input tab & Modal Pelunasan & Modal Deposit — event delegation
    document.addEventListener('click', function (e) {
      // Tombol Tambah ke Pool (Tab Input)
      var btnAddPool = e.target.closest('#rjTambahPool');
      if (btnAddPool) { tambahDraftJob(); return; }

      // Tombol Submit Semua Garapan di Pool (Tab Input)
      var btnSubPool = e.target.closest('#rjSubmitPool');
      if (btnSubPool) { submitPoolGarapan(); return; }

      // Hapus Item dari Pool Sementara (Tab Input)
      var delDraft = e.target.closest('[data-draft-del]');
      if (delDraft) {
        var dIdx = parseInt(delDraft.dataset.draftDel, 10);
        hapusDraftJob(dIdx);
        return;
      }

      // Tombol Submit Garapan (Tab Input)
      var sub = e.target.closest('#rjSubmit');
      if (sub) { submitGarapan(); return; }

      // Tombol Kalender (Tab Input)
      var btnTgl = e.target.closest('#rjBtnTanggal');
      if (btnTgl) {
        var inpT = $('#rjTanggal');
        if (inpT) {
          if (typeof inpT.showPicker === 'function') {
            try { inpT.showPicker(); } catch (err) {}
          }
          inpT.focus();
        }
        return;
      }

      // Hapus Task (Owner)
      var taskDel = e.target.closest('[data-task-del]');
      if (taskDel) {
        hapusTask(taskDel.dataset.taskDel);
        return;
      }

      // Buka Modal Pelunasan Pool (dari tombol saldo deposit atau klik kartu deposit)
      var lunPool = e.target.closest('#btnBukaPelunasanPool');
      var depCard = e.target.closest('#rekapDepositCard');
      if (lunPool || (depCard && !e.target.closest('#btnBukaTambahDeposit'))) {
        bukaModalPelunasan();
        return;
      }

      var lun = e.target.closest('[data-lunasi-id]');
      if (lun) {
        bukaModalPelunasan(lun.dataset.lunasiId);
        return;
      }

      // Tutup Modal Pelunasan
      var closeMp = e.target.closest('[data-close-mp]');
      if (closeMp) {
        tutupModalPelunasan();
        return;
      }

      // Filter Checklist Pelunasan (Semua | Owner | Mitra)
      var mpf = e.target.closest('[data-mpfilter]');
      if (mpf) {
        poolFilter = mpf.dataset.mpfilter;
        document.querySelectorAll('#mpFilterChips .chip').forEach(function (c) {
          c.classList.toggle('on', c === mpf);
        });
        renderMpChecklist();
        kalkulasiPoolPelunasan();
        return;
      }

      // Pilih Semua Garapan di Checklist
      var btnSelAll = e.target.closest('#mpBtnSelectAll');
      if (btnSelAll) {
        var cbs = document.querySelectorAll('#mpChecklistContainer .mp-check-input');
        cbs.forEach(function (cb) {
          var tid = cb.dataset.mpTid;
          if (tid) {
            selectedPoolTaskIds[tid] = true;
            cb.checked = true;
            var item = cb.closest('.mp-check-item');
            if (item) item.classList.add('selected');
          }
        });
        kalkulasiPoolPelunasan();
        return;
      }

      // Batal Semua Pilihan di Checklist
      var btnDeselAll = e.target.closest('#mpBtnDeselectAll');
      if (btnDeselAll) {
        var cbs2 = document.querySelectorAll('#mpChecklistContainer .mp-check-input');
        cbs2.forEach(function (cb) {
          var tid = cb.dataset.mpTid;
          if (tid) {
            delete selectedPoolTaskIds[tid];
            cb.checked = false;
            var item = cb.closest('.mp-check-item');
            if (item) item.classList.remove('selected');
          }
        });
        kalkulasiPoolPelunasan();
        return;
      }

      // Klik Item Checklist Garapan
      var checkItem = e.target.closest('.mp-check-item');
      if (checkItem) {
        var tidItem = checkItem.dataset.mpTid;
        if (tidItem) {
          var isNowSelected = !selectedPoolTaskIds[tidItem];
          if (isNowSelected) selectedPoolTaskIds[tidItem] = true;
          else delete selectedPoolTaskIds[tidItem];

          checkItem.classList.toggle('selected', isNowSelected);
          var cbItem = checkItem.querySelector('.mp-check-input');
          if (cbItem) cbItem.checked = isNowSelected;

          kalkulasiPoolPelunasan();
        }
        return;
      }

      // Konfirmasi Pelunasan Pool
      var konfMp = e.target.closest('#mpBtnKonfirmasi');
      if (konfMp) {
        konfirmasiPelunasan();
        return;
      }

      // Buka Modal Tambah Deposit (dari Rekap atau dari Modal Pelunasan atau tombol alert deposit kurang)
      var bukaDep = e.target.closest('#btnBukaTambahDeposit') || e.target.closest('#mpBtnQuickTopup') || e.target.closest('#mpBtnIsiDepositKurang');
      if (bukaDep) {
        bukaModalDeposit();
        return;
      }

      // Tutup Modal Deposit
      var closeMd = e.target.closest('[data-close-md]');
      if (closeMd) {
        tutupModalDeposit();
        return;
      }

      // Quick chip tambah deposit (+50rb, +100rb, etc)
      var qDep = e.target.closest('[data-quick-dep]');
      if (qDep) {
        var inpNom = $('#mdInputNominal');
        if (inpNom) {
          var curVal = num(inpNom.value) || 0;
          inpNom.value = curVal + num(qDep.dataset.quickDep);
        }
        return;
      }

      // Simpan Tambah Deposit
      var simpanDep = e.target.closest('#mdBtnSimpan');
      if (simpanDep) {
        simpanTambahDeposit();
        return;
      }

      // Legacy fallback draft
      var tambah = e.target.closest('#rjTambahGarapan');
      if (tambah) { w.Ronce.tambahDraftJob(); return; }
      var kirim = e.target.closest('#rjSimpan');
      if (kirim) { w.Ronce.kirimDraftJobs(); return; }
      var pribadi = e.target.closest('#rjPribadi');
      if (pribadi) { w.Ronce.catatPribadi(); return; }
      var del = e.target.closest('[data-draft-del]');
      if (del) { w.Ronce.hapusDraftJob(parseInt(del.dataset.draftDel, 10)); return; }
    });

    // Rekap filter (Belum Lunas & Sudah Lunas)
    document.addEventListener('click', function (e) {
      var f = e.target.closest('[data-rfilter]');
      if (f) {
        filter = f.dataset.rfilter;
        renderRekap();
        return;
      }
      var mf = e.target.closest('[data-mfilter]');
      if (mf) {
        filter = mf.dataset.mfilter;
        renderRekap();
        return;
      }
    });

    // Tugas actions (delegated) — mitra lapor selesai, request garapan, respon owner, ajukan pelunasan, BON
    document.addEventListener('click', function (e) {
      var done = e.target.closest('[data-rt-done]');
      if (done) { selesaiTugas(done.dataset.rtDone); return; }
      var ps = e.target.closest('[data-pribadi-selesai]');
      if (ps) { w.Ronce.selesaiPribadi(ps.dataset.pribadiSelesai); return; }
      var pd = e.target.closest('[data-pribadi-del]');
      if (pd) { hapusPribadi(pd.dataset.pribadiDel); return; }
      var reqBtn = e.target.closest('#mtBtnRequestGarapan');
      if (reqBtn) { handleRequestGarapanMitra(); return; }
      var ajBtn = e.target.closest('[data-ajukan-btn]');
      if (ajBtn) { ajukanSatuTugas(ajBtn.dataset.ajukanBtn); return; }
      var btnResp = e.target.closest('[data-btn-respon]');
      if (btnResp) {
        e.stopPropagation();
        var rid = btnResp.dataset.btnRespon;
        var menu = $('#dropdown-req-' + rid);
        var allMenus = document.querySelectorAll('.dropdown-respon-menu');
        allMenus.forEach(function (m) {
          if (m !== menu) m.style.display = 'none';
        });
        if (menu) {
          menu.style.display = (menu.style.display === 'none' || !menu.style.display) ? 'block' : 'none';
        }
        return;
      }
      var optResp = e.target.closest('[data-set-respon]');
      if (optResp) {
        e.stopPropagation();
        var val = optResp.dataset.setRespon;
        var qid = optResp.dataset.reqId;
        data.jobRequests = data.jobRequests || [];
        var r = data.jobRequests.find(function (item) { return item.id === qid; });
        if (r) {
          r.status = val;
          r.respon = (val === 'belum_ada' ? 'Belum ada garapan' : 'Proses input garapan');
          r.updatedAt = new Date().toISOString();
          catat('Owner respon ' + r.mitraName + ': ' + r.respon);
          simpan();
          w.App.toast('Respon terkirim: ' + r.respon);
          renderOwnerJobRequests();
        }
        document.querySelectorAll('.dropdown-respon-menu').forEach(function (m) { m.style.display = 'none'; });
        return;
      }
      if (!e.target.closest('.owner-respon-wrap')) {
        document.querySelectorAll('.dropdown-respon-menu').forEach(function (m) { m.style.display = 'none'; });
      }
      var mj = e.target.closest('#mtAjukan');
      if (mj) { ajukanPembayaran(); return; }
      var bonBtn = e.target.closest('[data-bon-ajukan]');
      if (bonBtn) {
        var amt = nomorBonDari(bonBtn);
        if (amt <= 0) { w.App.toast('Isi nominal BON dulu'); return; }
        /* Owner = pencatat/persetuju: langsung catat. Mitra = mengajukan. */
        if (adalahOwner()) catatBonLangsung(bonBtn.dataset.bonAjukan, amt);
        else ajukanBon(bonBtn.dataset.bonAjukan, amt);
        renderKasbon();
        return;
      }
      /* Owner merespons pengajuan BON mitra. */
      var bok = e.target.closest('[data-bon-ok]');
      if (bok) { setujuiBon(bok.dataset.bonOk); return; }
      var bno = e.target.closest('[data-bon-no]');
      if (bno) { tolakBon(bno.dataset.bonNo); return; }
    });
    // Filter mitra dropdown di tab Rekap + ceklist garapan selesai (mitra) + tanggal kalender
    document.addEventListener('change', function (e) {
      var tglInp = e.target.closest('#rjTanggal');
      if (tglInp) {
        updateTanggalLabel();
        return;
      }
      var cd = e.target.closest('.mt-pilih-direct');
      if (cd) {
        if (cd.checked) {
          ajukanSatuTugas(cd.dataset.ajukanId);
        }
        return;
      }
      var c = e.target.closest('.mt-pilih');
      if (c) {
        if (c.checked) terpilih[c.dataset.pid] = 1; else delete terpilih[c.dataset.pid];
        updateAjukanBtn();   /* perbarui label "Ajukan Pelunasan (N)" + sorotan baris */
        return;
      }
      var kp = e.target.closest('#kasbonMitraPick');
      if (kp) { kasbonMitraPick = kp.value; renderKasbon(); return; }
      var mf = e.target.closest('#ronceMitraFilter');
      if (mf) { selectedMitraFilter = mf.value; renderRekap(); }
    });


    // Setting actions
    var ta = $('#rsTambah');
    if (ta) ta.addEventListener('click', tambahGarapan);
    var tm = $('#rsTambahMitra');
    if (tm) tm.addEventListener('click', tambahMitra);
    var gp = $('#rsGantiPin');
    if (gp) gp.addEventListener('click', gantiPin);
    document.addEventListener('click', function (e) {
      var ex = e.target.closest('[data-rexit]');
      if (ex) { logout(); return; }
      var rl = e.target.closest('[data-rlink]');
      if (rl) { salinLink(rl.dataset.rlink); return; }
      var rw = e.target.closest('[data-rwa]');
      if (rw) {
        var mu = cariMitra(rw.dataset.rwa);
        if (mu) { if (mu.wa) kirimLinkWa(mu); else salinLink(mu.id); }
        return;
      }
      var rd = e.target.closest('[data-rdeluser]');
      if (rd) { hapusMitra(rd.dataset.rdeluser); return; }
      var rrp = e.target.closest('[data-rresetpin]');
      if (rrp) { resetPinMitra(rrp.dataset.rresetpin); return; }
      var rp = e.target.closest('[data-rpay]');
      if (rp) { bayarPengajuan(rp.dataset.rpay); return; }
      var sg = e.target.closest('[data-rs-set]');
      if (sg) { toggleSet(sg.dataset.rsSet); return; }
      var dg = e.target.closest('[data-rs-del]');
      if (dg) { hapusGarapan(dg.dataset.rsDel); return; }
    });
  }

  w.Ronce = {
    init: init,
    onShow: function () {
      if (sesi) { showApp(); } else { showLogin(); }
      try { if (w.RonceSync && w.RonceSync.tarik) w.RonceSync.tarik(true); } catch (e) {}
    },
    mainTab: function () { return mainTabAktif; },
    setMainTab: function (k) { mainTabAktif = k; renderMainTab(); },
    _data: function () { return data; },
    _muat: muat, _simpan: simpan,
    _doc: doc, _gabung: gabung, _refresh: refresh, _hashPinMitra: hashPinMitra, _verifikasiPinMitra: verifikasiPinMitra, _pasangPin: pasangPin,
    feeOtomatis: feeOtomatis, hargaPerSet: hargaPerSet,
    saldoMitra: saldoMitra, rekapMitra: rekapMitra,
    dalamPeriode: dalamPeriode,
    tambahDraftJob: tambahDraftJob,
    kirimDraftJobs: kirimDraftJobs,
    hapusDraftJob: hapusDraftJob,
    renderDraft: renderDraft,
    catatPribadi: catatPribadi,
    selesaiPribadi: selesaiPribadi,
    hapusPribadi: hapusPribadi,
    submitGarapan: submitGarapan,
    bukaModalPelunasan: bukaModalPelunasan,
    tutupModalPelunasan: tutupModalPelunasan,
    kalkulasiPoolPelunasan: kalkulasiPoolPelunasan,
    konfirmasiPelunasan: konfirmasiPelunasan,
    renderGarapanCard: renderGarapanCard,
    perbaikiTanggalPelunasanLama: perbaikiTanggalPelunasanLama,
    bukaModalDeposit: bukaModalDeposit,
    tutupModalDeposit: tutupModalDeposit,
    simpanTambahDeposit: simpanTambahDeposit,
    hapusTask: hapusTask,
    lunasiGarapan: bukaModalPelunasan,
    isTaskLunas: isTaskLunas,
    syncRoncePribadiToCashflow: syncRoncePribadiToCashflow,
    syncAllCompletedPribadi: syncAllCompletedPribadi,
    ajukanBon: ajukanBon,
    catatBonLangsung: catatBonLangsung,
    setujuiBon: setujuiBon,
    tolakBon: tolakBon,
    _draftJobs: function () { return draftJobs; }
  };
})(window);
