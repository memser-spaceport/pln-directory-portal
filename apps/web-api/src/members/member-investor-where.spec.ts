import { investorMemberWhere } from './member-investor-where';

/**
 * Pins the member directory's "Show all Investors" filter, moved out of `MembersService.searchMembers` unchanged for
 * F1 (LAB-3504). A change here changes who the directory lists as investors and who F1 counts as one.
 */
describe('investorMemberWhere', () => {
  const where = investorMemberWhere();
  const [policyRule, secRules, fundRule, angelRule, angelAndFundRule] = (where.AND as object[]) ?? [];

  it('needs an investor policy, with isInvestor true or unset', () => {
    const policy = {
      policyAssignmentsV2: { some: { policy: { role: { equals: 'investor', mode: 'insensitive' } } } },
    };
    expect(policyRule).toEqual({
      OR: [{ AND: [{ isInvestor: true }, policy] }, { AND: [policy, { isInvestor: null }] }],
    });
  });

  it('needs SEC rules accepted and an investor type', () => {
    expect(secRules).toEqual({
      AND: [{ investorProfile: { secRulesAccepted: true } }, { investorProfile: { type: { not: null } } }],
    });
  });

  it('needs a fund team for FUND, a filled profile for ANGEL, and either for ANGEL_AND_FUND', () => {
    const fundTeam = { teamMemberRoles: { some: { investmentTeam: true, team: { isFund: true } } } };
    const filled = {
      investorProfile: {
        OR: [
          { investInStartupStages: { isEmpty: false } },
          { typicalCheckSize: { not: null, gt: 0 } },
          { investmentFocus: { isEmpty: false } },
        ],
      },
    };
    expect(fundRule).toEqual({
      OR: [
        { investorProfile: { OR: [{ type: { not: 'FUND' } }, { type: { equals: null } }] } },
        { AND: [{ investorProfile: { type: 'FUND' } }, fundTeam] },
      ],
    });
    expect(angelRule).toEqual({
      OR: [
        { investorProfile: { OR: [{ type: { not: 'ANGEL' } }, { type: { equals: null } }] } },
        { AND: [{ investorProfile: { type: 'ANGEL' } }, filled] },
      ],
    });
    expect(angelAndFundRule).toEqual({
      OR: [
        { investorProfile: { OR: [{ type: { not: 'ANGEL_AND_FUND' } }, { type: { equals: null } }] } },
        { AND: [{ investorProfile: { type: 'ANGEL_AND_FUND' } }, { OR: [fundTeam, filled] }] },
      ],
    });
    expect(where.AND).toHaveLength(5);
  });
});
