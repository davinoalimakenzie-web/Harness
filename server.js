import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const webpush = require('web-push');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const DATA_DIR = path.join(__dirname, '.data');
const STATE_FILE = path.join(DATA_DIR, 'reminders.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const HIGH_REPEAT_MS = 60 * 60 * 1000; // 1 jam
const ATTEND_INTERVAL_MS = 5 * 60 * 1000; // 5 menit
const SCHEDULER_INTERVAL_MS = 30 * 1000; // cek tiap 30 detik
const VAULT_POLL_INTERVAL_MS = 5 * 60 * 1000; // cadangan tarik dari Supabase tiap 5 menit

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://tpolunkalvyrrwodvdov.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_vduwEVS4aridpmkQiW6PnA_jRws3g2R';

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadOrInitVapid() {
  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:noreply@alima.local').trim();

  if (envPub && envPriv) {
    webpush.setVapidDetails(subject, envPub, envPriv);
    return { publicKey: envPub, enabled: true, source: 'env' };
  }

  try {
    ensureDataDir();
    if (fs.existsSync(VAPID_FILE)) {
      const saved = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
      if (saved && saved.publicKey && saved.privateKey) {
        webpush.setVapidDetails(subject, saved.publicKey, saved.privateKey);
        return { publicKey: saved.publicKey, enabled: true, source: 'file' };
      }
    }
    const keys = webpush.generateVAPIDKeys();
    fs.writeFileSync(
      VAPID_FILE,
      JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }, null, 2),
      { mode: 0o600 }
    );
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    return { publicKey: keys.publicKey, enabled: true, source: 'generated' };
  } catch (err) {
    console.warn('[push] Gagal inisialisasi kunci VAPID:', err && err.message);
    return { publicKey: '', enabled: false, source: 'none' };
  }
}

const vapidInfo = loadOrInitVapid();
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();

function loadState() {
  try {
    ensureDataDir();
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.devices && typeof parsed.devices === 'object') {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[reminders] Gagal membaca state:', err && err.message);
  }
  return { devices: {}, lastVaultPollAt: 0 };
}

let state = loadState();
let saveTimer = null;

function persistState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      ensureDataDir();
      fs.writeFileSync(STATE_FILE, JSON.stringify(state), { mode: 0o600 });
    } catch (err) {
      console.warn('[reminders] Gagal menyimpan state:', err && err.message);
    }
  }, 400);
}

/* ---------------- Helpers Validasi & Keamanan ---------------- */
function isValidDeviceId(val) {
  return typeof val === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(val);
}

function isValidChatId(val) {
  return typeof val === 'string' && /^-?\d{5,20}$/.test(val);
}

function isValidNoteId(val) {
  return typeof val === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(val);
}

function isValidPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  const exactAllowed = new Set([
    'fcm.googleapis.com',
    'android.googleapis.com',
    'updates.push.services.mozilla.com',
    'web.push.apple.com',
    'jmt17.google.com'
  ]);
  if (exactAllowed.has(host)) return true;
  if (host.endsWith('.notify.windows.com')) return true;
  if (host.endsWith('.push.apple.com')) return true;
  if (host.endsWith('.push.services.mozilla.com')) return true;
  if (host.endsWith('.fcm.googleapis.com')) return true;
  return false;
}

function sanitizeSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  if (!isValidPushEndpoint(sub.endpoint)) return null;
  const keys = sub.keys;
  if (!keys || typeof keys !== 'object') return null;
  if (typeof keys.p256dh !== 'string' || keys.p256dh.length < 10 || keys.p256dh.length > 256) return null;
  if (typeof keys.auth !== 'string' || keys.auth.length < 8 || keys.auth.length > 128) return null;
  return {
    endpoint: sub.endpoint,
    expirationTime: typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
    keys: {
      p256dh: keys.p256dh,
      auth: keys.auth
    }
  };
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function cleanText(val, maxLen = 280) {
  return String(val || '')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, maxLen);
}

function normPriority(p) {
  const s = String(p || 'mid').toLowerCase();
  if (s === 'high') return 'high';
  if (s === 'low' || s === 'slow') return 'low';
  return 'mid';
}

function sanitizeNote(raw) {
  if (!raw || typeof raw !== 'object' || !isValidNoteId(String(raw.id || ''))) return null;
  const remindAt = typeof raw.remindAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw.remindAt)
    ? raw.remindAt.slice(0, 16)
    : null;
  const repeatAllowed = ['none', 'daily', 'weekly', 'biweekly', 'monthly', 'yearly'];
  const repeat = repeatAllowed.includes(String(raw.repeat || 'none')) ? String(raw.repeat || 'none') : 'none';
  const leadMin = Number.isFinite(Number(raw.leadMin)) ? Math.max(0, Math.min(10080, Math.round(Number(raw.leadMin)))) : 0;
  const snoozeUntil = Number.isFinite(Number(raw.snoozeUntil)) ? Math.max(0, Number(raw.snoozeUntil)) : 0;
  const midNotifiedFor = typeof raw.midNotifiedFor === 'string' ? raw.midNotifiedFor.slice(0, 32) : null;
  const textRaw = String(raw.text || '');
  const firstLine = textRaw.split('\n').map(s => s.replace(/^[☐☑✅⬜\[\]\sxX]+/, '').trim()).filter(Boolean)[0] || '';
  return {
    id: String(raw.id),
    text: cleanText(firstLine || (raw.audioId ? 'Voice note tersimpan' : 'Catatan pengingat'), 220),
    priority: normPriority(raw.priority),
    category: cleanText(raw.category || '', 48),
    remindAt,
    repeat,
    leadMin,
    done: !!raw.done,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : '',
    snoozeUntil,
    midNotifiedFor
  };
}

