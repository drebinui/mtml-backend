import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function monitor() {
  const root = mkdtempSync(join(tmpdir(), 'mtms-monitor-test-'));
  directories.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'requests');
  const config = join(root, 'monitor.env');
  const meminfo = join(root, 'meminfo');
  const marker = join(root, 'last-backup');
  writeFileSync(meminfo, 'MemTotal: 1000000 kB\nMemAvailable: 500000 kB\n');
  writeFileSync(marker, 'APP_ENV=prod\nBACKUP_STORAGE=offsite\n');
  writeFileSync(config, `MONITOR_ENABLED=1\nAPP_ENV=prod\nBACKUP_SUCCESS_MARKER='${marker}'\nDISK_PATHS='/test-root /test-docker'\n` + ['DISK', 'MEMORY', 'BACKUP']
    .map(name => `${name}_HEARTBEAT_URL='https://incidents.betterstack.com/api/v1/heartbeat/${name.toLowerCase()}-private-token'`).join('\n'));
  const mock = `#!/usr/bin/env node
const fs = require('node:fs');
const name = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
if (name === 'df') {
  if (process.env.MOCK_DF_FAILURE) process.exit(1);
  const full = args[0] === '-Pi' ? process.env.MOCK_INODES_FULL : process.env.MOCK_DISK_FULL;
  const bad = full && args.at(-1) === '/test-docker';
  console.log('Filesystem Blocks Used Available Capacity Mounted');
  console.log(bad ? 'test 100000000 99999999 1 100% /test' : 'test 100000000 30000000 70000000 30% /test');
}
if (name === 'stat') console.log(Math.floor(fs.statSync(args.at(-1)).mtimeMs / 1000));
if (name === 'curl') {
  if (['DISK_HEARTBEAT_URL', 'MEMORY_HEARTBEAT_URL', 'BACKUP_HEARTBEAT_URL', 'endpoint']
    .some(key => process.env[key])) process.exit(2);
  const input = fs.readFileSync(0, 'utf8');
  const match = /heartbeat\\/(disk|memory|backup)-private-token(\\/fail)?/.exec(input);
  if (!match) process.exit(2);
  fs.appendFileSync(process.env.MOCK_LOG, match[1] + (match[2] ? '-fail' : '-ok') + '\\n');
  if (process.env.MOCK_TRANSPORT_FAILURE) { console.error(input); process.exit(1); }
}
`;
  for (const name of ['df', 'stat', 'curl', 'flock']) writeFileSync(join(bin, name), mock, { mode: 0o700 });
  const run = (extra: NodeJS.ProcessEnv = {}) => {
    rmSync(log, { force: true });
    const result = spawnSync('bash', [resolve('ops/monitor/mtms-monitor.sh')], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MTMS_MONITOR_CONFIG: config,
        MTMS_MONITOR_STATE_DIR: join(root, 'state'), MTMS_MEMINFO_FILE: meminfo,
        MONITOR_ENABLED: '0', MOCK_LOG: log, ...extra },
      encoding: 'utf8', timeout: 10000,
    });
    return { result, events: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
  };
  return { run, config, meminfo, marker };
}

