/* =========================================================
   notes.js — Catatan pengingat (teks + voice note) dengan Skala Prioritas
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var S = w.Store, TG = w.TG, Voice = w.Voice, AudioDB = S.AudioDB, Notes = S.Notes;

  var el = {};
  var filter = 'all';
  var currentPriority = 'mid'; // 'high' | 'mid' | 'slow'
  var pendingAudio = null;     // {blob, dur, url}
  var inSheet = null;
  var notesPool = [];          // pool sementara tambah catatan & pengingat
  var editing = null;

  var CHK_OPEN = '☐ ';
  var CHK_DONE = '☑ ';
  var NOTE_SNOOZE_KEY = 'calm_notes_alarm_snooze';
  var NOTE_SNOOZE_MS = 5 * 60 * 1000;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- Checklist per kalimat / baris ---------------- */
  function parseChecklistLine(line) {
    var ln = String(line == null ? '' : line);
    var mDone = ln.match(/^\s*(?:☑|✅|\[[xX]\])\s?(.*)$/);
    if (mDone) {
      return { isChecklist: true, checked: true, label: mDone[1] };
    }
    var mOpen = ln.match(/^\s*(?:☐|⬜|\[\s?\])\s?(.*)$/);
    if (mOpen) {
      return { isChecklist: true, checked: false, label: mOpen[1] };
    }
    return { isChecklist: false, checked: false, label: ln };
  }

  function hasChecklistPrefix(line) {
    return parseChecklistLine(line).isChecklist;
  }

  function normalizeChecklistText(raw) {
    var src = String(raw == null ? '' : raw).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!src.trim()) return '';
    var lines = src.split('\n');
    var kept = [];
    lines.forEach(function (ln) {
      var p = parseChecklistLine(ln);
      if (p.isChecklist) {
        if (!p.label.trim()) return;
        kept.push((p.checked ? CHK_DONE : CHK_OPEN) + p.label.replace(/\s+$/, ''));
      } else {
        if (!ln.trim()) return;
        kept.push(ln.replace(/\s+$/, ''));
      }
    });
    return kept.join('\n').trim();
  }

  function bindChecklistInput(textareaEl) {
    if (!textareaEl || textareaEl._chkBound) return;
    textareaEl._chkBound = true;
    textareaEl._prevVal = String(textareaEl.value || '');

    textareaEl.addEventListener('focus', function () {
      var v = String(textareaEl.value || '');
      if (!v.trim()) {
        textareaEl.value = CHK_OPEN;
        textareaEl._prevVal = CHK_OPEN;
        try {
          textareaEl.setSelectionRange(CHK_OPEN.length, CHK_OPEN.length);
        } catch (eSel) {}
      } else {
        textareaEl._prevVal = v;
      }
    });

    textareaEl.addEventListener('blur', function () {
      var v = String(textareaEl.value || '');
      if (/^[\s]*(?:☐|⬜|\[\s?\])[\s]*$/.test(v) || !v.trim()) {
        textareaEl.value = '';
        textareaEl._prevVal = '';
      }
    });

    textareaEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        var v = String(textareaEl.value || '');
        var start = typeof textareaEl.selectionStart === 'number' ? textareaEl.selectionStart : v.length;
        var end = typeof textareaEl.selectionEnd === 'number' ? textareaEl.selectionEnd : v.length;
        var insert = '\n' + CHK_OPEN;
        var next = v.slice(0, start) + insert + v.slice(end);
        textareaEl.value = next;
        textareaEl._prevVal = next;
        var caret = start + insert.length;
        try {
          textareaEl.setSelectionRange(caret, caret);
        } catch (eSel) {}
        try {
          textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
        } catch (eEvt) {}
      }
    });

    textareaEl.addEventListener('input', function () {
      var raw = String(textareaEl.value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      var prev = String(textareaEl._prevVal || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      var sel = typeof textareaEl.selectionStart === 'number' ? textareaEl.selectionStart : raw.length;

      if (raw === prev) return;

      // 1. User mulai mengetik dari keadaan kosong / belum ada awalan checkbox (termasuk IME HP)
      if (!prev && raw && !/^[\n\r]/.test(raw) && !hasChecklistPrefix(raw)) {
        var linesInit = raw.split('\n').map(function (ln) {
          return (!ln || hasChecklistPrefix(ln)) ? ln : (CHK_OPEN + ln);
        });
        var joinedInit = linesInit.join('\n');
        textareaEl.value = joinedInit;
        textareaEl._prevVal = joinedInit;
        try {
          textareaEl.setSelectionRange(sel + CHK_OPEN.length, sel + CHK_OPEN.length);
        } catch (eSel) {}
        return;
      }

      // 2. User menekan Enter pada soft keyboard / menempel multi-baris
      var oldLines = prev ? prev.split('\n') : [''];
      var newLines = raw ? raw.split('\n') : [''];
      if (newLines.length > oldLines.length) {
        var addedDelta = 0;
        var curOffset = 0;
        var updatedLines = newLines.map(function (ln, idx) {
          var lineStart = curOffset;
          curOffset += ln.length + 1;
          // Baris pertama tetap sesuai inputan awal kecuali paste multi-baris dari kosong
          if (idx === 0 && oldLines[0] !== '') return ln;
          if (!hasChecklistPrefix(ln)) {
            var prefixed = CHK_OPEN + ln;
            if (lineStart <= sel) {
              addedDelta += CHK_OPEN.length;
            }
            return prefixed;
          }
          return ln;
        });
        var joined = updatedLines.join('\n');
        if (joined !== raw) {
          textareaEl.value = joined;
          textareaEl._prevVal = joined;
          var nextCaret = Math.min(joined.length, sel + addedDelta);
          try {
            textareaEl.setSelectionRange(nextCaret, nextCaret);
          } catch (eSel) {}
          return;
        }
      }

      textareaEl._prevVal = raw;
    });
  }

  function renderChecklistContent(text, noteId, options) {
    var opts = options || {};
    var str = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!str) return '';
    var lines = str.split('\n');
    var hasAny = lines.some(hasChecklistPrefix);
    if (!hasAny) {
      return opts.pool
        ? '<div class="note-pool-item-text">' + esc(str) + '</div>'
        : '<div class="item-title">' + esc(str) + '</div>';
    }

    var toggleAttr = opts.alarm ? 'data-alarm-line-toggle' : 'data-line-toggle';
    var idxAttr = opts.alarm ? 'data-alarm-line-idx' : 'data-line-idx';

    var rowsHtml = lines.map(function (ln, idx) {
      var p = parseChecklistLine(ln);
      if (p.isChecklist) {
        if (!p.label.trim() && lines.length > 1) return '';
        if (opts.pool) {
          return '<div class="note-chk-row is-readonly' + (p.checked ? ' checked' : '') + '">' +
            '<span class="note-chk-box" aria-hidden="true">' + (p.checked ? '✓' : '') + '</span>' +
            '<span class="note-chk-txt">' + esc(p.label || '') + '</span>' +
          '</div>';
        }
        return '<button type="button" class="note-chk-row' + (p.checked ? ' checked' : '') + '" ' +
          toggleAttr + '="' + esc(noteId) + '" ' + idxAttr + '="' + idx + '" ' +
          'aria-pressed="' + (p.checked ? 'true' : 'false') + '">' +
          '<span class="note-chk-box" aria-hidden="true">' + (p.checked ? '✓' : '') + '</span>' +
          '<span class="note-chk-txt">' + esc(p.label || '') + '</span>' +
        '</button>';
      }
      if (!ln.trim()) return '';
      return '<div class="note-chk-plain">' + esc(ln) + '</div>';
    }).join('');

    return '<div class="note-chk-list' + (opts.pool ? ' is-pool' : '') + '">' + rowsHtml + '</div>';
  }

  function toggleNoteLine(noteId, lineIdx) {
    var n = S.Notes.all().filter(function (x) { return x.id === noteId; })[0];
    if (!n || !n.text) return null;
    var lines = String(n.text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    var idx = Number(lineIdx);
    if (isNaN(idx) || idx < 0 || idx >= lines.length) return null;

    var p = parseChecklistLine(lines[idx]);
    if (!p.isChecklist) return null;

    var nextChecked = !p.checked;
    lines[idx] = (nextChecked ? CHK_DONE : CHK_OPEN) + p.label;
    var updatedText = lines.join('\n');
    S.Notes.update(noteId, { text: updatedText });

    var chkLines = lines.map(parseChecklistLine).filter(function (x) { return x.isChecklist; });
    var allChecked = chkLines.length > 0 && chkLines.every(function (x) { return x.checked; });
    var latest = S.Notes.all().filter(function (x) { return x.id === noteId; })[0] || n;

    if (allChecked && !latest.done) {
      S.Notes.toggle(noteId);
      clearNoteAlarmSnooze(noteId);
      if (TG && TG.haptic) TG.haptic('success');
    } else if (!allChecked && latest.done) {
      S.Notes.toggle(noteId);
      if (TG && TG.haptic) TG.haptic('select');
    } else {
      if (TG && TG.haptic) TG.haptic('select');
    }

    if (w.Sync && typeof w.Sync.push === 'function') {
      try { w.Sync.push(); } catch (eSync) {}
    }
    return S.Notes.all().filter(function (x) { return x.id === noteId; })[0] || latest;
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = String(Math.floor(sec / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    return m + ':' + s;
  }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d)) return '';
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    var time = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (sameDay) return 'Hari ini ' + time;
    var opt = { weekday: 'short', day: 'numeric', month: 'short' };
    return d.toLocaleDateString('id-ID', opt) + ' ' + time;
  }

  function relDue(n) {
    if (!n.remindAt) return null;
    var due = new Date(n.remindAt);
    if (isNaN(due)) return null;
    var lead = (n.leadMin || 0) * 60000;
    var fireAt = new Date(due.getTime() - lead);
    return { due: due, fireAt: fireAt };
  }

  function setPriority(prio) {
    currentPriority = prio || 'mid';
    var chips = document.querySelectorAll('.priority-chip');
    chips.forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.prio === currentPriority);
    });
  }

  /* ---------------- Audio helpers ---------------- */
  function setPending(blob, dur) {
    if (pendingAudio && pendingAudio.url) URL.revokeObjectURL(pendingAudio.url);
    pendingAudio = { blob: blob, dur: dur, url: URL.createObjectURL(blob) };
    if (el.preview) el.preview.classList.remove('hidden');
    if (el.prevLabel) el.prevLabel.textContent = 'Rekaman ' + fmt(dur);
  }
  function clearPending() {
    if (pendingAudio && pendingAudio.url) URL.revokeObjectURL(pendingAudio.url);
    pendingAudio = null;
    if (el.preview) el.preview.classList.add('hidden');
    if (el.icoPlay) el.icoPlay.classList.remove('hidden');
    if (el.icoPause) el.icoPause.classList.add('hidden');
  }

  /* ---------------- Render ---------------- */
  function matches(n) {
    if (filter === 'done') return n.done;
    if (filter === 'pending') return !n.done;
    if (filter === 'prio-high') return (n.priority || 'mid') === 'high';
    if (filter === 'prio-mid') return (n.priority || 'mid') === 'mid';
    if (filter === 'prio-slow') return (n.priority || 'mid') === 'slow';
    if (filter === 'today') {
      if (n.done) return false;
      if (n.remindAt) {
        var d = new Date(n.remindAt);
        if (!isNaN(d) && d.toDateString() === new Date().toDateString()) return true;
      }
      var c = (n.createdAt || '').slice(0, 10);
      return c === S.todayStr();
    }
    return true;
  }

  function audioBlock(n) {
    if (!n.audioId) return '';
    var m = n.audioMeta || {};
    var dur = m.dur || 0;
    return '<div class="item-audio" data-audio="' + esc(n.id) + '">' +
      '<button class="mini-btn" data-play="' + esc(n.id) + '">▶ Putar</button>' +
      '<span>Voice note' + (dur ? ' · ' + fmt(dur) : '') + '</span>' +
      '</div>';
  }

  function render() {
    var list = S.Notes.all().filter(matches);
    list.sort(function (a, b) {
      if (!!a.done !== !!b.done) return a.done ? 1 : -1;
      // Urutkan prioritas: High (3), Mid (2), Slow (1)
      var prioWeight = { high: 3, mid: 2, slow: 1 };
      var pa = prioWeight[a.priority || 'mid'] || 2;
      var pb = prioWeight[b.priority || 'mid'] || 2;
      if (pa !== pb) return pb - pa;

      if (a.remindAt && b.remindAt) return new Date(a.remindAt) - new Date(b.remindAt);
      if (a.remindAt) return -1;
      if (b.remindAt) return 1;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    var dueNow = countDue();
    updateBadge(dueNow);

    if (!el.list) return;

    if (!list.length) {
      el.list.innerHTML = '<div class="empty"><b>Belum ada catatan</b>' +
        'Ketik catatan di atas (otomatis ada checkbox tiap baris), pilih prioritas, atau tekan <b>Rekam</b> untuk voice note.</div>';
      return;
    }

    el.list.innerHTML = list.map(function (n) {
      var d = relDue(n);
      var overdue = d && !n.done && d.fireAt <= new Date();
      var soon = d && !n.done && d.fireAt > new Date() && d.fireAt - new Date() < 3600000;
      var prio = n.priority || 'mid';
      var cls = 'item item-prio-' + prio + (n.done ? ' done' : '') + (overdue ? ' due' : '');
      var sub = [];

      // Badge Skala Prioritas
      if (prio === 'high') {
        sub.push('<span class="tag tag-prio-high">🔴 High</span>');
      } else if (prio === 'slow') {
        sub.push('<span class="tag tag-prio-slow">🔵 Slow</span>');
      } else {
        sub.push('<span class="tag tag-prio-mid">🟡 Mid</span>');
      }

      var remAt = n.remindAt || n.remindAtSaved;
      if (remAt) {
        var rep = { none: '', daily: ' · harian', weekly: ' · mingguan', biweekly: ' · 2 mingguan',
          monthly: ' · bulanan', yearly: ' · tahunan' }[n.repeat] || '';
        sub.push('<span class="tag' + (n.done ? ' ok' : overdue ? ' danger' : soon ? ' warn' : '') + '">⏰ ' +
          esc(fmtDate(remAt)) + esc(rep) + '</span>');
      } else {
        sub.push('<span class="tag">📝 ' + esc(fmtDate(n.createdAt) || 'catatan') + '</span>');
      }
      if (n.done) {
        sub.push('<span class="tag ok">✓ Selesai</span>');
      }
      return '<div class="' + cls + '" data-id="' + esc(n.id) + '">' +
        '<button class="chk' + (n.done ? ' on' : '') + '" data-toggle="' + esc(n.id) + '" aria-label="' + (n.done ? 'Tandai belum selesai' : 'Tandai selesai') + '" title="' + (n.done ? 'Selesai' : 'Belum selesai') + '">' +
        '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>' +
        '</button>' +
        '<div class="item-body">' +
        renderChecklistContent(n.text, n.id) +
        audioBlock(n) +
        '<div class="item-sub">' + sub.join('') + '</div>' +
        '</div>' +
        '<div class="item-actions">' +
        '<button class="icon-btn sm" data-edit="' + esc(n.id) + '" aria-label="Ubah">✎</button>' +
        '<button class="icon-btn sm" data-del="' + esc(n.id) + '" aria-label="Hapus">🗑</button>' +
        '</div></div>';
    }).join('');
  }

  function countDue() {
    var now = new Date(), c = 0;
    S.Notes.all().forEach(function (n) {
      if (n.done) return;
      var d = relDue(n);
      if (d && d.fireAt <= now) c++;
    });
    return c;
  }

  function updateBadge(n) {
    if (el.badge) {
      el.badge.textContent = n;
      el.badge.classList.toggle('hidden', n <= 0);
    }
    var wfBadge = $('#wfNotesBadge');
    if (wfBadge) {
      wfBadge.textContent = n;
      wfBadge.classList.toggle('hidden', n <= 0);
    }
  }

  /* ---------------- Pool Sementara Catatan & Pengingat ---------------- */
  var DISK_ICON_HTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path>' +
    '<polyline points="17 21 17 13 7 13 7 21"></polyline>' +
    '<polyline points="7 3 7 8 15 8"></polyline>' +
  '</svg>';

  function renderSaveBtn() {
    if (!el.btnSave) return;
    el.btnSave.innerHTML = DISK_ICON_HTML;
    if (editing) {
      el.btnSave.title = 'Ubah Catatan';
      el.btnSave.setAttribute('aria-label', 'Ubah Catatan');
    } else if (notesPool.length > 0) {
      el.btnSave.title = 'Simpan Semua (' + notesPool.length + ')';
      el.btnSave.setAttribute('aria-label', 'Simpan Semua Catatan di Pool');
    } else {
      el.btnSave.title = 'Simpan Catatan';
      el.btnSave.setAttribute('aria-label', 'Simpan Catatan');
    }
  }

  function renderNotesPool() {
    if (!el.poolCard || !el.poolList) return;
    if (!notesPool.length) {
      el.poolCard.classList.add('hidden');
      el.poolList.innerHTML = '';
      if (el.poolCount) el.poolCount.textContent = '0';
      renderSaveBtn();
      return;
    }
    el.poolCard.classList.remove('hidden');
    if (el.poolCount) el.poolCount.textContent = notesPool.length + ' item';
    renderSaveBtn();

    el.poolList.innerHTML = notesPool.map(function (item, idx) {
      var tags = [];
      var p = item.priority || 'mid';
      if (p === 'high') tags.push('🔴 High');
      else if (p === 'slow') tags.push('🔵 Slow');
      else tags.push('🟡 Mid');

      if (item.audio) {
        tags.push('🎙 Voice Note');
      }
      var rem = item.remindAt;
      if (rem) {
        tags.push('⏰ ' + fmtDate(rem));
      }
      var bodyHtml = item.text
        ? renderChecklistContent(item.text, 'pool-' + idx, { pool: true })
        : '<div class="note-pool-item-text">' + esc(item.audio ? 'Voice Note' : 'Catatan') + '</div>';
      return '<div class="note-pool-item" data-idx="' + idx + '">' +
        '<div class="note-pool-item-content">' +
          bodyHtml +
          (tags.length ? '<div class="note-pool-item-sub">' + tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
        '</div>' +
        '<button type="button" class="note-pool-del-btn" data-pool-del="' + idx + '" aria-label="Hapus dari pool" title="Hapus">✕</button>' +
      '</div>';
    }).join('');
  }

  function addNoteToPool() {
    if (editing) {
      w.App.toast('Selesaikan ubah catatan terlebih dahulu');
      return;
    }
    var text = normalizeChecklistText(el.text.value);
    if (!text && !pendingAudio) {
      TG.haptic('warning');
      w.App.toast('Tulis catatan atau rekam suara dulu ya');
      return;
    }
    var item = {
      text: text,
      priority: currentPriority || 'mid',
      remindAt: collectReminder(),
      repeat: el.rmRepeat.value,
      leadMin: Number(el.rmLead.value) || 0,
      audio: pendingAudio ? { blob: pendingAudio.blob, dur: pendingAudio.dur, url: pendingAudio.url } : null
    };
    notesPool.push(item);

    // Reset input komposer tanpa mematikan URL audio yang disimpan di pool
    pendingAudio = null;
    if (el.preview) el.preview.classList.add('hidden');
    if (el.icoPlay) el.icoPlay.classList.remove('hidden');
    if (el.icoPause) el.icoPause.classList.add('hidden');
    el.text.value = '';
    el.text._prevVal = '';
    el.remindBox.classList.add('hidden');
    el.remindLabel.textContent = 'Ingatkan';
    renderNotesPool();
    TG.haptic('select');
    w.App.toast('Catatan ditambahkan ke pool');
  }

  function removeNoteFromPool(idx) {
    idx = Number(idx);
    if (idx >= 0 && idx < notesPool.length) {
      var item = notesPool[idx];
      if (item && item.audio && item.audio.url) {
        try { URL.revokeObjectURL(item.audio.url); } catch (e) {}
      }
      notesPool.splice(idx, 1);
      renderNotesPool();
      TG.haptic('select');
    }
  }

  function clearNotesPool() {
    notesPool.forEach(function (item) {
      if (item.audio && item.audio.url) {
        try { URL.revokeObjectURL(item.audio.url); } catch (e) {}
      }
    });
    notesPool = [];
    renderNotesPool();
    TG.haptic('select');
    w.App.toast('Pool catatan dikosongkan');
  }

  /* ---------------- Save / edit ---------------- */
  function collectReminder() {
    if (el.remindBox.classList.contains('hidden') || !el.rmDate.value) return null;
    return el.rmDate.value + 'T' + (el.rmTime.value || '09:00');
  }

  function save() {
    // JIKA ADA ITEM DI POOL:
    if (notesPool && notesPool.length > 0) {
      var curText = normalizeChecklistText(el.text.value);
      if (curText || pendingAudio) {
        notesPool.push({
          text: curText,
          priority: currentPriority || 'mid',
          remindAt: collectReminder(),
          repeat: el.rmRepeat.value,
          leadMin: Number(el.rmLead.value) || 0,
          audio: pendingAudio ? { blob: pendingAudio.blob, dur: pendingAudio.dur, url: pendingAudio.url } : null
        });
        pendingAudio = null;
      }

      var count = notesPool.length;
      notesPool.forEach(function (item) {
        var payload = {
          text: item.text,
          priority: item.priority || 'mid',
          remindAt: item.remindAt,
          repeat: item.repeat,
          leadMin: item.leadMin
        };
        var note = S.Notes.add(payload);
        if (item.audio) {
          var aid = S.uid();
          AudioDB.put(aid, item.audio.blob).catch(function (e) {
            console.warn('gagal simpan audio pool', e);
          });
          S.Notes.update(note.id, {
            audioId: aid,
            audioMeta: { dur: item.audio.dur, size: item.audio.blob.size }
          });
          if (TG.isTelegram) TG.sendData('catatan:' + note.id);
          if (item.audio.url) {
            try { URL.revokeObjectURL(item.audio.url); } catch (e) {}
          }
        }
      });

      notesPool = [];
      resetForm();
      renderNotesPool();
      render();
      TG.haptic('success');
      w.App.toast(count + ' catatan berhasil disimpan!');
      if (w.Sync && typeof w.Sync.push === 'function') {
        try { w.Sync.push(); } catch (e) {}
      }
      return;
    }

    // SIMPAN SATUAN:
    var text = normalizeChecklistText(el.text.value);
    if (!text && !pendingAudio) {
      TG.haptic('warning');
      w.App.toast('Tulis catatan atau rekam dulu ya');
      return;
    }
    var payload = {
      text: text,
      priority: currentPriority || 'mid',
      remindAt: collectReminder(),
      repeat: el.rmRepeat.value,
      leadMin: Number(el.rmLead.value) || 0
    };

    if (pendingAudio && !pendingAudio.id) pendingAudio.id = S.uid();

    var wasEditing = editing;
    var noteId = editing;
    if (noteId) {
      clearNoteAlarmSnooze(noteId);
      S.Notes.update(noteId, payload);
    } else {
      noteId = S.Notes.add(payload).id;
    }

    if (pendingAudio) {
      var aid = pendingAudio.id;
      AudioDB.put(aid, pendingAudio.blob).catch(function (e) {
        console.warn('gagal simpan audio', e);
      });
      S.Notes.update(noteId, {
        audioId: aid,
        audioMeta: { dur: pendingAudio.dur, size: pendingAudio.blob.size }
      });
      if (TG.isTelegram) TG.sendData('catatan:' + noteId);
      clearPending();
    }

    resetForm();
    render();
    TG.haptic('success');
    w.App.toast(wasEditing ? 'Catatan diubah' : 'Catatan tersimpan');
    if (w.Sync && typeof w.Sync.push === 'function') {
      try { w.Sync.push(); } catch (e) {}
    }
  }

  function resetForm() {
    editing = null;
    if (el.text) {
      el.text.value = '';
      el.text._prevVal = '';
    }
    setPriority('mid');
    el.remindBox.classList.add('hidden');
    el.remindLabel.textContent = 'Ingatkan';
    if (el.btnAddPool) el.btnAddPool.classList.remove('hidden');
    renderSaveBtn();
    clearPending();
  }

  function startEdit(id) {
    var n = S.Notes.all().filter(function (x) { return x.id === id; })[0];
    if (!n) return;
    editing = id;
    if (el.btnAddPool) el.btnAddPool.classList.add('hidden');
    el.text.value = n.text || '';
    el.text._prevVal = el.text.value;
    setPriority(n.priority || 'mid');
    if (n.remindAt) {
      el.remindBox.classList.remove('hidden');
      el.remindLabel.textContent = 'Ingatkan ✓';
      var d = new Date(n.remindAt);
      el.rmDate.value = S.todayStr(d);
      el.rmTime.value = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      el.rmRepeat.value = n.repeat || 'none';
      el.rmLead.value = String(n.leadMin == null ? 5 : n.leadMin);
    }
    renderSaveBtn();
    w.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function cancelEdit() {
    resetForm();
  }

  /* ---------------- Alarm Bersuara Pengingat Noted (Ulang tiap 5 menit sampai dicentang) ---------------- */
  var _noteAlarmModal = null;
  var _noteAlarmHits = [];
  var _noteAlarmCtx = null;
  var _noteAlarmLoopTimer = null;
  var _noteAlarmActive = false;
  var _noteAlarmUnlockHandler = null;

  function readNoteSnoozeMap() {
    try {
      var raw = localStorage.getItem(NOTE_SNOOZE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeNoteSnoozeMap(map) {
    try {
      localStorage.setItem(NOTE_SNOOZE_KEY, JSON.stringify(map || {}));
    } catch (e) {}
  }

  function snoozeNoteAlarm(ids) {
    var map = readNoteSnoozeMap();
    var now = Date.now();
    (ids || []).forEach(function (id) {
      if (id) map[id] = now;
    });
    writeNoteSnoozeMap(map);
  }

  function clearNoteAlarmSnooze(id) {
    if (!id) return;
    var map = readNoteSnoozeMap();
    if (map[id] != null) {
      delete map[id];
      writeNoteSnoozeMap(map);
    }
  }

  function playNoteAlarmBurst() {
    try {
      var AC = w.AudioContext || w.webkitAudioContext;
      if (AC) {
        var ctx = _noteAlarmCtx || (_noteAlarmCtx = new AC());
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().catch(function () {});
        }
        if (ctx.state === 'running') {
          var notes = [
            { f: 783.99, t: 0.00, d: 0.14 },
            { f: 1046.50, t: 0.16, d: 0.14 },
            { f: 1318.51, t: 0.32, d: 0.16 },
            { f: 1046.50, t: 0.52, d: 0.22 }
          ];
          notes.forEach(function (nt) {
            var o = ctx.createOscillator();
            var g = ctx.createGain();
            o.type = 'triangle';
            o.frequency.value = nt.f;
            var start = ctx.currentTime + nt.t;
            g.gain.setValueAtTime(0.001, start);
            g.gain.linearRampToValueAtTime(0.24, start + 0.02);
            g.gain.exponentialRampToValueAtTime(0.001, start + nt.d);
            o.connect(g);
            g.connect(ctx.destination);
            o.start(start);
            o.stop(start + nt.d + 0.02);
          });
        }
      }
    } catch (eAud) {}
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([240, 110, 240, 110, 240]);
      }
    } catch (eVib) {}
    try {
      if (TG && TG.haptic) TG.haptic('warning');
    } catch (eHap) {}
  }

  function detachNoteAlarmUnlock() {
    if (_noteAlarmUnlockHandler && typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', _noteAlarmUnlockHandler, true);
      document.removeEventListener('keydown', _noteAlarmUnlockHandler, true);
      _noteAlarmUnlockHandler = null;
    }
  }

  function startNoteAlarmSound() {
    stopNoteAlarmSound();
    _noteAlarmActive = true;
    playNoteAlarmBurst();
    if (!_noteAlarmUnlockHandler && typeof document !== 'undefined') {
      _noteAlarmUnlockHandler = function () {
        if (!_noteAlarmActive) { detachNoteAlarmUnlock(); return; }
        try {
          if (_noteAlarmCtx && _noteAlarmCtx.state === 'suspended') {
            _noteAlarmCtx.resume().then(function () {
              if (_noteAlarmActive) playNoteAlarmBurst();
            }).catch(function () {});
          }
        } catch (eRes) {}
        detachNoteAlarmUnlock();
      };
      document.addEventListener('pointerdown', _noteAlarmUnlockHandler, true);
      document.addEventListener('keydown', _noteAlarmUnlockHandler, true);
    }
    _noteAlarmLoopTimer = setInterval(function () {
      if (!_noteAlarmActive || !_noteAlarmModal || !_noteAlarmModal.parentNode) {
        stopNoteAlarmSound();
        return;
      }
      playNoteAlarmBurst();
    }, 2600);
  }

  function stopNoteAlarmSound() {
    _noteAlarmActive = false;
    if (_noteAlarmLoopTimer) {
      clearInterval(_noteAlarmLoopTimer);
      _noteAlarmLoopTimer = null;
    }
    detachNoteAlarmUnlock();
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    } catch (eVib) {}
  }

  function closeNoteAlarmModal() {
    stopNoteAlarmSound();
    if (_noteAlarmModal && _noteAlarmModal.parentNode) {
      _noteAlarmModal.parentNode.removeChild(_noteAlarmModal);
    }
    _noteAlarmModal = null;
    _noteAlarmHits = [];
  }

  function getActiveDueNoteHits() {
    var now = new Date();
    var nowMs = now.getTime();
    var snoozeMap = readNoteSnoozeMap();
    var dirtySnooze = false;
    var existingIds = {};
    var hits = [];

    S.Notes.all().forEach(function (n) {
      existingIds[n.id] = true;
      if (n.done) {
        if (snoozeMap[n.id] != null) { delete snoozeMap[n.id]; dirtySnooze = true; }
        return;
      }
      if (!n.remindAt) return;
      var d = relDue(n);
      if (!d || d.fireAt > now) return;
      var snzTs = snoozeMap[n.id];
      if (snzTs && (nowMs - snzTs) < NOTE_SNOOZE_MS) return;
      hits.push(n);
    });

    Object.keys(snoozeMap).forEach(function (k) {
      if (!existingIds[k]) {
        delete snoozeMap[k];
        dirtySnooze = true;
      }
    });
    if (dirtySnooze) writeNoteSnoozeMap(snoozeMap);

    return hits;
  }

  function renderNoteAlarmModalBody() {
    if (!_noteAlarmModal) return;
    var liveIds = {};
    _noteAlarmHits.forEach(function (x) { liveIds[x.id] = true; });
    var currentHits = S.Notes.all().filter(function (n) {
      return liveIds[n.id] && !n.done;
    });
    _noteAlarmHits = currentHits;

    if (!currentHits.length) {
      closeNoteAlarmModal();
      render();
      if (w.App && w.App.toast) w.App.toast('✓ Pengingat selesai! Alarm dimatikan.', 2400, 'ok');
      return;
    }

    var listHost = _noteAlarmModal.querySelector('#noteAlarmList');
    if (listHost) {
      listHost.innerHTML = currentHits.map(function (n) {
        var prio = n.priority || 'mid';
        var prioTag = prio === 'high' ? '🔴 High' : prio === 'slow' ? '🔵 Slow' : '🟡 Mid';
        var content = n.text
          ? renderChecklistContent(n.text, n.id, { alarm: true })
          : '<div class="item-title">' + esc(n.audioId ? 'Voice note tersimpan' : 'Catatan pengingat') + '</div>';
        return '<div class="note-alarm-card" data-alarm-id="' + esc(n.id) + '">' +
          '<div class="note-alarm-meta">' +
            '<span class="tag tag-prio-' + esc(prio) + '">' + prioTag + '</span>' +
            '<span class="tag danger">⏰ ' + esc(fmtDate(n.remindAt)) + '</span>' +
          '</div>' +
          content +
          '<div class="note-alarm-card-actions">' +
            (n.audioId ? '<button type="button" class="mini-btn" data-alarm-play="' + esc(n.id) + '">▶ Putar</button>' : '') +
            '<button type="button" class="note-alarm-done-btn" data-alarm-done="' + esc(n.id) + '">✓ Centang Selesai</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
    var btnAll = _noteAlarmModal.querySelector('#noteAlarmDoneAll');
    if (btnAll) {
      btnAll.textContent = currentHits.length === 1
        ? '✓ Tandai Selesai & Matikan Alarm'
        : '✓ Tandai Semua Selesai (' + currentHits.length + ')';
    }
  }

  function showNoteAlarmPopup(hits) {
    if (!hits || !hits.length) return;
    if (_noteAlarmModal && _noteAlarmModal.parentNode) {
      _noteAlarmHits = hits.slice();
      renderNoteAlarmModalBody();
      return;
    }

    _noteAlarmHits = hits.slice();
    var overlay = document.createElement('div');
    overlay.className = 'wf-remind-modal-overlay note-alarm-overlay';
    overlay.innerHTML =
      '<div class="wf-remind-modal-box note-alarm-box" role="dialog" aria-modal="true">' +
        '<div class="wf-remind-icon ringing">🔔</div>' +
        '<div class="wf-remind-alarm-badge">🔔 Alarm Noted Aktif • Ulang tiap 5 menit sampai dicentang</div>' +
        '<h3 class="wf-remind-title">Alarm Catatan & Pengingat!</h3>' +
        '<div class="wf-remind-desc">Centang catatan yang sudah diselesaikan atau tunda 5 menit.</div>' +
        '<div class="note-alarm-list" id="noteAlarmList"></div>' +
        '<div class="wf-remind-btn-group">' +
          '<button type="button" class="wf-remind-btn wf-remind-masuk" id="noteAlarmDoneAll">✓ Tandai Selesai & Matikan Alarm</button>' +
        '</div>' +
        '<button type="button" class="wf-remind-close" id="noteAlarmSnooze">🔕 Tunda 5 Menit</button>' +
      '</div>';

    document.body.appendChild(overlay);
    _noteAlarmModal = overlay;
    renderNoteAlarmModalBody();
    startNoteAlarmSound();

    overlay.addEventListener('click', function (e) {
      var lineBtn = e.target.closest('[data-alarm-line-toggle]');
      if (lineBtn) {
        toggleNoteLine(lineBtn.dataset.alarmLineToggle, lineBtn.dataset.alarmLineIdx);
        render();
        renderNoteAlarmModalBody();
        return;
      }
      var doneBtn = e.target.closest('[data-alarm-done]');
      if (doneBtn) {
        var noteId = doneBtn.dataset.alarmDone;
        var found = S.Notes.all().filter(function (x) { return x.id === noteId; })[0];
        if (found && !found.done) {
          S.Notes.toggle(noteId);
        }
        clearNoteAlarmSnooze(noteId);
        render();
        if (w.Sync && typeof w.Sync.push === 'function') {
          try { w.Sync.push(); } catch (eSync) {}
        }
        TG.haptic('success');
        renderNoteAlarmModalBody();
        return;
      }
      var playBtn = e.target.closest('[data-alarm-play]');
      if (playBtn) {
        playById(playBtn.dataset.alarmPlay, playBtn);
      }
    });

    overlay.querySelector('#noteAlarmDoneAll').addEventListener('click', function () {
      var toComplete = _noteAlarmHits.slice();
      toComplete.forEach(function (item) {
        var found = S.Notes.all().filter(function (x) { return x.id === item.id; })[0];
        if (found && !found.done) S.Notes.toggle(item.id);
        clearNoteAlarmSnooze(item.id);
      });
      closeNoteAlarmModal();
      render();
      if (w.Sync && typeof w.Sync.push === 'function') {
        try { w.Sync.push(); } catch (eSync) {}
      }
      TG.haptic('success');
      if (w.App && w.App.toast) w.App.toast('✓ Catatan pengingat ditandai selesai! Alarm berhenti.', 2600, 'ok');
    });

    overlay.querySelector('#noteAlarmSnooze').addEventListener('click', function () {
      var ids = _noteAlarmHits.map(function (x) { return x.id; });
      snoozeNoteAlarm(ids);
      closeNoteAlarmModal();
      if (w.App && w.App.toast) w.App.toast('Alarm Noted ditunda — akan berbunyi lagi 5 menit kemudian.', 2600);
    });
  }

  /* ---------------- Pengingat jatuh tempo ---------------- */
  function checkReminders() {
    var hits = getActiveDueNoteHits();
    if (!hits.length) {
      if (_noteAlarmModal && _noteAlarmModal.parentNode) {
        renderNoteAlarmModalBody();
      }
      render();
      return;
    }

    // Jika pop-up modal lain (mis. Alarm Absensi) sedang tampil, jangan ditumpuk
    var otherOverlay = document.querySelector('.wf-remind-modal-overlay:not(.note-alarm-overlay)');
    if (otherOverlay) {
      render();
      return;
    }

    // Jika popup Noted sudah terbuka, pastikan suara & daftar tetap sinkron
    if (_noteAlarmModal && _noteAlarmModal.parentNode) {
      hits.forEach(function (h) {
        if (!_noteAlarmHits.some(function (x) { return x.id === h.id; })) {
          _noteAlarmHits.push(h);
        }
      });
      renderNoteAlarmModalBody();
      render();
      return;
    }

    try {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        var first = hits[0];
        var previewBody = hits.length === 1
          ? (normalizeChecklistText(first.text) || (first.audioId ? 'Voice note tersimpan' : 'Catatan pengingat'))
          : (hits.length + ' pengingat Noted jatuh tempo.');
        var notif = new Notification('🔔 Alarm Noted (' + hits.length + ')', {
          body: previewBody + '\nUlang tiap 5 menit sampai dicentang.',
          icon: 'assets/icons/icon-192.png',
          tag: 'notes-alarm-' + first.id,
          renotify: true,
          requireInteraction: true
        });
        notif.onclick = function () {
          try { window.focus(); } catch (eFoc) {}
          if (w.App && w.App.go) w.App.go('workflow');
          if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('noted');
          showNoteAlarmPopup(hits);
          notif.close();
        };
      }
    } catch (eNotif) {}

    if (typeof document === 'undefined' || !document.hidden) {
      showNoteAlarmPopup(hits);
    } else {
      playNoteAlarmBurst();
    }
    render();
  }

  /* ---------------- Playback list ---------------- */
  function playById(id, btn) {
    var n = S.Notes.all().filter(function (x) { return x.id === id; })[0];
    if (!n || !n.audioId) return;
    if (Voice.playURL === 'note:' + id) { Voice.stopPlay(); btn.textContent = '▶ Putar'; return; }
    AudioDB.get(n.audioId).then(function (blob) {
      if (!blob) { w.App.toast('Rekaman tidak ditemukan'); return; }
      var url = URL.createObjectURL(blob);
      Voice.play(url, function () {
        btn.textContent = '▶ Putar';
        URL.revokeObjectURL(url);
      });
      Voice.playURL = 'note:' + id;
      btn.textContent = '⏸ Berhenti';
    }).catch(function () { w.App.toast('Gagal memuat rekaman'); });
  }

  /* ---------------- Init ---------------- */
  var _inited = false;
  function init() {
    if (_inited) return;
    _inited = true;
    el.text = $('#noteText');
    el.btnSave = $('#btnSave');
    renderSaveBtn();
    el.btnMic = $('#btnMic');
    el.micLabel = $('#micLabel');
    el.recBar = $('#recBar');
    el.recTime = $('#recTime');
    el.recWave = $('#recWave');
    el.btnRecStop = $('#btnRecStop');
    el.btnRecCancel = $('#btnRecCancel');
    el.preview = $('#notePreview');
    el.prevLabel = $('#prevLabel');
    el.btnPlayPreview = $('#btnPlayPreview');
    el.icoPlay = $('#icoPlay');
    el.icoPause = $('#icoPause');
    el.btnDropAudio = $('#btnDropAudio');
    el.btnRemind = $('#btnRemind');
    el.remindLabel = $('#remindLabel');
    el.remindBox = $('#remindBox');
    el.rmDate = $('#rmDate');
    el.rmTime = $('#rmTime');
    el.rmRepeat = $('#rmRepeat');
    el.rmLead = $('#rmLead');
    el.list = $('#noteList');
    el.filter = $('#noteFilter');
    el.badge = $('#badgeNotes');

    // Prioritas selector binding
    var prioBar = $('#notePriorityBar');
    if (prioBar) {
      prioBar.addEventListener('click', function (e) {
        var chip = e.target.closest('.priority-chip');
        if (!chip) return;
        setPriority(chip.dataset.prio);
        TG.haptic('select');
      });
    }

    // Pool Sementara Catatan
    el.btnAddPool = $('#btnAddNotePool');
    el.poolCard = $('#notePoolCard');
    el.poolCount = $('#notePoolCount');
    el.poolList = $('#notePoolList');
    el.btnClearPool = $('#btnNoteClearPool');
    el.btnSaveAllPool = $('#btnNoteSaveAllPool');

    if (el.btnSave) el.btnSave.addEventListener('click', function () { save(); });
    if (el.btnAddPool) {
      el.btnAddPool.addEventListener('click', function () { addNoteToPool(); });
    }
    if (el.btnClearPool) {
      el.btnClearPool.addEventListener('click', function () { clearNotesPool(); });
    }
    if (el.btnSaveAllPool) {
      el.btnSaveAllPool.addEventListener('click', function () { save(); });
    }
    if (el.poolList) {
      el.poolList.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-pool-del]');
        if (btn) removeNoteFromPool(btn.dataset.poolDel);
      });
    }

    if (el.text) {
      bindChecklistInput(el.text);
      el.text.addEventListener('input', function () {
        if (!editing && notesPool.length > 0) {
          renderSaveBtn();
        }
      });
    }

    // Mikrofon & Speech-to-text
    if (el.btnMic) {
      if (!Voice.supported) {
        el.btnMic.classList.add('hidden');
      } else {
        el.btnMic.addEventListener('click', function () {
          if (Voice.recording) { Voice.stop(); return; }
          el.recBar.classList.remove('hidden');
          el.micLabel.textContent = 'Berhenti';
          el.btnMic.classList.add('rec');
          TG.haptic('medium');

          Voice.onDone(function (blob, dur) {
            el.recBar.classList.add('hidden');
            el.micLabel.textContent = 'Rekam';
            el.btnMic.classList.remove('rec');
            setPending(blob, dur);
            TG.haptic('success');
          });

          var initialText = el.text.value;
          Voice.start(el.recWave, el.recTime, null, function (liveTranscript) {
            if (liveTranscript) {
              var nextVal = initialText
                ? (initialText + ' ' + liveTranscript)
                : (hasChecklistPrefix(liveTranscript) ? liveTranscript : (CHK_OPEN + liveTranscript));
              el.text.value = nextVal;
              el.text._prevVal = nextVal;
              if (!editing && notesPool.length > 0) renderSaveBtn();
            }
          }).catch(function (err) {
            el.recBar.classList.add('hidden');
            el.micLabel.textContent = 'Rekam';
            el.btnMic.classList.remove('rec');
            TG.haptic('error');
            TG.alert('Tidak bisa akses mikrofon.\n\n' + (err.message || '') +
              '\n\nPastikan izin mikrofon diaktifkan di setelan aplikasi/browser.');
          });
        });

        if (el.btnRecStop) el.btnRecStop.addEventListener('click', function () { Voice.stop(); });
        if (el.btnRecCancel) {
          el.btnRecCancel.addEventListener('click', function () {
            Voice.cancel();
            el.recBar.classList.add('hidden');
            el.micLabel.textContent = 'Rekam';
            el.btnMic.classList.remove('rec');
          });
        }
      }
    }

    // Preview rekaman
    if (el.btnPlayPreview) {
      el.btnPlayPreview.addEventListener('click', function () {
        if (!pendingAudio) return;
        if (Voice.playURL === pendingAudio.url) {
          Voice.stopPlay();
          el.icoPlay.classList.remove('hidden');
          el.icoPause.classList.add('hidden');
          return;
        }
        Voice.play(pendingAudio.url, function () {
          el.icoPlay.classList.remove('hidden');
          el.icoPause.classList.add('hidden');
        });
        el.icoPlay.classList.add('hidden');
        el.icoPause.classList.remove('hidden');
      });
    }

    if (el.btnDropAudio) {
      el.btnDropAudio.addEventListener('click', function () {
        clearPending();
        TG.haptic('select');
      });
    }

    // Pengingat
    if (el.btnRemind) {
      el.btnRemind.addEventListener('click', function () {
        var on = el.remindBox.classList.contains('hidden');
        el.remindBox.classList.toggle('hidden', !on);
        el.remindLabel.textContent = on ? 'Ingatkan ✓' : 'Ingatkan';
        if (on && !el.rmDate.value) {
          var d = new Date(Date.now() + 3600000);
          el.rmDate.value = S.todayStr(d);
          el.rmTime.value = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        }
        TG.haptic('select');
      });
    }

    // Filter
    if (el.filter) {
      el.filter.addEventListener('click', function (e) {
        var b = e.target.closest('.seg-btn');
        if (!b) return;
        filter = b.dataset.f;
        [].forEach.call(this.querySelectorAll('.seg-btn'), function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        render();
        TG.haptic('select');
      });
    }

    // Aksi item (delegasi)
    if (el.list) {
      el.list.addEventListener('click', function (e) {
        var lineToggle = e.target.closest('[data-line-toggle]');
        if (lineToggle) {
          toggleNoteLine(lineToggle.dataset.lineToggle, lineToggle.dataset.lineIdx);
          render();
          if (_noteAlarmModal && _noteAlarmModal.parentNode) {
            renderNoteAlarmModalBody();
          }
          return;
        }
        var t = e.target.closest('[data-toggle],[data-del],[data-edit],[data-play]');
        if (!t) return;
        if (t.dataset.toggle) {
          var n = S.Notes.toggle(t.dataset.toggle);
          if (n && n.done) {
            clearNoteAlarmSnooze(n.id);
          }
          TG.haptic(n && n.done ? 'success' : 'select');
          render();
          if (_noteAlarmModal && _noteAlarmModal.parentNode) {
            renderNoteAlarmModalBody();
          }
          if (w.Sync && typeof w.Sync.push === 'function') {
            try { w.Sync.push(); } catch (eSync) {}
          }
        } else if (t.dataset.del) {
          var id = t.dataset.del;
          TG.confirm('Hapus catatan ini?', function (ok) {
            if (!ok) return;
            clearNoteAlarmSnooze(id);
            S.Notes.remove(id);
            if (editing === id) cancelEdit();
            render();
            if (_noteAlarmModal && _noteAlarmModal.parentNode) {
              renderNoteAlarmModalBody();
            }
            TG.haptic('success');
            w.App.toast('Catatan dihapus');
          });
        } else if (t.dataset.edit) {
          startEdit(t.dataset.edit);
        } else if (t.dataset.play) {
          playById(t.dataset.play, t);
        }
      });
    }

    // Enter ctrl+enter untuk simpan
    if (el.text) {
      el.text.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') save();
      });
    }

    if (el.rmDate) el.rmDate.min = S.todayStr();
    setPriority('mid');
    render();

    function cekAman() { try { checkReminders(); } catch (e) { console.error('notes: pengingat gagal', e); } }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) setTimeout(cekAman, 400);
      });
    }
    setInterval(cekAman, 15000);
    setTimeout(cekAman, 1500);
  }

  w.NotesUI = {
    init: init,
    render: render,
    reset: cancelEdit,
    check: checkReminders,
    setPriority: setPriority,
    bindChecklistInput: bindChecklistInput,
    normalizeChecklistText: normalizeChecklistText,
    stopAlarm: stopNoteAlarmSound
  };
})(window);
