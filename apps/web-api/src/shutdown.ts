import { INestApplication } from '@nestjs/common';

/** The parts of `process` this module touches, so a test can pass fakes. */
export type ShutdownProcess = {
  on: (event: string, listener: (...args: unknown[]) => void) => unknown;
  exit: (code?: number) => never;
};

/**
 * Close the Nest app and exit with the number 0 on SIGTERM/SIGINT.
 *
 * `@prisma/client` installs its own `process.once('SIGTERM', ...)` exit hook
 * that, when it is the last listener for the signal, calls `process.exit(code)`
 * with `code` set to the signal name ('SIGTERM'). `process.exit` rejects a
 * non-number with ERR_INVALID_ARG_TYPE, so the pod crashed on every stop instead
 * of exiting cleanly. Keeping our own persistent listener on the signal means
 * Prisma's hook never sees a listener count of 0, so it never makes that call,
 * and we exit with a proper numeric code.
 */
export function installGracefulShutdown(app: Pick<INestApplication, 'close'>, proc: ShutdownProcess = process): void {
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Exit 0 whether or not the close resolves: a stuck close must not hold the
    // pod open past its grace period, and the signal itself is a clean stop.
    Promise.resolve(app.close()).then(
      () => proc.exit(0),
      () => proc.exit(0)
    );
  };
  proc.on('SIGTERM', shutdown);
  proc.on('SIGINT', shutdown);
}
