import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { createApp } from '../src/app.js';
import { validateEnv } from '../src/config/env.js';
import { errorHandler } from '../src/middleware/error-handler.js';

/**
 * Starts an Express app on an ephemeral localhost port and returns its base URL.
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

describe('Bingo Platform API foundation', () => {
  /** @type {http.Server} */
  let server;
  /** @type {string} */
  let baseUrl;

  before(async () => {
    const started = await startTestServer(createApp());
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    if (server) {
      await stopTestServer(server);
    }
  });

  it('GET /api/v1/health returns HTTP 200 with expected status and service name', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      status: 'ok',
      service: 'bingo-platform-api',
    });
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });

  it('unknown API route returns HTTP 404 without exposing internal details', async () => {
    const response = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    const rawText = await response.text();
    const body = JSON.parse(rawText);

    assert.equal(response.status, 404);
    assert.deepEqual(body, {
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
      },
    });
    assert.equal(rawText.includes('stack'), false);
    assert.equal(rawText.includes('does-not-exist'), false);
  });

  it('unsupported HTTP method on health route returns HTTP 404', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health`, {
      method: 'POST',
    });
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.error.code, 'NOT_FOUND');
  });

  it('malformed JSON returns HTTP 400 without exposing stack traces or file paths', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: '{"invalid":',
    });
    const rawText = await response.text();
    const body = JSON.parse(rawText);

    assert.equal(response.status, 400);
    assert.deepEqual(body, {
      error: {
        code: 'INVALID_JSON',
        message: 'Invalid JSON request body',
      },
    });
    assert.equal(rawText.includes('SyntaxError'), false);
    assert.equal(rawText.includes('stack'), false);
    assert.equal(rawText.includes('node_modules'), false);
  });

  it('internal 500 error responses do not expose stack traces, file paths, or secrets', async () => {
    const faultApp = express();
    faultApp.get('/boom', () => {
      throw new Error('SECRET_TOKEN=super-secret-value at C:\\internal\\path\\db.js');
    });
    faultApp.use(errorHandler);

    const faultServer = await startTestServer(faultApp);
    try {
      const response = await fetch(`${faultServer.baseUrl}/boom`);
      const rawText = await response.text();
      const body = JSON.parse(rawText);

      assert.equal(response.status, 500);
      assert.deepEqual(body, {
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Internal server error',
        },
      });
      assert.equal(rawText.includes('SECRET_TOKEN'), false);
      assert.equal(rawText.includes('super-secret-value'), false);
      assert.equal(rawText.includes('C:\\internal'), false);
      assert.equal(rawText.includes('stack'), false);
      assert.equal(rawText.includes('NODE_ENV'), false);
    } finally {
      await stopTestServer(faultServer.server);
    }
  });

  it('validateEnv applies defaults and rejects invalid NODE_ENV or PORT values', () => {
    const defaults = validateEnv({});
    assert.equal(defaults.nodeEnv, 'development');
    assert.equal(defaults.port, 3000);
    assert.equal(defaults.serviceName, 'bingo-platform-api');

    const valid = validateEnv({ NODE_ENV: 'production', PORT: '8080' });
    assert.equal(valid.nodeEnv, 'production');
    assert.equal(valid.port, 8080);

    assert.throws(() => validateEnv({ NODE_ENV: 'staging' }), /Invalid NODE_ENV/);
    assert.throws(() => validateEnv({ PORT: '0' }), /Invalid PORT/);
    assert.throws(() => validateEnv({ PORT: '70000' }), /Invalid PORT/);
    assert.throws(() => validateEnv({ PORT: '3000abc' }), /Invalid PORT/);
  });
});
