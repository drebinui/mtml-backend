import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/modules/auth/password';

describe('password hashing', () => {
  it('uses independent salts and verifies only the original password', async () => {
    const password = '  Secure пароль 🔐 123  ';
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(first).toMatch(/^scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain(password);
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword(password, second)).toBe(true);
    expect(await verifyPassword(password.trim(), first)).toBe(false);
    expect(await verifyPassword('wrong password', first)).toBe(false);
  }, 20000);

  it.each(['', 'plain-text', 'scrypt$999999999$8$1$ab$cd',
    `scrypt$131072$8$1$${'a'.repeat(32)}$${'z'.repeat(128)}`,
  ])('rejects malformed or unsupported stored hashes', async (encoded) => {
    expect(await verifyPassword('password', encoded)).toBe(false);
  });
});
