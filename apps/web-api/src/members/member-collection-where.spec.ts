import { MemberFilterQueryParams } from '@protocol-labs-network/contracts';

import { PROTOCOL_LABS_TEAM_UID } from '../team-news/team-news-public-list.config';
import { memberCollectionWhere } from './member-collection-where';
import { investorMemberWhere } from './member-investor-where';
import { directoryListedMemberWhere } from './member-visibility';
import { memberSearchWhere } from './member-search-where';

const NOW = new Date('2026-12-14T12:00:00.000Z');

const current = { OR: [{ endDate: null }, { endDate: { gte: NOW } }] };

const protocolLabs = {
  teamMemberRoles: {
    some: {
      AND: [
        current,
        {
          team: {
            OR: [{ uid: PROTOCOL_LABS_TEAM_UID }, { name: { equals: 'Protocol Labs', mode: 'insensitive' } }],
          },
        },
      ],
    },
  },
};

const roleWords = (words: string[]) => ({
  teamMemberRoles: {
    some: {
      AND: [current, { OR: words.map((word) => ({ role: { contains: word, mode: 'insensitive' } })) }],
    },
  },
});

describe('memberCollectionWhere', () => {
  it.each([undefined, '', 'staff'])('adds nothing for %p', (collection) => {
    expect(memberCollectionWhere(collection, NOW)).toBeUndefined();
  });

  it('matches a current role that contains founder, and leaves out Protocol Labs staff', () => {
    expect(memberCollectionWhere('founders', NOW)).toEqual({
      AND: [roleWords(['founder']), { NOT: protocolLabs }],
    });
  });

  it('matches researcher, scientist or professor, or a DeSci or BCI team, and leaves out market roles and Protocol Labs staff', () => {
    expect(memberCollectionWhere('researchers', NOW)).toEqual({
      AND: [
        {
          OR: [
            {
              teamMemberRoles: {
                some: {
                  AND: [
                    current,
                    {
                      OR: ['researcher', 'scientist', 'professor'].map((word) => ({
                        role: { contains: word, mode: 'insensitive' },
                      })),
                    },
                    { NOT: { OR: [{ role: { contains: 'market', mode: 'insensitive' } }] } },
                  ],
                },
              },
            },
            {
              teamMemberRoles: {
                some: {
                  AND: [
                    current,
                    {
                      team: {
                        industryTags: {
                          some: { title: { in: ['DeSci', 'BCI'], mode: 'insensitive' } },
                        },
                      },
                    },
                  ],
                },
              },
            },
          ],
        },
        { NOT: protocolLabs },
      ],
    });
  });

  it('keeps the investor rule and leaves out Protocol Labs staff', () => {
    expect(memberCollectionWhere('investors', NOW)).toEqual({
      AND: [investorMemberWhere(), { NOT: protocolLabs }],
    });
  });

  it('matches a current role on the Protocol Labs team', () => {
    expect(memberCollectionWhere('plStaff', NOW)).toEqual(protocolLabs);
  });
});

describe('memberSearchWhere collection', () => {
  it('narrows the shared where and leaves the roles filter on experience and project roles', async () => {
    jest.useFakeTimers().setSystemTime(NOW);
    const where = await memberSearchWhere({ $queryRaw: jest.fn() } as any, {
      collection: 'founders',
      roles: ['CTO'],
    });
    jest.useRealTimers();

    expect(where).toEqual({
      AND: [
        directoryListedMemberWhere(),
        {
          OR: [
            { teamMemberRoles: { some: { role: { in: ['CTO'], mode: 'insensitive' } } } },
            { experiences: { some: { title: { in: ['CTO'], mode: 'insensitive' } } } },
            { projectContributions: { some: { role: { in: ['CTO'], mode: 'insensitive' } } } },
          ],
        },
        memberCollectionWhere('founders', NOW),
      ],
    });
  });
});

describe('MemberFilterQueryParams collection', () => {
  it.each(['founders', 'researchers', 'investors', 'plStaff'])('accepts %s', (collection) => {
    expect(MemberFilterQueryParams.parse({ collection }).collection).toBe(collection);
  });

  it('rejects an unknown collection', () => {
    expect(() => MemberFilterQueryParams.parse({ collection: 'staff' })).toThrow();
  });
});
