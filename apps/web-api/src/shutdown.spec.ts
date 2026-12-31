import { installGracefulShutdown, ShutdownProcess } from './shutdown';

describe('installGracefulShutdown', () => {
  const build = (close: jest.Mock) => {
    const handlers: Record<string, () => void> = {};
    const exit = jest.fn();
    const proc: ShutdownProcess = {
      on: jest.fn((event: string, listener: () => void) => {
        handlers[event] = listener;
        return undefined;
      }),
      exit: exit as unknown as (code?: number) => never,
    };
    installGracefulShutdown({ close } as any, proc);
    return { handlers, exit, on: proc.on as jest.Mock };
  };

  it('registers a handler for SIGTERM and SIGINT', () => {
    const { on } = build(jest.fn().mockResolvedValue(undefined));
    expect(on).toHaveBeenCalledWith('SIGTERM', expect.any(Function));
    expect(on).toHaveBeenCalledWith('SIGINT', expect.any(Function));
  });

  it('closes the app and exits with the number 0, not the signal name', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const { handlers, exit } = build(close);

    handlers['SIGTERM']();
    await new Promise((resolve) => setImmediate(resolve));

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(typeof exit.mock.calls[0][0]).toBe('number');
  });

  it('still exits with 0 when the app close rejects', async () => {
    const close = jest.fn().mockRejectedValue(new Error('close failed'));
    const { handlers, exit } = build(close);

    handlers['SIGINT']();
    await new Promise((resolve) => setImmediate(resolve));

    expect(exit).toHaveBeenCalledWith(0);
  });

  it('closes once when the signal arrives twice', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const { handlers, exit } = build(close);

    handlers['SIGTERM']();
    handlers['SIGTERM']();
    await new Promise((resolve) => setImmediate(resolve));

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
