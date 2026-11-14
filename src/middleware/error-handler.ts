import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler } from 'express';
import { createErrorResponse } from '../errors/error-response';

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  res.err = error instanceof Error ? error : new Error('Non-Error exception');

  if (res.headersSent) {
    res.destroy();
    return;
  }

  const requestId = typeof req.id === 'string' ? req.id : randomUUID();
  const { status, body } = createErrorResponse(error, requestId);
  res.setHeader('X-Request-Id', requestId);
  res.status(status).json(body);
};
