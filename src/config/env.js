import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

const ALLOWED_NODE_ENVS = new Set(['development', 'test', 'production']);
const ALLOWED_DB_PROTOCOLS = new Set(['postgres:', 'postgresql:']);
const DEFAULT_NODE_ENV = 'development';
const DEFAULT_PORT = 3000;
const DEFAULT_DB_POOL_MAX = 10;
const DEFAULT_DB_CONNECTION_TIMEOUT_MS = 5000;

export const APP_ENV_FILES = Object.freeze({
  local: '.env.local',
  'test.local': '.env.test.local',
  neon: '.env.neon',
  'test.neon': '.env.test.neon',
});

const APP_ENV_PROFILES = Object.freeze({
  local: Object.freeze({
    appEnv: 'local',
    envFile: '.env.local',
    category: 'local-development',
    target: 'local',
    isCloud: false,
    isTest: false,
    allowDestructiveTests: false,
    defaultNodeEnv: 'development',
  }),
  'test.local': Object.freeze({
    appEnv: 'test.local',
    envFile: '.env.test.local',
    category: 'local-testing',
    target: 'local',
    isCloud: false,
    isTest: true,
    allowDestructiveTests: true,
    defaultNodeEnv: 'test',
  }),
  neon: Object.freeze({
    appEnv: 'neon',
    envFile: '.env.neon',
    category: 'cloud-development',
    target: 'neon',
    isCloud: true,
    isTest: false,
    allowDestructiveTests: false,
    defaultNodeEnv: 'development',
  }),
  'test.neon': Object.freeze({
    appEnv: 'test.neon',
    envFile: '.env.test.neon',
    category: 'cloud-testing',
    target: 'neon',
    isCloud: true,
    isTest: true,
    allowDestructiveTests: true,
    defaultNodeEnv: 'test',
  }),
});

const ALLOWED_APP_ENVS = Object.keys(APP_ENV_FILES);

/**
 * Validates and normalizes the explicit APP_ENV selector.
 * Returns null when omitted unless `required` is true.
 *
 * @param {string | undefined} rawAppEnv
 * @param {{ required?: boolean }} [options={}]
 * @returns {keyof typeof APP_ENV_FILES | null}
 */
export function resolveAppEnv(rawAppEnv, { required = false } = {}) {
  const trimmed = rawAppEnv?.trim();
  if (!trimmed) {
    if (required) {
      throw new Error(`APP_ENV is required. Expected one of: ${ALLOWED_APP_ENVS.join(', ')}.`);
    }
    return null;
  }

  if (!Object.prototype.hasOwnProperty.call(APP_ENV_FILES, trimmed)) {
    throw new Error(
      `Invalid APP_ENV "${trimmed}". Expected one of: ${ALLOWED_APP_ENVS.join(', ')}.`,
    );
  }

  return /** @type {keyof typeof APP_ENV_FILES} */ (trimmed);
}

/**
 * Loads the environment file selected by APP_ENV without overwriting existing process env vars.
 * Never falls back to `.env` or another environment file silently.
 *
 * @param {{
 *   rawEnv?: Record<string, string | undefined>,
 *   baseDir?: string,
 *   requireAppEnv?: boolean,
 * }} [options={}]
 * @returns {{
 *   appEnv: keyof typeof APP_ENV_FILES | null,
 *   envFile: string | null,
 *   filePath: string | null,
 *   loaded: boolean,
 * }}
 */
