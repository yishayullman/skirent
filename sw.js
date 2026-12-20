// Service Worker - מאפשר התקנת אפליקציה (PWA) + מטמון תמונות לטעינה מהירה.
// שים לב: HTML ו-JS לא נשמרים במטמון, כדי שגרסאות חדשות של האתר יגיעו מיד לכולם.

const IMG_CACHE = 'skirent-img-jacket-20261123';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // מנקה מטמונים ישנים מגרסאות קודמות
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== IMG_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const isLocalImage = url.origin === self.location.origin && /\.(png|jpe?g|webp|svg|gif)$/i.test(url.pathname);

  if (isLocalImage) {
    // תמונות: מציגים מהמטמון מיד ומעדכנים ברקע (stale-while-revalidate)
    event.respondWith(
      caches.open(IMG_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const fetched = fetch(req).then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        }).catch(() => cached);
        return cached || fetched;
      })
    );
    return;
  }

  // כל השאר עובר לרשת כרגיל, בלי caching
  event.respondWith(fetch(req));
});

// Only the owner has an enrolled endpoint. The locked-screen alert contains no customer details.
self.addEventListener('push', (event) => {
  let payload;
  try { payload = event.data?.json(); } catch { return; }
  if (!payload || payload.topic !== 'order-registered') return;
  event.waitUntil(self.registration.showNotification('סקירנט', {
    body: payload.test === true ? 'התראת ניסיון מסקירנט' : 'נרשמה הזמנה חדשה באתר.',
    icon: '/logo-jacket-icon-192.png',
    tag: typeof payload.tag === 'string' && /^skirent-(test|SK-[A-Z0-9]{5,16})$/.test(payload.tag) ? payload.tag : undefined,
    data: { fromSkirentOrders: true },
  }));
});

self.addEventListener('notificationclick', (event) => {
  if (!event.notification.data?.fromSkirentOrders) return;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(w => new URL(w.url).origin === self.location.origin);
    if (existing) return existing.focus();
    return self.clients.openWindow('/');
  })());
});
