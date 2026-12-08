/**
 * Centralized 404 handler for unmatched routes and HTTP methods.
 *
 * @param {import('express').Request} _req
 * @param {import('express').Response} res
 */
export function notFoundHandler(_req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'Resource not found',
    },
  });
}
