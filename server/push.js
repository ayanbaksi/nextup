import webpush from 'web-push';
import { t } from './i18n.js';

/**
 * Web Push: alerts that reach a phone even when the browser tab is closed.
 * VAPID keys come from the environment, or are created once and kept in the database.
 */
export function createPush({ db, subject = 'mailto:nextup@example.com', send } = {}) {
  let keys;
  const loadKeys = async () => {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    }
    const saved = await db.getSetting('vapid');
    if (saved) return JSON.parse(saved);
    const fresh = webpush.generateVAPIDKeys();
    await db.setSetting('vapid', JSON.stringify(fresh));
    return fresh;
  };
  const ready = () => (keys ??= loadKeys());

  const deliver =
    send ??
    (async (sub, payload) => {
      const { publicKey, privateKey } = await ready();
      return webpush.sendNotification(sub, payload, { vapidDetails: { subject, publicKey, privateKey }, TTL: 600, urgency: 'high' });
    });

  async function notify(ticket, kind, extra = {}) {
    const subs = await db.subscriptions(ticket.id);
    if (!subs.length) return 0;
    const words = t(ticket.lang);
    const token = extra.token ?? `${ticket.prefix}${String(ticket.number).padStart(3, '0')}`;
    const message = {
      called: { title: words.pushCalledTitle(token), body: words.pushCalledBody(extra.counter) },
      recalled: { title: words.pushCalledTitle(token), body: words.pushRecallBody(extra.counter) },
      soon: { title: words.pushSoonTitle, body: words.pushSoonBody },
      moved: { title: words.pushMovedTitle(token), body: words.pushMovedBody(extra.line) },
    }[kind];
    const payload = JSON.stringify({ ...message, url: `/t/${extra.ticketId ?? ticket.id}`, tag: `nextup-${ticket.id}`, kind });
    let sent = 0;
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await deliver(sub, payload);
          sent += 1;
        } catch (err) {
          // 404/410: the browser dropped this subscription, so forget it.
          if (err?.statusCode === 404 || err?.statusCode === 410) await db.removeSubscription(sub.endpoint);
        }
      }),
    );
    return sent;
  }

  return { publicKey: async () => (await ready()).publicKey, notify };
}
