import {
  DEFAULT_MEMBER_SERVICES_EMAIL,
  MEMBER_SERVICES_SENDER_NAME,
  defaultMemberServicesFrom,
  ensureMemberServicesFrom,
  memberServicesFromAddress,
  withDefaultMemberServicesFrom,
} from './member-services-from';

const NAMED = `"${MEMBER_SERVICES_SENDER_NAME}" <ops@plnetwork.io>`;

describe('memberServicesFromAddress', () => {
  it('uses the digest display name and keeps the mailbox', () => {
    expect(memberServicesFromAddress('ops@plnetwork.io')).toBe(NAMED);
    expect(memberServicesFromAddress('  ops@plnetwork.io  ')).toBe(NAMED);
    expect(memberServicesFromAddress('"Other" <ops@plnetwork.io>')).toBe(NAMED);
    expect(memberServicesFromAddress('')).toBe('');
    expect(memberServicesFromAddress(null)).toBe('');
  });
});

describe('defaultMemberServicesFrom', () => {
  const env = process.env.SES_SOURCE_EMAIL;

  afterEach(() => {
    if (env === undefined) delete process.env.SES_SOURCE_EMAIL;
    else process.env.SES_SOURCE_EMAIL = env;
  });

  it('uses SES_SOURCE_EMAIL when it is set', () => {
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    expect(defaultMemberServicesFrom(DEFAULT_MEMBER_SERVICES_EMAIL)).toBe(
      `"${MEMBER_SERVICES_SENDER_NAME}" <labos@example.com>`
    );
  });

  it('uses the fallback mailbox when SES_SOURCE_EMAIL is unset', () => {
    delete process.env.SES_SOURCE_EMAIL;
    expect(defaultMemberServicesFrom(DEFAULT_MEMBER_SERVICES_EMAIL)).toBe(
      `"${MEMBER_SERVICES_SENDER_NAME}" <${DEFAULT_MEMBER_SERVICES_EMAIL}>`
    );
    expect(defaultMemberServicesFrom()).toBe('');
  });
});

describe('ensureMemberServicesFrom', () => {
  const env = process.env.SES_SOURCE_EMAIL;

  afterEach(() => {
    if (env === undefined) delete process.env.SES_SOURCE_EMAIL;
    else process.env.SES_SOURCE_EMAIL = env;
  });

  it('names the shared mailbox and leaves a different sender', () => {
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    expect(ensureMemberServicesFrom('labos@example.com')).toBe(
      `"${MEMBER_SERVICES_SENDER_NAME}" <labos@example.com>`
    );
    expect(ensureMemberServicesFrom(DEFAULT_MEMBER_SERVICES_EMAIL)).toBe(
      `"${MEMBER_SERVICES_SENDER_NAME}" <${DEFAULT_MEMBER_SERVICES_EMAIL}>`
    );
    expect(ensureMemberServicesFrom('"Remi Antczak" <remi@plnetwork.io>')).toBe(
      '"Remi Antczak" <remi@plnetwork.io>'
    );
    expect(ensureMemberServicesFrom('pldemoday@protocol.ai')).toBe('pldemoday@protocol.ai');
    expect(ensureMemberServicesFrom('')).toBe('');
  });
});

describe('withDefaultMemberServicesFrom', () => {
  const env = process.env.SES_SOURCE_EMAIL;

  afterEach(() => {
    if (env === undefined) delete process.env.SES_SOURCE_EMAIL;
    else process.env.SES_SOURCE_EMAIL = env;
  });

  it('sets the shared From header when an email omits it', () => {
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    expect(
      withDefaultMemberServicesFrom({
        deliveryChannel: 'EMAIL',
        recipientsInfo: { to: ['a@example.com'] },
      })
    ).toEqual({
      deliveryChannel: 'EMAIL',
      recipientsInfo: { to: ['a@example.com'], from: `"${MEMBER_SERVICES_SENDER_NAME}" <labos@example.com>` },
    });
  });

  it('leaves a named sender, a different mailbox, and non-email payloads', () => {
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    const named = {
      deliveryChannel: 'EMAIL',
      recipientsInfo: { from: '"PL Capital, Netholabs SPV" <netholabsspv@plcapital.xyz>' },
    };
    const demoDay = { deliveryChannel: 'EMAIL', recipientsInfo: { from: 'pldemoday@protocol.ai' } };
    const telegram = { deliveryChannel: 'TELEGRAM', recipientsInfo: {} };
    expect(withDefaultMemberServicesFrom(named)).toBe(named);
    expect(withDefaultMemberServicesFrom(demoDay)).toBe(demoDay);
    expect(withDefaultMemberServicesFrom(telegram)).toBe(telegram);
  });

  it('leaves an email with no from when SES_SOURCE_EMAIL is unset', () => {
    delete process.env.SES_SOURCE_EMAIL;
    const payload = { deliveryChannel: 'EMAIL', recipientsInfo: { to: ['a@example.com'] } };
    expect(withDefaultMemberServicesFrom(payload)).toBe(payload);
  });
});
