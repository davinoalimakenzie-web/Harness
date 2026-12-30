'use strict';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const WORK_START_MINUTES = 9 * 60; // 09:00 WIB

const ALLOWED_OFFICE_SSIDS = Object.freeze([
  'INTIKA PHONEPART',
  'INTIKA PHONEPART_5G'
]);

/**
 * Validasi dan normalisasi nama SSID Wi-Fi kantor.
 * Hanya menerima INTIKA PHONEPART atau INTIKA PHONEPART_5G (case-insensitive, trim spasi).
 * Mengembalikan nama kanonis atau null jika di luar daftar.
 */
function matchOfficeSsid(rawSsid) {
  if (typeof rawSsid !== 'string') return null;
  const cleaned = rawSsid.replace(/\u0000/g, '').trim().replace(/^["']|["']$/g, '').trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  for (const allowed of ALLOWED_OFFICE_SSIDS) {
    if (allowed.toLowerCase() === lower) return allowed;
  }
  return null;
}

/**
 * Hitung status absen otomatis berdasarkan waktu WIB saat Wi-Fi tersambung.
 * - <= 09:00 WIB -> masuk (jam tercatat 09:00, lateMin 0)
 * - > 09:00 WIB  -> terlambat (jam tercatat HH:MM aktual WIB, lateMin = selisih menit)
 */
function evaluateWifiCheckInTime(nowMs = Date.now()) {
  const shifted = new Date(nowMs + WIB_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hours = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const totalMinutes = hours * 60 + minutes;
  const date = `${y}-${m}-${d}`;

  if (totalMinutes <= WORK_START_MINUTES) {
    return {
      date,
      hours,
      minutes,
      status: 'masuk',
      time: '09:00',
      lateMin: 0
    };
  }

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return {
    date,
    hours,
    minutes,
    status: 'terlambat',
    time: `${hh}:${mm}`,
    lateMin: Math.max(1, totalMinutes - WORK_START_MINUTES)
  };
}

function formatLateDuration(lateMin) {
  const mins = Math.max(0, Math.round(Number(lateMin) || 0));
  if (mins <= 0) return '0m';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}j ${m}m`;
  if (h > 0) return `${h}j`;
  return `${m}m`;
}

function buildWifiConfirmMessage(record) {
  const safeSsid = matchOfficeSsid(record && record.ssid) || 'Wi-Fi Kantor';
  const safeTime = String((record && record.time) || '09:00');
  const safeDate = String((record && record.date) || '');
  if (record && record.status === 'terlambat') {
    const dur = formatLateDuration(record.lateMin);
    return {
      title: '⏱ Absen Otomatis Wi-Fi: Telat',
      body: `Tercatat Telat pukul ${safeTime} WIB (+${dur}) pada ${safeDate} saat tersambung ke ${safeSsid}. Alarm & pengingat hari ini dihentikan.`
    };
  }
  return {
    title: '✓ Absen Otomatis Wi-Fi: Masuk',
    body: `Tercatat Masuk tepat waktu (${safeTime} WIB) pada ${safeDate} saat tersambung ke ${safeSsid}. Alarm & pengingat hari ini dihentikan.`
  };
}

/**
 * Tentukan apakah server harus mengabaikan permintaan check-in Wi-Fi baru
 * karena hari tersebut sudah memiliki catatan absen atau libur.
 */
function shouldSkipWifiCheckin(dev, targetDate) {
  if (!dev || !targetDate) return { skip: false, reason: '' };
  const att = dev.attendance;
  if (att && att.date === targetDate && att.attended === true) {
    return { skip: true, reason: 'already_attended' };
  }
  const last = dev.lastWifiCheckin;
  if (last && last.date === targetDate) {
    return { skip: true, reason: 'already_checked_in_wifi' };
  }
  if (Array.isArray(dev.pendingActions) && dev.pendingActions.some((p) => p && p.action === 'wifi_checkin' && p.date === targetDate)) {
    return { skip: true, reason: 'pending_wifi_checkin' };
  }
  return { skip: false, reason: '' };
}

/**
 * Lindungi status absensi hasil Wi-Fi agar tidak tertimpa balik menjadi
 * belum absen (attended: false) oleh sinkronisasi lokal klien yang masih usang.
 */
function mergeAttendanceSync(prevAtt, incomingAtt, pendingToReturn) {
  const prev = (prevAtt && typeof prevAtt === 'object') ? prevAtt : {};
  const incomingDate = String(incomingAtt.date || '');
  const sameDate = prev.date === incomingDate;
  const hasPendingWifi = Array.isArray(pendingToReturn)
    && pendingToReturn.some((p) => p && p.action === 'wifi_checkin' && p.date === incomingDate);

  const nextLastSentAt = sameDate
    ? Math.max(Number(prev.lastSentAt || 0), Number(incomingAtt.lastRemindAt || 0))
    : Number(incomingAtt.lastRemindAt || 0);

  if (!incomingAtt.attended && (hasPendingWifi || (sameDate && prev.attended === true && prev.source === 'wifi'))) {
    return Object.assign({}, prev, {
      date: incomingDate,
      attended: true,
      lastSentAt: 0
    });
  }

  const merged = {
    date: incomingDate,
    attended: !!incomingAtt.attended,
    lastSentAt: nextLastSentAt
  };
  if (sameDate && incomingAtt.attended && prev.source === 'wifi') {
    merged.source = 'wifi';
    if (prev.ssid) merged.ssid = prev.ssid;
    if (prev.status) merged.status = prev.status;
    if (prev.time) merged.time = prev.time;
    if (typeof prev.lateMin === 'number') merged.lateMin = prev.lateMin;
  }
  return merged;
}

module.exports = {
  ALLOWED_OFFICE_SSIDS,
  WORK_START_MINUTES,
  matchOfficeSsid,
  evaluateWifiCheckInTime,
  formatLateDuration,
  buildWifiConfirmMessage,
  shouldSkipWifiCheckin,
  mergeAttendanceSync
};
