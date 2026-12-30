// The real controller, services and emails over the databases of the Team Admin specs.
jest.mock('../guards/user-token-validation.guard', () => {
  const { UnauthorizedException } = jest.requireActual('@nestjs/common');
  return {
    UserTokenValidation: class {
      canActivate(context: any) {
        const req = context.switchToHttp().getRequest();
        if (!req.headers['x-test-user']) throw new UnauthorizedException();
        req.userEmail = `${req.headers['x-test-user']}@example.com`;
        return true;
      }
    },
  };
});

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { LogException } from '../filters/log-exception.filter';
import {
  DATABASES,
  PEOPLE,
  POSTGRES,
  rolesOf,
  rolesService,
  seed,
  testDatabaseUrl,
} from '../team-roles/fixtures/team-roles-harness';
import { TeamRolesService } from '../team-roles/team-roles.service';
import { TeamAdminRequestsController } from './team-admin-requests.controller';
import { TeamAdminRequestsService } from './team-admin-requests.service';

jest.spyOn(console, 'log').mockImplementation(() => undefined);

const BASE = '/v1/teams/team-1/admin-requests';
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

function harness(open: () => { prisma: any; close: () => Promise<void> }) {
  const run = {} as {
    prisma: any;
    roles: TeamRolesService;
    app: INestApplication;
    sent: jest.Mock;
    close: () => Promise<void>;
  };
  beforeAll(async () => {
    const db = open();
    run.prisma = db.prisma;
    run.close = db.close;
    run.sent = jest.fn();
    const { roles, emails } = rolesService(db.prisma, (email) => run.sent(email));
    run.roles = roles;
    @Module({
      controllers: [TeamAdminRequestsController],
      providers: [
        { provide: TeamAdminRequestsService, useValue: new TeamAdminRequestsService(db.prisma, roles, emails) },
      ],
    })
    class RequestsTestModule {}
    run.app = await NestFactory.create(RequestsTestModule, { logger: false });
    run.app.useGlobalFilters(new LogException());
    await run.app.listen(0);
  });
  beforeEach(async () => {
    process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED = 'True';
    process.env.WEB_UI_BASE_URL = 'https://web.example.com';
    await settle();
    await seed(run.prisma);
    run.sent.mockReset();
  });
  afterAll(async () => {
    delete process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED;
    await run.app?.close();
    await run.close?.();
  });

  const http = () => request(run.app.getHttpServer());
  const get = (who: string, path = '') => http().get(`${BASE}${path}`).set('x-test-user', who);
  const ask = (who: string, team = 'team-1') =>
    http().post(`/v1/teams/${team}/admin-requests`).set('x-test-user', who).send({});
  const decide = (who: string, uid: string, decision = 'approve') =>
    http().post(`${BASE}/${uid}/decision`).set('x-test-user', who).send({ decision });
  const row = (uid: string) => run.prisma.teamAdminRequest.findUnique({ where: { uid } });
  const asked = async (who = 'member'): Promise<string> => {
    const uid = (await ask(who).expect(201)).body.request.uid;
    await settle();
    run.sent.mockReset();
    return uid;
  };
  const recipients = () => run.sent.mock.calls.flatMap(([email]) => email.to).sort();
  /** Takes marks from everyone on the team: the leads', the Team Admins', or both. */
  const without = (...marks: ('teamLead' | 'teamAdmin')[]) =>
    run.prisma.teamMemberRole.updateMany({
      where: { teamUid: 'team-1' },
      data: Object.fromEntries(marks.map((mark) => [mark, false])),
    });
  const noReviewers = () => without('teamLead', 'teamAdmin');
  const setRole = (memberUid: string, data: Record<string, unknown>) =>
    run.prisma.teamMemberRole.updateMany({ where: { teamUid: 'team-1', memberUid }, data });
  const change = async (actor: string, sent: Record<string, unknown>) => {
    const approved = await run.prisma.$transaction(async (tx: any) =>
      run.roles.applyRoleChanges(
        tx,
        await run.roles.planRoleChanges({
          tx,
          teamUid: 'team-1',
          actor: { uid: actor, isDirectoryAdmin: actor === 'staff' },
          changes: [sent as any],
        })
      )
    );
    run.roles.announceApproved(approved);
  };
  return { run, get, ask, decide, row, asked, recipients, without, noReviewers, setRole, change };
}

