// Standardized error class and centralized Express error handler.
// Response format: { "error": { "code": "ERROR_CODE", "message": "Safe message" } }

export class AppError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
  }
}

export function sendError(res, statusCode, code, message) {
  return res.status(statusCode).json({
    error: {
      code,
      message,
    },
  });
}

export function notFoundHandler(req, res) {
  return sendError(res, 404, 'ROUTE_NOT_FOUND', 'The requested API endpoint does not exist.');
}

export function createErrorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return function errorHandler(err, req, res, next) {
    if (res.headersSent) {
      return next(err);
    }

    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        logger.error('app.error', {
          code: err.code,
          statusCode: err.statusCode,
          method: req.method,
          path: req.path,
        });
      }
      return sendError(res, err.statusCode, err.code, err.message);
    }

    // Express body-parser payload limit exceeded (100 KB)
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request JSON payload exceeds the 100 KB limit.');
    }

    // Malformed JSON syntax
    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return sendError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
    }

    // PostgreSQL error codes mapped safely without leaking schema internals
    if (err?.code === '22P02') {
      return sendError(res, 400, 'INVALID_IDENTIFIER', 'One or more supplied identifiers or values are malformed.');
    }
    if (err?.code === '23505') {
      return sendError(res, 409, 'RESOURCE_CONFLICT', 'A record with the provided unique value already exists.');
    }
    if (err?.code === '23503') {
      return sendError(res, 404, 'RESOURCE_NOT_FOUND', 'The referenced record was not found.');
    }
    if (err?.code === '23514') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Input failed data integrity validation.');
    }

    logger.error('unhandled.error', {
      method: req.method,
      path: req.path,
      errorName: err?.name || 'Error',
      pgCode: err?.code || undefined,
    });

    return sendError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
  };
}
