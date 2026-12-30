/* Service Worker — Cashflow Alima / Workflow & Noted Background Alarms */
'use strict';

self.addEventListener('install', function (event) {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  var payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (e) {
      payload = { title: 'Pengingat Cashflow Alima', body: event.data.text() };
    }
  }

  var title = String(payload.title || '🔔 Pengingat Workflow Noted');
  var kind = payload.kind || 'high';
  var noteId = payload.noteId || '';
  var view = payload.view || (kind === 'attendance' ? 'notes' : 'notes');
  if (kind === 'attendance' || kind === 'attendance_confirm') view = 'workflow';

  var actions = [];
  if (kind === 'high' && noteId) {
    actions = [
      { action: 'done', title: '✓ Selesai' },
      { action: 'snooze', title: '🔕 Tunda 1 Jam' }
    ];
  } else if (kind === 'mid' && noteId) {
    actions = [
      { action: 'done', title: '✓ Selesai' },
      { action: 'open', title: 'Buka' }
    ];
  } else if (kind === 'attendance') {
    actions = [
      { action: 'open', title: 'Buka Absensi' }
    ];
  } else if (kind === 'attendance_confirm') {
    actions = [
      { action: 'open', title: 'Lihat Absensi' }
    ];
  }

  var options = {
    body: String(payload.body || 'Ada pengingat aktif yang perlu dicek.'),
    icon: payload.icon || 'assets/icons/icon-192.png',
    badge: payload.badge || 'assets/icons/icon-192.png',
    tag: payload.tag || ('alima-' + kind + '-' + (noteId || 'global')),
    renotify: payload.renotify !== false,
    requireInteraction: payload.requireInteraction !== false && (kind === 'high' || kind === 'attendance'),
    vibrate: kind === 'mid' ? [120] : (kind === 'attendance_confirm' ? [120, 60, 120] : [260, 120, 260, 120, 260]),
    silent: kind === 'low',
    actions: actions,
    data: {
      url: payload.url || ('/?view=' + view),
      view: view,
      kind: kind,
      noteId: noteId,
      deviceId: payload.deviceId || '',
      actionToken: payload.actionToken || ''
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  var notif = event.notification;
  var data = (notif && notif.data) || {};
  var action = event.action || 'open';
  if (notif) notif.close();

  // Tangani aksi cepat langsung dari notifikasi tanpa perlu membuka Mini App
  if ((action === 'done' || action === 'snooze') && data.noteId && data.deviceId && data.actionToken) {
    event.waitUntil(
      fetch('/api/reminders/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: data.deviceId,
          actionToken: data.actionToken,
          action: action,
          noteId: data.noteId
        })
      }).then(function () {
        // Beri tahu tab yang sedang terbuka (bila ada) agar langsung sinkron
        return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      }).then(function (clientList) {
        (clientList || []).forEach(function (client) {
          try {
            client.postMessage({
              type: 'nava-reminder-action',
              action: action,
              noteId: data.noteId
            });
          } catch (e) {}
        });
      }).catch(function () {
        // Fallback: bila offline/gagal, buka app agar pengguna bisa menyelesaikan langsung
        var fallbackUrl = data.url || '/?view=notes';
        return self.clients.openWindow(fallbackUrl);
      })
    );
    return;
  }

  var targetUrl = data.url || '/?view=notes';
  var targetView = data.view || 'notes';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if (client && 'focus' in client) {
          try {
            client.postMessage({
              type: 'nava-open-view',
              view: targetView,
              kind: data.kind || '',
              noteId: data.noteId || ''
            });
          } catch (e) {}
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
