import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { teamsCommands } from './commands.js';
import { teamsQueries } from './queries.js';

const joinSchema = z.object({ code: z.string().trim().min(6).max(12).regex(/^[A-Za-z0-9]+$/) });
const teamParam = z.object({ teamId: z.string().uuid() });
const memberParam = z.object({ teamId: z.string().uuid(), userId: z.string().uuid() });
const decisionSchema = z.object({ approve: z.boolean() });
const responseSchema = z.object({ accept: z.boolean() });

export const teamsRouter = Router();
teamsRouter.use(requireAuth);

teamsRouter.get('/mine', async (req, res) => {
  res.json({ items: await teamsQueries.mine(req.userId) });
});

teamsRouter.post('/join', validate(joinSchema), async (req, res) => {
  res.json(await teamsCommands.joinByCode(req.userId, req.valid.body.code));
});

teamsRouter.post('/:teamId/members/:userId/decision', validate(memberParam, 'params'), validate(decisionSchema), async (req, res) => {
  const { teamId, userId } = req.valid.params;
  await teamsCommands.decideRequest(req.userId, teamId, userId, req.valid.body.approve);
  res.status(204).end();
});

teamsRouter.post('/:teamId/invite/respond', validate(teamParam, 'params'), validate(responseSchema), async (req, res) => {
  await teamsCommands.respondToInvite(req.userId, req.valid.params.teamId, req.valid.body.accept);
  res.status(204).end();
});

teamsRouter.get('/:teamId/kickoff.ics', validate(teamParam, 'params'), async (req, res) => {
  const calendar = await teamsQueries.kickoffCalendar(req.userId, req.valid.params.teamId);
  res.set({ 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="kickoff.ics"' }).send(calendar);
});
