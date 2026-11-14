import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app';
import { AppError, type ErrorCode } from '../../src/errors/app-error';
import { errorHandler } from '../../src/middleware/error-handler';
import { notFound } from '../../src/middleware/not-found';
import { requestLogging } from '../../src/middleware/request-logging';
import { captureLogs } from '../helpers/log-capture';

function appWithRoute(handler: RequestHandler) {
  const logs = captureLogs();
  const app = express();
  app.use(requestLogging(logs.logger));
  app.use(express.json());
  app.all('/test/:id', handler);
  app.use(notFound);
  app.use(errorHandler);
  return { app, logs };
}

describe('centralized API errors', () => {
  it.each(['get', 'post', 'put', 'patch', 'delete'] as const)(
    'returns the same JSON 404 contract for an unknown %s route', async (method) => {
      const logs = captureLogs();
      const response = await request(createApp(logs.logger))[method]('/api/v1/unknown?token=private')
        .set('Accept', 'text/html').expect(404).expect('Content-Type', /json/);
      expect(response.body).toEqual({
        error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: response.headers['x-request-id'] },
      });
      expect(logs.entries()).toHaveLength(1);
      expect(logs.entries()[0]).toMatchObject({ level: 40, requestId: response.body.error.requestId });
      expect(logs.output()).not.toContain('private');
    },
  );

  it('returns JSON 404 for an unsupported method on an existing route', async () => {
    const response = await request(createApp(captureLogs().logger)).post('/health').expect(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('honors HEAD response semantics and keeps the request ID', async () => {
    const response = await request(createApp(captureLogs().logger)).head('/unknown')
      .expect(404).expect('Content-Type', /json/);
    expect(response.text).toBeUndefined();
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each<[ErrorCode, number]>([
    ['UNAUTHENTICATED', 401], ['FORBIDDEN', 403], ['NOT_FOUND', 404], ['CONFLICT', 409],
    ['BUSINESS_RULE_VIOLATION', 422], ['EXTERNAL_SERVICE_ERROR', 502],
  ])('maps %s to HTTP %s and records the failure once', async (code, status) => {
    const { app, logs } = appWithRoute(async () => {
      await Promise.resolve();
      throw new AppError(code, { cause: new Error('provider-secret') });
    });
    const response = await request(app).get('/test/1').expect(status).expect('Content-Type', /json/);
    expect(response.body.error).toMatchObject({ code, requestId: response.headers['x-request-id'] });
    expect(logs.entries()).toHaveLength(1);
    expect(logs.entries()[0]).toMatchObject({
      level: status >= 500 ? 50 : 40, requestId: response.headers['x-request-id'],
    });
    expect(JSON.stringify(response.body)).not.toContain('provider-secret');
    expect(logs.output()).not.toContain('provider-secret');
  });

  it('returns safe Zod issue paths and codes, excluding custom messages and values', async () => {
    const { app, logs } = appWithRoute((req, res) => {
      const schema = z.object({
        email: z.email(),
        password: z.string().refine(() => false, 'password is submitted-secret'),
      });
      schema.parse(req.body);
      res.sendStatus(204);
    });
    const response = await request(app).post('/test/1')
      .send({ email: 'submitted-secret', password: 'submitted-secret' }).expect(400);
    expect(response.body.error).toEqual({
      code: 'VALIDATION_ERROR', message: 'Request validation failed',
      requestId: response.headers['x-request-id'],
      details: [
        { path: ['email'], code: 'invalid_format' },
        { path: ['password'], code: 'custom' },
      ],
    });
    expect(JSON.stringify(response.body)).not.toContain('submitted-secret');
    expect(logs.output()).not.toContain('submitted-secret');
    expect(logs.entries()).toHaveLength(1);
  });

  it('returns a safe JSON 413 for an oversized body', async () => {
    const logs = captureLogs();
    const response = await request(createApp(logs.logger)).post('/health')
      .send({ password: 'oversized-secret', payload: 'x'.repeat(110_000) }).expect(413);
    expect(response.body.error).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE', requestId: response.headers['x-request-id'],
    });
    expect(logs.entries()).toHaveLength(1);
    expect(logs.output()).not.toContain('oversized-secret');
  });

  it('normalizes unsupported JSON charsets to HTTP 415', async () => {
    const response = await request(createApp(captureLogs().logger)).post('/health')
      .set('Content-Type', 'application/json; charset=unknown-charset').send('{}').expect(415);
    expect(response.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('normalizes unsupported content encodings to a safe JSON 415', async () => {
    const response = await request(createApp(captureLogs().logger)).post('/health')
      .set('Content-Type', 'application/json').set('Content-Encoding', 'unsupported')
      .send('{}').expect(415).expect('Content-Type', /json/);
    expect(response.body.error).toEqual({
      code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported request encoding or charset',
      requestId: response.headers['x-request-id'],
    });
  });

  it('handles an unexpected rejected promise safely in Express production mode', async () => {
    const { app, logs } = appWithRoute(async () => {
      await Promise.resolve();
      throw new Error('postgresql://user:production-secret@host/database');
    });
    app.set('env', 'production');
    const response = await request(app).get('/test/1').expect(500).expect('Content-Type', /json/);
    expect(response.body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR', message: 'Internal server error',
        requestId: response.headers['x-request-id'],
      },
    });
    expect(logs.entries()).toHaveLength(1);
    expect(logs.output()).not.toContain('production-secret');
  });

  it('normalizes malformed route encoding to HTTP 400', async () => {
    const { app } = appWithRoute((_req, res) => { res.sendStatus(204); });
    const response = await request(app).get('/test/%E0%A4%A').expect(400);
    expect(response.body.error.code).toBe('INVALID_REQUEST');
  });

  it.each([
    new Error('database-password=private'),
    Object.assign(new Error('provider-secret'), { status: 401, details: 'private' }),
    { status: 403, message: 'private', token: 'private' },
    { type: 'constructor', message: 'private' },
    'private',
  ])('hides unexpected exceptions and does not trust arbitrary status fields (%#)', async (error) => {
    const { app, logs } = appWithRoute((_req, _res, next) => { next(error); });
    const response = await request(app).get('/test/1').expect(500);
    expect(response.body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR', message: 'Internal server error',
        requestId: response.headers['x-request-id'],
      },
    });
    expect(logs.entries()).toHaveLength(1);
    expect(logs.entries()[0]).toMatchObject({ level: 50 });
    expect(logs.output()).not.toContain('private');
    expect(logs.output()).not.toContain('provider-secret');
  });

  it('terminates an already-started response and records the error once', async () => {
    const { app, logs } = appWithRoute((_req, res) => {
      res.write('Partial response');
      throw new Error('stream-secret');
    });
    await expect(request(app).get('/test/1')).rejects.toThrow();
    await expect.poll(() => logs.entries().length).toBe(1);
    expect(logs.entries()[0]).toMatchObject({ level: 50 });
    expect(logs.output()).not.toContain('stream-secret');
  });
});
