import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const oldImage = `ghcr.io/example/backend@sha256:${'a'.repeat(64)}`;
const newImage = `ghcr.io/example/backend@sha256:${'b'.repeat(64)}`;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function deploy(failure = '', args: string[] = [], digest = `sha256:${'b'.repeat(64)}`) {
  const root = mkdtempSync(join(tmpdir(), 'mtms-deploy-test-'));
  directories.push(root);
  const bin = join(root, 'bin');
  const deployment = join(root, 'deployment');
  const backups = join(root, 'backups');
  mkdirSync(bin);
  mkdirSync(deployment);
  const original = `BACKEND_IMAGE=${oldImage}\nJWT_ACCESS_SECRET=private-test-secret\nDEV_API_DOMAIN=api.dev.example.invalid\n`;
  writeFileSync(join(deployment, '.env.dev'), original, { mode: 0o600 });
  for (const file of ['compose.dev.yaml', 'compose.https.yaml', 'Caddyfile']) {
    writeFileSync(join(deployment, file), 'test configuration\n');
  }
  const log = join(root, 'commands');
  const mock = `#!/usr/bin/env node
const fs = require('node:fs');
const name = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
let operation = name;
if (name === 'id') { console.log('0'); process.exit(0); }
if (name === 'docker') {
  if (args[0] === 'buildx') operation = 'resolve';
  else if (args[0] === 'run') operation = 'resolve-parser';
  else if (args.includes('config')) operation = 'config';
  else if (args.includes('ps')) operation = 'running';
  else if (args.includes('pull')) operation = 'pull';
  else if (args.includes('stop')) operation = 'stop';
  else if (args.includes('pg_dump')) operation = 'dump';
  else if (args.includes('pg_restore')) operation = 'validate';
  else if (args.includes('run')) operation = 'migrate';
  else if (args.includes('up')) operation = process.env.BACKEND_IMAGE === process.env.MOCK_NEW_IMAGE ? 'start-new' : 'start-old';
  else if (args.includes('node')) operation = 'same-ready';
}
fs.appendFileSync(process.env.MOCK_LOG, operation + '\\n');
if (operation === process.env.MOCK_FAILURE) process.exit(1);
if (operation === 'resolve') console.log(JSON.stringify({digest:process.env.MOCK_DIGEST}));
if (operation === 'resolve-parser') {
  try { console.log(JSON.parse(fs.readFileSync(0, 'utf8')).digest); }
  catch { process.exit(1); }
}
if (operation === 'running') console.log('postgres\\nredis\\ncaddy\\nbackend');
if (operation === 'dump') process.stdout.write('synthetic database dump');
`;
  for (const name of ['id', 'docker', 'flock', 'chown']) writeFileSync(join(bin, name), mock, { mode: 0o700 });
  const result = spawnSync('bash', [resolve('ops/deploy/mtms-deploy.sh'), ...args], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MTMS_DEPLOY_DIR: deployment,
      MTMS_DEPLOY_BACKUP_DIR: backups, MOCK_LOG: log, MOCK_FAILURE: failure, MOCK_NEW_IMAGE: newImage,
      MOCK_DIGEST: digest },
    encoding: 'utf8', timeout: 15000,
  });
  return {
    result, deployment, backups, original,
    operations: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
  };
}

describe('single-command DEV deployment', () => {
  it('pulls before downtime, backs up before migrations and persists only a ready image', () => {
    const { result, deployment, backups, original, operations } = deploy();
    expect(result.status, result.stderr).toBe(0);
    expect(operations).toContain('resolve');
    expect(operations).toContain('resolve-parser');
    expect(operations.filter((op) => !op.startsWith('resolve')))
      .toEqual(['flock', 'config', 'running', 'config', 'pull', 'chown', 'stop', 'dump', 'validate', 'migrate', 'start-new']);
    const savedDirectories = readdirSync(backups);
    expect(savedDirectories).toHaveLength(1);
    const saved = join(backups, savedDirectories[0]!);
    expect(readFileSync(join(saved, '.env.dev'), 'utf8')).toBe(original);
    expect(existsSync(join(saved, 'backup-complete'))).toBe(true);
    expect(readFileSync(join(deployment, '.env.dev'), 'utf8')).toBe(original.replace(oldImage, newImage));
    expect(statSync(join(deployment, '.env.dev')).mode & 0o777).toBe(0o600);
    expect(result.stdout + result.stderr).not.toContain('private-test-secret');
    expect(readdirSync(deployment).some((file) => file.startsWith('.env.dev.deploy.'))).toBe(false);
  }, 20000);

  it.each(['flock', 'resolve', 'resolve-parser', 'pull'])('does not stop the backend when %s fails', (failure) => {
    const { result, deployment, original, operations } = deploy(failure);
    expect(result.status).not.toBe(0);
    expect(operations).not.toContain('stop');
    expect(readFileSync(join(deployment, '.env.dev'), 'utf8')).toBe(original);
  });

  it.each(['dump', 'validate'])('restarts the old image without migrations if %s fails', (failure) => {
    const { result, deployment, original, operations } = deploy(failure);
    expect(result.status).not.toBe(0);
    expect(operations).not.toContain('migrate');
    expect(operations.at(-1)).toBe('start-old');
    expect(readFileSync(join(deployment, '.env.dev'), 'utf8')).toBe(original);
  }, 20000);

  it.each(['migrate', 'start-new'])('keeps the backend stopped for manual recovery after %s fails', (failure) => {
    const { result, deployment, original, operations } = deploy(failure);
    expect(result.status).not.toBe(0);
    expect(operations).not.toContain('start-old');
    expect(operations.at(-1)).toBe('stop');
    expect(result.stderr).toContain('manual recovery');
    expect(readFileSync(join(deployment, '.env.dev'), 'utf8')).toBe(original);
  }, 20000);

  it.each(['latest', 'ghcr.io/example/backend:main', newImage])
    ('accepts no image argument: %s', (argument) => {
      const { result, deployment, original, operations } = deploy('', [argument]);
      expect(result.status).not.toBe(0);
      expect(operations).not.toContain('pull');
      expect(readFileSync(join(deployment, '.env.dev'), 'utf8')).toBe(original);
    });

  it('rejects an invalid registry digest before pulling or stopping', () => {
    const { result, operations } = deploy('', [], 'invalid-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Could not resolve');
    expect(operations).not.toContain('pull');
    expect(operations).not.toContain('stop');
  });

  it('does not restart or migrate an already current and ready backend', () => {
    const { result, operations, backups } = deploy('', [], `sha256:${'a'.repeat(64)}`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('already up to date');
    expect(operations).toContain('same-ready');
    expect(operations).not.toContain('stop');
    expect(operations).not.toContain('migrate');
    expect(existsSync(backups)).toBe(false);
  });
});