export function loadEnvFile({
  rawEnv = process.env,
  baseDir = process.cwd(),
  requireAppEnv = false,
} = {}) {
  const appEnv = resolveAppEnv(rawEnv.APP_ENV, { required: requireAppEnv });
  if (!appEnv) {
    return {
      appEnv: null,
      envFile: null,
      filePath: null,
      loaded: false,
    };
  }

  const envFile = APP_ENV_FILES[appEnv];
  const filePath = path.resolve(baseDir, envFile);

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      throw new Error(`Missing environment file "${envFile}" for APP_ENV="${appEnv}".`);
    }
    throw new Error(`Unable to access environment file "${envFile}" for APP_ENV="${appEnv}".`);
  }

  if (!stat.isFile()) {
    throw new Error(`Environment path "${envFile}" for APP_ENV="${appEnv}" is not a regular file.`);
  }

  const result = dotenv.config({
    path: filePath,
    override: false,
    processEnv: rawEnv,
    quiet: true,
  });

  if (result.error) {
    throw new Error(`Failed to load environment file "${envFile}" for APP_ENV="${appEnv}".`);
  }

  return {
    appEnv,
    envFile,
    filePath,
    loaded: true,
  };
}

/**
 * Parses a positive integer string within inclusive bounds.
 *
 * @param {string | undefined} rawValue
 * @param {number} defaultValue
 * @param {{ name: string, min: number, max: number }} options
 * @returns {number}
 */
