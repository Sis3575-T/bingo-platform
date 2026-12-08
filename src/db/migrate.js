import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { closePool, getPool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');

const CREATE_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

/**
 * Computes a SHA-256 hex digest for migration contents.
 *
 * @param {string} content
 * @returns {string}
 */
function computeChecksum(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Loads and sorts `.sql` and `.js` migration files from a directory.
 *
 * @param {string} migrationsDir
 * @returns {Promise<string[]>}
 */
async function loadMigrationFilenames(migrationsDir) {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && (entry.name.endsWith('.sql') || entry.name.endsWith('.js')))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));
}

/**
 * Executes pending migrations in predictable filename order inside transactions.
 * Never drops or resets existing tables automatically.
 *
 * @param {{
 *   pool?: import('pg').Pool | null,
 *   migrationsDir?: string,
 * }} [options={}]
 * @returns {Promise<{ applied: string[], skipped: string[] }>}
 */
export async function runMigrations(options = {}) {
  const targetPool = options.pool !== undefined ? options.pool : getPool();
  if (!targetPool) {
    throw new Error('Cannot run migrations because DATABASE_URL is not configured.');
  }

  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const filenames = await loadMigrationFilenames(migrationsDir);

  await targetPool.query(CREATE_MIGRATIONS_TABLE_SQL);

  const existingResult = await targetPool.query('SELECT id, checksum FROM schema_migrations');
  const appliedChecksums = new Map(
    existingResult.rows.map((row) => [row.id, row.checksum]),
  );

  const applied = [];
  const skipped = [];

  for (const filename of filenames) {
    const filePath = path.join(migrationsDir, filename);
    const content = await fs.readFile(filePath, 'utf8');
    const checksum = computeChecksum(content);

    if (appliedChecksums.has(filename)) {
      if (appliedChecksums.get(filename) !== checksum) {
        throw new Error(`Migration checksum mismatch for "${filename}".`);
      }
      skipped.push(filename);
      continue;
    }

    const client = await targetPool.connect();
    try {
      await client.query('BEGIN');

      if (filename.endsWith('.sql')) {
        await client.query(content);
      } else {
        const mod = await import(pathToFileURL(filePath).href);
        if (typeof mod.up !== 'function') {
          throw new Error(`JavaScript migration "${filename}" must export an "up(client)" function.`);
        }
        await mod.up(client);
      }

      await client.query(
        'INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)',
        [filename, checksum],
      );

      await client.query('COMMIT');
      applied.push(filename);
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so the original migration error is surfaced.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  return { applied, skipped };
}

const isCliExecution =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliExecution) {
  try {
    const result = await runMigrations();
    console.info(
      `[migrate] Applied: ${result.applied.length}, Skipped: ${result.skipped.length}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Migration failed.';
    console.error(`[migrate] ${message}`);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
