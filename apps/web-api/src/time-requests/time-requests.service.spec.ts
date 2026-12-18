jest.mock('../push-notifications/push-notifications.service', () => ({
  PushNotificationsService: class PushNotificationsService {},
}));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({
  AccessControlV2Service: class AccessControlV2Service {},
}));
jest.mock('../utils/aws/aws.service', () => ({ AwsService: class AwsService {} }));

import {
  ArgumentMetadata,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ZodValidationPipe } from 'nestjs-zod';
import { CreateTimeRequestDto } from 'libs/contracts/src/schema';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { TimeRequestsService } from './time-requests.service';

type MemberRow = {
  uid: string;
  name: string;
  email: string | null;
  role: string | null;
  officeHours: string | null;
  accessLevel: string | null;
  deletedAt: Date | null;
  teamMemberRoles: { mainTeam: boolean; team: { name: string } }[];
};

const REQUESTER_EMAIL = 'ada@example.com';

describe('TimeRequestsService', () => {
  let members: MemberRow[];
  let permissions: Set<string>;
  let service: TimeRequestsService;
  let errorLog: jest.SpyInstance;

  const timeRequestCreate = jest.fn(async () => ({ uid: 'time-request-1' }));
  const sendHtmlEmail = jest.fn();
  const createNotification = jest.fn();
  const hasPermission = jest.fn(async (memberUid: string, code: string) => ({
    memberUid,
    permissionCode: code,
    allowed: permissions.has(`${memberUid}:${code}`),
  }));

  const findMember = jest.fn(async ({ where }: { where: { email?: string; uid?: string; deletedAt: null } }) => {
    const match = members.find(
      (member) => member.deletedAt === null && (where.email ? member.email === where.email : member.uid === where.uid)
    );
    return match ?? null;
  });

  const prisma = {
    member: { findFirst: findMember },
    timeRequest: { create: timeRequestCreate },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.WEB_UI_BASE_URL = 'https://directory.example';
    process.env.SES_SOURCE_EMAIL = 'noreply@example.com';
    members = [
      member({
        uid: 'requester',
        name: 'Ada Lovelace',
        email: REQUESTER_EMAIL,
        role: 'Engineer',
        teamMemberRoles: [
          { mainTeam: false, team: { name: 'Side Team' } },
          { mainTeam: true, team: { name: 'Analytical Engines' } },
        ],
      }),
      member({ uid: 'target', name: 'Grace Hopper', email: 'grace@example.com' }),
    ];
    permissions = new Set(['requester:oh.demand.write']);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    service = new TimeRequestsService(
      prisma as unknown as PrismaService,
      { hasPermission } as unknown as AccessControlV2Service,
      { sendHtmlEmail } as unknown as AwsService,
      { create: createNotification } as unknown as PushNotificationsService
    );
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  it('stores one request, sends one email and one notification to the target', async () => {
    const result = await service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Hi <b>Grace</b>' });

    expect(result).toEqual({ uid: 'time-request-1' });
    expect(timeRequestCreate).toHaveBeenCalledTimes(1);
    expect(timeRequestCreate).toHaveBeenCalledWith({
      data: { requesterUid: 'requester', targetMemberUid: 'target', message: 'Hi <b>Grace</b>' },
      select: { uid: true },
    });
    expect(hasPermission).toHaveBeenCalledWith('requester', 'oh.demand.write');

    expect(sendHtmlEmail).toHaveBeenCalledTimes(1);
    const email = sendHtmlEmail.mock.calls[0][0];
    expect(email.to).toEqual(['grace@example.com']);
    expect(email.replyTo).toBe(REQUESTER_EMAIL);
    expect(email.from).toBe('"Protocol Labs - Member Services" <noreply@example.com>');
    expect(email.subject).toBe('Ada Lovelace would like time with you');
    expect(email.html).toContain('Ada Lovelace asked for a conversation with you. Ada couldn’t book a time');
    expect(email.html).toContain('Engineer · Analytical Engines');
    expect(email.html).toContain('>AL<');
    expect(email.html).toContain('Reply to Ada');
    expect(email.html).toContain(`mailto:${REQUESTER_EMAIL}`);
    expect(email.html).toContain('https://directory.example/?dialog=contactSupport');
    expect(email.html).toContain('Hi &lt;b&gt;Grace&lt;/b&gt;');
    expect(email.html).not.toContain('<b>Grace</b>');
    expect(email.html).toContain('https://directory.example/members/requester');
    expect(email.html).toContain('https://directory.example/members/target');
    expect(email.text).toContain('Ada Lovelace (Engineer · Analytical Engines)');

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'OFFICE_HOURS_REQUEST',
        title: 'Ada Lovelace would like time with you',
        description: 'Hi <b>Grace</b>',
        link: '/members/requester',
        recipientUid: 'target',
        isPublic: false,
      })
    );
  });

  it('omits the role and team line from the email when the requester has neither', async () => {
    members[0] = member({ uid: 'requester', name: 'Ada Lovelace', email: REQUESTER_EMAIL });

    await service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Hello' });

    const { html, text } = sendHtmlEmail.mock.calls[0][0];
    expect(html).not.toContain(' · ');
    expect(text).toContain('\nAda Lovelace\n> Hello');
  });

  it('allows repeat requests, one email and one notification each', async () => {
    await service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'One' });
    await service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Two' });

    expect(timeRequestCreate).toHaveBeenCalledTimes(2);
    expect(sendHtmlEmail).toHaveBeenCalledTimes(2);
    expect(createNotification).toHaveBeenCalledTimes(2);
  });

  it('rejects a request to yourself with 400', async () => {
    await expect(
      service.create(REQUESTER_EMAIL, { targetMemberUid: 'requester', message: 'Hello' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expectNoSideEffects();
  });

  it('rejects a requester without oh.demand.write with 403', async () => {
    permissions.clear();

    await expect(
      service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Hello' })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expectNoSideEffects();
  });

  it('rejects a session without an email with 401', async () => {
    await expect(service.create(undefined, { targetMemberUid: 'target', message: 'Hello' })).rejects.toBeInstanceOf(
      UnauthorizedException
    );
    expectNoSideEffects();
  });

  it.each([
    ['missing', 'nobody', () => undefined],
    ['deleted', 'target', () => (members[1].deletedAt = new Date())],
    ['rejected', 'target', () => (members[1].accessLevel = 'Rejected')],
    ['unverified (L0)', 'target', () => (members[1].accessLevel = 'L0')],
  ])('rejects a %s target with 404', async (_label, targetMemberUid, arrange) => {
    arrange();

    await expect(service.create(REQUESTER_EMAIL, { targetMemberUid, message: 'Hello' })).rejects.toBeInstanceOf(
      NotFoundException
    );
    expectNoSideEffects();
  });

  it('rejects a target with an office hours link with 409', async () => {
    members[1].officeHours = 'https://calendly.com/grace';

    await expect(
      service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Hello' })
    ).rejects.toBeInstanceOf(ConflictException);
    expectNoSideEffects();
  });

  it('still succeeds and logs when the email fails', async () => {
    sendHtmlEmail.mockRejectedValueOnce(new Error('SES down'));

    const result = await service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Hello' });

    expect(result).toEqual({ uid: 'time-request-1' });
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('SES down'));
  });

  it('still succeeds and logs when the notification fails', async () => {
    createNotification.mockRejectedValueOnce(new Error('db down'));

    const result = await service.create(REQUESTER_EMAIL, { targetMemberUid: 'target', message: 'Hello' });

    expect(result).toEqual({ uid: 'time-request-1' });
    expect(sendHtmlEmail).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('db down'));
  });

  function expectNoSideEffects() {
    expect(timeRequestCreate).not.toHaveBeenCalled();
    expect(sendHtmlEmail).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
  }
});

