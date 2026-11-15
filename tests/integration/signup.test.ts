import knex from 'knex';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/modules/auth/auth.service';
import { captureLogs } from '../helpers/log-capture';

const db = knex({ client: 'pg' });
const secret = 'test-only-access-secret-32-characters-long';
const input = { organizationName: ' New Company ', email: ' ADMIN@Example.com ',
  firstName: ' Alice ', lastName: ' Smith ', password: '  private signup password  ' };
const result = {
  accessToken: 'test-access-token', refreshToken: 'r'.repeat(43),
  user: { id: '63bab478-b67f-4fe8-b643-c33a81f2f431',
    organizationId: '13d34718-edc3-4a1e-9cb6-d27466b5ee11', email: 'admin@example.com',
    firstName: 'Alice', lastName: 'Smith', role: 'admin' as const },
  organization: { id: '13d34718-edc3-4a1e-9cb6-d27466b5ee11', name: 'New Company',
    createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:00.000Z' },
};

function fixture(secureCookie = false) {
  const service = new AuthService(db, secret);
  const signup = vi.spyOn(service, 'signup').mockResolvedValue(result);
  const logs = captureLogs();
  const app = createApp(logs.logger, async () => true, { service, secureCookie });
  return { app, service, signup, logs };
}

afterAll(async () => db.destroy());

describe('POST /api/v1/auth/signup HTTP contract', () => {
  it('registers without authentication, normalizes identity and preserves password spaces', async () => {
    const f = fixture();
    const response = await request(f.app).post('/api/v1/auth/signup').send(input).expect(201)
      .expect('Cache-Control', 'no-store');
    expect(f.signup).toHaveBeenCalledExactlyOnceWith({ organizationName: 'New Company', email: 'admin@example.com',
      firstName: 'Alice', lastName: 'Smith', password: input.password });
    expect(response.body).toEqual({ data: { accessToken: result.accessToken,
      tokenType: 'Bearer', expiresIn: 900, user: result.user, organization: result.organization } });
    const cookie = response.headers['set-cookie']![0]!;
    for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/api/v1/auth', 'Max-Age=604800']) expect(cookie).toContain(flag);
    expect(cookie).not.toContain('; Secure');
    expect(response.text).not.toContain(result.refreshToken);
    for (const value of [input.password, result.accessToken, result.refreshToken]) expect(f.logs.output()).not.toContain(value);
  });

  it('marks refresh cookies Secure in DEV/PROD', async () => {
    const response = await request(fixture(true).app).post('/api/v1/auth/signup').send(input).expect(201);
    expect(response.headers['set-cookie']![0]).toContain('; Secure');
  });

  it.each([{ organizationName: '' }, { organizationName: '   ' }, { organizationName: 'x'.repeat(256) },
    { organizationName: undefined }, { email: 'invalid' }, { firstName: '' }, { lastName: 'x'.repeat(101) },
    { password: 'short' }, { password: ' '.repeat(10) }, { password: 'x'.repeat(129) },
    { role: 'super_admin' }, { role: 'admin' }, { role: 'dispatcher' }, { role: 'customer' },
    { organizationId: result.organization.id }, { userId: result.user.id },
    { passwordHash: 'client-controlled-hash' }, { organization: { id: result.organization.id } },
  ])('rejects invalid and client-controlled input before the service (%j)', async (overrides) => {
    const f = fixture();
    const response = await request(f.app).post('/api/v1/auth/signup').send({ ...input, ...overrides }).expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(f.signup).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rejects form input, cross-site requests, invalid JSON and oversized bodies', async () => {
    const f = fixture();
    await request(f.app).post('/api/v1/auth/signup').type('form').send(input).expect(415);
    await request(f.app).post('/api/v1/auth/signup').set('Sec-Fetch-Site', 'cross-site').send(input).expect(403);
    await request(f.app).post('/api/v1/auth/signup').type('json').send('{broken').expect(400);
    await request(f.app).post('/api/v1/auth/signup').send({ ...input, organizationName: 'x'.repeat(110_000) }).expect(413);
    expect(f.signup).not.toHaveBeenCalled();
  });

  it('limits signup to five attempts per IP per minute independently of login', async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++) await request(f.app).post('/api/v1/auth/signup').send(input).expect(201);
    const limited = await request(f.app).post('/api/v1/auth/signup').send(input).expect(429);
    expect(limited.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.headers['set-cookie']).toBeUndefined();
    expect(f.signup).toHaveBeenCalledTimes(5);
    vi.spyOn(f.service, 'login').mockResolvedValue({ accessToken: result.accessToken,
      refreshToken: result.refreshToken, user: result.user });
    await request(f.app).post('/api/v1/auth/login').send({ email: input.email, password: input.password }).expect(200);
  });

  it('never issues cookies or leaks internal details after signup failure', async () => {
    const f = fixture();
    f.signup.mockRejectedValueOnce(new Error('private-database-detail'));
    const response = await request(f.app).post('/api/v1/auth/signup').send(input).expect(500);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.text + f.logs.output()).not.toContain('private-database-detail');
    expect(response.text + f.logs.output()).not.toContain(input.password);
  });
});
