import { matchesPublicPath } from './ai-apps-public-paths';

describe('matchesPublicPath glob matching', () => {
  it('matches literal, wildcard and slash-spanning patterns', () => {
    expect(matchesPublicPath(['/docs/*'], '/docs/a/b')).toBe(true);
    expect(matchesPublicPath(['/api/*/health'], '/api/v1/x/health')).toBe(true);
    expect(matchesPublicPath(['/docs/*'], '/other/a')).toBe(false);
    expect(matchesPublicPath(['/a/b'], '/a/b/c')).toBe(false);
  });

  it('answers a many-wildcard pattern against a long non-matching path without catastrophic backtracking', () => {
    const started = Date.now();
    const pattern = `/api/${'a*'.repeat(30)}b`;
    expect(matchesPublicPath([pattern], `/api/${'a'.repeat(2000)}`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
