import type { Knex } from 'knex';

export interface AuthUser {
  id: string;
  organization_id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  role: 'admin' | 'dispatcher' | 'customer';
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
