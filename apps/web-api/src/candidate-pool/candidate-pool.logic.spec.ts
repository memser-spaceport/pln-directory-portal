import { JobSearchStatus } from '@prisma/client';
import {
  buildSearchText,
  completenessScore,
  eligibleAspirantWhere,
  matchesRoleKeywords,
  candidateHaystack,
  roleKeywords,
  sortPoolItems,
  yearsOfWork,
} from './candidate-pool.logic';

describe('candidate-pool.logic', () => {
  it('counts whole years from the first job and skips degrees', () => {
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    expect(
      yearsOfWork(
        [
          { title: 'MSc, Computer Science', startDate: new Date('2010-01-01') },
          { title: 'Backend Engineer', startDate: new Date('2024-01-01') },
        ],
        now
      )
    ).toBeGreaterThanOrEqual(2);
    expect(yearsOfWork([{ title: 'PhD, Cryptography', startDate: new Date('2020-01-01') }], now)).toBeNull();
  });

  it('scores seven signals and ignores a short skill list', () => {
    expect(
      completenessScore({
        bio: 'Hello',
        skillCount: 3,
        experienceCount: 1,
        hasCv: true,
        linkedinHandler: 'ada',
        githubHandler: null,
        hasLocation: true,
        title: 'Engineer',
      })
    ).toBe(1);
    expect(
      completenessScore({
        bio: '   ',
        skillCount: 2,
        experienceCount: 0,
        hasCv: false,
        linkedinHandler: null,
        githubHandler: null,
        hasLocation: false,
        title: null,
      })
    ).toBe(0);
  });

  it('sorts by completeness, then joined date, then uid', () => {
    const sorted = sortPoolItems([
      { uid: 'b', completenessScore: 0.5, joinedAt: '2026-01-02T00:00:00.000Z' },
      { uid: 'a', completenessScore: 1, joinedAt: '2026-01-01T00:00:00.000Z' },
      { uid: 'c', completenessScore: 0.5, joinedAt: '2026-01-02T00:00:00.000Z' },
    ]);
    expect(sorted.map((item) => item.uid)).toEqual(['a', 'c', 'b']);
  });

  it('builds search text from the profile and the CV', () => {
    expect(buildSearchText(['<p>Go</p>', null, 'libp2p'])).toBe('Go libp2p');
  });

  it('matches a role by its words, not by a score', () => {
    expect(roleKeywords('Senior Smart Contract Engineer')).toEqual(['smart', 'contract']);
    expect(matchesRoleKeywords('Solidity smart contract audits', roleKeywords('Senior Smart Contract Engineer'))).toBe(
      true
    );
    expect(matchesRoleKeywords('product design', roleKeywords('Senior Smart Contract Engineer'))).toBe(false);
  });

  it('searches what the page searches: name, title, company, place, skills and the search text, in lower case', () => {
    const item = { name: 'Lena H', title: 'CTO', company: 'N26', location: 'Berlin, Germany', country: 'Germany' };
    expect(candidateHaystack({ ...item, skills: ['Go', 'gRPC'], searchText: 'Libp2p' })).toBe(
      'lena h cto n26 berlin, germany germany go grpc libp2p'
    );
    const empty = { name: 'Lena', title: null, company: null, location: null, country: null };
    expect(candidateHaystack({ ...empty, skills: [], searchText: '' })).toBe('lena');
  });

  it('keeps job aspirants who are not marked not-looking', () => {
    const where = JSON.stringify(eligibleAspirantWhere());
    expect(where).toContain('job_aspirant');
    expect(where).toContain(JobSearchStatus.NOT_LOOKING);
    expect(where).toContain('REJECTED');
    expect(where).toContain('deletedAt');
  });
});