function getOrCreateDevice(deviceId) {
  if (!state.devices[deviceId]) {
    state.devices[deviceId] = {
      actionToken: crypto.randomBytes(24).toString('hex'),
      subscription: null,
      telegramChatId: null,
      notes: [],
      meta: {}, // per-note lastHighSentAt, lastMidSentFor
      attendance: null, // { date, attended, lastSentAt }
      pendingActions: [], // { action, noteId, at, until?, newRemindAt? }
      updatedAt: new Date().toISOString()
    };
  }
  const dev = state.devices[deviceId];
  if (!dev.actionToken) dev.actionToken = crypto.randomBytes(24).toString('hex');
  if (!dev.meta || typeof dev.meta !== 'object') dev.meta = {};
  if (!Array.isArray(dev.notes)) dev.notes = [];
  if (!Array.isArray(dev.pendingActions)) dev.pendingActions = [];
  return dev;
}

/* ---------------- Waktu WIB (UTC+7) ---------------- */
function getWibNowParts(nowMs = Date.now()) {
  const shifted = new Date(nowMs + WIB_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return {
    dateStr: `${y}-${m}-${d}`,
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes()
  };
}

function parseWibDateTimeMs(str) {
  if (typeof str !== 'string') return NaN;
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return NaN;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+07:00`;
  return Date.parse(iso);
}

function formatWibDateTimeStr(ms) {
  const shifted = new Date(ms + WIB_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

function computeNextRemindAt(remindAtStr, repeat, nowMs) {
  if (!remindAtStr || !repeat || repeat === 'none') return null;
  const baseMs = parseWibDateTimeMs(remindAtStr);
  if (Number.isNaN(baseMs)) return null;
  const step = (ms) => {
    const dt = new Date(ms + WIB_OFFSET_MS);
    switch (repeat) {
      case 'daily': dt.setUTCDate(dt.getUTCDate() + 1); break;
      case 'weekly': dt.setUTCDate(dt.getUTCDate() + 7); break;
      case 'biweekly': dt.setUTCDate(dt.getUTCDate() + 14); break;
      case 'monthly': dt.setUTCMonth(dt.getUTCMonth() + 1); break;
      case 'yearly': dt.setUTCFullYear(dt.getUTCFullYear() + 1); break;
      default: return NaN;
    }
    return dt.getTime() - WIB_OFFSET_MS;
  };
  let nextMs = step(baseMs);
  let guard = 0;
  while (Number.isFinite(nextMs) && nextMs <= nowMs && guard++ < 500) {
    nextMs = step(nextMs);
  }
  if (!Number.isFinite(nextMs)) return null;
  return formatWibDateTimeStr(nextMs);
}

/* ---------------- Pengirim Web Push & Telegram ---------------- */
async function sendWebPush(deviceId, device, payload) {
  if (!vapidInfo.enabled || !device.subscription) return { sent: false, reason: 'no-sub' };
  const enriched = Object.assign({}, payload, {
    deviceId,
    actionToken: device.actionToken
  });
  try {
    await webpush.sendNotification(device.subscription, JSON.stringify(enriched), {
      TTL: 3600,
      urgency: payload.kind === 'mid' ? 'normal' : 'high'
    });
    return { sent: true };
  } catch (err) {
    const status = err && err.statusCode;
    if (status === 404 || status === 410) {
      device.subscription = null;
      persistState();
    }
    return { sent: false, status, reason: (err && err.message) || 'push-error' };
  }
}

async function sendTelegramMessage(chatId, text) {
  if (!TELEGRAM_BOT_TOKEN || !isValidChatId(String(chatId || ''))) {
    return { sent: false, reason: TELEGRAM_BOT_TOKEN ? 'no-chat' : 'no-token' };
  }
  try {
    const resp = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: String(chatId),
        text: cleanText(text, 3500),
        disable_notification: false
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (!resp.ok) {
      return { sent: false, status: resp.status, reason: 'tg-http-' + resp.status };
    }
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: (err && err.message) || 'tg-error' };
  }
}

async function dispatchReminder(deviceId, device, payload) {
  const results = {};
  if (device.subscription) {
    results.webPush = await sendWebPush(deviceId, device, payload);
  }
  if (TELEGRAM_BOT_TOKEN && device.telegramChatId) {
    const tgText = `${payload.title}\n\n${payload.body}`;
    results.telegram = await sendTelegramMessage(device.telegramChatId, tgText);
  }
  return results;
}

/* ---------------- Sinkronisasi Latar Belakang dari Supabase Vault ---------------- */
async function pollVaultNotesIfNeeded(nowMs = Date.now()) {
  const deviceIds = Object.keys(state.devices);
  if (!deviceIds.length) return;
  if ((nowMs - (state.lastVaultPollAt || 0)) < VAULT_POLL_INTERVAL_MS) return;
  state.lastVaultPollAt = nowMs;
  try {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/vault?kunci=eq.cashflow_data&select=isi&limit=1`, {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!resp.ok) return;
    const rows = await resp.json();
    const remoteNotes = rows && rows[0] && rows[0].isi && Array.isArray(rows[0].isi.notes)
      ? rows[0].isi.notes.slice(0, 500).map(sanitizeNote).filter(Boolean)
      : null;
    if (!remoteNotes) return;

    let changed = false;
    for (const id of deviceIds) {
      const dev = state.devices[id];
      if (!dev.subscription && !dev.telegramChatId) continue;
      // Merge ringan berdasarkan updatedAt agar tidak menimpa status lokal/pending action yang lebih baru
      const byId = new Map(dev.notes.map(n => [n.id, n]));
      for (const rn of remoteNotes) {
        const cur = byId.get(rn.id);
        if (!cur || (rn.updatedAt && (!cur.updatedAt || rn.updatedAt > cur.updatedAt))) {
          // Pertahankan snoozeUntil/midNotifiedFor terbaru bila ada
          if (cur && cur.snoozeUntil > (rn.snoozeUntil || 0)) rn.snoozeUntil = cur.snoozeUntil;
          if (cur && cur.midNotifiedFor && !rn.midNotifiedFor && cur.remindAt === rn.remindAt) {
            rn.midNotifiedFor = cur.midNotifiedFor;
          }
          byId.set(rn.id, rn);
          changed = true;
        }
      }
      if (changed) dev.notes = Array.from(byId.values()).slice(0, 500);
    }
    if (changed) persistState();
  } catch {
    // Abaikan diam-diam bila offline/timeout
  }
}

