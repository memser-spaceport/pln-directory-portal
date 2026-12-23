jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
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
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

// POST and PUT /v1/projects through the real controller and service; only the database client is a stand-in.

const MEMBER = { uid: 'member-1', email: 'member@example.com', teamMemberRoles: [{ teamUid: 'team-1' }] };

const prisma: any = {
  project: {
    create: jest.fn(async ({ data }) => ({ uid: 'project-new', ...data })),
    update: jest.fn(async ({ where, data }) => ({ ...data, uid: where.uid })),
    findUniqueOrThrow: jest.fn(async () => ({
      uid: 'project-1',
      createdBy: 'member-1',
      maintainingTeamUid: 'team-1',
      contributingTeams: [{ uid: 'team-2' }],
      projectFocusAreas: [],
    })),
  },
  focusAreaHierarchy: { findMany: jest.fn(async () => [{ subFocusAreaUid: 'focus-1', focusAreaUid: 'focus-parent' }]) },
  projectFocusArea: { findMany: jest.fn(async () => []), deleteMany: jest.fn() },
  $transaction: jest.fn((run) => run(prisma)),
};

/** The project's own columns in the form body, as they are stored. */
const OWN_COLUMNS = {
  name: 'Atlas',
  tagline: 'Maps',
  description: '<p>Open maps</p>',
  lookingForFunding: true,
  readMe: '# Atlas',
  maintainingTeamUid: 'team-1',
  tags: ['AI'],
  contactEmail: 'atlas@example.com',
  kpis: [{ key: 'Users', value: '10' }],
  logoUid: 'image-1',
  projectLinks: [{ name: 'Site', url: 'https://example.com' }],
};

/** What the project form sends on create (`formatToSave` in the frontend). */
const CREATE_BODY = {
  ...OWN_COLUMNS,
  contributingTeams: [{ uid: 'team-3', name: 'Team 3' }],
  contributions: [{ memberUid: 'member-2' }],
  focusAreas: [{ uid: 'focus-1', title: 'Maps' }],
};

const FOCUS_AREAS = {
  createMany: {
    data: [
      { focusAreaUid: 'focus-1', ancestorAreaUid: 'focus-parent' },
      { focusAreaUid: 'focus-1', ancestorAreaUid: 'focus-1' },
    ],
  },
};

const CREATED = {
  ...OWN_COLUMNS,
  createdBy: 'member-1',
  projectFocusAreas: FOCUS_AREAS,
  contributingTeams: { connect: [{ uid: 'team-3' }] },
  contributions: { create: [{ memberUid: 'member-2' }] },
};

const UPDATED = {
  ...OWN_COLUMNS,
  projectFocusAreas: FOCUS_AREAS,
  contributingTeams: { disconnect: [{ uid: 'team-2' }], connect: [{ uid: 'team-3' }] },
  contributions: { create: [{ memberUid: 'member-2' }], deleteMany: [] },
};

/** Keys that a create or update body does not set, with a plain value for each. */
const EXTRA_KEYS: [string, unknown][] = [
  ['creator', { uid: 'x' }],
  ['maintainingTeam', { uid: 'x' }],
  ['logo', { uid: 'x' }],
  ['asks', { uid: 'x' }],
  ['relatedQuestions', { uid: 'x' }],
  ['projectFocusAreas', { uid: 'x' }],
  ['id', 9],
  ['uid', 'x'],
  ['createdBy', 'x'],
  ['score', 9],
  ['isFeatured', true],
  ['isDeleted', true],
  ['status', 'INACTIVE'],
  ['createdAt', '2020-01-01T00:00:00.000Z'],
  ['updatedAt', '2020-01-01T00:00:00.000Z'],
  ['unknownField', 'x'],
];

/** The lists with more in each item than the uid a save reads. */
const DETAILED_LISTS = {
  contributingTeams: [{ uid: 'team-3', name: 'Team 3', shortDescription: 'x' }],
  contributions: [{ memberUid: 'member-2', description: 'x', member: { uid: 'x' } }],
  focusAreas: [{ uid: 'focus-1', title: 'Maps', description: 'x' }],
};

