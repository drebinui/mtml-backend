import type { EventEmitter } from 'node:events';
import type { Logger } from 'pino';
import type { ApplicationLifecycle } from './application';

export function registerProcessHandlers(
  lifecycle: ApplicationLifecycle, logger: Logger, events: EventEmitter = process,
): () => void {
  const onSigterm = () => { void lifecycle.shutdown('SIGTERM'); };
  const onSigint = () => { void lifecycle.shutdown('SIGINT'); };
  const onException = (error: unknown) => {
    logger.fatal({ err: error }, 'Uncaught exception');
    void lifecycle.shutdown('uncaught-exception', 1);
  };
  const onRejection = (error: unknown) => {
    logger.fatal({ err: error }, 'Unhandled promise rejection');
    void lifecycle.shutdown('unhandled-rejection', 1);
  };
  events.on('SIGTERM', onSigterm);
  events.on('SIGINT', onSigint);
  events.on('uncaughtException', onException);
  events.on('unhandledRejection', onRejection);
  return () => {
    events.off('SIGTERM', onSigterm);
    events.off('SIGINT', onSigint);
    events.off('uncaughtException', onException);
    events.off('unhandledRejection', onRejection);
  };
}
