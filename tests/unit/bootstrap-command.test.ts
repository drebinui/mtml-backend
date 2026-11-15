import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { assertLocalBootstrap, parseBootstrapArgs, readBootstrapPassword } from '../../src/modules/auth/bootstrap-command';
import { bootstrapSchema } from '../../src/modules/auth/bootstrap.service';

const local = {
  APP_ENV: 'local', NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://localhost/mtms_local',
} as const;
const valid = {
  organizationName: ' Example ', email: ' ADMIN@Example.com ',
  firstName: ' Alice ', lastName: ' Admin ', password: 'testpass',
};

describe('bootstrap command', () => {
  it('permits only local development against a loopback database', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(() => assertLocalBootstrap({ ...local, DATABASE_URL: `postgresql://${host}/mtms_local` }))
        .not.toThrow();
    }
    for (const env of [
      { ...local, APP_ENV: 'dev' as const }, { ...local, APP_ENV: 'prod' as const },
      { ...local, NODE_ENV: 'production' as const }, { ...local, NODE_ENV: 'test' as const },
      { ...local, DATABASE_URL: 'postgresql://remote.example.com/mtms' },
      { ...local, DATABASE_URL: 'postgresql://localhost/mtms?host=remote.example.com' },
      { ...local, DATABASE_URL: 'postgresql://localhost/mtms?hostaddr=192.0.2.1' },
    ]) expect(() => assertLocalBootstrap(env)).toThrow('Bootstrap requires');
  });

  it('requires explicit identity arguments and rejects password arguments', () => {
    const args = ['--organization', 'Example', '--email', 'admin@example.com',
      '--first-name', 'Alice', '--last-name', 'Admin'];
    expect(parseBootstrapArgs(args)).toEqual({
      organizationName: 'Example', email: 'admin@example.com', firstName: 'Alice', lastName: 'Admin',
    });
    expect(() => parseBootstrapArgs([])).toThrow('Required arguments');
    expect(() => parseBootstrapArgs([...args, '--password', 'secret'])).toThrow();
    expect(parseBootstrapArgs([...args, '--role', 'super_admin']).role).toBe('super_admin');
    expect(() => parseBootstrapArgs([...args, '--role', 'customer'])).toThrow('Bootstrap role');
  });

  it('does not echo accidental password arguments in CLI errors', () => {
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', 'src/modules/auth/bootstrap.cli.ts', '--password=test-cli-secret',
    ], {
      env: { ...process.env, ...local, REDIS_URL: 'redis://localhost:6379' },
      encoding: 'utf8', input: '', timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid command arguments');
    expect(result.stdout + result.stderr).not.toContain('test-cli-secret');
  });

  it('rejects a non-local CLI invocation before reading stdin or connecting', () => {
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', 'src/modules/auth/bootstrap.cli.ts',
    ], {
      env: { ...process.env, ...local, APP_ENV: 'dev', REDIS_URL: 'redis://localhost:6379' },
      encoding: 'utf8', input: '', timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Bootstrap requires');
  });

  it('normalizes identity fields and preserves the password', () => {
    expect(bootstrapSchema.parse(valid)).toEqual({
      organizationName: 'Example', email: 'admin@example.com',
      firstName: 'Alice', lastName: 'Admin', password: valid.password,
    });
  });

  it.each([
    { password: 'x'.repeat(7) }, { password: ' '.repeat(20) }, { password: 'x'.repeat(129) },
    { organizationName: '  ' }, { organizationName: 'x'.repeat(256) },
    { email: 'not-an-email' }, { firstName: '' }, { lastName: 'x'.repeat(101) },
  ])('rejects invalid bootstrap data (%j)', (overrides) => {
    expect(bootstrapSchema.safeParse({ ...valid, ...overrides }).success).toBe(false);
  });

  it('reads piped passwords and removes only one terminal line ending', async () => {
    expect(await readBootstrapPassword(Readable.from(['  long ', 'пароль  \r\n'])))
      .toBe('  long пароль  ');
    expect(await readBootstrapPassword(Readable.from(['password\n\n']))).toBe('password\n');
    expect(await readBootstrapPassword(Readable.from([]))).toBe('');
    await expect(readBootstrapPassword(Readable.from(['x'.repeat(1025)]))).rejects.toThrow('too long');
  });
});
