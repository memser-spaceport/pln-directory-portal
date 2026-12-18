import { partnerCallback, partnerOrigins } from './partner-origins';

describe('partnerOrigins', () => {
  it('reads name=origin pairs for partners LabOS knows', () => {
    expect(partnerOrigins('neuro-atlas=https://www.plneuro.xyz, neuro-atlas=http://localhost:3000')).toEqual([
      { partner: 'neuro-atlas', origin: 'https://www.plneuro.xyz' },
      { partner: 'neuro-atlas', origin: 'http://localhost:3000' },
    ]);
  });

  it.each([
    ['an unknown partner', 'someone=https://example.com'],
    ['plain http off localhost', 'neuro-atlas=http://www.plneuro.xyz'],
    ['an origin with a path', 'neuro-atlas=https://www.plneuro.xyz/app'],
    ['credentials', 'neuro-atlas=https://user:pass@www.plneuro.xyz'],
    ['no name', '=https://www.plneuro.xyz'],
    ['not a URL', 'neuro-atlas=plneuro'],
  ])('ignores %s', (_case, raw) => {
    expect(partnerOrigins(raw)).toEqual([]);
  });
});

describe('partnerCallback', () => {
  const raw = 'neuro-atlas=https://www.plneuro.xyz';

  it('allows a callback on a listed origin', () => {
    const result = partnerCallback('https://www.plneuro.xyz/neuro-atlas/api/labos/callback', raw);
    expect(result?.partner).toBe('neuro-atlas');
    expect(result?.url.pathname).toBe('/neuro-atlas/api/labos/callback');
  });

  it.each([
    'https://evil.example/neuro-atlas/api/labos/callback',
    'https://www.plneuro.xyz.evil.example/callback',
    'https://user@www.plneuro.xyz/callback',
    'not a url',
    '',
    undefined,
  ])('refuses %p', (value) => {
    expect(partnerCallback(value, raw)).toBeNull();
  });
});
