import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { validateEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import {
  checkDatabaseHealth,
  createDatabasePool,
  getPool,
  pool as defaultPool,
  resolveSslConfig,
} from '../src/db/pool.js';

/**
 * Starts an Express app on an ephemeral localhost port.
 *
 * @param {import('express').Express} app
 * @returns {Promise<{ server: http.Server, baseUrl: string }>}
 */
function startTestServer(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Expected an object server address'));
        return;
      }
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

/**
 * Closes an HTTP test server.
 *
 * @param {http.Server} server
 * @returns {Promise<void>}
 */
function stopTestServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

/**
 * Creates a minimal in-memory fake pg.Pool for testing migration tracking and transactions.
 */
function createMockMigrationPool({ failOnSqlIncludes = null } = {}) {
  const executedQueries = [];
  const appliedRows = new Map();

  const handleQuery = async (sql, params = []) => {
    const trimmed = sql.trim();
    executedQueries.push({ sql: trimmed, params });

    if (trimmed.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
      return { rows: [] };
    }

    if (trimmed === 'SELECT id, checksum FROM schema_migrations') {
      return {
        rows: Array.from(appliedRows.entries()).map(([id, checksum]) => ({ id, checksum })),
      };
    }

    if (trimmed.startsWith('INSERT INTO schema_migrations')) {
      appliedRows.set(params[0], params[1]);
      return { rows: [] };
    }

    if (failOnSqlIncludes && trimmed.includes(failOnSqlIncludes)) {
      throw new Error('Simulated migration SQL failure');
    }

    return { rows: [] };
  };

  return {
    executedQueries,
    appliedRows,
    async query(sql, params) {
      return handleQuery(sql, params);
    },
    async connect() {
      let released = false;
      return {
        get released() {
          return released;
        },
        async query(sql, params) {
          return handleQuery(sql, params);
        },
        release() {
          released = true;
        },
      };
    },
  };
}

describe('PostgreSQL database foundation', () => {
  it('validateEnv provides safe database defaults when DATABASE_URL is omitted', () => {
    const config = validateEnv({});
    assert.deepEqual(config.database, {
      url: null,
      poolMax: 10,
      connectionTimeoutMs: 5000,
    });
  });

  it('validateEnv accepts valid local and Neon database configs and rejects invalid ones without leaking secrets', () => {
    const localConfig = validateEnv({
      DATABASE_URL: 'postgresql://postgres:localpass@localhost:5432/bingo_platform',
      DB_POOL_MAX: '20',
      DB_CONNECTION_TIMEOUT_MS: '8000',
    });

    assert.equal(
      localConfig.database.url,
      'postgresql://postgres:localpass@localhost:5432/bingo_platform',
    );
    assert.equal(localConfig.database.poolMax, 20);
    assert.equal(localConfig.database.connectionTimeoutMs, 8000);

    const neonConfig = validateEnv({
      DATABASE_URL: 'postgres://user:pass@ep-demo.us-east-2.aws.neon.tech/bingo?sslmode=require',
    });
    assert.ok(neonConfig.database.url?.includes('neon.tech'));

    const secretUrl = 'mysql://admin:super_secret_pw@db.example.com:3306/bingo';
    assert.throws(
      () => validateEnv({ DATABASE_URL: secretUrl }),
      (err) => {
        assert.match(err.message, /Invalid DATABASE_URL/);
        assert.equal(err.message.includes('super_secret_pw'), false);
        assert.equal(err.message.includes(secretUrl), false);
        return true;
      },
    );

    assert.throws(
      () => validateEnv({ DATABASE_URL: 'postgresql://postgres:secret@localhost:5432/' }),
      (err) => {
        assert.match(err.message, /Invalid DATABASE_URL/);
        assert.equal(err.message.includes('secret'), false);
        return true;
      },
    );

    assert.throws(() => validateEnv({ DB_POOL_MAX: '0' }), /Invalid DB_POOL_MAX/);
    assert.throws(() => validateEnv({ DB_POOL_MAX: '101' }), /Invalid DB_POOL_MAX/);
    assert.throws(() => validateEnv({ DB_POOL_MAX: 'abc' }), /Invalid DB_POOL_MAX/);
    assert.throws(
      () => validateEnv({ DB_CONNECTION_TIMEOUT_MS: '50' }),
      /Invalid DB_CONNECTION_TIMEOUT_MS/,
    );
    assert.throws(
      () => validateEnv({ DB_CONNECTION_TIMEOUT_MS: '60001' }),
      /Invalid DB_CONNECTION_TIMEOUT_MS/,
    );
  });

  it('resolveSslConfig enforces certificate verification for Neon and sslmode=require', () => {
    assert.deepEqual(
      resolveSslConfig('postgresql://user:pass@ep-demo.us-east-2.aws.neon.tech/bingo'),
      { rejectUnauthorized: true },
    );
    assert.deepEqual(
      resolveSslConfig('postgresql://user:pass@db.example.com:5432/bingo?sslmode=require'),
      { rejectUnauthorized: true },
    );
    assert.equal(
      resolveSslConfig('postgresql://postgres:pass@localhost:5432/bingo?sslmode=disable'),
      false,
    );
    assert.equal(
      resolveSslConfig('postgresql://postgres:pass@localhost:5432/bingo'),
      undefined,
    );
  });

  it('createDatabasePool builds pool with timeouts and handles idle errors safely without connecting on import', () => {
    assert.equal(defaultPool, null);
    assert.equal(getPool(), null);
    assert.equal(createDatabasePool({ url: null, poolMax: 10, connectionTimeoutMs: 5000 }), null);

    let capturedConfig = null;
    const listeners = new Map();

    class FakePool {
      constructor(config) {
        capturedConfig = config;
      }
      on(event, handler) {
        listeners.set(event, handler);
      }
    }

    const fake = createDatabasePool(
      {
        url: 'postgresql://user:pass@ep-demo.us-east-2.aws.neon.tech/bingo?sslmode=require',
        poolMax: 15,
        connectionTimeoutMs: 4000,
      },
      FakePool,
    );

    assert.ok(fake instanceof FakePool);
    assert.equal(capturedConfig.max, 15);
    assert.equal(capturedConfig.connectionTimeoutMillis, 4000);
    assert.deepEqual(capturedConfig.ssl, { rejectUnauthorized: true });
    assert.equal(typeof listeners.get('error'), 'function');

    // Idle error listener must not throw or crash the process.
    assert.doesNotThrow(() => listeners.get('error')(new Error('idle client reset')));
  });

  it('checkDatabaseHealth handles unconfigured, reachable, and unavailable pools safely', async () => {
    assert.deepEqual(await checkDatabaseHealth(null), {
      configured: false,
      reachable: false,
    });

    const okPool = {
      async query(sql) {
        assert.equal(sql, 'SELECT 1');
        return { rows: [{ '?column?': 1 }] };
      },
    };
    assert.deepEqual(await checkDatabaseHealth(okPool), {
      configured: true,
      reachable: true,
    });

    const failingPool = {
      async query() {
        throw new Error('connect ECONNREFUSED postgresql://user:secret_pw@127.0.0.1:5432/bingo');
      },
    };
    assert.deepEqual(await checkDatabaseHealth(failingPool), {
      configured: true,
      reachable: false,
    });
  });

  it('GET /api/v1/health/database returns 503 when database is not configured and keeps /api/v1/health at 200', async () => {
    const started = await startTestServer(createApp());
    try {
      const appHealthRes = await fetch(`${started.baseUrl}/api/v1/health`);
      assert.equal(appHealthRes.status, 200);
      assert.deepEqual(await appHealthRes.json(), {
        status: 'ok',
        service: 'bingo-platform-api',
      });

      const dbHealthRes = await fetch(`${started.baseUrl}/api/v1/health/database`);
      const rawBody = await dbHealthRes.text();
      const body = JSON.parse(rawBody);

      assert.equal(dbHealthRes.status, 503);
      assert.deepEqual(body, {
        status: 'error',
        service: 'bingo-platform-api',
        database: {
          configured: false,
          reachable: false,
        },
        error: {
          code: 'DATABASE_NOT_CONFIGURED',
          message: 'Database is not configured',
        },
      });
      assert.equal(rawBody.includes('postgres'), false);
      assert.equal(rawBody.includes('stack'), false);
    } finally {
      await stopTestServer(started.server);
    }
  });

  it('GET /api/v1/health/database returns 503 when database is unavailable and 200 when reachable', async () => {
    const unavailableApp = createApp({
      checkDatabaseHealth: async () => ({ configured: true, reachable: false }),
    });
    const unavailableServer = await startTestServer(unavailableApp);

    try {
      const res = await fetch(`${unavailableServer.baseUrl}/api/v1/health/database`);
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.deepEqual(body, {
        status: 'error',
        service: 'bingo-platform-api',
        database: {
          configured: true,
          reachable: false,
        },
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'Database is unavailable',
        },
      });
    } finally {
      await stopTestServer(unavailableServer.server);
    }

    const reachableApp = createApp({
      checkDatabaseHealth: async () => ({ configured: true, reachable: true }),
    });
    const reachableServer = await startTestServer(reachableApp);

    try {
      const res = await fetch(`${reachableServer.baseUrl}/api/v1/health/database`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.deepEqual(body, {
        status: 'ok',
        service: 'bingo-platform-api',
        database: {
          configured: true,
          reachable: true,
        },
      });
    } finally {
      await stopTestServer(reachableServer.server);
    }
  });

  it('runMigrations applies migrations in order, tracks them, prevents duplicates, and rolls back on failure', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingo-migrations-'));

    try {
      await fs.writeFile(
        path.join(tempDir, '002_second.js'),
        'export async function up(client) { await client.query("SELECT 2 AS second_step"); }\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(tempDir, '001_first.sql'),
        'SELECT 1 AS first_step;\n',
        'utf8',
      );

      const mockPool = createMockMigrationPool();

      const firstRun = await runMigrations({ pool: mockPool, migrationsDir: tempDir });
      assert.deepEqual(firstRun, {
        applied: ['001_first.sql', '002_second.js'],
        skipped: [],
      });

      const sqlSequence = mockPool.executedQueries.map((entry) => entry.sql);
      const firstIndex = sqlSequence.indexOf('SELECT 1 AS first_step;');
      const secondIndex = sqlSequence.indexOf('SELECT 2 AS second_step');
      assert.ok(firstIndex > -1);
      assert.ok(secondIndex > firstIndex);
      assert.equal(sqlSequence[firstIndex - 1], 'BEGIN');
      assert.equal(sqlSequence[firstIndex + 2], 'COMMIT');

      const secondRun = await runMigrations({ pool: mockPool, migrationsDir: tempDir });
      assert.deepEqual(secondRun, {
        applied: [],
        skipped: ['001_first.sql', '002_second.js'],
      });

      // Verify modified historical migration is rejected.
      await fs.writeFile(path.join(tempDir, '001_first.sql'), 'SELECT 999;\n', 'utf8');
      await assert.rejects(
        () => runMigrations({ pool: mockPool, migrationsDir: tempDir }),
        /Migration checksum mismatch/,
      );

      // Verify rollback when a new migration fails mid-transaction.
      const failingPool = createMockMigrationPool({ failOnSqlIncludes: 'BROKEN_SQL' });
      await fs.writeFile(path.join(tempDir, '001_first.sql'), 'BROKEN_SQL;\n', 'utf8');
      await assert.rejects(
        () => runMigrations({ pool: failingPool, migrationsDir: tempDir }),
        /Simulated migration SQL failure/,
      );
      assert.equal(failingPool.appliedRows.size, 0);
      assert.ok(failingPool.executedQueries.some((entry) => entry.sql === 'ROLLBACK'));
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
