import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { config } from './config.js';
import { db } from './db/index.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { authRouter } from './features/auth/http.js';
import { usersRouter } from './features/users/http.js';
import { projectsRouter } from './features/projects/http.js';
import { teamsRouter } from './features/teams/http.js';
import { messagesRouter } from './features/messages/http.js';
import { notificationsRouter } from './features/notifications/http.js';
import { eventsRouter } from './features/events/http.js';
import { agentRouter } from './features/agent/http.js';
import { dashboardRouter } from './features/dashboard/http.js';

export function createApp({ devTools } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Behind a hosting proxy the client IP is in X-Forwarded-For; rate limiting needs the real one.
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins === '*' ? true : config.corsOrigins }));
  app.use(express.json({ limit: '100kb' }));

  app.use((req, res, next) => {
    const started = performance.now();
    res.on('finish', () => {
      if (req.originalUrl !== '/health') {
        logger.info('request', { method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Math.round(performance.now() - started) });
      }
    });
    next();
  });

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true });
  });

  if (devTools) app.use('/dev', devTools);
  app.use('/auth', authRouter);
  app.use('/projects', projectsRouter);
  app.use('/teams', teamsRouter);
  app.use('/messages', messagesRouter);
  app.use('/notifications', notificationsRouter);
  app.use('/events', eventsRouter);
  app.use('/agent', agentRouter);
  app.use('/dashboard', dashboardRouter);
  app.use('/', usersRouter); // /me, /skills, /meta, /users

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
