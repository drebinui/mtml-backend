import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { createReadinessCheck } from '../../src/modules/diagnostics/readiness.service';
import { captureLogs } from '../helpers/log-capture';

function fixture() {
  const logs = captureLogs();
  const options = {
    isRunning: vi.fn(() => true),
    checkDatabase: vi.fn(async () => {}),
    checkRedis: vi.fn(async () => 'PONG'),
    timeoutMs: 50,
    logger: logs.logger,
  };
  const app = createApp(logs.logger, createReadinessCheck(options));
  return { app, logs, ...options };
}

describe('diagnostics endpoints', () => {
  it('serves liveness without calling any dependency or readiness check', async () => {
    const f = fixture();
    f.isRunning.mockReturnValue(false);
    const response = await request(f.app).get('/health').expect(200)
      .expect('Cache-Control', 'no-store').expect('Content-Type', /json/);
    expect(response.body).toMatchObject({ status: 'ok', service: 'mtms-backend' });
    expect(f.checkDatabase).not.toHaveBeenCalled();
    expect(f.checkRedis).not.toHaveBeenCalled();
    expect(f.isRunning).not.toHaveBeenCalled();
  });

  it('returns readiness 200 with a correlated request ID when all checks pass', async () => {
    const f = fixture();
    const response = await request(f.app).get('/ready').expect(200)
      .expect('Cache-Control', 'no-store').expect('Content-Type', /json/);
    expect(response.body).toEqual({
      status: 'ready', service: 'mtms-backend', timestamp: expect.any(String),
    });
    expect(f.logs.entries()).toEqual([expect.objectContaining({
      route: '/ready', requestId: response.headers['x-request-id'], res: { statusCode: 200 },
    })]);
  });

  it.each(['postgres', 'redis'])('returns readiness 503 for %s failure while liveness stays 200', async (dependency) => {
    const f = fixture();
    const error = new Error('private-connection-url');
    if (dependency === 'postgres') f.checkDatabase.mockRejectedValue(error);
    else f.checkRedis.mockRejectedValue(error);
    const response = await request(f.app).get('/ready').expect(503)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE', message: 'Service is not ready',
        requestId: response.headers['x-request-id'],
      },
    });
    expect(JSON.stringify(response.body)).not.toContain('private-connection-url');
    expect(f.logs.output()).not.toContain('private-connection-url');
    await request(f.app).get('/health').expect(200);
  });

  it('returns 503 outside the running lifecycle state', async () => {
    const f = fixture();
    f.isRunning.mockReturnValue(false);
    await request(f.app).get('/ready').expect(503);
    expect(f.checkDatabase).not.toHaveBeenCalled();
    expect(f.checkRedis).not.toHaveBeenCalled();
  });

  it('returns 503 when a check hangs without blocking /health', async () => {
    const f = fixture();
    f.checkDatabase.mockImplementation(() => new Promise(() => {}));
    await request(f.app).get('/ready').expect(503);
    await request(f.app).get('/health').expect(200);
  });

  it('fails closed when the application factory has no configured dependency checks', async () => {
    const response = await request(createApp(captureLogs().logger)).get('/ready').expect(503);
    expect(response.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('restores readiness after a dependency recovers without restarting the app', async () => {
    const f = fixture();
    f.checkDatabase.mockRejectedValueOnce(new Error('Temporary database outage'));
    await request(f.app).get('/ready').expect(503);
    await request(f.app).get('/ready').expect(200);
    await request(f.app).get('/health').expect(200);
  });

  it.each(['/health', '/ready'])('supports HEAD %s without a response body', async (path) => {
    const f = fixture();
    const response = await request(f.app).head(path).expect(200)
      .expect('Content-Type', /json/).expect('Cache-Control', 'no-store');
    expect(response.text).toBeUndefined();
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps HEAD readiness failure status and request ID without returning a body', async () => {
    const f = fixture();
    f.isRunning.mockReturnValue(false);
    const response = await request(f.app).head('/ready').expect(503)
      .expect('Content-Type', /json/).expect('Cache-Control', 'no-store');
    expect(response.text).toBeUndefined();
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
