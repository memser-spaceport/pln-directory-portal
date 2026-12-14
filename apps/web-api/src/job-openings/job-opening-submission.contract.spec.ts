import {
  CreateJobSubmissionSchema,
  JobSubmissionListQuerySchema,
  JobSubmissionTeamsResponseSchema,
  PatchJobSubmissionSchema,
} from 'libs/contracts/src/schema/job-opening-submission';

const edit = { roleTitle: 'Engineer', roleCategory: 'Engineering', descriptionHtml: '<p>Build it.</p>' };
const required = { teamUid: 'team-1', ...edit };
const fails = (body: Record<string, unknown>) => !CreateJobSubmissionSchema.safeParse(body).success;

describe('job submission contract (LAB-3603)', () => {
  it('R3: needs only team, title, category and description, and names a missing field', () => {
    expect(CreateJobSubmissionSchema.parse(required)).toMatchObject(required);
    for (const field of Object.keys(required)) {
      const result = CreateJobSubmissionSchema.safeParse({ ...required, [field]: undefined });
      expect(!result.success && result.error.errors[0].path).toEqual([field]);
    }
    expect(fails({ ...required, roleTitle: '  ' })).toBe(true);
  });

  it('R4: empty or null optional fields mean not given; a given value keeps its checks', () => {
    const parsed = CreateJobSubmissionSchema.parse({ ...required, seniority: '', workMode: null, location: [] });
    expect(parsed).toMatchObject({ seniority: null, workMode: null, location: [] });
    expect(fails({ ...required, seniority: 'Senior (L4)', workMode: 'remote' })).toBe(false);
    expect(fails({ ...required, seniority: 'Wizard' })).toBe(true);
    expect(fails({ ...required, workMode: 'moon' })).toBe(true);
    expect(CreateJobSubmissionSchema.parse({ ...required, applyUrl: 'example.com' }).applyUrl).toBe(
      'https://example.com'
    );
  });

  it('an edit does not accept teamUid', () => {
    expect(PatchJobSubmissionSchema.safeParse(required).success).toBe(false);
    expect(PatchJobSubmissionSchema.safeParse(edit).success).toBe(true);
  });

  it('R2, R7, R8: list filters and the primary team', () => {
    const query = JobSubmissionListQuerySchema.parse({ status: 'IN_REVIEW', teamUid: 'team-1' });
    expect(query).toEqual({ page: 1, limit: 20, status: 'IN_REVIEW', teamUid: 'team-1' });
    expect(JobSubmissionListQuerySchema.parse({ status: '', teamUid: '' })).toEqual({ page: 1, limit: 20 });
    expect(JobSubmissionListQuerySchema.safeParse({ status: 'LIVE' }).success).toBe(false);
    expect(JobSubmissionTeamsResponseSchema.safeParse({ teams: [], primaryTeamUid: null }).success).toBe(true);
  });
});
