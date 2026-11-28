import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { pageQuery, paged } from '../../lib/pagination.js';
import { DOMAINS } from '../../lib/domains.js';
import { usersCommands } from './commands.js';
import { usersQueries } from './queries.js';


const profileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  headline: z.string().trim().max(120).optional(),
  bio: z.string().trim().max(600).optional(),
  interests: z.array(z.enum(DOMAINS)).max(9).optional(),
  experienceLevel: z.number().int().min(1).max(5).optional(),
  skills: z.array(z.object({ name: z.string().min(1).max(40), level: z.number().int().min(1).max(5).default(3) })).max(20).optional(),
  availability: z.array(z.object({ day: z.number().int().min(0).max(6), slot: z.number().int().min(0).max(2) })).max(21).optional(),
});

const searchSchema = z.object({
  q: z.string().trim().max(60).optional(),
  skill: z.string().trim().max(40).optional(),
  ...pageQuery,
});

const tokenSchema = z.object({ token: z.string().min(10).max(200) });
const idParam = z.object({ id: z.string().uuid() });

export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.get('/me', async (req, res) => {
  res.json(await usersQueries.self(req.userId));
});

usersRouter.put('/me', validate(profileSchema), async (req, res) => {
  res.json(await usersCommands.updateProfile(req.userId, req.valid.body));
});

usersRouter.post('/me/device-token', validate(tokenSchema), async (req, res) => {
  await usersCommands.saveDeviceToken(req.userId, req.valid.body.token);
  res.status(204).end();
});

usersRouter.delete('/me/device-token', validate(tokenSchema), async (req, res) => {
  await usersCommands.deleteDeviceToken(req.userId, req.valid.body.token);
  res.status(204).end();
});

usersRouter.get('/skills', async (_req, res) => {
  res.json({ items: await usersQueries.skills() });
});

usersRouter.get('/meta', (_req, res) => {
  res.json({ domains: DOMAINS });
});

usersRouter.get('/users', validate(searchSchema, 'query'), async (req, res) => {
  const query = req.valid.query;
  res.json(paged(await usersQueries.search(query), query));
});

usersRouter.get('/users/:id', validate(idParam, 'params'), async (req, res) => {
  res.json(await usersQueries.publicProfile(req.valid.params.id));
});