describe.each(DATABASES)('Team Admin requests, $name (LAB-3815)', ({ open }) => {
  const { run, get, ask, decide, row, asked, recipients, without, noReviewers, setRole, change } = harness(open);

  describe('asking', () => {
    it('stores one open request, changes no role and emails each lead and Team Admin', async () => {
      const { body } = await ask('member').expect(201);
      expect(body).toMatchObject({
        canRequest: false,
        reason: 'ALREADY_ASKED',
        nextRequestAt: null,
        reviewedBy: 'TEAM_LEADS',
        reviewers: [
          { uid: 'lead', name: 'lead', role: 'lead' },
          { uid: 'lead2', name: 'lead2', role: 'lead' },
          { uid: 'admin', name: 'admin', role: 'admin' },
          { uid: 'admin2', name: 'admin2', role: 'admin' },
        ],
        request: { status: 'OPEN', decidedAt: null },
      });
      await settle();
      expect((await rolesOf(run.prisma)).member).toBe('member');
      const reasons = Object.fromEntries(
        run.sent.mock.calls.map(([{ to, text }]) => [to.join(), text.match(/because you are (.*)\./)?.[1]])
      );
      expect(reasons).toEqual({
        'lead@example.com': 'a team lead of Acme',
        'lead2@example.com': 'a team lead of Acme',
        'admin@example.com': 'a team admin of Acme',
        'admin2@example.com': 'a team admin of Acme',
      });
      expect(run.sent).toHaveBeenCalledTimes(4);
      expect(run.sent.mock.calls[0][0].text).toContain(`/teams/team-1?accessRequest=${body.request.uid}`);
    });

    it.each([
      ['lead', 409, 'ALREADY_EDITS'],
      ['admin', 409, 'ALREADY_EDITS'],
      ['staff', 409, 'ALREADY_EDITS'],
      ['ended', 403, 'NOT_ON_TEAM'],
      ['other-lead', 403, 'NOT_ON_TEAM'],
      ['new', 403, 'NOT_ON_TEAM'],
    ])('%s is refused with %s %s', async (who, status, reason) => {
      expect((await ask(who).expect(status)).body.reason).toBe(reason);
      expect((await get(who, '/mine').expect(200)).body).toMatchObject({ canRequest: false, reason, request: null });
      await settle();
      expect(await run.prisma.teamAdminRequest.count()).toBe(0);
      expect(run.sent).not.toHaveBeenCalled();
    });

    it.each(['PENDING', 'REJECTED'])('a member with approval %s is refused', async (state) => {
      await run.prisma.memberApproval.updateMany({ where: { memberUid: 'member' }, data: { state } });
      expect((await ask('member').expect(403)).body.reason).toBe('NOT_APPROVED');
    });

    it('a second open request is refused', async () => {
      await asked();
      expect((await ask('member').expect(409)).body.reason).toBe('ALREADY_ASKED');
      expect(await run.prisma.teamAdminRequest.count()).toBe(1);
    });

    it('waits 24 hours after a decline, then may ask again', async () => {
      const uid = await asked();
      await decide('lead', uid, 'decline').expect(200);
      expect((await ask('member').expect(429)).body.reason).toBe('TOO_SOON');
      const { nextRequestAt } = (await get('member', '/mine')).body;
      const { decidedAt } = await row(uid);
      expect(new Date(nextRequestAt).getTime() - decidedAt.getTime()).toBe(24 * HOUR);
      await run.prisma.teamAdminRequest.updateMany({ data: { decidedAt: ago(24.1), createdAt: ago(25) } });
      await ask('member').expect(201);
    });

    it('allows 5 requests in 24 hours over all teams', async () => {
      const rows = (hours: number) =>
        [1, 2, 3, 4, 5].map((n) => ({
          teamUid: 'team-2',
          memberUid: 'member',
          status: 'APPROVED',
          createdAt: ago(hours - n),
        }));
      await run.prisma.teamAdminRequest.createMany({ data: rows(24) });
      expect((await ask('member').expect(429)).body.reason).toBe('TOO_SOON');
      await ask('member2').expect(201);
      await run.prisma.teamAdminRequest.updateMany({
        where: { memberUid: 'member', createdAt: { lt: ago(22.5) } },
        data: { createdAt: ago(25) },
      });
      await ask('member').expect(201);
    });

    it('waits 24 hours from asking when the request was closed', async () => {
      const uid = await asked();
      await run.prisma.teamAdminRequest.updateMany({ where: { uid }, data: { status: 'CLOSED' } });
      expect((await ask('member').expect(429)).body.reason).toBe('TOO_SOON');
      await run.prisma.teamAdminRequest.updateMany({ data: { createdAt: ago(25) } });
      await ask('member').expect(201);
      expect((await row(uid)).status).toBe('CLOSED');
    });

    it.each([
      ['new', []],
      ['ended', []],
      ['member', ['lead', 'lead2', 'admin', 'admin2']],
    ])('%s sees the reviewers %j', async (who, expected) => {
      const { reviewers } = (await get(who, '/mine').expect(200)).body;
      expect(reviewers.map(({ uid }) => uid)).toEqual(expected);
    });

    it('with no lead and no Team Admin, mails only a Directory Admin who is a person and not deleted', async () => {
      await noReviewers();
      const memory = !run.prisma.$executeRawUnsafe;
      for (const [uid, extra] of [
        ['gone', { deletedAt: ago(1) }],
        ['robot', { isServiceAccount: true }],
      ] as const) {
        await run.prisma.member.create({
          data: {
            uid,
            name: uid,
            email: `${uid}@example.com`,
            ...extra,
            ...(memory
              ? { memberPermissionsV2: [{ permission: { code: 'directory.admin.full' } }] }
              : { memberRoles: { connect: { name: 'DIRECTORYADMIN' } } }),
          },
        });
      }
      const uid = (await ask('member').expect(201)).body.request.uid;
      await settle();
      expect(recipients()).toEqual(['staff@example.com']);
      await decide('gone', uid).expect(403);
    });
  });

  describe('reviewing', () => {
    it.each(PEOPLE)('%s: only a lead or a Team Admin of the team sees and decides', async (who) => {
      const uid = await asked();
      const status = ['lead', 'lead2', 'admin', 'admin2'].includes(who) ? 200 : 403;
      expect((await get(who)).status).toBe(status);
      expect((await get(who, `/${uid}`)).status).toBe(status);
      expect((await decide(who, uid)).status).toBe(status);
      expect((await rolesOf(run.prisma)).member).toBe(status === 200 ? 'admin' : 'member');
      expect((await row(uid)).status).toBe(status === 200 ? 'APPROVED' : 'OPEN');
      await settle();
      expect(recipients()).toEqual(status === 200 ? ['member@example.com'] : []);
    });

    it.each(PEOPLE)('%s: with no lead, only a Team Admin sees and decides', async (who) => {
      await without('teamLead');
      const { body } = await ask('member').expect(201);
      expect(body).toMatchObject({ reviewedBy: 'TEAM_LEADS', reviewers: [{ role: 'admin' }, { role: 'admin' }] });
      await settle();
      expect(recipients()).toEqual(['admin2@example.com', 'admin@example.com']);
      const status = ['admin', 'admin2'].includes(who) ? 200 : 403;
      expect((await get(who)).status).toBe(status);
      expect((await decide(who, body.request.uid)).status).toBe(status);
      expect((await rolesOf(run.prisma)).member).toBe(status === 200 ? 'admin' : 'member');
    });

    it.each(PEOPLE)('%s: with no lead and no Team Admin only a Directory Admin sees and decides', async (who) => {
      const uid = await asked();
      await noReviewers();
      const status = who === 'staff' ? 200 : 403;
      expect((await get(who)).status).toBe(status);
      expect((await decide(who, uid)).status).toBe(status);
      expect((await rolesOf(run.prisma)).member).toBe(status === 200 ? 'admin' : 'member');
    });

    it.each(
      ['lead', 'admin'].flatMap((who): [string, string, () => Promise<unknown>][] => [
        [who, 'left', () => setRole(who, { endDate: ago(1) })],
        [who, 'is deleted', () => run.prisma.member.updateMany({ where: { uid: who }, data: { deletedAt: ago(1) } })],
        [
          who,
          'is not approved',
          () => run.prisma.memberApproval.updateMany({ where: { memberUid: who }, data: { state: 'REJECTED' } }),
        ],
      ])
    )('the only reviewer, a %s who %s, does not review and gets no email; Directory Admins do', async (who, _, end) => {
      await run.prisma.teamMemberRole.updateMany({
        where: { teamUid: 'team-1', memberUid: { not: who } },
        data: { teamLead: false, teamAdmin: false },
      });
      await end();
      const { body } = await ask('member').expect(201);
      expect(body).toMatchObject({ reviewedBy: 'DIRECTORY_ADMINS', reviewers: [] });
      await settle();
      expect(recipients()).toEqual(['staff@example.com']);
      expect(run.sent.mock.calls[0][0].text).toContain(
        'you are a directory admin and Acme has no team lead or team admin.'
      );
      await decide(who, body.request.uid).expect(403);
    });

    it('shows who asks, without the address', async () => {
      const uid = await asked();
      const { body } = await get('lead').expect(200);
      expect(body).toEqual({
        total: 1,
        items: [
          {
            uid,
            status: 'OPEN',
            createdAt: expect.any(String),
            decidedAt: null,
            decidedBy: null,
            member: {
              uid: 'member',
              name: 'member',
              imageUrl: null,
              role: 'Engineer',
              joinedAt: run.prisma.$executeRawUnsafe ? expect.any(String) : null,
            },
          },
        ],
      });
      expect(JSON.stringify(body)).not.toContain('@');
    });

    it('declines: the role stays, and the member gets one email', async () => {
      const uid = await asked();
      const { body } = await decide('lead', uid, 'decline').expect(200);
      expect(body).toMatchObject({ status: 'DECLINED', decidedBy: { uid: 'lead', name: 'lead' } });
      expect((await rolesOf(run.prisma)).member).toBe('member');
      await settle();
      expect(recipients()).toEqual(['member@example.com']);
      expect(run.sent.mock.calls[0][0].subject).toBe('Your request to edit Acme was declined');
      expect((await get('lead')).body.total).toBe(0);
    });

    it('the second decision is refused and the first stays', async () => {
      const uid = await asked();
      await decide('lead', uid, 'decline').expect(200);
      expect((await decide('lead2', uid).expect(409)).body.reason).toBe('ALREADY_DECIDED');
      expect((await rolesOf(run.prisma)).member).toBe('member');
      expect(await row(uid)).toMatchObject({ status: 'DECLINED', decidedByUid: 'lead' });
      expect((await get('lead2', `/${uid}`).expect(200)).body.decidedBy.uid).toBe('lead');
    });

    it.each([
      ['left the team', () => run.prisma.teamMemberRole.deleteMany({ where: { memberUid: 'member' } })],
      ['has an ended role', () => setRole('member', { endDate: ago(1) })],
      ['became a lead', () => setRole('member', { teamLead: true })],
      ['is deleted', () => run.prisma.member.updateMany({ where: { uid: 'member' }, data: { deletedAt: new Date() } })],
      [
        'lost approval',
        () => run.prisma.memberApproval.updateMany({ where: { memberUid: 'member' }, data: { state: 'REJECTED' } }),
      ],
    ])('a request is closed when the member %s', async (_, end) => {
      const uid = await asked();
      await end();
      const before = await rolesOf(run.prisma);
      expect((await get('lead')).body.items).toEqual([]);
      expect((await get('lead', `/${uid}`)).body.status).toBe('CLOSED');
      expect((await decide('lead', uid).expect(409)).body.reason).toBe('REQUEST_CLOSED');
      expect(await rolesOf(run.prisma)).toEqual(before);
      await settle();
      expect(run.sent).not.toHaveBeenCalled();
    });

    it('a request of another team is not found', async () => {
      const uid = await asked();
      await run.prisma.teamAdminRequest.updateMany({ data: { teamUid: 'team-2' } });
      await get('lead', `/${uid}`).expect(404);
      await decide('lead', uid).expect(404);
    });
  });

  describe('a role given by hand', () => {
    it.each(['lead', 'admin', 'staff'])('%s makes the member a Team Admin: approved, with one email', async (actor) => {
      const uid = await asked();
      await change(actor, { action: 'Update', memberUid: 'member', teamAdmin: true });
      expect(await row(uid)).toMatchObject({ status: 'APPROVED', decidedByUid: actor });
      await settle();
      expect(recipients()).toEqual(['member@example.com']);
      expect(run.sent.mock.calls[0][0].text).toContain(`${actor} approved your request`);
    });

    it.each([
      ['becomes a lead', { action: 'Update', memberUid: 'member', teamLead: true }],
      ['is removed', { action: 'Delete', memberUid: 'member' }],
    ])('the member %s: closed, with no email', async (_, sent) => {
      const uid = await asked();
      await change('lead', sent);
      expect(await row(uid)).toMatchObject({ status: 'CLOSED', decidedByUid: null });
      await settle();
      expect(run.sent).not.toHaveBeenCalled();
    });

    it('a changed title leaves the request open', async () => {
      const uid = await asked();
      await change('lead', { action: 'Update', memberUid: 'member', role: 'Designer' });
      expect((await row(uid)).status).toBe('OPEN');
    });

    it('a request that no longer counts is not approved by it', async () => {
      const uid = await asked();
      await run.prisma.memberApproval.updateMany({ where: { memberUid: 'member' }, data: { state: 'REJECTED' } });
      await change('lead', { action: 'Update', memberUid: 'member', teamAdmin: true });
      expect(await row(uid)).toMatchObject({ status: 'CLOSED', decidedByUid: null });
      await settle();
      expect(run.sent).not.toHaveBeenCalled();
    });
  });

  describe('emails', () => {
    it.each([undefined, '', 'false', '1'])('are off with the setting %p; the request still works', async (value) => {
      if (value === undefined) delete process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED;
      else process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED = value;
      const uid = (await ask('member').expect(201)).body.request.uid;
      await decide('lead', uid).expect(200);
      await settle();
      expect(run.sent).not.toHaveBeenCalled();
    });

    it('do not go to an inactive address', async () => {
      await without('teamAdmin');
      await run.prisma.member.updateMany({ where: { uid: 'lead' }, data: { hasInactiveEmail: true } });
      await ask('member').expect(201);
      await settle();
      expect(recipients()).toEqual(['lead2@example.com']);
    });

    it('a failed email changes nothing and does not stop the others', async () => {
      run.sent.mockRejectedValue(new Error('SES refused lead@example.com'));
      const uid = (await ask('member').expect(201)).body.request.uid;
      await settle();
      expect(run.sent).toHaveBeenCalledTimes(4);
      await decide('lead', uid).expect(200);
      expect((await rolesOf(run.prisma)).member).toBe('admin');
    });
  });

  it('answers 401, 404 and 400', async () => {
    const http = request(run.app.getHttpServer());
    await http.get(`${BASE}/mine`).expect(401);
    await http.post(BASE).send({}).expect(401);
    await ask('member', 'nope').expect(404);
    await run.prisma.team.updateMany({ where: { uid: 'team-2' }, data: { status: 'INACTIVE' } });
    await ask('other-lead', 'team-2').expect(404);
    const uid = await asked();
    await decide('lead', uid, 'maybe').expect(400);
    await http.post(BASE).set('x-test-user', 'member2').send({ memberUid: 'member' }).expect(400);
    expect((await row(uid)).status).toBe('OPEN');
  });
});

