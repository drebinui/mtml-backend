import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const directories: string[] = [];
const id = '11111111-2222-3333-4444-555555555555';
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mtms-backup-test-'));
  directories.push(root);
  for (const name of ['bin', 'deploy', 'exports', 'temporary']) mkdirSync(join(root, name));
  writeFileSync(join(root, 'deploy/.env.dev'), 'JWT_ACCESS_SECRET=test-secret-never-log\n');
  writeFileSync(join(root, 'deploy/compose.dev.yaml'), 'services: {}\n');
  writeFileSync(join(root, 'deploy/Caddyfile'), 'api.dev.example.invalid { reverse_proxy backend:3000 }\n');
  writeFileSync(join(root, 'deploy/compose.https.yaml'), 'services: { caddy: { image: "caddy:2-alpine" } }\n');
  writeFileSync(join(root, 'key'), 'mock-ssh-key');
  const mock = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const name = path.basename(process.argv[1]);
let operation = name;
if (name === 'docker') operation = args.includes('pg_dump') ? 'dump' : 'validate';
if (name === 'hdiutil') operation = args[0];
if (name === 'ssh' && args.some(arg => arg.includes('.last-successful-mac-backup'))) operation = 'confirm-backup';
fs.appendFileSync(process.env.MOCK_LOG, operation + '\\n');
if (operation === process.env.MOCK_FAILURE) process.exit(1);
if (operation === 'dump') process.stdout.write('mock PostgreSQL archive');
if (name === 'uname') console.log('Darwin');
if (name === 'uuidgen') console.log('${id}');
if (name === 'scp') {
  const archive = fs.readFileSync(process.env.MOCK_ARCHIVE);
  if (['checksum', 'https-checksum'].includes(process.env.MOCK_FAILURE)) {
    const offset = archive.indexOf(process.env.MOCK_FAILURE === 'checksum'
      ? 'mock PostgreSQL archive' : 'api.dev.example.invalid');
    archive[offset] = archive[offset] ^ 1;
  }
  fs.writeFileSync(args.at(-1), archive);
}
if (operation === 'create') {
  if (!args.includes('AES-256')) process.exit(1);
  const payload = args[args.indexOf('-srcfolder') + 1];
  for (const file of ['Caddyfile', 'compose.https.yaml']) {
    if (!fs.existsSync(path.join(payload, file))) process.exit(2);
  }
  fs.writeFileSync(args.at(-1), 'mock encrypted disk image');
}
const checksum = file => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (name === 'shasum') {
  if (JSON.stringify(args) !== JSON.stringify(['-a', '256', '-c', 'SHA256SUMS'])) process.exit(2);
  for (const line of fs.readFileSync('SHA256SUMS', 'utf8').trim().split('\\n')) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match || checksum(match[2]) !== match[1]) {
      console.error('SHA-256 verification failed');
      process.exitCode = 1;
    } else {
      console.log(match[2] + ': OK');
    }
  }
}
if (name === 'sha256sum') {
  for (const file of args) console.log(checksum(file) + '  ' + file);
}
`;
  for (const name of ['docker', 'chown', 'sha256sum', 'shasum', 'uname', 'uuidgen', 'ssh', 'scp', 'hdiutil']) {
    writeFileSync(join(root, 'bin', name), mock, { mode: 0o700 });
  }
  const env = {
    ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    SUDO_UID: '1000', SUDO_GID: '1000', MOCK_LOG: join(root, 'commands'),
    MTMS_DEPLOY_DIR: join(root, 'deploy'), MTMS_EXPORT_ROOT: join(root, 'exports'),
    MTMS_SSH_KEY: join(root, 'key'), MTMS_BACKUP_DIR: join(root, 'backups'),
    TMPDIR: join(root, 'temporary'),
    MOCK_ARCHIVE: join(root, 'exports', `mtms-dev-export-${id}`, 'backup.tar'),
  };
  const run = (script: string, args: string[], failure = '') => spawnSync('bash', [resolve(script), ...args], {
    env: { ...env, MOCK_FAILURE: failure }, encoding: 'utf8', timeout: 10000,
  });
  return { root, env, run };
}

describe('DEV backups to Mac', () => {
  it('reports a missing private key before attempting SSH or creating a backup', () => {
    const { run, env } = fixture();
    rmSync(env.MTMS_SSH_KEY);
    const result = run('ops/backup/backup-to-mac.sh', []);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('SSH private key is missing or unreadable:');
    expect(result.stderr).toContain(env.MTMS_SSH_KEY);
    expect(result.stderr).toContain('MTMS_SSH_KEY');
    expect(readFileSync(env.MOCK_LOG, 'utf8')).not.toContain('ssh');
    expect(existsSync(env.MTMS_BACKUP_DIR)).toBe(false);
  });

  it('exports verified database/configuration with checksums and removes server staging', () => {
    const { run, env } = fixture();
    const result = run('ops/backup/mtms-dev-export.sh', [id]);
    expect(result.status).toBe(0);
    expect(existsSync(env.MOCK_ARCHIVE)).toBe(true);
    expect(existsSync(join(env.MOCK_ARCHIVE, '../payload'))).toBe(false);
    expect(result.stdout + result.stderr).not.toContain('test-secret-never-log');
  });

  it.each(['dump', 'validate'])('cleans up failed server exports after %s fails', (failure) => {
    const { run, env } = fixture();
    expect(run('ops/backup/mtms-dev-export.sh', [id], failure).status).not.toBe(0);
    expect(readdirSync(env.MTMS_EXPORT_ROOT)).toEqual([]);
  });

  it.each(['Caddyfile', 'compose.https.yaml'])('rejects incomplete HTTPS backups missing %s', (file) => {
    const { run, env } = fixture();
    rmSync(join(env.MTMS_DEPLOY_DIR, file));
    const result = run('ops/backup/mtms-dev-export.sh', [id]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Required DEV backup file is missing or empty: ${file}`);
    expect(readdirSync(env.MTMS_EXPORT_ROOT)).toEqual([]);
    expect(existsSync(env.MOCK_LOG)).toBe(false);
  });

  it('rejects unsafe identifiers before creating an export', () => {
    const { run, env } = fixture();
    expect(run('ops/backup/mtms-dev-export.sh', ['../bad']).status).toBe(2);
    expect(readdirSync(env.MTMS_EXPORT_ROOT)).toEqual([]);
  });

  it('keeps only the completed encrypted image locally and removes temporary plaintext', () => {
    const { run, env } = fixture();
    expect(run('ops/backup/mtms-dev-export.sh', [id]).status).toBe(0);
    const result = run('ops/backup/backup-to-mac.sh', []);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(env.MOCK_LOG, 'utf8')).toContain('shasum\ncreate\nverify\n');
    const operations = readFileSync(env.MOCK_LOG, 'utf8').trim().split('\n');
    expect(operations).not.toContain('confirm-backup');
    expect(readdirSync(env.MTMS_BACKUP_DIR)).toHaveLength(1);
    expect(readdirSync(env.MTMS_BACKUP_DIR)[0]).toMatch(/\.dmg$/);
    expect(readdirSync(env.TMPDIR)).toEqual([]);
    expect(result.stdout + result.stderr).not.toContain('test-secret-never-log');
  }, 20000);

  it.each(['scp', 'checksum', 'https-checksum', 'create', 'verify'])('does not report a backup when %s fails', (failure) => {
    const { run, env } = fixture();
    expect(run('ops/backup/mtms-dev-export.sh', [id]).status).toBe(0);
    const result = run('ops/backup/backup-to-mac.sh', [], failure);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).not.toContain('Encrypted DEV backup saved');
    expect(readdirSync(env.TMPDIR)).toEqual([]);
    if (existsSync(env.MTMS_BACKUP_DIR)) expect(readdirSync(env.MTMS_BACKUP_DIR)).toEqual([]);
    const operations = readFileSync(env.MOCK_LOG, 'utf8').trim().split('\n');
    expect(operations).toContain(['checksum', 'https-checksum'].includes(failure) ? 'shasum' : failure);
    if (['scp', 'checksum', 'https-checksum'].includes(failure)) expect(operations).not.toContain('create');
    if (failure === 'create') expect(operations).not.toContain('verify');
    expect(operations).not.toContain('confirm-backup');
  }, 20000);

});
