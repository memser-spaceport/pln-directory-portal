import { escapeHtml } from '../../job-openings/job-openings-email-html';
import { webUiBase } from '../../job-openings/job-openings-url';

/**
 * Email-safe building blocks shared by the job-match emails (LAB-2848, redesigned in LAB-2865 from the Figma
 * "Email templates | Protocol Labs" file): table layout, inline styles, absolute image URLs, no flex or grid.
 * The only `<head>` extras are the Google Fonts link (Inter, Montserrat; Arial/Helvetica where a client drops
 * it) and one media query that lets the 640px column go full width on a phone. Inlined in TypeScript rather
 * than loaded from `.hbs` files: webpack bundles them, so there is no asset to list in project.json and no
 * `__dirname` path to resolve at runtime or in jest.
 *
 * Every helper here takes text and escapes it; `raw*` parameters are already-built HTML from these helpers.
 */

export const COLORS = {
  page: '#f6f7fb',
  card: '#f9fafb',
  text: '#000000',
  title: '#0a0c11',
  muted: '#667085',
  meta: '#455468',
  caption: '#8897ae',
  signoff: '#1c1e23',
  team: '#8f98b1',
  divider: '#E2E8F0',
  link: '#1b4dff',
  /** Unmet criteria: the label and statement colours at 40% opacity on the card, pre-blended for Outlook. */
  fadedTitle: '#a0a7b4',
  fadedMeta: '#b4bac6',
} as const;

export const INTER = 'Inter, Arial, Helvetica, sans-serif';
export const MONTSERRAT = 'Montserrat, Arial, Helvetica, sans-serif';

const fontsHref = (interBold = false) =>
  `https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600${
    interBold ? ';700' : ''
  }&amp;family=Montserrat:wght@400;600&amp;display=swap`;

/**
 * Served from the directory's own domain (frontend `public/images/email/`), as 2x PNGs drawn at 1x CSS size:
 * Gmail renders no SVG, and the old host, pfps.plnetwork.io, serves a *.os.pl.xyz certificate, so Gmail drops
 * the image (pln-directory-portal#3514, LAB-2855).
 */
export const emailImageUrl = (name: 'icon-check' | 'icon-map-pin' | 'icon-arrow'): string =>
  `${webUiBase()}/images/email/email-${name}@2x.png`;

/**
 * The masthead logo: the digest's black logo with a white outline (frontend #3351, 504x124 at 2.55x). The outline
 * vanishes on the white header and keeps the logo visible where Gmail's forced dark mode darkens the header, which it
 * does to backgrounds and text but never to images. The logo itself is drawn 193px wide, as before; the outline adds
 * about 2.5px around it, taken from the cell's padding. The file was on production before this layout used it.
 */
export const emailOutlinedLogoUrl = (): string => `${webUiBase()}/images/email/digest-logo-protocol-labs.png`;

export { escapeHtml };

/** A 14px icon, drawn inline. */
export function icon(name: 'icon-check' | 'icon-map-pin' | 'icon-arrow', style = ''): string {
  return `<img src="${emailImageUrl(
    name
  )}" width="14" height="14" alt="" style="display: inline-block; width: 14px; height: 14px; border: 0; outline: none; text-decoration: none;${
    style ? ` ${style}` : ''
  }" />`;
}

/** Inline text style for the design's type scale. */
export function font(args: {
  size: number;
  line: number;
  weight?: 400 | 500 | 600 | 700;
  color: string;
  tracking?: number;
  family?: string;
}): string {
  return `font-family: ${args.family ?? INTER}; font-size: ${args.size}px; line-height: ${args.line}px; font-weight: ${
    args.weight ?? 400
  };${args.tracking ? ` letter-spacing: ${args.tracking}px;` : ''} color: ${args.color};`;
}