describe('PROD host monitoring heartbeats', () => {
  it('reports healthy disk, memory and a confirmed offsite backup without exposing URLs', () => {
    const { run } = monitor();
    const { result, events } = run();
    expect(result.status, result.stderr).toBe(0);
    expect(events).toEqual(['disk-ok', 'memory-ok', 'backup-ok']);
    expect(result.stdout + result.stderr).not.toContain('private-token');
  });

  it.each(['', 'MONITOR_ENABLED=0\n'])('sends nothing while disabled: %j', (configuration) => {
    const { run, config } = monitor();
    writeFileSync(config, configuration);
    const { result, events } = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('PROD monitoring is disabled');
    expect(events).toEqual([]);
  });

  it.each(['dev', 'local', ''])('refuses enabled monitoring outside PROD: %j', (environment) => {
    const { run, config } = monitor();
    writeFileSync(config, `MONITOR_ENABLED=1\nAPP_ENV='${environment}'\n`);
    const { result, events } = run();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('requires APP_ENV=prod');
    expect(events).toEqual([]);
  });

  it.each(['', 'relative-marker', '/opt/mtms-dev/.last-successful-mac-backup'])
    ('rejects a missing, relative or known DEV marker: %j', (path) => {
      const { run, config } = monitor();
      writeFileSync(config, `MONITOR_ENABLED=1\nAPP_ENV=prod\nBACKUP_SUCCESS_MARKER='${path}'\n`);
      const { result, events } = run();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('absolute PROD offsite-backup');
      expect(events).toEqual([]);
    });

  it.each(['APP_ENV=dev\nBACKUP_STORAGE=offsite\n', 'APP_ENV=prod\nBACKUP_STORAGE=local\n', ''])
    ('does not accept DEV, local-only or empty backup confirmations: %j', (contents) => {
      const { run, marker } = monitor();
      writeFileSync(marker, contents);
      const { result, events } = run();
      expect(result.status).toBe(1);
      expect(events).toContain('backup-fail');
    });

  it('does not use a symlink as backup confirmation', () => {
    const { run, marker } = monitor();
    const target = `${marker}-target`;
    writeFileSync(target, readFileSync(marker));
    rmSync(marker);
    symlinkSync(target, marker);
    expect(run().events).toContain('backup-fail');
  });

  it.each(['MOCK_DISK_FULL', 'MOCK_INODES_FULL', 'MOCK_DF_FAILURE'])
    ('reports disk failure including a separate Docker filesystem: %s', (failure) => {
      const { run } = monitor();
      const { result, events } = run({ [failure]: '1' });
      expect(result.status).toBe(1);
      expect(events).toEqual(['disk-fail', 'memory-ok', 'backup-ok']);
    });

  it('requires three low-memory samples and reports recovery when MemAvailable improves', () => {
    const { run, meminfo } = monitor();
    writeFileSync(meminfo, 'MemTotal: 1000000 kB\nMemAvailable: 50000 kB\n');
    expect(run().events).toContain('memory-ok');
    expect(run().events).toContain('memory-ok');
    expect(run().events).toContain('memory-fail');
    writeFileSync(meminfo, 'MemTotal: 1000000 kB\nMemAvailable: 500000 kB\n');
    expect(run().events).toContain('memory-ok');
  }, 20000);

  it('reports unavailable memory metrics while continuing other checks', () => {
    const { run, meminfo } = monitor();
    rmSync(meminfo);
    const { result, events } = run();
    expect(result.status).toBe(1);
    expect(events).toEqual(['disk-ok', 'memory-fail', 'backup-ok']);
  });

  it.each(['missing', 'stale', 'future'])('reports a %s backup marker as unhealthy', (kind) => {
    const { run, marker } = monitor();
    if (kind === 'missing') rmSync(marker);
    else {
      const timestamp = new Date(Date.now() + (kind === 'stale' ? -27 : 1) * 3600000);
      utimesSync(marker, timestamp, timestamp);
    }
    const { result, events } = run();
    expect(result.status).toBe(1);
    expect(events).toContain('backup-fail');
  });

  it('suppresses secret transport diagnostics and tries all heartbeats on network failure', () => {
    const { run } = monitor();
    const { result, events } = run({ MOCK_TRANSPORT_FAILURE: '1' });
    expect(result.status).toBe(1);
    expect(events).toHaveLength(3);
    expect(result.stderr).toContain('Heartbeat delivery failed');
    expect(result.stdout + result.stderr).not.toContain('private-token');
  });

  it('removes heartbeat credentials from inherited child-process environment', () => {
    const { run } = monitor();
    const { result, events } = run({ DISK_HEARTBEAT_URL: 'inherited-secret',
      MEMORY_HEARTBEAT_URL: 'inherited-secret', BACKUP_HEARTBEAT_URL: 'inherited-secret',
      endpoint: 'inherited-secret' });
    expect(result.status, result.stderr).toBe(0);
    expect(events).toEqual(['disk-ok', 'memory-ok', 'backup-ok']);
  });

  it('rejects invalid heartbeat configuration without sending anything', () => {
    const { run, config } = monitor();
    writeFileSync(config, readFileSync(config, 'utf8')
      .replace(/DISK_HEARTBEAT_URL=.*/, "DISK_HEARTBEAT_URL='https://example.invalid/secret'"));
    const { result, events } = run();
    expect(result.status).toBe(2);
    expect(events).toEqual([]);
    expect(result.stderr).not.toContain('/secret');
  });
});
