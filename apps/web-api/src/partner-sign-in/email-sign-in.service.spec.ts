jest.mock('../partner-sign-up/partner-sign-up.service', () => ({ PartnerSignUpService: class {} }));
jest.mock('../integration-keys/member-sign-in.service', () => ({ MemberSignInService: class {} }));

import { BadRequestException, HttpException } from '@nestjs/common';
import { EmailSignInService } from './email-sign-in.service';
import type { EmailCodesClient } from './email-codes.client';
import type { PartnerReadersService } from './partner-readers.service';
import type { MemberSignInService } from '../integration-keys/member-sign-in.service';

class MemoryCache {
  store = new Map<string, unknown>();
  get = jest.fn(async (key: string) => this.store.get(key));
  set = jest.fn(async (key: string, value: unknown) => {
    this.store.set(key, value);
  });
  del = jest.fn(async (key: string) => {
    this.store.delete(key);
  });
}

const member = { memberUid: 'member-1', name: 'Ada', email: 'ada@example.com', image: null, permissions: [] };

describe('EmailSignInService', () => {
  let codes: { send: jest.Mock; verify: jest.Mock };
  let readers: { findMember: jest.Mock; findOrCreateMember: jest.Mock };
  let signIn: { member: jest.Mock };
  let service: EmailSignInService;

  beforeEach(() => {
    codes = { send: jest.fn().mockResolvedValue('otp-token'), verify: jest.fn().mockResolvedValue('ada@example.com') };
    readers = { findMember: jest.fn().mockResolvedValue('member-1'), findOrCreateMember: jest.fn() };
    signIn = { member: jest.fn().mockResolvedValue(member) };
    service = new EmailSignInService(
      codes as unknown as EmailCodesClient,
      readers as unknown as PartnerReadersService,
      signIn as unknown as MemberSignInService,
      new MemoryCache() as never
    );
  });

  it('sends a code and returns its token', async () => {
    await expect(service.sendCode('ada@example.com')).resolves.toEqual({ token: 'otp-token' });
    expect(codes.send).toHaveBeenCalledWith('ada@example.com');
  });

  it('stops sending codes to one address after five in a window', async () => {
    for (let i = 0; i < 5; i++) await service.sendCode('ada@example.com');
    await expect(service.sendCode('ada@example.com')).rejects.toBeInstanceOf(HttpException);
    expect(codes.send).toHaveBeenCalledTimes(5);
    await expect(service.sendCode('bob@example.com')).resolves.toEqual({ token: 'otp-token' });
  });

  it('signs a member in with the right code', async () => {
    await expect(service.verifyCode({ partner: 'neuro-atlas', token: 't', code: '123456' })).resolves.toEqual({
      status: 'signed_in',
      member,
    });
    expect(codes.verify).toHaveBeenCalledWith('t', '123456');
    expect(readers.findOrCreateMember).not.toHaveBeenCalled();
  });

  it('asks for a name when the proved address has no account, then creates it', async () => {
    readers.findMember.mockResolvedValue(null);
    readers.findOrCreateMember.mockResolvedValue('member-2');

    const result = await service.verifyCode({ partner: 'neuro-atlas', token: 't', code: '123456' });
    expect(result).toMatchObject({ status: 'sign_up_required', email: 'ada@example.com' });

    const signUpToken = (result as { signUpToken: string }).signUpToken;
    await expect(service.completeSignUp({ signUpToken, name: 'Ada', agreed: true })).resolves.toEqual({
      status: 'signed_in',
      member,
    });
    expect(readers.findOrCreateMember).toHaveBeenCalledWith({
      partner: 'neuro-atlas',
      email: 'ada@example.com',
      name: 'Ada',
    });
    // The ticket works once.
    await expect(service.completeSignUp({ signUpToken, name: 'Ada', agreed: true })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('creates the account straight away when the reader filled in the sign-up form first', async () => {
    readers.findOrCreateMember.mockResolvedValue('member-2');
    await service.verifyCode({
      partner: 'neuro-atlas',
      token: 't',
      code: '123456',
      signUp: { name: 'Ada', agreed: true },
    });
    expect(readers.findOrCreateMember).toHaveBeenCalledWith({
      partner: 'neuro-atlas',
      email: 'ada@example.com',
      name: 'Ada',
    });
  });

  it('stops checking one code after five guesses', async () => {
    codes.verify.mockRejectedValue(new BadRequestException({ error: 'invalid_code' }));
    for (let i = 0; i < 5; i++) {
      await expect(service.verifyCode({ partner: 'neuro-atlas', token: 't', code: '000000' })).rejects.toBeInstanceOf(
        BadRequestException
      );
    }
    await expect(service.verifyCode({ partner: 'neuro-atlas', token: 't', code: '123456' })).rejects.toMatchObject({
      status: 429,
    });
    expect(codes.verify).toHaveBeenCalledTimes(5);
  });
});
