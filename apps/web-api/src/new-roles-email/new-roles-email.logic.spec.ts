import * as forYouMatch from '../job-openings/job-openings-for-you-match';
import {
  applyLocationFilter,
  boardCategories,
  boardLocations,
  isRemoteLocation,
  locationKey,
  matchNewRoles,
  newSince,
  signalCategories,
  signalLocationFilter,
  signalTitleTokens,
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
const signal = (uid: string, at: Date, over: Partial<MatchFields> = {}, location: string[] = []): J3Signal => ({
  role: { ...fields(uid, over), location },
  at,
});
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
    it('keeps only roles in a signal category: a GTM/Marketing signal never matches an engineering role', () => {
      const signals = [
        signal('seen', day(1), { roleTitle: 'Growth Marketing Manager', roleCategory: 'GTM/Marketing' }),
      ];
      const candidates = [
        role('eng', day(9), {
          roleTitle: 'Senior Software Engineer - Go & Rust, Blockchain Infrastructure',
          roleCategory: 'Engineering',
        }),
        // Shares "marketing" with the signal title, but is not in a signal category.
        role('eng-marketing', day(8), { roleTitle: 'Marketing Engineer', roleCategory: 'Engineering' }),
        role('no-category', day(7), { roleTitle: 'Growth Marketer', roleCategory: null }),
        role('gtm', day(3), { roleTitle: 'Product Marketing Lead', roleCategory: 'GTM/Marketing' }),
      ];
      expect(match(candidates, { signals })).toEqual(['gtm']);
    });

    it('compares categories trimmed and case-blind', () => {
      const signals = [signal('seen', day(1), { roleCategory: ' engineering ' })];
      expect(match([role('r', day(3), { roleCategory: 'Engineering' })], { signals })).toEqual(['r']);
    });

    it('needs a shared title word within the category: no "Staff Scientist" for a "Product Engineer"', () => {
      const signals = [
        signal('eng', day(1), { roleTitle: 'Product Engineer', roleCategory: 'Engineering' }),
        signal('design', day(1), { roleTitle: 'Product Designer', roleCategory: 'Design' }),
      ];
      const candidates = [
        role('scientist', day(9), { roleTitle: 'Staff Scientist, Modeling Applications', roleCategory: 'Engineering' }),
        // Shares only the generic "engineer" with "Product Engineer", which has a specific word.
        role('backend', day(8), { roleTitle: 'Backend Engineer', roleCategory: 'Engineering' }),
        // Shares "product", but Product is not a signal category.
        role('pm', day(7), { roleTitle: 'Senior Product Manager', roleCategory: 'Product' }),
        role('product-eng', day(3), { roleTitle: 'Product Engineering Lead', roleCategory: 'Engineering' }),
        role('ux', day(2), { roleTitle: 'UX Designer', roleCategory: 'Design' }),
      ];
      expect(match(candidates, { signals })).toEqual(['product-eng', 'ux']);
    });

    it('ranks more shared title words above a newer weaker match, then newest, then uid', () => {
      const signals = [signal('seen', day(1), { roleTitle: 'Rust Protocol Engineer' })];
      const candidates = [
        role('weak-new', day(9), { roleTitle: 'Rust Engineer' }),
        role('strong-old', day(3), { roleTitle: 'Protocol Engineer (Rust)' }),
        role('weak-old', day(5), { roleTitle: 'Protocol Researcher' }),
        role('b-tie', day(6), { roleTitle: 'Rust Developer' }),
        role('a-tie', day(6), { roleTitle: 'Rust Developer' }),
      ];
      expect(match(candidates, { signals })).toEqual(['strong-old', 'weak-new', 'a-tie', 'b-tie', 'weak-old']);
    });

    it('counts generic job nouns only for a signal title that has no other word', () => {
      const generic = [signal('seen', day(1), { roleTitle: 'Engineer' })];
      const specific = [signal('seen', day(1), { roleTitle: 'Software Engineer' })];
      const candidates = [
        role('backend', day(5), { roleTitle: 'Backend Engineer' }),
        role('eng-manager', day(4), { roleTitle: 'Engineering Manager' }),
        role('software', day(3), { roleTitle: 'Software Developer' }),
        role('designer', day(2), { roleTitle: 'Designer' }),
      ];
      expect(match(candidates, { signals: generic })).toEqual(['backend', 'eng-manager']);
      expect(match(candidates, { signals: specific })).toEqual(['software']);
    });

    it('scores on titles only: category, department and seniority words do not count', () => {
      const signals = [
        signal('seen', day(1), { roleTitle: 'Rust Engineer', department: 'Protocol', seniority: 'Senior' }),
      ];
      const candidates = [
        role('dept', day(4), { roleTitle: 'Solidity Developer', department: 'Rust Team', seniority: 'Senior' }),
        role('category-word', day(3), { roleTitle: 'Engineering Program Lead', department: 'Protocol' }),
      ];
      expect(match(candidates, { signals })).toEqual([]);
    });

    it('skips the category gate when no signal role has a category', () => {
      const signals = [signal('seen', day(1), { roleCategory: null })];
      const candidates = [
        role('infra', day(4), { roleCategory: 'Protocol/Infra' }),
        role('none', day(3), { roleCategory: null }),
        role('other-title', day(5), { roleTitle: 'Go Engineer', roleCategory: 'Engineering' }),
      ];
      expect(match(candidates, { signals })).toEqual(['infra', 'none']);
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
        // 1 signal title per match × 2 + 2 candidates, not 2 × (1 + 2).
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

  describe('signalTitleTokens', () => {
    it('drops generic job nouns from a title that has another word, keeps them in a title that has none', () => {
      const signals = [
        signal('a', day(1), { roleTitle: 'Senior Engineering Manager, Payments' }),
        signal('b', day(1), { roleTitle: 'Developer' }),
        signal('c', day(1), { roleTitle: 'Product Analysts' }),
      ];
      expect([...signalTitleTokens(signals)].sort()).toEqual(['developer', 'payments', 'product']);
    });
  });

  describe('signalCategories', () => {
    it('lists each signal category once, trimmed, ignoring empty ones', () => {
      const signals = [
        signal('a', day(1), { roleCategory: 'Engineering ' }),
        signal('b', day(1), { roleCategory: 'engineering' }),
        signal('c', day(1), { roleCategory: 'Design' }),
        signal('d', day(1), { roleCategory: ' ' }),
        signal('e', day(1), { roleCategory: null }),
      ];
      expect(signalCategories(signals)).toEqual(['Engineering', 'Design']);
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
    it('lists the matched roles’ categories that are signal categories, most roles first', () => {
      expect(
        boardCategories(
          [
            { roleCategory: 'Design' },
            { roleCategory: 'Engineering' },
            { roleCategory: 'Engineering' },
            { roleCategory: 'ML/AI' },
          ],
          ['engineering', 'Design', 'GTM/Marketing']
        )
      ).toEqual(['Engineering', 'Design']);
    });

    it('is null when a matched role has no category, so the board link is not filtered', () => {
      expect(boardCategories([{ roleCategory: 'Engineering' }, { roleCategory: null }], ['Engineering'])).toBeNull();
    });

    it('is empty when no signal role has a category', () => {
      expect(boardCategories([{ roleCategory: 'Engineering' }], [])).toEqual([]);
    });
  });

  describe('location filter (LAB-3535)', () => {
    const at = (uid: string, location: string[], when = day(1)) => signal(uid, when, {}, location);
    const filterOf = (signals: J3Signal[]) => signalLocationFilter(signals);
    const kept = (signals: J3Signal[], candidates: J3CandidateRole[]) =>
      applyLocationFilter(candidates, filterOf(signals)).map((r) => r.uid);
    const candidates = () => [
      role('berlin', day(9), { location: ['Berlin'] }),
      role('nyc', day(8), { location: ['New York'] }),
      role('remote', day(7), { location: ['Remote - EU'] }),
      // A place outside the shared ones plus a remote entry: only the remote rule keeps it.
      role('nyc-or-remote', day(7), { location: ['New York', 'Remote'] }),
      role('remote-mode', day(6), { location: ['Lisbon'], workMode: 'distributed' }),
      role('unknown', day(5), { location: [] }),
      role('blank', day(4), { location: ['  '] }),
    ];

    it('normalizes entries: trimmed, lower case, inner spaces collapsed', () => {
      expect(locationKey('  New   York ')).toBe('new york');
      expect(filterOf([at('a', ['New York']), at('b', [' new  york'])])).toEqual({
        applied: true,
        locations: ['new york'],
        locatedSignalRoleCount: 2,
      });
    });

    it('two distinct roles in one location keep only that location, remote roles and roles with no location', () => {
      const signals = [at('a', ['Berlin']), at('b', ['berlin', 'Remote'])];
      expect(kept(signals, candidates())).toEqual([
        'berlin',
        'remote',
        'nyc-or-remote',
        'remote-mode',
        'unknown',
        'blank',
      ]);
    });

    it('keeps a remote role with the filter on (R5), whatever word marks it', () => {
      const signals = [at('a', ['Berlin']), at('b', ['Berlin'])];
      const remote = ['Remote', 'Anywhere', 'Worldwide', 'Work from Home', 'WFH (US hours)', 'remote-first'];
      const roles = remote.map((place, i) => role(`r${i}`, day(9), { location: [place] }));
      expect(kept(signals, roles)).toHaveLength(remote.length);
      expect(remote.map((place) => isRemoteLocation(locationKey(place)))).toEqual(remote.map(() => true));
      expect(isRemoteLocation(locationKey('Remoteville'))).toBe(false);
    });

    it('leaves the matches unchanged when the roles show different locations (R4)', () => {
      const filter = filterOf([at('a', ['Berlin']), at('b', ['New York'])]);
      expect(filter).toEqual({ applied: false, locations: [], locatedSignalRoleCount: 2 });
      expect(applyLocationFilter(candidates(), filter)).toHaveLength(candidates().length);
    });

    it('counts a role once: two signals on one role leave the matches unchanged (R4)', () => {
      const signals = [at('a', ['Berlin']), at('a', ['Berlin'], day(2))];
      expect(filterOf(signals)).toEqual({ applied: false, locations: [], locatedSignalRoleCount: 1 });
      expect(kept(signals, candidates())).toHaveLength(candidates().length);
    });

    it('needs 2 located roles: remote, empty and blank entries do not make a role located', () => {
      const signals = [at('a', ['Berlin']), at('b', ['Remote']), at('c', []), at('d', [' '])];
      expect(filterOf(signals)).toEqual({ applied: false, locations: [], locatedSignalRoleCount: 1 });
    });

    it('uses the places every located role shares, and ignores remote entries when building them', () => {
      const signals = [
        at('a', ['Berlin', 'London', 'Remote']),
        at('b', ['London', 'Berlin', 'Paris']),
        at('c', ['Worldwide']),
        at('d', ['london', 'Berlin']),
      ];
      expect(filterOf(signals)).toEqual({ applied: true, locations: ['berlin', 'london'], locatedSignalRoleCount: 3 });
      const roles = [
        role('london', day(9), { location: ['Munich', 'London'] }),
        role('paris', day(8), { location: ['Paris'] }),
      ];
      expect(kept(signals, roles)).toEqual(['london']);
    });

    it('is off when one located role shares no place with the others', () => {
      const signals = [at('a', ['Berlin']), at('b', ['Berlin']), at('c', ['Paris'])];
      expect(filterOf(signals).applied).toBe(false);
    });

    it('keeps the ranked order of the matches it keeps', () => {
      const signals = [
        signal('s1', day(1), { roleTitle: 'Rust Protocol Engineer' }, ['Berlin']),
        signal('s2', day(1), {}, ['Berlin']),
      ];
      const ranked = matchNewRoles({
        signals,
        candidates: [
          role('nyc', day(9), { roleTitle: 'Rust Protocol Engineer', location: ['New York'] }),
          role('weak-new', day(8), { location: ['Berlin'] }),
          role('strong-old', day(3), { roleTitle: 'Protocol Engineer (Rust)', location: ['Berlin'] }),
        ],
        since: day(1),
        appliedRoleUids: new Set(),
        ownTeamUids: new Set(),
      });
      expect(ranked.map((r) => r.uid)).toEqual(['nyc', 'strong-old', 'weak-new']);
      expect(applyLocationFilter(ranked, filterOf(signals)).map((r) => r.uid)).toEqual(['strong-old', 'weak-new']);
    });
  });

  describe('boardLocations', () => {
    const r = (location: string[]) => ({ location });

    it('lists the stored entries that are a shared place or remote, most roles first', () => {
      expect(boardLocations([r(['Berlin ', 'Munich']), r(['Remote']), r(['Berlin ', 'Remote'])], ['berlin'])).toEqual([
        'Berlin ',
        'Remote',
      ]);
    });

    it('is null when the filter is off, a matched role has no location, or a value has the separator', () => {
      expect(boardLocations([r(['Berlin'])], [])).toBeNull();
      expect(boardLocations([r(['Berlin']), r([])], ['berlin'])).toBeNull();
      // Remote only by work mode: its stored entry is another place, so the board filter would hide it.
      expect(boardLocations([r(['Berlin']), r(['Lisbon'])], ['berlin'])).toBeNull();
      expect(boardLocations([r(['Berlin|Brandenburg'])], ['berlin|brandenburg'])).toBeNull();
    });
  });
});
