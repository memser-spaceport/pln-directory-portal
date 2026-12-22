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

  // LAB-3743: founders and recruiters write too, so a sender with no name is not called a team lead.
  it('does not call a sender with no name a team lead', async () => {
    const { renderPoolReachOutEmail } = await import('./candidate-pool-reach-out-email');
    const email = renderPoolReachOutEmail({
      candidateName: 'Lena Hoffmann',
      senderName: ' ',
      senderRole: 'Recruiter',
      senderTeam: 'Filecoin Foundation',
      senderEmail: 'ada@example.com',
      senderUid: 'ada-1',
      message: 'Hello',
    });
    expect(email.subject).toBe('A LabOS member (Recruiter, Filecoin Foundation) would like to talk');
    expect(email.html + email.text).not.toMatch(/team lead/i);
  });
});