/* ---------------- Evaluator Jadwal Alarm Server ---------------- */
let isEvaluating = false;

async function evaluateReminders(nowMs = Date.now()) {
  if (isEvaluating) return;
  isEvaluating = true;
  try {
    await pollVaultNotesIfNeeded(nowMs);
    const wib = getWibNowParts(nowMs);
    let dirty = false;

    for (const deviceId of Object.keys(state.devices)) {
      const dev = state.devices[deviceId];
      const canSendPush = !!(vapidInfo.enabled && dev.subscription);
      const canSendTg = !!(TELEGRAM_BOT_TOKEN && dev.telegramChatId);
      if (!canSendPush && !canSendTg) continue;

      const activeIds = new Set();
      for (const note of dev.notes) {
        activeIds.add(note.id);
        if (note.done) {
          if (dev.meta[note.id]) { delete dev.meta[note.id]; dirty = true; }
          continue;
        }
        const meta = dev.meta[note.id] || (dev.meta[note.id] = {});
        const prio = normPriority(note.priority);

        if (prio === 'low') continue;

        if (prio === 'mid') {
          if (!note.remindAt) continue;
          const dueMs = parseWibDateTimeMs(note.remindAt);
          if (Number.isNaN(dueMs)) continue;
          const fireMs = dueMs - (note.leadMin || 0) * 60000;
          if (nowMs < fireMs) continue;
          const stamp = String(note.remindAt);
          if (note.midNotifiedFor === stamp || meta.lastMidSentFor === stamp) continue;

          note.midNotifiedFor = stamp;
          meta.lastMidSentFor = stamp;
          dirty = true;

          await dispatchReminder(deviceId, dev, {
            kind: 'mid',
            noteId: note.id,
            view: 'notes',
            title: '🟡 Pengingat Noted (Mid)',
            body: note.text + (note.category ? `\nKategori: ${note.category}` : ''),
            tag: `notes-mid-${note.id}`,
            renotify: false,
            requireInteraction: false,
            url: '/?view=notes'
          });

          // Jika berulang, jadwalkan kemunculan berikutnya di server dan simpan pendingAction untuk client
          if (note.repeat && note.repeat !== 'none') {
            const nextStr = computeNextRemindAt(note.remindAt, note.repeat, nowMs);
            if (nextStr) {
              note.remindAt = nextStr;
              note.midNotifiedFor = null;
              meta.lastMidSentFor = null;
              dev.pendingActions.push({ action: 'advance_remind', noteId: note.id, remindAt: nextStr, at: nowMs });
              if (dev.pendingActions.length > 50) dev.pendingActions = dev.pendingActions.slice(-50);
            }
          } else {
            dev.pendingActions.push({ action: 'mid_notified', noteId: note.id, stamp, at: nowMs });
            if (dev.pendingActions.length > 50) dev.pendingActions = dev.pendingActions.slice(-50);
          }
          continue;
        }

        if (prio === 'high') {
          if (note.remindAt) {
            const dueMs = parseWibDateTimeMs(note.remindAt);
            if (Number.isNaN(dueMs)) continue;
            const fireMs = dueMs - (note.leadMin || 0) * 60000;
            if (nowMs < fireMs) continue;
          }
          if (note.snoozeUntil && nowMs < note.snoozeUntil) continue;
          if (meta.lastHighSentAt && (nowMs - meta.lastHighSentAt) < HIGH_REPEAT_MS) continue;

          meta.lastHighSentAt = nowMs;
          dirty = true;

          await dispatchReminder(deviceId, dev, {
            kind: 'high',
            noteId: note.id,
            view: 'notes',
            title: '🔴 Alarm Noted High',
            body: `${note.text}\nUlang tiap 1 jam sampai dicentang selesai.`,
            tag: `notes-alarm-${note.id}`,
            renotify: true,
            requireInteraction: true,
            url: '/?view=notes'
          });
        }
      }

      // Bersihkan meta catatan yang sudah terhapus
      for (const metaKey of Object.keys(dev.meta)) {
        if (!activeIds.has(metaKey)) {
          delete dev.meta[metaKey];
          dirty = true;
        }
      }

      // Pengingat Absensi 09:00 WIB (ulang tiap 5 menit sampai diisi)
      const att = dev.attendance;
      if (att && att.date === wib.dateStr && !att.attended && wib.hours >= 9) {
        const lastSent = Number(att.lastSentAt || 0);
        if ((nowMs - lastSent) >= ATTEND_INTERVAL_MS) {
          att.lastSentAt = nowMs;
          dirty = true;
          await dispatchReminder(deviceId, dev, {
            kind: 'attendance',
            view: 'workflow',
            title: '⏰ Alarm Pengingat Absensi (09:00 WIB)',
            body: 'Absensi hari ini belum diisi. Ketuk untuk memilih Masuk, Telat, atau Libur.',
            tag: `absensi-reminder-${wib.dateStr}`,
            renotify: true,
            requireInteraction: true,
            url: '/?view=workflow'
          });
        }
      }
    }

    if (dirty) persistState();
  } finally {
    isEvaluating = false;
  }
}