describe('saving a project', () => {
  let app: INestApplication;
  const create = (body: object) =>
    request(app.getHttpServer()).post('/v1/projects').set('Authorization', 'Bearer t').send(body);
  const update = (body: object) =>
    request(app.getHttpServer()).put('/v1/projects/project-1').set('Authorization', 'Bearer t').send(body);
  const created = () => prisma.project.create.mock.calls[0][0].data;
  const updated = () => prisma.project.update.mock.calls[0][0].data;

  beforeAll(async () => {
    const members = Object.create(MembersService.prototype);
    members.findMemberByEmail = jest.fn(async () => MEMBER);
    const service = new ProjectsService(
      prisma,
      members,
      { error: jest.fn() } as never,
      { reset: jest.fn() } as never,
      {} as never,
      { triggerHuskyRevalidation: jest.fn() } as never
    );
    @Module({ controllers: [ProjectsController], providers: [{ provide: ProjectsService, useValue: service }] })
    class ProjectsTestModule {}

    app = await NestFactory.create(ProjectsTestModule, { logger: false });
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (axios.post as jest.Mock).mockResolvedValue({ data: { active: true, email: MEMBER.email } });
  });

  describe('normal saves', () => {
    it('creates a project from the form body', async () => {
      await create(CREATE_BODY).expect(201);
      expect(created()).toEqual(CREATED);
    });

    it('updates a project from the form body', async () => {
      await update(CREATE_BODY).expect(200);
      expect(prisma.project.update.mock.calls[0][0].where).toEqual({ uid: 'project-1' });
      expect(updated()).toEqual(UPDATED);
    });

    it('keeps osoProjectName and cleared values', async () => {
      const cleared = { osoProjectName: 'atlas', contactEmail: null, logoUid: null, readMe: null, tags: [] };
      await update({ ...CREATE_BODY, ...cleared }).expect(200);
      expect(updated()).toEqual({ ...UPDATED, ...cleared });
    });

    it('stores the contact email in lower case', async () => {
      await create({ ...CREATE_BODY, contactEmail: 'Atlas@Example.COM' }).expect(201);
      expect(created()).toEqual(CREATED);

      await update({ ...CREATE_BODY, contactEmail: 'Atlas@Example.COM' }).expect(200);
      expect(updated()).toEqual(UPDATED);
    });

    it('saves an empty contact email as null', async () => {
      await create({ ...CREATE_BODY, contactEmail: '' }).expect(201);
      expect(created()).toEqual({ ...CREATED, contactEmail: null });

      await update({ ...CREATE_BODY, contactEmail: '' }).expect(200);
      expect(updated()).toEqual({ ...UPDATED, contactEmail: null });
    });

    it('creates no contribution for an item without a member or marked as deleted', async () => {
      const contributions = [
        { memberUid: 'member-2' },
        { uid: 'contribution-3' },
        { memberUid: 'member-3', isDeleted: true },
      ];
      await create({ ...CREATE_BODY, contributions }).expect(201);
      expect(created()).toEqual(CREATED);
    });

    it('creates no empty contribution when the service is called directly', async () => {
      const contributions = [{}, { memberUid: 'member-2' }, { memberUid: 'member-3', isDeleted: true }];
      await app.get(ProjectsService).createProject({ ...CREATE_BODY, contributions } as never, MEMBER.email);
      expect(created().contributions).toEqual(CREATED.contributions);
    });

    it('leaves fields that are not in an update alone', async () => {
      await update({ description: 'New text', contributingTeams: [{ uid: 'team-2' }], focusAreas: [] }).expect(200);
      expect(updated()).toEqual({
        description: 'New text',
        projectFocusAreas: {},
        contributingTeams: { disconnect: [{ uid: 'team-2' }], connect: [{ uid: 'team-2' }] },
        contributions: { create: [], deleteMany: [] },
      });
    });

    it('takes uids without the names and titles next to them', async () => {
      await create({ ...CREATE_BODY, contributingTeams: [{ uid: 'team-3' }], focusAreas: [{ uid: 'focus-1' }] }).expect(
        201
      );
      expect(created()).toEqual(CREATED);
    });

    it('adds new contributors, removes the marked ones and keeps the rest', async () => {
      await update({
        ...CREATE_BODY,
        contributions: [
          { memberUid: 'member-3', uid: 'contribution-3', isDeleted: true },
          { memberUid: 'member-4', uid: 'contribution-4' },
          { memberUid: 'member-2' },
        ],
      }).expect(200);
      expect(updated().contributions).toEqual({
        create: [{ memberUid: 'member-2' }],
        deleteMany: [{ uid: 'contribution-3' }],
      });
    });

    it('removes no contribution when a marked one has no uid', async () => {
      await update({ ...CREATE_BODY, contributions: [{ memberUid: 'member-3', isDeleted: true }] }).expect(200);
      expect(updated().contributions).toEqual({ create: [], deleteMany: [] });
    });
  });

  describe('fields outside the project itself', () => {
    it.each(EXTRA_KEYS)('leaves out %s', async (field, value) => {
      await create({ ...CREATE_BODY, [field]: value }).expect(201);
      expect(created()).toEqual(CREATED);

      await update({ ...CREATE_BODY, [field]: value }).expect(200);
      expect(updated()).toEqual(UPDATED);
    });

    it('reads only uids from the lists', async () => {
      await create({ ...CREATE_BODY, ...DETAILED_LISTS }).expect(201);
      expect(created()).toEqual(CREATED);

      await update({ ...CREATE_BODY, ...DETAILED_LISTS }).expect(200);
      expect(updated()).toEqual(UPDATED);
    });

    it('saves only own fields when the service is called directly', async () => {
      const service = app.get(ProjectsService);
      const extra = Object.fromEntries(EXTRA_KEYS);
      await service.createProject({ ...CREATE_BODY, ...DETAILED_LISTS, ...extra } as never, MEMBER.email);
      expect(created()).toEqual(CREATED);

      await service.updateProjectByUid(
        'project-1',
        { ...CREATE_BODY, ...DETAILED_LISTS, ...extra } as never,
        MEMBER.email
      );
      expect(updated()).toEqual(UPDATED);
    });
  });

  describe('values of the wrong type', () => {
    it.each([
      ['name', 5],
      ['name', { uid: 'x' }],
      ['maintainingTeamUid', { uid: 'x' }],
      ['tags', 'AI'],
      ['contributingTeams', { uid: 'x' }],
      ['contributions', [{ description: 'x' }]],
    ])('answers 400 for %s = %j and names the field', async (field, value) => {
      const responses = [
        await create({ ...CREATE_BODY, [field]: value }),
        await update({ ...CREATE_BODY, [field]: value }),
      ];
      for (const response of responses) {
        expect(response.status).toBe(400);
        expect(response.body.message).toContain(`${field}`);
      }
      expect(prisma.project.create).not.toHaveBeenCalled();
      expect(prisma.project.update).not.toHaveBeenCalled();
    });

    it('answers 400 for a create without a required field', async () => {
      const response = await create({ ...CREATE_BODY, name: undefined }).expect(400);
      expect(response.body.message).toBe('Input validation failed: name: Required');
    });

    it.each([
      ['contactEmail', 'not an email'],
      ['kpis', [{ key: 'Users', value: 10 }]],
      ['projectLinks', [{ url: 'https://example.com' }]],
    ])('leaves a stored %s that does not match out of the save', async (field, value) => {
      await update({ ...CREATE_BODY, [field]: value }).expect(200);
      expect(updated()).toEqual({ ...UPDATED, [field]: undefined });
    });
  });
});
