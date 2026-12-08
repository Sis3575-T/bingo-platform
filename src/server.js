import http from 'node:http';
import { env } from './config/env.js';
import { createApp } from './app.js';
import { closePool } from './db/pool.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const app = createApp();
const server = http.createServer(app);

let isShuttingDown = false;

/**
 * Gracefully stops the HTTP server and closes the PostgreSQL pool on termination signals.
 *
 * @param {string} signal
 */
function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.info(`[server] Received ${signal}. Closing HTTP server...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[server] Forced shutdown after timeout.');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  server.close(async (err) => {
    let exitCode = 0;

    if (err) {
      console.error('[server] Error while closing HTTP server.');
      exitCode = 1;
    } else {
      console.info('[server] HTTP server closed cleanly.');
    }

    try {
      await closePool();
      if (env.database.url) {
        console.info('[db] PostgreSQL pool closed cleanly.');
      }
    } catch {
      console.error('[db] Error while closing PostgreSQL pool.');
      exitCode = 1;
    } finally {
      clearTimeout(forceExitTimer);
      process.exit(exitCode);
    }
  });
}

server.on('error', (err) => {
  console.error(`[server] Startup error (${err.code ?? 'UNKNOWN'}).`);
  process.exit(1);
});

server.listen(env.port, () => {
  console.info(`[server] ${env.serviceName} listening on port ${env.port} (${env.nodeEnv})`);
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
