// Remote push through Expo's push service. Best effort: a failed push never fails the request,
// because the notification row is already stored and the app also polls for it.
import { config } from '../../config.js';
import { logger } from '../../lib/logger.js';
import { usersStore } from '../users/store.js';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/** Test seam: tests replace the sender to assert what would have been pushed. */
let sender = async (messages) => {
  const res = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`push service responded ${res.status}`);
};

export function setPushSender(fn) {
  sender = fn;
}

/** Deliver stored notifications to the recipients' devices. Call only after the transaction commits. */
export async function deliverPush(notifications) {
  if (!config.pushEnabled || !notifications.length) return;
  try {
    const messages = [];
    for (const n of notifications) {
      const tokens = await usersStore.deviceTokensFor([n.userId]);
      for (const to of tokens) messages.push({ to, title: n.title, body: n.body, data: { type: n.type, ...n.data }, sound: 'default' });
    }
    if (messages.length) await sender(messages);
  } catch (err) {
    logger.warn('push_failed', { error: err.message });
  }
}
