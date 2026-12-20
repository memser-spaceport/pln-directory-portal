import axios from 'axios';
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
