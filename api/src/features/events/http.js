import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { eventsStore } from './store.js';
import { hub, frame, safeWrite } from './hub.js';

const HEARTBEAT_MS = 25_000;
const MAX_ID = 2_147_483_647; // events.id is a 32-bit integer
const PAGE = 100;
/**
 * Ids are assigned when a row is inserted, but rows become visible when their transaction commits,
 * so a lower id can appear after a higher one. A reconnecting client is therefore sent a little
 * more than it asked for; it ignores ids it has already handled.
 */
const REPLAY_OVERLAP = 50;

const afterSchema = z.object({ after: z.coerce.number().int().min(0).max(MAX_ID).optional() });

export const eventsRouter = Router();
eventsRouter.use(requireAuth);

/** Plain JSON version of the same log, for clients that cannot hold a stream open. */
eventsRouter.get('/', validate(afterSchema, 'query'), async (req, res) => {
  const after = req.valid.query.after ?? 0;
  res.json({ items: await eventsStore.forUserAfter(req.userId, after, PAGE), latestId: await eventsStore.latestIdFor(req.userId) });
});

/**
 * Live stream (Server-Sent Events).
 * A first connection gets a `ready` event carrying the user's current position. A reconnection
 * sends the last id it saw (`Last-Event-ID` header or `?after=`) and first receives what it missed.
 */
eventsRouter.get('/stream', validate(afterSchema, 'query'), async (req, res) => {
  const headerId = Number(req.headers['last-event-id']);
  const after = req.valid.query.after ?? (Number.isInteger(headerId) && headerId >= 0 && headerId <= MAX_ID ? headerId : null);

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no', // tell reverse proxies not to buffer the stream
  });
  res.write('retry: 3000\n\n');

  // Timer and clean-up are registered before any await, so a client that disconnects while the
  // backlog is being read cannot leave the timer running.
  const heartbeat = setInterval(() => safeWrite(res, ': keep-alive\n\n'), HEARTBEAT_MS);
  heartbeat.unref();
  res.on('close', () => clearInterval(heartbeat));

  // Subscribe before reading the backlog, so an event committed in between is not lost. Live
  // events are held back until the backlog has been written, which keeps delivery in order.
  const subscription = hub.subscribe(req.userId, res);
  try {
    if (after === null) {
      const latestId = await eventsStore.latestIdFor(req.userId);
      safeWrite(res, `event: ready\ndata: ${JSON.stringify({ latestId })}\n\n`);
      subscription.start(latestId);
    } else {
      let cursor = Math.max(0, after - REPLAY_OVERLAP);
      for (;;) {
        const page = await eventsStore.forUserAfter(req.userId, cursor, PAGE);
        for (const event of page) safeWrite(res, frame(event));
        if (page.length) cursor = page[page.length - 1].id;
        if (page.length < PAGE || res.destroyed) break;
      }
      safeWrite(res, `event: ready\ndata: ${JSON.stringify({ replayedFrom: after })}\n\n`);
      subscription.start(cursor);
    }
  } catch {
    res.end(); // the headers are already sent, so the only honest signal left is to close
  }
});
