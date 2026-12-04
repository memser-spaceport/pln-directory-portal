// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse; stub the module
// boundary, same pattern as members-anon-signup-authz.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { Prisma } from '@prisma/client';
import { ResponseMemberWithRelationsSchema } from 'libs/contracts/src/schema';
import { MembersService } from '../members/members.service';
import { PrismaQueryBuilder } from '../utils/prisma-query-builder';
import { ENABLED_RETRIEVAL_PROFILE } from '../utils/prisma-query-builder/profile/defaults';
import { prismaQueryableFieldsFromZod } from '../utils/prisma-queryable-fields-from-zod';

/**
 * LAB-3506: the activity timestamps live in `MemberActivity` / `TeamActivity`, not on Member and Team. Member and
 * team reads use Prisma `include`, which returns every scalar of the model, so a column there would reach public
 * API responses (`GET v1/members/:uid` and the team reads that include members). A relation is returned only when
 * a query asks for it, and none does.
 */
const ACTIVITY_FIELDS = ['lastSeenAt', 'profileUpdatedAt'];

function modelFields(name: string) {
  const model = Prisma.dmmf.datamodel.models.find((candidate) => candidate.name === name);
  if (!model) throw new Error(`no Prisma model ${name}`);
  return model.fields;
}

describe('activation-email activity is not on Member or Team (LAB-3506)', () => {
  it.each(['Member', 'Team'])('%s has no activity scalar, only the opt-in `activity` relation', (name) => {
    const fields = modelFields(name);
    const scalars = fields.filter((field) => field.kind !== 'object').map((field) => field.name);
    for (const field of ACTIVITY_FIELDS) expect(scalars).not.toContain(field);
    expect(fields.find((field) => field.name === 'activity')).toEqual(
      expect.objectContaining({ kind: 'object', type: `${name}Activity` })
    );
  });

  it('the member response contract has no activity field', () => {
    const keys = Object.keys(ResponseMemberWithRelationsSchema.shape);
    for (const field of [...ACTIVITY_FIELDS, 'activity']) expect(keys).not.toContain(field);
  });

  describe('GET v1/members/:uid: the Prisma read it runs', () => {
    async function readArgs(query: Record<string, string | undefined>): Promise<unknown> {
      // As MemberController.findOne builds it.
      const builder = new PrismaQueryBuilder(
        prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema),
        ENABLED_RETRIEVAL_PROFILE
      );
      let built: Record<string, unknown> = {};
      try {
        built = builder.build(query as Record<string, string>) as Record<string, unknown>;
      } catch {
        // An unknown field is refused, which is also fine: then the read never runs with it.
        return null;
      }
      const findUniqueOrThrow = jest.fn().mockRejectedValue(new Error('stop after the query'));
      const service: any = Object.create(MembersService.prototype);
      Object.assign(service, { prisma: { member: { findUniqueOrThrow } }, logger: { error: jest.fn() } });
      await service.findOne('m1', built).catch(() => undefined);
      expect(findUniqueOrThrow).toHaveBeenCalledTimes(1);
      return findUniqueOrThrow.mock.calls[0][0];
    }

    it.each([{}, { with: 'activity' }, { select: 'activity.lastSeenAt' }, { select: 'lastSeenAt,profileUpdatedAt' }])(
      'never asks for the activity relation or its fields (query %j)',
      async (query) => {
        const args = await readArgs(query);
        const text = JSON.stringify(args ?? {});
        expect(text).not.toMatch(/"activity"|lastSeenAt|profileUpdatedAt/);
      }
    );
  });
});