/** The triggers of the migrations: a request that was closed stays closed when the member comes back. */
(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)('coming back, $name (LAB-3815)', ({ open }) => {
  const { run, get, ask, decide, row, asked, recipients, setRole } = harness(open);
  const memberRole = { memberUid: 'member', teamUid: 'team-1' };
  const leave = (db: any) => db.teamMemberRole.deleteMany({ where: memberRole });
  const join = (db: any) => db.teamMemberRole.create({ data: { ...memberRole, role: 'Engineer' } });
  const approval = (state: string) =>
    run.prisma.memberApproval.updateMany({ where: { memberUid: 'member' }, data: { state } });

  it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
    ['left and joined again', () => leave(run.prisma), () => join(run.prisma)],
    ['lost approval and got it back', () => approval('REJECTED'), () => approval('APPROVED')],
    ['waited for approval again', () => approval('PENDING'), () => approval('VERIFIED')],
    [
      'had an end date for a while',
      () => setRole('member', { endDate: ago(1) }),
      () => setRole('member', { endDate: null }),
    ],
    [
      'was a lead for a while',
      () => setRole('member', { teamLead: true }),
      () => setRole('member', { teamLead: false }),
    ],
  ])('a member who %s: closed for good', async (_, away, back) => {
    const uid = await asked();
    await away();
    await back();
    expect(await row(uid)).toMatchObject({ status: 'CLOSED', decidedByUid: null, decidedAt: expect.any(Date) });
    expect(Math.abs(Date.now() - (await row(uid)).decidedAt.getTime())).toBeLessThan(60000);
    expect((await get('lead')).body.items).toEqual([]);
    expect((await decide('lead', uid).expect(409)).body.reason).toBe('REQUEST_CLOSED');
    expect((await ask('member').expect(429)).body.reason).toBe('TOO_SOON');
    await settle();
    expect(recipients()).toEqual([]);
  });

  it('an end date that has passed closes the request when it is taken away', async () => {
    await setRole('member', { endDate: new Date(Date.now() + 1500) });
    const uid = await asked();
    await new Promise((resolve) => setTimeout(resolve, 1600));
    await setRole('member', { endDate: null });
    expect((await row(uid)).status).toBe('CLOSED');
  });

  it.each<[string, () => Promise<unknown>]>([
    ['approved to verified', () => approval('VERIFIED')],
    ['an end date in the future', () => setRole('member', { endDate: new Date(Date.now() + HOUR) })],
    ['a new title', () => setRole('member', { role: 'Designer' })],
    [
      'the row written again in one transaction',
      () => run.prisma.$transaction(async (tx) => [await leave(tx), await join(tx)]),
    ],
    ['another member leaves', () => run.prisma.teamMemberRole.deleteMany({ where: { memberUid: 'member2' } })],
  ])('%s leaves it open', async (_, change) => {
    const uid = await asked();
    await change();
    expect((await row(uid)).status).toBe('OPEN');
  });

  it.each([
    ['leaves', 'NOT_ON_TEAM'],
    ['loses approval', 'NOT_APPROVED'],
  ])('a request sent while the member %s is refused', async (how, reason) => {
    let answer: Promise<any> | undefined;
    await run.prisma.$transaction(async (tx: any) => {
      if (how === 'leaves') await leave(tx);
      else await tx.memberApproval.updateMany({ where: { memberUid: 'member' }, data: { state: 'REJECTED' } });
      answer = ask('member').then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(await answer).toMatchObject({ status: 403, body: { reason } });
    expect(await run.prisma.teamAdminRequest.count()).toBe(0);
  });
});

