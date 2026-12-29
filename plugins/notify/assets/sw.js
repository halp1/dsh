/* dsh-plugin-notify service worker: pushed notifications, their buttons, and the share target. */
'use strict';

const SHARE_PATH = '/notify/share';
const SHARE_CACHE = 'dsh-notify-share';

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
    actions: Array.isArray(data.actions) ? data.actions : [],
    data: { url, interactionId: data.interactionId },
  }));
});

function sessionOf(url) {
  try {
    return new URL(url, self.location.origin).searchParams.get('notify-session');
  } catch {
    return null;
  }
}

async function openApp(url) {
  const sessionId = sessionOf(url);
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
  if (open) {
    await open.focus();
    if (sessionId) open.postMessage({ type: 'notify:open-session', sessionId });
    return;
  }
  await self.clients.openWindow(new URL(url, self.location.origin).href);
}

/** Answer without opening the app. Any failure leaves a notification that does open it. */
async function decide(notification, decision) {
  const { interactionId, url } = notification.data;
  const report = (body) => self.registration.showNotification(notification.title, {
    body, tag: notification.tag, icon: '/icon-192.png', badge: '/notify/badge.png', data: { url },
  });
  try {
    const response = await fetch('/notify/app/answer', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: interactionId, decision }),
    });
    if (response.status === 401) return await report('Sign in to answer. Nothing was sent.');
    if (!response.ok) return await report(`The answer was refused (${response.status}).`);
    const { status } = await response.json();
    if (status === 'gone') await report('This request is no longer waiting.');
  } catch {
    await report('DSH is not reachable. Nothing was sent.');
  }
}

self.addEventListener('notificationclick', (event) => {
  const { notification, action } = event;
  notification.close();
  const { url = '/', interactionId } = notification.data || {};
  const decided = interactionId && (action === 'approve' || action === 'deny');
  event.waitUntil(decided ? decide(notification, action) : openApp(url));
});

/** Hold the shared content in a cache the page empties. */
async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  await Promise.all((await cache.keys()).map((key) => cache.delete(key)));
  const text = ['title', 'text', 'url']
    .map((key) => form.get(key))
    .filter((value, index, all) => typeof value === 'string' && value !== '' && all.indexOf(value) === index)
    .join('\n');
  const files = form.getAll('files').filter((file) => typeof file !== 'string');
  await Promise.all(files.map((file, index) => cache.put(`/notify/shared/${index}`, new Response(file, {
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-name': encodeURIComponent(file.name) },
  }))));
  await cache.put('/notify/shared/text', new Response(text));
  return Response.redirect('/?notify-share=1', 303);
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'POST' || new URL(event.request.url).pathname !== SHARE_PATH) return;
  event.respondWith(receiveShare(event.request).catch(() => Response.redirect('/?notify-share=failed', 303)));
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
