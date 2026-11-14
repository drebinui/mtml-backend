import { createLogger } from '../../src/logging/logger';

export function captureLogs(level: 'info' | 'warn' | 'silent' = 'info') {
  const lines: string[] = [];
  const logger = createLogger({ LOG_LEVEL: level, APP_ENV: 'local' }, {
    write: (line) => { lines.push(line); },
  });

  return {
    logger,
    output: () => lines.join(''),
    entries: (): Record<string, unknown>[] => lines.flatMap((line) => line.trim().split('\n'))
      .filter(Boolean).map((line) => JSON.parse(line)),
  };
}
