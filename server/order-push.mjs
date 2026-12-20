import { sendNotification } from 'web-push';
import { waitUntil } from '@vercel/functions';
import { timingSafeEqual } from 'node:crypto';

const ORIGIN = 'https://ski.surfrent-il.com';
const TOPIC = 'order-registered';
export const PRIVATE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function config(env) {
  if (env.VERCEL_ENV !== 'production' || env.SKIRENT_ORDER_PUSH !== '1') return null;
  const { SKIRENT_PUSH_BIN_ID: binId, SKIRENT_PUSH_BIN_KEY: binKey, SKIRENT_VAPID_PUBLIC: publicKey, SKIRENT_VAPID_PRIVATE: privateKey } = env;
  if (![binId, binKey, publicKey, privateKey].every(v => typeof v === 'string' && v.length > 0)) return null;
  if (!/^[a-f0-9]{24}$/i.test(binId) || binId === env.JSONBIN_ORDERS_ID || binId === env.JSONBIN_ID) return null;
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(privateKey)) return null;
  return { binId, binKey, publicKey, privateKey };
}

function sameValue(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !right) return false;
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validatedSubscription(value) {
  if (!value || typeof value !== 'object' || typeof value.endpoint !== 'string' || !value.keys || value.endpoint.length > 2048) return null;
  let u;
  try { u = new URL(value.endpoint); } catch { return null; }
  // This enrollment is for the owner's Apple device only.
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.push.apple.com') || u.port || u.username || u.password || u.hash || u.pathname === '/') return null;
  const { p256dh, auth } = value.keys;
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || typeof auth !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return null;
  return { endpoint: u.href, keys: { p256dh, auth } };
}

function storage({ binId, binKey }, fetcher) {
  const url = `https://api.jsonbin.io/v3/b/${binId}`;
  const headers = { 'Content-Type': 'application/json', 'X-Access-Key': binKey };
  return {
    async load() {
      const r = await fetcher(`${url}/latest`, { headers, redirect: 'error', signal: AbortSignal.timeout(2000) });
      if (!r.ok) throw new Error('notification_store_unavailable');
      const data = await r.json();
      return validatedSubscription(data?.record?.subscription);
    },
    async save(subscription) {
      const r = await fetcher(url, { method: 'PUT', headers, body: JSON.stringify({ subscription }), redirect: 'error', signal: AbortSignal.timeout(2000) });
      if (!r.ok) throw new Error('notification_store_unavailable');
    },
  };
}

async function deliver(conf, sender, subscriber, event) {
  // Deliberately do not send customer data, amount, dates, or the order ID in the body.
  return sender(subscriber, JSON.stringify(event), {
    TTL: event.test ? 120 : 12 * 60 * 60,
    urgency: 'normal',
    timeout: 2200,
    vapidDetails: { subject: ORIGIN, publicKey: conf.publicKey, privateKey: conf.privateKey },
  });
}

export function createOrderPush({ env = process.env, fetcher = globalThis.fetch, sender = sendNotification, defer = waitUntil, log = console } = {}) {
  return {
    afterSavedOrder(orderId) {
      const conf = config(env);
      if (!conf || typeof orderId !== 'string' || !/^SK-[A-Z0-9]{5,16}$/.test(orderId)) return;
      try {
        const delivery = (async () => {
          const subscriber = await storage(conf, fetcher).load();
          if (subscriber) await deliver(conf, sender, subscriber, { topic: TOPIC, tag: `skirent-${orderId}` });
        })().catch(() => log.warn('skirent_order_push_not_accepted'));
        defer(delivery);
      } catch {
        // Never turn a durable saved order into a customer's checkout error.
        log.warn('skirent_order_push_schedule_unavailable');
      }
    },
    async setup(req, res) {
      Object.entries(PRIVATE_HEADERS).forEach(([k,v]) => res.setHeader(k,v));
      const conf = config(env);
      if (!conf) return res.status(404).json({ error: 'not_enabled' });
      if (!sameValue(req.headers?.['x-admin-password'], env.ADMIN_PASSWORD)) return res.status(401).json({ error: 'not_authorized' });
      if (req.method === 'GET') return res.status(200).json({ publicKey: conf.publicKey });
      if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
      if (req.headers?.origin !== ORIGIN || !String(req.headers?.['content-type'] || '').toLowerCase().startsWith('application/json')) return res.status(403).json({ error: 'origin_required' });
      const body = req.body;
      try {
        const store = storage(conf, fetcher);
        if (body?.action === 'enroll') {
          const sub = validatedSubscription(body.subscription);
          if (!sub) return res.status(400).json({ error: 'apple_device_required' });
          await store.save(sub);
          return res.status(200).json({ ok: true });
        }
        if (body?.action === 'disable' || body?.action === 'test' || body?.action === 'status') {
          if (typeof body.endpoint !== 'string' || body.endpoint.length > 2048) return res.status(400).json({ error: 'endpoint_required' });
          const sub = await store.load();
          const matches = sub !== null && sub.endpoint === body.endpoint;
          if (body.action === 'status') return res.status(200).json({ enrolledHere: matches });
          if (!matches) return res.status(409).json({ error: 'not_registered_here' });
          if (body.action === 'disable') await store.save(null);
          else await deliver(conf, sender, sub, { topic: TOPIC, test: true, tag: 'skirent-test' });
          return res.status(200).json({ ok: true });
        }
        return res.status(400).json({ error: 'unknown_action' });
      } catch {
        return res.status(503).json({ error: 'notifications_unavailable' });
      }
    },
  };
}
