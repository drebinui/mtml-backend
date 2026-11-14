import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Knex } from 'knex';
import { AppError } from '../../errors/app-error';
import { findUserByEmail, saveRefreshToken } from './auth.repository';
import { verifyPassword } from './password';

export const accessTokenLifetimeSeconds = 15 * 60;
export const refreshTokenLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const dummyHash = `scrypt$131072$8$1$${'0'.repeat(32)}$${'0'.repeat(128)}`;

export class AuthService {
  private readonly secret: string;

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

    const familyId = randomUUID();
    const accessToken = jwt.sign({
      organizationId: user.organization_id, role: user.role, sid: familyId, token_use: 'access',
    }, this.secret, {
      algorithm: 'HS256', subject: user.id, issuer: 'mtms', audience: 'mtms-api',
      expiresIn: accessTokenLifetimeSeconds, jwtid: randomUUID(),
    });
    const refreshToken = randomBytes(32).toString('base64url');
    await saveRefreshToken(this.db, {
      user_id: user.id, family_id: familyId,
      token_hash: createHash('sha256').update(refreshToken).digest('hex'),
      expires_at: new Date(Date.now() + refreshTokenLifetimeMs),
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        organizationId: user.organization_id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        role: user.role,
      },
    };
  }
}