setInterval(() => {
  evaluateReminders().catch(() => {});
}, SCHEDULER_INTERVAL_MS);

/* ---------------- Middleware & Static ---------------- */
app.use(express.json({ limit: '512kb' }));

app.use((req, res, next) => {
  if (req.path === '/sw.js' || req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

/* ---------------- API Push & Reminder ---------------- */
app.get('/api/push/config', (_req, res) => {
  const wib = getWibNowParts();
  res.json({
    vapidPublicKey: vapidInfo.publicKey,
    webPushEnabled: vapidInfo.enabled,
    telegramBotEnabled: !!TELEGRAM_BOT_TOKEN,
    serverTimeWib: `${wib.dateStr}T${String(wib.hours).padStart(2, '0')}:${String(wib.minutes).padStart(2, '0')}+07:00`
  });
});

app.post('/api/push/subscribe', (req, res) => {
  const { deviceId, subscription, telegramChatId } = req.body || {};
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ ok: false, error: 'deviceId tidak valid' });
  }
  const dev = getOrCreateDevice(deviceId);

  if (subscription) {
    const cleanSub = sanitizeSubscription(subscription);
    if (!cleanSub) {
      return res.status(400).json({ ok: false, error: 'Subscription push tidak valid' });
    }
    dev.subscription = cleanSub;
  }
  if (telegramChatId !== undefined && telegramChatId !== null && telegramChatId !== '') {
    const chatStr = String(telegramChatId).trim();
    if (!isValidChatId(chatStr)) {
      return res.status(400).json({ ok: false, error: 'telegramChatId tidak valid' });
    }
    dev.telegramChatId = chatStr;
  }
  dev.updatedAt = new Date().toISOString();
  persistState();

  return res.json({
    ok: true,
    actionToken: dev.actionToken,
    hasSubscription: !!dev.subscription,
    hasTelegramChatId: !!dev.telegramChatId,
    telegramBotEnabled: !!TELEGRAM_BOT_TOKEN
  });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const { deviceId, actionToken } = req.body || {};
  if (!isValidDeviceId(deviceId) || !state.devices[deviceId]) {
    return res.json({ ok: true });
  }
  const dev = state.devices[deviceId];
  if (actionToken && !tokensEqual(dev.actionToken, actionToken)) {
    return res.status(403).json({ ok: false, error: 'Token tidak valid' });
  }
  dev.subscription = null;
  dev.updatedAt = new Date().toISOString();
  persistState();
  return res.json({ ok: true });
});

