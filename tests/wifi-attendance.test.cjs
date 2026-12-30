'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const wifiAtt = require('../lib/wifi-attendance.cjs');

test('matchOfficeSsid menerima INTIKA PHONEPART dan INTIKA PHONEPART_5G dengan normalisasi', () => {
  assert.equal(wifiAtt.matchOfficeSsid('INTIKA PHONEPART'), 'INTIKA PHONEPART');
  assert.equal(wifiAtt.matchOfficeSsid('INTIKA PHONEPART_5G'), 'INTIKA PHONEPART_5G');
  assert.equal(wifiAtt.matchOfficeSsid('  intika phonepart  '), 'INTIKA PHONEPART');
  assert.equal(wifiAtt.matchOfficeSsid('"intika phonepart_5g"'), 'INTIKA PHONEPART_5G');
  assert.equal(wifiAtt.matchOfficeSsid('INTIKA GUEST'), null);
  assert.equal(wifiAtt.matchOfficeSsid('INTIKA PHONEPART 5G'), null);
  assert.equal(wifiAtt.matchOfficeSsid(''), null);
  assert.equal(wifiAtt.matchOfficeSsid(null), null);
});

test('evaluateWifiCheckInTime menentukan masuk vs terlambat sesuai jam WIB', () => {
  // 08:42 WIB = 01:42 UTC
  const before9 = wifiAtt.evaluateWifiCheckInTime(Date.parse('2026-12-30T01:42:00Z'));
  assert.deepEqual(before9, {
    date: '2026-12-30',
    hours: 8,
    minutes: 42,
    status: 'masuk',
    time: '09:00',
    lateMin: 0
  });

  // 09:00 WIB = 02:00 UTC (tepat waktu)
  const exact9 = wifiAtt.evaluateWifiCheckInTime(Date.parse('2026-12-30T02:00:00Z'));
  assert.equal(exact9.status, 'masuk');
  assert.equal(exact9.time, '09:00');
  assert.equal(exact9.lateMin, 0);

  // 09:01 WIB = 02:01 UTC (telat 1 menit)
  const after9One = wifiAtt.evaluateWifiCheckInTime(Date.parse('2026-12-30T02:01:00Z'));
  assert.equal(after9One.status, 'terlambat');
  assert.equal(after9One.time, '09:01');
  assert.equal(after9One.lateMin, 1);

  // 10:25 WIB = 03:25 UTC (telat 85 menit)
  const after9Late = wifiAtt.evaluateWifiCheckInTime(Date.parse('2026-12-30T03:25:00Z'));
  assert.equal(after9Late.status, 'terlambat');
  assert.equal(after9Late.time, '10:25');
  assert.equal(after9Late.lateMin, 85);

  // Rollover tanggal WIB: 2026-12-30 18:00 UTC = 2026-12-31 01:00 WIB
  const rollover = wifiAtt.evaluateWifiCheckInTime(Date.parse('2026-12-30T18:00:00Z'));
  assert.equal(rollover.date, '2026-12-31');
  assert.equal(rollover.status, 'masuk');
});

test('shouldSkipWifiCheckin mengabaikan duplikasi pindah Wi-Fi atau hari yang sudah absen/libur', () => {
  assert.deepEqual(
    wifiAtt.shouldSkipWifiCheckin({ attendance: { date: '2026-12-30', attended: true } }, '2026-12-30'),
    { skip: true, reason: 'already_attended' }
  );
  assert.deepEqual(
    wifiAtt.shouldSkipWifiCheckin({ lastWifiCheckin: { date: '2026-12-30', ssid: 'INTIKA PHONEPART' } }, '2026-12-30'),
    { skip: true, reason: 'already_checked_in_wifi' }
  );
  assert.deepEqual(
    wifiAtt.shouldSkipWifiCheckin({ pendingActions: [{ action: 'wifi_checkin', date: '2026-12-30' }] }, '2026-12-30'),
    { skip: true, reason: 'pending_wifi_checkin' }
  );
  assert.deepEqual(
    wifiAtt.shouldSkipWifiCheckin({ attendance: { date: '2026-12-29', attended: true } }, '2026-12-30'),
    { skip: false, reason: '' }
  );
  assert.deepEqual(
    wifiAtt.shouldSkipWifiCheckin({ attendance: { date: '2026-12-30', attended: false } }, '2026-12-30'),
    { skip: false, reason: '' }
  );
});

test('mergeAttendanceSync melindungi absen Wi-Fi dari sinkronisasi lokal lama (attended: false)', () => {
  const prevWifi = {
    date: '2026-12-30',
    attended: true,
    lastSentAt: 0,
    source: 'wifi',
    ssid: 'INTIKA PHONEPART_5G',
    status: 'masuk',
    time: '09:00',
    lateMin: 0
  };
  const guarded = wifiAtt.mergeAttendanceSync(
    prevWifi,
    { date: '2026-12-30', attended: false, lastRemindAt: 123456 },
    []
  );
  assert.equal(guarded.attended, true);
  assert.equal(guarded.source, 'wifi');
  assert.equal(guarded.ssid, 'INTIKA PHONEPART_5G');
  assert.equal(guarded.lastSentAt, 0);

  // Dengan pending wifi_checkin bahkan saat prevAtt belum tercatat wifi
  const guardedPending = wifiAtt.mergeAttendanceSync(
    { date: '2026-12-30', attended: false, lastSentAt: 100 },
    { date: '2026-12-30', attended: false, lastRemindAt: 200 },
    [{ action: 'wifi_checkin', date: '2026-12-30' }]
  );
  assert.equal(guardedPending.attended, true);
  assert.equal(guardedPending.lastSentAt, 0);

  // Tanggal baru harus boleh attended: false normal
  const nextDay = wifiAtt.mergeAttendanceSync(
    prevWifi,
    { date: '2026-12-31', attended: false, lastRemindAt: 0 },
    []
  );
  assert.equal(nextDay.date, '2026-12-31');
  assert.equal(nextDay.attended, false);
});

test('buildWifiConfirmMessage menyusun pesan konfirmasi Masuk dan Telat dengan jelas', () => {
  const masuk = wifiAtt.buildWifiConfirmMessage({
    date: '2026-12-30',
    status: 'masuk',
    time: '09:00',
    lateMin: 0,
    ssid: 'INTIKA PHONEPART_5G'
  });
  assert.match(masuk.title, /Masuk/);
  assert.match(masuk.body, /INTIKA PHONEPART_5G/);
  assert.match(masuk.body, /09:00/);

  const telat = wifiAtt.buildWifiConfirmMessage({
    date: '2026-12-30',
    status: 'terlambat',
    time: '10:15',
    lateMin: 75,
    ssid: 'INTIKA PHONEPART'
  });
  assert.match(telat.title, /Telat/);
  assert.match(telat.body, /10:15/);
  assert.match(telat.body, /1j 15m/);
  assert.match(telat.body, /INTIKA PHONEPART/);
});
