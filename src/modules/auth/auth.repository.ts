import type { Knex } from 'knex';
import type { UserRole } from './roles';

export interface AuthUser {
  id: string;
  organization_id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  role: UserRole;
}

export async function findUserByEmail(db: Knex, email: string): Promise<AuthUser | undefined> {
  return db<AuthUser>('users')
    .whereRaw('lower(email) = ?', [email])
    .first('id', 'organization_id', 'email', 'password_hash', 'first_name', 'last_name', 'role');
}

export async function saveRefreshToken(db: Knex, token: {
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Date;
}): Promise<void> {
  await db('refresh_tokens').insert(token);
}

interface RefreshToken {
  id: string;
  token_hash: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}

export async function lockRefreshToken(trx: Knex.Transaction, hash: string) {
  const token = await trx<RefreshToken>('refresh_tokens').where({ token_hash: hash }).first();
  if (!token) return undefined;
  // Serialize refresh and logout for the entire family, including already rotated tokens.
  await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [token.family_id]);
  return trx<RefreshToken>('refresh_tokens').where({ id: token.id }).first();
}

export async function revokeFamily(db: Knex, familyId: string): Promise<void> {
  // Wall-clock time is needed when this transaction started before a concurrent rotation.
  await db('refresh_tokens').where({ family_id: familyId }).whereNull('revoked_at')
    .update({ revoked_at: db.raw('GREATEST(clock_timestamp(), created_at)') });
}

export async function revokeToken(db: Knex, id: string): Promise<void> {
  await db('refresh_tokens').where({ id })
    .update({ revoked_at: db.raw('GREATEST(clock_timestamp(), created_at)') });
}

export async function findUserById(db: Knex, id: string) {
  return db<AuthUser>('users').where({ id }).first();
}

export async function hasActiveSession(db: Knex, userId: string, familyId: string): Promise<boolean> {
  const token = await db('refresh_tokens').where({ user_id: userId, family_id: familyId })
    .whereNull('revoked_at').where('expires_at', '>', db.fn.now()).first('id');
  return Boolean(token);
}