app.post('/api/reminders/sync', (req, res) => {
  const { deviceId, actionToken, telegramChatId, notes, attendance } = req.body || {};
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ ok: false, error: 'deviceId tidak valid' });
  }
  const dev = getOrCreateDevice(deviceId);
  // Bila perangkat sudah punya token dan client mengirim token lama yg tidak cocok, tolak
  if (actionToken && !tokensEqual(dev.actionToken, actionToken)) {
    return res.status(403).json({ ok: false, error: 'Token tidak valid' });
  }

  if (telegramChatId !== undefined && telegramChatId !== null && telegramChatId !== '') {
    const chatStr = String(telegramChatId).trim();
    if (isValidChatId(chatStr)) dev.telegramChatId = chatStr;
  }

  const pendingToReturn = dev.pendingActions.slice();
  dev.pendingActions = [];

  if (Array.isArray(notes)) {
    const cleaned = notes.slice(0, 500).map(sanitizeNote).filter(Boolean);
    const oldById = new Map(dev.notes.map(n => [n.id, n]));
    dev.notes = cleaned.map((n) => {
      const prev = oldById.get(n.id);
      if (prev) {
        // Jika baru saja ditandai selesai atau di-snooze di server oleh tombol notifikasi, jaga agar tidak tertimpa
        const hasDonePending = pendingToReturn.some(p => p.action === 'done' && p.noteId === n.id);
        if (hasDonePending) n.done = true;
        const snoozePending = pendingToReturn.filter(p => p.action === 'snooze' && p.noteId === n.id).pop();
        if (snoozePending && snoozePending.until > (n.snoozeUntil || 0)) {
          n.snoozeUntil = snoozePending.until;
        }
        // Bila jadwal/teks berubah pada note High, reset lastHighSentAt agar bisa langsung aktif sesuai jadwal baru
        if (prev.remindAt !== n.remindAt || prev.priority !== n.priority) {
          if (dev.meta[n.id]) delete dev.meta[n.id];
        }
      }
      return n;
    });
  }

  if (attendance && typeof attendance === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(attendance.date || ''))) {
    const prevAtt = dev.attendance || {};
    const sameDate = prevAtt.date === attendance.date;
    dev.attendance = {
      date: String(attendance.date),
      attended: !!attendance.attended,
      lastSentAt: sameDate
        ? Math.max(Number(prevAtt.lastSentAt || 0), Number(attendance.lastRemindAt || 0))
        : Number(attendance.lastRemindAt || 0)
    };
  }

  dev.updatedAt = new Date().toISOString();
  persistState();

  return res.json({
    ok: true,
    actionToken: dev.actionToken,
    pendingActions: pendingToReturn,
    hasSubscription: !!dev.subscription,
    hasTelegramChatId: !!dev.telegramChatId,
    telegramBotEnabled: !!TELEGRAM_BOT_TOKEN,
    webPushEnabled: vapidInfo.enabled
  });
});

app.post('/api/reminders/action', (req, res) => {
  const { deviceId, actionToken, action, noteId } = req.body || {};
  if (!isValidDeviceId(deviceId) || !isValidNoteId(String(noteId || ''))) {
    return res.status(400).json({ ok: false, error: 'Parameter tidak valid' });
  }
  const dev = state.devices[deviceId];
  if (!dev || !tokensEqual(dev.actionToken, actionToken)) {
    return res.status(403).json({ ok: false, error: 'Token tidak valid' });
  }
  const note = dev.notes.find(n => n.id === noteId);
  const nowMs = Date.now();

  if (action === 'done') {
    if (note) note.done = true;
    delete dev.meta[noteId];
    dev.pendingActions.push({ action: 'done', noteId, at: nowMs });
    persistState();
    return res.json({ ok: true, action: 'done', noteId });
  }
  if (action === 'snooze') {
    const until = nowMs + HIGH_REPEAT_MS;
    if (note) note.snoozeUntil = until;
    if (!dev.meta[noteId]) dev.meta[noteId] = {};
    dev.meta[noteId].lastHighSentAt = nowMs;
    dev.pendingActions.push({ action: 'snooze', noteId, at: nowMs, until });
    persistState();
    return res.json({ ok: true, action: 'snooze', noteId, until });
  }
  return res.status(400).json({ ok: false, error: 'Aksi tidak dikenal' });
});

app.post('/api/reminders/test', async (req, res) => {
  const { deviceId, actionToken } = req.body || {};
  if (!isValidDeviceId(deviceId) || !state.devices[deviceId]) {
    return res.status(404).json({ ok: false, error: 'Perangkat belum terdaftar' });
  }
  const dev = state.devices[deviceId];
  if (actionToken && !tokensEqual(dev.actionToken, actionToken)) {
    return res.status(403).json({ ok: false, error: 'Token tidak valid' });
  }
  const results = await dispatchReminder(deviceId, dev, {
    kind: 'high',
    noteId: '',
    view: 'notes',
    title: '🔔 Tes Alarm Latar Belakang',
    body: 'Notifikasi berhasil aktif! Alarm Workflow Noted akan tetap masuk walau Mini App ditutup.',
    tag: 'alima-test-push',
    renotify: true,
    requireInteraction: false,
    url: '/?view=notes'
  });
  return res.json({ ok: true, results });
});

