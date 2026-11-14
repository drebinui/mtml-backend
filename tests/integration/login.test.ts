import knex from 'knex';
import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/modules/auth/auth.service';
import { verifyPassword } from '../../src/modules/auth/password';
import { findUserByEmail, saveRefreshToken } from '../../src/modules/auth/auth.repository';
import { captureLogs } from '../helpers/log-capture';

vi.mock('../../src/modules/auth/password', () => ({ verifyPassword: vi.fn() }));
vi.mock('../../src/modules/auth/auth.repository', () => ({
  findUserByEmail: vi.fn(), saveRefreshToken: vi.fn(),
}));

const secret = 'test-only-access-secret-32-characters-long';
const db = knex({ client: 'pg' });
const user = {
  id: '63bab478-b67f-4fe8-b643-c33a81f2f431',
  organization_id: '13d34718-edc3-4a1e-9cb6-d27466b5ee11', email: 'admin@example.com',
  password_hash: 'test-only-stored-hash', first_name: 'Test', last_name: 'Admin', role: 'admin' as const,
};
const input = { email: ' ADMIN@Example.com ', password: '  test password  ' };

function fixture(secureCookie = false) {
  const logs = captureLogs();
  const app = createApp(logs.logger, async () => true, {
    service: new AuthService(db, secret), secureCookie,
  });
  return { app, logs };
}

beforeEach(() => {
  vi.mocked(findUserByEmail).mockResolvedValue(user);
  vi.mocked(verifyPassword).mockResolvedValue(true);
  vi.mocked(saveRefreshToken).mockResolvedValue(undefined);
});
afterAll(async () => db.destroy());

describe('POST /api/v1/auth/login', () => {
  it('returns a signed access JWT and stores only the cookie token hash', async () => {
    const f = fixture();
    const response = await request(f.app).post('/api/v1/auth/login').send(input).expect(200)
      .expect('Cache-Control', 'no-store');
    const data = response.body.data;
    expect(data).toMatchObject({ tokenType: 'Bearer', expiresIn: 900,
      user: { id: user.id, organizationId: user.organization_id, email: user.email, role: 'admin' } });
    const claims = jwt.verify(data.accessToken, secret, {
      algorithms: ['HS256'], issuer: 'mtms', audience: 'mtms-api',
    }) as jwt.JwtPayload;
    expect(claims).toMatchObject({
      sub: user.id, organizationId: user.organization_id, role: 'admin', token_use: 'access',
    });
    expect(claims.exp! - claims.iat!).toBe(900);
    expect(() => jwt.verify(data.accessToken, 'different-secret')).toThrow();
    expect(() => jwt.verify(data.accessToken, secret, { clockTimestamp: claims.exp! + 1 })).toThrow();
    const cookie = response.headers['set-cookie']![0]!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/api/v1/auth');
    expect(cookie).toContain('Max-Age=604800');
    expect(cookie).not.toContain('Secure');
    const refreshToken = cookie.split(';')[0]!.split('=')[1]!;
    expect(refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = vi.mocked(saveRefreshToken).mock.calls[0]![1];
    expect(stored).toMatchObject({
      user_id: user.id, family_id: claims.sid,
      token_hash: createHash('sha256').update(refreshToken).digest('hex'),
    });
    expect(stored.expires_at.getTime()).toBeGreaterThan(Date.now() + 604_790_000);
    expect(findUserByEmail).toHaveBeenCalledWith(db, 'admin@example.com');
    expect(verifyPassword).toHaveBeenCalledWith(input.password, user.password_hash);
    for (const value of [input.password, user.password_hash, refreshToken, data.accessToken]) {
      expect(f.logs.output()).not.toContain(value);
    }
    expect(response.text).not.toContain(refreshToken);
    expect(response.text).not.toContain('password_hash');
  });

  it('marks cookies Secure for DEV/PROD and creates independent sessions', async () => {
    const f = fixture(true);
    const first = await request(f.app).post('/api/v1/auth/login').send(input).expect(200);
    const second = await request(f.app).post('/api/v1/auth/login').send(input).expect(200);
    expect(first.headers['set-cookie']![0]).toContain('; Secure');
    expect(first.headers['set-cookie']![0]).not.toBe(second.headers['set-cookie']![0]);
    expect(vi.mocked(saveRefreshToken).mock.calls[0]![1].family_id)
      .not.toBe(vi.mocked(saveRefreshToken).mock.calls[1]![1].family_id);
  });

  it.each(['wrong password', 'unknown email'])('returns the same safe 401 for %s', async (failure) => {
    if (failure === 'wrong password') vi.mocked(verifyPassword).mockResolvedValue(false);
    else vi.mocked(findUserByEmail).mockResolvedValue(undefined);
    const f = fixture();
    const response = await request(f.app).post('/api/v1/auth/login').send(input).expect(401);
    expect(response.body.error).toEqual({
      code: 'UNAUTHENTICATED', message: 'Authentication required', requestId: response.headers['x-request-id'],
    });
    expect(verifyPassword).toHaveBeenCalledOnce();
    expect(saveRefreshToken).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each([{}, { email: 'bad', password: 'test' }, { ...input, password: '' },
    { ...input, password: 'x'.repeat(129) }, { ...input, organizationId: user.organization_id },
  ])('validates input before database access (%j)', async (body) => {
    const response = await request(fixture().app).post('/api/v1/auth/login').send(body).expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(findUserByEmail).not.toHaveBeenCalled();
  });

  it('returns 500 without issuing tokens when session persistence fails', async () => {
    vi.mocked(saveRefreshToken).mockRejectedValue(new Error('private-provider-payload'));
    const f = fixture();
    const response = await request(f.app).post('/api/v1/auth/login').send(input).expect(500);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.text + f.logs.output()).not.toContain('private-provider-payload');
  });

  it('rejects form input and cross-site requests before password verification', async () => {
    const f = fixture();
    await request(f.app).post('/api/v1/auth/login').type('form').send(input).expect(415);
    await request(f.app).post('/api/v1/auth/login').set('Sec-Fetch-Site', 'cross-site')
      .send(input).expect(403);
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it('limits attempts to ten per minute and uses the standard error response', async () => {
    const f = fixture();
    for (let attempt = 0; attempt < 10; attempt++) {
      await request(f.app).post('/api/v1/auth/login').send({}).expect(400);
    }
    const response = await request(f.app).post('/api/v1/auth/login').send({}).expect(429);
    expect(response.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(response.headers['retry-after']).toBeDefined();
  });

  it.each([undefined, '', 'short', ' '.repeat(32)])('requires a signing secret at startup (%j)', (value) => {
    expect(() => new AuthService(db, value)).toThrow('JWT_ACCESS_SECRET');
  });
});
