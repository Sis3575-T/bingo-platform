import express from 'express';
import helmet from 'helmet';
import { createHealthRoutes } from './routes/health.routes.js';
import { notFoundHandler } from './middleware/not-found.js';
import { errorHandler } from './middleware/error-handler.js';

const JSON_BODY_LIMIT = '16kb';

/**
 * Builds and configures the Express application instance.
 *
 * @param {{
 *   checkDatabaseHealth?: () => Promise<{ configured: boolean, reachable: boolean }>,
 * }} [options={}]
 * @returns {import('express').Express}
 */
export function createApp(options = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.use('/api/v1', createHealthRoutes({ checkDatabaseHealth: options.checkDatabaseHealth }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
