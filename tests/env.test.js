import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  APP_ENV_FILES,
  assertSafeForDestructiveTests,
  getSafeEnvSummary,
  loadAndValidateEnv,
  loadEnvFile,
  resolveAppEnv,
  validateEnv,
} from '../src/config/env.js';

describe('Explicit APP_ENV configuration and validation', () => {
  it('maps exactly the four supported APP_ENV environments to their private env files', async () => {
    assert.deepEqual(APP_ENV_FILES, {
      local: '.env.local',
      'test.local': '.env.test.local',
      neon: '.env.neon',
      'test.neon': '.env.test.neon',
    });

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingo-env-map-'));
    try {
      const cases = [
        {
          appEnv: 'local',
          file: '.env.local',
          url: 'postgresql://bingo_app:pw_local@localhost:5432/bingo_platform_dev',
          expectedNodeEnv: 'development',
          expectedCategory: 'local-development',
          expectedTarget: 'local',
          expectedCloud: false,
          expectedTest: false,
          expectedDestructive: false,
        },
        {
          appEnv: 'test.local',
          file: '.env.test.local',
          url: 'postgresql://bingo_app:pw_test_local@localhost:5432/bingo_platform_test',
          expectedNodeEnv: 'test',
          expectedCategory: 'local-testing',
          expectedTarget: 'local',
          expectedCloud: false,
          expectedTest: true,
          expectedDestructive: true,
        },
        {
          appEnv: 'neon',
          file: '.env.neon',
          url: 'postgresql://user:pw_neon@ep-dev-pooler.us-east-2.aws.neon.tech/bingo_platform?sslmode=require&channel_binding=require',
          expectedNodeEnv: 'development',
          expectedCategory: 'cloud-development',
          expectedTarget: 'neon',
          expectedCloud: true,
          expectedTest: false,
          expectedDestructive: false,
        },
        {
          appEnv: 'test.neon',
          file: '.env.test.neon',
          url: 'postgresql://user:pw_test_neon@ep-test-pooler.us-east-2.aws.neon.tech/bingo_platform?sslmode=require&channel_binding=require',
          expectedNodeEnv: 'test',
          expectedCategory: 'cloud-testing',
          expectedTarget: 'neon',
          expectedCloud: true,
          expectedTest: true,
          expectedDestructive: true,
        },
      ];

      for (const entry of cases) {
        await fs.writeFile(
          path.join(tempDir, entry.file),
          `PORT=4100\nDATABASE_URL=${entry.url}\n`,
          'utf8',
        );

        const rawEnv = { APP_ENV: entry.appEnv };
        const loaded = loadAndValidateEnv({ rawEnv, baseDir: tempDir });

        assert.equal(loaded.appEnv, entry.appEnv);
        assert.equal(loaded.nodeEnv, entry.expectedNodeEnv);
        assert.equal(loaded.port, 4100);
        assert.equal(loaded.database.url, entry.url);
        assert.deepEqual(loaded.environment, {
          appEnv: entry.appEnv,
          envFile: entry.file,
          category: entry.expectedCategory,
          target: entry.expectedTarget,
          isCloud: entry.expectedCloud,
          isTest: entry.expectedTest,
          allowDestructiveTests: entry.expectedDestructive,
        });
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects unknown APP_ENV values and never silently falls back to another env file', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingo-env-invalid-'));
    try {
      await fs.writeFile(
        path.join(tempDir, '.env'),
        'DATABASE_URL=postgresql://bingo_app:secret@localhost:5432/wrong_db\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(tempDir, '.env.local'),
        'DATABASE_URL=postgresql://bingo_app:secret@localhost:5432/bingo_platform_dev\n',
        'utf8',
      );

      assert.throws(
        () => resolveAppEnv('staging'),
        /Invalid APP_ENV "staging"\. Expected one of: local, test\.local, neon, test\.neon\./,
      );
      assert.throws(
        () => resolveAppEnv('production'),
        /Invalid APP_ENV "production"/,
      );
      assert.throws(
        () => resolveAppEnv('', { required: true }),
        /APP_ENV is required/,
      );

      assert.throws(
        () => loadEnvFile({ rawEnv: { APP_ENV: 'prod' }, baseDir: tempDir }),
        /Invalid APP_ENV "prod"/,
      );

      // When APP_ENV is omitted, `.env` must never be silently loaded.
      const unselectedEnv = {};
      const loadResult = loadEnvFile({ rawEnv: unselectedEnv, baseDir: tempDir });
      assert.deepEqual(loadResult, {
        appEnv: null,
        envFile: null,
        filePath: null,
        loaded: false,
      });
      assert.equal(unselectedEnv.DATABASE_URL, undefined);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('throws a clear error when the selected environment file is missing', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingo-env-missing-'));
    try {
      await fs.writeFile(
        path.join(tempDir, '.env.local'),
        'DATABASE_URL=postgresql://bingo_app:secret@localhost:5432/bingo_platform_dev\n',
        'utf8',
      );

      const rawEnv = { APP_ENV: 'neon' };
      assert.throws(
        () => loadAndValidateEnv({ rawEnv, baseDir: tempDir }),
        /Missing environment file "\.env\.neon" for APP_ENV="neon"\./,
      );
      assert.equal(rawEnv.DATABASE_URL, undefined);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('never overwrites already-defined process environment variables', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingo-env-precedence-'));
    try {
      await fs.writeFile(
        path.join(tempDir, '.env.local'),
        [
          'NODE_ENV=development',
          'PORT=3000',
          'DATABASE_URL=postgresql://file_user:file_secret@localhost:5432/file_db',
          'DB_POOL_MAX=10',
        ].join('\n'),
        'utf8',
      );

      const existingUrl = 'postgresql://override_user:override_secret@localhost:5432/override_db';
      const rawEnv = {
        APP_ENV: 'local',
        PORT: '4555',
        DATABASE_URL: existingUrl,
      };

      const config = loadAndValidateEnv({ rawEnv, baseDir: tempDir });
      assert.equal(config.port, 4555);
      assert.equal(config.database.url, existingUrl);
      assert.equal(config.database.poolMax, 10);
      assert.equal(config.nodeEnv, 'development');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('never leaks secrets or connection strings in validation errors or safe summaries', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingo-env-secrets-'));
    try {
      const secretToken = 'super_secret_neon_password_987';
      await fs.writeFile(
        path.join(tempDir, '.env.neon'),
        `DATABASE_URL=mysql://admin:${secretToken}@ep-bad.neon.tech/bingo_platform\n`,
        'utf8',
      );

      assert.throws(
        () => loadAndValidateEnv({ rawEnv: { APP_ENV: 'neon' }, baseDir: tempDir }),
        (err) => {
          assert.match(err.message, /Invalid DATABASE_URL/);
          assert.equal(err.message.includes(secretToken), false);
          assert.equal(err.message.includes('ep-bad.neon.tech'), false);
          return true;
        },
      );

      // Missing DATABASE_URL when APP_ENV is explicitly selected must also fail safely.
      await fs.writeFile(path.join(tempDir, '.env.test.local'), 'NODE_ENV=test\nDATABASE_URL=\n', 'utf8');
      assert.throws(
        () => loadAndValidateEnv({ rawEnv: { APP_ENV: 'test.local' }, baseDir: tempDir }),
        /Missing required DATABASE_URL for APP_ENV="test\.local"\./,
      );

      // Safe summary must never include DATABASE_URL or password.
      const validUrl = `postgresql://user:${secretToken}@ep-demo.aws.neon.tech/bingo_platform?sslmode=require`;
      const validConfig = validateEnv({
        APP_ENV: 'neon',
        DATABASE_URL: validUrl,
      });
      const summaryText = JSON.stringify(getSafeEnvSummary(validConfig));
      assert.equal(summaryText.includes(secretToken), false);
      assert.equal(summaryText.includes('ep-demo.aws.neon.tech'), false);
      assert.equal(JSON.parse(summaryText).database.configured, true);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('distinguishes development, testing, and cloud development and blocks destructive tests on APP_ENV=neon', () => {
    const localDev = validateEnv({
      APP_ENV: 'local',
      DATABASE_URL: 'postgresql://bingo_app:pw@localhost:5432/bingo_platform_dev',
    });
    const localTest = validateEnv({
      APP_ENV: 'test.local',
      DATABASE_URL: 'postgresql://bingo_app:pw@localhost:5432/bingo_platform_test',
    });
    const neonDev = validateEnv({
      APP_ENV: 'neon',
      DATABASE_URL: 'postgresql://user:pw@ep-dev.aws.neon.tech/bingo_platform?sslmode=require',
    });
    const neonTest = validateEnv({
      APP_ENV: 'test.neon',
      DATABASE_URL: 'postgresql://user:pw@ep-test.aws.neon.tech/bingo_platform?sslmode=require',
    });

    assert.throws(() => assertSafeForDestructiveTests(neonDev), /APP_ENV="neon"/);
    assert.throws(() => assertSafeForDestructiveTests(localDev), /APP_ENV="local"/);
    assert.throws(() => assertSafeForDestructiveTests(validateEnv({})), /APP_ENV="unset"/);

    assert.equal(assertSafeForDestructiveTests(localTest), true);
    assert.equal(assertSafeForDestructiveTests(neonTest), true);
    assert.equal(neonDev.environment.isCloud, true);
    assert.equal(neonDev.environment.isTest, false);
    assert.equal(neonTest.environment.isCloud, true);
    assert.equal(neonTest.environment.isTest, true);
  });
});
