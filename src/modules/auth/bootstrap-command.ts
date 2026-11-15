import { parseArgs } from 'node:util';
import type { Env } from '../../config/env-schema';
import type { BootstrapInput } from './bootstrap.service';

export function assertLocalBootstrap(env: Pick<Env, 'APP_ENV' | 'NODE_ENV' | 'DATABASE_URL'>): void {
  const url = new URL(env.DATABASE_URL);
  if (env.APP_ENV !== 'local' || env.NODE_ENV !== 'development'
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.searchParams.has('host') || url.searchParams.has('hostaddr')) {
    throw new Error('Bootstrap requires APP_ENV=local, NODE_ENV=development and a loopback database URL.');
  }
}

export function parseBootstrapArgs(args: string[]): Omit<BootstrapInput, 'password'> {
  const { values } = parseArgs({
    args,
    options: {
      organization: { type: 'string' },
      email: { type: 'string' },
      'first-name': { type: 'string' },
      'last-name': { type: 'string' },
      role: { type: 'string' },
    },
  });
  if (!values.organization || !values.email || !values['first-name'] || !values['last-name']) {
    throw new Error('Required arguments: --organization, --email, --first-name, --last-name. Supply the password via stdin.');
  }
  if (values.role !== undefined && values.role !== 'admin' && values.role !== 'super_admin') {
    throw new Error('Bootstrap role must be admin or super_admin.');
  }
  return {
    organizationName: values.organization,
    email: values.email,
    firstName: values['first-name'],
    lastName: values['last-name'],
    ...(values.role ? { role: values.role } : {}),
  };
}

export async function readBootstrapPassword(input: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of input) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 1024) throw new Error('Password input is too long.');
    chunks.push(buffer);
  }
  // Accept one terminating line ending from stdin without trimming password spaces.
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}
