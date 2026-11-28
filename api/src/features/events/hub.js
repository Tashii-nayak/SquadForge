// In-memory fan-out of committed events to connected clients (Server-Sent Events).
//
// The hub holds no state worth keeping: the event log in the database is the source of truth, and
// a client that reconnects asks for everything after the last id it saw. That is also what makes
// this replaceable: with several API instances, swap `publish` for Postgres LISTEN/NOTIFY or Redis
// pub/sub and nothing else changes.

// Browsers allow about six HTTP/1.1 connections per site, shared by every tab, and a stream holds
// one for as long as it is open. Capping streams per user well below that keeps the rest of the
// app working however many tabs are open; a retired tab falls back to polling.
const MAX_STREAMS_PER_USER = 3;

/** userId -> Set of subscriptions ({ res, buffer }) */
const streams = new Map();

export function frame(event) {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify({ id: event.id, type: event.type, payload: event.payload, createdAt: event.createdAt })}\n\n`;
}

const writable = (res) => !res.writableEnded && !res.destroyed;

/** Write to a stream that may already be gone. Never throws. */
export function safeWrite(res, data) {
  if (writable(res)) res.write(data);
}

export const hub = {
  /**
   * Register a stream. Live events are held in `buffer` until the caller has finished writing the
   * backlog and calls `start()`, so a client never sees a newer event before an older one.
   * @returns { start(sinceId) } - flush buffered events newer than `sinceId`, then go live
   */
  subscribe(userId, res) {
    const open = streams.get(userId) ?? new Set();
    streams.set(userId, open);
    // A user with many tabs: retire the oldest stream rather than hold connections without limit.
    // It is told why, so it does not reconnect in a loop, and is removed before it is ended so
    // nothing is written to it afterwards.
    if (open.size >= MAX_STREAMS_PER_USER) {
      const oldest = open.values().next().value;
      open.delete(oldest);
      safeWrite(oldest.res, 'event: evicted\ndata: {}\n\n');
      oldest.res.end();
    }
    const subscription = { res, buffer: [] };
    open.add(subscription);
    const remove = () => {
      open.delete(subscription);
      if (!open.size && streams.get(userId) === open) streams.delete(userId);
    };
    res.on('close', remove);
    // A socket error on a stream must never take the process down.
    res.on('error', remove);
    return {
      start(sinceId = 0) {
        const held = subscription.buffer;
        subscription.buffer = null;
        for (const event of held) if (event.id > sinceId) safeWrite(res, frame(event));
      },
    };
  },

  /** Deliver one committed event to every connected recipient. */
  publish(event) {
    for (const userId of event.recipients) {
      for (const subscription of streams.get(userId) ?? []) {
        if (subscription.buffer) subscription.buffer.push(event);
        else safeWrite(subscription.res, frame(event));
      }
    }
  },

  /** End every stream, so a shutting-down server is not kept alive by open connections. */
  closeAll() {
    for (const open of streams.values()) for (const { res } of open) res.end();
    streams.clear();
  },

  connectionCount() {
    let n = 0;
    for (const open of streams.values()) n += open.size;
    return n;
  },
};
