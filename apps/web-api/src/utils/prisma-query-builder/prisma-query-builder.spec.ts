import { PrismaQueryableFields } from './prisma-fields';
import { PrismaQueryBuilder } from './prisma-query-builder';

describe('PrismaQueryBuilder member contact fields', () => {
  const member: PrismaQueryableFields = {
    uid: { _type: 'string' },
    name: { _type: 'string' },
    email: { _type: 'string' },
    telegramHandler: { _type: 'string', _nullable: true },
    discordHandler: { _type: 'string', _nullable: true },
  };
  const memberFields: PrismaQueryableFields = {
    ...member,
    teamMemberRoles: { _many: true, role: { _type: 'string' } },
  };
  const teamFields: PrismaQueryableFields = {
    name: { _type: 'string' },
    teamMemberRoles: { _many: true, role: { _type: 'string' }, member },
  };
  const contactFields: PrismaQueryableFields = { email: { _type: 'string' }, name: { _type: 'string' } };

  it('ignores filters on member contact fields', () => {
    const query = new PrismaQueryBuilder(memberFields).build({
      email__startswith: 'a',
      telegramHandler__gt: 'm',
      discordHandler: 'someone',
      name__istartswith: 'An',
    });

    expect(query.where).toEqual({ name: { startsWith: 'An', mode: 'insensitive' } });
  });

  it('ignores ordering and distinct on member contact fields', () => {
    const query = new PrismaQueryBuilder(memberFields).build({ orderBy: 'email,-name', distinct: 'email' });

    expect(query.orderBy).toEqual([{ name: 'desc' }]);
    expect(query.distinct).toBeUndefined();
  });

  it('ignores filters on the contact fields of a nested member', () => {
    const query = new PrismaQueryBuilder(teamFields).build({
      'teamMemberRoles.member.email__startswith': 'a',
      name: 'Protocol Labs',
    });

    expect(query.where).toEqual({ name: 'Protocol Labs' });
  });

  it('still lets contact fields be selected', () => {
    const query = new PrismaQueryBuilder(memberFields).build({ select: 'uid,email' });

    expect(query.select).toEqual({ uid: true, email: true });
  });

  it('leaves an email field alone on a record that is not a member', () => {
    const query = new PrismaQueryBuilder(contactFields).build({ email: 'a@b.co' });

    expect(query.where).toEqual({ email: 'a@b.co' });
  });
});
