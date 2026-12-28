import axios from 'axios';
import { Logger } from '@nestjs/common';
import { EmailOtpService } from './email-otp.service';

jest.mock('axios');

describe('EmailOtpService logging', () => {
  const OTP_TOKEN = 'otp-token-should-not-be-logged';
  const OTP_CODE = '123456';
  let logger: { info: jest.Mock; error: jest.Mock };
  let service: EmailOtpService;

  beforeEach(() => {
    logger = { info: jest.fn(), error: jest.fn() };
    const cache = { store: { get: jest.fn().mockResolvedValue('client-token'), set: jest.fn() } };
    const authApi = {
      post: jest.fn().mockResolvedValue({ data: { ok: true } }),
      interceptors: { response: { use: jest.fn() } },
    };
    (axios.create as jest.Mock).mockReturnValue(authApi);
    service = new EmailOtpService(cache as any, logger as any);
  });

  const loggedText = () => JSON.stringify([...logger.info.mock.calls, ...logger.error.mock.calls]);

  it('does not log the OTP token on resend', async () => {
    await service.resendEmailOtp(OTP_TOKEN);
    expect(logger.info).toHaveBeenCalledWith('Successfully resent email otp');
    expect(loggedText()).not.toContain(OTP_TOKEN);
  });

  it('does not log the OTP token or code on verify', async () => {
    await service.verifyEmailOtp(OTP_CODE, OTP_TOKEN);
    expect(logger.info).toHaveBeenCalledWith('Successfully validated email otp');
    expect(loggedText()).not.toContain(OTP_TOKEN);
    expect(loggedText()).not.toContain(OTP_CODE);
  });
});

describe('EmailOtpService per-email cap', () => {
  it('throws 429 on the 6th send for one email, case-insensitively', async () => {
    const mem = new Map<string, any>();
    const cache = {
      store: {
        get: jest.fn(async (k: string) => mem.get(k) ?? (k === 'authserviceClientToken' ? 'client-token' : undefined)),
        set: jest.fn(async (k: string, v: any) => void mem.set(k, v)),
      },
    };
    (axios.create as jest.Mock).mockReturnValue({
      post: jest.fn().mockResolvedValue({ data: { token: 't' } }),
      interceptors: { response: { use: jest.fn() } },
    });
    const service = new EmailOtpService(cache as any, { info: jest.fn(), error: jest.fn() } as any);
    for (let i = 0; i < 5; i++) await service.sendEmailOtp(i % 2 ? 'Jane@Example.com' : 'jane@example.com');
    await expect(service.sendEmailOtp('JANE@example.com')).rejects.toMatchObject({ status: 429 });
    await expect(service.resendEmailOtp('t')).rejects.toMatchObject({ status: 429 });
  });
});

describe('EmailOtpService while the cache is away (LAB-3803)', () => {
  const down = () =>
    Promise.reject(Object.assign(new Error("GET can't be processed. Stream not writeable."), { code: 'NR_CLOSED' }));
  let warn: jest.SpyInstance;
  let authApi: { post: jest.Mock; interceptors: { response: { use: jest.Mock } } };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AUTH_API_URL = 'https://auth.example';
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    authApi = {
      post: jest.fn().mockResolvedValue({ data: { ok: true } }),
      interceptors: { response: { use: jest.fn() } },
    };
    (axios.create as jest.Mock).mockReturnValue(authApi);
    (axios.post as jest.Mock).mockResolvedValue({ data: { access_token: 'fresh-client-token' } });
  });
  afterEach(() => warn.mockRestore());

  it('verifies with a new client token when the cached one cannot be read, and logs one line without the token', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const cache = { store: { get: jest.fn(down), set: jest.fn(down) } };
      const service = new EmailOtpService(cache as any, { info: jest.fn(), error: jest.fn() } as any);

      await service.verifyEmailOtp('123456', 'otp-token');
      await service.verifyEmailOtp('123456', 'otp-token');
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(axios.post).toHaveBeenCalledTimes(2);
      expect(authApi.post).toHaveBeenCalledWith('/mfa/otp/verify', expect.anything(), {
        headers: { Authorization: 'Bearer fresh-client-token' },
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/^Cache calls of "otp auth client token" fail/);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('fresh-client-token');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('a new token from the 401 retry is stored without an unhandled rejection when the cache fails', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const cache = { store: { get: jest.fn().mockResolvedValue('old-token'), set: jest.fn(down) } };
      const service = new EmailOtpService(cache as any, { info: jest.fn(), error: jest.fn() } as any);
      await service.verifyEmailOtp('123456', 'otp-token');
      const [, onError] = authApi.interceptors.response.use.mock.calls[0];
      await onError({ config: { headers: {} }, response: { status: 401 } });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(cache.store.set).toHaveBeenCalledWith('authserviceClientToken', 'fresh-client-token', { ttl: 3600 });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('refuses a send when the send limit cannot be read, and sends nothing', async () => {
    const cache = { store: { get: jest.fn(down), set: jest.fn() } };
    const service = new EmailOtpService(cache as any, { info: jest.fn(), error: jest.fn() } as any);
    await expect(service.sendEmailOtp('jane@example.com')).rejects.toThrow("can't be processed");
    expect(authApi.post).not.toHaveBeenCalled();
  });

  // A resend whose token is not found skips the send limit: a cache error must never read as "not found".
  it('refuses a resend when its token cannot be read, and sends nothing', async () => {
    const cache = {
      store: {
        get: jest.fn((key: string) => (key.startsWith('otp-token-email:') ? down() : Promise.resolve('client-token'))),
        set: jest.fn(),
      },
    };
    const service = new EmailOtpService(cache as any, { info: jest.fn(), error: jest.fn() } as any);
    await expect(service.resendEmailOtp('otp-token')).rejects.toThrow("can't be processed");
    expect(authApi.post).not.toHaveBeenCalled();
    expect(cache.store.set).not.toHaveBeenCalled();
  });
});
