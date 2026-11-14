import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { requestLogging } from '../../src/middleware/request-logging';
import { errorHandler } from '../../src/middleware/error-handler';
import { captureLogs } from '../helpers/log-capture';

describe('HTTP request logging', () => {
  it('correlates responses and completion logs without recording query or headers', async () => {
    const logs = captureLogs();
    const app = createApp(logs.logger);
    const response = await request(app).get('/health?api_key=query-secret')
      .set('Authorization', 'Bearer header-secret')
      .set('Cookie', 'session=cookie-secret')
      .set('X-Request-Id', 'untrusted-client-value').expect(200);
    const requestId = response.headers['x-request-id'];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logs.entries()).toEqual([expect.objectContaining({
      requestId, method: 'GET', route: '/health', res: { statusCode: 200 },
      level: 30, responseTime: expect.any(Number), msg: 'HTTP request completed',
    })]);
    for (const secret of ['query-secret', 'header-secret', 'cookie-secret', 'untrusted-client-value']) {
      expect(logs.output()).not.toContain(secret);
    }
  });

  it('assigns distinct request IDs to concurrent requests', async () => {
    const logs = captureLogs();
    const app = createApp(logs.logger);
    const responses = await Promise.all([request(app).get('/health'), request(app).get('/health')]);
    const ids = responses.map((response) => response.headers['x-request-id']);
    expect(new Set(ids).size).toBe(2);
    expect(new Set(logs.entries().map((entry) => entry.requestId))).toEqual(new Set(ids));
  });

  it('logs invalid JSON once at warn level without exposing request contents', async () => {
    const logs = captureLogs();
    const response = await request(createApp(logs.logger)).post('/health')
      .set('Content-Type', 'application/json').send('{"password":"body-secret",').expect(400);
    expect(response.body.error).toMatchObject({
      code: 'INVALID_JSON', requestId: response.headers['x-request-id'],
    });
    expect(logs.entries()).toHaveLength(1);
    expect(logs.entries()[0]).toMatchObject({ level: 40, res: { statusCode: 400 } });
    expect(logs.output()).not.toContain('body-secret');
    expect(JSON.stringify(response.body)).not.toContain('body-secret');
  });

  it('records unexpected errors once with the matching requestId and a safe response', async () => {
    const logs = captureLogs();
    const app = express();
    app.use(requestLogging(logs.logger));
    app.get('/shipments/:id', () => { throw new Error('password=error-secret'); });
    app.use(errorHandler);
    const response = await request(app).get('/shipments/private-path-value').expect(500);
    expect(response.body.error).toMatchObject({
      code: 'INTERNAL_SERVER_ERROR', requestId: response.headers['x-request-id'],
    });
    expect(logs.entries()).toEqual([expect.objectContaining({
      level: 50, requestId: response.headers['x-request-id'], route: '/shipments/:id',
      err: { type: 'Error', stack: expect.any(String) },
    })]);
    expect(logs.output()).not.toContain('error-secret');
    expect(logs.output()).not.toContain('private-path-value');
    expect(JSON.stringify(response.body)).not.toContain('error-secret');
  });

  it('logs unmatched routes at warn level without the raw URL', async () => {
    const logs = captureLogs();
    await request(createApp(logs.logger)).get('/private-unknown-path').expect(404);
    expect(logs.entries()[0]).toMatchObject({ level: 40, route: '[unmatched]' });
    expect(logs.output()).not.toContain('private-unknown-path');
  });
});
