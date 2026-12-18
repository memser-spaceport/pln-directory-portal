describe('renderPoolReachOutEmail', () => {
  const previous = process.env.WEB_UI_BASE_URL;

  beforeAll(() => {
    process.env.WEB_UI_BASE_URL = 'https://directory.example';
  });

  afterAll(() => {
    process.env.WEB_UI_BASE_URL = previous;
  });

  it('names the sender and keeps the message as text', async () => {
    const { renderPoolReachOutEmail } = await import('./candidate-pool-reach-out-email');
    const email = renderPoolReachOutEmail({
      candidateName: 'Lena Hoffmann',
      senderName: 'Ada Lovelace',
      senderRole: 'Head of Talent',
      senderTeam: 'Filecoin Foundation',
      senderEmail: 'ada@example.com',
      senderUid: 'ada-1',
      message: 'We are hiring a protocol engineer.',
    });

    expect(email.subject).toBe('Ada Lovelace (Head of Talent, Filecoin Foundation) would like to talk');
    expect(email.text).toContain('Hi Lena,');
    expect(email.text).toContain('We are hiring a protocol engineer.');
    expect(email.text).toContain('https://directory.example/members/ada-1');
    expect(email.html).toContain('Ada Lovelace');
    expect(email.html).not.toContain('<script');
  });
});
