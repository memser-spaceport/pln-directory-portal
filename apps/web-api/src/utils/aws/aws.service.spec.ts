const sendRawEmail = jest.fn();
const sendTemplatedEmail = jest.fn();
jest.mock('aws-sdk', () => ({
  __esModule: true,
  default: { SES: jest.fn().mockImplementation(() => ({ sendRawEmail, sendTemplatedEmail })) },
}));

import { AwsService } from './aws.service';

describe('AwsService.sendHtmlEmail', () => {
  const env = { ...process.env };
  const args = {
    from: 'directory@example.com',
    to: ['candidate@example.com'],
    subject: 'Hello',
    html: '<p>Hi</p>',
    text: 'Hi',
    replyTo: 'lead@example.com',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.SES_SOURCE_EMAIL;
    sendRawEmail.mockReturnValue({ promise: () => Promise.resolve({ MessageId: 'm-1' }) });
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('sends nothing and returns null when email is disabled', async () => {
    process.env.IS_EMAIL_ENABLED = 'false';
    await expect(new AwsService().sendHtmlEmail(args)).resolves.toBeNull();
    expect(sendRawEmail).not.toHaveBeenCalled();
  });

  it('sends a raw message with the html, text and Reply-To', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    await expect(new AwsService().sendHtmlEmail(args)).resolves.toEqual({ MessageId: 'm-1' });
    expect(sendRawEmail).toHaveBeenCalledTimes(1);
    const params = sendRawEmail.mock.calls[0][0];
    expect(params.Destinations).toEqual(['candidate@example.com']);
    const raw: string = params.RawMessage.Data;
    expect(raw).toContain('From: directory@example.com');
    expect(raw).toContain('To: candidate@example.com');
    expect(raw).toContain('Reply-To: lead@example.com');
    expect(raw).toContain('Subject: Hello');
    expect(raw).toContain('<p>Hi</p>');
  });

  it('keeps the raw MIME layout of the message', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    await new AwsService().sendHtmlEmail({
      from: 'Directory <directory@example.com>',
      to: ['candidate@example.com', 'Ünïcode Name <second@example.com>'],
      cc: ['cc@example.com'],
      subject: 'Héllo – a subject long enough to be folded across more than one header line by the composer',
      html: `<p>Hi ✓</p><p>${'a'.repeat(120)}</p>`,
      text: 'Hi ✓',
      replyTo: 'lead@example.com',
    });
    const raw: string = sendRawEmail.mock.calls[0][0].RawMessage.Data;
    const boundaries = [...raw.matchAll(/boundary="([^"]+)"/g)].map((m) => m[1]);
    let normalized = raw
      .replace(/^Message-ID: .*$/m, 'Message-ID: <MESSAGE-ID>')
      .replace(/^Date: .*$/m, 'Date: <DATE>');
    boundaries.forEach((b, i) => {
      normalized = normalized.split(b).join(`<BOUNDARY-${i}>`);
    });
    expect(normalized).toMatchSnapshot();
  });

  it('delivers BCC through SES Destinations and leaves it off the message headers', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    await new AwsService().sendHtmlEmail({ ...args, bcc: ['labos@example.com'] });
    const params = sendRawEmail.mock.calls[0][0];
    expect(params.Destinations).toEqual(['candidate@example.com', 'labos@example.com']);
    const raw: string = params.RawMessage.Data;
    expect(raw).not.toMatch(/^Bcc:/m);
  });

  it('adds extra headers such as List-Unsubscribe to the message (LAB-3506)', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    const url = `https://api.example.com/v1/activation-emails/stop?token=v1.${'a'.repeat(120)}.${'b'.repeat(43)}`;
    await new AwsService().sendHtmlEmail({
      ...args,
      headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    });
    // A long header is folded (RFC 5322); unfolding gives the value back unchanged.
    const raw: string = sendRawEmail.mock.calls[0][0].RawMessage.Data.replace(/\r?\n(?=[ \t])/g, '');
    const headers = raw.split(/\r?\n\r?\n/)[0].split(/\r?\n/);
    expect(headers).toContain(`List-Unsubscribe: <${url}>`);
    expect(headers).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  });

  it('gives the SES client the SDK default retries unless maxRetries is passed (LAB-3728)', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    const SES = jest.requireMock('aws-sdk').default.SES as jest.Mock;
    SES.mockClear();
    await new AwsService().sendHtmlEmail(args);
    expect(Object.keys(SES.mock.calls[0][0])).not.toContain('maxRetries');
    await new AwsService().sendHtmlEmail({ ...args, maxRetries: 0 });
    expect(SES.mock.calls[1][0]).toMatchObject({ maxRetries: 0 });
  });

  it('rejects when SES fails', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    sendRawEmail.mockReturnValue({ promise: () => Promise.reject(new Error('ses down')) });
    await expect(new AwsService().sendHtmlEmail(args)).rejects.toThrow('ses down');
  });

  it('sets the member-services display name on the shared mailbox', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    process.env.SES_SOURCE_EMAIL = 'directory@example.com';
    await new AwsService().sendHtmlEmail(args);
    const raw: string = sendRawEmail.mock.calls[0][0].RawMessage.Data;
    expect(raw).toContain('Protocol Labs - Member Services');
    expect(raw).toContain('<directory@example.com>');
  });

  it('leaves a different sender mailbox unchanged', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    await new AwsService().sendHtmlEmail({ ...args, from: 'pldemoday@protocol.ai' });
    const raw: string = sendRawEmail.mock.calls[0][0].RawMessage.Data;
    expect(raw).toContain('From: pldemoday@protocol.ai');
    expect(raw).not.toContain('Protocol Labs - Member Services');
  });
});

describe('AwsService.sendEmail', () => {
  const env = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    sendTemplatedEmail.mockReturnValue({ promise: () => Promise.resolve({}) });
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('sends templated mail from the named member-services address', async () => {
    process.env.IS_EMAIL_ENABLED = 'true';
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    await new AwsService().sendEmail('NewMemberRequest', false, ['admin@example.com'], { memberName: 'Ada' });
    expect(sendTemplatedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        Source: '"Protocol Labs - Member Services" <labos@example.com>',
        Template: 'NewMemberRequest',
      })
    );
  });
});
