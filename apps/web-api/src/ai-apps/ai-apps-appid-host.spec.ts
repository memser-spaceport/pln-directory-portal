import { DeployAppSchema } from './dto/deploy-app.dto';

describe('DeployAppSchema appId host safety', () => {
  const base = { name: 'App', deploymentId: 'd-1' };
  const ok = (appId: string) => DeployAppSchema.safeParse({ ...base, appId }).success;

  it('accepts ids whose host label equals the id', () => {
    expect(ok('my-app')).toBe(true);
    expect(ok('a'.repeat(55))).toBe(true);
  });

  it('rejects trailing hyphen, -preview suffix and ids too long for the host label', () => {
    expect(ok('auth-')).toBe(false);
    expect(ok('foo-preview')).toBe(false);
    expect(ok('a'.repeat(56))).toBe(false);
  });
});
