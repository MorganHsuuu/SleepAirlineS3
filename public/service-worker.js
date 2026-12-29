'use strict';

const LANDING_REMINDER_TAG = 'sleep-airline-landing-reminder';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  event.waitUntil(self.registration.showNotification(payload.title || 'Sleep Airline reminder', {
    body: payload.body || 'When you wake, return to Sleep Airline and tap Land.',
    tag: payload.tag || LANDING_REMINDER_TAG,
    renotify: false,
    requireInteraction: true,
    icon: '/images/brand-logo.png?v=4',
    badge: '/images/brand-logo.png?v=4',
    data: { url: payload.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) return client.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    return undefined;
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'SHOW_LANDING_REMINDER') return;
  event.waitUntil(self.registration.showNotification(data.title || 'Sleep Airline reminder', {
    body: data.body || 'When you wake, return to Sleep Airline and tap Land.',
    tag: data.tag || LANDING_REMINDER_TAG,
    renotify: false,
    requireInteraction: true,
    icon: '/images/brand-logo.png?v=4',
    badge: '/images/brand-logo.png?v=4',
    data: { url: data.url || '/' },
  }));
});
