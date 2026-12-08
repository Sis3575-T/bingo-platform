import { Pool } from 'pg';
import { env } from '../config/env.js';

const SSL_REQUIRED_MODES = new Set(['require', 'verify-ca', 'verify-full']);

let sharedPool = null;
let closingPromise = null;

/**
 * Resolves safe SSL settings for a PostgreSQL connection URL.
 * Certificate verification is never disabled.
 *
 * @param {string} databaseUrl
 * @returns {{ rejectUnauthorized: true } | false | undefined}
 */
export function resolveSslConfig(databaseUrl) {
  const parsed = new URL(databaseUrl);
  const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
  const isNeonHost = parsed.hostname === 'neon.tech' || parsed.hostname.endsWith('.neon.tech');

  if (sslMode === 'disable') {
    return false;
  }

  if ((sslMode && SSL_REQUIRED_MODES.has(sslMode)) || isNeonHost) {
    return { rejectUnauthorized: true };
  }

  return undefined;
}

/**
 * Creates a configured PostgreSQL pool without opening connections immediately.
 *
 * @param {{ url: string | null, poolMax: number, connectionTimeoutMs: number }} dbConfig
 * @param {typeof Pool} [PoolCtor=Pool]
 * @returns {Pool | null}
 */
export function createDatabasePool(dbConfig = env.database, PoolCtor = Pool) {
  if (!dbConfig?.url) {
    return null;
  }

  const ssl = resolveSslConfig(dbConfig.url);
  const poolConfig = {
    connectionString: dbConfig.url,
    max: dbConfig.poolMax,
    connectionTimeoutMillis: dbConfig.connectionTimeoutMs,
  };

  if (ssl !== undefined) {
    poolConfig.ssl = ssl;
  }

  const instance = new PoolCtor(poolConfig);

  instance.on('error', (err) => {
    if (env.nodeEnv !== 'test') {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : 'UNKNOWN';
      console.error(`[db] Idle pool client error (${code}).`);
    }
  });

  return instance;
}

/**
 * Returns the singleton PostgreSQL connection pool, or null if DATABASE_URL is not configured.
 *
 * @returns {Pool | null}
 */
export function getPool() {
  if (!env.database.url) {
    return null;
  }

  if (!sharedPool) {
    sharedPool = createDatabasePool(env.database);
  }

  return sharedPool;
}

/**
 * Shared singleton pool instance (null when DATABASE_URL is not configured).
 * Creating a pg.Pool does not connect to the database during module import.
 */
export const pool = getPool();

/**
 * Safely checks whether the database is configured and reachable.
 *
 * @param {Pool | null} [targetPool=getPool()]
 * @returns {Promise<{ configured: boolean, reachable: boolean }>}
 */
export async function checkDatabaseHealth(targetPool = getPool()) {
  if (!targetPool) {
    return {
      configured: false,
      reachable: false,
    };
  }

  try {
    await targetPool.query('SELECT 1');
    return {
      configured: true,
      reachable: true,
    };
  } catch (err) {
    if (env.nodeEnv !== 'test') {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : 'UNKNOWN';
      console.error(`[db] Health check failed (${code}).`);
    }
    return {
      configured: true,
      reachable: false,
    };
  }
}

/**
 * Gracefully closes the shared PostgreSQL pool if initialized.
 * Safe to call multiple times or when no database is configured.
 *
 * @returns {Promise<void>}
 */
export async function closePool() {
  if (!sharedPool) {
    return;
  }

  if (!closingPromise) {
    const activePool = sharedPool;
    closingPromise = activePool.end().finally(() => {
      sharedPool = null;
      closingPromise = null;
    });
  }

  await closingPromise;
}
