import { button, emailShell, link } from './email-layout';

/**
 * The opt-ins LAB-3661 added to the shared layout: every email that does not ask keeps its markup. The render diff of
 * every email on the layout (old tree vs new) is in the LAB-3661 report; these pin the parts that changed.
 */
describe('email layout opt-ins (LAB-3661)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  const shell = (logoAlign?: 'left') =>
    emailShell({
      title: 'T',
      preheader: 'P',
      rawRows: [],
      stopUrl: 'https://ui.example.com/stop',
      activationPreferencesUrl: 'https://ui.example.com/prefs',
      ...(logoAlign ? { logoAlign } : {}),
    });

  it('centres the logo unless an email asks for it at the left', () => {
    const logoCell = /<tr>\n {14}(<td [^>]+>)\n {16}<img src="https:\/\/ui\.example\.com\/images\/email\/digest-logo/;
    expect(logoCell.exec(shell())?.[1]).toBe('<td align="center" style="padding: 30px 24px 13px 24px;">');
    expect(logoCell.exec(shell('left'))?.[1]).toBe(
      '<td class="email-pad-wide" align="left" style="padding: 30px 24px 13px 58px;">'
    );
    // Nothing else in the shell changes.
    expect(shell('left').replace(logoCell, '')).toBe(shell().replace(logoCell, ''));
  });

  it('adds the phone swap CSS only for an email that asks, and changes nothing else (LAB-3728)', () => {
    const args = { title: 'T', preheader: 'P', rawRows: [], preferencesUrl: 'https://ui.example.com/prefs' };
    const css = `
        .email-desktop-only { display: none !important; }
        .email-phone-only { display: block !important; max-height: none !important; }`;
    const swapped = emailShell({ ...args, phoneSwap: true });
    expect(swapped.split(css)).toHaveLength(2);
    // Inside the phone media query, right after its last rule.
    expect(swapped).toContain(`.email-button-full a { display: block !important; }${css}\n      }\n    </style>`);
    expect(emailShell(args)).toBe(swapped.replace(css, ''));
    expect(emailShell(args)).not.toMatch(/email-(desktop|phone)-only/);
  });

  it('leaves the network line out of the activation footer only for an email that asks, and changes nothing else (LAB-3725)', () => {
    const args = {
      title: 'T',
      preheader: 'P',
      rawRows: [],
      stopUrl: 'https://ui.example.com/stop',
      activationPreferencesUrl: 'https://ui.example.com/prefs',
    };
    const line = /<p [^>]+>You received this email because you are a member of the Protocol Labs network\.<\/p>\n {22}/;
    expect(emailShell(args)).toMatch(line);
    expect(emailShell({ ...args, hideFooterReason: true })).toBe(emailShell(args).replace(line, ''));
  });

  it('centres a button unless it asks for the left; the left one has no align attribute', () => {
    expect(button('https://x.test/a', 'Go', { fullOnPhone: true })).toMatch(
      /^<table role="presentation" class="email-button-full" align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto;">/
    );
    expect(button('https://x.test/a', 'Go')).toMatch(
      /^<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto;">/
    );
    expect(button('https://x.test/a', 'Go', { align: 'left' })).toMatch(
      /^<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 0;">/
    );
  });

  it('keeps the button’s 10px 20px padding and no tracking unless an email sets its own', () => {
    const anchor = (html: string) => /<a href="[^"]+" style="([^"]+)">/.exec(html)?.[1];
    const font =
      'font-family: Inter, Arial, Helvetica, sans-serif; font-size: 14px; line-height: 20px; font-weight: 500;';
    expect(anchor(button('https://x.test/a', 'Go', { fullOnPhone: true, align: 'left' }))).toBe(
      `display: inline-block; padding: 10px 20px; ${font} color: #ffffff; text-decoration: none; border-radius: 8px;`
    );
    expect(anchor(button('https://x.test/a', 'Go', { padding: '9px 19px', tracking: -0.2 }))).toBe(
      `display: inline-block; padding: 9px 19px; ${font} letter-spacing: -0.2px; color: #ffffff; text-decoration: none; border-radius: 8px;`
    );
  });

  it('draws a link underlined by default, with a rule, or with no decoration', () => {
    const style = (decoration?: 'underline' | 'rule' | 'none') =>
      /style="([^"]+)"/.exec(link('https://x.test', 'X', decoration ? { decoration } : {}))?.[1];
    const font =
      'font-family: Inter, Arial, Helvetica, sans-serif; font-size: 14px; line-height: 20px; font-weight: 400; color: #1b4dff;';
    expect(style()).toBe(`${font} text-decoration: underline;`);
    expect(style('underline')).toBe(`${font} text-decoration: underline;`);
    expect(style('rule')).toBe(`${font} text-decoration: none; border-bottom: 1px solid #1b4dff;`);
    expect(style('none')).toBe(`${font} text-decoration: none;`);
  });
});
