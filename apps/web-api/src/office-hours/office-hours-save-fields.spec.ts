jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn(), get: jest.fn() } }));
// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
// cheerio and open-graph-scraper load undici, which needs web globals the jest node environment lacks.
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import axios from 'axios';
import cookieParser from 'cookie-parser';
import request from 'supertest';
// Members first: the contract schemas import each other in a cycle.
import { MembersService } from '../members/members.service';
import { MemberFeedbacksService } from '../member-feedbacks/member-feedbacks.service';
import { MemberFollowUpsService } from '../member-follow-ups/member-follow-ups.service';
import { OfficeHoursController } from './office-hours.controller';
import { OfficeHoursService } from './office-hours.service';

// The office hours routes through the real controller and services; only the database client is a stand-in.

const MEMBER = { uid: 'member-1', email: 'ann@example.com' };
const FOLLOW_UP = {
  uid: 'follow-up-1',
  type: 'MEETING_SCHEDULED',
  interactionUid: 'interaction-1',
  interaction: { uid: 'interaction-1', type: 'SCHEDULE_MEETING' },
};

const prisma: any = {
  memberInteraction: {
    findMany: jest.fn(),
    create: jest.fn(async ({ data }) => ({ uid: 'interaction-new', ...data })),
  },
  memberFollowUp: {
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(async ({ where, data }) => ({ uid: where.uid, ...data })),
  },
  memberFeedback: { create: jest.fn(async ({ data }) => ({ uid: 'feedback-new', ...data })) },
  $transaction: jest.fn((run) => run(prisma)),
};
const adjustments = { bumpOnScheduleMeetingTx: jest.fn(), applyAdjustmentForFollowUpTx: jest.fn() };

/** What every "schedule a meeting" button sends (`createFollowUp` in the frontend). */
const INTERACTION_BODY = { data: {}, hasFollowUp: true, type: 'SCHEDULE_MEETING', targetMemberUid: 'member-2' };
const INTERACTION_SAVED = { ...INTERACTION_BODY, sourceMemberUid: 'member-1' };

/** What the rating form sends for a meeting that took place (`createFeedBack` in the frontend). */
const FEEDBACK_BODY = {
  data: {},
  type: 'MEETING_SCHEDULED_FEED_BACK',
  rating: 4,
  comments: ['Call quality issues', 'It was short'],
  response: 'POSITIVE',
};
const FEEDBACK_SAVED = {
  ...FEEDBACK_BODY,
  comments: ['IFR0009', 'It was short'],
  createdBy: 'member-1',
  followUpUid: 'follow-up-1',
};

const COMMON_EXTRA_KEYS: [string, unknown][] = [
  ['id', 9],
  ['uid', 'x'],
  ['createdAt', '2020-01-01T00:00:00.000Z'],
  ['updatedAt', '2020-01-01T00:00:00.000Z'],
  ['unknownField', 'x'],
];

/** Keys that an interaction body does not set, with a plain value for each. */
const INTERACTION_EXTRA_KEYS: [string, unknown][] = [
  ...COMMON_EXTRA_KEYS,
  ['sourceMemberUid', 'x'],
  ['sourceMember', { uid: 'x' }],
  ['targetMember', { uid: 'x' }],
  ['adjustments', { uid: 'x' }],
  ['interactionFollowUps', { uid: 'x' }],
];

/** Keys that a feedback body does not set, with a plain value for each. */
const FEEDBACK_EXTRA_KEYS: [string, unknown][] = [
  ...COMMON_EXTRA_KEYS,
  ['followUpUid', 'x'],
  ['createdBy', 'x'],
  ['followUp', { uid: 'x' }],
  ['creator', { uid: 'x' }],
];