/* ---------------- Existing vCard Route ---------------- */
function cleanVcardText(val, maxLen = 120) {
  return String(val || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[;\\]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

app.get('/api/vcard', (req, res) => {
  const name = cleanVcardText(req.query.name || 'Pelanggan Servis', 80);
  const phone = String(req.query.phone || '').replace(/[^\d+]/g, '').slice(0, 24);
  const intl = String(req.query.intl || '').replace(/[^\d+]/g, '').slice(0, 24);
  const note = cleanVcardText(req.query.note || 'Servis Mas Cim', 160);
  const rawFn = String(req.query.fn || 'kontak-pelanggan.vcf').replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileName = rawFn.toLowerCase().endsWith('.vcf') ? rawFn : `${rawFn}.vcf`;

  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${name}`,
    `N:${name};;;;`,
  ];
  if (phone) lines.push(`TEL;TYPE=CELL;TYPE=VOICE;TYPE=PREF:${phone}`);
  if (intl && intl.replace(/^\+/, '') !== phone.replace(/^\+/, '')) {
    lines.push(`TEL;TYPE=WORK;TYPE=VOICE:+${intl.replace(/^\+/, '')}`);
  }
  if (note) lines.push(`NOTE:${note}`);
  lines.push('END:VCARD');

  const ua = String(req.headers['user-agent'] || '');
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
  res.setHeader('Content-Disposition', `${isIos ? 'inline' : 'attachment'}; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(lines.join('\r\n'));
});


/* ---------------- API Nava Trader: quote & alerts ---------------- */
const ALERTS_FILE = path.join(DATA_DIR, 'alerts.json');

function loadAlerts() {
  try {
    ensureDataDir();
    if (fs.existsSync(ALERTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          settings: parsed.settings || { aktif: true, jam_aktif_start: '09:00', jam_aktif_end: '15:30', jeda_menit: 15 },
          watch: Array.isArray(parsed.watch) ? parsed.watch : [],
          corporate: Array.isArray(parsed.corporate) ? parsed.corporate : [],
          log: Array.isArray(parsed.log) ? parsed.log : []
        };
      }
    }
  } catch (err) { console.warn('[alerts] gagal membaca', err && err.message); }
  return { settings: { aktif: true, jam_aktif_start: '09:00', jam_aktif_end: '15:30', jeda_menit: 15 }, watch: [], corporate: [], log: [] };
}

function saveAlerts(data) {
  ensureDataDir();
  fs.writeFileSync(ALERTS_FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
}

app.get('/api/alerts', (_req, res) => {
  const d = loadAlerts();
  res.json({ ok: true, settings: d.settings, watch: d.watch, corporate: d.corporate });
});

app.get('/api/alerts/log', (req, res) => {
  const d = loadAlerts();
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  res.json({ ok: true, log: d.log.slice(-limit).reverse() });
});

app.put('/api/alerts/settings', (req, res) => {
  const d = loadAlerts();
  d.settings = { ...d.settings, ...(req.body || {}) };
  saveAlerts(d);
  res.json({ ok: true, settings: d.settings });
});

app.post('/api/alerts', (req, res) => {
  const body = req.body || {};
  const kode = String(body.kode || '').trim().toUpperCase();
  if (!kode) return res.status(400).json({ ok: false, error: 'kode wajib diisi' });
  const d = loadAlerts();
  d.watch = d.watch.filter((x) => String(x.kode || '').toUpperCase() !== kode);
  d.watch.push({ ...body, kode });
  saveAlerts(d);
  res.json({ ok: true, watch: d.watch });
});

app.delete('/api/alerts/:kode', (req, res) => {
  const kode = String(req.params.kode || '').toUpperCase();
  const d = loadAlerts();
  d.watch = d.watch.filter((x) => String(x.kode || '').toUpperCase() !== kode);
  saveAlerts(d);
  res.json({ ok: true, watch: d.watch });
});

async function ambilYahoo(symbol) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(symbol) + '?interval=1m&range=1d';
  const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!resp.ok) throw new Error('Yahoo HTTP ' + resp.status);
  const data = await resp.json();
  const r = data && data.chart && data.chart.result && data.chart.result[0];
  const meta = (r && r.meta) || {};
  const harga = meta.regularMarketPrice;
  if (harga == null || Number.isNaN(harga)) throw new Error('harga tidak valid');
  const prev = meta.chartPreviousClose || meta.previousClose;
  const volumeArr = r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].volume;
  return {
    kode: String(meta.symbol || symbol).toUpperCase().replace(/\.JK$/, ''),
    harga,
    perubahan: prev ? ((harga - prev) / prev) * 100 : null,
    volume: volumeArr && volumeArr.length ? (volumeArr[volumeArr.length - 1] || 0) : 0,
    labelData: 'Real-time',
    keyakinan: 'tinggi',
    jumlahSumber: 1,
    waktuEpoch: meta.regularMarketTime || null
  };
}

