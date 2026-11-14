import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const directory = mkdtempSync(join(tmpdir(), 'mtms-docker-'));
const override = join(directory, 'compose.yaml');
const project = `mtms-smoke-${randomUUID().slice(0, 8)}`;

// Isolate both data and networking from the developer's running services.
writeFileSync(override, `services:
  postgres:
    ports: !reset []
  redis:
    ports: !reset []
  backend:
    ports: !reset []
    environment:
      JWT_ACCESS_SECRET: ${randomBytes(32).toString('hex')}
`);

const prefix = ['compose', '-p', project, '-f', join(root, 'compose.yaml'),
  '-f', override, '--profile', 'backend'];

function compose(args, capture = false) {
  const result = spawnSync('docker', [...prefix, ...args], {
    cwd: root, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit',
  });
  if (result.status !== 0) {
    if (capture) process.stderr.write(result.stderr ?? '');
    throw new Error(`Docker smoke command failed: ${args.join(' ')}`);
  }
  return result.stdout?.trim();
}

function checkBackend() {
  compose(['exec', '-T', 'backend', 'node', '-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    assert.notEqual(process.getuid(), 0);
    for (const path of ['.env.local', '.git', 'src', 'tests', 'node_modules/typescript', 'node_modules/vitest']) {
      assert.equal(fs.existsSync(path), false, path + ' must be absent from runtime');
    }
    fetch('http://127.0.0.1:3000/health', { signal: AbortSignal.timeout(3000) })
      .then(async response => {
        assert.equal(response.status, 200);
        assert.equal((await response.json()).status, 'ok');
        const ready = await fetch('http://127.0.0.1:3000/ready', { signal: AbortSignal.timeout(3000) });
        assert.equal(ready.status, 200);
        assert.equal((await ready.json()).status, 'ready');
        console.log('Backend HTTP, runtime contents and non-root user verified');
      }).catch(error => { console.error(error); process.exitCode = 1; });
  `]);
}

try {
  compose(['up', '-d', '--no-build', '--wait', '--wait-timeout', '120']);
  checkBackend();
  compose(['exec', '-T', 'postgres', 'psql', '-U', 'mtms', '-d', 'mtms_local',
    '-v', 'ON_ERROR_STOP=1', '-c',
    "CREATE TABLE docker_persistence_probe (value text NOT NULL); INSERT INTO docker_persistence_probe VALUES ('preserved');"]);
  compose(['exec', '-T', 'redis', 'redis-cli', 'SET', 'mtms:docker:probe', 'preserved']);
  compose(['up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '120']);
  assert.equal(compose(['exec', '-T', 'postgres', 'psql', '-U', 'mtms', '-d', 'mtms_local',
    '-Atc', 'SELECT value FROM docker_persistence_probe'], true), 'preserved');
  assert.equal(compose(['exec', '-T', 'redis', 'redis-cli', '--raw', 'GET', 'mtms:docker:probe'], true), 'preserved');
  checkBackend();
  compose(['exec', '-T', 'backend', 'node', 'dist/database/cli.js', 'latest']);
  compose(['exec', '-T', '-e', 'APP_ENV=prod', 'backend', 'node', '-e',
    "require('node:assert/strict').equal(require('./dist/config/env.js').env.APP_ENV, 'prod'); console.log('PROD configuration accepted locally');"]);
  console.log('Docker smoke test passed: healthchecks, container recreation, persisted data and migrations');
} catch (error) {
  compose(['logs', '--tail', '50']);
  throw error;
} finally {
  // Delete only the randomly named resources created by this test.
  try {
    compose(['down', '--volumes', '--remove-orphans', '--timeout', '30']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
