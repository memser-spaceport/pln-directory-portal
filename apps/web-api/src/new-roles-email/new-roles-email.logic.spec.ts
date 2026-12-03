import * as forYouMatch from '../job-openings/job-openings-for-you-match';
import {
  boardCategories,
  matchNewRoles,
  newSince,
  topRoleCategories,
  type J3CandidateRole,
  type J3Signal,
  type MatchFields,
} from './new-roles-email.logic';

const day = (n: number) => new Date(Date.UTC(2026, 10, n, 12));

const fields = (uid: string, over: Partial<MatchFields> = {}): MatchFields => ({
  uid,
  roleTitle: 'Rust Engineer',
  roleCategory: 'Engineering',
  department: null,
  seniority: null,
  ...over,
});
const signal = (uid: string, at: Date, over: Partial<MatchFields> = {}): J3Signal => ({ role: fields(uid, over), at });
const role = (uid: string, publishedAt: Date | null, over: Partial<J3CandidateRole> = {}): J3CandidateRole => ({
  ...fields(uid),
  teamUid: 'beta',
  location: [],
  publishedAt,
  team: { uid: 'beta', name: 'Beta', logo: null },
  ...over,
});

const match = (candidates: J3CandidateRole[], over: Partial<Parameters<typeof matchNewRoles>[0]> = {}) =>
  matchNewRoles({
    signals: [signal('seen', day(1))],
    candidates,
    since: day(1),
    appliedRoleUids: new Set(),
    ownTeamUids: new Set(),
    ...over,
  }).map((r) => r.uid);

describe('J3 matching (LAB-3505)', () => {
  describe('newSince', () => {
    it('is null without a signal', () => {
      expect(newSince(day(10), [])).toBeNull();
    });

    it('is the newest signal when the member has no lastSeenAt', () => {
      expect(newSince(null, [signal('a', day(2)), signal('b', day(5))])).toEqual(day(5));
    });

    it('is the last visit when it is after the newest signal', () => {
      expect(newSince(day(9), [signal('a', day(5))])).toEqual(day(9));
    });

    it('is the newest signal when lastSeenAt is older (collected only since LAB-3506)', () => {
      expect(newSince(day(1), [signal('a', day(5))])).toEqual(day(5));
    });
  });

  describe('matchNewRoles', () => {
    it('keeps roles that share a word with a signal role, newest first', () => {
      const candidates = [
        role('older', day(3), { roleTitle: 'Backend Engineer', roleCategory: 'Engineering' }),
        role('newer', day(6), { roleTitle: 'Rust Developer', roleCategory: null }),
        role('design', day(7), { roleTitle: 'Product Designer', roleCategory: 'Design' }),
      ];
      expect(match(candidates)).toEqual(['newer', 'older']);
    });

    it('matches on the signal department too, by word prefix', () => {
      const signals = [signal('seen', day(1), { roleTitle: 'Analyst', roleCategory: null, department: 'Marketing' })];
      expect(match([role('m', day(4), { roleTitle: 'Marketing Manager', roleCategory: null })], { signals })).toEqual([
        'm',
      ]);
    });

    it('drops roles published at or before `since` and roles never published', () => {
      expect(match([role('at', day(1)), role('before', day(0)), role('never', null), role('after', day(2))])).toEqual([
        'after',
      ]);
    });

    it('drops roles of the member’s own teams', () => {
      expect(
        match([role('own', day(3), { teamUid: 'acme' }), role('other', day(3))], { ownTeamUids: new Set(['acme']) })
      ).toEqual(['other']);
    });

    it('drops roles the member applied to and the signal roles themselves', () => {
      const candidates = [role('applied', day(3)), role('seen', day(3)), role('fresh', day(3))];
      expect(match(candidates, { appliedRoleUids: new Set(['applied']) })).toEqual(['fresh']);
    });

    it('drops roles without a team', () => {
      expect(match([role('orphan', day(3), { teamUid: null, team: null })])).toEqual([]);
    });

    it('works out each candidate’s words once, however many members it is matched against', () => {
      const candidates = [role('a', day(3)), role('b', day(4))];
      const spy = jest.spyOn(forYouMatch, 'tokenizeJobMatchText');
      try {
        expect(match(candidates)).toEqual(['b', 'a']);
        expect(match(candidates)).toEqual(['b', 'a']);
        // 2 signal tokenizations + 2 candidates, not 2 × (1 + 2).
        expect(spy).toHaveBeenCalledTimes(4);
      } finally {
        spy.mockRestore();
      }
    });

    it('matches nothing when the signal roles carry only non-discriminating words', () => {
      const signals = [signal('seen', day(1), { roleTitle: 'Senior Lead', roleCategory: null })];
      expect(match([role('any', day(3), { roleTitle: 'Senior Lead Engineer' })], { signals })).toEqual([]);
    });
  });

  describe('topRoleCategories', () => {
    it('names the 2 most frequent categories of the distinct signal roles', () => {
      const signals = [
        signal('a', day(1), { roleCategory: 'Design' }),
        // The same role saved and applied to counts once.
        signal('a', day(2), { roleCategory: 'Design' }),
        signal('b', day(1), { roleCategory: 'Engineering' }),
        signal('c', day(1), { roleCategory: 'Engineering' }),
        signal('d', day(1), { roleCategory: 'Operations' }),
        signal('e', day(1), { roleCategory: null }),
      ];
      expect(topRoleCategories(signals)).toEqual(['Engineering', 'Design']);
    });

    it('breaks a tie by name and is empty when no role has a category', () => {
      expect(
        topRoleCategories([signal('a', day(1), { roleCategory: 'Ops' }), signal('b', day(1), { roleCategory: 'Data' })])
      ).toEqual(['Data', 'Ops']);
      expect(topRoleCategories([signal('a', day(1), { roleCategory: ' ' })])).toEqual([]);
    });
  });

  describe('boardCategories', () => {
    it('lists every category of the matched roles, most roles first', () => {
      expect(
        boardCategories([{ roleCategory: 'Design' }, { roleCategory: 'Engineering' }, { roleCategory: 'Engineering' }])
      ).toEqual(['Engineering', 'Design']);
    });

    it('is null when a matched role has no category, so the board link is not filtered', () => {
      expect(boardCategories([{ roleCategory: 'Engineering' }, { roleCategory: null }])).toBeNull();
    });
  });
});
