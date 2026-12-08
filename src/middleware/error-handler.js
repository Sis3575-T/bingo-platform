import { env } from '../config/env.js';

const SAFE_CLIENT_ERROR_MAP = {
  'entity.parse.failed': {
    statusCode: 400,
    code: 'INVALID_JSON',
    message: 'Invalid JSON request body',
  },
  'entity.too.large': {
    statusCode: 413,
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Request body exceeds the allowed size limit',
  },
};

/**
 * Resolves a safe HTTP status code, machine code, and client-facing message
 * without exposing stack traces, internal file paths, or environment data.
 *
 * @param {unknown} err
 * @returns {{ statusCode: number, code: string, message: string }}
 */
function resolveSafeError(err) {
  if (err && typeof err === 'object' && 'type' in err && typeof err.type === 'string') {
    const mapped = SAFE_CLIENT_ERROR_MAP[err.type];
    if (mapped) {
      return mapped;
    }
  }

  const rawStatus =
    err && typeof err === 'object'
      ? Number(err.statusCode ?? err.status)
      : Number.NaN;

  if (Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 500) {
    return {
      statusCode: rawStatus,
      code: 'BAD_REQUEST',
      message: 'Request could not be processed',
    };
  }

  return {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Internal server error',
  };
}

/**
 * Centralized Express error-handling middleware.
 *
 * @param {unknown} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    next(err);
    return;
  }

  const safeError = resolveSafeError(err);

  if (env.nodeEnv !== 'test' && safeError.statusCode >= 500) {
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    console.error(`[error] ${req.method} ${req.path} -> ${safeError.statusCode} (${errorName})`);
  }

  res.status(safeError.statusCode).json({
    error: {
      code: safeError.code,
      message: safeError.message,
    },
  });
}