(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)('at the same time, $name (LAB-3815)', ({ open }) => {
  const { run, ask, decide, row, asked, recipients, change } = harness(open);
  const statuses = async (jobs: PromiseLike<{ status: number }>[]) =>
    (await Promise.all(jobs)).map(({ status }) => status).sort();

  it('eight requests of one member store one', async () => {
    const result = await statuses(Array.from({ length: 8 }, () => ask('member').then((res) => res)));
    expect(result).toEqual([201, ...Array(7).fill(409)]);
    expect(await run.prisma.teamAdminRequest.count()).toBe(1);
    await settle();
    expect(recipients()).toHaveLength(4);
  });

  it('the daily limit holds over two teams', async () => {
    await run.prisma.teamMemberRole.create({ data: { memberUid: 'member', teamUid: 'team-2' } });
    const old = { memberUid: 'member', status: 'APPROVED', createdAt: ago(1) };
    await run.prisma.teamAdminRequest.createMany({ data: Array(4).fill({ ...old, teamUid: 'team-1' }) });
    let jobs: Promise<any>[] = [];
    // Both wait for their team and go on together.
    await run.prisma.$transaction(async (tx: any) => {
      for (const team of ['team-1', 'team-2']) await run.roles.lockTeam(tx, team);
      jobs = ['team-1', 'team-2'].map((team) => ask('member', team).then((res) => res));
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(await statuses(jobs)).toEqual([201, 429]);
  });

  it('two reviewers: one decision, one email', async () => {
    for (let round = 0; round < 5; round++) {
      await seed(run.prisma);
      const uid = await asked();
      const jobs = [decide('lead', uid), decide('admin', uid, 'decline')].map((job) => job.then((res) => res));
      expect(await statuses(jobs)).toEqual([200, 409]);
      const { status } = await row(uid);
      expect((await rolesOf(run.prisma)).member).toBe(status === 'APPROVED' ? 'admin' : 'member');
      await settle();
      expect(recipients()).toEqual(['member@example.com']);
    }
  });

  it('approve beside a role given by hand: one email', async () => {
    for (let round = 0; round < 5; round++) {
      await seed(run.prisma);
      const uid = await asked();
      const [decision] = await Promise.all([
        decide('lead', uid).then((res) => res.status),
        change('admin', { action: 'Update', memberUid: 'member', teamAdmin: true }),
      ]);
      expect([200, 409]).toContain(decision);
      expect(await row(uid)).toMatchObject({ status: 'APPROVED' });
      await settle();
      expect(recipients()).toEqual(['member@example.com']);
    }
  });

  it('a member who leaves while the approval waits gets no role', async () => {
    const uid = await asked();
    let decision: Promise<number> | undefined;
    await run.prisma.$transaction(async (tx: any) => {
      await tx.teamMemberRole.deleteMany({ where: { memberUid: 'member', teamUid: 'team-1' } });
      decision = decide('lead', uid).then((res) => res.status);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await decision).toBe(409);
    await settle();
    expect(run.sent).not.toHaveBeenCalled();
  });

  // Both write the approval first and the team after it. The back office does the second on another connection, where the
  // database cannot see a deadlock.
  describe.each<[string, (tx: any) => any]>([
    ['the sign-in of a demo day guest', (tx) => tx],
    ['a back office save on an L0 team', () => run.prisma],
  ])('beside %s', (_, teamWriter) => {
    const title = (tx: any) => tx.teamMemberRole.updateMany({ where: { memberUid: 'member' }, data: { role: 'Lead' } });
    const beside = async (start: () => PromiseLike<{ status: number }>, first?: (tx: any) => Promise<unknown>) => {
      let answer: PromiseLike<{ status: number }> | undefined;
      await run.prisma.$transaction(async (tx: any) => {
        await tx.memberApproval.update({
          where: { memberUid: 'member' },
          data: { state: 'APPROVED', reason: 'again' },
        });
        await first?.(tx);
        answer = start();
        await new Promise((resolve) => setTimeout(resolve, 300));
        await teamWriter(tx).team.update({ where: { uid: 'team-1' }, data: { accessLevel: 'L1' } });
      });
      const saved = await run.prisma.memberApproval.findUnique({ where: { memberUid: 'member' } });
      expect(saved.reason).toBe('again');
      return (await answer)?.status;
    };

    it('a decision and the save both pass', async () => {
      const uid = await asked();
      expect(await beside(() => decide('lead', uid).then((res) => res))).toBe(200);
      expect(await row(uid)).toMatchObject({ status: 'APPROVED' });
    });

    it('a decision and a save with a new title both pass', async () => {
      const uid = await asked();
      expect(await beside(() => decide('lead', uid).then((res) => res), title)).toBe(200);
      expect((await rolesOf(run.prisma)).member).toBe('admin');
    });

    it.each([
      ['a save', undefined],
      ['a save with a new title', title],
    ])('a request and %s both pass', async (_name, first) => {
      expect(await beside(() => ask('member').then((res) => res), first)).toBe(201);
    });
  });

  it('approval lost while the decision waits: closed, no role', async () => {
    const uid = await asked();
    let decision: Promise<any> | undefined;
    await run.prisma.$transaction(async (tx: any) => {
      await tx.memberApproval.update({ where: { memberUid: 'member' }, data: { state: 'REJECTED' } });
      decision = decide('lead', uid).then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await decision).toMatchObject({ status: 409, body: { reason: 'REQUEST_CLOSED' } });
    expect((await rolesOf(run.prisma)).member).toBe('member');
  });

  it.each([
    ['lead', 'decline'],
    ['admin', 'approve'],
  ])('a reviewer (%s) who is lowered while their %s waits is refused', async (who, answer) => {
    const uid = await asked();
    let decision: Promise<number> | undefined;
    await run.prisma.$transaction(async (tx: any) => {
      await run.roles.lockTeam(tx, 'team-1');
      decision = decide(who, uid, answer).then((res) => res.status);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await tx.teamMemberRole.updateMany({ where: { memberUid: who }, data: { teamLead: false, teamAdmin: false } });
    });
    expect(await decision).toBe(403);
    expect((await row(uid)).status).toBe('OPEN');
    expect((await rolesOf(run.prisma)).member).toBe('member');
  });

  it('the approval of a Team Admin who loses the role right after it stays', async () => {
    const uid = await asked();
    await decide('admin', uid).expect(200);
    await change('lead', { action: 'Update', memberUid: 'admin', teamLead: false, teamAdmin: false });
    expect(await rolesOf(run.prisma)).toMatchObject({ member: 'admin', admin: 'member' });
    expect(await row(uid)).toMatchObject({ status: 'APPROVED', decidedByUid: 'admin' });
  });

  it('a request sent while the role is being given is refused', async () => {
    let answer: Promise<any> | undefined;
    await run.prisma.$transaction(async (tx: any) => {
      await run.roles.makeTeamAdmin({ tx, teamUid: 'team-1', memberUid: 'member', actorUid: 'lead' });
      answer = ask('member').then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await answer).toMatchObject({ status: 409, body: { reason: 'ALREADY_EDITS' } });
    expect(await run.prisma.teamAdminRequest.count()).toBe(0);
  });

  it('the database refuses a second open row', async () => {
    const data = { teamUid: 'team-1', memberUid: 'member' };
    await run.prisma.teamAdminRequest.create({ data });
    await expect(run.prisma.teamAdminRequest.create({ data })).rejects.toMatchObject({ code: 'P2002' });
  });
});