describe('saving office hours interactions', () => {
  let app: INestApplication;
  const post = (path: string, body?: object) =>
    request(app.getHttpServer()).post(path).set('Authorization', 'Bearer t').send(body);
  const interact = (body: object) => post('/v1/members/member-1/interactions', body);
  const rate = (body: object) => post('/v1/members/member-1/follow-ups/follow-up-1/feedbacks', body);
  const interaction = () => prisma.memberInteraction.create.mock.calls[0][0].data;
  const feedback = () => prisma.memberFeedback.create.mock.calls[0][0].data;

  beforeAll(async () => {
    const members = Object.create(MembersService.prototype);
    members.findMemberByEmail = jest.fn(async () => MEMBER);
    const logger = { info: jest.fn(), error: jest.fn() } as never;
    const followUps = new MemberFollowUpsService(prisma, logger);
    const feedbacks = new MemberFeedbacksService(prisma, logger, followUps, adjustments as never);
    const service = new OfficeHoursService(
      prisma,
      logger,
      followUps,
      feedbacks,
      {} as never,
      members,
      adjustments as never,
      { record: jest.fn() } as never
    );
    @Module({
      controllers: [OfficeHoursController],
      providers: [
        { provide: MembersService, useValue: members },
        { provide: OfficeHoursService, useValue: service },
        { provide: MemberFollowUpsService, useValue: followUps },
        { provide: MemberFeedbacksService, useValue: feedbacks },
      ],
    })
    class OfficeHoursTestModule {}

    app = await NestFactory.create(OfficeHoursTestModule, { logger: false });
    app.use(cookieParser());
    // Bound to the address supertest connects to, so no other local process can answer on the port.
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.memberInteraction.findMany.mockResolvedValue([]);
    prisma.memberFollowUp.findMany.mockResolvedValue([FOLLOW_UP]);
    (axios.post as jest.Mock).mockResolvedValue({ data: { active: true, email: MEMBER.email } });
  });

  describe('an interaction', () => {
    it('is saved from the body the pages send, with its two follow-ups', async () => {
      await interact(INTERACTION_BODY).expect(201);
      expect(interaction()).toEqual(INTERACTION_SAVED);
      expect(prisma.memberFollowUp.create.mock.calls.map(([{ data }]) => [data.type, data.interactionUid])).toEqual([
        ['MEETING_INITIATED', 'interaction-new'],
        ['MEETING_SCHEDULED', 'interaction-new'],
      ]);
      expect(adjustments.bumpOnScheduleMeetingTx).toHaveBeenCalledTimes(1);
    });

    it('gets no follow-up without hasFollowUp', async () => {
      await interact({ type: 'SCHEDULE_MEETING', targetMemberUid: 'member-2' }).expect(201);
      expect(interaction()).toEqual({
        type: 'SCHEDULE_MEETING',
        targetMemberUid: 'member-2',
        sourceMemberUid: 'member-1',
      });
      expect(prisma.memberFollowUp.create).not.toHaveBeenCalled();
    });

    it.each([[{ a: { b: [1, null] } }], [[1, 'x']], ['x'], [5], [false]])('keeps data %j as it is', async (data) => {
      await interact({ ...INTERACTION_BODY, data }).expect(201);
      expect(interaction()).toEqual({ ...INTERACTION_SAVED, data });
    });

    it('saves null data as an empty column', async () => {
      await interact({ ...INTERACTION_BODY, data: null }).expect(201);
      expect(interaction()).toEqual({ ...INTERACTION_SAVED, data: undefined });
    });

    it('may have no target member', async () => {
      await interact({ ...INTERACTION_BODY, targetMemberUid: null }).expect(201);
      expect(interaction()).toEqual({ ...INTERACTION_SAVED, targetMemberUid: null });
    });

    it('with yourself answers 403', async () => {
      await interact({ ...INTERACTION_BODY, targetMemberUid: 'member-1' }).expect(403);
      expect(prisma.memberInteraction.create).not.toHaveBeenCalled();
    });

    it('looks for a repeat of the same source and target member only', async () => {
      await interact(INTERACTION_BODY).expect(201);
      expect(prisma.memberInteraction.findMany.mock.calls[0][0].where).toMatchObject({
        sourceMemberUid: 'member-1',
        targetMemberUid: 'member-2',
      });
    });

    it.each(INTERACTION_EXTRA_KEYS)('is saved without %s', async (field, value) => {
      await interact({ ...INTERACTION_BODY, [field]: value }).expect(201);
      expect(interaction()).toEqual(INTERACTION_SAVED);
    });

    it('is saved with its own fields only when the service is called directly', async () => {
      const body = { ...INTERACTION_BODY, ...Object.fromEntries(INTERACTION_EXTRA_KEYS) };
      await app.get(OfficeHoursService).createInteraction(body as never, MEMBER);
      expect(interaction()).toEqual(INTERACTION_SAVED);
    });

    it.each([
      ['type', undefined],
      ['type', 'OTHER'],
      ['targetMemberUid', { uid: 'x' }],
      ['hasFollowUp', 'yes'],
    ])('answers 400 for %s = %j and names the field', async (field, value) => {
      const response = await interact({ ...INTERACTION_BODY, [field]: value }).expect(400);
      expect(response.body.message).toContain(`Input validation failed: ${field}: `);
      expect(prisma.memberInteraction.findMany).not.toHaveBeenCalled();
      expect(prisma.memberInteraction.create).not.toHaveBeenCalled();
    });
  });

  describe('feedback', () => {
    it('is saved from the body the rating form sends', async () => {
      await rate(FEEDBACK_BODY).expect(201);
      expect(feedback()).toEqual(FEEDBACK_SAVED);
      expect(prisma.memberFollowUp.update).toHaveBeenCalledWith({
        where: { uid: 'follow-up-1' },
        data: { status: 'COMPLETED' },
      });
    });

    it('is saved from the "did you schedule" answers', async () => {
      const yes = { ...FEEDBACK_BODY, rating: 0, comments: [] };
      await rate(yes).expect(201);
      expect(feedback()).toEqual({ ...FEEDBACK_SAVED, ...yes });

      prisma.memberFeedback.create.mockClear();
      await rate({ ...yes, comments: ['Link is broken', 'My own reason'], response: 'NEGATIVE' }).expect(201);
      expect(feedback()).toEqual({
        ...FEEDBACK_SAVED,
        rating: 0,
        comments: ['IFR0001', 'My own reason'],
        response: 'NEGATIVE',
      });
    });

    it('keeps the comment "toString" as the text', async () => {
      await rate({ ...FEEDBACK_BODY, comments: ['toString'] }).expect(201);
      expect(feedback()).toEqual({ ...FEEDBACK_SAVED, comments: ['toString'] });
    });

    it('keeps the new date of a rescheduled meeting and adds a follow-up for it', async () => {
      const data = { scheduledAt: '2026-11-05 00:00:00.000' };
      await rate({ ...FEEDBACK_BODY, data, rating: 0, comments: ['Got rescheduled'], response: 'NEGATIVE' }).expect(
        201
      );
      expect(feedback()).toEqual({
        ...FEEDBACK_SAVED,
        data,
        rating: 0,
        comments: ['IFR0005'],
        response: 'NEGATIVE',
      });
      expect(prisma.memberFollowUp.create.mock.calls[0][0].data).toMatchObject({
        type: 'MEETING_RESCHEDULED',
        createdAt: new Date(data.scheduledAt),
      });
    });

    it('may have no rating, comments or data', async () => {
      await rate({ type: 'x', response: 'NEUTRAL', rating: null, comments: null, data: null }).expect(201);
      expect(feedback()).toEqual({
        type: 'x',
        response: 'NEUTRAL',
        rating: null,
        comments: [],
        createdBy: 'member-1',
        followUpUid: 'follow-up-1',
      });
    });

    it.each(FEEDBACK_EXTRA_KEYS)('is saved without %s', async (field, value) => {
      await rate({ ...FEEDBACK_BODY, [field]: value }).expect(201);
      expect(feedback()).toEqual(FEEDBACK_SAVED);
    });

    it('is saved with its own fields only when the service is called directly', async () => {
      const body = { ...FEEDBACK_BODY, ...Object.fromEntries(FEEDBACK_EXTRA_KEYS) };
      await app.get(OfficeHoursService).createInteractionFeedback(body as never, MEMBER, FOLLOW_UP);
      expect(feedback()).toEqual(FEEDBACK_SAVED);
    });

    it.each([
      ['type', { uid: 'x' }],
      ['response', 'OTHER'],
      ['rating', 'five'],
      ['rating', 4.5],
      ['comments', { uid: 'x' }],
      ['comments', [{ uid: 'x' }]],
    ])('answers 400 for %s = %j and names the field', async (field, value) => {
      const response = await rate({ ...FEEDBACK_BODY, [field]: value }).expect(400);
      expect(response.body.message).toContain(`Input validation failed: ${field}`);
      expect(prisma.memberFeedback.create).not.toHaveBeenCalled();
    });
  });

  describe('other office hours routes', () => {
    it('closes a follow-up and reads nothing from the body', async () => {
      await request(app.getHttpServer())
        .patch('/v1/members/member-1/interactions/interaction-1/follow-ups/follow-up-1')
        .set('Authorization', 'Bearer t')
        .send({ status: 'x', uid: 'x' })
        .expect(200);
      expect(prisma.memberFollowUp.update).toHaveBeenCalledWith({
        where: { uid: 'follow-up-1' },
        data: { status: 'CLOSED' },
      });
    });

    it('checks only the link of a check-link body', async () => {
      const check = jest.spyOn(app.get(OfficeHoursService), 'checkLink').mockResolvedValue('OK');
      const response = await post('/v1/office-hours/check-link', { link: 'https://example.com', uid: 'x' }).expect(201);
      expect(response.body).toEqual({ status: 'OK' });
      expect(check).toHaveBeenCalledWith('https://example.com');
      check.mockRestore();
    });

    it.each([[{}], [{ link: null }], [{ link: '' }], [undefined]])('answers NOT_FOUND for %j', async (body) => {
      const response = await post('/v1/office-hours/check-link', body).expect(201);
      expect(response.body).toEqual({ status: 'NOT_FOUND' });
    });

    it('answers 400 for a link that is not text', async () => {
      const response = await post('/v1/office-hours/check-link', { link: { uid: 'x' } }).expect(400);
      expect(response.body.message).toContain('Input validation failed: link: ');
    });
  });
});