function parseBoundedInt(rawValue, defaultValue, { name, min, max }) {
  const trimmed = rawValue?.trim();
  if (!trimmed) {
    return defaultValue;
  }

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name} "${trimmed}". Expected an integer between ${min} and ${max}.`);
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < min || parsed > max) {
    throw new Error(`Invalid ${name} "${trimmed}". Expected an integer between ${min} and ${max}.`);
  }

  return parsed;
}

/**
 * Validates an optional PostgreSQL connection URL without leaking credentials.
 *
 * @param {string | undefined} rawDatabaseUrl
 * @returns {string | null}
 */
function parseDatabaseUrl(rawDatabaseUrl) {
  const trimmed = rawDatabaseUrl?.trim();
  if (!trimmed) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'Invalid DATABASE_URL. Expected a valid postgresql:// or postgres:// connection string.',
    );
  }

  if (!ALLOWED_DB_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('Invalid DATABASE_URL. Protocol must be postgresql:// or postgres://.');
  }

  if (!parsed.hostname) {
    throw new Error('Invalid DATABASE_URL. Connection string must include a hostname.');
  }

  if (parsed.port === '0') {
    throw new Error('Invalid DATABASE_URL. Port must be between 1 and 65535.');
  }

  const databaseName = parsed.pathname.replace(/^\/+/, '');
  if (!databaseName) {
    throw new Error('Invalid DATABASE_URL. Connection string must include a database name.');
  }

  return trimmed;
}

/**
 * Validates and normalizes required runtime environment variables.
 *
 * @param {Record<string, string | undefined>} [rawEnv=process.env]
 * @param {{ requireAppEnv?: boolean, requireDatabaseUrl?: boolean }} [options={}]
 * @returns {{
 *   appEnv: keyof typeof APP_ENV_FILES | null,
 *   nodeEnv: string,
 *   port: number,
 *   serviceName: string,
 *   environment: {
 *     appEnv: keyof typeof APP_ENV_FILES | null,
 *     envFile: string | null,
 *     category: string,
 *     target: 'local' | 'neon' | null,
 *     isCloud: boolean,
 *     isTest: boolean,
 *     allowDestructiveTests: boolean,
 *   },
 *   database: {
 *     url: string | null,
 *     poolMax: number,
 *     connectionTimeoutMs: number,
 *   },
 * }}
 */
export function validateEnv(rawEnv = process.env, options = {}) {
  const appEnv = resolveAppEnv(rawEnv.APP_ENV, {
    required: options.requireAppEnv ?? false,
  });
  const profile = appEnv ? APP_ENV_PROFILES[appEnv] : null;

  const rawNodeEnv = rawEnv.NODE_ENV?.trim();
  const nodeEnv = rawNodeEnv ? rawNodeEnv : (profile?.defaultNodeEnv ?? DEFAULT_NODE_ENV);

  if (!ALLOWED_NODE_ENVS.has(nodeEnv)) {
    throw new Error(
      `Invalid NODE_ENV "${nodeEnv}". Expected one of: ${Array.from(ALLOWED_NODE_ENVS).join(', ')}.`,
    );
  }

  const port = parseBoundedInt(rawEnv.PORT, DEFAULT_PORT, {
    name: 'PORT',
    min: 1,
    max: 65535,
  });

  const databaseUrl = parseDatabaseUrl(rawEnv.DATABASE_URL);
  const requireDatabaseUrl = options.requireDatabaseUrl ?? Boolean(appEnv);
  if (requireDatabaseUrl && !databaseUrl) {
    throw new Error(
      `Missing required DATABASE_URL${appEnv ? ` for APP_ENV="${appEnv}"` : ''}.`,
    );
  }

  const database = Object.freeze({
    url: databaseUrl,
    poolMax: parseBoundedInt(rawEnv.DB_POOL_MAX, DEFAULT_DB_POOL_MAX, {
      name: 'DB_POOL_MAX',
      min: 1,
      max: 100,
    }),
    connectionTimeoutMs: parseBoundedInt(
      rawEnv.DB_CONNECTION_TIMEOUT_MS,
      DEFAULT_DB_CONNECTION_TIMEOUT_MS,
      {
        name: 'DB_CONNECTION_TIMEOUT_MS',
        min: 100,
        max: 60000,
      },
    ),
  });

  const environment = profile
    ? Object.freeze({
        appEnv: profile.appEnv,
        envFile: profile.envFile,
        category: profile.category,
        target: profile.target,
        isCloud: profile.isCloud,
        isTest: profile.isTest,
        allowDestructiveTests: profile.allowDestructiveTests,
      })
    : Object.freeze({
        appEnv: null,
        envFile: null,
        category: 'unselected',
        target: null,
        isCloud: false,
        isTest: nodeEnv === 'test',
        allowDestructiveTests: false,
      });

  return Object.freeze({
    appEnv,
    nodeEnv,
    port,
    serviceName: 'bingo-platform-api',
    environment,
    database,
  });
}

/**
 * Loads the selected APP_ENV file (if configured) and validates the resulting environment.
 *
 * @param {{
 *   rawEnv?: Record<string, string | undefined>,
 *   baseDir?: string,
 *   requireAppEnv?: boolean,
 *   requireDatabaseUrl?: boolean,
 * }} [options={}]
 */
export function loadAndValidateEnv(options = {}) {
  const rawEnv = options.rawEnv ?? process.env;
  loadEnvFile({
    rawEnv,
    baseDir: options.baseDir,
    requireAppEnv: options.requireAppEnv,
  });
  return validateEnv(rawEnv, {
    requireAppEnv: options.requireAppEnv,
    requireDatabaseUrl: options.requireDatabaseUrl,
  });
}

/**
 * Guards destructive test operations so they can only run on dedicated test environments.
 * Explicitly rejects cloud development (`APP_ENV=neon`), local development (`APP_ENV=local`),
 * and unselected environments.
 *
 * @param {{ appEnv: string | null, environment?: { allowDestructiveTests?: boolean } }} [config=env]
 * @returns {true}
 */
export function assertSafeForDestructiveTests(config = env) {
  if (!config?.environment?.allowDestructiveTests) {
    throw new Error(
      `Destructive database tests are forbidden for APP_ENV="${config?.appEnv ?? 'unset'}". Only test.local and test.neon are permitted.`,
    );
  }
  return true;
}

/**
 * Returns a non-secret summary of the active runtime configuration for safe diagnostics.
 *
 * @param {ReturnType<typeof validateEnv>} [config=env]
 */
export function getSafeEnvSummary(config = env) {
  return Object.freeze({
    appEnv: config.appEnv,
    nodeEnv: config.nodeEnv,
    port: config.port,
    serviceName: config.serviceName,
    environment: config.environment,
    database: Object.freeze({
      configured: Boolean(config.database.url),
      poolMax: config.database.poolMax,
      connectionTimeoutMs: config.database.connectionTimeoutMs,
    }),
  });
}

loadEnvFile();
export const env = validateEnv();
