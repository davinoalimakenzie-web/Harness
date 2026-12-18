/* =========================================================
   notes.js — Catatan pengingat (Kategori/Sub, Checklist, Prioritas & Voice Pool)
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var S = w.Store, TG = w.TG, Voice = w.Voice, AudioDB = S.AudioDB, Notes = S.Notes;

  var el = {};
  var filter = 'all';
  var currentPriority = 'mid'; // 'high' | 'mid' | 'low'
  var pendingAudio = null;     // {blob, dur, url}
  var notesPool = [];          // pool sementara tambah catatan & pengingat
  var editing = null;
  var inlineCatMode = null;    // null | 'cat' | 'sub'

  var CHK_OPEN = '☐ ';
  var CHK_DONE = '☑ ';
  var NOTE_SNOOZE_KEY = 'calm_notes_alarm_snooze';
  var NOTE_MID_NOTIFIED_KEY = 'calm_notes_mid_notified';
  var NOTE_COLLAPSE_KEY = 'calm_notes_tree_collapse';
  var HIGH_REPEAT_MS = 60 * 60 * 1000; // 1 jam

  var PRIO_HINTS = {
    high: '🔴 High: Otomatis aktif notifikasi & alarm suara berulang tiap 1 jam sampai dicentang',
    mid: '🟡 Mid: Muncul notifikasi saja saat jatuh tempo, tanpa suara alarm',
    low: '🔵 Low: Tenang — tanpa notifikasi dan tanpa suara alarm'
  };

  function normPrio(p) {
    if (p === 'high') return 'high';
    if (p === 'low' || p === 'slow') return 'low';
    return 'mid';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function requestNoteNotifPermission() {
    try {
      if (w.PushMgr && typeof w.PushMgr.enable === 'function') {
        var st = w.PushMgr.getState ? w.PushMgr.getState() : null;
        if (!st || st.permission === 'default' || (st.permission === 'granted' && st.apiAvailable && !st.hasSubscription)) {
          w.PushMgr.enable().catch(function () {});
        }
        return;
      }
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(function () {});
      }
    } catch (e) {}
  }

  function triggerPushSync(immediate) {
    try {
      if (w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
        w.PushMgr.syncNow({ immediate: !!immediate });
      }
    } catch (e) {}
  }

  function showNoteSystemNotif(title, options, onClick) {
    if (w.PushMgr && typeof w.PushMgr.showLocalNotification === 'function') {
      return w.PushMgr.showLocalNotification(title, options, onClick);
    }
    try {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        var n = new Notification(title, options);
        if (typeof onClick === 'function') n.onclick = onClick;
        return Promise.resolve(n);
      }
    } catch (e) {}
    return Promise.resolve(null);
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

  function ensureChecklistLines(raw) {
    var norm = normalizeChecklistText(raw);
    if (!norm) return '';
    return norm.split('\n').map(function (ln) {
      return hasChecklistPrefix(ln) ? ln : (CHK_OPEN + ln);
    }).join('\n');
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

      var oldLines = prev ? prev.split('\n') : [''];
      var newLines = raw ? raw.split('\n') : [''];
      if (newLines.length > oldLines.length) {
        var addedDelta = 0;
        var curOffset = 0;
        var updatedLines = newLines.map(function (ln, idx) {
          var lineStart = curOffset;
          curOffset += ln.length + 1;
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
      clearNoteMidNotified(noteId);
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
    var s = String(n.remindAt);
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    var due = m ? new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':00+07:00') : new Date(s);
    if (isNaN(due)) return null;
    var lead = (n.leadMin || 0) * 60000;
    var fireAt = new Date(due.getTime() - lead);
    return { due: due, fireAt: fireAt };
  }

  function formatWibDateTime(d) {
    if (!d || isNaN(d)) return null;
    var shifted = new Date(d.getTime() + 7 * 60 * 60 * 1000);
    var y = shifted.getUTCFullYear();
    var mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    var da = String(shifted.getUTCDate()).padStart(2, '0');
    var hh = String(shifted.getUTCHours()).padStart(2, '0');
    var mi = String(shifted.getUTCMinutes()).padStart(2, '0');
    return y + '-' + mo + '-' + da + 'T' + hh + ':' + mi;
  }

  function syncNoteFilterUI() {
    var activePrioFilter = (filter === 'prio-high' || filter === 'prio-mid' || filter === 'prio-low' || filter === 'prio-slow')
      ? normPrio(filter.replace('prio-', ''))
      : '';
    var chips = document.querySelectorAll('#notePriorityBar .priority-chip');
    chips.forEach(function (btn) {
      var p = normPrio(btn.dataset.prio);
      btn.classList.toggle('filter-active', !!activePrioFilter && p === activePrioFilter);
    });
    if (el.filter) {
      [].forEach.call(el.filter.querySelectorAll('.seg-btn'), function (x) {
        x.classList.toggle('active', !activePrioFilter && x.dataset.f === filter);
      });
    }
  }

  function setPriority(prio) {
    currentPriority = normPrio(prio);
    var chips = document.querySelectorAll('.priority-chip');
    chips.forEach(function (btn) {
      btn.classList.toggle('active', normPrio(btn.dataset.prio) === currentPriority);
    });
    if (el.prioHint) {
      el.prioHint.textContent = PRIO_HINTS[currentPriority] || PRIO_HINTS.mid;
      el.prioHint.setAttribute('data-prio', currentPriority);
    }
    var composeCard = document.querySelector('#wfPane-notes .compose.card');
    if (composeCard) {
      composeCard.setAttribute('data-active-prio', currentPriority);
    }
  }

  /* ---------------- Kategori & Sub Kategori Helpers ---------------- */
  function getAllNoteCategories() {
    var configured = (S.Notes && typeof S.Notes.categories === 'function') ? S.Notes.categories() : [];
    var map = {};
    var order = [];

    configured.forEach(function (item) {
      if (!item || !item.name) return;
      var k = item.name.toLowerCase();
      if (!map[k]) {
        map[k] = { name: item.name, subs: [] };
        order.push(k);
      }
      (item.subs || []).forEach(function (sub) {
        if (!sub) return;
        if (!map[k].subs.some(function (s) { return s.toLowerCase() === sub.toLowerCase(); })) {
          map[k].subs.push(sub);
        }
      });
    });

    // Pastikan kategori/sub dari catatan tersimpan (mis. hasil sync lama) ikut tampil
    S.Notes.all().forEach(function (n) {
      var cat = String(n.category || '').trim();
      var sub = String(n.subcategory || '').trim();
      if (!cat) return;
      var k = cat.toLowerCase();
      if (!map[k]) {
        map[k] = { name: cat, subs: [] };
        order.push(k);
      }
      if (sub && !map[k].subs.some(function (s) { return s.toLowerCase() === sub.toLowerCase(); })) {
        map[k].subs.push(sub);
      }
    });

    return order.map(function (k) { return map[k]; });
  }

  function refreshCategoryOptions(selectedCat, selectedSub) {
    if (!el.catSelect || !el.subSelect) return;
    var cats = getAllNoteCategories();
    var targetCat = String(selectedCat != null ? selectedCat : el.catSelect.value || '').trim();
    var targetSub = String(selectedSub != null ? selectedSub : '').trim();

    var catOpts = '<option value="">Tanpa Kategori</option>';
    var matchedCatObj = null;
    cats.forEach(function (c) {
      if (targetCat && c.name.toLowerCase() === targetCat.toLowerCase()) {
        targetCat = c.name;
        matchedCatObj = c;
      }
      catOpts += '<option value="' + esc(c.name) + '">' + esc(c.name) + '</option>';
    });
    el.catSelect.innerHTML = catOpts;
    el.catSelect.value = matchedCatObj ? matchedCatObj.name : '';

    var subOpts = '<option value="">Tanpa Sub Kategori</option>';
    var matchedSubVal = '';
    if (matchedCatObj && matchedCatObj.subs && matchedCatObj.subs.length) {
      matchedCatObj.subs.forEach(function (sub) {
        if (targetSub && sub.toLowerCase() === targetSub.toLowerCase()) {
          matchedSubVal = sub;
        }
        subOpts += '<option value="' + esc(sub) + '">' + esc(sub) + '</option>';
      });
    }
    el.subSelect.innerHTML = subOpts;
    el.subSelect.value = matchedSubVal;
    el.subSelect.disabled = !el.catSelect.value;
  }

  function getSelectedCategory() {
    var cat = el.catSelect ? String(el.catSelect.value || '').trim() : '';
    var sub = (cat && el.subSelect) ? String(el.subSelect.value || '').trim() : '';
    return { category: cat, subcategory: sub };
  }

  function openInlineCategoryInput(mode) {
    if (!el.catInline || !el.catInlineInput) return;
    if (mode === 'sub' && (!el.catSelect || !el.catSelect.value)) {
      if (TG && TG.haptic) TG.haptic('warning');
      if (w.App && w.App.toast) w.App.toast('Pilih atau tambah Kategori dulu sebelum Sub Kategori');
      return;
    }
    inlineCatMode = mode;
    el.catInline.classList.remove('hidden');
    el.catInlineInput.value = '';
    el.catInlineInput.placeholder = mode === 'sub'
      ? ('Sub kategori di "' + el.catSelect.value + '"...')
      : 'Nama kategori baru...';
    setTimeout(function () {
      try { el.catInlineInput.focus(); } catch (e) {}
    }, 30);
  }

  function closeInlineCategoryInput() {
    inlineCatMode = null;
    if (el.catInline) el.catInline.classList.add('hidden');
    if (el.catInlineInput) el.catInlineInput.value = '';
  }

  function saveInlineCategory() {
    if (!el.catInlineInput || !inlineCatMode) return;
    var val = String(el.catInlineInput.value || '').trim();
    if (!val) {
      if (TG && TG.haptic) TG.haptic('warning');
      if (w.App && w.App.toast) w.App.toast('Nama tidak boleh kosong');
      el.catInlineInput.focus();
      return;
    }
    if (inlineCatMode === 'cat') {
      if (S.Notes && typeof S.Notes.addCategory === 'function') {
        S.Notes.addCategory(val);
      }
      refreshCategoryOptions(val, '');
      if (w.App && w.App.toast) w.App.toast('Kategori "' + val + '" ditambahkan');
    } else if (inlineCatMode === 'sub') {
      var parentCat = el.catSelect ? String(el.catSelect.value || '').trim() : '';
      if (!parentCat) {
        closeInlineCategoryInput();
        return;
      }
      if (S.Notes && typeof S.Notes.addSubcategory === 'function') {
        S.Notes.addSubcategory(parentCat, val);
      }
      refreshCategoryOptions(parentCat, val);
      if (w.App && w.App.toast) w.App.toast('Sub kategori "' + val + '" ditambahkan');
    }
    closeInlineCategoryInput();
    if (TG && TG.haptic) TG.haptic('success');
    if (w.Sync && typeof w.Sync.push === 'function') {
      try { w.Sync.push(); } catch (eSync) {}
    }
  }

  /* ---------------- State Lipat / Buka Folder Tree ---------------- */
  function readCollapseState() {
    try {
      var raw = localStorage.getItem(NOTE_COLLAPSE_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      return {
        cats: (parsed && parsed.cats && typeof parsed.cats === 'object') ? parsed.cats : {},
        subs: (parsed && parsed.subs && typeof parsed.subs === 'object') ? parsed.subs : {}
      };
    } catch (e) {
      return { cats: {}, subs: {} };
    }
  }

  function writeCollapseState(st) {
    try {
      localStorage.setItem(NOTE_COLLAPSE_KEY, JSON.stringify(st || { cats: {}, subs: {} }));
    } catch (e) {}
  }

  function subCollapseKey(catKey, subKey) {
    return catKey + '::' + subKey;
  }

  function toggleFolderCollapse(catKey) {
    var st = readCollapseState();
    st.cats[catKey] = !st.cats[catKey];
    writeCollapseState(st);
    render();
    if (TG && TG.haptic) TG.haptic('select');
  }

  function toggleSubfolderCollapse(catKey, subKey) {
    var st = readCollapseState();
    var k = subCollapseKey(catKey, subKey);
    st.subs[k] = !st.subs[k];
    writeCollapseState(st);
    render();
    if (TG && TG.haptic) TG.haptic('select');
  }

  function expandAllFolders() {
    writeCollapseState({ cats: {}, subs: {} });
    render();
    if (TG && TG.haptic) TG.haptic('select');
  }

  function collapseAllFolders() {
    var st = { cats: {}, subs: {} };
    var notes = S.Notes.all().filter(matches);
    notes.forEach(function (n) {
      var catName = String(n.category || '').trim() || '__uncat__';
      st.cats[catName] = true;
      var subName = String(n.subcategory || '').trim();
      if (subName) {
        st.subs[subCollapseKey(catName, subName)] = true;
      }
    });
    writeCollapseState(st);
    render();
    if (TG && TG.haptic) TG.haptic('select');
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

  /* ---------------- Render Tree & Kartu Catatan ---------------- */
  function matches(n) {
    var p = normPrio(n.priority);
    if (filter === 'done') return !!n.done;
    if (n.done) return false;
    if (filter === 'pending') return true;
    if (filter === 'prio-high') return p === 'high';
    if (filter === 'prio-mid') return p === 'mid';
    if (filter === 'prio-low' || filter === 'prio-slow') return p === 'low';
    if (filter === 'today') {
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

  function sortNotesList(list) {
    return list.sort(function (a, b) {
      if (!!a.done !== !!b.done) return a.done ? 1 : -1;
      var prioWeight = { high: 3, mid: 2, low: 1 };
      var pa = prioWeight[normPrio(a.priority)] || 2;
      var pb = prioWeight[normPrio(b.priority)] || 2;
      if (pa !== pb) return pb - pa;

      if (a.remindAt && b.remindAt) return new Date(a.remindAt) - new Date(b.remindAt);
      if (a.remindAt) return -1;
      if (b.remindAt) return 1;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
  }

  function isNoteDueBadge(n, now) {
    if (n.done) return false;
    var prio = normPrio(n.priority);
    if (prio === 'low') return false;
    if (prio === 'high' && !n.remindAt) return true;
    var d = relDue(n);
    return !!(d && d.fireAt <= now);
  }

  function renderNoteCard(n, now) {
    var d = relDue(n);
    var prio = normPrio(n.priority);
    var overdue = !n.done && prio !== 'low' && (
      (prio === 'high' && !n.remindAt) || (d && d.fireAt <= now)
    );
    var soon = prio !== 'low' && d && !n.done && d.fireAt > now && (d.fireAt - now) < 3600000;
    var cls = 'item item-prio-' + prio + (n.done ? ' done' : '') + (overdue ? ' due' : '');
    var sub = [];

    if (prio === 'high') {
      sub.push('<span class="tag tag-prio-high">🔴 High</span>');
    } else if (prio === 'low') {
      sub.push('<span class="tag tag-prio-low">🔵 Low</span>');
    } else {
      sub.push('<span class="tag tag-prio-mid">🟡 Mid</span>');
    }

    var remAt = n.remindAt || n.remindAtSaved;
    if (remAt) {
      var rep = { none: '', daily: ' · harian', weekly: ' · mingguan', biweekly: ' · 2 mingguan',
        monthly: ' · bulanan', yearly: ' · tahunan' }[n.repeat] || '';
      var remPrefix = prio === 'low' ? '📅 ' : '⏰ ';
      var remClass = n.done ? ' ok' : (prio !== 'low' && overdue ? ' danger' : prio !== 'low' && soon ? ' warn' : '');
      sub.push('<span class="tag' + remClass + '">' + remPrefix + esc(fmtDate(remAt)) + esc(rep) + '</span>');
    } else if (prio === 'high' && !n.done) {
      sub.push('<span class="tag danger">🔔 Alarm Otomatis 1 Jam</span>');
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
  }

  function filterLabelText() {
    if (filter === 'prio-high') return '🔴 High';
    if (filter === 'prio-mid') return '🟡 Mid';
    if (filter === 'prio-low' || filter === 'prio-slow') return '🔵 Low';
    if (filter === 'pending') return 'Belum Selesai';
    if (filter === 'done') return '✓ Selesai';
    if (filter === 'today') return 'Hari Ini';
    return '';
  }

  function render() {
    syncNoteFilterUI();
    var list = sortNotesList(S.Notes.all().filter(matches));
    var dueNow = countDue();
    updateBadge(dueNow);

    if (!el.list) return;

    if (!list.length) {
      var fLbl = filterLabelText();
      var emptyHtml = fLbl
        ? ('<div class="empty"><b>Tidak ada catatan (' + esc(fLbl) + ')</b>' +
           (filter === 'done'
             ? 'Catatan yang sudah dicentang selesai akan tampil di filter Selesai ini.'
             : 'Belum ada catatan aktif untuk filter <b>' + esc(fLbl) + '</b>.') + '</div>')
        : ('<div class="empty"><b>Belum ada catatan</b>' +
           'Ketik catatan di atas (otomatis ada checkbox tiap baris), pilih kategori & prioritas, atau tekan <b>Rekam</b> untuk langsung masuk ke Pool.</div>');
      el.list.innerHTML = emptyHtml;
      return;
    }

    var now = new Date();
    var collapseState = readCollapseState();
    var configuredCats = getAllNoteCategories();
    var catOrderIndex = {};
    var subOrderByCat = {};
    configuredCats.forEach(function (c, i) {
      var ck = c.name.toLowerCase();
      catOrderIndex[ck] = i;
      subOrderByCat[ck] = {};
      (c.subs || []).forEach(function (s, si) {
        subOrderByCat[ck][s.toLowerCase()] = si;
      });
    });

    // Kelompokkan catatan berdasarkan Kategori -> Sub Kategori
    var bucketsMap = {};
    list.forEach(function (n) {
      var rawCat = String(n.category || '').trim();
      var rawSub = rawCat ? String(n.subcategory || '').trim() : '';
      var catKey = rawCat || '__uncat__';
      if (!bucketsMap[catKey]) {
        bucketsMap[catKey] = {
          key: catKey,
          label: rawCat || 'Tanpa Kategori',
          isUncat: !rawCat,
          notes: [],
          direct: [],
          subsMap: {}
        };
      }
      var bucket = bucketsMap[catKey];
      bucket.notes.push(n);
      if (rawSub) {
        if (!bucket.subsMap[rawSub]) bucket.subsMap[rawSub] = [];
        bucket.subsMap[rawSub].push(n);
      } else {
        bucket.direct.push(n);
      }
    });

    var bucketKeys = Object.keys(bucketsMap).sort(function (a, b) {
      var ba = bucketsMap[a];
      var bb = bucketsMap[b];
      if (ba.isUncat !== bb.isUncat) return ba.isUncat ? 1 : -1;
      var ia = catOrderIndex[a.toLowerCase()];
      var ib = catOrderIndex[b.toLowerCase()];
      if (ia != null && ib != null) return ia - ib;
      if (ia != null) return -1;
      if (ib != null) return 1;
      return ba.label.localeCompare(bb.label, 'id');
    });

    el.list.innerHTML = bucketKeys.map(function (catKey) {
      var bucket = bucketsMap[catKey];
      var isCatCollapsed = !!collapseState.cats[catKey];
      var pendingCnt = bucket.notes.filter(function (x) { return !x.done; }).length;
      var metaText = bucket.notes.length + ' catatan' + (pendingCnt > 0 && pendingCnt < bucket.notes.length ? ' · ' + pendingCnt + ' aktif' : '');

      var subKeys = Object.keys(bucket.subsMap).sort(function (sa, sb) {
        var subIdxMap = subOrderByCat[catKey.toLowerCase()] || {};
        var ia = subIdxMap[sa.toLowerCase()];
        var ib = subIdxMap[sb.toLowerCase()];
        if (ia != null && ib != null) return ia - ib;
        if (ia != null) return -1;
        if (ib != null) return 1;
        return sa.localeCompare(sb, 'id');
      });

      var directHtml = bucket.direct.map(function (n) {
        return renderNoteCard(n, now);
      }).join('');

      var subsHtml = subKeys.map(function (subName) {
        var subNotes = bucket.subsMap[subName];
        var sKey = subCollapseKey(catKey, subName);
        var isSubCollapsed = !!collapseState.subs[sKey];
        return '<div class="note-subfolder' + (isSubCollapsed ? ' is-collapsed' : '') + '">' +
          '<button type="button" class="note-subfolder-head" data-folder-sub="' + esc(subName) + '" data-folder-sub-cat="' + esc(catKey) + '" aria-expanded="' + (!isSubCollapsed ? 'true' : 'false') + '">' +
            '<span class="note-folder-caret">' + (isSubCollapsed ? '▸' : '▾') + '</span>' +
            '<span class="note-folder-ico">📂</span>' +
            '<span class="note-folder-title">' + esc(subName) + '</span>' +
            '<span class="note-folder-count">' + subNotes.length + '</span>' +
          '</button>' +
          '<div class="note-subfolder-children' + (isSubCollapsed ? ' hidden' : '') + '">' +
            subNotes.map(function (n) { return renderNoteCard(n, now); }).join('') +
          '</div>' +
        '</div>';
      }).join('');

      return '<div class="note-folder' + (isCatCollapsed ? ' is-collapsed' : '') + (bucket.isUncat ? ' is-uncat' : '') + '">' +
        '<button type="button" class="note-folder-head" data-folder-cat="' + esc(catKey) + '" aria-expanded="' + (!isCatCollapsed ? 'true' : 'false') + '">' +
          '<span class="note-folder-caret">' + (isCatCollapsed ? '▸' : '▾') + '</span>' +
          '<span class="note-folder-ico">' + (bucket.isUncat ? '🗒️' : '📁') + '</span>' +
          '<span class="note-folder-title">' + esc(bucket.label) + '</span>' +
          '<span class="note-folder-count">' + esc(metaText) + '</span>' +
        '</button>' +
        '<div class="note-folder-children' + (isCatCollapsed ? ' hidden' : '') + '">' +
          directHtml +
          subsHtml +
        '</div>' +
      '</div>';
    }).join('');
  }

  function countDue() {
    var now = new Date(), c = 0;
    S.Notes.all().forEach(function (n) {
      if (isNoteDueBadge(n, now)) c++;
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
      var p = normPrio(item.priority);
      if (p === 'high') tags.push('🔴 High');
      else if (p === 'low') tags.push('🔵 Low');
      else tags.push('🟡 Mid');

      if (item.category) {
        tags.push('📁 ' + item.category + (item.subcategory ? ' › ' + item.subcategory : ''));
      }
      if (item.audio) {
        tags.push('🎙 Voice Note' + (item.audio.dur ? ' (' + fmt(item.audio.dur) + ')' : ''));
      }
      var rem = item.remindAt;
      if (rem) {
        tags.push('⏰ ' + fmtDate(rem));
      } else if (p === 'high') {
        tags.push('🔔 Alarm 1 Jam');
      }

      var bodyHtml = item.text
        ? renderChecklistContent(item.text, 'pool-' + idx, { pool: true })
        : '<div class="note-pool-item-text">' + esc(item.audio ? (CHK_OPEN + 'Voice Note') : 'Catatan') + '</div>';
      return '<div class="note-pool-item" data-idx="' + idx + '">' +
        '<div class="note-pool-item-content">' +
          bodyHtml +
          (tags.length ? '<div class="note-pool-item-sub">' + tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
        '</div>' +
        '<button type="button" class="note-pool-del-btn" data-pool-del="' + idx + '" aria-label="Hapus dari pool" title="Hapus">✕</button>' +
      '</div>';
    }).join('');
  }

  function buildPoolItemFromComposer() {
    var catObj = getSelectedCategory();
    var text = ensureChecklistLines(el.text ? el.text.value : '');
    if (!text && !pendingAudio) return null;
    if (!text && pendingAudio) {
      text = CHK_OPEN + 'Catatan suara (' + fmt(pendingAudio.dur || 0) + ')';
    }
    return {
      text: text,
      priority: normPrio(currentPriority),
      category: catObj.category,
      subcategory: catObj.subcategory,
      remindAt: collectReminder(),
      repeat: el.rmRepeat ? el.rmRepeat.value : 'none',
      leadMin: Number(el.rmLead && el.rmLead.value) || 0,
      audio: pendingAudio ? { blob: pendingAudio.blob, dur: pendingAudio.dur, url: pendingAudio.url } : null
    };
  }

  function clearComposerKeepingCategory() {
    pendingAudio = null;
    if (el.preview) el.preview.classList.add('hidden');
    if (el.icoPlay) el.icoPlay.classList.remove('hidden');
    if (el.icoPause) el.icoPause.classList.add('hidden');
    if (el.text) {
      el.text.value = '';
      el.text._prevVal = '';
    }
    if (el.remindBox) el.remindBox.classList.add('hidden');
    if (el.remindLabel) el.remindLabel.textContent = 'Ingatkan';
  }

  function addNoteToPool() {
    if (editing) {
      w.App.toast('Selesaikan ubah catatan terlebih dahulu');
      return;
    }
    var item = buildPoolItemFromComposer();
    if (!item) {
      TG.haptic('warning');
      w.App.toast('Tulis catatan atau rekam suara dulu ya');
      return;
    }
    notesPool.push(item);
    clearComposerKeepingCategory();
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
    if (!el.remindBox || el.remindBox.classList.contains('hidden') || !el.rmDate || !el.rmDate.value) return null;
    return el.rmDate.value + 'T' + ((el.rmTime && el.rmTime.value) || '09:00');
  }

  function save() {
    var hasHighSaved = false;

    // JIKA ADA ITEM DI POOL:
    if (notesPool && notesPool.length > 0) {
      var extraItem = buildPoolItemFromComposer();
      if (extraItem) {
        notesPool.push(extraItem);
        pendingAudio = null;
      }

      var count = notesPool.length;
      notesPool.forEach(function (item) {
        var prio = normPrio(item.priority);
        if (prio === 'high') hasHighSaved = true;
        var payload = {
          text: ensureChecklistLines(item.text),
          priority: prio,
          category: item.category || '',
          subcategory: item.subcategory || '',
          remindAt: item.remindAt,
          repeat: item.repeat || 'none',
          leadMin: item.leadMin || 0
        };
        var note = S.Notes.add(payload);
        if (item.audio) {
          var aid = S.uid();
          AudioDB.put(aid, item.audio.blob).catch(function (e) {
            console.warn('gagal simpan audio pool', e);
          });
          S.Notes.update(note.id, {
            audioId: aid,
            audioMeta: { dur: item.audio.dur, size: item.audio.blob ? item.audio.blob.size : 0 }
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
      triggerPushSync(true);
      if (hasHighSaved) {
        requestNoteNotifPermission();
        setTimeout(function () { try { checkReminders(); } catch (eChk) {} }, 350);
      }
      return;
    }

    // SIMPAN SATUAN:
    var text = ensureChecklistLines(el.text ? el.text.value : '');
    if (!text && !pendingAudio) {
      TG.haptic('warning');
      w.App.toast('Tulis catatan atau rekam dulu ya');
      return;
    }
    if (!text && pendingAudio) {
      text = CHK_OPEN + 'Catatan suara (' + fmt(pendingAudio.dur || 0) + ')';
    }
    var catObj = getSelectedCategory();
    var prio = normPrio(currentPriority);
    if (prio === 'high') hasHighSaved = true;
    var payload = {
      text: text,
      priority: prio,
      category: catObj.category,
      subcategory: catObj.subcategory,
      remindAt: collectReminder(),
      repeat: el.rmRepeat ? el.rmRepeat.value : 'none',
      leadMin: Number(el.rmLead && el.rmLead.value) || 0
    };

    if (pendingAudio && !pendingAudio.id) pendingAudio.id = S.uid();

    var wasEditing = editing;
    var noteId = editing;
    if (noteId) {
      clearNoteAlarmSnooze(noteId);
      clearNoteMidNotified(noteId);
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
        audioMeta: { dur: pendingAudio.dur, size: pendingAudio.blob ? pendingAudio.blob.size : 0 }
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
    triggerPushSync(true);
    if (hasHighSaved || prio === 'mid') {
      requestNoteNotifPermission();
    }
    if (hasHighSaved) {
      setTimeout(function () { try { checkReminders(); } catch (eChk) {} }, 350);
    }
  }

  function resetForm() {
    editing = null;
    closeInlineCategoryInput();
    if (el.text) {
      el.text.value = '';
      el.text._prevVal = '';
    }
    var defaultPrio = (filter === 'prio-high' || filter === 'prio-mid' || filter === 'prio-low')
      ? normPrio(filter.replace('prio-', ''))
      : 'mid';
    setPriority(defaultPrio);
    refreshCategoryOptions('', '');
    if (el.remindBox) el.remindBox.classList.add('hidden');
    if (el.remindLabel) el.remindLabel.textContent = 'Ingatkan';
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
    setPriority(normPrio(n.priority));
    refreshCategoryOptions(n.category || '', n.subcategory || '');
    if (n.remindAt) {
      el.remindBox.classList.remove('hidden');
      el.remindLabel.textContent = 'Ingatkan ✓';
      var d = new Date(n.remindAt);
      el.rmDate.value = S.todayStr(d);
      el.rmTime.value = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      el.rmRepeat.value = n.repeat || 'none';
      el.rmLead.value = String(n.leadMin == null ? 5 : n.leadMin);
    } else {
      el.remindBox.classList.add('hidden');
      el.remindLabel.textContent = 'Ingatkan';
    }
    renderSaveBtn();
    w.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function cancelEdit() {
    resetForm();
  }

  /* ---------------- Notifikasi & Alarm Berdasarkan Skala Prioritas ----------------
     - High: Otomatis aktif notifikasi & alarm suara berulang tiap 1 jam sampai dicentang
             (tanpa jam manual -> langsung aktif; dengan jam manual -> aktif saat jatuh tempo & ulang tiap 1 jam)
     - Mid : Hanya notifikasi saja saat jatuh tempo, TANPA suara alarm
     - Low : Senyap — tanpa notifikasi dan tanpa suara alarm
     -------------------------------------------------------------------------------- */
  var _noteAlarmModal = null;
  var _noteAlarmHits = [];
  var _noteAlarmCtx = null;
  var _noteAlarmLoopTimer = null;
  var _noteAlarmActive = false;
  var _noteAlarmUnlockHandler = null;
  var _activeHighNotif = null;
  var _bgHighLastNotifyAt = 0;
  var _memSnoozeMap = {};

  function closeHighNotif() {
    try {
      if (_activeHighNotif && typeof _activeHighNotif.close === 'function') {
        _activeHighNotif.close();
      }
    } catch (eNotifClose) {}
    _activeHighNotif = null;
  }

  function readNoteSnoozeMap() {
    var out = {};
    try {
      var raw = localStorage.getItem(NOTE_SNOOZE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object') {
        Object.keys(parsed).forEach(function (k) { out[k] = parsed[k]; });
      }
    } catch (e) {}
    Object.keys(_memSnoozeMap).forEach(function (k) {
      if (out[k] == null) out[k] = _memSnoozeMap[k];
    });
    return out;
  }

  function writeNoteSnoozeMap(map) {
    _memSnoozeMap = Object.assign({}, map || {});
    try {
      localStorage.setItem(NOTE_SNOOZE_KEY, JSON.stringify(map || {}));
    } catch (e) {}
  }

  function parseSnoozeUntil(entry) {
    if (!entry) return 0;
    if (typeof entry === 'number') return entry + HIGH_REPEAT_MS;
    if (typeof entry === 'object' && typeof entry.until === 'number') return entry.until;
    if (typeof entry === 'object' && typeof entry.at === 'number') return entry.at + HIGH_REPEAT_MS;
    return 0;
  }

  function snoozeNoteAlarm(ids) {
    var map = readNoteSnoozeMap();
    var now = Date.now();
    var until = now + HIGH_REPEAT_MS; // Tunda tepat 1 jam (3.600.000 ms)
    (ids || []).forEach(function (id) {
      if (!id) return;
      map[id] = { at: now, until: until };
      if (S.Notes && typeof S.Notes.update === 'function') {
        S.Notes.update(id, { snoozeUntil: until });
      }
    });
    _bgHighLastNotifyAt = now;
    writeNoteSnoozeMap(map);
    if (w.Sync && typeof w.Sync.schedulePush === 'function') {
      try { w.Sync.schedulePush(); } catch (e) {}
    }
    triggerPushSync(true);
  }

  function clearNoteAlarmSnooze(id) {
    if (!id) return;
    var map = readNoteSnoozeMap();
    if (map[id] != null) {
      delete map[id];
      writeNoteSnoozeMap(map);
    }
    var found = S.Notes.all().filter(function (x) { return x.id === id; })[0];
    if (found && found.snoozeUntil) {
      S.Notes.update(id, { snoozeUntil: 0 });
    }
  }

  function readMidNotifiedMap() {
    try {
      var raw = localStorage.getItem(NOTE_MID_NOTIFIED_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeMidNotifiedMap(map) {
    try {
      localStorage.setItem(NOTE_MID_NOTIFIED_KEY, JSON.stringify(map || {}));
    } catch (e) {}
  }

  function clearNoteMidNotified(id) {
    if (!id) return;
    var map = readMidNotifiedMap();
    if (map[id] != null) {
      delete map[id];
      writeMidNotifiedMap(map);
    }
    var found = S.Notes.all().filter(function (x) { return x.id === id; })[0];
    if (found && found.midNotifiedFor) {
      S.Notes.update(id, { midNotifiedFor: null });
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
    closeHighNotif();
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
      var prio = normPrio(n.priority);
      // Hanya prioritas High yang menyalakan alarm bersuara & pop-up berulang
      if (prio !== 'high') return;

      if (n.remindAt) {
        var d = relDue(n);
        if (!d || d.fireAt > now) return;
      }
      // Bila ditunda, tahan penuh selama 1 jam (HIGH_REPEAT_MS = 3.600.000 ms)
      var snzUntil = Math.max(Number(n.snoozeUntil || 0), parseSnoozeUntil(snoozeMap[n.id]));
      if (snzUntil && nowMs < snzUntil) return;
      if (snzUntil && nowMs >= snzUntil) {
        delete snoozeMap[n.id];
        dirtySnooze = true;
        if (n.snoozeUntil) S.Notes.update(n.id, { snoozeUntil: 0 });
      }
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

  function getPendingMidNotifications(now) {
    var midMap = readMidNotifiedMap();
    var dirtyMid = false;
    var existingIds = {};
    var midHits = [];

    S.Notes.all().forEach(function (n) {
      existingIds[n.id] = true;
      if (n.done) {
        if (midMap[n.id] != null) { delete midMap[n.id]; dirtyMid = true; }
        return;
      }
      if (normPrio(n.priority) !== 'mid' || !n.remindAt) return;
      var d = relDue(n);
      if (!d || d.fireAt > now) return;
      var stamp = String(n.remindAt);
      if (midMap[n.id] === stamp || n.midNotifiedFor === stamp) return;
      midMap[n.id] = stamp;
      dirtyMid = true;
      if (n.repeat && n.repeat !== 'none' && S.Notes && typeof S.Notes.nextOccurrence === 'function') {
        var nextDate = S.Notes.nextOccurrence(Object.assign({}, n, { remindAt: d.due.toISOString() }), now);
        var nextStr = nextDate ? formatWibDateTime(nextDate) : null;
        if (nextStr) {
          delete midMap[n.id];
          S.Notes.update(n.id, { remindAt: nextStr, midNotifiedFor: null });
        } else {
          S.Notes.update(n.id, { midNotifiedFor: stamp });
        }
      } else {
        S.Notes.update(n.id, { midNotifiedFor: stamp });
      }
      midHits.push(n);
    });

    Object.keys(midMap).forEach(function (k) {
      if (!existingIds[k]) {
        delete midMap[k];
        dirtyMid = true;
      }
    });
    if (dirtyMid) writeMidNotifiedMap(midMap);
    if (midHits.length) triggerPushSync(false);

    return midHits;
  }

  function renderNoteAlarmModalBody() {
    if (!_noteAlarmModal) return;
    var liveIds = {};
    _noteAlarmHits.forEach(function (x) { liveIds[x.id] = true; });
    var currentHits = S.Notes.all().filter(function (n) {
      return liveIds[n.id] && !n.done && normPrio(n.priority) === 'high';
    });
    _noteAlarmHits = currentHits;

    if (!currentHits.length) {
      closeNoteAlarmModal();
      render();
      if (w.App && w.App.toast) w.App.toast('✓ Prioritas High selesai! Alarm dimatikan.', 2400, 'ok');
      return;
    }

    var listHost = _noteAlarmModal.querySelector('#noteAlarmList');
    if (listHost) {
      listHost.innerHTML = currentHits.map(function (n) {
        var content = n.text
          ? renderChecklistContent(n.text, n.id, { alarm: true })
          : '<div class="item-title">' + esc(n.audioId ? 'Voice note tersimpan' : 'Catatan prioritas High') + '</div>';
        var catBadge = n.category
          ? '<span class="tag">📁 ' + esc(n.category + (n.subcategory ? ' › ' + n.subcategory : '')) + '</span>'
          : '';
        var timeBadge = n.remindAt
          ? '<span class="tag danger">⏰ ' + esc(fmtDate(n.remindAt)) + '</span>'
          : '<span class="tag danger">🔔 Otomatis High</span>';

        return '<div class="note-alarm-card" data-alarm-id="' + esc(n.id) + '">' +
          '<div class="note-alarm-meta">' +
            '<span class="tag tag-prio-high">🔴 High</span>' +
            catBadge +
            timeBadge +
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
        '<div class="wf-remind-alarm-badge">🔴 Alarm Prioritas High • Ulang tiap 1 jam sampai dicentang</div>' +
        '<h3 class="wf-remind-title">Alarm Catatan Prioritas High!</h3>' +
        '<div class="wf-remind-desc">Centang catatan yang sudah diselesaikan atau tunda 1 jam.</div>' +
        '<div class="note-alarm-list" id="noteAlarmList"></div>' +
        '<div class="wf-remind-btn-group">' +
          '<button type="button" class="wf-remind-btn wf-remind-masuk" id="noteAlarmDoneAll">✓ Tandai Selesai & Matikan Alarm</button>' +
        '</div>' +
        '<button type="button" class="wf-remind-close" id="noteAlarmSnooze">🔕 Tunda 1 Jam</button>' +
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
        clearNoteMidNotified(noteId);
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
        clearNoteMidNotified(item.id);
      });
      closeNoteAlarmModal();
      render();
      if (w.Sync && typeof w.Sync.push === 'function') {
        try { w.Sync.push(); } catch (eSync) {}
      }
      TG.haptic('success');
      if (w.App && w.App.toast) w.App.toast('✓ Catatan High ditandai selesai! Alarm berhenti.', 2600, 'ok');
    });

    overlay.querySelector('#noteAlarmSnooze').addEventListener('click', function () {
      var ids = _noteAlarmHits.map(function (x) { return x.id; });
      snoozeNoteAlarm(ids);
      closeNoteAlarmModal();
      if (w.App && w.App.toast) w.App.toast('Alarm High ditunda — akan berbunyi lagi 1 jam kemudian.', 2600);
    });
  }

  /* ---------------- Pengingat jatuh tempo ---------------- */
  function fireMidNotification(midHits) {
    if (!midHits || !midHits.length) return;
    midHits.forEach(function (m) {
      var txt = (normalizeChecklistText(m.text) || (m.audioId ? 'Voice note tersimpan' : 'Catatan Mid')).split('\n')[0];
      showNoteSystemNotif('🟡 Pengingat Noted (Mid)', {
        body: txt,
        icon: 'assets/icons/icon-192.png',
        badge: 'assets/icons/icon-192.png',
        tag: 'notes-mid-' + m.id,
        data: { view: 'notes', kind: 'mid', noteId: m.id, url: '/?view=notes' }
      }, function () {
        try { window.focus(); } catch (eFoc) {}
        if (w.App && w.App.go) w.App.go('workflow');
        if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('noted');
      });
      if (w.App && w.App.toast) {
        w.App.toast('🟡 Pengingat Mid: ' + txt, 4000);
      }
    });
  }

  function checkReminders() {
    var now = new Date();
    // 1. Prioritas Mid: Notifikasi saja tanpa alarm suara/modal/getar
    var midHits = getPendingMidNotifications(now);
    if (midHits.length) {
      fireMidNotification(midHits);
    }

    // 2. Prioritas High: Notifikasi + Alarm bersuara ulang tiap 1 jam
    var hits = getActiveDueNoteHits();
    if (!hits.length) {
      if (_noteAlarmModal && _noteAlarmModal.parentNode) {
        renderNoteAlarmModalBody();
      }
      render();
      return;
    }

    var otherOverlay = document.querySelector('.wf-remind-modal-overlay:not(.note-alarm-overlay)');
    if (otherOverlay) {
      render();
      return;
    }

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

    var first = hits[0];
    var previewBody = hits.length === 1
      ? (normalizeChecklistText(first.text) || (first.audioId ? 'Voice note tersimpan' : 'Catatan prioritas High'))
      : (hits.length + ' catatan prioritas High aktif.');

    if (typeof document === 'undefined' || !document.hidden) {
      closeHighNotif();
      showNoteSystemNotif('🔴 Alarm Noted High (' + hits.length + ')', {
        body: previewBody + '\nUlang tiap 1 jam sampai dicentang.',
        icon: 'assets/icons/icon-192.png',
        badge: 'assets/icons/icon-192.png',
        tag: 'notes-alarm-' + first.id,
        renotify: true,
        requireInteraction: true,
        vibrate: [240, 110, 240, 110, 240],
        data: { view: 'notes', kind: 'high', noteId: first.id, url: '/?view=notes' }
      }, function () {
        try { window.focus(); } catch (eFoc) {}
        if (w.App && w.App.go) w.App.go('workflow');
        if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('noted');
        showNoteAlarmPopup(hits);
      }).then(function (notifObj) {
        if (notifObj && typeof notifObj.close === 'function') _activeHighNotif = notifObj;
      });
      _bgHighLastNotifyAt = Date.now();
      showNoteAlarmPopup(hits);
    } else {
      // Saat tab tersembunyi, batasi ping notifikasi latar tiap 1 jam (tidak berulang tiap 15 detik)
      var nowHiddenMs = Date.now();
      if ((nowHiddenMs - _bgHighLastNotifyAt) >= HIGH_REPEAT_MS) {
        _bgHighLastNotifyAt = nowHiddenMs;
        closeHighNotif();
        showNoteSystemNotif('🔴 Alarm Noted High (' + hits.length + ')', {
          body: previewBody + '\nUlang tiap 1 jam sampai dicentang.',
          icon: 'assets/icons/icon-192.png',
          badge: 'assets/icons/icon-192.png',
          tag: 'notes-alarm-' + first.id,
          renotify: true,
          requireInteraction: true,
          vibrate: [240, 110, 240, 110, 240],
          data: { view: 'notes', kind: 'high', noteId: first.id, url: '/?view=notes' }
        }, function () {
          try { window.focus(); } catch (eFoc) {}
          if (w.App && w.App.go) w.App.go('workflow');
          if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('noted');
          showNoteAlarmPopup(hits);
        }).then(function (notifBg) {
          if (notifBg && typeof notifBg.close === 'function') _activeHighNotif = notifBg;
        });
        playNoteAlarmBurst();
      }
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
    el.prioHint = $('#notePrioHint');
    el.catSelect = $('#noteCatSelect');
    el.subSelect = $('#noteSubSelect');
    el.btnAddCat = $('#btnAddNoteCat');
    el.btnAddSub = $('#btnAddNoteSub');
    el.catInline = $('#noteCatInline');
    el.catInlineInput = $('#noteCatInlineInput');
    el.btnCatInlineSave = $('#btnNoteCatInlineSave');
    el.btnCatInlineCancel = $('#btnNoteCatInlineCancel');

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

    // Dropdown & inline Kategori / Sub Kategori
    refreshCategoryOptions('', '');
    if (el.catSelect) {
      el.catSelect.addEventListener('change', function () {
        refreshCategoryOptions(el.catSelect.value, '');
        if (inlineCatMode === 'sub') closeInlineCategoryInput();
        if (TG && TG.haptic) TG.haptic('select');
      });
    }
    if (el.btnAddCat) {
      el.btnAddCat.addEventListener('click', function () {
        if (inlineCatMode === 'cat') { closeInlineCategoryInput(); return; }
        openInlineCategoryInput('cat');
      });
    }
    if (el.btnAddSub) {
      el.btnAddSub.addEventListener('click', function () {
        if (inlineCatMode === 'sub') { closeInlineCategoryInput(); return; }
        openInlineCategoryInput('sub');
      });
    }
    if (el.btnCatInlineSave) {
      el.btnCatInlineSave.addEventListener('click', function () { saveInlineCategory(); });
    }
    if (el.btnCatInlineCancel) {
      el.btnCatInlineCancel.addEventListener('click', function () { closeInlineCategoryInput(); });
    }
    if (el.catInlineInput) {
      el.catInlineInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); saveInlineCategory(); }
        else if (e.key === 'Escape') { closeInlineCategoryInput(); }
      });
    }

    // Prioritas selector & filter prioritas (High / Mid / Low)
    var prioBar = $('#notePriorityBar');
    if (prioBar) {
      prioBar.addEventListener('click', function (e) {
        var chip = e.target.closest('.priority-chip');
        if (!chip) return;
        var prio = normPrio(chip.dataset.prio);
        setPriority(prio);
        filter = 'prio-' + prio;
        syncNoteFilterUI();
        render();
        if (prio === 'high' || prio === 'mid') {
          requestNoteNotifPermission();
        }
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

    // Mikrofon & Speech-to-text -> Selesai rekam otomatis masuk Pool lengkap dengan checkbox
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

            if (editing) {
              setPending(blob, dur);
              TG.haptic('success');
              return;
            }

            var catObj = getSelectedCategory();
            var rawTranscript = el.text ? el.text.value : '';
            var voiceText = ensureChecklistLines(rawTranscript);
            if (!voiceText) {
              voiceText = CHK_OPEN + 'Catatan suara (' + fmt(dur || 0) + ')';
            }

            var audioUrl = '';
            try { audioUrl = URL.createObjectURL(blob); } catch (eUrl) {}

            notesPool.push({
              text: voiceText,
              priority: normPrio(currentPriority),
              category: catObj.category,
              subcategory: catObj.subcategory,
              remindAt: collectReminder(),
              repeat: el.rmRepeat ? el.rmRepeat.value : 'none',
              leadMin: Number(el.rmLead && el.rmLead.value) || 0,
              audio: { blob: blob, dur: dur, url: audioUrl }
            });

            clearComposerKeepingCategory();
            clearPending();
            renderNotesPool();
            TG.haptic('success');
            if (w.App && w.App.toast) {
              w.App.toast('🎙 Rekaman masuk ke Pool dengan checkbox', 2600, 'ok');
            }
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

    // Preview rekaman (saat edit)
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
        syncNoteFilterUI();
        render();
        TG.haptic('select');
      });
    }

    // Aksi item & folder lipat (delegasi)
    if (el.list) {
      el.list.addEventListener('click', function (e) {
        var subHead = e.target.closest('[data-folder-sub]');
        if (subHead) {
          toggleSubfolderCollapse(subHead.dataset.folderSubCat || '', subHead.dataset.folderSub || '');
          return;
        }
        var catHead = e.target.closest('[data-folder-cat]');
        if (catHead) {
          toggleFolderCollapse(catHead.dataset.folderCat || '');
          return;
        }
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
            clearNoteMidNotified(n.id);
          }
          TG.haptic(n && n.done ? 'success' : 'select');
          render();
          if (_noteAlarmModal && _noteAlarmModal.parentNode) {
            renderNoteAlarmModalBody();
          }
          if (w.Sync && typeof w.Sync.push === 'function') {
            try { w.Sync.push(); } catch (eSync) {}
          }
          triggerPushSync(true);
        } else if (t.dataset.del) {
          var id = t.dataset.del;
          TG.confirm('Hapus catatan ini?', function (ok) {
            if (!ok) return;
            clearNoteAlarmSnooze(id);
            clearNoteMidNotified(id);
            S.Notes.remove(id);
            if (editing === id) cancelEdit();
            render();
            if (_noteAlarmModal && _noteAlarmModal.parentNode) {
              renderNoteAlarmModalBody();
            }
            if (w.Sync && typeof w.Sync.push === 'function') {
              try { w.Sync.push(); } catch (eSync) {}
            }
            triggerPushSync(true);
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
    // Tetap cek meski tab/aplikasi diminimize (jangan blokir dengan document.hidden)
    setInterval(cekAman, 15000);
    setTimeout(cekAman, 1500);
  }

  w.NotesUI = {
    init: init,
    render: function () {
      refreshCategoryOptions();
      render();
      if (w.PushMgr && typeof w.PushMgr.updateUI === 'function') {
        try { w.PushMgr.updateUI(); } catch (e) {}
      }
    },
    refreshCategories: refreshCategoryOptions,
    reset: cancelEdit,
    check: checkReminders,
    setPriority: setPriority,
    bindChecklistInput: bindChecklistInput,
    normalizeChecklistText: normalizeChecklistText,
    stopAlarm: stopNoteAlarmSound
  };
})(window);
