import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import type { AuthService } from '../../src/modules/auth/auth.service';
import { captureLogs } from '../helpers/log-capture';

describe('login limits behind a trusted proxy', () => {
  it('separates client IPs and ignores a forged leftmost address', async () => {
    // Invalid input returns before the service is called; the limiter still counts attempts.
    const app = createApp(captureLogs().logger, undefined, {
      service: {} as AuthService, secureCookie: true,
    }, {}, ['127.0.0.1', '::1']);
    const login = (forwarded: string) => request(app).post('/api/v1/auth/login')
      .set('X-Forwarded-For', forwarded).send({});
    for (let i = 0; i < 10; i++) expect((await login('203.0.113.10')).status).toBe(400);
    expect((await login('203.0.113.10')).status).toBe(429);
    expect((await login('198.51.100.20')).status).toBe(400);
    expect((await login('198.51.100.99, 203.0.113.10')).status).toBe(429);
  });
});