app.get('/api/quote', async (req, res) => {
  const codes = String(req.query.codes || '').split(',')
    .map((c) => c.trim().toUpperCase()).filter(Boolean).slice(0, 20);
  const symbols = codes.map((c) => c.replace(/\.JK$/, '') + '.JK');
  if (req.query.ihsg !== '0') symbols.push('^JKSE');
  const hasil = await Promise.all(symbols.map((s) => ambilYahoo(s).catch(() => null)));
  const saham = hasil.filter((x) => x && x.kode !== '^JKSE');
  const ihsg = hasil.find((x) => x && x.kode === '^JKSE') || null;
  if (!saham.length && !ihsg) {
    return res.status(502).json({ ok: false, error: 'Gagal mengambil data harga dari Yahoo Finance' });
  }
  res.json({
    ok: true, saham, ihsg, sumber: 'Yahoo Finance (server)',
    ringkasan: { labelDataIHSG: 'Real-time', jumlahBerhasil: hasil.filter(Boolean).length, jumlahDiminta: symbols.length }
  });
});


/* Data pasar otomatis: bar harian Yahoo diperbarui berkala, cache 5 menit. */
const MARKET_CACHE_FILE = path.join(DATA_DIR, 'market-cache.json');
let marketCache = null;
let marketCacheAt = 0;
const MARKET_TTL_MS = 5 * 60 * 1000;

async function ambilBarYahoo(symbol) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(symbol) + '?interval=1d&range=2y';
  const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!resp.ok) throw new Error('Yahoo HTTP ' + resp.status);
  const data = await resp.json();
  const r = data && data.chart && data.chart.result && data.chart.result[0];
  if (!r || !r.timestamp) throw new Error('bar kosong');
  const q = r.indicators.quote[0];
  const adj = r.indicators.adjclose && r.indicators.adjclose[0] && r.indicators.adjclose[0].adjclose;
  const bar = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.close[i] == null) continue;
    bar.push({
      tgl: new Date(r.timestamp[i] * 1000).toISOString().slice(0, 10),
      open: q.open[i], high: q.high[i], low: q.low[i],
      close: adj && adj[i] != null ? adj[i] : q.close[i],
      volume: q.volume[i] || 0
    });
  }
  return bar;
}

async function segarkanPasar() {
  const dasar = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'data', 'market.json'), 'utf8'));
  const gagal = [];
  for (const s of dasar.saham || []) {
    try { s.bar = await ambilBarYahoo(s.simbolYahoo || (s.kode + '.JK')); }
    catch (e) { gagal.push(s.kode); }
  }
  try { dasar.ihsg.bar = await ambilBarYahoo('^JKSE'); dasar.ihsg.diperbarui = new Date().toISOString(); }
  catch (e) { gagal.push('IHSG'); }
  dasar.meta = dasar.meta || {};
  dasar.meta.diambilPada = new Date().toISOString();
  dasar.meta.terakhirOleh = dasar.meta.diambilPada.slice(0, 10);
  dasar.meta.gagal = gagal;
  dasar.meta.sumber = { nama: 'Yahoo Finance (chart API, server)', url: 'https://finance.yahoo.com', jenis: 'Real-time', catatan: 'Bar harian diperbarui otomatis server; harga intraday real-time lewat /api/quote.' };
  ensureDataDir();
  fs.writeFileSync(MARKET_CACHE_FILE, JSON.stringify(dasar), { mode: 0o600 });
  marketCache = dasar; marketCacheAt = Date.now();
  return dasar;
}

app.get('/api/market', async (_req, res) => {
  try {
    if (marketCache && Date.now() - marketCacheAt < MARKET_TTL_MS) return res.json(marketCache);
    res.json(await segarkanPasar());
  } catch (err) {
    if (marketCache) return res.json(marketCache);
    res.status(502).json({ ok: false, error: 'Gagal memperbarui data pasar: ' + (err && err.message) });
  }
});

// Segarkan di latar tiap 15 menit pada jam bursa (09.00-16.00 WIB, Sen-Jum).
setInterval(() => {
  const wib = new Date(Date.now() + WIB_OFFSET_MS);
  const jam = wib.getUTCHours(), hari = wib.getUTCDay();
  if (hari >= 1 && hari <= 5 && jam >= 9 && jam < 16) {
    segarkanPasar().catch((e) => console.warn('[market] refresh gagal', e && e.message));
  }
}, 15 * 60 * 1000);

/* ---------------- API Google Maps Places (New) Proxy ---------------- */
const MAPS_TARGET_PLACE = {
  query: 'Intika Gadget (Servis HP)',
  latitude: -6.8121471,
  longitude: 110.8423637,
  radiusMeters: 500.0,
  fallbackUrl: 'https://www.google.com/maps/place/Intika+Gadget+(Servis+HP)/@-6.8123034,110.8419787,15z/data=!4m6!3m5!1s0x2e70c52dd2ca2039:0x89c4d0ccdb60b36c!8m2!3d-6.8121471!4d110.8423637!16s%2Fg%2F11tjvfbtd3'
};
const MAPS_CACHE_TTL_MS = 10 * 60 * 1000;
const MAPS_FORCE_COOLDOWN_MS = 15 * 1000;
const MAPS_QUOTA_HELP_URL = 'https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors';
let mapsStatsCache = null;
let mapsStatsFetchedAt = 0;
let mapsLastAttemptAt = 0;