describe('CreateTimeRequestDto validation', () => {
  const pipe = new ZodValidationPipe();
  const metadata: ArgumentMetadata = { type: 'body', metatype: CreateTimeRequestDto };

  it('trims the message', () => {
    expect(pipe.transform({ targetMemberUid: 'target', message: '  Hello  ' }, metadata)).toEqual({
      targetMemberUid: 'target',
      message: 'Hello',
    });
  });

  it('accepts a 1000-character message', () => {
    expect(() => pipe.transform({ targetMemberUid: 'target', message: 'a'.repeat(1000) }, metadata)).not.toThrow();
  });

  it.each([
    ['an empty message', { targetMemberUid: 'target', message: '   ' }],
    ['a 1001-character message', { targetMemberUid: 'target', message: 'a'.repeat(1001) }],
    ['a missing target', { message: 'Hello' }],
  ])('rejects %s with 400', (_label, body) => {
    expect(() => pipe.transform(body, metadata)).toThrow(BadRequestException);
  });
});

function member(overrides: Partial<MemberRow> & Pick<MemberRow, 'uid' | 'name'>): MemberRow {
  return {
    email: null,
    role: null,
    officeHours: null,
    accessLevel: 'L4',
    deletedAt: null,
    teamMemberRoles: [],
    ...overrides,
  };
}
