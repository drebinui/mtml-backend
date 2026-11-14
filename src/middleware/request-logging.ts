import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Logger } from 'pino';
import pinoHttp from 'pino-http';
import { serializeError } from '../logging/logger';

export function requestLogging(logger: Logger) {
  const requestContext = (req: Request) => ({
    method: req.method,
    route: typeof req.route?.path === 'string' ? req.route.path : '[unmatched]',
  });

  return pinoHttp<Request, Response>({
    logger,
    genReqId: (_req, res) => {
      const id = randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    quietReqLogger: true,
    quietResLogger: true,
    customAttributeKeys: { reqId: 'requestId' },
    wrapSerializers: false,
    serializers: {
      req: () => undefined,
      res: (res: Response) => ({ statusCode: res.statusCode }),
      err: serializeError,
    },
    customLogLevel: (_req, res, error) => res.statusCode >= 500 || error || (res.err && res.statusCode < 400)
      ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    customSuccessMessage: () => 'HTTP request completed',
    customErrorMessage: () => 'HTTP request failed',
    customSuccessObject: (req, _res, value) => ({ ...value, ...requestContext(req) }),
    customErrorObject: (req, _res, _error, value) => ({ ...value, ...requestContext(req) }),
  });
}
