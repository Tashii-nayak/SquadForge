// The one way to tell other people that something happened.
//
//   await emit(tx, { type: 'team.invite_sent', actorId, notify: [inviteeId], payload: {...}, title, body })
//
// Inside the caller's transaction it appends the event to the log and writes an inbox notification
// for everyone in `notify`. Only after that transaction commits does it reach the outside world:
// the live stream and push. If the transaction rolls back, nobody hears about it.
import { eventsStore } from './store.js';
import { hub } from './hub.js';
import { notificationsStore } from '../notifications/store.js';
import { deliverPush } from '../notifications/push.js';

/**
 * @param tx       the transaction (must provide `afterCommit`)
 * @param notify   user ids who get an inbox notification, a toast and a push
 * @param watchers user ids whose open screens should refresh, without being alerted
 * @param title, body   the notification text (required when `notify` is not empty)
 */
export async function emit(tx, { type, actorId = null, notify = [], watchers = [], payload = {}, title, body }) {
  const notified = [...new Set(notify)];
  const recipients = [...new Set([...notified, ...watchers])];
  if (!recipients.length) return null;

  const stored = await eventsStore.append(
    { type, actorId, recipients, payload: { ...payload, ...(notified.length ? { title, body, notified } : {}) } },
    tx,
  );
  const notifications = [];
  for (const userId of notified) {
    notifications.push(await notificationsStore.create({ userId, type, title, body, data: { ...payload, eventId: stored.id } }, tx));
  }

  tx.afterCommit(() => {
    hub.publish({ ...stored, recipients });
    // Push goes to an external service that can be slow. It runs in the background so it never
    // holds up the response; deliverPush logs its own failures and does not throw.
    void deliverPush(notifications);
  });
  return stored;
}
