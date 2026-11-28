import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { agentLimiter } from '../../middleware/rateLimit.js';
import { agentCommands } from './commands.js';
import { agentQueries } from './queries.js';

const runSchema = z.object({
  goal: z.string().trim().min(8, 'Describe what you are building and who you need').max(500),
  projectId: z.string().uuid().optional(),
});

// Exactly one of: a written instruction, or a person pinned to a role.
const refineSchema = z.object({
  instruction: z.string().trim().min(3).max(300).optional(),
  pin: z.object({ role: z.string().min(1).max(50), userId: z.string().uuid() }).optional(),
}).refine((body) => Boolean(body.instruction) !== Boolean(body.pin), 'Send either an instruction or a pin');

const approveSchema = z.object({
  picks: z.array(z.object({
    role: z.string().min(1).max(50),
    userId: z.string().uuid(),
    message: z.string().trim().min(1).max(1000),
  })).min(1).max(5),
  // Used only when the proposal is not attached to an existing project.
  projectTitle: z.string().trim().min(3).max(100).optional(),
  includeKickoff: z.boolean().default(false),
});

const idParam = z.object({ id: z.string().uuid() });

export const agentRouter = Router();
agentRouter.use(requireAuth);

agentRouter.post('/run', agentLimiter, validate(runSchema), async (req, res) => {
  res.status(201).json(await agentCommands.run(req.userId, req.valid.body));
});

agentRouter.get('/proposals', async (req, res) => {
  res.json({ items: await agentQueries.list(req.userId) });
});

agentRouter.get('/proposals/:id', validate(idParam, 'params'), async (req, res) => {
  res.json(await agentQueries.proposal(req.userId, req.valid.params.id));
});

agentRouter.get('/proposals/:id/history', validate(idParam, 'params'), async (req, res) => {
  res.json({ items: await agentQueries.history(req.userId, req.valid.params.id) });
});

agentRouter.post('/proposals/:id/refine', agentLimiter, validate(idParam, 'params'), validate(refineSchema), async (req, res) => {
  res.status(201).json(await agentCommands.refine(req.userId, req.valid.params.id, req.valid.body));
});

agentRouter.post('/proposals/:id/approve', validate(idParam, 'params'), validate(approveSchema), async (req, res) => {
  res.json(await agentCommands.approve(req.userId, req.valid.params.id, req.valid.body));
});

agentRouter.post('/proposals/:id/reject', validate(idParam, 'params'), async (req, res) => {
  res.json(await agentCommands.reject(req.userId, req.valid.params.id));
});
