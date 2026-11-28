import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { notificationsStore } from './store.js';

const listSchema = z.object({ since: z.string().datetime({ offset: true }).optional() });

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

// `since` lets the mobile app poll cheaply for anything new while it was in the background.
notificationsRouter.get('/', validate(listSchema, 'query'), async (req, res) => {
  const [items, unread] = await Promise.all([
    notificationsStore.listForUser(req.userId, { since: req.valid.query.since }),
    notificationsStore.unreadCount(req.userId),
  ]);
  res.json({ items, unread });
});

notificationsRouter.post('/read', async (req, res) => {
  await notificationsStore.markAllRead(req.userId);
  res.status(204).end();
});
