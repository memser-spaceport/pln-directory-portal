import { AskedEmailInput, plainName, renderAnsweredEmail, renderAskedEmail } from './team-admin-request-email';

const asked = (extra: Partial<AskedEmailInput> = {}) =>
  renderAskedEmail({
    requestUid: 'req-1',
    team: { uid: 'team-1', name: 'Acme' },
    member: {
      uid: 'm1',
      name: 'Ada Lovelace',
      imageUrl: 'https://cdn.example.com/a.png',
      role: 'Engineer',
      joinedAt: new Date('2026-12-29T23:30:00Z'),
    },
    to: { name: 'Lena Lead' },
    reviewer: 'lead',
    ...extra,
  });

describe('Team Admin request emails (LAB-3815)', () => {
  beforeAll(() => {
    process.env.WEB_UI_BASE_URL = 'https://web.example.com';
  });

  it('tells a lead who asks and links to the page', () => {
    const { subject, html, text } = asked();
    expect(subject).toBe('Ada Lovelace asks to edit Acme');
    for (const part of [html, text]) {
      expect(part).toContain('Hi Lena,');
      expect(part).toContain('Engineer · Acme');
      expect(part).toContain('On the team since Dec 29, 2026');
      expect(part).toContain('/teams/team-1?accessRequest=req-1');
      expect(part).toContain('/members/m1');
      expect(part).toContain('because you are a team lead of Acme.');
    }
    expect(html).toContain('src="https://cdn.example.com/a.png"');
  });

  it('asks in one sentence, with the name linked to the profile and the team to its page', () => {
    const { html, text } = asked();
    const sentence =
      'Ada Lovelace is a member of the Acme team and is requesting access to edit the team profile page.';
    const paragraph = html.match(/<p[^>]*>(?:(?!<\/p>).)*is requesting access.*?<\/p>/s)?.[0] ?? '';
    expect(paragraph.replace(/<[^>]+>/g, '')).toBe(sentence);
    expect(
      [...paragraph.matchAll(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map(([, href, label]) => [label, href])
    ).toEqual([
      ['Ada Lovelace', 'https://web.example.com/members/m1'],
      ['Acme', 'https://web.example.com/teams/team-1'],
    ]);
    expect(text).toContain(
      [
        sentence,
        '',
        'Ada Lovelace: https://web.example.com/members/m1',
        'Acme: https://web.example.com/teams/team-1',
        '',
        'Review request: https://web.example.com/teams/team-1?accessRequest=req-1',
      ].join('\n')
    );
    for (const part of [html, text]) {
      expect(part).not.toMatch(/View profile|If you approve|Anyone can add/);
    }
  });

  it('has no link that decides', () => {
    const links = [...asked().html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
    expect(links.filter((href) => /approve|decline|decision|token/i.test(href))).toEqual([]);
  });

  it('leaves out a date and a photo that are not known', () => {
    const member = { uid: 'm1', name: 'Ada Lovelace', imageUrl: null, role: null, joinedAt: null };
    const { html, text } = asked({ member, reviewer: 'directory-admin' });
    expect(text).not.toContain('since');
    expect(html).toContain('>AL<');
    expect(text).toContain('because you are a directory admin and Acme has no team lead or team admin.');
  });

  it('tells a Team Admin why they get it', () => {
    const { html, text } = asked({ reviewer: 'admin' });
    for (const part of [html, text]) expect(part).toContain('because you are a team admin of Acme.');
  });

  it('escapes names and keeps the subject on one short line', () => {
    const name = `<img src=x onerror=1>\r\nBcc: x@example.com ${'a'.repeat(300)}`;
    const { subject, html } = asked({
      team: { uid: 'team-1', name: '<b>Acme</b>\nInc' },
      member: { uid: 'm1', name, imageUrl: 'javascript:alert(1)', role: '<script>1</script>', joinedAt: null },
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.length).toBeLessThan(150);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>Acme');
    expect(html).not.toContain('<script>1');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('>&lt;b&gt;Acme&lt;/b&gt; Inc</a>');
  });

  it('removes characters that turn or hide the text of a name', () => {
    expect(plainName('Ada\u202Egnp\u200B\u2028 L\u0000ee')).toBe('Adagnp L ee');
    expect([...plainName('é'.repeat(61))]).toHaveLength(60);
    expect(plainName('é'.repeat(60))).toBe('é'.repeat(60));
  });

  it('leaves no link in a name, a title or a team name', () => {
    const { subject, text } = asked({
      team: { uid: 'team-1', name: 'WWW.evil.example' },
      member: {
        uid: 'm1',
        name: 'Verify at https://evil.example/x',
        imageUrl: null,
        role: 'httpwww.://b',
        joinedAt: null,
      },
    });
    expect(subject).toBe('Verify at https evil.example/x asks to edit evil.example');
    const ours = text.replace(/https:\/\/web\.example\.com/g, '');
    expect(ours).not.toMatch(/:\/\/|www\./i);
  });

  it('tells the member the answer', () => {
    const input = { team: { uid: 'team-1', name: 'Acme' }, to: { name: 'Ada Lovelace' }, reviewerName: 'Lena Lead' };
    const approved = renderAnsweredEmail({ ...input, approved: true });
    expect(approved.subject).toBe('You can now edit Acme');
    expect(approved.text).toContain('Lena Lead approved your request. You are now a team admin');
    const declined = renderAnsweredEmail({ ...input, approved: false });
    expect(declined.subject).toBe('Your request to edit Acme was declined');
    expect(declined.text).toContain('ask Lena directly');
    for (const { html, text } of [approved, declined]) {
      expect(html).toContain('/teams/team-1"');
      expect(text).toContain('because you asked to edit Acme.');
    }
    expect(renderAnsweredEmail({ ...input, approved: false, reviewerName: null }).text).toContain('ask them directly');
  });
});