/** The footer's last line: email preferences (job-match and time-request emails) or the activation footer links. */
export type EmailFooterLinks =
  | { preferencesUrl: string; unsubscribeUrl?: string; stopUrl?: undefined; activationPreferencesUrl?: undefined }
  /** Activation emails (LAB-3506, footer redrawn in LAB-3504): "Manage preferences" and "Unsubscribe" (the stop link). */
  | { stopUrl: string; activationPreferencesUrl: string; preferencesUrl?: undefined; unsubscribeUrl?: undefined };

/**
 * The page: a 640px white column on #f6f7fb (full width on a phone) with the logo masthead, `rawRows`, and the
 * sign-off footer. `unsubscribeUrl` adds "· Unsubscribe" to the preferences line (founder email only); `stopUrl`
 * with `activationPreferencesUrl` gives the activation footer instead (LAB-3506, LAB-3504).
 */
export function emailShell(
  args: {
    title: string;
    preheader: string;
    rawRows: string[];
    /** Also loads Inter 700. Without it 700 is drawn with the 600 font, in every email that does not ask. */
    interBold?: boolean;
    /**
     * `left`: the logo sits at the left edge of a body with 60px sides (24px on a phone, `email-pad-wide`), for an email
     * whose text is left-aligned ("update your team", LAB-3661): the image starts at 58px, so the mark inside its 2.5px
     * outline lines up with the text. Without it the logo is centred, as in every other email.
     */
    logoAlign?: 'left';
    /** The rows use `swapOnPhone` (LAB-3728). Without it the page's CSS stays as it is in every other email. */
    phoneSwap?: boolean;
    /** The activation footer without the `FOOTER_REASON` line: the email gives its own reason (Candidates launch, LAB-3725). */
    hideFooterReason?: boolean;
    /**
     * The footer's "why you get this" line, for an email that goes for another reason (the calendar update
     * email, LAB-3751). Without it: `FOOTER_REASON`, as in every other email. `null`: no reason line, for an email that
     * says it in its body (the calendar emails; the activation footer only).
     */
    footerReason?: string | null;
  } & EmailFooterLinks
): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="x-apple-disable-message-reformatting" />
    <title>${escapeHtml(args.title)}</title>
    <link href="${fontsHref(args.interBold)}" rel="stylesheet" />
    <style>
      @media only screen and (max-width: 640px) {
        .email-outer { padding: 0 !important; }
        .email-container { width: 100% !important; max-width: 100% !important; }
        .email-fluid { width: 100% !important; max-width: 100% !important; }
        .email-pad { padding-left: 16px !important; padding-right: 16px !important; }
        .email-pad-wide { padding-left: 24px !important; padding-right: 24px !important; }
        .email-card { padding: 16px !important; }
        .email-button-full { width: 100% !important; }
        .email-button-full a { display: block !important; }${args.phoneSwap ? PHONE_SWAP_CSS : ''}
      }
    </style>
  </head>
  <body style="margin: 0; padding: 0; background-color: ${COLORS.page}; font-family: ${INTER};">
    <div style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">${escapeHtml(args.preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${
      COLORS.page
    }" style="background-color: ${COLORS.page};">
      <tr>
        <td class="email-outer" align="center" style="padding: 32px 0;">
          <table class="email-container" role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width: 640px; max-width: 640px; margin: 0 auto; background-color: #ffffff;">
            <tr>
              ${
                args.logoAlign === 'left'
                  ? `<td class="email-pad-wide" align="left" style="padding: ${LEFT_LOGO_PADDING};">`
                  : '<td align="center" style="padding: 30px 24px 13px 24px;">'
              }
                <img src="${emailOutlinedLogoUrl()}" width="198" height="49" alt="Protocol Labs" style="display: block; width: 198px; height: 49px; border: 0; outline: none; text-decoration: none; ${font(
    { size: 16, line: 24, weight: 600, color: COLORS.text }
  )}" />
              </td>
            </tr>
