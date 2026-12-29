import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { JobOpeningManagedBy, JobOpeningStatus, JobOpeningSubmissionStatus } from '@prisma/client';
import { JobOpeningSubmissionsService } from './job-opening-submissions.service';

const EMAIL = 'ada@example.com';

const member = (overrides: Record<string, unknown> = {}) => ({
  uid: 'member-1',
  deletedAt: null,
  memberApproval: { state: 'APPROVED' },
  policyAssignmentsV2: [],
  teamMemberRoles: [{ teamUid: 'team-1', teamLead: false, team: { name: 'Acme' } }],
  ...overrides,
});

const submission = (overrides: Record<string, unknown> = {}) => ({
  uid: 'sub-1',
  teamUid: 'team-1',
  authorMemberUid: 'member-1',
  roleTitle: 'Engineer',
  roleCategory: 'Engineering',
  seniority: 'Senior (L4)',
  workMode: 'remote',
  location: ['Remote'],
  descriptionHtml: '<p>Build it.</p>',
  status: JobOpeningSubmissionStatus.OPEN,
  jobOpeningUid: null,
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  team: { uid: 'team-1', name: 'Acme' },
  jobOpening: null,
  ...overrides,
});

describe('JobOpeningSubmissionsService', () => {
  const memberFindUnique = jest.fn();
  const memberCount = jest.fn();
  const teamFindUnique = jest.fn();
  const submissionCreate = jest.fn();
  const submissionFindMany = jest.fn();
  const submissionFindUnique = jest.fn();
  const submissionUpdate = jest.fn();
  const jobFindUnique = jest.fn();
  const jobFindMany = jest.fn();
  const jobCreate = jest.fn();
  const jobUpdate = jest.fn();
  const transaction = jest.fn();

  const prisma = {
    member: { findUnique: memberFindUnique, count: memberCount },
    team: { findUnique: teamFindUnique },
    jobOpeningSubmission: {
      create: submissionCreate,
      findMany: submissionFindMany,
      findUnique: submissionFindUnique,
      update: submissionUpdate,
    },
    jobOpening: { findUnique: jobFindUnique, findMany: jobFindMany, create: jobCreate, update: jobUpdate },
    $transaction: transaction,
  };

  const notifyNewSubmission = jest.fn();
  const alert = { notifyNewSubmission };

  const service = new JobOpeningSubmissionsService(prisma as never, alert as never);

  const fields = {
    roleTitle: 'Engineer',
    roleCategory: 'Engineering',
    seniority: 'Senior (L4)' as const,
    workMode: 'remote' as const,
    location: ['Remote'],
    descriptionHtml: '<p>Build it.</p>',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    notifyNewSubmission.mockResolvedValue(undefined);
    memberFindUnique.mockResolvedValue(member());
    memberCount.mockResolvedValue(0);
    teamFindUnique.mockResolvedValue({ uid: 'team-1', name: 'Acme' });
    submissionCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      submission({ ...data, uid: 'sub-1' })
    );
    submissionFindMany.mockResolvedValue([]);
    submissionFindUnique.mockResolvedValue(null);
    jobFindMany.mockResolvedValue([]);
    transaction.mockImplementation(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));
  });

  it('refuses a signed-out caller', async () => {
    await expect(service.create(undefined, { ...fields, teamUid: 'team-1' })).rejects.toBeInstanceOf(
      UnauthorizedException
    );
  });

  it('LAB-3697: finds only an identical submission in review', async () => {
    const row = submission({ sourceLink: null });
    submissionFindMany.mockResolvedValue([row]);
    const body = { ...fields, teamUid: 'team-1' };

    await expect(service.findSameInReview(EMAIL, { ...body, roleTitle: 'engineer' })).resolves.toMatchObject({
      uid: 'sub-1',
      status: 'IN_REVIEW',
    });
    expect(submissionFindMany.mock.calls[0][0].where).toEqual({
      teamUid: 'team-1',
      authorMemberUid: 'member-1',
      status: 'OPEN',
      descriptionHtml: '<p>Build it.</p>',
      seniority: 'Senior (L4)',
      workMode: 'remote',
      sourceLink: null,
    });
    await expect(service.findSameInReview(EMAIL, { ...body, location: ['Berlin'] })).resolves.toBeNull();
    await expect(
      service.findSameInReview(EMAIL, { ...body, descriptionHtml: '<script>x</script>' })
    ).resolves.toBeNull();
  });

  it('saves a role from an approved member who is not a lead', async () => {
    const created = await service.create(EMAIL, { ...fields, teamUid: 'team-1' });

    expect(created).toMatchObject({ uid: 'sub-1', status: 'IN_REVIEW', teamUid: 'team-1', canEdit: false });
    expect(submissionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ teamUid: 'team-1', authorMemberUid: 'member-1', status: 'OPEN' }),
      })
    );
  });

  it('lets an approved L0 member submit, and refuses VERIFIED and job aspirants', async () => {
    await expect(service.create(EMAIL, { ...fields, teamUid: 'team-1' })).resolves.toMatchObject({
      status: 'IN_REVIEW',
    });

    memberFindUnique.mockResolvedValue(member({ memberApproval: { state: 'VERIFIED' } }));
    await expect(service.create(EMAIL, { ...fields, teamUid: 'team-1' })).rejects.toBeInstanceOf(ForbiddenException);

    memberFindUnique.mockResolvedValue(member({ policyAssignmentsV2: [{ uid: 'policy-1' }] }));
    await expect(service.create(EMAIL, { ...fields, teamUid: 'team-1' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a member of another team and lets a Directory Admin submit for any team', async () => {
    await expect(service.create(EMAIL, { ...fields, teamUid: 'team-2' })).rejects.toBeInstanceOf(ForbiddenException);

    memberCount.mockResolvedValue(1);
    teamFindUnique.mockResolvedValue({ uid: 'team-2', name: 'Other' });
    submissionCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      submission({ ...data, uid: 'sub-2', team: { uid: 'team-2', name: 'Other' } })
    );
    await expect(service.create(EMAIL, { ...fields, teamUid: 'team-2' })).resolves.toMatchObject({ teamUid: 'team-2' });
  });

  it('refuses an empty description', async () => {
    await expect(
      service.create(EMAIL, { ...fields, teamUid: 'team-1', descriptionHtml: '<p> </p>' })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('returns 404 for an unknown team after the access check', async () => {
    teamFindUnique.mockResolvedValue(null);
    await expect(service.create(EMAIL, { ...fields, teamUid: 'team-1' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists the member teams and only that team submissions', async () => {
    submissionFindMany.mockResolvedValue([submission()]);

    await expect(service.listTeams(EMAIL)).resolves.toMatchObject({ primaryTeamUid: null });
    const listed = await service.list(EMAIL, 1, 20);

    expect(submissionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamUid: { in: ['team-1'] } } })
    );
    expect(listed.items.map((item) => item.uid)).toEqual(['sub-1']);
    expect(listed.total).toBe(1);
  });

  it('hides submission rows from a VERIFIED member and shows a hidden enriched role to a lead', async () => {
    memberFindUnique.mockResolvedValue(
      member({
        memberApproval: { state: 'VERIFIED' },
        teamMemberRoles: [{ teamUid: 'team-1', teamLead: true, team: { name: 'Acme' } }],
      })
    );
    jobFindMany.mockResolvedValue([
      {
        uid: 'job-9',
        teamUid: 'team-1',
        status: JobOpeningStatus.CONFIRMED,
        inactiveAt: new Date('2026-12-02T00:00:00.000Z'),
        restoredAt: null,
        managedBy: JobOpeningManagedBy.ENRICHMENT,
        roleTitle: 'Crawled',
        roleCategory: 'Engineering',
        seniority: null,
        workMode: 'remote',
        location: [],
        descriptionHtml: null,
        updatedAt: new Date('2026-12-02T00:00:00.000Z'),
        team: { uid: 'team-1', name: 'Acme' },
      },
    ]);

    const listed = await service.list(EMAIL, 1, 20);

    expect(submissionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { jobOpeningUid: { in: ['job-9'] } } })
    );
    expect(listed.items).toEqual([
      expect.objectContaining({
        uid: 'job-9',
        status: 'INACTIVE',
        canEdit: false,
        canSetInactive: true,
        isManual: false,
      }),
    ]);
  });

  it('approves once into a manual job with no source link', async () => {
    memberCount.mockResolvedValue(1);
    submissionFindUnique.mockResolvedValue(submission());
    jobCreate.mockResolvedValue({ uid: 'job-1' });
    const approvedRow = submission({
      status: JobOpeningSubmissionStatus.APPROVED,
      jobOpeningUid: 'job-1',
      jobOpening: {
        uid: 'job-1',
        status: JobOpeningStatus.CONFIRMED,
        inactiveAt: null,
        restoredAt: null,
        managedBy: JobOpeningManagedBy.MANUAL,
        roleTitle: 'Engineer',
        roleCategory: 'Engineering',
        seniority: 'Senior (L4)',
        workMode: 'remote',
        location: ['Remote'],
        descriptionHtml: '<p>Build it.</p>',
        updatedAt: new Date('2026-12-03T00:00:00.000Z'),
      },
    });
    submissionUpdate.mockResolvedValue(approvedRow);

    const approved = await service.patch(EMAIL, 'sub-1', { status: 'APPROVED' });

    expect(jobCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          managedBy: JobOpeningManagedBy.MANUAL,
          status: JobOpeningStatus.CONFIRMED,
          sourceLink: null,
          dedupKey: 'manual:sub-1',
        }),
      })
    );
    expect(approved).toMatchObject({ status: 'LIVE', jobOpeningUid: 'job-1', isManual: true, applyUrl: null });

    submissionFindUnique.mockResolvedValue(approvedRow);
    await service.patch(EMAIL, 'sub-1', { status: 'APPROVED' });
    expect(jobCreate).toHaveBeenCalledTimes(1);
  });

  it('stores a posting link and copies it onto the job when approved', async () => {
    const created = await service.create(EMAIL, {
      ...fields,
      teamUid: 'team-1',
      applyUrl: ' https://jobs.example/engineer ',
    });

    expect(created.applyUrl).toBe('https://jobs.example/engineer');
    expect(submissionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sourceLink: 'https://jobs.example/engineer' }) })
    );

    memberCount.mockResolvedValue(1);
    submissionFindUnique.mockResolvedValue(submission({ sourceLink: 'https://jobs.example/engineer' }));
    jobCreate.mockResolvedValue({ uid: 'job-1' });
    submissionUpdate.mockResolvedValue(
      submission({
        status: JobOpeningSubmissionStatus.APPROVED,
        sourceLink: 'https://jobs.example/engineer',
        jobOpeningUid: 'job-1',
        jobOpening: {
          uid: 'job-1',
          status: JobOpeningStatus.CONFIRMED,
          inactiveAt: null,
          sourceLink: 'https://jobs.example/engineer',
          managedBy: JobOpeningManagedBy.MANUAL,
          roleTitle: 'Engineer',
          roleCategory: 'Engineering',
          seniority: 'Senior (L4)',
          workMode: 'remote',
          location: ['Remote'],
          descriptionHtml: '<p>Build it.</p>',
          updatedAt: new Date('2026-12-03T00:00:00.000Z'),
        },
      })
    );

    const approved = await service.patch(EMAIL, 'sub-1', { status: 'APPROVED' });

    expect(jobCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sourceLink: 'https://jobs.example/engineer' }) })
    );
    expect(approved.applyUrl).toBe('https://jobs.example/engineer');
  });

  it('adds https when a posting link has no protocol', async () => {
    const created = await service.create(EMAIL, {
      ...fields,
      teamUid: 'team-1',
      applyUrl: 'jobs.example/engineer',
    });

    expect(created.applyUrl).toBe('https://jobs.example/engineer');
    expect(submissionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sourceLink: 'https://jobs.example/engineer' }) })
    );
  });

  it('refuses a posting link that is not http or https', async () => {
    await expect(
      service.create(EMAIL, { ...fields, teamUid: 'team-1', applyUrl: 'javascript:alert(1)' })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects without creating a job, and a member cannot review', async () => {
    await expect(service.patch(EMAIL, 'sub-1', { status: 'REJECTED' })).rejects.toBeInstanceOf(ForbiddenException);

    memberCount.mockResolvedValue(1);
    submissionFindUnique.mockResolvedValue(submission());
    submissionUpdate.mockResolvedValue(submission({ status: JobOpeningSubmissionStatus.REJECTED }));

    await expect(service.patch(EMAIL, 'sub-1', { status: 'REJECTED' })).resolves.toMatchObject({ status: 'REJECTED' });
    expect(jobCreate).not.toHaveBeenCalled();
  });

  it('approves a rejected role into one job', async () => {
    memberCount.mockResolvedValue(1);
    submissionFindUnique.mockResolvedValue(submission({ status: JobOpeningSubmissionStatus.REJECTED }));
    jobCreate.mockResolvedValue({ uid: 'job-1' });
    submissionUpdate.mockResolvedValue(
      submission({
        status: JobOpeningSubmissionStatus.APPROVED,
        jobOpeningUid: 'job-1',
        jobOpening: {
          uid: 'job-1',
          status: JobOpeningStatus.CONFIRMED,
          inactiveAt: null,
          sourceLink: null,
          managedBy: JobOpeningManagedBy.MANUAL,
          roleTitle: 'Engineer',
          roleCategory: 'Engineering',
          seniority: 'Senior (L4)',
          workMode: 'remote',
          location: ['Remote'],
          descriptionHtml: '<p>Build it.</p>',
          updatedAt: new Date('2026-12-03T00:00:00.000Z'),
        },
      })
    );

    const approved = await service.patch(EMAIL, 'sub-1', { status: 'APPROVED' });

    expect(jobCreate).toHaveBeenCalledTimes(1);
    expect(approved).toMatchObject({ status: 'LIVE', jobOpeningUid: 'job-1' });
  });

  it('sends a rejected role back to review', async () => {
    submissionFindUnique.mockResolvedValue(submission({ status: JobOpeningSubmissionStatus.REJECTED }));
    submissionUpdate.mockImplementation(async ({ data }: { data: { status: JobOpeningSubmissionStatus } }) =>
      submission({ status: data.status, reviewedAt: null, reviewedByMemberUid: null })
    );

    const reopened = await service.patch(EMAIL, 'sub-1', { status: 'OPEN' });

    expect(reopened.status).toBe('IN_REVIEW');
    expect(submissionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'OPEN', reviewedAt: null, reviewedByMemberUid: null }),
      })
    );
  });

  it('refuses to send a rejected role back when the caller is not on the team', async () => {
    memberFindUnique.mockResolvedValue(
      member({ teamMemberRoles: [{ teamUid: 'team-2', teamLead: false, team: { name: 'Other' } }] })
    );
    submissionFindUnique.mockResolvedValue(submission({ status: JobOpeningSubmissionStatus.REJECTED }));

    await expect(service.patch(EMAIL, 'sub-1', { status: 'OPEN' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to reject a role that is already approved', async () => {
    memberCount.mockResolvedValue(1);
    submissionFindUnique.mockResolvedValue(
      submission({ status: JobOpeningSubmissionStatus.APPROVED, jobOpeningUid: 'job-1' })
    );

    await expect(service.patch(EMAIL, 'sub-1', { status: 'REJECTED' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('lets a lead edit a live submission without changing its status', async () => {
    memberFindUnique.mockResolvedValue(
      member({ teamMemberRoles: [{ teamUid: 'team-1', teamLead: true, team: { name: 'Acme' } }] })
    );
    const liveJob = {
      uid: 'job-1',
      status: JobOpeningStatus.CONFIRMED,
      inactiveAt: null,
      restoredAt: null,
      managedBy: JobOpeningManagedBy.MANUAL,
      roleTitle: 'Engineer',
      roleCategory: 'Engineering',
      seniority: 'Senior (L4)',
      workMode: 'remote',
      location: ['Remote'],
      descriptionHtml: '<p>Build it.</p>',
      updatedAt: new Date('2026-12-03T00:00:00.000Z'),
    };
    submissionFindUnique.mockResolvedValue(
      submission({ status: JobOpeningSubmissionStatus.APPROVED, jobOpeningUid: 'job-1', jobOpening: liveJob })
    );
    submissionUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      submission({
        status: JobOpeningSubmissionStatus.APPROVED,
        jobOpeningUid: 'job-1',
        ...data,
        jobOpening: { ...liveJob, ...data },
      })
    );

    const edited = await service.patch(EMAIL, 'sub-1', { ...fields, roleTitle: 'Staff Engineer' });

    expect(jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uid: 'job-1' },
        data: expect.objectContaining({ roleTitle: 'Staff Engineer' }),
      })
    );
    expect(submissionUpdate.mock.calls[0][0].data).not.toHaveProperty('status');
    expect(edited.status).toBe('LIVE');

    await service.patch(EMAIL, 'sub-1', { ...fields, applyUrl: '' });
    expect(jobUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sourceLink: null }) })
    );
  });

  describe('LAB-3814: a team admin', () => {
    const closed = {
      uid: 'job-7',
      teamUid: 'team-1',
      status: JobOpeningStatus.CONFIRMED,
      inactiveAt: new Date('2026-12-04T00:00:00.000Z'),
      restoredAt: null,
      managedBy: JobOpeningManagedBy.ENRICHMENT,
      roleTitle: 'Crawled',
      location: [],
      updatedAt: new Date('2026-12-04T00:00:00.000Z'),
      team: { uid: 'team-1', name: 'Acme' },
    };
    const as = (marks: Record<string, unknown>) =>
      memberFindUnique.mockResolvedValue(
        // Not approved: an approved member may resubmit without the right to manage.
        member({
          memberApproval: { state: 'VERIFIED' },
          teamMemberRoles: [{ teamUid: 'team-1', teamLead: false, team: { name: 'Acme' }, ...marks }],
        })
      );

    it.each<[string, Record<string, unknown>, boolean]>([
      ['a lead', { teamLead: true }, true],
      ['a team admin', { teamAdmin: true }, true],
      ['a member', {}, false],
      ['an admin of another team', { teamUid: 'team-2', teamAdmin: true }, false],
    ])('%s edits, hides, resubmits and lists hidden roles: %s', async (_label, marks, allowed) => {
      as(marks);
      const rejected = submission({ status: JobOpeningSubmissionStatus.REJECTED });
      submissionFindUnique.mockImplementation(async ({ where }: { where: { uid?: string } }) =>
        where.uid ? rejected : null
      );
      submissionUpdate.mockResolvedValue(submission());
      jobFindUnique.mockResolvedValue(closed);
      jobUpdate.mockResolvedValue({ ...closed, inactiveAt: null });
      jobFindMany.mockImplementation(async ({ where }: { where: { teamUid: { in: string[] } } }) =>
        where.teamUid.in.includes('team-1') ? [closed] : []
      );
      const passes = async (call: Promise<unknown>) =>
        call.then(
          () => true,
          (error) => (error instanceof ForbiddenException ? false : Promise.reject(error))
        );
      expect([
        await passes(service.patch(EMAIL, 'sub-1', fields)),
        await passes(service.patch(EMAIL, 'sub-1', { status: 'OPEN' })),
        await passes(service.setInactive(EMAIL, 'job-7', false)),
        (await service.list(EMAIL, 1, 20)).items.some((item) => item.uid === 'job-7' && item.canSetInactive),
      ]).toEqual([allowed, allowed, allowed, allowed]);
    });

    it('does not review a role', async () => {
      as({ teamAdmin: true });
      submissionFindUnique.mockResolvedValue(submission());
      await expect(service.patch(EMAIL, 'sub-1', { status: 'APPROVED' })).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  it('refuses an edit from a member who is not a lead', async () => {
    submissionFindUnique.mockResolvedValue(submission());
    await expect(service.patch(EMAIL, 'sub-1', fields)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hides an enriched role and brings a still-open role back onto the board', async () => {
    memberFindUnique.mockResolvedValue(
      member({ teamMemberRoles: [{ teamUid: 'team-1', teamLead: true, team: { name: 'Acme' } }] })
    );
    const hidden = {
      uid: 'job-9',
      teamUid: 'team-1',
      status: JobOpeningStatus.CONFIRMED,
      inactiveAt: new Date('2026-12-04T00:00:00.000Z'),
      restoredAt: null,
      managedBy: JobOpeningManagedBy.ENRICHMENT,
      roleTitle: 'Crawled',
      roleCategory: null,
      seniority: null,
      workMode: null,
      location: [],
      descriptionHtml: null,
      updatedAt: new Date('2026-12-04T00:00:00.000Z'),
      team: { uid: 'team-1', name: 'Acme' },
    };
    jobFindUnique.mockResolvedValue({ ...hidden, inactiveAt: null });
    jobUpdate.mockResolvedValue(hidden);

    await expect(service.setInactive(EMAIL, 'job-9', true)).resolves.toMatchObject({ status: 'INACTIVE' });

    jobFindUnique.mockResolvedValue(hidden);
    jobUpdate.mockResolvedValue({ ...hidden, inactiveAt: null });
    await service.setInactive(EMAIL, 'job-9', false);

    expect(jobUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ inactiveAt: null, restoredAt: null, publishedAt: expect.any(Date) }),
      })
    );
  });

  it('keeps a crawler-closed role off the board when it is brought back', async () => {
    memberCount.mockResolvedValue(1);
    const closed = {
      uid: 'job-9',
      teamUid: 'team-1',
      status: JobOpeningStatus.STALE,
      inactiveAt: new Date('2026-12-04T00:00:00.000Z'),
      restoredAt: null,
      managedBy: JobOpeningManagedBy.ENRICHMENT,
      roleTitle: 'Crawled',
      roleCategory: null,
      seniority: null,
      workMode: null,
      location: [],
      descriptionHtml: null,
      updatedAt: new Date('2026-12-04T00:00:00.000Z'),
      team: { uid: 'team-1', name: 'Acme' },
    };
    jobFindUnique.mockResolvedValue(closed);
    jobUpdate.mockResolvedValue({ ...closed, inactiveAt: null, restoredAt: new Date('2026-12-05T00:00:00.000Z') });

    await expect(service.setInactive(EMAIL, 'job-9', false)).resolves.toMatchObject({ status: 'CLOSED' });
    expect(jobUpdate.mock.calls[0][0].data).not.toHaveProperty('publishedAt');
    expect(jobUpdate.mock.calls[0][0].data.restoredAt).toEqual(expect.any(Date));
  });

  it('refuses to hide an integration role', async () => {
    memberCount.mockResolvedValue(1);
    jobFindUnique.mockResolvedValue({
      uid: 'job-3',
      teamUid: 'team-1',
      managedBy: JobOpeningManagedBy.INTEGRATION,
      team: { uid: 'team-1', name: 'Acme' },
    });

    await expect(service.setInactive(EMAIL, 'job-3', true)).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('LAB-3603', () => {
    const required = { roleTitle: 'Engineer', roleCategory: 'Engineering', descriptionHtml: '<p>Build it.</p>' };
    const role = (teamUid: string, extra: Record<string, unknown> = {}) => ({
      teamUid,
      teamLead: false,
      mainTeam: false,
      team: { name: teamUid },
      ...extra,
    });
    const asMember = (overrides: Record<string, unknown>) => memberFindUnique.mockResolvedValue(member(overrides));
    const OPEN_WHERE = { OR: [{ status: 'OPEN' }, { status: 'APPROVED', jobOpeningUid: null }] };

    it('R2: returns the primary team only when the caller can submit for it', async () => {
      asMember({ teamMemberRoles: [role('team-1'), role('team-2', { mainTeam: true })] });
      await expect(service.listTeams(EMAIL)).resolves.toMatchObject({ primaryTeamUid: 'team-2' });

      asMember({ teamMemberRoles: [role('team-1')] });
      await expect(service.listTeams(EMAIL)).resolves.toMatchObject({ primaryTeamUid: null });

      asMember({ memberApproval: { state: 'VERIFIED' }, teamMemberRoles: [role('team-2', { mainTeam: true })] });
      await expect(service.listTeams(EMAIL)).resolves.toMatchObject({ primaryTeamUid: null });
    });

    it('R4: saves and approves a role with no optional fields, and returns null for them', async () => {
      const created = await service.create(EMAIL, { ...required, teamUid: 'team-1' });
      expect(submissionCreate.mock.calls[0][0].data).toMatchObject({ seniority: '', workMode: '', location: [] });
      expect(created).toMatchObject({ status: 'IN_REVIEW', seniority: null, workMode: null, applyUrl: null });

      memberCount.mockResolvedValue(1);
      submissionFindUnique.mockResolvedValue(submission({ seniority: '', workMode: '', location: [] }));
      jobCreate.mockResolvedValue({ uid: 'job-1' });
      submissionUpdate.mockResolvedValue(submission({ status: JobOpeningSubmissionStatus.APPROVED }));
      await service.patch(EMAIL, 'sub-1', { status: 'APPROVED' });
      expect(jobCreate.mock.calls[0][0].data).toMatchObject({ seniority: null, workMode: null, location: [] });
    });

    it('R4: an edit clears omitted optional fields and keeps the link when applyUrl is omitted', async () => {
      asMember({ teamMemberRoles: [role('team-1', { teamLead: true })] });
      submissionFindUnique.mockResolvedValue(submission({ jobOpeningUid: 'job-1', sourceLink: 'https://a.example' }));
      submissionUpdate.mockResolvedValue(submission());

      await service.patch(EMAIL, 'sub-1', { ...required });

      const cleared = { location: [], sourceLink: 'https://a.example' };
      expect(jobUpdate.mock.calls[0][0].data).toMatchObject({ ...cleared, seniority: null, workMode: null });
      expect(submissionUpdate.mock.calls[0][0].data).toMatchObject({ ...cleared, seniority: '', workMode: '' });
    });

    it('R7: an admin lists jobs in review across teams, filtered in the query before the page', async () => {
      memberCount.mockResolvedValue(1);
      submissionFindMany.mockResolvedValue([
        submission({ uid: 'sub-1', updatedAt: new Date('2026-12-03T00:00:00.000Z') }),
        submission({ uid: 'sub-2', teamUid: 'team-2', team: { uid: 'team-2', name: 'Beta' } }),
      ]);

      const listed = await service.list(EMAIL, 1, 1, { status: 'IN_REVIEW' });

      expect(submissionFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: OPEN_WHERE }));
      expect(jobFindMany).not.toHaveBeenCalled();
      expect(listed).toEqual({ page: 1, limit: 1, total: 2, items: [expect.objectContaining({ uid: 'sub-1' })] });

      submissionFindMany.mockResolvedValue([]);
      await expect(service.list(EMAIL, 1, 20, { status: 'IN_REVIEW' })).resolves.toMatchObject({ total: 0, items: [] });
    });

    it('R7: keeps a legacy approved row with no job as In review', async () => {
      memberCount.mockResolvedValue(1);
      submissionFindMany.mockResolvedValue([submission({ status: JobOpeningSubmissionStatus.APPROVED })]);
      const listed = await service.list(EMAIL, 1, 20, { status: 'IN_REVIEW' });
      expect(listed.items).toEqual([expect.objectContaining({ uid: 'sub-1', status: 'IN_REVIEW' })]);
    });

    it('R8, R11: a member, also a Job Aspirant, sees only their own team in review; a Job Aspirant cannot submit', async () => {
      asMember({ policyAssignmentsV2: [{ uid: 'policy-1' }], teamMemberRoles: [role('team-1'), role('team-2')] });
      submissionFindMany.mockResolvedValue([submission({ uid: 'sub-2', teamUid: 'team-2' })]);

      const listed = await service.list(EMAIL, 1, 20, { status: 'IN_REVIEW', teamUid: 'team-2' });

      expect(submissionFindMany.mock.calls[0][0].where).toEqual({ teamUid: { in: ['team-2'] }, ...OPEN_WHERE });
      expect(listed.items).toEqual([expect.objectContaining({ uid: 'sub-2', status: 'IN_REVIEW', canEdit: false })]);
      await expect(service.create(EMAIL, { ...required, teamUid: 'team-2' })).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(submissionCreate).not.toHaveBeenCalled();
    });

    it('R11: another team, or a VERIFIED member, gets an empty list and no read', async () => {
      const empty = { page: 1, limit: 20, total: 0, items: [] };
      await expect(service.list(EMAIL, 1, 20, { status: 'IN_REVIEW', teamUid: 'team-9' })).resolves.toEqual(empty);

      asMember({ memberApproval: { state: 'VERIFIED' } });
      await expect(service.list(EMAIL, 1, 20, { status: 'IN_REVIEW', teamUid: 'team-1' })).resolves.toEqual(empty);
      expect(submissionFindMany).not.toHaveBeenCalled();
    });

    it('R12: All jobs for one team keeps every status and the managed rows of a lead', async () => {
      asMember({ teamMemberRoles: [role('team-1', { teamLead: true }), role('team-2', { teamLead: true })] });
      const rows = [submission(), submission({ uid: 'sub-3', status: JobOpeningSubmissionStatus.REJECTED })];
      submissionFindMany.mockImplementation(async ({ include }: { include?: unknown }) => (include ? rows : []));

      const listed = await service.list(EMAIL, 1, 20, { teamUid: 'team-1' });

      expect(submissionFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { teamUid: { in: ['team-1'] } } })
      );
      expect(jobFindMany.mock.calls[0][0].where.teamUid).toEqual({ in: ['team-1'] });
      expect(listed.items.map((item) => item.status)).toEqual(['IN_REVIEW', 'REJECTED']);
    });
  });

  describe('LAB-3603 R10: Telegram Asks alert', () => {
    it('a new submission sends one alert with the title and team, and no member data', async () => {
      await service.create(EMAIL, { ...fields, teamUid: 'team-1' });

      expect(notifyNewSubmission).toHaveBeenCalledTimes(1);
      expect(notifyNewSubmission).toHaveBeenCalledWith({ teamUid: 'team-1', teamName: 'Acme', title: 'Engineer' });
    });

    it('a refused submission sends no alert', async () => {
      memberFindUnique.mockResolvedValue(member({ policyAssignmentsV2: [{ uid: 'policy-1' }] }));
      await expect(service.create(EMAIL, { ...fields, teamUid: 'team-1' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(notifyNewSubmission).not.toHaveBeenCalled();
    });

    it('an edit, a decision and a send back to review send no alert', async () => {
      memberCount.mockResolvedValue(1);
      submissionFindUnique.mockResolvedValue(submission({ status: JobOpeningSubmissionStatus.REJECTED }));
      submissionUpdate.mockResolvedValue(submission());

      await service.patch(EMAIL, 'sub-1', { status: 'OPEN' });
      await service.patch(EMAIL, 'sub-1', fields);

      expect(notifyNewSubmission).not.toHaveBeenCalled();
    });
  });
});
