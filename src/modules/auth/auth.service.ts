import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AppError } from '../../errors/app-error';
import {
  type AuthUser, findUserByEmail, findUserById, hasActiveSession,
  lockRefreshToken, revokeFamily, revokeToken, saveRefreshToken,
} from './auth.repository';
import { hashPassword, verifyPassword } from './password';
import { userRole } from './roles';
import type { SignupInput } from './signup.schema';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { UsersRepository } from '../users/users.repository';

export const accessTokenLifetimeSeconds = 15 * 60;
export const refreshTokenLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const dummyHash = `scrypt$131072$8$1$${'0'.repeat(32)}$${'0'.repeat(128)}`;
const accessClaims = z.object({
  sub: z.uuid(), sid: z.uuid(), organizationId: z.uuid(),
  role: userRole, token_use: z.literal('access'),
  exp: z.number(), iat: z.number(), jti: z.uuid(),
});
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

function publicUser(user: Omit<AuthUser, 'password_hash'>) {
  return {
    id: user.id, organizationId: user.organization_id, email: user.email,
    firstName: user.first_name, lastName: user.last_name, role: user.role,
  };
}

export class AuthService {
  private readonly secret: string;
  private readonly organizations = new OrganizationsRepository();
  private readonly users = new UsersRepository();

  constructor(private readonly db: Knex, secret: string | undefined) {
    if (!secret || secret.trim().length < 32) {
      throw new Error('JWT_ACCESS_SECRET must contain at least 32 non-padding characters.');
    }
    this.secret = secret;
  }

  async login(email: string, password: string) {
    const user = await findUserByEmail(this.db, email);
    // Perform the same expensive derivation for unknown emails to reduce enumeration by timing.
    const valid = await verifyPassword(password, user?.password_hash ?? dummyHash);
    if (!user || !valid) throw new AppError('UNAUTHENTICATED');

    return this.issueTokens(this.db, user, randomUUID());
  }

  async signup(input: SignupInput) {
    const passwordHash = await hashPassword(input.password);
    try {
      return await this.db.transaction(async (trx) => {
        const organization = await this.organizations.create(trx, input.organizationName);
        const user = await this.users.insert(trx, {
          organization_id: organization.id, email: input.email, password_hash: passwordHash,
          first_name: input.firstName, last_name: input.lastName, role: 'admin',
        });
        const session = await this.issueTokens(trx, user, randomUUID());
        return { ...session, organization: { id: organization.id, name: organization.name,
          createdAt: organization.created_at.toISOString(), updatedAt: organization.updated_at.toISOString() } };
      });
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'users_email_lower_unique') throw new AppError('CONFLICT');
      throw error;
    }
  }

  async refresh(refreshToken: string) {
    const result = await this.db.transaction(async (trx) => {
      const token = await lockRefreshToken(trx, tokenHash(refreshToken));
      if (!token) return null;
      if (token.revoked_at) {
        await revokeFamily(trx, token.family_id);
        return null; // Commit reuse revocation before returning 401.
      }
      if (token.expires_at.getTime() <= Date.now()) return null;
      const user = await findUserById(trx, token.user_id);
      if (!user) return null;
      await revokeToken(trx, token.id);
      return this.issueTokens(trx, user, token.family_id);
    });
    if (!result) throw new AppError('UNAUTHENTICATED');
    return result;
  }

  async logout(refreshToken: string): Promise<void> {
    await this.db.transaction(async (trx) => {
      const token = await lockRefreshToken(trx, tokenHash(refreshToken));
      if (token) await revokeFamily(trx, token.family_id);
    });
  }

  async authenticate(accessToken: string) {
    let claims;
    try {
      claims = accessClaims.parse(jwt.verify(accessToken, this.secret, {
        algorithms: ['HS256'], issuer: 'mtms', audience: 'mtms-api',
      }));
    } catch {
      throw new AppError('UNAUTHENTICATED');
    }
    const user = await findUserById(this.db, claims.sub);
    if (!user || user.organization_id !== claims.organizationId
      || !await hasActiveSession(this.db, user.id, claims.sid)) {
      throw new AppError('UNAUTHENTICATED');
    }
    return publicUser(user);
  }

  private async issueTokens(db: Knex, user: Omit<AuthUser, 'password_hash'>, familyId: string) {
    const accessToken = jwt.sign({
      organizationId: user.organization_id, role: user.role, sid: familyId, token_use: 'access',
    }, this.secret, {
      algorithm: 'HS256', subject: user.id, issuer: 'mtms', audience: 'mtms-api',
      expiresIn: accessTokenLifetimeSeconds, jwtid: randomUUID(),
    });
    const refreshToken = randomBytes(32).toString('base64url');
    await saveRefreshToken(db, {
      user_id: user.id, family_id: familyId,
      token_hash: tokenHash(refreshToken),
      expires_at: new Date(Date.now() + refreshTokenLifetimeMs),
    });

    return {
      accessToken,
      refreshToken,
      user: publicUser(user),
    };
  }
}
