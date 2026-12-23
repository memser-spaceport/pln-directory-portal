import { Logger } from '@nestjs/common';

/**
 * Logs at the level `info`. The app runs on a plain winston logger, whose `log` takes the level first: `logger.log(text)`
 * there is an "Unknown logger level" and not a log line (LAB-3740). `warn` and `error` are not affected.
 */
export function logInfo(logger: Logger, message: string): void {
  logger.log('info', message);
}