function pickClosestPlace(places, targetLat, targetLng) {
  if (!Array.isArray(places) || !places.length) return null;
  const distSq = (p) => {
    const lat = p && p.location && typeof p.location.latitude === 'number' ? p.location.latitude : NaN;
    const lng = p && p.location && typeof p.location.longitude === 'number' ? p.location.longitude : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Infinity;
    const dLat = lat - targetLat;
    const dLng = lng - targetLng;
    return dLat * dLat + dLng * dLng;
  };
  const namedMatches = places.filter((p) => {
    const nm = String((p && p.displayName && p.displayName.text) || '').toLowerCase();
    return nm.includes('intika');
  });
  const pool = namedMatches.length ? namedMatches : places;
  return pool.slice().sort((a, b) => distSq(a) - distSq(b))[0] || null;
}

app.get('/api/maps/place-stats', async (req, res) => {
  const apiKey = (process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: 'Kunci Google Maps API belum tersedia di server.'
    });
  }

  const now = Date.now();
  const force = req.query.force === '1';
  if (mapsStatsCache) {
    const ageMs = now - mapsStatsFetchedAt;
    if ((!force && ageMs < MAPS_CACHE_TTL_MS) || (force && (now - mapsLastAttemptAt) < MAPS_FORCE_COOLDOWN_MS)) {
      return res.json({ ...mapsStatsCache, cached: true });
    }
  }

  mapsLastAttemptAt = now;
  try {
    const upstream = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.googleMapsUri',
        'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio'
      },
      body: JSON.stringify({
        textQuery: MAPS_TARGET_PLACE.query,
        languageCode: 'id',
        regionCode: 'ID',
        pageSize: 5,
        locationBias: {
          circle: {
            center: {
              latitude: MAPS_TARGET_PLACE.latitude,
              longitude: MAPS_TARGET_PLACE.longitude
            },
            radius: MAPS_TARGET_PLACE.radiusMeters
          }
        }
      }),
      signal: AbortSignal.timeout(10000)
    });

    const data = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      const apiStatus = data && data.error && data.error.status ? String(data.error.status) : '';
      const rawMsg = data && data.error && data.error.message ? String(data.error.message) : '';
      const isQuota = upstream.status === 429 || apiStatus === 'RESOURCE_EXHAUSTED';
      if (isQuota) {
        return res.status(429).json({
          ok: false,
          quotaExceeded: true,
          status: apiStatus || 'RESOURCE_EXHAUSTED',
          error: 'Kuota demo Google Maps sementara habis. Coba lagi nanti atau atur kunci API Anda.',
          helpUrl: MAPS_QUOTA_HELP_URL
        });
      }
      return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
        ok: false,
        status: apiStatus || ('HTTP_' + upstream.status),
        error: rawMsg ? cleanText(rawMsg.replace(apiKey, '[redacted]'), 180) : 'Gagal mengambil data Google Maps.'
      });
    }

    const place = pickClosestPlace(data && data.places, MAPS_TARGET_PLACE.latitude, MAPS_TARGET_PLACE.longitude);
    if (!place) {
      return res.status(404).json({
        ok: false,
        error: 'Lokasi Intika Gadget (Servis HP) tidak ditemukan di Google Maps.'
      });
    }

    const userRatingCount = Number.isFinite(Number(place.userRatingCount))
      ? Math.max(0, Math.round(Number(place.userRatingCount)))
      : null;
    const rating = Number.isFinite(Number(place.rating))
      ? Number(place.rating)
      : null;
    const safeUrl = (typeof place.googleMapsUri === 'string' && /^https:\/\/(www\.)?(google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl)\b/i.test(place.googleMapsUri))
      ? place.googleMapsUri
      : MAPS_TARGET_PLACE.fallbackUrl;

    const payload = {
      ok: true,
      placeId: place.id || null,
      name: (place.displayName && place.displayName.text) || MAPS_TARGET_PLACE.query,
      rating,
      userRatingCount,
      mapsUrl: safeUrl,
      fetchedAt: new Date(now).toISOString(),
      cached: false
    };
    mapsStatsCache = payload;
    mapsStatsFetchedAt = now;
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: 'Koneksi ke Google Maps timeout atau gagal. Silakan coba lagi atau isi manual.'
    });
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({ ok: false, error: 'Endpoint API tidak ditemukan' });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT} (WebPush: ${vapidInfo.enabled ? vapidInfo.source : 'off'}, TelegramBot: ${TELEGRAM_BOT_TOKEN ? 'on' : 'off'})`);
});
