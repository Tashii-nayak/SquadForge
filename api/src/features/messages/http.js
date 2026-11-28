import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { outreachLimiter } from '../../middleware/rateLimit.js';
import { messagesStore } from './store.js';
import { messagesCommands } from './commands.js';

const listSchema = z.object({ box: z.enum(['inbox', 'sent']).default('inbox') });
const sendSchema = z.object({ toId: z.string().uuid(), body: z.string().trim().min(1).max(1000) });

export const messagesRouter = Router();
messagesRouter.use(requireAuth);

messagesRouter.get('/', validate(listSchema, 'query'), async (req, res) => {
  res.json({ items: await messagesStore.list(req.userId, req.valid.query.box) });
});

messagesRouter.post('/', outreachLimiter, validate(sendSchema), async (req, res) => {
  res.status(201).json(await messagesCommands.send(req.userId, req.valid.body));
});