${args.rawRows.join('\n')}
${
  args.stopUrl !== undefined
    ? activationFooter(args.stopUrl, args.activationPreferencesUrl, args.hideFooterReason ? null : args.footerReason)
    : footer(args.preferencesUrl, args.unsubscribeUrl, args.footerReason ?? FOOTER_REASON)
}
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;
}

const PHONE_SWAP_CSS = `
        .email-desktop-only { display: none !important; }
        .email-phone-only { display: block !important; max-height: none !important; }`;

/**
 * One block for the 640px column and another for a phone (LAB-3728). Needs `emailShell`'s `phoneSwap`. A client that
 * drops the media query keeps the inline styles, so it shows only the desktop block; Outlook for Windows, which ignores
 * `display: none` on some elements, never gets the phone block.
 */
export function swapOnPhone(rawDesktop: string, rawPhone: string): string {
  return `<div class="email-desktop-only">${rawDesktop}</div>
<!--[if !mso]><!-- --><div class="email-phone-only" style="display: none; max-height: 0; overflow: hidden;">${rawPhone}</div><!--<![endif]-->`;
}

/** The left logo's cell (`emailShell`'s `logoAlign: 'left'`): the mark, 2.5px inside the image, starts at 60px. */
const LEFT_LOGO_PADDING = '30px 24px 13px 58px';

export const FOOTER_REASON = 'You received this email because you are a member of the Protocol Labs network.';

function footer(preferencesUrl: string, unsubscribeUrl: string | undefined, why: string): string {
  const caption = font({ size: 12, line: 16, color: COLORS.caption });
  const footerLink = (href: string, text: string) =>
    `<a href="${escapeHtml(href)}" style="${font({
      size: 12,
      line: 16,
      weight: 500,
      color: COLORS.caption,
    })} text-decoration: underline;">${escapeHtml(text)}</a>`;
  const preferences = `${footerLink(preferencesUrl, 'Manage')} your email preferences${
    unsubscribeUrl ? ` &middot; ${footerLink(unsubscribeUrl, 'Unsubscribe')}` : '.'
  }`;
  return signOff(caption, [
    `<p style="margin: 0; text-align: center; ${caption}">${escapeHtml(why)}</p>`,
    `<p style="margin: 0; text-align: center; ${caption}">${preferences}</p>`,
  ]);
}

/** The activation footer's link texts (Figma "Activation email / Footer", "Footer Unsubscribe" row; LAB-3504). */
export const MANAGE_PREFERENCES_TEXT = 'Manage preferences';
export const UNSUBSCRIBE_TEXT = 'Unsubscribe';

/**
 * The activation footer (Figma "Activation email / Footer" as changed after LAB-3506, instance 13367:2203): the same
 * sign-off and divider, then the reason in 11px and, 8px below, "Manage preferences" and "Unsubscribe" in 12px, 8px
 * apart. "Unsubscribe" is the stop link. The two links sit in their own cells so Outlook keeps the gap.
 */
function activationFooter(stopUrl: string, preferencesUrl: string, why: string | null = FOOTER_REASON): string {
  const reason = `font-family: ${INTER}; font-size: 11px; line-height: 14px; font-weight: 400; color: ${COLORS.caption};`;
  const footerLink = (href: string, text: string) =>
    `<a href="${escapeHtml(href)}" style="${font({
      size: 12,
      line: 16,
      color: COLORS.caption,
    })} text-decoration: underline;">${escapeHtml(text)}</a>`;
  const links = `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 8px auto 0 auto;">
                        <tr>
                          <td style="padding: 0 4px;">${footerLink(preferencesUrl, MANAGE_PREFERENCES_TEXT)}</td>
                          <td style="padding: 0 4px;">${footerLink(stopUrl, UNSUBSCRIBE_TEXT)}</td>
                        </tr>
                      </table>`;
  return signOff(reason, [
    ...(why === null ? [] : [`<p style="margin: 0; text-align: center; ${reason}">${escapeHtml(why)}</p>`]),
    links,
  ]);
}

