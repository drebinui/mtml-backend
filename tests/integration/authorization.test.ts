import express from 'express';
import knex from 'knex';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticate } from '../../src/middleware/authenticate';
import { requireRoles, type Role } from '../../src/middleware/require-roles';
import { errorHandler } from '../../src/middleware/error-handler';
import { AuthService } from '../../src/modules/auth/auth.service';
import { findUserById, hasActiveSession } from '../../src/modules/auth/auth.repository';

vi.mock('../../src/modules/auth/auth.repository', () => ({
  findUserById: vi.fn(), hasActiveSession: vi.fn(),
}));

const db = knex({ client: 'pg' });
const secret = 'test-only-access-secret-32-characters-long';
const user = {
  id: '63bab478-b67f-4fe8-b643-c33a81f2f431',
  organization_id: '13d34718-edc3-4a1e-9cb6-d27466b5ee11', email: 'admin@example.com',
  password_hash: 'test-only-hash', first_name: 'Test', last_name: 'User', role: 'admin' as Role,
};
// The JWT claims admin; authorization must use the current database role instead.
const token = jwt.sign({
  sub: user.id, organizationId: user.organization_id, role: 'admin', token_use: 'access',
  sid: '91bca02f-c028-4a0d-8c11-6744b904accc', jti: '8f535e82-b2e6-49be-a9ab-bf50b6d905c4',
}, secret, { algorithm: 'HS256', issuer: 'mtms', audience: 'mtms-api', expiresIn: 900 });

function fixture(...roles: Role[]) {
  const app = express();
  const handler = vi.fn((_req: express.Request, res: express.Response) => res.sendStatus(204));
  app.get('/restricted', authenticate(new AuthService(db, secret)), requireRoles(...roles), handler);
  app.use(errorHandler);
  return { app, handler };
}

beforeEach(() => {
  vi.mocked(findUserById).mockResolvedValue(user);
  vi.mocked(hasActiveSession).mockResolvedValue(true);
});
afterAll(async () => db.destroy());

describe('role authorization', () => {
  it.each<[Role, Role, number]>([
    ['admin', 'admin', 204], ['admin', 'dispatcher', 403], ['admin', 'customer', 403],
    ['dispatcher', 'admin', 403], ['dispatcher', 'dispatcher', 204], ['dispatcher', 'customer', 403],
    ['customer', 'admin', 403], ['customer', 'dispatcher', 403], ['customer', 'customer', 204],
    ['super_admin', 'super_admin', 204], ['admin', 'super_admin', 403],
    ['super_admin', 'admin', 403],
  ])('role %s on a route allowing %s returns %s', async (role, allowed, status) => {
    vi.mocked(findUserById).mockResolvedValue({ ...user, role });
    const f = fixture(allowed);
    const response = await request(f.app).get('/restricted').auth(token, { type: 'bearer' }).expect(status);
    expect(f.handler).toHaveBeenCalledTimes(status === 204 ? 1 : 0);
    if (status === 403) expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it.each<Role>(['admin', 'dispatcher'])('accepts %s when several roles are allowed', async (role) => {
    vi.mocked(findUserById).mockResolvedValue({ ...user, role });
    await request(fixture('admin', 'dispatcher').app).get('/restricted')
      .auth(token, { type: 'bearer' }).expect(204);
  });

  it('does not accept a role supplied by the client', async () => {
    vi.mocked(findUserById).mockResolvedValue({ ...user, role: 'customer' });
    const f = fixture('admin');
    await request(f.app).get('/restricted?role=admin').set('X-Role', 'admin')
      .auth(token, { type: 'bearer' }).expect(403);
    expect(f.handler).not.toHaveBeenCalled();
  });

  it('denies access when no roles are allowed', async () => {
    await request(fixture().app).get('/restricted').auth(token, { type: 'bearer' }).expect(403);
  });

  it.each(['', 'Bearer invalid'])('requires valid authentication (%j)', async (authorization) => {
    const f = fixture('admin');
    await request(f.app).get('/restricted').set('Authorization', authorization).expect(401);
    expect(f.handler).not.toHaveBeenCalled();
  });

  it('rejects revoked sessions even for administrators', async () => {
    vi.mocked(hasActiveSession).mockResolvedValue(false);
    await request(fixture('admin').app).get('/restricted').auth(token, { type: 'bearer' }).expect(401);
  });

  it('accepts global administrators only when explicitly allowed by the endpoint', async () => {
    vi.mocked(findUserById).mockResolvedValue({ ...user, role: 'super_admin' });
    await request(fixture('super_admin', 'admin').app).get('/restricted').auth(token, { type: 'bearer' }).expect(204);
    await request(fixture().app).get('/restricted').auth(token, { type: 'bearer' }).expect(403);
  });

  it('returns 401 if role middleware runs without authentication', async () => {
    const app = express();
    app.get('/restricted', requireRoles('admin'), (_req, res) => res.sendStatus(204));
    app.use(errorHandler);
    await request(app).get('/restricted').expect(401);
  });
});
