jest.mock('../members/members.service', () => ({
  MembersService: class MembersService {},
}));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { NEURO_ATLAS_READER_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import type { MembersService } from '../members/members.service';
import type { PrismaService } from '../shared/prisma.service';
import type { MemberSignUpNotificationsService } from '../member-sign-up-notifications/member-sign-up-notifications.service';
import { PartnerSignUpSchema } from './partner-sign-up.constants';
import { PartnerSignUpService } from './partner-sign-up.service';

describe('PartnerSignUpService', () => {
  let service: PartnerSignUpService;
  let membersService: { createMemberAndAttach: jest.Mock };
  let prisma: { policy: { findUnique: jest.Mock }; policyAssignment: { upsert: jest.Mock } };
  let notifications: { notifySignUp: jest.Mock };

  const reader = { partner: 'neuro-atlas' as const, name: 'Ada', email: 'ada@example.com', agreed: true as const };

  beforeEach(() => {
    membersService = { createMemberAndAttach: jest.fn().mockResolvedValue({ uid: 'member-1' }) };
    prisma = {
      policy: { findUnique: jest.fn().mockResolvedValue({ uid: 'policy-atlas' }) },
      policyAssignment: { upsert: jest.fn().mockResolvedValue({ uid: 'assignment-1' }) },
    };
    notifications = { notifySignUp: jest.fn().mockResolvedValue(undefined) };
    service = new PartnerSignUpService(
      membersService as unknown as MembersService,
      prisma as unknown as PrismaService,
      notifications as unknown as MemberSignUpNotificationsService
    );
  });

  it('creates the member with the partner as sign-up source and no team', async () => {
    await expect(service.signUp(reader)).resolves.toEqual({ uid: 'member-1' });

    expect(membersService.createMemberAndAttach).toHaveBeenCalledWith(
      { name: 'Ada', email: 'ada@example.com', isUserConsent: true, signUpSource: 'neuro-atlas' },
      { requestorEmail: 'ada@example.com' }
    );
  });

  it('gives the new member the Neuro Atlas Reader policy before the sign-up is announced', async () => {
    await service.signUp(reader);

    expect(prisma.policy.findUnique).toHaveBeenCalledWith({
      where: { code: NEURO_ATLAS_READER_POLICY_CODE },
      select: { uid: true },
    });
    expect(prisma.policyAssignment.upsert).toHaveBeenCalledWith({
      where: { memberUid_policyUid: { memberUid: 'member-1', policyUid: 'policy-atlas' } },
      update: {},
      create: { memberUid: 'member-1', policyUid: 'policy-atlas' },
    });
    expect(prisma.policyAssignment.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      notifications.notifySignUp.mock.invocationCallOrder[0]
    );
  });

  it('assigns nothing when the email already has an account', async () => {
    membersService.createMemberAndAttach.mockRejectedValue(new ConflictException('Member already exists'));

    await expect(service.signUp(reader)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.policyAssignment.upsert).not.toHaveBeenCalled();
    expect(notifications.notifySignUp).not.toHaveBeenCalled();
  });

  it('fails when the policy is missing', async () => {
    prisma.policy.findUnique.mockResolvedValue(null);

    await expect(service.signUp(reader)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.policyAssignment.upsert).not.toHaveBeenCalled();
  });
});

describe('PartnerSignUpSchema', () => {
  it('trims the name and lowercases the email', () => {
    expect(
      PartnerSignUpSchema.parse({ partner: 'neuro-atlas', name: ' Ada ', email: ' Ada@Example.com ', agreed: true })
    ).toEqual({
      partner: 'neuro-atlas',
      agreed: true,
      name: 'Ada',
      email: 'ada@example.com',
    });
  });

  it.each([
    ['an unknown partner', { partner: 'someone-else', name: 'Ada', email: 'ada@example.com', agreed: true }],
    ['an empty name', { partner: 'neuro-atlas', name: '  ', email: 'ada@example.com', agreed: true }],
    ['a bad email', { partner: 'neuro-atlas', name: 'Ada', email: 'ada', agreed: true }],
    ['no consent', { partner: 'neuro-atlas', name: 'Ada', email: 'ada@example.com' }],
  ])('refuses %s', (_name, body) => {
    expect(PartnerSignUpSchema.safeParse(body).success).toBe(false);
  });
});
