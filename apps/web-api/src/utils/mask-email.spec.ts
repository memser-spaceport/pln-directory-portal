import { maskEmail, redactEmails } from './mask-email';

describe('maskEmail', () => {
  it('keeps three letters of the name and hides the middle of the domain', () => {
    expect(maskEmail('maya.lopez@example.com')).toBe('may*******@ex****le.com');
  });
});

describe('redactEmails (LAB-3728)', () => {
  it('replaces every address in a text', () => {
    expect(redactEmails('Email address is not verified: maya@example.com, bob+x@mail.co.uk')).toBe(
      'Email address is not verified: [email], [email]'
    );
  });

  it('leaves a text with no address as it is', () => {
    expect(redactEmails('Rate exceeded')).toBe('Rate exceeded');
    expect(redactEmails('')).toBe('');
  });

  it('does not throw on a value that is not a string: null and undefined give an empty text, the rest their string form', () => {
    expect(redactEmails(null)).toBe('');
    expect(redactEmails(undefined)).toBe('');
    expect(redactEmails(400)).toBe('400');
    expect(redactEmails({})).toBe('[object Object]');
  });

  // About 30 ms; the regex with a 2,000-character name part takes about 850 ms, and an unbounded one 20 s.
  it('finishes quickly on 200,000 characters with no @', () => {
    const text = 'a'.repeat(200_000);
    const started = Date.now();
    expect(redactEmails(text)).toBe(text);
    expect(redactEmails('a.b '.repeat(50_000))).toHaveLength(200_000);
    expect(Date.now() - started).toBeLessThan(300);
  });
});