/** "Cheers," / "The LabOS Team", a divider, then the caption paragraphs (already-built HTML). */
function signOff(caption: string, rawCaptionLines: string[]): string {
  return `            <tr>
              <td class="email-pad" align="center" style="padding: 16px 24px;">
                <p style="margin: 0; text-align: center; ${font({
                  size: 15,
                  line: 24,
                  weight: 600,
                  color: COLORS.signoff,
                  family: MONTSERRAT,
                })}">Cheers,</p>
                <p style="margin: 0; text-align: center; ${font({
                  size: 15,
                  line: 24,
                  color: COLORS.team,
                  family: MONTSERRAT,
                })}">The LabOS Team</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr><td height="10" style="height: 10px; font-size: 0; line-height: 0;">&nbsp;</td></tr>
                  <tr>
                    <td align="center" style="border-top: 1px solid ${
                      COLORS.divider
                    }; padding-top: 10px; text-align: center; ${caption}">
                      ${rawCaptionLines.join('\n                      ')}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`;
}

/**
 * One full-width row of the column; `rawContent` sits in a centered `width`px block (fluid on a phone). On a phone the
 * row's sides are 16px (`email-pad`), or 24px with `phonePadding: 'wide'` (the activation emails, LAB-3504).
 */
export function row(
  rawContent: string,
  args: { padding: string; width?: number; align?: 'left' | 'center'; phonePadding?: 'default' | 'wide' }
): string {
  const align = args.align ?? 'left';
  const inner = args.width
    ? `<table class="email-fluid" role="presentation" width="${args.width}" align="center" cellpadding="0" cellspacing="0" border="0" style="width: ${args.width}px; max-width: ${args.width}px; margin: 0 auto;">
                  <tr>
                    <td align="${align}" style="text-align: ${align};">
${rawContent}
                    </td>
                  </tr>
                </table>`
    : rawContent;
  return `            <tr>
              <td class="${
                args.phonePadding === 'wide' ? 'email-pad-wide' : 'email-pad'
              }" align="${align}" style="padding: ${args.padding};">
                ${inner}
              </td>
            </tr>`;
}

/** Vertical space that Outlook keeps (it ignores margins on tables). */
export function spacer(height: number): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="${height}" style="height: ${height}px; font-size: 0; line-height: 0;">&nbsp;</td></tr></table>`;
}

/** A paragraph from already-escaped inline HTML, in the given `font(...)` style. */
export function rawText(rawInline: string, style: string, extra = 'margin: 0;'): string {
  return `<p style="${extra} ${style}">${rawInline}</p>`;
}

/**
 * An inline link in the design's blue: underlined (`underline`), with a 1px bottom rule (`rule`) or with neither
 * (`none`, the "update your team" card titles, LAB-3661).
 */
export function link(
  href: string,
  rawInner: string,
  args: { size?: number; line?: number; weight?: 400 | 500 | 600; decoration?: 'underline' | 'rule' | 'none' } = {}
): string {
  const decoration =
    args.decoration === 'rule'
      ? `text-decoration: none; border-bottom: 1px solid ${COLORS.link};`
      : args.decoration === 'none'
      ? 'text-decoration: none;'
      : 'text-decoration: underline;';
  return `<a href="${escapeHtml(href)}" style="${font({
    size: args.size ?? 14,
    line: args.line ?? 20,
    weight: args.weight ?? 400,
    color: COLORS.link,
  })} ${decoration}">${rawInner}</a>`;
}

/** The button kinds: `primary` (blue fill, white text) and `outlined` (white fill, blue border and text, LAB-3534). */
export type ButtonVariant = 'primary' | 'outlined';

const BUTTON_STYLES: Record<ButtonVariant, { fill: string; border: string; color: string; tracking?: number }> = {
  primary: { fill: COLORS.link, border: '1px solid rgba(14, 15, 17, 0.12)', color: '#ffffff' },
  outlined: { fill: '#ffffff', border: `1px solid ${COLORS.link}`, color: COLORS.link, tracking: -0.2 },
};

