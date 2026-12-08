import { Router } from 'express';
import { env } from '../config/env.js';
import { checkDatabaseHealth as defaultCheckDatabaseHealth } from '../db/pool.js';

/**
 * Creates versioned health check routes.
 *
 * @param {{
 *   checkDatabaseHealth?: () => Promise<{ configured: boolean, reachable: boolean }>,
 * }} [options={}]
 * @returns {import('express').Router}
 */
export function createHealthRoutes(options = {}) {
  const checkDatabaseHealth = options.checkDatabaseHealth ?? defaultCheckDatabaseHealth;
  const router = Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: env.serviceName,
    });
  });

  router.get('/health/database', async (_req, res) => {
    const dbStatus = await checkDatabaseHealth();

    if (!dbStatus.configured) {
      res.status(503).json({
        status: 'error',
        service: env.serviceName,
        database: {
          configured: false,
          reachable: false,
        },
        error: {
          code: 'DATABASE_NOT_CONFIGURED',
          message: 'Database is not configured',
        },
      });
      return;
    }

    if (!dbStatus.reachable) {
      res.status(503).json({
        status: 'error',
        service: env.serviceName,
        database: {
          configured: true,
          reachable: false,
        },
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'Database is unavailable',
        },
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      service: env.serviceName,
      database: {
        configured: true,
        reachable: true,
      },
    });
  });

  return router;
}

export default createHealthRoutes();
