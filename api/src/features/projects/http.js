import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { outreachLimiter } from '../../middleware/rateLimit.js';
import { pageQuery, paged } from '../../lib/pagination.js';
import { DOMAINS } from '../../lib/domains.js';
import { teamsCommands } from '../teams/commands.js';
import { projectsCommands } from './commands.js';
import { projectsQueries } from './queries.js';

const listSchema = z.object({
  q: z.string().trim().max(60).optional(),
  domain: z.enum(DOMAINS).optional(),
  skill: z.string().trim().max(40).optional(),
  status: z.enum(['open', 'full', 'closed']).optional(),
  ...pageQuery,
});

const createSchema = z.object({
  title: z.string().trim().min(3).max(100),
  domain: z.enum(DOMAINS),
  description: z.string().trim().max(1000).default(''),
  teamSize: z.number().int().min(2).max(10).default(4),
  roles: z.array(z.object({
    role: z.string().trim().min(2).max(50),
    skills: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
  })).max(8).default([])
    .refine((roles) => new Set(roles.map((r) => r.role.toLowerCase())).size === roles.length, 'Each role needs a different name'),
});

const idParam = z.object({ id: z.string().uuid() });
const joinRequestSchema = z.object({ role: z.string().trim().max(50).optional() });

export const projectsRouter = Router();
projectsRouter.use(requireAuth);

projectsRouter.get('/', validate(listSchema, 'query'), async (req, res) => {
  const query = req.valid.query;
  res.json(paged(await projectsQueries.list(query), query));
});

projectsRouter.post('/', validate(createSchema), async (req, res) => {
  res.status(201).json(await projectsCommands.create(req.userId, req.valid.body));
});

projectsRouter.get('/:id', validate(idParam, 'params'), async (req, res) => {
  res.json(await projectsQueries.detail(req.valid.params.id, req.userId));
});

projectsRouter.post('/:id/join-requests', outreachLimiter, validate(idParam, 'params'), validate(joinRequestSchema), async (req, res) => {
  await teamsCommands.requestToJoin(req.userId, req.valid.params.id, req.valid.body.role);
  res.status(202).end();
});