/** One button cell: the cell paints the fill and the border, the link carries the padding. */
/** A button's own padding and tracking, for one email that matches its mockup (LAB-3661); unset keeps the defaults. */
type ButtonFit = { padding?: string; tracking?: number };

function buttonCell(
  href: string,
  text: string,
  variant: ButtonVariant,
  display: 'inline-block' | 'block',
  fit: ButtonFit = {}
): string {
  const style = BUTTON_STYLES[variant];
  return `<td align="center" bgcolor="${style.fill}" style="background-color: ${style.fill}; border: ${
    style.border
  }; border-radius: 8px;">
      <a href="${escapeHtml(href)}" style="display: ${display}; padding: ${fit.padding ?? '10px 20px'}; ${font({
    size: 14,
    line: 20,
    weight: 500,
    color: style.color,
    tracking: fit.tracking ?? style.tracking,
  })} text-decoration: none; border-radius: 8px;">${escapeHtml(text)}</a>
    </td>`;
}

/**
 * The design's primary button, bulletproof: the cell paints the colour where a client drops the link's padding.
 * `fullOnPhone` stretches it to the column on a phone (LAB-3139 mobile design). `align: 'left'` puts it at the start of
 * a left-aligned body (LAB-3661); it has no `align` attribute, which Outlook would float. `padding` and `tracking`
 * replace the link's 10px 20px and no tracking (LAB-3661: "update your team" only).
 */
export function button(
  href: string,
  text: string,
  args: { fullOnPhone?: boolean; align?: 'left' } & ButtonFit = {}
): string {
  return `<table role="presentation"${args.fullOnPhone ? ' class="email-button-full"' : ''}${
    args.align === 'left' ? '' : ' align="center"'
  } cellpadding="0" cellspacing="0" border="0" style="margin: ${args.align === 'left' ? '0' : '0 auto'};">
  <tr>
    ${buttonCell(href, text, 'primary', 'inline-block', { padding: args.padding, tracking: args.tracking })}
  </tr>
</table>`;
}

/**
 * Buttons stacked in one centred column, `gap` px apart: the column is as wide as the widest button and every button
 * fills it (LAB-3534: the primary button with an outlined one under it). `fullOnPhone` stretches the column to the
 * page on a phone, like `button`.
 */
export function buttonStack(
  buttons: { href: string; text: string; variant: ButtonVariant }[],
  args: { gap: number; fullOnPhone?: boolean }
): string {
  const rows = buttons.map(
    (item) => `<tr>
    <td>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
        <tr>
          ${buttonCell(item.href, item.text, item.variant, 'block')}
        </tr>
      </table>
    </td>
  </tr>`
  );
  const gap = `<tr><td height="${args.gap}" style="height: ${args.gap}px; font-size: 0; line-height: 0;">&nbsp;</td></tr>`;
  return `<table role="presentation"${
    args.fullOnPhone ? ' class="email-button-full"' : ''
  } align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto;">
  ${rows.join(`\n  ${gap}\n  `)}
</table>`;
}

/** Plain text as paragraphs: blank lines split paragraphs, single newlines become line breaks. */
export function multilineText(text: string, style: string): string {
  return escapeHtml(text.trim())
    .split(/\n\s*\n/)
    .map((paragraph, index) =>
      rawText(paragraph.split('\n').join('<br />'), style, `margin: ${index ? '12px' : '0'} 0 0 0;`)
    )
    .join('');
}

/** The first word of a name, for "Hi Ada,"; '' for a blank name. */
export function firstName(name: string | null | undefined): string {
  return oneLine(name).split(' ')[0] ?? '';
}

/** Requires a non-blank string; names the field so a caller's bug reads clearly in the logs. */
export function requireText(value: string | null | undefined, field: string, email: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${email}: ${field} is required`);
  }
  return value;
}

export function present(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Collapses whitespace so a stray newline in a name or title cannot break a line or a subject header. */
export function oneLine(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}
