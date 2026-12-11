import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { AddDealEmailRunner } from './add-deal-email.runner';

/** The F2 rule over the in-memory Prisma, which evaluates the real `where` arguments. */

type Row = Record<string, unknown>;

const team = (uid: string, over: Row = {}): Row => ({
  uid,
  name: uid,
  shortDescription: null,
  status: 'ACTIVE',
  accessLevel: 'L1',
  ...over,
});
const project = (maintainingTeamUid: string, over: Row = {}): Row => ({
  uid: `p-${maintainingTeamUid}`,
  maintainingTeamUid,
  isDeleted: false,
  ...over,
});
function setup(tables: { teams?: Row[]; projects?: Row[]; deals?: Row[]; submissions?: Row[] } = {}) {
  const teams = tables.teams ?? [team('acme')];
  const db = new InMemoryPrisma({
    team: teams,
    project: tables.projects ?? teams.map(({ uid }) => project(String(uid))),
    deal: tables.deals ?? [],
    dealSubmission: tables.submissions ?? [],
  });
  return new AddDealEmailRunner(db.client() as never);
}

/** Each checked team's first failed check; null when the rule applies. */
const failed = async (rule: AddDealEmailRunner, teamUids: string[] | null = null) =>
  Object.fromEntries([...(await rule.teams(teamUids))].map(([uid, entry]) => [uid, entry.failed]));

describe('AddDealEmailRunner (LAB-3598)', () => {
  it('applies to a network team with a product and no deal', async () => {
    const rule = setup({ teams: [team('acme', { name: 'Acme', shortDescription: 'Storage' })] });
    expect([...(await rule.teams(null)).values()]).toEqual([
      { uid: 'acme', name: 'Acme', shortDescription: 'Storage', failed: null },
    ]);
  });

  it('takes live teams that are not L0 (no access level counts as public)', async () => {
    const rule = setup({
      teams: [
        team('gone', { status: 'INACTIVE' }),
        team('hidden', { accessLevel: 'L0' }),
        team('none', { accessLevel: null }),
      ],
    });
    expect(await failed(rule)).toEqual({ hidden: 'not-network-team', none: null });
    expect(await failed(rule, ['gone', 'hidden', 'nobody'])).toEqual({ hidden: 'not-network-team' });
  });

  it('needs a maintained project that is not deleted', async () => {
    const rule = setup({
      teams: [team('bare'), team('deleted')],
      projects: [project('deleted', { isDeleted: true }), project('other')],
    });
    expect(await failed(rule)).toEqual({});
    expect(await failed(rule, ['bare', 'deleted'])).toEqual({ bare: 'no-product', deleted: 'no-product' });
  });

  it.each([
    ['DRAFT', 'deal-listed'],
    ['ACTIVE', 'deal-listed'],
    ['DEACTIVATED', null],
  ])('a %s deal of the team gives %s', async (dealStatus, expected) => {
    const rule = setup({ deals: [{ uid: 'd', vendorTeamUid: 'acme', status: dealStatus }] });
    expect(await failed(rule)).toEqual({ acme: expected });
  });

  it('finds a listed deal next to a deactivated one, and ignores a deal of another team or of no team', async () => {
    const rule = setup({
      teams: [team('acme'), team('beta')],
      deals: [
        { uid: 'd1', vendorTeamUid: 'acme', status: 'DEACTIVATED' },
        { uid: 'd2', vendorTeamUid: 'acme', status: 'ACTIVE' },
        { uid: 'd3', vendorTeamUid: null, vendorName: 'Somebody else', status: 'ACTIVE' },
      ],
    });
    expect(await failed(rule)).toEqual({ acme: 'deal-listed', beta: null });
  });

  it.each([
    ['an open submission as author', { authorTeamUid: 'acme', status: 'OPEN' }, 'deal-submitted'],
    ['an open submission as vendor', { vendorTeamUid: 'acme', status: 'OPEN' }, 'deal-submitted'],
    ['a rejected submission', { authorTeamUid: 'acme', vendorTeamUid: 'acme', status: 'REJECTED' }, null],
    ['an approved submission as author', { authorTeamUid: 'acme', status: 'APPROVED' }, 'deal-listed'],
    ['an open submission that names only the vendor', { vendorName: ' ACME ', status: 'OPEN' }, 'deal-submitted'],
    ['a rejected submission that names only the vendor', { vendorName: 'acme', status: 'REJECTED' }, null],
    ['an open submission that names another vendor', { vendorName: 'acme labs', status: 'OPEN' }, null],
    [
      'an open submission of that name linked to another team',
      { vendorName: 'acme', vendorTeamUid: 'other', status: 'OPEN' },
      null,
    ],
  ])('%s', async (_label, submission, expected) => {
    const rule = setup({ submissions: [{ uid: 's', ...submission }] });
    expect(await failed(rule)).toEqual({ acme: expected });
  });

  it.each([
    ['a draft deal that names only the vendor', { vendorName: 'Acme', status: 'DRAFT' }, 'deal-listed'],
    ['an active deal that names only the vendor', { vendorName: '  aCME ', status: 'ACTIVE' }, 'deal-listed'],
    ['a deactivated deal that names only the vendor', { vendorName: 'Acme', status: 'DEACTIVATED' }, null],
    [
      'an active deal of that name linked to another team',
      { vendorName: 'Acme', vendorTeamUid: 'b', status: 'ACTIVE' },
      null,
    ],
  ])('%s', async (_label, deal, expected) => {
    const rule = setup({ teams: [team('acme', { name: 'ACME ' })], deals: [{ uid: 'd', ...deal }] });
    expect(await failed(rule)).toEqual({ acme: expected });
  });

  it('does not apply after a deal is approved from the form: linked to no team, with the submission approved', async () => {
    const rule = setup({
      deals: [{ uid: 'd', vendorName: 'acme', vendorTeamUid: null, status: 'ACTIVE' }],
      submissions: [{ uid: 's', authorTeamUid: 'acme', vendorTeamUid: null, status: 'APPROVED' }],
    });
    expect(await failed(rule)).toEqual({ acme: 'deal-listed' });
  });

  it('counts an approved submission next to an open one as a listed deal', async () => {
    const rule = setup({
      submissions: [
        { uid: 's1', authorTeamUid: 'acme', status: 'OPEN' },
        { uid: 's2', authorTeamUid: 'acme', status: 'APPROVED' },
      ],
    });
    expect(await failed(rule)).toEqual({ acme: 'deal-listed' });
  });
});
