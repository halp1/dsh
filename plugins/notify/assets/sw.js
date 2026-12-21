/* dsh-plugin-notify service worker: shows pushed notifications and opens the session a tap names. */
'use strict';

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const url = typeof data.url === 'string' ? data.url : '/';
  event.waitUntil(self.registration.showNotification(data.title || 'DSH', {
    body: data.body || '',
    tag: data.tag || 'dsh',
    renotify: true,
    icon: '/icon-192.png',
    badge: '/notify/badge.png',
    data: { url },
  }));
});

function sessionOf(url) {
  try {
    return new URL(url, self.location.origin).searchParams.get('notify-session');
  } catch {
    return null;
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  const sessionId = sessionOf(url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (open) {
      await open.focus();
      if (sessionId) open.postMessage({ type: 'notify:open-session', sessionId });
      return;
    }
    await self.clients.openWindow(new URL(url, self.location.origin).href);
  })());
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const response = await fetch('/notify/state', { credentials: 'include' });
    if (!response.ok) return;
    const { vapidPublicKey } = await response.json();
    const padded = (vapidPublicKey + '='.repeat((4 - (vapidPublicKey.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    const key = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await fetch('/notify/subscribe', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        subscription: subscription.toJSON(),
        label: 'Device',
        replaces: event.oldSubscription ? event.oldSubscription.endpoint : undefined,
      }),
    });
  })());
});
